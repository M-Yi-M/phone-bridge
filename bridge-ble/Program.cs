using System.Text;
using System.Text.Json;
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
                await bleService.ListPairedDevicesAsync();
                break;
            case "connect":
                if (!string.IsNullOrWhiteSpace(cmd.DeviceId))
                {
                    await bleService.ConnectAsync(cmd.DeviceId);
                }
                break;
            case "disconnect":
                await bleService.DisconnectAsync();
                break;
            case "refresh_battery":
                await bleService.RefreshBatteryAsync();
                break;
            case "sync_history":
                _ = Task.Run(() => pbapMapService.SyncAllAsync());
                break;
            case "sync_sms_quick":
                _ = Task.Run(() => pbapMapService.SyncLatestSmsAsync());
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
                    await bleService.PerformNotificationActionAsync(cmd.Uid.Value, cmd.Action);
                }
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

    Console.WriteLine("ANCS_SELF_TEST_PASSED");
}

static void WriteTlv(MemoryStream ms, AncsNotificationAttributeId id, string value)
{
    byte[] bytes = Encoding.UTF8.GetBytes(value);
    ms.WriteByte((byte)id);
    ms.Write(BitConverter.GetBytes((ushort)bytes.Length));
    ms.Write(bytes);
}
