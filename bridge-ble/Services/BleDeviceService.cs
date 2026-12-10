using System.Collections.Concurrent;
using System.Runtime.InteropServices.WindowsRuntime;
using PhoneBridge.Ble.Protocol;
using Windows.Devices.Bluetooth;
using Windows.Devices.Bluetooth.Advertisement;
using Windows.Devices.Bluetooth.GenericAttributeProfile;
using Windows.Devices.Enumeration;
using Windows.Storage.Streams;

namespace PhoneBridge.Ble.Services;

public sealed class BleDeviceService : IAsyncDisposable
{
    private BluetoothLEDevice? _activeDevice;
    private GattSession? _gattSession;
    private BluetoothLEAdvertisementPublisher? _ancsAdvPublisher;
    private GattDeviceService? _ancsService;
    private GattCharacteristic? _notificationSource;
    private GattCharacteristic? _controlPoint;
    private GattCharacteristic? _dataSource;
    private GattDeviceService? _batteryService;
    private GattCharacteristic? _batteryCharacteristic;

    private readonly AncsDataAssembler _assembler = new();
    private readonly object _assemblerLock = new();
    private readonly ConcurrentDictionary<uint, AncsNotificationSourceEvent> _pendingEvents = new();
    private readonly SemaphoreSlim _controlPointLock = new(1, 1);
    private readonly SemaphoreSlim _resubscribeLock = new(1, 1);
    private volatile bool _ancsSubscribed;
    private volatile bool _isConnecting;
    private volatile bool _isDisposed;
    private string? _activeDeviceId;

    public string? ActiveDeviceName { get; private set; }
    public ulong? ActiveBluetoothAddress { get; private set; }

    public static string DetectPlatform(string? deviceName)
    {
        if (string.IsNullOrWhiteSpace(deviceName))
        {
            return "android";
        }

        if (deviceName.Contains("iPhone", StringComparison.OrdinalIgnoreCase) ||
            deviceName.Contains("iPad", StringComparison.OrdinalIgnoreCase) ||
            deviceName.Contains("Apple", StringComparison.OrdinalIgnoreCase))
        {
            return "ios";
        }

        return "android";
    }

    public void EnsureAncsAdvertisementStarted()
    {
        if (_isDisposed) return;
        if (_ancsAdvPublisher != null)
        {
            if (_ancsAdvPublisher.Status is BluetoothLEAdvertisementPublisherStatus.Started
                or BluetoothLEAdvertisementPublisherStatus.Waiting)
            {
                return;
            }
            try
            {
                _ancsAdvPublisher.Start();
                JsonRpcWriter.EmitLog("已重新拉起 BLE ANCS 服务征集广播 (0x15)。");
                return;
            }
            catch
            {
                // Recreate publisher below if restarting the previous instance fails
                _ancsAdvPublisher.StatusChanged -= OnAdvPublisherStatusChanged;
                _ancsAdvPublisher = null;
            }
        }
        try
        {
            _ancsAdvPublisher = CreateAncsSolicitationPublisher();
            _ancsAdvPublisher.StatusChanged += OnAdvPublisherStatusChanged;
            _ancsAdvPublisher.Start();
            JsonRpcWriter.EmitLog("已启动 BLE ANCS 服务征集广播 (0x15)，支持 iPhone 息屏自动连接与秒推。");
        }
        catch (Exception ex)
        {
            JsonRpcWriter.EmitLog($"启动 ANCS 广播失败: {ex.Message}");
        }
    }

    private void OnAdvPublisherStatusChanged(BluetoothLEAdvertisementPublisher sender, BluetoothLEAdvertisementPublisherStatusChangedEventArgs args)
    {
        if (_isDisposed) return;
        if (args.Status is BluetoothLEAdvertisementPublisherStatus.Stopped or BluetoothLEAdvertisementPublisherStatus.Aborted)
        {
            JsonRpcWriter.EmitLog($"BLE ANCS 广播中断 (Status={args.Status}, Error={args.Error})，将在 2 秒后自动重启...");
            _ = Task.Run(async () =>
            {
                await Task.Delay(2000);
                if (!_isDisposed)
                {
                    EnsureAncsAdvertisementStarted();
                }
            });
        }
    }

    private static BluetoothLEAdvertisementPublisher CreateAncsSolicitationPublisher()
    {
        // AD Type 0x15 = Complete List of 128-bit Service Solicitation UUIDs
        // ANCS UUID 7905F431-B5CE-4E99-A40F-4B1E122D00D0 in BLE little-endian byte order
        byte[] ancsUuidLe =
        {
            0xD0, 0x00, 0x2D, 0x12, 0x1E, 0x4B, 0x0F, 0xA4,
            0x99, 0x4E, 0xCE, 0xB5, 0x31, 0xF4, 0x05, 0x79
        };
        var adv = new BluetoothLEAdvertisement();
        adv.DataSections.Add(new BluetoothLEAdvertisementDataSection(0x15, ancsUuidLe.AsBuffer()));
        return new BluetoothLEAdvertisementPublisher(adv);
    }

    public static async Task DiagnoseAncsAsync()
    {
        var publisher = CreateAncsSolicitationPublisher();
        publisher.StatusChanged += (_, e) => Console.WriteLine($"[ADV] Status={e.Status}, Error={e.Error}");
        publisher.Start();
        Console.WriteLine("Started BLE ANCS Service Solicitation advertisement (0x15), waiting up to 6s for iPhone to connect...");

        try
        {
            var bleInfos = await DeviceInformation.FindAllAsync(BluetoothLEDevice.GetDeviceSelectorFromPairingState(true));
            Console.WriteLine($"Paired BLE devices: {bleInfos.Count}");
            var target = bleInfos.FirstOrDefault(d => d.Name.Contains("iPhone", StringComparison.OrdinalIgnoreCase)) ?? bleInfos.FirstOrDefault();
            if (target == null)
            {
                Console.WriteLine("No paired BLE iPhone found.");
                return;
            }
            Console.WriteLine($"Target: {target.Name} | Id={target.Id}");
            using var dev = await BluetoothLEDevice.FromIdAsync(target.Id);
            if (dev == null) { Console.WriteLine("FromIdAsync returned null"); return; }

            var connectedTcs = new TaskCompletionSource<bool>();
            dev.ConnectionStatusChanged += (s, _) =>
            {
                Console.WriteLine($"[BLE] ConnectionStatusChanged -> {s.ConnectionStatus}");
                if (s.ConnectionStatus == BluetoothConnectionStatus.Connected) connectedTcs.TrySetResult(true);
            };
            Console.WriteLine($"Initial BLE Status={dev.ConnectionStatus}");
            if (dev.ConnectionStatus != BluetoothConnectionStatus.Connected)
            {
                await Task.WhenAny(connectedTcs.Task, Task.Delay(6000));
            }
            Console.WriteLine($"Post-Adv BLE Status={dev.ConnectionStatus}");

            using var session = await GattSession.FromDeviceIdAsync(dev.BluetoothDeviceId);
            if (session != null)
            {
                session.MaintainConnection = true;
                Console.WriteLine($"GattSession Status={session.SessionStatus}, CanMaintain={session.CanMaintainConnection}");
            }

            var svcRes = await dev.GetGattServicesForUuidAsync(AncsParser.AncsServiceUuid, BluetoothCacheMode.Cached);
            Console.WriteLine($"ANCS Service: Status={svcRes.Status}, Count={svcRes.Services.Count}");
            if (svcRes.Services.Count == 0) return;

            using var ancs = svcRes.Services[0];
            var openStatus = await ancs.OpenAsync(GattSharingMode.SharedReadAndWrite);
            Console.WriteLine($"ANCS OpenAsync: {openStatus}");

            var charsRes = await ancs.GetCharacteristicsAsync(BluetoothCacheMode.Cached);
            Console.WriteLine($"Chars Status={charsRes.Status}, Count={charsRes.Characteristics.Count}");
            GattCharacteristic? ns = null, cp = null, ds = null;
            foreach (var ch in charsRes.Characteristics)
            {
                if (ch.Uuid == AncsParser.NotificationSourceUuid) ns = ch;
                else if (ch.Uuid == AncsParser.ControlPointUuid) cp = ch;
                else if (ch.Uuid == AncsParser.DataSourceUuid) ds = ch;
            }
            if (ns == null || cp == null || ds == null) { Console.WriteLine("Missing ANCS characteristics"); return; }

            ds.ProtectionLevel = GattProtectionLevel.EncryptionRequired;
            ns.ProtectionLevel = GattProtectionLevel.EncryptionRequired;
            cp.ProtectionLevel = GattProtectionLevel.EncryptionRequired;

            int nsCount = 0, dsCount = 0;
            ds.ValueChanged += (_, a) => { Interlocked.Increment(ref dsCount); Console.WriteLine($"  [DS] len={a.CharacteristicValue.Length}"); };
            ns.ValueChanged += (_, a) =>
            {
                var raw = a.CharacteristicValue.ToArray();
                var idx = Interlocked.Increment(ref nsCount);
                if (AncsParser.TryParseNotificationSource(raw, out var e) && e != null && idx <= 5)
                {
                    Console.WriteLine($"  [NS #{idx}] evt={e.EventId} flags={e.EventFlags} cat={e.CategoryId} uid={e.NotificationUid}");
                }
            };

            Console.WriteLine($"Subscribing DS (BLE={dev.ConnectionStatus})...");
            var dsSub = await ds.WriteClientCharacteristicConfigurationDescriptorWithResultAsync(GattClientCharacteristicConfigurationDescriptorValue.Notify);
            Console.WriteLine($"DS Notify subscribe: Status={dsSub.Status}, ProtocolError={dsSub.ProtocolError}");
            Console.WriteLine($"Subscribing NS (BLE={dev.ConnectionStatus})...");
            var nsSub = await ns.WriteClientCharacteristicConfigurationDescriptorWithResultAsync(GattClientCharacteristicConfigurationDescriptorValue.Notify);
            Console.WriteLine($"NS Notify subscribe: Status={nsSub.Status}, ProtocolError={nsSub.ProtocolError}");

            await Task.Delay(3500);
            Console.WriteLine($"Summary after 3.5s: NS events={nsCount}, DS events={dsCount}");
        }
        catch (Exception ex)
        {
            Console.WriteLine($"DiagnoseAncsAsync exception: 0x{ex.HResult:X8} {ex.GetType().Name}: {ex.Message}\n{ex.StackTrace}");
        }
        finally
        {
            publisher.Stop();
        }
    }

    public async Task<List<WireDeviceInfo>> ListPairedDevicesAsync()
    {
        var results = new List<WireDeviceInfo>();
        var seenNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var props = new[] { "System.Devices.Aep.IsConnected" };

        // 1. Paired BLE devices (direct ANCS capable)
        string bleSelector = BluetoothLEDevice.GetDeviceSelectorFromPairingState(true);
        var bleDevices = await DeviceInformation.FindAllAsync(bleSelector, props);
        foreach (var dev in bleDevices)
        {
            AddDeviceInfo(results, seenNames, dev, "ble");
        }

        // 2. Paired Classic Bluetooth devices (e.g. iPhone paired via Windows Settings)
        string classicSelector = BluetoothDevice.GetDeviceSelectorFromPairingState(true);
        var classicDevices = await DeviceInformation.FindAllAsync(classicSelector, props);
        foreach (var dev in classicDevices)
        {
            AddDeviceInfo(results, seenNames, dev, "classic");
        }

        // Prioritize iPhone / connected devices at top of list
        results.Sort((a, b) =>
        {
            int scoreA = (a.Platform == "ios" ? 2 : 0) + (a.Connected ? 1 : 0);
            int scoreB = (b.Platform == "ios" ? 2 : 0) + (b.Connected ? 1 : 0);
            return scoreB.CompareTo(scoreA);
        });

        JsonRpcWriter.Emit(new { type = "device_list", devices = results });
        return results;
    }

    private void AddDeviceInfo(List<WireDeviceInfo> results, HashSet<string> seenNames, DeviceInformation dev, string kind)
    {
        string name = string.IsNullOrWhiteSpace(dev.Name) ? "未知蓝牙设备" : dev.Name;
        if (seenNames.Contains(name)) return;
        seenNames.Add(name);

        bool isConnected = false;
        if (dev.Properties.TryGetValue("System.Devices.Aep.IsConnected", out var connObj) && connObj is bool b)
        {
            isConnected = b;
        }

        string platform = DetectPlatform(name);

        string taggedId = $"{kind}|{dev.Id}";
        bool activeConnected = (_activeDevice != null && _activeDevice.Name == name &&
                                _activeDevice.ConnectionStatus == BluetoothConnectionStatus.Connected) ||
                               (_activeDevice == null && string.Equals(ActiveDeviceName, name, StringComparison.OrdinalIgnoreCase));

        results.Add(new WireDeviceInfo
        {
            Id = taggedId,
            Name = name,
            Platform = platform,
            Connected = isConnected || activeConnected,
            Paired = dev.Pairing.IsPaired,
            BatteryLevel = null,
            LastSeenAt = DateTime.UtcNow.ToString("O"),
            Transport = "ble-ancs",
            AncsReady = _activeDevice != null && _activeDevice.Name == name && _notificationSource != null
        });
    }

    public async Task ConnectAsync(string deviceId)
    {
        // Idempotent guard: never tear down a healthy, already-subscribed connection on duplicate poll
        if (_activeDevice != null &&
            string.Equals(_activeDeviceId, deviceId, StringComparison.Ordinal) &&
            _activeDevice.ConnectionStatus == BluetoothConnectionStatus.Connected &&
            _ancsSubscribed)
        {
            EmitConnectionState(_activeDevice, true);
            return;
        }

        await DisconnectAsync();
        EnsureAncsAdvertisementStarted();

        JsonRpcWriter.EmitLog($"正在连接蓝牙设备: {deviceId}");
        BluetoothLEDevice? device = null;
        string? resolvedName = null;
        ulong? resolvedAddress = null;

        if (deviceId.StartsWith("classic|", StringComparison.Ordinal))
        {
            string rawId = deviceId["classic|".Length..];
            using var classic = await BluetoothDevice.FromIdAsync(rawId);
            if (classic != null)
            {
                resolvedName = classic.Name;
                resolvedAddress = classic.BluetoothAddress;
                device = await BluetoothLEDevice.FromBluetoothAddressAsync(classic.BluetoothAddress);
            }
        }
        else
        {
            string rawId = deviceId.StartsWith("ble|", StringComparison.Ordinal)
                ? deviceId["ble|".Length..]
                : deviceId;
            device = await BluetoothLEDevice.FromIdAsync(rawId);
            if (device != null)
            {
                resolvedName = device.Name;
                resolvedAddress = device.BluetoothAddress;
            }
        }

        if (device == null)
        {
            if (resolvedAddress.HasValue && DetectPlatform(resolvedName) == "android")
            {
                _activeDeviceId = deviceId;
                ActiveDeviceName = resolvedName;
                ActiveBluetoothAddress = resolvedAddress;
                await CompleteAndroidClassicConnectionAsync(deviceId, resolvedAddress.Value, resolvedName, bleConnected: false);
                return;
            }

            JsonRpcWriter.EmitError("无法建立蓝牙连接。请确认手机蓝牙已开启并靠近电脑；若为 iPhone，请在蓝牙详情中开启「共享系统通知」。", deviceId);
            return;
        }

        _activeDevice = device;
        _activeDeviceId = deviceId;
        ActiveDeviceName = string.IsNullOrWhiteSpace(device.Name) ? resolvedName : device.Name;
        ActiveBluetoothAddress = device.BluetoothAddress != 0 ? device.BluetoothAddress : resolvedAddress;
        bool isAndroid = DetectPlatform(ActiveDeviceName) == "android";
        _isConnecting = true;
        try
        {
            _activeDevice.ConnectionStatusChanged += OnConnectionStatusChanged;

            // Wait briefly for our ANCS Solicitation advertisement (0x15) to wake a sleeping/locked iPhone
            if (!isAndroid && _activeDevice.ConnectionStatus != BluetoothConnectionStatus.Connected)
            {
                var connectedTcs = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                void OnWake(BluetoothLEDevice s, object _)
                {
                    if (s.ConnectionStatus == BluetoothConnectionStatus.Connected)
                    {
                        connectedTcs.TrySetResult(true);
                    }
                }
                _activeDevice.ConnectionStatusChanged += OnWake;
                try
                {
                    await Task.WhenAny(connectedTcs.Task, Task.Delay(5000));
                }
                finally
                {
                    _activeDevice.ConnectionStatusChanged -= OnWake;
                }
            }

            // Keep BLE link alive on Windows 11 so OS power management does not drop it
            try
            {
                _gattSession = await GattSession.FromDeviceIdAsync(device.BluetoothDeviceId);
                if (_gattSession != null)
                {
                    _gattSession.MaintainConnection = true;
                    _gattSession.SessionStatusChanged += OnGattSessionStatusChanged;
                }
            }
            catch (Exception ex)
            {
                JsonRpcWriter.EmitLog($"GattSession 保活设置失败（非致命）: {ex.Message}");
            }

            bool ancsReady = false;
            try
            {
                var gattResult = await device.GetGattServicesAsync(BluetoothCacheMode.Cached);
                if (gattResult.Status != GattCommunicationStatus.Success || gattResult.Services.Count == 0)
                {
                    gattResult = await device.GetGattServicesAsync(BluetoothCacheMode.Uncached);
                }
                if (gattResult.Status != GattCommunicationStatus.Success)
                {
                    if (isAndroid)
                    {
                        await CompleteAndroidClassicConnectionAsync(
                            deviceId,
                            ActiveBluetoothAddress ?? device.BluetoothAddress,
                            ActiveDeviceName,
                            device.ConnectionStatus == BluetoothConnectionStatus.Connected);
                        return;
                    }

                    JsonRpcWriter.EmitError(
                        $"获取 GATT 服务失败 ({gattResult.Status})。请确保 iPhone 蓝牙已开启并靠近电脑。",
                        deviceId);
                    EmitConnectionState(device, false);
                    return;
                }

                foreach (var service in gattResult.Services)
                {
                    if (service.Uuid == AncsParser.AncsServiceUuid)
                    {
                        await service.OpenAsync(GattSharingMode.SharedReadAndWrite);
                        ancsReady = await SubscribeAncsAsync(service);
                    }
                    else if (service.Uuid == AncsParser.BatteryServiceUuid)
                    {
                        try
                        {
                            await service.OpenAsync(GattSharingMode.SharedReadAndWrite);
                            await SubscribeBatteryAsync(service);
                        }
                        catch (Exception ex) when (isAndroid)
                        {
                            JsonRpcWriter.EmitLog($"跳过 Android BLE 电量服务（非致命）: {ex.Message}");
                        }
                    }
                }

                _ancsSubscribed = ancsReady;

                if (!ancsReady)
                {
                    if (isAndroid)
                    {
                        await CompleteAndroidClassicConnectionAsync(
                            deviceId,
                            ActiveBluetoothAddress ?? device.BluetoothAddress,
                            ActiveDeviceName,
                            device.ConnectionStatus == BluetoothConnectionStatus.Connected);
                        return;
                    }

                    JsonRpcWriter.EmitError(
                        "未检测到 iPhone ANCS 通知服务。请在 iPhone「设置 → 蓝牙 → 本机电脑 ⓘ」中开启「共享系统通知」，并暂时关闭微软自带手机连接。",
                        deviceId);
                }
                else
                {
                    JsonRpcWriter.EmitLog($"已成功订阅 {device.Name} 的 ANCS 通知与来电服务。");
                }

                EmitConnectionState(device, ancsReady);
            }
            catch (Exception ex)
            {
                if (isAndroid)
                {
                    JsonRpcWriter.EmitLog($"Android BLE GATT 探测异常，回退经典蓝牙模式: {ex.Message}");
                    await CompleteAndroidClassicConnectionAsync(
                        deviceId,
                        ActiveBluetoothAddress ?? device.BluetoothAddress,
                        ActiveDeviceName,
                        device.ConnectionStatus == BluetoothConnectionStatus.Connected);
                    return;
                }

                JsonRpcWriter.EmitError($"连接蓝牙服务异常: {ex.Message}", deviceId);
                EmitConnectionState(device, false);
            }
        }
        finally
        {
            _isConnecting = false;
        }
    }

    private static async Task CompleteAndroidClassicConnectionAsync(
        string deviceId,
        ulong bluetoothAddress,
        string? deviceName,
        bool bleConnected)
    {
        string displayName = string.IsNullOrWhiteSpace(deviceName) ? "Android 手机" : deviceName;
        bool classicConnected = false;

        try
        {
            using var classic = bluetoothAddress != 0
                ? await BluetoothDevice.FromBluetoothAddressAsync(bluetoothAddress)
                : null;
            if (classic != null)
            {
                if (!string.IsNullOrWhiteSpace(classic.Name))
                {
                    displayName = classic.Name;
                }
                classicConnected = classic.ConnectionStatus == BluetoothConnectionStatus.Connected;
            }
        }
        catch (Exception ex)
        {
            JsonRpcWriter.EmitLog($"检查 Android 经典蓝牙状态失败（非致命）: {ex.Message}");
        }

        bool isConnected = classicConnected || bleConnected;
        if (isConnected)
        {
            JsonRpcWriter.EmitLog(
                $"Android 设备 {displayName} 已通过经典蓝牙连接（PBAP 通讯录/通话记录、MAP 短信、HFP 通话已就绪；实时应用通知请使用 PhoneBridge 局域网伴侣）。");
        }
        else
        {
            JsonRpcWriter.EmitLog(
                $"Android 设备 {displayName} 当前未处于蓝牙连接状态，请在手机蓝牙设置中点击本机电脑建立连接（连接后可使用 PBAP/MAP/HFP；实时应用通知请使用 PhoneBridge 局域网伴侣）。");
        }

        JsonRpcWriter.Emit(new
        {
            type = "connection_state",
            deviceId,
            deviceName = displayName,
            connected = isConnected,
            ancsReady = false,
            timestamp = DateTime.UtcNow.ToString("O")
        });
    }

    public async Task RefreshBatteryAsync()
    {
        if (_batteryCharacteristic == null || _activeDevice == null) return;
        try
        {
            var read = await _batteryCharacteristic.ReadValueAsync(BluetoothCacheMode.Uncached);
            if (read.Status == GattCommunicationStatus.Success)
            {
                var reader = DataReader.FromBuffer(read.Value);
                if (reader.UnconsumedBufferLength >= 1)
                {
                    int level = reader.ReadByte();
                    JsonRpcWriter.Emit(new
                    {
                        type = "battery_update",
                        deviceId = _activeDevice.DeviceId,
                        batteryLevel = level,
                        timestamp = DateTime.UtcNow.ToString("O")
                    });
                }
            }
        }
        catch (Exception ex)
        {
            JsonRpcWriter.EmitLog($"读取电量失败: {ex.Message}");
        }
    }

    public async Task PerformNotificationActionAsync(uint uid, string action)
    {
        if (_controlPoint == null)
        {
            JsonRpcWriter.EmitError("ANCS 控制通道未就绪，无法发送操作指令。");
            return;
        }

        var actionId = string.Equals(action, "positive", StringComparison.OrdinalIgnoreCase)
            ? AncsActionId.Positive
            : AncsActionId.Negative;

        var payload = AncsParser.BuildPerformNotificationActionRequest(uid, actionId);
        await _controlPointLock.WaitAsync();
        try
        {
            var status = await _controlPoint.WriteValueAsync(payload.AsBuffer(), GattWriteOption.WriteWithResponse);
            JsonRpcWriter.EmitLog($"已下发 ANCS 操作 ({action}) 到 UID={uid}, 状态={status}");
        }
        finally
        {
            _controlPointLock.Release();
        }
    }

    private async Task<bool> SubscribeAncsAsync(GattDeviceService service)
    {
        _ancsService = service;
        var charsResult = await service.GetCharacteristicsAsync(BluetoothCacheMode.Cached);
        if (charsResult.Status != GattCommunicationStatus.Success || charsResult.Characteristics.Count == 0)
        {
            charsResult = await service.GetCharacteristicsAsync(BluetoothCacheMode.Uncached);
        }
        if (charsResult.Status != GattCommunicationStatus.Success)
        {
            return false;
        }

        foreach (var ch in charsResult.Characteristics)
        {
            if (ch.Uuid == AncsParser.NotificationSourceUuid) _notificationSource = ch;
            else if (ch.Uuid == AncsParser.ControlPointUuid) _controlPoint = ch;
            else if (ch.Uuid == AncsParser.DataSourceUuid) _dataSource = ch;
        }

        if (_notificationSource == null || _controlPoint == null || _dataSource == null)
        {
            return false;
        }

        // Apple ANCS requires an encrypted BLE GATT link on Windows 11
        _dataSource.ProtectionLevel = GattProtectionLevel.EncryptionRequired;
        _notificationSource.ProtectionLevel = GattProtectionLevel.EncryptionRequired;
        _controlPoint.ProtectionLevel = GattProtectionLevel.EncryptionRequired;

        _dataSource.ValueChanged += OnDataSourceValueChanged;
        var dataSub = await _dataSource.WriteClientCharacteristicConfigurationDescriptorAsync(
            GattClientCharacteristicConfigurationDescriptorValue.Notify);

        _notificationSource.ValueChanged += OnNotificationSourceValueChanged;
        var notifSub = await _notificationSource.WriteClientCharacteristicConfigurationDescriptorAsync(
            GattClientCharacteristicConfigurationDescriptorValue.Notify);

        return dataSub == GattCommunicationStatus.Success && notifSub == GattCommunicationStatus.Success;
    }

    private async Task SubscribeBatteryAsync(GattDeviceService service)
    {
        _batteryService = service;
        var chars = await service.GetCharacteristicsForUuidAsync(AncsParser.BatteryLevelCharUuid, BluetoothCacheMode.Uncached);
        if (chars.Status != GattCommunicationStatus.Success || chars.Characteristics.Count == 0)
        {
            return;
        }

        _batteryCharacteristic = chars.Characteristics[0];
        await RefreshBatteryAsync();

        if (_batteryCharacteristic.CharacteristicProperties.HasFlag(GattCharacteristicProperties.Notify))
        {
            _batteryCharacteristic.ValueChanged += OnBatteryValueChanged;
            await _batteryCharacteristic.WriteClientCharacteristicConfigurationDescriptorAsync(
                GattClientCharacteristicConfigurationDescriptorValue.Notify);
        }
    }

    private void OnGattSessionStatusChanged(GattSession sender, GattSessionStatusChangedEventArgs args)
    {
        var dev = _activeDevice;
        if (dev == null || _isConnecting || DetectPlatform(dev.Name) == "android") return;

        if (args.Status == GattSessionStatus.Closed)
        {
            _ancsSubscribed = false;
            EnsureAncsAdvertisementStarted();
            EmitConnectionState(dev, false);
        }
        else if (args.Status == GattSessionStatus.Active && !_ancsSubscribed && dev.ConnectionStatus == BluetoothConnectionStatus.Connected)
        {
            _ = Task.Run(() => ResubscribeActiveDeviceAsync(dev, "GattSession Active"));
        }
    }

    private void OnConnectionStatusChanged(BluetoothLEDevice sender, object args)
    {
        if (_isConnecting || DetectPlatform(sender.Name) == "android")
        {
            // Ignore events during initial ConnectAsync handshake, or Android Classic-BT devices
            return;
        }

        if (sender.ConnectionStatus == BluetoothConnectionStatus.Disconnected)
        {
            // BLE disconnect invalidates existing WinRT GATT CCCD subscriptions; mark unsubscribed
            // so reconnect always re-writes Notify CCCD instead of leaving zombie handlers.
            _ancsSubscribed = false;
            _pendingEvents.Clear();
            lock (_assemblerLock)
            {
                _assembler.Reset();
            }
            EnsureAncsAdvertisementStarted();
            JsonRpcWriter.EmitLog($"BLE 链路已断开 ({sender.Name})，等待广播自动唤醒重连...");
            EmitConnectionState(sender, false);
            return;
        }

        // Reconnected: re-subscribe ANCS & Battery CCCD if previously dropped
        if (!_ancsSubscribed)
        {
            EmitConnectionState(sender, false);
            _ = Task.Run(() => ResubscribeActiveDeviceAsync(sender, "BLE Reconnected"));
        }
        else
        {
            EmitConnectionState(sender, true);
        }
    }

    private async Task ResubscribeActiveDeviceAsync(BluetoothLEDevice device, string trigger)
    {
        if (!await _resubscribeLock.WaitAsync(0))
        {
            return;
        }
        try
        {
            if (_isDisposed || _isConnecting || !ReferenceEquals(_activeDevice, device) || _ancsSubscribed)
            {
                return;
            }

            JsonRpcWriter.EmitLog($"检测到 {trigger} ({device.Name})，正在自动重建 ANCS 与电量订阅...");
            // Brief settle delay so iOS finishes encrypted BLE link re-establishment before CCCD writes
            await Task.Delay(600);
            if (_isDisposed || _isConnecting || !ReferenceEquals(_activeDevice, device) || _ancsSubscribed || device.ConnectionStatus != BluetoothConnectionStatus.Connected)
            {
                return;
            }

            ReleaseGattSubscriptions();

            // Prefer Cached first (instant, avoids WinRT Uncached hangs on iPhone reconnect);
            // fall back to Uncached with an 8s timeout only if Cached fails.
            var gattResult = await device.GetGattServicesAsync(BluetoothCacheMode.Cached);
            if (gattResult.Status != GattCommunicationStatus.Success || gattResult.Services.Count == 0)
            {
                using var uncachedCts = new CancellationTokenSource(TimeSpan.FromSeconds(8));
                gattResult = await device.GetGattServicesAsync(BluetoothCacheMode.Uncached).AsTask(uncachedCts.Token);
            }
            if (gattResult.Status != GattCommunicationStatus.Success)
            {
                JsonRpcWriter.EmitLog($"自动重建 ANCS 订阅失败：GetGattServices={gattResult.Status}");
                EmitConnectionState(device, false);
                return;
            }

            bool ancsOk = false;
            foreach (var service in gattResult.Services)
            {
                if (service.Uuid == AncsParser.AncsServiceUuid)
                {
                    await service.OpenAsync(GattSharingMode.SharedReadAndWrite);
                    ancsOk = await SubscribeAncsAsync(service);
                }
                else if (service.Uuid == AncsParser.BatteryServiceUuid)
                {
                    try
                    {
                        await service.OpenAsync(GattSharingMode.SharedReadAndWrite);
                        await SubscribeBatteryAsync(service);
                    }
                    catch (Exception ex)
                    {
                        JsonRpcWriter.EmitLog($"重建电量订阅跳过（非致命）: {ex.Message}");
                    }
                }
            }

            _ancsSubscribed = ancsOk;
            JsonRpcWriter.EmitLog(ancsOk
                ? $"自动重建 {device.Name} ANCS 通知订阅成功！"
                : $"自动重建 {device.Name} ANCS 通知订阅未就绪，稍后将重试。");
            EmitConnectionState(device, ancsOk);
        }
        catch (Exception ex)
        {
            _ancsSubscribed = false;
            JsonRpcWriter.EmitLog($"自动重建 ANCS 订阅异常: {ex.Message}");
            if (ReferenceEquals(_activeDevice, device))
            {
                EmitConnectionState(device, false);
            }
        }
        finally
        {
            _resubscribeLock.Release();
        }
    }

    private void ReleaseGattSubscriptions()
    {
        if (_notificationSource != null)
        {
            _notificationSource.ValueChanged -= OnNotificationSourceValueChanged;
            _notificationSource = null;
        }
        if (_dataSource != null)
        {
            _dataSource.ValueChanged -= OnDataSourceValueChanged;
            _dataSource = null;
        }
        if (_batteryCharacteristic != null)
        {
            _batteryCharacteristic.ValueChanged -= OnBatteryValueChanged;
            _batteryCharacteristic = null;
        }

        _controlPoint = null;
        _ancsService?.Dispose();
        _ancsService = null;
        _batteryService?.Dispose();
        _batteryService = null;
    }

    private void OnBatteryValueChanged(GattCharacteristic sender, GattValueChangedEventArgs args)
    {
        if (_activeDevice == null) return;
        var reader = DataReader.FromBuffer(args.CharacteristicValue);
        if (reader.UnconsumedBufferLength >= 1)
        {
            int level = reader.ReadByte();
            JsonRpcWriter.Emit(new
            {
                type = "battery_update",
                deviceId = _activeDevice.DeviceId,
                batteryLevel = level,
                timestamp = DateTime.UtcNow.ToString("O")
            });
        }
    }

    private async void OnNotificationSourceValueChanged(GattCharacteristic sender, GattValueChangedEventArgs args)
    {
        try
        {
            byte[] raw = args.CharacteristicValue.ToArray();
            if (!AncsParser.TryParseNotificationSource(raw, out var evt) || evt == null)
            {
                return;
            }

            if (evt.EventId == AncsEventId.NotificationRemoved)
            {
                _pendingEvents.TryRemove(evt.NotificationUid, out _);
                if (evt.CategoryId == AncsCategoryId.IncomingCall)
                {
                    JsonRpcWriter.Emit(new
                    {
                        type = "call_ended",
                        deviceId = _activeDevice?.DeviceId,
                        uid = evt.NotificationUid,
                        timestamp = DateTime.UtcNow.ToString("O")
                    });
                }
                else
                {
                    JsonRpcWriter.Emit(new
                    {
                        type = "notification_removed",
                        deviceId = _activeDevice?.DeviceId,
                        uid = evt.NotificationUid,
                        timestamp = DateTime.UtcNow.ToString("O")
                    });
                }
                return;
            }

            // Skip pre-existing backlog flood on initial connect to prevent BLE GATT congestion
            if (evt.EventFlags.HasFlag(AncsEventFlags.PreExisting))
            {
                return;
            }

            JsonRpcWriter.EmitLog($"[ANCS-NS] evt={evt.EventId} cat={evt.CategoryId} flags={evt.EventFlags} uid={evt.NotificationUid}");
            _pendingEvents[evt.NotificationUid] = evt;

            if (evt.CategoryId == AncsCategoryId.IncomingCall && evt.EventId == AncsEventId.NotificationAdded)
            {
                uint callUid = evt.NotificationUid;
                string devId = _activeDevice?.DeviceId ?? "unknown";
                // Fallback: if DataSource takes >600ms or omits attributes on iOS, still emit incoming_call so user can answer
                _ = Task.Run(async () =>
                {
                    await Task.Delay(600);
                    if (_pendingEvents.TryGetValue(callUid, out var stillPending) &&
                        stillPending.CategoryId == AncsCategoryId.IncomingCall)
                    {
                        JsonRpcWriter.EmitLog($"[ANCS-CALL] DataSource 延迟，兜底弹出实时来电卡片 (UID={callUid})");
                        JsonRpcWriter.Emit(new
                        {
                            type = "incoming_call",
                            deviceId = devId,
                            uid = callUid,
                            caller = "iPhone 来电",
                            subtitle = "正在响铃（点击接听或拒接）",
                            timestamp = DateTime.UtcNow.ToString("O")
                        });
                    }
                });
            }

            if (_controlPoint != null)
            {
                var req = AncsParser.BuildGetNotificationAttributesRequest(evt.NotificationUid);
                await _controlPointLock.WaitAsync();
                try
                {
                    await _controlPoint.WriteValueAsync(req.AsBuffer(), GattWriteOption.WriteWithResponse);
                }
                finally
                {
                    _controlPointLock.Release();
                }
            }
        }
        catch (Exception ex)
        {
            JsonRpcWriter.EmitLog($"处理 ANCS NotificationSource 异常: {ex.Message}");
        }
    }

    private void OnDataSourceValueChanged(GattCharacteristic sender, GattValueChangedEventArgs args)
    {
        try
        {
            byte[] raw = args.CharacteristicValue.ToArray();
            AncsNotificationDetails? details;
            lock (_assemblerLock)
            {
                if (!_assembler.TryAppendAndParse(raw, out details) || details == null)
                {
                    return;
                }
            }

            _pendingEvents.TryRemove(details.NotificationUid, out var srcEvt);
            var category = srcEvt?.CategoryId ?? AncsCategoryId.Other;
            string deviceId = _activeDevice?.DeviceId ?? "unknown";

            if (category == AncsCategoryId.IncomingCall)
            {
                JsonRpcWriter.Emit(new
                {
                    type = "incoming_call",
                    deviceId,
                    uid = details.NotificationUid,
                    caller = string.IsNullOrWhiteSpace(details.Title) ? "未知来电" : details.Title,
                    subtitle = string.IsNullOrWhiteSpace(details.Subtitle) ? details.Message : details.Subtitle,
                    timestamp = DateTime.UtcNow.ToString("O")
                });
                return;
            }

            JsonRpcWriter.Emit(new
            {
                type = "notification_added",
                deviceId,
                notification = new
                {
                    uid = details.NotificationUid,
                    deviceId,
                    appId = details.AppId,
                    appName = details.AppId,
                    category = AncsParser.CategoryToWireName(category),
                    title = details.Title,
                    subtitle = details.Subtitle,
                    message = details.Message,
                    timestamp = DateTime.UtcNow.ToString("O"),
                    positiveActionLabel = details.PositiveActionLabel,
                    negativeActionLabel = details.NegativeActionLabel
                }
            });
        }
        catch (Exception ex)
        {
            JsonRpcWriter.EmitLog($"解析 ANCS DataSource 异常: {ex.Message}");
            lock (_assemblerLock)
            {
                _assembler.Reset();
            }
        }
    }

    private static void EmitConnectionState(BluetoothLEDevice device, bool ancsReady)
    {
        JsonRpcWriter.Emit(new
        {
            type = "connection_state",
            deviceId = $"ble|{device.DeviceId}",
            deviceName = device.Name,
            connected = device.ConnectionStatus == BluetoothConnectionStatus.Connected,
            ancsReady,
            timestamp = DateTime.UtcNow.ToString("O")
        });
    }

    public Task DisconnectAsync()
    {
        _ancsSubscribed = false;
        ReleaseGattSubscriptions();
        if (_gattSession != null)
        {
            _gattSession.SessionStatusChanged -= OnGattSessionStatusChanged;
            _gattSession.MaintainConnection = false;
            _gattSession.Dispose();
            _gattSession = null;
        }

        if (_activeDevice != null)
        {
            var prev = _activeDevice;
            _activeDevice.ConnectionStatusChanged -= OnConnectionStatusChanged;
            _activeDevice.Dispose();
            _activeDevice = null;

            JsonRpcWriter.Emit(new
            {
                type = "connection_state",
                deviceId = prev.DeviceId,
                deviceName = prev.Name,
                connected = false,
                ancsReady = false,
                timestamp = DateTime.UtcNow.ToString("O")
            });
        }
        else if (!string.IsNullOrEmpty(ActiveDeviceName))
        {
            JsonRpcWriter.Emit(new
            {
                type = "connection_state",
                deviceId = _activeDeviceId ?? ActiveBluetoothAddress?.ToString() ?? "classic",
                deviceName = ActiveDeviceName,
                connected = false,
                ancsReady = false,
                timestamp = DateTime.UtcNow.ToString("O")
            });
        }

        _activeDeviceId = null;
        ActiveDeviceName = null;
        ActiveBluetoothAddress = null;

        _pendingEvents.Clear();
        lock (_assemblerLock)
        {
            _assembler.Reset();
        }
        return Task.CompletedTask;
    }

    public async ValueTask DisposeAsync()
    {
        _isDisposed = true;
        await DisconnectAsync();
        if (_ancsAdvPublisher != null)
        {
            try
            {
                _ancsAdvPublisher.StatusChanged -= OnAdvPublisherStatusChanged;
                _ancsAdvPublisher.Stop();
            }
            catch
            {
                // Ignore errors when stopping advertisement publisher during disposal
            }
            _ancsAdvPublisher = null;
        }
        _controlPointLock.Dispose();
        _resubscribeLock.Dispose();
    }
}
