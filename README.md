# PhoneBridge — 无线手机连接（Windows 11 + iPhone 免装 App）

一个面向 **Windows 11** 的现代化暗黑 Fluent 风格无线手机连接桌面应用。当前版本聚焦 **iPhone（零安装 App）**，深度打通 **蓝牙 BLE ANCS + 经典蓝牙 PBAP/MAP + 局域网 Wi-Fi AirPlay** 双无线通道；共享类型层已预留 `platform: 'android'` 字段，Android 伴侣端、电脑端短信回复/拨号及安装包打包规划在文末路线图中。

---

## 核心特性

- **基础状态与蓝牙保活**
  - 自动枚举 Windows 已配对的蓝牙设备，支持启动自动连接与后台重连
  - 实时读取 iPhone 电量（BLE Battery Service `0x180F`）
  - 内置 **BLE ANCS 服务征集广播（AD Type `0x15`）** 与 `GattSession.MaintainConnection`，支持 iPhone 息屏状态下自动唤醒维持连接
- **手机通知中心（息屏秒推）**
  - 基于 Windows 11 原生 WinRT BLE **ANCS**（`EncryptionRequired`）实时同步微信、系统与应用通知
  - 点击左侧通知自动跳转并聚焦至右侧对应会话并清除通知
  - 支持电脑端单条/全部清除并同步回 iPhone（「全部清除」会清空电脑端全部通知，并向 iPhone 同步清除最近 20 条以避免蓝牙指令拥堵）
- **短信查看、历史同步与智能复制**
  - 通过蓝牙 **MAP（OBEX over RFCOMM）** 同步历史短信与增量新短信（按 `handle` 精确去重）
  - 按发件人自动聚合为本地持久化会话，支持全文检索、未读红点与 **4–8 位验证码精准提取一键复制**
  - 右下角置顶深色 Fluent 悬浮通知窗（10 秒自动消失）：**识别到验证码时单击直接复制验证码，无验证码时单击直接复制整条短信**
- **来电提醒与通讯录同步**
  - 实时捕获 iPhone 来电弹出全局交互卡片，支持在电脑端直接 **接听 / 拒接**（ANCS Positive/Negative Action）
  - 通过蓝牙 **PBAP（OBEX over RFCOMM）** 同步手机通讯录联系人（vCard 3.0 / UTF-8）与历史通话记录
- **局域网 Wi-Fi 无线投屏（AirPlay）**
  - 集成开源 **UxPlay** AirPlay 接收引擎管理与 **Apple Bonjour (mDNS)** 环境自检
  - 同局域网下（电脑以太网 + 手机 Wi-Fi 同样支持），iPhone 下拉控制中心点击 **「屏幕镜像」** 即可免装 App 高清投屏
- **贴心的桌面体验与模拟调试**
  - 任务栏 + 系统托盘双图标常驻；右上角 `×` 直接彻底退出，顶部支持一键「缩进托盘」
  - 内置 **模拟调试模式（Mock Mode）**，无真机连接时也可一键体验全部界面与交互流程

---

## 系统架构

```mermaid
flowchart LR
    subgraph iPhone["iPhone（免装 App）"]
        ANCS["BLE ANCS\n息屏秒推通知 / 来电 / 短信"]
        BAS["BLE Battery Service\n实时电量"]
        PBAP["Classic PBAP (0x112F)\n通讯录 / 历史通话"]
        MAP["Classic MAP (0x1132)\n历史短信 / 增量拉取"]
        AirPlay["LAN Wi-Fi AirPlay\n屏幕镜像 + 音频"]
    end

    subgraph PC["Windows 11 PC — PhoneBridge"]
        BLE["bridge-ble (.NET 8 WinRT)\nBLE 广播 0x15 + GATT + OBEX/RFCOMM"]
        UX["AirPlayManager\nUxPlay Sidecar + Bonjour 自检"]
        Main["Electron Main (TypeScript)\nLocalStore 持久化 / 悬浮智能复制弹窗 / 托盘"]
        UI["React 19 + Tailwind CSS v4\n暗黑 Fluent 双栏界面"]
    end

    ANCS <--> BLE
    BAS --> BLE
    PBAP --> BLE
    MAP --> BLE
    AirPlay --> UX
    BLE <-->|NDJSON stdio| Main
    UX <--> Main
    Main <-->|IPC| UI
```

---

## 目录结构

```text
phone-bridge/
├── bridge-ble/                  # C# (.NET 8 WinRT) 蓝牙核心桥接服务
│   ├── Protocol/
│   │   ├── AncsParser.cs        # Apple ANCS 二进制通知与 TLV 分包解析器
│   │   └── JsonRpcProtocol.cs   # NDJSON 跨进程通信协议
│   ├── Services/
│   │   ├── BleDeviceService.cs  # BLE 设备发现、ANCS 0x15 广播、加密订阅与电量
│   │   ├── ObexClient.cs        # OBEX 1.2 over RFCOMM 客户端
│   │   └── PbapMapService.cs    # PBAP 通讯录/通话 + MAP 历史/增量短信同步
│   └── Program.cs
├── src/
│   ├── shared/                  # 跨进程共享类型、OTP 验证码提取与单元测试
│   ├── main/                    # Electron 主进程、LocalStore、AirPlayManager、模拟引擎
│   └── renderer/                # React + TypeScript + Tailwind 暗黑 Fluent 桌面前端
├── resources/
│   └── icon.png                 # 窗口与系统托盘图标
├── package.json
└── README.md
```

---

## 环境要求

- **操作系统**：Windows 11（或 Windows 10 2004+），具备支持 BLE（低功耗蓝牙）的蓝牙适配器
- **Node.js**：v20+（推荐 v22 / v26）
- **.NET SDK**：.NET 8.0 SDK（用于编译 `bridge-ble`）
- **无线投屏可选依赖**：
  - [Apple Bonjour Print Services for Windows](https://support.apple.com/en-us/106380)（确保系统服务 `Bonjour Service` 运行中）
  - Windows 预编译版 [UxPlay](https://github.com/leapbtw/uxplay-windows/releases)（解压到 `resources/uxplay/` 目录，包含 `uxplay-windows.exe` 或 `uxplay.exe`）

---

## 快速开始

```powershell
# 1. 克隆仓库并安装前端与 Electron 依赖
git clone https://github.com/M-Yi-M/phone-bridge.git
cd phone-bridge
npm install

# 2. 编译 Electron 主进程与前端界面
npm run build

# 3. 编译 C# (.NET 8 WinRT) 蓝牙核心服务
dotnet build bridge-ble/PhoneBridge.Ble.csproj -c Release -o resources/ble-bridge

# 4. 启动桌面应用
npm start
```

### 运行测试与校验

```powershell
# TypeScript 严格类型检查
npm run typecheck

# 运行 Vitest 单元测试（OTP 验证码防误提 + LocalStore 本地归档）
npm test

# 运行 ANCS 二进制报文自测
.\resources\ble-bridge\PhoneBridge.Ble.exe --self-test
```

---

## 真机连接 iPhone 指南

1. **系统蓝牙配对**：在 Windows 11「设置 → 蓝牙和其他设备」中与 iPhone 完成配对。
2. **开启 iOS 权限开关**：在 iPhone「设置 → 蓝牙 → 本机电脑旁的 `ⓘ`」中同时开启：
   - **共享系统通知**（用于 BLE ANCS 息屏实时推送与 MAP 短信同步）
   - **同步通讯录**（用于 PBAP 通讯录与历史通话同步）
3. **避免通道抢占**：连接真机时建议暂时关闭 Windows 自带「手机连接（`PhoneExperienceHost`）」后台进程，防止抢占同一台 iPhone 的 BLE ANCS 会话。
4. **开启无线投屏**：切到应用顶部 **「无线投屏」** 页，确认 Bonjour 与 UxPlay 自检为绿色后点击 **「开启无线投屏」**，然后在 iPhone 右上角下拉 **控制中心 → 屏幕镜像** 中选择你的电脑名称即可。

---

## 后续规划

- [ ] 扩展 Android 伴侣端（局域网 WebSocket 同步通知/短信/来电 + 无线 ADB/scrcpy 投屏）
- [ ] 支持电脑端直接回复短信与发起拨号（HFP / MAP PushMessage）
- [ ] Windows 安装包一键打包（Electron Builder + 内置自包含蓝牙服务）
