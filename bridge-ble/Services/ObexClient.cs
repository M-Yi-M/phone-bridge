using System.Buffers.Binary;
using System.Text;
using Windows.Networking.Sockets;
using Windows.Storage.Streams;

namespace PhoneBridge.Ble.Services;

/// <summary>
/// Minimal OBEX 1.2 client over Windows WinRT RFCOMM StreamSocket for PBAP and MAP.
/// </summary>
public sealed class ObexClient : IDisposable
{
    private readonly StreamSocket _socket;
    private readonly DataWriter _writer;
    private readonly DataReader _reader;
    private uint? _connectionId;
    private ushort _maxPacketLength = 0xFFFF;
    private int _disposed;

    private const int MaxPutChunkSize = 4096;

    private const byte OpConnect = 0x80;
    private const byte OpDisconnect = 0x81;
    private const byte OpPut = 0x02;
    private const byte OpPutFinal = 0x82;
    private const byte OpGetFinal = 0x83;
    private const byte OpSetPath = 0x85;

    private const byte RespContinue = 0x90;
    private const byte RespSuccess = 0xA0;

    private const byte HdrName = 0x01;
    private const byte HdrType = 0x42;
    private const byte HdrTarget = 0x46;
    private const byte HdrBody = 0x48;
    private const byte HdrEndOfBody = 0x49;
    private const byte HdrAppParams = 0x4C;
    private const byte HdrConnectionId = 0xCB;

    public ObexClient(StreamSocket socket)
    {
        _socket = socket;
        _writer = new DataWriter(socket.OutputStream);
        _reader = new DataReader(socket.InputStream)
        {
            InputStreamOptions = InputStreamOptions.None
        };
    }

    public async Task<bool> ConnectAsync(byte[] targetUuid, CancellationToken ct = default)
    {
        using var ms = new MemoryStream();
        ms.WriteByte(OpConnect);
        ms.Write(new byte[2]); // length placeholder
        ms.WriteByte(0x10);    // OBEX v1.0
        ms.WriteByte(0x00);    // flags
        WriteUInt16BE(ms, 0xFFFF); // max packet length

        WriteByteSeqHeader(ms, HdrTarget, targetUuid);

        var packet = FinalizePacket(ms);
        var (respCode, headers) = await SendAndReceiveAsync(packet, isConnectResponse: true, ct);
        if (respCode != RespSuccess)
        {
            return false;
        }

        if (headers.TryGetValue(HdrConnectionId, out var connBytes) && connBytes.Length == 4)
        {
            _connectionId = BinaryPrimitives.ReadUInt32BigEndian(connBytes);
        }

        return true;
    }

    public async Task<bool> SetPathAsync(string folderName, bool backup = false, CancellationToken ct = default)
    {
        using var ms = new MemoryStream();
        ms.WriteByte(OpSetPath);
        ms.Write(new byte[2]);
        ms.WriteByte(backup ? (byte)0x03 : (byte)0x02); // don't create directory
        ms.WriteByte(0x00); // constants

        if (_connectionId.HasValue)
        {
            WriteUInt32Header(ms, HdrConnectionId, _connectionId.Value);
        }
        WriteUnicodeHeader(ms, HdrName, folderName);

        var packet = FinalizePacket(ms);
        var (respCode, _) = await SendAndReceiveAsync(packet, isConnectResponse: false, ct);
        return respCode == RespSuccess;
    }

    public async Task<byte[]?> GetAsync(string mimeType, string? name, byte[]? appParams = null, CancellationToken ct = default)
    {
        using var req = new MemoryStream();
        req.WriteByte(OpGetFinal);
        req.Write(new byte[2]);

        if (_connectionId.HasValue)
        {
            WriteUInt32Header(req, HdrConnectionId, _connectionId.Value);
        }
        if (name != null)
        {
            WriteUnicodeHeader(req, HdrName, name);
        }
        WriteAsciiNullHeader(req, HdrType, mimeType);
        if (appParams is { Length: > 0 })
        {
            WriteByteSeqHeader(req, HdrAppParams, appParams);
        }

        var firstPacket = FinalizePacket(req);
        using var bodyStream = new MemoryStream();

        var (respCode, headers) = await SendAndReceiveAsync(firstPacket, isConnectResponse: false, ct);
        AppendBody(headers, bodyStream);

        while (respCode == RespContinue)
        {
            using var cont = new MemoryStream();
            cont.WriteByte(OpGetFinal);
            cont.Write(new byte[2]);
            if (_connectionId.HasValue)
            {
                WriteUInt32Header(cont, HdrConnectionId, _connectionId.Value);
            }
            var contPacket = FinalizePacket(cont);
            (respCode, headers) = await SendAndReceiveAsync(contPacket, isConnectResponse: false, ct);
            AppendBody(headers, bodyStream);
        }

        if (respCode != RespSuccess)
        {
            return null;
        }

        return bodyStream.ToArray();
    }

    public async Task<(bool Success, byte RespCode, string? ReturnedName)> PutAsync(
        string mimeType,
        string? name,
        byte[] bodyBytes,
        byte[]? appParams = null,
        CancellationToken ct = default)
    {
        bodyBytes ??= Array.Empty<byte>();
        int offset = 0;
        bool firstPacket = true;
        byte respCode;
        Dictionary<byte, byte[]> headers;

        while (true)
        {
            using var req = new MemoryStream();
            req.WriteByte(0x00); // opcode placeholder
            req.Write(new byte[2]); // length placeholder

            if (_connectionId.HasValue)
            {
                WriteUInt32Header(req, HdrConnectionId, _connectionId.Value);
            }

            bool isFirst = firstPacket;
            if (firstPacket)
            {
                if (name != null)
                {
                    WriteUnicodeHeader(req, HdrName, name);
                }
                WriteAsciiNullHeader(req, HdrType, mimeType);
                if (appParams is { Length: > 0 })
                {
                    WriteByteSeqHeader(req, HdrAppParams, appParams);
                }
                firstPacket = false;
            }

            int remaining = bodyBytes.Length - offset;
            // Reserve 3 bytes for Body/EndOfBody header ID + 2-byte length
            int maxAllowedInPacket = _maxPacketLength - (int)req.Length - 3;
            int chunkSize = Math.Min(MaxPutChunkSize, Math.Max(0, maxAllowedInPacket));

            bool isFinal;
            if (remaining == 0)
            {
                WriteByteSeqHeader(req, HdrEndOfBody, ReadOnlySpan<byte>.Empty);
                isFinal = true;
            }
            else if (chunkSize == 0)
            {
                if (!isFirst)
                {
                    throw new InvalidOperationException($"OBEX max packet length ({_maxPacketLength}) is too small to transmit PUT body.");
                }
                // Headers consumed available space on first packet; send headers-only PUT first
                isFinal = false;
            }
            else if (remaining <= chunkSize)
            {
                WriteByteSeqHeader(req, HdrEndOfBody, bodyBytes.AsSpan(offset, remaining));
                offset += remaining;
                isFinal = true;
            }
            else
            {
                WriteByteSeqHeader(req, HdrBody, bodyBytes.AsSpan(offset, chunkSize));
                offset += chunkSize;
                isFinal = false;
            }

            var packet = FinalizePacket(req);
            packet[0] = isFinal ? OpPutFinal : OpPut;

            (respCode, headers) = await SendAndReceiveAsync(packet, isConnectResponse: false, ct);

            if (isFinal)
            {
                break;
            }

            if (respCode != RespContinue)
            {
                return (false, respCode, null);
            }
        }

        string? returnedName = null;
        if (respCode == RespSuccess && headers.TryGetValue(HdrName, out var nameBytes) && nameBytes.Length >= 2)
        {
            int evenLen = nameBytes.Length & ~1;
            var decoded = Encoding.BigEndianUnicode.GetString(nameBytes, 0, evenLen).TrimEnd('\0');
            if (!string.IsNullOrEmpty(decoded))
            {
                returnedName = decoded;
            }
        }

        return (respCode == RespSuccess, respCode, returnedName);
    }

    public async Task DisconnectAsync(CancellationToken ct = default)
    {
        try
        {
            using var disconnectCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
            disconnectCts.CancelAfter(TimeSpan.FromSeconds(2));

            using var ms = new MemoryStream();
            ms.WriteByte(OpDisconnect);
            ms.Write(new byte[2]);
            if (_connectionId.HasValue)
            {
                WriteUInt32Header(ms, HdrConnectionId, _connectionId.Value);
            }
            var packet = FinalizePacket(ms);
            await SendAndReceiveAsync(packet, isConnectResponse: false, disconnectCts.Token);
        }
        catch
        {
            // ignore disconnect errors
        }
    }

    private async Task<(byte RespCode, Dictionary<byte, byte[]> Headers)> SendAndReceiveAsync(
        byte[] packet,
        bool isConnectResponse,
        CancellationToken ct)
    {
        using var cancelReg = ct.Register(() =>
        {
            try { _socket.Dispose(); } catch { /* force-abort hung WinRT RFCOMM I/O on cancel */ }
        });

        _writer.WriteBytes(packet);
        await _writer.StoreAsync().AsTask(ct);

        await ReadExactAsync(3, ct);
        byte respCode = _reader.ReadByte();
        ushort totalLen = _reader.ReadUInt16();

        int remaining = Math.Max(0, totalLen - 3);
        var payload = new byte[remaining];
        if (remaining > 0)
        {
            await ReadExactAsync((uint)remaining, ct);
            _reader.ReadBytes(payload);
        }

        var headers = new Dictionary<byte, byte[]>();
        int offset = 0;
        if (isConnectResponse)
        {
            if (payload.Length >= 4)
            {
                ushort peerMax = BinaryPrimitives.ReadUInt16BigEndian(payload.AsSpan(2, 2));
                if (peerMax >= 255)
                {
                    _maxPacketLength = peerMax;
                }
            }
            offset = 4; // skip version, flags, maxPacketLen for CONNECT response
        }

        while (offset < payload.Length)
        {
            byte hi = payload[offset++];
            byte encoding = (byte)(hi & 0xC0);

            if (encoding == 0x00 || encoding == 0x40)
            {
                if (offset + 2 > payload.Length) break;
                ushort hdrLen = BinaryPrimitives.ReadUInt16BigEndian(payload.AsSpan(offset, 2));
                offset += 2;
                int dataLen = Math.Max(0, hdrLen - 3);
                if (offset + dataLen > payload.Length) break;

                var val = payload.AsSpan(offset, dataLen).ToArray();
                offset += dataLen;

                if (headers.TryGetValue(hi, out var prev) && (hi == HdrBody || hi == HdrEndOfBody))
                {
                    var combined = new byte[prev.Length + val.Length];
                    System.Buffer.BlockCopy(prev, 0, combined, 0, prev.Length);
                    System.Buffer.BlockCopy(val, 0, combined, prev.Length, val.Length);
                    headers[hi] = combined;
                }
                else
                {
                    headers[hi] = val;
                }
            }
            else if (encoding == 0x80)
            {
                if (offset + 1 > payload.Length) break;
                headers[hi] = new[] { payload[offset++] };
            }
            else // 0xC0 (4-byte uint32)
            {
                if (offset + 4 > payload.Length) break;
                headers[hi] = payload.AsSpan(offset, 4).ToArray();
                offset += 4;
            }
        }

        return (respCode, headers);
    }

    private async Task ReadExactAsync(uint count, CancellationToken ct)
    {
        uint loaded = 0;
        while (loaded < count)
        {
            uint n = await _reader.LoadAsync(count - loaded).AsTask(ct);
            if (n == 0) throw new IOException("OBEX RFCOMM stream closed unexpectedly.");
            loaded += n;
        }
    }

    private static void AppendBody(Dictionary<byte, byte[]> headers, MemoryStream dest)
    {
        if (headers.TryGetValue(HdrBody, out var b) && b.Length > 0)
        {
            dest.Write(b);
        }
        if (headers.TryGetValue(HdrEndOfBody, out var eb) && eb.Length > 0)
        {
            dest.Write(eb);
        }
    }

    private static byte[] FinalizePacket(MemoryStream ms)
    {
        var arr = ms.ToArray();
        BinaryPrimitives.WriteUInt16BigEndian(arr.AsSpan(1, 2), (ushort)arr.Length);
        return arr;
    }

    private static void WriteUInt16BE(MemoryStream ms, ushort val)
    {
        Span<byte> b = stackalloc byte[2];
        BinaryPrimitives.WriteUInt16BigEndian(b, val);
        ms.Write(b);
    }

    private static void WriteUInt32Header(MemoryStream ms, byte headerId, uint val)
    {
        ms.WriteByte(headerId);
        Span<byte> b = stackalloc byte[4];
        BinaryPrimitives.WriteUInt32BigEndian(b, val);
        ms.Write(b);
    }

    private static void WriteByteSeqHeader(MemoryStream ms, byte headerId, ReadOnlySpan<byte> bytes)
    {
        ms.WriteByte(headerId);
        WriteUInt16BE(ms, (ushort)(3 + bytes.Length));
        ms.Write(bytes);
    }

    private static void WriteAsciiNullHeader(MemoryStream ms, byte headerId, string value)
    {
        var raw = Encoding.ASCII.GetBytes(value + "\0");
        WriteByteSeqHeader(ms, headerId, raw);
    }

    private static void WriteUnicodeHeader(MemoryStream ms, byte headerId, string value)
    {
        var raw = string.IsNullOrEmpty(value)
            ? Array.Empty<byte>()
            : Encoding.BigEndianUnicode.GetBytes(value + "\0");
        WriteByteSeqHeader(ms, headerId, raw);
    }

    public void Dispose()
    {
        if (Interlocked.Exchange(ref _disposed, 1) != 0) return;
        try { _writer.Dispose(); } catch { /* ignore cleanup error if already disposed */ }
        try { _reader.Dispose(); } catch { /* ignore cleanup error if already disposed */ }
        try { _socket.Dispose(); } catch { /* ignore cleanup error if already disposed */ }
    }
}
