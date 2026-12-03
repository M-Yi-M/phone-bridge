using System.Text;
using PhoneBridge.Ble.Protocol;
using Windows.Networking.Sockets;
using Windows.Storage.Streams;

namespace PhoneBridge.Ble.Services;

/// <summary>
/// Bluetooth Hands-Free Profile (HFP 1.7) RFCOMM client for outgoing ATD dialing and AT+CHUP hangup.
/// </summary>
public sealed class HfpCallService : IDisposable
{
    private static readonly Guid HfpAgServiceUuid = Guid.Parse("0000111F-0000-1000-8000-00805F9B34FB");

    private readonly SemaphoreSlim _hfpLock = new(1, 1);
    private StreamSocket? _socket;
    private DataWriter? _writer;
    private DataReader? _reader;
    private bool _slcReady;

    public static string SanitizeDialNumber(string raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            throw new ArgumentException("拨号号码不能为空。", nameof(raw));
        }

        foreach (char c in raw)
        {
            if (c == '\r' || c == '\n' || c == ';' || c == '\0' || char.IsControl(c))
            {
                throw new ArgumentException("拨号号码包含非法控制字符，已拒绝执行。", nameof(raw));
            }
        }

        var sb = new StringBuilder(raw.Length);
        foreach (char c in raw)
        {
            if (c == ' ' || c == '\t' || c == '\u00A0' || c == '-' || c == '(' || c == ')')
            {
                continue;
            }
            if (c == '+')
            {
                if (sb.Length != 0)
                {
                    throw new ArgumentException("拨号号码格式无效：+ 号仅允许出现在开头。", nameof(raw));
                }
                sb.Append(c);
            }
            else if (c >= '0' && c <= '9')
            {
                sb.Append(c);
            }
            else
            {
                throw new ArgumentException("拨号号码包含非法字符，仅允许数字与前导 + 号（已禁止 *、# 等 MMI/USSD 指令）。", nameof(raw));
            }
        }

        string cleaned = sb.ToString();
        bool hasDialableChar = cleaned.Any(ch => ch >= '0' && ch <= '9');
        if (!hasDialableChar)
        {
            throw new ArgumentException("拨号号码不能为空。", nameof(raw));
        }
        if (cleaned.Length > 32)
        {
            throw new ArgumentException("拨号号码长度超过上限（最多 32 位）。", nameof(raw));
        }

        return cleaned;
    }

    public static string FormatAtDialCommand(string sanitizedNumber)
    {
        string clean = SanitizeDialNumber(sanitizedNumber);
        return $"ATD{clean};\r";
    }

    public async Task DialAsync(string? requestId, string phoneNumber, string? callerName, string? preferredName = null)
    {
        string sanitized;
        string atCmd;
        try
        {
            sanitized = SanitizeDialNumber(phoneNumber);
            atCmd = FormatAtDialCommand(sanitized);
        }
        catch (ArgumentException ex)
        {
            EmitCallDialed(requestId, success: false, phoneNumber: phoneNumber ?? string.Empty, callerName, error: ex.Message);
            return;
        }

        if (!await _hfpLock.WaitAsync(TimeSpan.FromSeconds(3)))
        {
            EmitCallDialed(requestId, success: false, phoneNumber: sanitized, callerName, error: "HFP 拨号通道正忙，请稍后重试。");
            return;
        }

        try
        {
            using var overallCts = new CancellationTokenSource(TimeSpan.FromSeconds(14));
            bool reused = _socket != null && _slcReady;

            var (ok, status) = await ExecuteAtWithReconnectAsync(atCmd, TimeSpan.FromSeconds(6), preferredName, reused, overallCts.Token);
            if (ok)
            {
                JsonRpcWriter.EmitLog($"[HFP] 外呼拨号成功 -> {sanitized}");
                EmitCallDialed(requestId, success: true, phoneNumber: sanitized, callerName, error: null);
            }
            else
            {
                string phoneLabel = GetPhoneLabel(preferredName);
                string errMsg = status == "TIMEOUT"
                    ? $"HFP 拨号命令等待响应超时，请检查{phoneLabel}蓝牙连接状态。"
                    : $"{phoneLabel}拒绝了 HFP 拨号请求（{status}），请确认手机信号正常且未开启飞行模式。";
                JsonRpcWriter.EmitLog($"[HFP] 外呼拨号失败 -> {sanitized}: {status}");
                CloseConnection();
                EmitCallDialed(requestId, success: false, phoneNumber: sanitized, callerName, error: errMsg);
            }
        }
        catch (OperationCanceledException)
        {
            CloseConnection();
            JsonRpcWriter.EmitLog($"[HFP] 拨号超时 -> {sanitized}");
            EmitCallDialed(requestId, success: false, phoneNumber: sanitized, callerName,
                error: $"连接{GetPhoneLabel(preferredName)} HFP 免提通道超时，请确认经典蓝牙保持连接后重试。");
        }
        catch (Exception ex)
        {
            CloseConnection();
            JsonRpcWriter.EmitLog($"[HFP] 拨号异常: 0x{ex.HResult:X8} {ex.GetType().Name}: {ex.Message}");
            EmitCallDialed(requestId, success: false, phoneNumber: sanitized, callerName, error: FormatHfpError(ex, "拨号", preferredName));
        }
        finally
        {
            _hfpLock.Release();
        }
    }

    public async Task HangupAsync(string? requestId, string? preferredName = null)
    {
        if (!await _hfpLock.WaitAsync(TimeSpan.FromSeconds(3)))
        {
            EmitCallHangup(requestId, success: false, error: "HFP 通话通道正忙，请稍后重试。");
            return;
        }

        try
        {
            using var overallCts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
            bool reused = _socket != null && _slcReady;

            var (ok, status) = await ExecuteAtWithReconnectAsync("AT+CHUP\r", TimeSpan.FromSeconds(4), preferredName, reused, overallCts.Token);
            // Release HFP RFCOMM channel when idle after hangup so Windows audio is not held
            CloseConnection();

            if (ok)
            {
                JsonRpcWriter.EmitLog("[HFP] 已发送挂断指令 (AT+CHUP)");
                EmitCallHangup(requestId, success: true, error: null);
            }
            else
            {
                string errMsg = status == "TIMEOUT"
                    ? "HFP 挂断命令等待响应超时，请在手机端确认通话状态。"
                    : $"{GetPhoneLabel(preferredName)}返回挂断失败（{status}）。";
                JsonRpcWriter.EmitLog($"[HFP] 挂断失败: {status}");
                EmitCallHangup(requestId, success: false, error: errMsg);
            }
        }
        catch (OperationCanceledException)
        {
            CloseConnection();
            JsonRpcWriter.EmitLog("[HFP] 挂断超时");
            EmitCallHangup(requestId, success: false, error: $"HFP 挂断超时，请确认{GetPhoneLabel(preferredName)}经典蓝牙已连接。");
        }
        catch (Exception ex)
        {
            CloseConnection();
            JsonRpcWriter.EmitLog($"[HFP] 挂断异常: 0x{ex.HResult:X8} {ex.GetType().Name}: {ex.Message}");
            EmitCallHangup(requestId, success: false, error: FormatHfpError(ex, "挂断", preferredName));
        }
        finally
        {
            _hfpLock.Release();
        }
    }

    private async Task<(bool Ok, string Status)> ExecuteAtWithReconnectAsync(
        string command,
        TimeSpan responseTimeout,
        string? preferredName,
        bool allowStaleRetry,
        CancellationToken ct)
    {
        await EnsureConnectedAsync(preferredName, ct);
        try
        {
            return await SendAtAndAwaitResponseAsync(command, responseTimeout, ct);
        }
        catch (IOException) when (allowStaleRetry)
        {
            // Cached HFP socket was closed remotely; reconnect once cleanly
            CloseConnection();
            await EnsureConnectedAsync(preferredName, ct);
            return await SendAtAndAwaitResponseAsync(command, responseTimeout, ct);
        }
    }

    private async Task EnsureConnectedAsync(string? preferredName, CancellationToken ct)
    {
        if (_socket != null && _writer != null && _reader != null && _slcReady)
        {
            return;
        }

        CloseConnection();

        using var connectCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        connectCts.CancelAfter(TimeSpan.FromSeconds(8));
        var conn = await PbapMapService.ConnectRfcommAsync(HfpAgServiceUuid, preferredName, connectCts.Token);
        if (conn == null)
        {
            string phoneLabel = GetPhoneLabel(preferredName);
            throw new InvalidOperationException($"未发现{phoneLabel} HFP 免提通话服务（0x111F）。请确认{phoneLabel}已与电脑经典蓝牙配对并连接。");
        }

        var (socket, deviceName) = conn.Value;
        JsonRpcWriter.EmitLog($"[HFP] 已连接 HFP AG ({deviceName})，开始 SLC 握手...");

        _socket = socket;
        _writer = new DataWriter(socket.OutputStream);
        _reader = new DataReader(socket.InputStream)
        {
            InputStreamOptions = InputStreamOptions.Partial
        };

        try
        {
            await PerformSlcHandshakeAsync(ct);
        }
        catch
        {
            CloseConnection();
            throw;
        }
        _slcReady = true;
    }

    private async Task PerformSlcHandshakeAsync(CancellationToken ct)
    {
        string[] slcSteps =
        {
            "AT+BRSF=24\r",
            "AT+CIND=?\r",
            "AT+CIND?\r",
            "AT+CMER=3,0,0,1\r"
        };

        var perStepTimeout = TimeSpan.FromMilliseconds(1500);
        foreach (string step in slcSteps)
        {
            var (ok, status) = await SendAtAndAwaitResponseAsync(step, perStepTimeout, ct);
            if (!ok)
            {
                // Some iOS firmware versions return ERROR or omit responses for optional SLC queries;
                // continue as long as the RFCOMM stream stays open.
                JsonRpcWriter.EmitLog($"[HFP] SLC 步骤 {step.Trim()} 返回 {status}，继续完成握手。");
            }
        }
    }

    private async Task<(bool Ok, string Status)> SendAtAndAwaitResponseAsync(
        string command,
        TimeSpan timeout,
        CancellationToken ct)
    {
        if (_writer == null || _reader == null)
        {
            throw new IOException("HFP RFCOMM 流未初始化。");
        }

        // Drain any buffered unsolicited bytes before sending the next AT command
        if (_reader.UnconsumedBufferLength > 0)
        {
            _reader.ReadBuffer(_reader.UnconsumedBufferLength);
        }

        byte[] cmdBytes = Encoding.ASCII.GetBytes(command);
        _writer.WriteBytes(cmdBytes);
        await _writer.StoreAsync().AsTask(ct);

        using var stepCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        stepCts.CancelAfter(timeout);

        var responseBuffer = new StringBuilder();
        try
        {
            while (true)
            {
                uint loaded = await _reader.LoadAsync(512).AsTask(stepCts.Token);
                if (loaded == 0)
                {
                    throw new IOException("HFP RFCOMM 连接已被对端关闭。");
                }

                var chunk = new byte[loaded];
                _reader.ReadBytes(chunk);
                responseBuffer.Append(Encoding.ASCII.GetString(chunk));

                string raw = responseBuffer.ToString();
                int lastNewline = Math.Max(raw.LastIndexOf('\r'), raw.LastIndexOf('\n'));
                if (lastNewline < 0)
                {
                    continue;
                }

                string completedPart = raw[..lastNewline];
                var lines = completedPart.Split(new[] { '\r', '\n' }, StringSplitOptions.RemoveEmptyEntries);
                foreach (string rawLine in lines)
                {
                    string line = rawLine.Trim();
                    if (line.Equals("OK", StringComparison.OrdinalIgnoreCase))
                    {
                        return (true, "OK");
                    }
                    if (line.Equals("ERROR", StringComparison.OrdinalIgnoreCase) ||
                        line.Equals("NO CARRIER", StringComparison.OrdinalIgnoreCase) ||
                        line.Equals("BUSY", StringComparison.OrdinalIgnoreCase) ||
                        line.Equals("NO ANSWER", StringComparison.OrdinalIgnoreCase) ||
                        line.Equals("NO DIALTONE", StringComparison.OrdinalIgnoreCase) ||
                        line.StartsWith("+CME ERROR:", StringComparison.OrdinalIgnoreCase))
                    {
                        return (false, line);
                    }
                }
            }
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return (false, "TIMEOUT");
        }
    }

    private static string GetPhoneLabel(string? preferredName)
    {
        return !string.IsNullOrWhiteSpace(preferredName) &&
               BleDeviceService.DetectPlatform(preferredName) == "android"
            ? "手机"
            : "iPhone";
    }

    private static string FormatHfpError(Exception ex, string actionName, string? preferredName)
    {
        if (ex is InvalidOperationException)
        {
            return ex.Message;
        }

        string phoneLabel = GetPhoneLabel(preferredName);
        string reconnectHint = phoneLabel == "手机"
            ? "请在手机蓝牙设置中重新连接本机电脑"
            : "请在 iPhone「设置 → 蓝牙」中点击本机电脑重新连接";

        return ex.HResult switch
        {
            unchecked((int)0x80070005) =>
                $"Windows 系统内置免提音频驱动正在占用 HFP 通道（0x80070005 拒绝访问），导致无法{actionName}。可在 Windows「设备管理器 → 声音/蓝牙」中禁用该{phoneLabel}的「免提 AG 音频」后重试。",
            unchecked((int)0x8007277C) =>
                $"{phoneLabel}经典蓝牙当前未连接（0x8007277C）。{reconnectHint}后再{actionName}。",
            unchecked((int)0x8007274D) or unchecked((int)0x8007274C) =>
                $"连接{phoneLabel} HFP 免提通道被拒绝或超时（0x{ex.HResult:X8}），请确认经典蓝牙已连接且手机在附近。",
            _ =>
                $"HFP {actionName}失败（0x{ex.HResult:X8}）：{ex.Message}"
        };
    }

    private void CloseConnection()
    {
        _slcReady = false;
        try
        {
            _writer?.Dispose();
        }
        catch
        {
            // ignore writer cleanup errors during teardown
        }
        try
        {
            _reader?.Dispose();
        }
        catch
        {
            // ignore reader cleanup errors during teardown
        }
        try
        {
            _socket?.Dispose();
        }
        catch
        {
            // ignore socket cleanup errors during teardown
        }
        _writer = null;
        _reader = null;
        _socket = null;
    }

    private static void EmitCallDialed(string? requestId, bool success, string phoneNumber, string? callerName, string? error)
    {
        JsonRpcWriter.Emit(new
        {
            type = "call_dialed",
            requestId,
            success,
            phoneNumber,
            callerName,
            error,
            timestamp = DateTime.UtcNow.ToString("O")
        });
    }

    private static void EmitCallHangup(string? requestId, bool success, string? error)
    {
        JsonRpcWriter.Emit(new
        {
            type = "call_hangup",
            requestId,
            success,
            error,
            timestamp = DateTime.UtcNow.ToString("O")
        });
    }

    public void Dispose()
    {
        CloseConnection();
        _hfpLock.Dispose();
    }
}
