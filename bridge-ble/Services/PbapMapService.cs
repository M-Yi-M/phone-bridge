using System.Globalization;
using System.Runtime.ExceptionServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Xml.Linq;
using PhoneBridge.Ble.Protocol;
using Windows.Devices.Bluetooth;
using Windows.Devices.Bluetooth.Rfcomm;
using Windows.Devices.Enumeration;
using Windows.Networking;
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
    private readonly object _bgCtsLock = new();
    private CancellationTokenSource? _bgIncrementalCts;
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
        // Request top 50 listing headers (~5KB XML) sorted newest-first so iOS MAP ordering quirks never miss brand-new messages,
        // while still only fetching bMessage bodies for brand-new unseen handles.
        await SyncMapSmsAsync(preferredDeviceName, maxCount: 25, listCount: 50, incremental: true);
    }

    public async Task SendSmsAsync(string? requestId, string recipient, string body, string? preferredName = null)
    {
        string cleanRecipient;
        byte[] bmsgBytes;
        try
        {
            cleanRecipient = SanitizePhoneNumber(recipient);
            bmsgBytes = BuildBMessageUtf8(cleanRecipient, body);
        }
        catch (ArgumentException ex)
        {
            EmitSmsSent(requestId, success: false, recipient: recipient ?? string.Empty, body: body ?? string.Empty, handle: null, error: ex.Message);
            return;
        }

        // Preempt any in-flight background incremental SMS sync so it releases _mapLock immediately.
        CancellationTokenSource? bgCtsToCancel;
        lock (_bgCtsLock)
        {
            bgCtsToCancel = _bgIncrementalCts;
        }
        if (bgCtsToCancel != null)
        {
            try
            {
                bgCtsToCancel.Cancel();
            }
            catch (ObjectDisposedException)
            {
                // Background incremental sync already finished and disposed its CTS.
            }
        }

        if (!await _mapLock.WaitAsync(TimeSpan.FromSeconds(6)))
        {
            EmitSmsSent(requestId, success: false, recipient: cleanRecipient, body: body, handle: null, error: "短信同步通道正忙，请稍后重试。");
            return;
        }

        bool scheduleReplyPoll = false;
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(20));
            var conn = await ConnectRfcommAsync(MapMasServiceUuid, preferredName, cts.Token);
            bool isAndroid = IsAndroidTarget(preferredName);
            string phoneLabel = isAndroid ? "手机" : "iPhone";
            string mapPermHint = isAndroid
                ? "请在手机蓝牙设置中开启「消息/短信访问」权限并保持连接"
                : "请在 iPhone「设置 → 蓝牙」详情中开启「共享系统通知」并保持连接";

            if (conn == null)
            {
                EmitSmsSent(requestId, success: false, recipient: cleanRecipient, body: body, handle: null,
                    error: $"未发现 MAP 短信服务。{mapPermHint}。");
                return;
            }

            var (socket, deviceName) = conn.Value;
            JsonRpcWriter.EmitLog($"[MAP] 正在通过 PushMessage 向 {cleanRecipient} 发送短信 ({deviceName})...");

            using var obex = new ObexClient(socket);
            if (!await obex.ConnectAsync(MapTargetUuid, cts.Token))
            {
                EmitSmsSent(requestId, success: false, recipient: cleanRecipient, body: body, handle: null,
                    error: $"MAP OBEX 握手被拒绝，{mapPermHint}。");
                return;
            }

            bool enteredTelecom = await obex.SetPathAsync("telecom", false, cts.Token);
            bool enteredMsg = enteredTelecom && await obex.SetPathAsync("msg", false, cts.Token);
            if (!enteredMsg)
            {
                await obex.DisconnectAsync(cts.Token);
                EmitSmsSent(requestId, success: false, recipient: cleanRecipient, body: body, handle: null,
                    error: $"无法进入 {phoneLabel} MAP 短信目录（telecom/msg），{mapPermHint}。");
                return;
            }

            // AppParams: Transparent=0 (0x0B, 1, 0), Charset=UTF-8 (0x14, 1, 1)
            byte[] pushParams = { 0x0B, 0x01, 0x00, 0x14, 0x01, 0x01 };
            var (ok, respCode, returnedHandle) = await obex.PutAsync(
                "x-bt/message",
                "outbox",
                bmsgBytes,
                appParams: pushParams,
                ct: cts.Token);

            if (ok)
            {
                if (!string.IsNullOrWhiteSpace(returnedHandle))
                {
                    lock (_knownHandles)
                    {
                        _knownHandles.Add(returnedHandle);
                    }
                }

                scheduleReplyPoll = true;
                JsonRpcWriter.EmitLog($"[MAP] 短信发送成功 -> {cleanRecipient}" + (returnedHandle != null ? $" (handle={returnedHandle})" : string.Empty));
                EmitSmsSent(requestId, success: true, recipient: cleanRecipient, body: body, handle: returnedHandle, error: null);
            }
            else
            {
                string errMsg = respCode switch
                {
                    0xC1 or 0xC3 => $"{phoneLabel}拒绝了短信发送请求（OBEX 0x{respCode:X2}）。{mapPermHint}，并解锁手机后重试。",
                    0xC0 or 0xD1 => $"当前设备暂不支持该 MAP 推送请求（OBEX 0x{respCode:X2}）。",
                    _ => $"MAP PushMessage 发送失败（OBEX 状态码 0x{respCode:X2}），请检查手机信号与蓝牙连接。"
                };
                JsonRpcWriter.EmitLog($"[MAP] 短信发送失败 -> {cleanRecipient}: OBEX 0x{respCode:X2}");
                EmitSmsSent(requestId, success: false, recipient: cleanRecipient, body: body, handle: null, error: errMsg);
            }

            // Emit sms_sent immediately after PutAsync so a slow or silent iOS OBEX Disconnect
            // never delays or falsely fails an already-delivered SMS.
            try
            {
                using var disconnectCts = new CancellationTokenSource(TimeSpan.FromSeconds(2));
                await obex.DisconnectAsync(disconnectCts.Token);
            }
            catch
            {
                // Ignore disconnect errors/timeouts after result has already been emitted
            }
        }
        catch (OperationCanceledException)
        {
            string phoneLabel = IsAndroidTarget(preferredName) ? "手机" : "iPhone";
            JsonRpcWriter.EmitLog($"[MAP] 短信发送超时 -> {cleanRecipient}");
            EmitSmsSent(requestId, success: false, recipient: cleanRecipient, body: body, handle: null,
                error: $"通过蓝牙发送短信超时，请确认{phoneLabel}经典蓝牙保持连接后重试。");
        }
        catch (Exception ex)
        {
            bool isAndroid = IsAndroidTarget(preferredName);
            string phoneLabel = isAndroid ? "手机" : "iPhone";
            string reconnectHint = isAndroid
                ? "请在手机蓝牙设置中重新连接本机电脑后再发送。"
                : "请在 iPhone「设置 → 蓝牙」中点击本机电脑重新连接后再发送。";
            string permHint = isAndroid
                ? "请确认手机经典蓝牙已连接并已授权短信访问。"
                : "请确认 iPhone 经典蓝牙已连接并开启「共享系统通知」。";
            JsonRpcWriter.EmitLog($"[MAP] 短信发送异常: 0x{ex.HResult:X8} {ex.GetType().Name}: {ex.Message}");
            string errMsg = ex.HResult switch
            {
                unchecked((int)0x8007277C) => $"{phoneLabel}经典蓝牙当前未连接（0x8007277C）。{reconnectHint}",
                unchecked((int)0x80070005) => "蓝牙 MAP 通道访问被拒绝（0x80070005），请检查 Windows 蓝牙权限与连接状态。",
                _ => $"发送短信失败（0x{ex.HResult:X8}）：{ex.Message}。{permHint}"
            };
            EmitSmsSent(requestId, success: false, recipient: cleanRecipient, body: body, handle: null, error: errMsg);
        }
        finally
        {
            _mapLock.Release();
        }

        if (scheduleReplyPoll)
        {
            _ = Task.Run(async () =>
            {
                try
                {
                    await Task.Delay(TimeSpan.FromSeconds(4));
                    await SyncLatestSmsAsync(preferredName);
                }
                catch (Exception ex)
                {
                    JsonRpcWriter.EmitLog($"[MAP] 发信后自动拉取回执异常: {ex.Message}");
                }
            });
        }
    }

    private static void EmitSmsSent(string? requestId, bool success, string recipient, string body, string? handle, string? error)
    {
        JsonRpcWriter.Emit(new
        {
            type = "sms_sent",
            requestId,
            success,
            recipient,
            body,
            handle,
            error,
            timestamp = DateTime.UtcNow.ToString("O")
        });
    }

    private static bool IsAndroidTarget(string? preferredName)
    {
        return !string.IsNullOrWhiteSpace(preferredName) &&
               BleDeviceService.DetectPlatform(preferredName) == "android";
    }

    private async Task SyncPbapAsync(string? preferredName)
    {
        try
        {
            using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(25));
            var conn = await ConnectRfcommAsync(PbapPseServiceUuid, preferredName, cts.Token);
            string pbapHint = IsAndroidTarget(preferredName)
                ? "请在手机蓝牙详情中开启「联系人/通话记录共享」"
                : "请在 iPhone 蓝牙详情中开启「同步通讯录」";

            if (conn == null)
            {
                JsonRpcWriter.EmitLog($"未发现 PBAP 电话簿服务。{pbapHint}。");
                return;
            }

            var (socket, deviceName) = conn.Value;
            JsonRpcWriter.EmitLog($"正在通过 PBAP 同步通讯录与通话记录 ({deviceName})...");

            using var obex = new ObexClient(socket);
            if (!await obex.ConnectAsync(PbapTargetUuid, cts.Token))
            {
                JsonRpcWriter.EmitLog($"PBAP OBEX 握手被拒绝，{pbapHint}。");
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

    private async Task SyncMapSmsAsync(string? preferredName, ushort maxCount = 25, ushort listCount = 50, bool incremental = false)
    {
        if (!await _mapLock.WaitAsync(0))
        {
            return;
        }
        CancellationTokenSource? bgCts = null;
        if (incremental)
        {
            bgCts = new CancellationTokenSource();
            lock (_bgCtsLock)
            {
                _bgIncrementalCts = bgCts;
            }
        }
        try
        {
            if (!incremental)
                JsonRpcWriter.EmitLog($"[MAP] 开始连接服务 (incremental={incremental})");
            using var timeoutCts = new CancellationTokenSource(TimeSpan.FromSeconds(incremental ? 15 : 30));
            using var cts = bgCts != null
                ? CancellationTokenSource.CreateLinkedTokenSource(timeoutCts.Token, bgCts.Token)
                : CancellationTokenSource.CreateLinkedTokenSource(timeoutCts.Token);
            var conn = await ConnectRfcommAsync(MapMasServiceUuid, preferredName, cts.Token);
            string mapHint = IsAndroidTarget(preferredName)
                ? "请在手机蓝牙设置中开启「消息/短信访问」权限"
                : "iPhone 需在蓝牙详情中开启「共享系统通知」";
            if (conn == null)
            {
                if (!incremental)
                {
                    JsonRpcWriter.EmitLog($"未发现 MAP 短信访问服务（{mapHint}）。");
                }
                else
                {
                    LogIncrementalErrorOnce("no_service", "后台增量检测未发现 MAP 短信访问服务（后续相同错误将静默直至恢复）。");
                }
                return;
            }

            var (socket, deviceName) = conn.Value;
            if (!incremental)
                JsonRpcWriter.EmitLog($"[MAP] 已连接 RFCOMM ({deviceName})，正在执行 OBEX 握手...");

            using var obex = new ObexClient(socket);
            if (!await obex.ConnectAsync(MapTargetUuid, cts.Token))
            {
                if (!incremental)
                {
                    JsonRpcWriter.EmitLog($"MAP OBEX 握手被拒绝，{mapHint}。");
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

            // MaxListCount = effectiveListCount (tag 0x01, len 2, big-endian)
            ushort effectiveListCount = Math.Max(listCount, maxCount);
            byte[] listParams = { 0x01, 0x02, (byte)(effectiveListCount >> 8), (byte)(effectiveListCount & 0xFF) };
            var listingBytes = await obex.GetAsync("x-bt/MAP-msg-listing", "inbox", listParams, cts.Token);
            if (listingBytes == null || listingBytes.Length == 0)
            {
                await obex.DisconnectAsync(cts.Token);
                return;
            }

            // ParseMapListingXml returns headers sorted newest-first so brand-new SMS are always prioritized
            var headers = ParseMapListingXml(Encoding.UTF8.GetString(listingBytes));
            if (!incremental)
                JsonRpcWriter.EmitLog($"MAP listing 返回 {headers.Count} 条，最新 1 条: {(headers.FirstOrDefault()?.TimestampIso ?? "none")} handle={headers.FirstOrDefault()?.Handle}");

            // True incremental: filter out handles we already synced previously
            List<MapMsgHeader> toFetch;
            lock (_knownHandles)
            {
                var unseen = headers
                    .Where(h => !_knownHandles.Contains(h.Handle))
                    .ToList();
                toFetch = unseen.Take(maxCount).ToList();

                // On full initial sync, mark older overflow handles beyond maxCount as known
                // so subsequent incremental polls don't re-surface ancient messages as new notifications.
                if (!incremental && unseen.Count > maxCount)
                {
                    foreach (var skipped in unseen.Skip(maxCount))
                    {
                        _knownHandles.Add(skipped.Handle);
                    }
                }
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
                catch (Exception) when (!cts.IsCancellationRequested)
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
                    senderAddress = h.SenderAddressing,
                    body,
                    timestamp = h.TimestampIso
                });
            }

            if (!incremental)
                JsonRpcWriter.EmitLog($"MAP 增量同步完成：新增 {smsList.Count} 条短信。");
            JsonRpcWriter.Emit(new { type = "sms_synced", smsList, incremental, timestamp = DateTime.UtcNow.ToString("O") });
            await obex.DisconnectAsync(cts.Token);
        }
        catch (Exception) when (bgCts is { IsCancellationRequested: true })
        {
            // Preempted by interactive SendSmsAsync; return silently without logging a disconnect error.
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
            if (bgCts != null)
            {
                lock (_bgCtsLock)
                {
                    if (ReferenceEquals(_bgIncrementalCts, bgCts))
                    {
                        _bgIncrementalCts = null;
                    }
                }
                bgCts.Dispose();
            }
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

    internal static async Task<(StreamSocket Socket, string DeviceName)?> ConnectRfcommAsync(
        Guid serviceUuid,
        string? preferredName,
        CancellationToken ct)
    {
        Exception? primaryError = null;
        bool foundAnyCandidate = false;

        string classicSelector = BluetoothDevice.GetDeviceSelectorFromPairingState(true);
        var classicInfos = await DeviceInformation.FindAllAsync(classicSelector).AsTask(ct);

        var candidates = new List<DeviceInformation>();
        if (!string.IsNullOrWhiteSpace(preferredName))
        {
            candidates.AddRange(classicInfos.Where(i => string.Equals(i.Name, preferredName, StringComparison.OrdinalIgnoreCase)));
            candidates.AddRange(classicInfos.Where(i =>
                !string.Equals(i.Name, preferredName, StringComparison.OrdinalIgnoreCase) &&
                i.Name.Contains(preferredName, StringComparison.OrdinalIgnoreCase)));
        }
        if (candidates.Count == 0)
        {
            candidates.AddRange(classicInfos.Where(i => i.Name.Contains("iPhone", StringComparison.OrdinalIgnoreCase)));
            candidates.AddRange(classicInfos.Where(i => !i.Name.Contains("iPhone", StringComparison.OrdinalIgnoreCase)));
        }

        BluetoothDevice? btDev = null;
        string pickedFallbackName = string.Empty;
        try
        {
            foreach (var candidate in candidates)
            {
                var dev = await BluetoothDevice.FromIdAsync(candidate.Id).AsTask(ct);
                if (dev == null) continue;

                if (dev.ConnectionStatus == BluetoothConnectionStatus.Connected)
                {
                    btDev?.Dispose();
                    btDev = dev;
                    pickedFallbackName = candidate.Name;
                    break;
                }

                if (btDev == null)
                {
                    btDev = dev;
                    pickedFallbackName = candidate.Name;
                }
                else
                {
                    dev.Dispose();
                }
            }

            if (btDev != null)
            {
                foundAnyCandidate = true;
                string deviceName = string.IsNullOrWhiteSpace(btDev.Name) ? pickedFallbackName : btDev.Name;

                // 1. Direct UUID connect FIRST via btDev.HostName + "{uuid}" (fastest path on Windows 11 + iPhone/Android, <1s)
                if (btDev.HostName != null)
                {
                    try
                    {
                        using var directCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
                        directCts.CancelAfter(TimeSpan.FromSeconds(5));
                        var socket = await TryConnectSocketAsync(btDev.HostName, $"{{{serviceUuid}}}", directCts.Token);
                        return (socket, deviceName);
                    }
                    catch (Exception ex) when (!ct.IsCancellationRequested)
                    {
                        primaryError = ex;
                    }
                }

                // 2. Fallback to live Uncached SDP service discovery
                RfcommDeviceServicesResult? uncached = null;
                try
                {
                    uncached = await btDev.GetRfcommServicesForIdAsync(
                        RfcommServiceId.FromUuid(serviceUuid),
                        BluetoothCacheMode.Uncached).AsTask(ct);

                    if (uncached.Error == BluetoothError.Success && uncached.Services.Count > 0)
                    {
                        var svc = uncached.Services[0];
                        var socket = await TryConnectSocketAsync(svc.ConnectionHostName, svc.ConnectionServiceName, ct);
                        return (socket, deviceName);
                    }
                }
                catch (Exception ex) when (!ct.IsCancellationRequested)
                {
                    if (primaryError == null || (primaryError is OperationCanceledException && ex is not OperationCanceledException))
                    {
                        primaryError = ex;
                    }
                }
                finally
                {
                    if (uncached != null)
                    {
                        foreach (var svc in uncached.Services)
                        {
                            svc.Dispose();
                        }
                    }
                }
            }
        }
        finally
        {
            btDev?.Dispose();
        }

        // 3. Last-resort fallback to cached RFCOMM selector
        string selector = RfcommDeviceService.GetDeviceSelector(RfcommServiceId.FromUuid(serviceUuid));
        var infos = await DeviceInformation.FindAllAsync(selector).AsTask(ct);
        if (infos.Count > 0)
        {
            DeviceInformation? picked = null;
            if (!string.IsNullOrWhiteSpace(preferredName))
            {
                picked = infos.FirstOrDefault(i => string.Equals(i.Name, preferredName, StringComparison.OrdinalIgnoreCase))
                         ?? infos.FirstOrDefault(i => i.Name.Contains(preferredName, StringComparison.OrdinalIgnoreCase));
            }
            picked ??= infos.FirstOrDefault(i => i.Name.Contains("iPhone", StringComparison.OrdinalIgnoreCase)) ?? infos[0];

            using var cachedSvc = await RfcommDeviceService.FromIdAsync(picked.Id).AsTask(ct);
            if (cachedSvc != null)
            {
                foundAnyCandidate = true;
                string deviceName = !string.IsNullOrWhiteSpace(cachedSvc.Device?.Name) ? cachedSvc.Device.Name : picked.Name;
                try
                {
                    var socket = await TryConnectSocketAsync(cachedSvc.ConnectionHostName, cachedSvc.ConnectionServiceName, ct);
                    return (socket, deviceName);
                }
                catch (Exception ex) when (!ct.IsCancellationRequested)
                {
                    if (primaryError == null || (primaryError is OperationCanceledException && ex is not OperationCanceledException))
                    {
                        primaryError = ex;
                    }
                }
            }
        }

        if (primaryError != null)
        {
            ExceptionDispatchInfo.Capture(primaryError).Throw();
        }

        return foundAnyCandidate ? throw new IOException("无法建立蓝牙 RFCOMM 连接。") : null;
    }

    private static async Task<StreamSocket> TryConnectSocketAsync(
        HostName hostName,
        string serviceName,
        CancellationToken ct)
    {
        var socket = new StreamSocket();
        try
        {
            await socket.ConnectAsync(
                hostName,
                serviceName,
                SocketProtectionLevel.BluetoothEncryptionAllowNullAuthentication).AsTask(ct);
            return socket;
        }
        catch
        {
            socket.Dispose();
            throw;
        }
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
        return results
            .OrderByDescending(r => r.TimestampIso, StringComparer.Ordinal)
            .ToList();
    }

    public static string SanitizePhoneNumber(string raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
        {
            throw new ArgumentException("收件人号码不能为空。", nameof(raw));
        }

        foreach (char c in raw)
        {
            if (c == '\r' || c == '\n' || c == ';' || c == '\0' || char.IsControl(c))
            {
                throw new ArgumentException("收件人号码包含非法控制字符。", nameof(raw));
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
                    throw new ArgumentException("收件人号码格式无效：+ 号仅允许出现在开头。", nameof(raw));
                }
                sb.Append(c);
            }
            else if (c >= '0' && c <= '9')
            {
                sb.Append(c);
            }
            else
            {
                throw new ArgumentException("收件人号码格式无效，仅允许数字与前导 + 号。", nameof(raw));
            }
        }

        string cleaned = sb.ToString();
        bool hasDigit = cleaned.Any(ch => ch >= '0' && ch <= '9');
        if (!hasDigit)
        {
            throw new ArgumentException("收件人号码不能为空。", nameof(raw));
        }
        if (cleaned.Length > 32)
        {
            throw new ArgumentException("收件人号码长度超过上限（最多 32 位）。", nameof(raw));
        }

        return cleaned;
    }

    public static byte[] BuildBMessageUtf8(string recipient, string body)
    {
        string cleanRecipient = SanitizePhoneNumber(recipient);
        if (string.IsNullOrWhiteSpace(body))
        {
            throw new ArgumentException("短信正文不能为空。", nameof(body));
        }

        // Normalize all line endings to CRLF and remove null bytes
        string normalizedBody = body
            .Replace("\0", string.Empty)
            .Replace("\r\n", "\n")
            .Replace("\r", "\n")
            .Replace("\n", "\r\n");

        // Neutralize any injected END:MSG line to prevent premature bMessage body termination
        normalizedBody = Regex.Replace(normalizedBody, @"(?im)^END:MSG\b", "END: MSG");

        string msgSection = $"BEGIN:MSG\r\n{normalizedBody}\r\nEND:MSG\r\n";
        byte[] msgSectionBytes = Encoding.UTF8.GetBytes(msgSection);

        var header = new StringBuilder();
        header.Append("BEGIN:BMSG\r\n");
        header.Append("VERSION:1.0\r\n");
        header.Append("STATUS:READ\r\n");
        header.Append("TYPE:SMS_GSM\r\n");
        header.Append("FOLDER:telecom/msg/outbox\r\n");
        header.Append("BEGIN:BENV\r\n");
        header.Append("BEGIN:VCARD\r\n");
        header.Append("VERSION:2.1\r\n");
        header.Append("N:;;;;\r\n");
        header.Append("TEL:").Append(cleanRecipient).Append("\r\n");
        header.Append("END:VCARD\r\n");
        header.Append("BEGIN:BBODY\r\n");
        header.Append("CHARSET:UTF-8\r\n");
        header.Append("LENGTH:").Append(msgSectionBytes.Length).Append("\r\n");

        const string footer = "END:BBODY\r\nEND:BENV\r\nEND:BMSG\r\n";

        byte[] headerBytes = Encoding.UTF8.GetBytes(header.ToString());
        byte[] footerBytes = Encoding.UTF8.GetBytes(footer);

        var result = new byte[headerBytes.Length + msgSectionBytes.Length + footerBytes.Length];
        Buffer.BlockCopy(headerBytes, 0, result, 0, headerBytes.Length);
        Buffer.BlockCopy(msgSectionBytes, 0, result, headerBytes.Length, msgSectionBytes.Length);
        Buffer.BlockCopy(footerBytes, 0, result, headerBytes.Length + msgSectionBytes.Length, footerBytes.Length);
        return result;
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
