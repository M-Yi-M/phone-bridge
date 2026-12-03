using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using PhoneBridge.Ble.Protocol;
using Windows.Devices.Bluetooth;
using Windows.Devices.Bluetooth.Rfcomm;
using Windows.Devices.Enumeration;
using Windows.Networking.Sockets;

namespace PhoneBridge.Ble.Services;

public sealed class PbapMapService
{
    private static readonly Guid PbapPseServiceUuid = Guid.Parse("0000112F-0000-1000-8000-00805F9B34FB");
    private static readonly Guid MapMasServiceUuid = Guid.Parse("00001132-0000-1000-8000-00805F9B34FB");

    // OBEX Target UUIDs (16-byte big-endian)
    private static readonly byte[] PbapTargetUuid =
        { 0x79, 0x61, 0x35, 0xF0, 0xF0, 0xC5, 0x11, 0xD8, 0x09, 0x66, 0x08, 0x00, 0x20, 0x0C, 0x9A, 0x66 };

    private static readonly byte[] MapTargetUuid =
        { 0xBB, 0x58, 0x2B, 0x40, 0x42, 0x0C, 0x11, 0xDB, 0xB0, 0xDE, 0x08, 0x00, 0x20, 0x0C, 0x9A, 0x66 };

    private readonly SemaphoreSlim _mapLock = new(1, 1);
    private readonly HashSet<string> _knownHandles = new(StringComparer.OrdinalIgnoreCase);
    private string? _lastIncrementalErrorKey;
    private int _suppressedIncrementalErrorCount;

    public void SeedKnownHandles(IEnumerable<string> handles)
    {
        lock (_knownHandles)
        {
            foreach (var h in handles)
            {
                if (!string.IsNullOrWhiteSpace(h))
                {
                    _knownHandles.Add(h.Trim());
                }
            }
        }
    }

    public async Task SyncAllAsync(string? preferredDeviceName = null)
    {
        JsonRpcWriter.Emit(new { type = "sync_status", syncing = true, timestamp = DateTime.UtcNow.ToString("O") });
        try
        {
            await SyncPbapAsync(preferredDeviceName);
            await SyncMapSmsAsync(preferredDeviceName, maxCount: 25, incremental: false);
        }
        finally
        {
            JsonRpcWriter.Emit(new { type = "sync_status", syncing = false, timestamp = DateTime.UtcNow.ToString("O") });
        }
    }

    public async Task SyncLatestSmsAsync(string? preferredDeviceName = null)
    {
        // Request top 30 listing headers (<2KB XML) because iOS MAP ordering is not guaranteed newest-first for tiny MaxListCount,
        // while still only fetching bMessage bodies for brand-new unseen handles.
        await SyncMapSmsAsync(preferredDeviceName, maxCount: 30, incremental: true);
    }

    private async Task SyncPbapAsync(string? preferredName)
    {
        try
        {
            using var rfcomm = await FindRfcommServiceAsync(PbapPseServiceUuid, preferredName);
            if (rfcomm == null)
            {
                JsonRpcWriter.EmitLog("未发现 PBAP 电话簿服务。请在 iPhone 蓝牙详情中开启「同步通讯录」。");
                return;
            }

            JsonRpcWriter.EmitLog($"正在通过 PBAP 同步通讯录与通话记录 ({rfcomm.Device.Name})...");
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(25));
            var socket = new StreamSocket();
            await socket.ConnectAsync(rfcomm.ConnectionHostName, rfcomm.ConnectionServiceName, SocketProtectionLevel.BluetoothEncryptionAllowNullAuthentication).AsTask(cts.Token);

            using var obex = new ObexClient(socket);
            if (!await obex.ConnectAsync(PbapTargetUuid, cts.Token))
            {
                JsonRpcWriter.EmitLog("PBAP OBEX 握手被拒绝，请确认 iPhone 已开启「同步通讯录」。");
                return;
            }

            // AppParams: Format = vCard 3.0 (tag 0x07, len 1, val 1)
            byte[] vcard30Params = { 0x07, 0x01, 0x01 };

            // 1. Pull Contacts (telecom/pb.vcf)
            var pbBytes = await obex.GetAsync("x-bt/phonebook", "telecom/pb.vcf", vcard30Params, cts.Token);
            if (pbBytes is { Length: > 0 })
            {
                var contacts = ParseContactsVcf(Encoding.UTF8.GetString(pbBytes));
                JsonRpcWriter.EmitLog($"PBAP 同步完成：获取到 {contacts.Count} 位联系人。");
                JsonRpcWriter.Emit(new { type = "contacts_synced", contacts, timestamp = DateTime.UtcNow.ToString("O") });
            }

            // 2. Pull Combined Call History (telecom/cch.vcf)
            var cchBytes = await obex.GetAsync("x-bt/phonebook", "telecom/cch.vcf", vcard30Params, cts.Token);
            if (cchBytes is { Length: > 0 })
            {
                var calls = ParseCallsVcf(Encoding.UTF8.GetString(cchBytes));
                JsonRpcWriter.EmitLog($"PBAP 同步完成：获取到 {calls.Count} 条历史通话记录。");
                JsonRpcWriter.Emit(new { type = "calls_synced", calls, timestamp = DateTime.UtcNow.ToString("O") });
            }

            await obex.DisconnectAsync(cts.Token);
        }
        catch (Exception ex)
        {
            JsonRpcWriter.EmitLog($"PBAP 同步异常: {ex.Message}");
        }
    }

    private async Task SyncMapSmsAsync(string? preferredName, ushort maxCount = 25, bool incremental = false)
    {
        if (!await _mapLock.WaitAsync(0))
        {
            return;
        }
        try
        {
            if (!incremental)
                JsonRpcWriter.EmitLog($"[MAP] 开始查找服务 (incremental={incremental})");
            using var rfcomm = await FindRfcommServiceAsync(MapMasServiceUuid, preferredName);
            if (rfcomm == null)
            {
                if (!incremental)
                {
                    JsonRpcWriter.EmitLog("未发现 MAP 短信访问服务（iPhone 需在蓝牙详情中开启「共享系统通知」）。");
                }
                else
                {
                    LogIncrementalErrorOnce("no_service", "后台增量检测未发现 MAP 短信访问服务（后续相同错误将静默直至恢复）。");
                }
                return;
            }

            if (!incremental)
                JsonRpcWriter.EmitLog($"[MAP] 正在连接 RFCOMM ({rfcomm.Device.Name})...");
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(incremental ? 15 : 30));
            var socket = new StreamSocket();
            await socket.ConnectAsync(rfcomm.ConnectionHostName, rfcomm.ConnectionServiceName, SocketProtectionLevel.BluetoothEncryptionAllowNullAuthentication).AsTask(cts.Token);

            using var obex = new ObexClient(socket);
            if (!await obex.ConnectAsync(MapTargetUuid, cts.Token))
            {
                if (!incremental)
                {
                    JsonRpcWriter.EmitLog("MAP OBEX 握手被拒绝，请确认 iPhone 蓝牙已开启「共享系统通知」。");
                }
                else
                {
                    LogIncrementalErrorOnce("obex_rejected", "后台增量检测 MAP OBEX 握手被拒绝（后续相同错误将静默直至恢复）。");
                }
                return;
            }

            if (_lastIncrementalErrorKey != null)
            {
                JsonRpcWriter.EmitLog($"MAP 通道已恢复连接（此前已静默 {_suppressedIncrementalErrorCount} 次重复断连重试）。");
                _lastIncrementalErrorKey = null;
                _suppressedIncrementalErrorCount = 0;
            }

            await obex.SetPathAsync("telecom", false, cts.Token);
            await obex.SetPathAsync("msg", false, cts.Token);

            // MaxListCount = maxCount (tag 0x01, len 2, big-endian)
            byte[] listParams = { 0x01, 0x02, (byte)(maxCount >> 8), (byte)(maxCount & 0xFF) };
            var listingBytes = await obex.GetAsync("x-bt/MAP-msg-listing", "inbox", listParams, cts.Token);
            if (listingBytes == null || listingBytes.Length == 0)
            {
                await obex.DisconnectAsync(cts.Token);
                return;
            }

            var headers = ParseMapListingXml(Encoding.UTF8.GetString(listingBytes));
            if (!incremental)
                JsonRpcWriter.EmitLog($"MAP listing 返回 {headers.Count} 条，最新 1 条: {(headers.FirstOrDefault()?.TimestampIso ?? "none")} handle={headers.FirstOrDefault()?.Handle}");

            // True incremental: filter out handles we already synced previously
            List<MapMsgHeader> toFetch;
            lock (_knownHandles)
            {
                toFetch = headers
                    .Where(h => !_knownHandles.Contains(h.Handle))
                    .Take(maxCount)
                    .ToList();
            }

            if (toFetch.Count == 0)
            {
                if (!incremental)
                    JsonRpcWriter.EmitLog("MAP 增量检测：无新增 handle。");
                await obex.DisconnectAsync(cts.Token);
                return;
            }

            if (!incremental)
                JsonRpcWriter.EmitLog($"MAP 发现 {toFetch.Count} 条新增短信，正在拉取正文...");

            // Enter inbox to fetch bMessage bodies only for brand-new handles
            await obex.SetPathAsync("inbox", false, cts.Token);
            // Attachment=0 (0x0A,1,0), Charset=UTF-8 (0x14,1,1)
            byte[] msgParams = { 0x0A, 0x01, 0x00, 0x14, 0x01, 0x01 };

            var smsList = new List<object>();
            foreach (var h in toFetch)
            {
                string body = h.Subject;
                try
                {
                    var bmsgBytes = await obex.GetAsync("x-bt/message", h.Handle, msgParams, cts.Token);
                    if (bmsgBytes is { Length: > 0 })
                    {
                        var parsedBody = ExtractBMessageBody(Encoding.UTF8.GetString(bmsgBytes));
                        if (!string.IsNullOrWhiteSpace(parsedBody))
                        {
                            body = parsedBody;
                        }
                    }
                }
                catch
                {
                    // keep subject fallback
                }

                lock (_knownHandles)
                {
                    _knownHandles.Add(h.Handle);
                }

                smsList.Add(new
                {
                    handle = h.Handle,
                    sender = string.IsNullOrWhiteSpace(h.SenderName) ? h.SenderAddressing : h.SenderName,
                    body,
                    timestamp = h.TimestampIso
                });
            }

            if (!incremental)
                JsonRpcWriter.EmitLog($"MAP 增量同步完成：新增 {smsList.Count} 条短信。");
            JsonRpcWriter.Emit(new { type = "sms_synced", smsList, incremental, timestamp = DateTime.UtcNow.ToString("O") });
            await obex.DisconnectAsync(cts.Token);
        }
        catch (Exception ex)
        {
            if (incremental)
            {
                var errKey = $"0x{ex.HResult:X8}:{ex.GetType().Name}";
                LogIncrementalErrorOnce(
                    errKey,
                    $"MAP 后台增量同步暂停: 0x{ex.HResult:X8} {ex.GetType().Name}: {ex.Message}（后续相同错误将静默直至恢复）"
                );
            }
            else
            {
                JsonRpcWriter.EmitLog($"MAP 短信同步异常 (incremental=False): 0x{ex.HResult:X8} {ex.GetType().Name}: {ex.Message} | {ex.StackTrace?.Split('\n').FirstOrDefault()?.Trim()}");
                string hint = ex.HResult == unchecked((int)0x8007277C)
                    ? "iPhone 经典蓝牙当前未连接（0x8007277C）。请在 iPhone「设置 → 蓝牙」中点击本机电脑重新连接（或开关一次手机蓝牙），再点同步。"
                    : $"同步历史短信失败 (0x{ex.HResult:X8})，请确认 iPhone 蓝牙已连接并开启「共享系统通知」。";
                JsonRpcWriter.EmitError(hint);
            }
        }
        finally
        {
            _mapLock.Release();
        }
    }

    private void LogIncrementalErrorOnce(string errorKey, string message)
    {
        if (string.Equals(_lastIncrementalErrorKey, errorKey, StringComparison.Ordinal))
        {
            _suppressedIncrementalErrorCount++;
            return;
        }
        _lastIncrementalErrorKey = errorKey;
        _suppressedIncrementalErrorCount = 0;
        JsonRpcWriter.EmitLog(message);
    }

    public static async Task DiagnoseRfcommAsync()
    {
        var classicInfos = await DeviceInformation.FindAllAsync(BluetoothDevice.GetDeviceSelectorFromPairingState(true));
        Console.WriteLine($"Paired Classic Devices: {classicInfos.Count}");
        foreach (var ci in classicInfos)
        {
            using var dev = await BluetoothDevice.FromIdAsync(ci.Id);
            if (dev == null) continue;
            Console.WriteLine($"  Device: {dev.Name} | Addr={dev.BluetoothAddress:X12} | Status={dev.ConnectionStatus}");
            var uncached = await dev.GetRfcommServicesAsync(BluetoothCacheMode.Uncached);
            Console.WriteLine($"    Uncached SDP: Error={uncached.Error}, Count={uncached.Services.Count}");
            var cached = await dev.GetRfcommServicesAsync(BluetoothCacheMode.Cached);
            Console.WriteLine($"    Cached SDP: Error={cached.Error}, Count={cached.Services.Count}");
            // Test direct UUID connect to MAP to wake Classic Bluetooth
            try
            {
                using var sock = new StreamSocket();
                using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(8));
                Console.WriteLine($"    Trying direct UUID ConnectAsync to {dev.HostName} / {{{MapMasServiceUuid}}}...");
                await sock.ConnectAsync(dev.HostName, $"{{{MapMasServiceUuid}}}", SocketProtectionLevel.BluetoothEncryptionAllowNullAuthentication).AsTask(cts.Token);
                Console.WriteLine("    DIRECT UUID CONNECT SUCCEEDED!");
            }
            catch (Exception ex)
            {
                Console.WriteLine($"    Direct UUID connect failed: 0x{ex.HResult:X8} {ex.GetType().Name}: {ex.Message}");
            }
        }
    }

    private static async Task<RfcommDeviceService?> FindRfcommServiceAsync(Guid serviceUuid, string? preferredName)
    {
        // Query live (Uncached) SDP record from the paired Classic BluetoothDevice so dynamic iOS RFCOMM channel changes never cause 0x8007277C
        string classicSelector = BluetoothDevice.GetDeviceSelectorFromPairingState(true);
        var classicInfos = await DeviceInformation.FindAllAsync(classicSelector);
        DeviceInformation? pickedDev = null;
        if (!string.IsNullOrWhiteSpace(preferredName))
        {
            pickedDev = classicInfos.FirstOrDefault(i => i.Name.Contains(preferredName, StringComparison.OrdinalIgnoreCase));
        }
        pickedDev ??= classicInfos.FirstOrDefault(i => i.Name.Contains("iPhone", StringComparison.OrdinalIgnoreCase))
                      ?? classicInfos.FirstOrDefault();

        if (pickedDev != null)
        {
            using var btDev = await BluetoothDevice.FromIdAsync(pickedDev.Id);
            if (btDev != null)
            {
                var uncached = await btDev.GetRfcommServicesForIdAsync(
                    RfcommServiceId.FromUuid(serviceUuid),
                    BluetoothCacheMode.Uncached);
                if (uncached.Error == BluetoothError.Success && uncached.Services.Count > 0)
                {
                    return uncached.Services[0];
                }
            }
        }

        // Fallback to cached RFCOMM selector
        string selector = RfcommDeviceService.GetDeviceSelector(RfcommServiceId.FromUuid(serviceUuid));
        var infos = await DeviceInformation.FindAllAsync(selector);
        if (infos.Count == 0) return null;

        DeviceInformation? picked = null;
        if (!string.IsNullOrWhiteSpace(preferredName))
        {
            picked = infos.FirstOrDefault(i => i.Name.Contains(preferredName, StringComparison.OrdinalIgnoreCase));
        }
        picked ??= infos.FirstOrDefault(i => i.Name.Contains("iPhone", StringComparison.OrdinalIgnoreCase)) ?? infos[0];

        return await RfcommDeviceService.FromIdAsync(picked.Id);
    }

    public static List<object> ParseContactsVcf(string vcf)
    {
        var list = new List<object>();
        var blocks = Regex.Split(vcf, @"BEGIN:VCARD", RegexOptions.IgnoreCase);
        int idx = 0;

        foreach (var rawBlock in blocks)
        {
            if (!rawBlock.Contains("END:VCARD", StringComparison.OrdinalIgnoreCase)) continue;
            var unfolded = Regex.Replace(rawBlock, @"\r?\n[ \t]", "");
            var lines = unfolded.Split(new[] { "\r\n", "\n" }, StringSplitOptions.RemoveEmptyEntries);

            string? fn = null;
            string? nField = null;
            var phones = new List<string>();

            foreach (var line in lines)
            {
                int colon = line.IndexOf(':');
                if (colon <= 0) continue;
                string keyPart = line[..colon];
                string valPart = line[(colon + 1)..].Trim();
                bool isQp = keyPart.Contains("QUOTED-PRINTABLE", StringComparison.OrdinalIgnoreCase);
                string key = keyPart.Split(';')[0].ToUpperInvariant();

                if (key == "FN")
                {
                    fn = isQp ? DecodeQuotedPrintable(valPart) : valPart;
                }
                else if (key == "N")
                {
                    var decoded = isQp ? DecodeQuotedPrintable(valPart) : valPart;
                    nField = string.Join("", decoded.Split(';').Where(s => !string.IsNullOrWhiteSpace(s))).Trim();
                }
                else if (key == "TEL")
                {
                    var phone = valPart.Trim();
                    if (!string.IsNullOrWhiteSpace(phone) && !phones.Contains(phone))
                    {
                        phones.Add(phone);
                    }
                }
            }

            string name = !string.IsNullOrWhiteSpace(fn) ? fn : (!string.IsNullOrWhiteSpace(nField) ? nField : (phones.FirstOrDefault() ?? ""));
            if (string.IsNullOrWhiteSpace(name) && phones.Count == 0) continue;

            list.Add(new
            {
                id = $"pbap-{++idx}-{name}",
                name,
                phones
            });
        }

        return list;
    }

    public static List<object> ParseCallsVcf(string vcf)
    {
        var list = new List<object>();
        var blocks = Regex.Split(vcf, @"BEGIN:VCARD", RegexOptions.IgnoreCase);
        uint uid = 90000;

        foreach (var rawBlock in blocks)
        {
            if (!rawBlock.Contains("END:VCARD", StringComparison.OrdinalIgnoreCase)) continue;
            var unfolded = Regex.Replace(rawBlock, @"\r?\n[ \t]", "");
            var lines = unfolded.Split(new[] { "\r\n", "\n" }, StringSplitOptions.RemoveEmptyEntries);

            string? fn = null;
            string? tel = null;
            string status = "ended";
            string startedAt = DateTime.UtcNow.ToString("O");

            foreach (var line in lines)
            {
                int colon = line.IndexOf(':');
                if (colon <= 0) continue;
                string keyPart = line[..colon];
                string valPart = line[(colon + 1)..].Trim();
                bool isQp = keyPart.Contains("QUOTED-PRINTABLE", StringComparison.OrdinalIgnoreCase);
                string key = keyPart.Split(';')[0].ToUpperInvariant();

                if (key == "FN")
                {
                    fn = isQp ? DecodeQuotedPrintable(valPart) : valPart;
                }
                else if (key == "TEL" && string.IsNullOrWhiteSpace(tel))
                {
                    tel = valPart;
                }
                else if (key == "X-IRMC-CALL-DATETIME")
                {
                    if (keyPart.Contains("MISSED", StringComparison.OrdinalIgnoreCase)) status = "missed";
                    else if (keyPart.Contains("RECEIVED", StringComparison.OrdinalIgnoreCase)) status = "answered";
                    else status = "ended";

                    startedAt = ParseBtTimestamp(valPart);
                }
            }

            string caller = !string.IsNullOrWhiteSpace(fn) ? fn : (tel ?? "未知号码");
            list.Add(new
            {
                id = $"pbap-call-{startedAt}-{caller}",
                uid = ++uid,
                caller,
                subtitle = !string.IsNullOrWhiteSpace(tel) && tel != caller ? tel : "iPhone 通话记录",
                status,
                startedAt,
                durationSec = 0
            });
        }

        return list;
    }

    private sealed record MapMsgHeader(string Handle, string Subject, string SenderName, string SenderAddressing, string TimestampIso);

    private static List<MapMsgHeader> ParseMapListingXml(string xml)
    {
        var results = new List<MapMsgHeader>();
        try
        {
            var doc = XDocument.Parse(xml);
            foreach (var el in doc.Descendants("msg"))
            {
                string handle = el.Attribute("handle")?.Value ?? "";
                if (string.IsNullOrWhiteSpace(handle)) continue;
                string subject = el.Attribute("subject")?.Value ?? "";
                string senderName = el.Attribute("sender_name")?.Value ?? "";
                string senderAddr = el.Attribute("sender_addressing")?.Value ?? "未知发件人";
                string dt = el.Attribute("datetime")?.Value ?? "";

                results.Add(new MapMsgHeader(handle, subject, senderName, senderAddr, ParseBtTimestamp(dt)));
            }
        }
        catch
        {
            // ignore malformed xml
        }
        return results;
    }

    public static string ExtractBMessageBody(string bmsg)
    {
        var match = Regex.Match(bmsg, @"BEGIN:MSG\r?\n([\s\S]*?)\r?\nEND:MSG", RegexOptions.IgnoreCase);
        return match.Success ? match.Groups[1].Value.Trim() : string.Empty;
    }

    private static string ParseBtTimestamp(string raw)
    {
        if (DateTime.TryParseExact(
                raw.Trim(),
                new[] { "yyyyMMdd'T'HHmmss", "yyyyMMdd'T'HHmmss'Z'" },
                CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeLocal,
                out var dt))
        {
            return dt.ToUniversalTime().ToString("O");
        }
        return DateTime.UtcNow.ToString("O");
    }

    private static string DecodeQuotedPrintable(string input)
    {
        var bytes = new List<byte>();
        for (int i = 0; i < input.Length; i++)
        {
            if (input[i] == '=' && i + 2 < input.Length &&
                byte.TryParse(input.Substring(i + 1, 2), NumberStyles.HexNumber, CultureInfo.InvariantCulture, out byte b))
            {
                bytes.Add(b);
                i += 2;
            }
            else
            {
                bytes.Add((byte)input[i]);
            }
        }
        return Encoding.UTF8.GetString(bytes.ToArray());
    }
}
