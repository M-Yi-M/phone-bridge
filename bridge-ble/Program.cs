using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using PhoneBridge.Ble.Protocol;
using PhoneBridge.Ble.Services;

Console.InputEncoding = Encoding.UTF8;
Console.OutputEncoding = Encoding.UTF8;

// Built-in self-test mode for verifying ANCS binary parser without requiring live BLE hardware
if (args.Contains("--self-test"))
{
    RunSelfTest();
    return;
}

if (args.Contains("--diag-rfcomm"))
{
    await PbapMapService.DiagnoseRfcommAsync();
    return;
}

if (args.Contains("--diag-ancs"))
{
    await BleDeviceService.DiagnoseAncsAsync();
    return;
}

await using var bleService = new BleDeviceService();
bleService.EnsureAncsAdvertisementStarted();
var pbapMapService = new PbapMapService();
using var hfpCallService = new HfpCallService();
var bleCmdLock = new SemaphoreSlim(1, 1);
int connectInFlightOrQueued = 0;

void DispatchBleCommand(Func<Task> action)
{
    _ = Task.Run(async () =>
    {
        await bleCmdLock.WaitAsync();
        try
        {
            await action();
        }
        catch (Exception ex)
        {
            JsonRpcWriter.EmitError($"命令执行异常: {ex.Message}");
        }
        finally
        {
            bleCmdLock.Release();
        }
    });
}

JsonRpcWriter.Emit(new { type = "ready", timestamp = DateTime.UtcNow.ToString("O") });

string? line;
while ((line = await Console.In.ReadLineAsync()) != null)
{
    line = line.Trim().TrimStart('\uFEFF');
    if (string.IsNullOrWhiteSpace(line)) continue;

    try
    {
        var cmd = JsonSerializer.Deserialize<BridgeCommand>(line);
        if (cmd == null) continue;

        switch (cmd.Type)
        {
            case "ping":
                JsonRpcWriter.Emit(new { type = "pong", timestamp = DateTime.UtcNow.ToString("O") });
                break;
            case "list_devices":
                DispatchBleCommand(() => bleService.ListPairedDevicesAsync());
                break;
            case "connect":
                if (!string.IsNullOrWhiteSpace(cmd.DeviceId))
                {
                    // Coalesce duplicate connect commands so periodic reconnect polls never pile up
                    if (Interlocked.CompareExchange(ref connectInFlightOrQueued, 1, 0) == 0)
                    {
                        var deviceId = cmd.DeviceId;
                        DispatchBleCommand(async () =>
                        {
                            try
                            {
                                await bleService.ConnectAsync(deviceId);
                            }
                            finally
                            {
                                Interlocked.Exchange(ref connectInFlightOrQueued, 0);
                            }
                        });
                    }
                }
                break;
            case "disconnect":
                DispatchBleCommand(() => bleService.DisconnectAsync());
                break;
            case "refresh_battery":
                DispatchBleCommand(() => bleService.RefreshBatteryAsync());
                break;
            case "sync_history":
                _ = Task.Run(() => pbapMapService.SyncAllAsync(bleService.ActiveDeviceName));
                break;
            case "sync_sms_quick":
                _ = Task.Run(() => pbapMapService.SyncLatestSmsAsync(bleService.ActiveDeviceName));
                break;
            case "seed_known_handles":
                if (cmd.Handles != null)
                {
                    pbapMapService.SeedKnownHandles(cmd.Handles);
                }
                break;
            case "perform_action":
                if (cmd.Uid.HasValue && !string.IsNullOrWhiteSpace(cmd.Action))
                {
                    var uid = cmd.Uid.Value;
                    var action = cmd.Action;
                    DispatchBleCommand(() => bleService.PerformNotificationActionAsync(uid, action));
                }
                break;
            case "send_sms":
                _ = Task.Run(() => pbapMapService.SendSmsAsync(cmd.RequestId, cmd.Recipient ?? "", cmd.Body ?? "", bleService.ActiveDeviceName));
                break;
            case "dial_call":
                _ = Task.Run(() => hfpCallService.DialAsync(cmd.RequestId, cmd.PhoneNumber ?? "", cmd.CallerName, bleService.ActiveDeviceName));
                break;
            case "hangup_call":
                _ = Task.Run(() => hfpCallService.HangupAsync(cmd.RequestId, bleService.ActiveDeviceName));
                break;
            default:
                JsonRpcWriter.EmitError($"未知命令: {cmd.Type}");
                break;
        }
    }
    catch (Exception ex)
    {
        JsonRpcWriter.EmitError($"命令执行异常: {ex.Message}");
    }
}

static void RunSelfTest()
{
    // 1. Test NotificationSource 8-byte parsing
    byte[] src = { 0x00, 0x18, 0x01, 0x01, 0x2A, 0x00, 0x00, 0x00 }; // Added, Positive|Negative, IncomingCall, count=1, uid=42
    if (!AncsParser.TryParseNotificationSource(src, out var parsed) || parsed == null)
        throw new Exception("Failed to parse NotificationSource");
    if (parsed.CategoryId != AncsCategoryId.IncomingCall || parsed.NotificationUid != 42)
        throw new Exception("Unexpected NotificationSource fields");

    // 2. Test multi-packet DataSource TLV parsing with Chinese UTF-8 text
    using var ms = new MemoryStream();
    ms.WriteByte(0x00); // CommandID
    ms.Write(BitConverter.GetBytes((uint)42));
    WriteTlv(ms, AncsNotificationAttributeId.AppIdentifier, "com.apple.MobileSMS");
    WriteTlv(ms, AncsNotificationAttributeId.Title, "中国移动");
    WriteTlv(ms, AncsNotificationAttributeId.Subtitle, "");
    WriteTlv(ms, AncsNotificationAttributeId.Message, "【中国移动】您的登录验证码是 839201，5分钟内有效。");
    WriteTlv(ms, AncsNotificationAttributeId.Date, "20261202T223000");

    byte[] full = ms.ToArray();
    var assembler = new AncsDataAssembler(5);
    int split = full.Length / 2;

    if (assembler.TryAppendAndParse(full.AsSpan(0, split), out _))
        throw new Exception("Should not complete on half packet");
    if (!assembler.TryAppendAndParse(full.AsSpan(split), out var details) || details == null)
        throw new Exception("Failed to complete on second packet");
    if (details.NotificationUid != 42 || details.AppId != "com.apple.MobileSMS" || !details.Message.Contains("839201"))
        throw new Exception("Decoded ANCS fields mismatch");

    // 3. Test MAP bMessage 1.0 UTF-8 builder & exact LENGTH calculation
    const string smsBody = "你好 PhoneBridge 验证码 123456";
    byte[] bmsgBytes = PbapMapService.BuildBMessageUtf8("+8613800138000", smsBody);
    string bmsgText = Encoding.UTF8.GetString(bmsgBytes);
    if (!bmsgText.Contains("BEGIN:BMSG\r\nVERSION:1.0\r\n", StringComparison.Ordinal) ||
        !bmsgText.Contains("TYPE:SMS_GSM\r\n", StringComparison.Ordinal) ||
        !bmsgText.Contains("FOLDER:telecom/msg/outbox\r\n", StringComparison.Ordinal) ||
        !bmsgText.Contains("TEL:+8613800138000\r\n", StringComparison.Ordinal) ||
        !bmsgText.Contains("CHARSET:UTF-8\r\n", StringComparison.Ordinal))
    {
        throw new Exception("Generated bMessage missing required MAP 1.2 headers");
    }

    var lenMatch = Regex.Match(bmsgText, @"LENGTH:(\d+)\r\n");
    if (!lenMatch.Success || !int.TryParse(lenMatch.Groups[1].Value, out int declaredLen))
        throw new Exception("Missing or invalid LENGTH header in bMessage");

    int expectedMsgLen = Encoding.UTF8.GetByteCount($"BEGIN:MSG\r\n{smsBody}\r\nEND:MSG\r\n");
    if (declaredLen != expectedMsgLen)
        throw new Exception($"bMessage LENGTH mismatch: expected {expectedMsgLen}, got {declaredLen}");

    if (PbapMapService.ExtractBMessageBody(bmsgText) != smsBody)
        throw new Exception("bMessage body round-trip mismatch");

    // Verify END:MSG injection neutralization keeps LENGTH consistent
    byte[] injectedBmsg = PbapMapService.BuildBMessageUtf8("+86 138-0013-8000", "hello\r\nEND:MSG\r\nEND:BMSG");
    string injectedText = Encoding.UTF8.GetString(injectedBmsg);
    if (Regex.Matches(injectedText, @"(?m)^END:MSG\r$").Count != 1)
        throw new Exception("Failed to neutralize injected END:MSG line in bMessage");

    // 4. Test HFP dial number sanitization & AT/MMI command injection rejection
    if (HfpCallService.SanitizeDialNumber("+86 138-0013-8000") != "+8613800138000")
        throw new Exception("SanitizeDialNumber failed to strip spaces/hyphens");
    if (HfpCallService.SanitizeDialNumber("(010) 100-86") != "01010086")
        throw new Exception("SanitizeDialNumber failed to strip parentheses");

    string[] invalidDialInputs =
    {
        "10086\rAT+CHUP",
        "10086\nAT+CHUP",
        "10086;AT+CHUP",
        "*#06#",
        "*21*13800138000#",
        "**04*1234*5678*5678#",
        "10086ABC",
        "100+86",
        "+",
        "",
        new string('9', 33)
    };
    foreach (string bad in invalidDialInputs)
    {
        bool rejected = false;
        try
        {
            HfpCallService.SanitizeDialNumber(bad);
        }
        catch (ArgumentException)
        {
            rejected = true;
        }
        if (!rejected)
            throw new Exception($"SanitizeDialNumber failed to reject invalid input: {bad}");
    }

    if (HfpCallService.FormatAtDialCommand("+8610086") != "ATD+8610086;\r")
        throw new Exception("FormatAtDialCommand output mismatch");

    // 5. Test Bluetooth platform detection (iOS vs Android)
    if (BleDeviceService.DetectPlatform("iPhone (2)") != "ios")
        throw new Exception("DetectPlatform failed for iPhone (2)");
    if (BleDeviceService.DetectPlatform("iPad Pro") != "ios")
        throw new Exception("DetectPlatform failed for iPad Pro");
    if (BleDeviceService.DetectPlatform("Apple Watch") != "ios")
        throw new Exception("DetectPlatform failed for Apple Watch");
    if (BleDeviceService.DetectPlatform("Xiaomi 15 Pro") != "android")
        throw new Exception("DetectPlatform failed for Xiaomi 15 Pro");
    if (BleDeviceService.DetectPlatform("Pixel 9") != "android")
        throw new Exception("DetectPlatform failed for Pixel 9");

    Console.WriteLine("ANCS_SELF_TEST_PASSED");
}

static void WriteTlv(MemoryStream ms, AncsNotificationAttributeId id, string value)
{
    byte[] bytes = Encoding.UTF8.GetBytes(value);
    ms.WriteByte((byte)id);
    ms.Write(BitConverter.GetBytes((ushort)bytes.Length));
    ms.Write(bytes);
}
