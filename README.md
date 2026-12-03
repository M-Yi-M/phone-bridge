# PhoneBridge — 无线手机连接（Windows 11 + iPhone / Android）

一个面向 **Windows 11** 的现代化暗黑 Fluent 风格无线手机连接桌面应用。现已支持 **iPhone（免装 App：BLE ANCS + 经典蓝牙 PBAP/MAP/HFP）** 与 **Android 双模式接入（免装 App 经典蓝牙 PBAP/MAP/HFP + 局域网伴侣网关实时推送通知/电量/短信/来电）**，支持电脑端实时接收与直接回复短信、拨号盘外呼与一键挂断。

> **直接下载体验**：前往 [Releases (v0.1.0)](https://github.com/M-Yi-M/phone-bridge/releases/tag/v0.1.0) 下载绿色单文件便携版 `PhoneBridge-0.1.0-portable.exe`（Windows 11 x64，运行需已安装 [.NET 8 Desktop Runtime](https://dotnet.microsoft.com/download/dotnet/8.0)）。

---

## 核心特性

- **基础状态与双平台蓝牙/局域网连接**
  - 自动枚举 Windows 已配对的 iPhone 与 Android 蓝牙设备，自动识别设备平台并支持启动自动连接与后台重连
  - 实时读取手机电量（iPhone BLE Battery Service `0x180F`，Android 局域网伴侣网关实时上报）
  - iPhone 内置 **BLE ANCS 服务征集广播（AD Type `0x15`）**、`GattSession.MaintainConnection` 及 **断线重连 / Windows 睡眠唤醒自动重建 ANCS 订阅**，息屏状态下也能自动唤醒并持续秒推
  - Android 支持 **局域网伴侣网关（HTTP + 6 位动态配对码防爆破 + Token 鉴权）**，手机浏览器或 Tasker/MacroDroid 即可推送实时通知、电量、短信与来电
- **手机通知中心（息屏秒推）**
  - 基于 Windows 11 原生 WinRT BLE **ANCS**（`EncryptionRequired`）实时同步微信、系统与应用通知
  - 点击左侧通知自动跳转并聚焦至右侧对应会话并清除通知
  - 支持电脑端单条/全部清除并同步回 iPhone（「全部清除」会清空电脑端全部通知，并向 iPhone 同步清除最近 20 条以避免蓝牙指令拥堵）
- **短信收发、历史同步与智能复制**
  - 通过蓝牙 **MAP（OBEX over RFCOMM）** 同步历史短信与增量新短信（按 `handle` 精确去重），并支持 **MAP PushMessage（bMessage 1.0）电脑端直接回复短信与新建短信**（支持发送状态提示、失败一键重试与会话内一键回拨）
  - 按发件人自动聚合为本地持久化会话，支持全文检索、未读红点与 **4–8 位验证码精准提取一键复制**
  - 右下角置顶深色 Fluent 悬浮通知窗（10 秒自动消失）：**识别到验证码时单击直接复制验证码，无验证码时单击直接复制整条短信**
- **语音拨号、来电提醒与通讯录同步**
  - 通过经典蓝牙 **HFP（`0x111F` ATD / AT+CHUP）** 支持电脑端 **拨号盘直接拨号、通讯录/通话记录一键外呼与实时挂断**
  - 实时捕获 iPhone 来电弹出全局交互卡片，支持在电脑端直接 **接听 / 拒接**（ANCS Positive/Negative Action）
  - 通过蓝牙 **PBAP（OBEX over RFCOMM）** 同步手机通讯录联系人（vCard 3.0 / UTF-8）与历史通话记录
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
        MAP["Classic MAP (0x1132)\n短信历史同步 / PushMessage 回复"]
        HFP["Classic HFP (0x111F)\n电脑拨号 / 挂断"]
    end

    subgraph Android["Android（蓝牙直连 + 局域网伴侣）"]
        AND_BT["Classic PBAP / MAP / HFP\n通讯录 / 短信收发 / 拨号"]
        AND_LAN["局域网浏览器 / Tasker\n实时通知 / 电量 / 来电推送"]
    end

    subgraph PC["Windows 11 PC — PhoneBridge"]
        BLE["bridge-ble (.NET 8 WinRT)\nBLE 广播 0x15 + GATT + OBEX/RFCOMM"]
        LAN["AndroidLanBridge\nHTTP + 6 位配对码网关"]
        Main["Electron Main (TypeScript)\nLocalStore 持久化 / 悬浮智能复制弹窗 / 托盘"]
        UI["React 19 + Tailwind CSS v4\n暗黑 Fluent 双栏界面"]
    end

    ANCS <--> BLE
    BAS --> BLE
    PBAP --> BLE
    MAP <--> BLE
    HFP <--> BLE
    AND_BT <--> BLE
    AND_LAN <--> LAN
    BLE <-->|NDJSON stdio| Main
    LAN <--> Main
    Main <-->|IPC| UI
```

---

## 目录结构

```text
phone-bridge/
├── .github/workflows/
│   └── code-review.yml          # GitHub Actions Push/PR 自动化代码审查与 .NET 自检
├── .githooks/                   # 本地 pre-commit / pre-push 提交审查钩子
├── bridge-ble/                  # C# (.NET 8 WinRT) 蓝牙核心桥接服务
│   ├── Protocol/
│   │   ├── AncsParser.cs        # Apple ANCS 二进制通知与 TLV 分包解析器
│   │   └── JsonRpcProtocol.cs   # NDJSON 跨进程通信协议
│   ├── Services/
│   │   ├── BleDeviceService.cs  # BLE 发现、ANCS 0x15 广播、断线重订阅与电量
│   │   ├── ObexClient.cs        # OBEX 1.2 over RFCOMM（GET / PUT 分片传输）
│   │   ├── PbapMapService.cs    # PBAP 通讯录/通话 + MAP 历史/增量同步与 PushMessage 发短信
│   │   └── HfpCallService.cs    # HFP Audio Gateway (0x111F) 拨号与挂断
│   └── Program.cs
├── scripts/
│   ├── code-review-scan.mjs     # 零外部依赖静态代码规范与安全扫描器
│   ├── install-hooks.mjs        # 一键启用本地 .githooks
│   └── make-ico.mjs             # 从 icon.png 生成 Windows .ico 图标
├── src/
│   ├── shared/                  # 跨进程共享类型、OTP 验证码提取与 Vitest 单元测试
│   ├── main/                    # Electron 主进程、LocalStore、AndroidLanBridge、模拟引擎
│   └── renderer/                # React + TypeScript + Tailwind 暗黑 Fluent 桌面前端
├── resources/
│   ├── icon.png                 # 窗口与系统托盘图标
│   └── icon.ico                 # Windows 可执行文件图标
├── package.json
└── README.md
```

---

## 环境要求

- **操作系统**：Windows 11（或 Windows 10 2004+），具备支持 BLE（低功耗蓝牙）的蓝牙适配器
- **Node.js**：v20+（推荐 v22 / v26）
- **.NET SDK**：.NET 8.0 SDK（用于编译 `bridge-ble`）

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

### 打包 Windows `.exe`（便携版 + 免解压目录版）

```powershell
# 一键编译蓝牙核心 + Electron 主进程/前端，并打包至 release/ 目录
npm run dist:win
```

打包完成后会在 `release/` 目录生成：
- `release/PhoneBridge-0.1.0-portable.exe`：单文件绿色便携版，适合拷贝携带或发布到 GitHub Releases；
- `release/win-unpacked/PhoneBridge.exe`：免解压目录版，本机日常使用或配置 Windows 开机自启时启动更快（约 1 秒弹出）。

### 运行测试与校验

```powershell
# 静态规范与安全扫描
npm run review

# TypeScript 严格类型检查
npm run typecheck

# 运行 Vitest 单元测试（OTP 验证码防误提 + LocalStore + AndroidLanBridge + 扫描器）
npm test

# 运行 ANCS / bMessage / HFP / 平台识别自测
.\resources\ble-bridge\PhoneBridge.Ble.exe --self-test
```

---

## 自动化代码审查工作流（提交 / PR 触发）

项目内置了 **本地 Git Hooks + GitHub Actions CI/PR** 双层自动化代码审查机制，默认零外部密钥即可完整运行：

### 1. 本地提交 / 推送触发（Git Hooks）

克隆仓库后运行一次以下命令即可启用仓库内置的 `.githooks/`（将本地 `core.hooksPath` 指向 `.githooks`）：

```powershell
# 启用本地 Git Hooks（pre-commit 扫描暂存区，pre-push 执行完整校验）
npm run hooks:install

# 手动全仓静态代码审查扫描
npm run review

# 仅扫描当前 Git 暂存区变更（与 pre-commit 一致）
npm run review:staged
```

### 2. GitHub Actions 自动审查与 PR 评论反馈

工作流文件位于 [`.github/workflows/code-review.yml`](.github/workflows/code-review.yml)，在以下事件自动触发：
- **`push`**：推送至 `main`、`master`、`feat/**`、`fix/**` 分支时执行全仓静态扫描、TypeScript 类型检查、Vitest 单元测试、Electron 构建及 `dist/shared/__tests__` 产物隔离检查，并在 Windows 运行器上编译 `bridge-ble` 与运行 `--self-test`。
- **`pull_request`**（`opened` / `synchronize` / `reopened`）：除上述检查外，自动对相对基线分支的 diff 执行静态审查，将 Markdown 报告写入 **Job Summary**，并通过幂等标记 `<!-- phonebridge-code-review -->` 自动创建或更新 **PR 审查评论**（对来自 Fork 的只读 Token PR 会优雅降级为警告而非中断任务）。
- **`workflow_dispatch`**：支持在 GitHub Actions 页面随时手动触发。

### 3. 可选：接入 Claude Sonnet AI 辅助 PR 审查

CI 默认零密钥即可通过；如需在同仓库 PR 中自动附加 Claude Sonnet 的增量 Diff 审查建议，可在 GitHub 仓库的 **Settings → Secrets and variables → Actions** 中添加：
- **Secret**：`ANTHROPIC_API_KEY`（未配置时该步骤自动跳过，不影响 CI 绿灯）
- **Variable（可选）**：`ANTHROPIC_MODEL`（默认 `claude-sonnet-4-20250514`）

---

## 真机连接指南

### iPhone（免装 App）
1. **系统蓝牙配对**：在 Windows 11「设置 → 蓝牙和其他设备」中与 iPhone 完成配对。
2. **开启 iOS 权限开关**：在 iPhone「设置 → 蓝牙 → 本机电脑旁的 `ⓘ`」中同时开启：
   - **共享系统通知**（用于 BLE ANCS 息屏实时推送与 MAP 短信同步）
   - **同步通讯录**（用于 PBAP 通讯录与历史通话同步）
3. **避免通道抢占**：连接真机时建议暂时关闭 Windows 自带「手机连接（`PhoneExperienceHost`）」后台进程，防止抢占同一台 iPhone 的 BLE ANCS 会话。

### Android（双模式接入）
1. **蓝牙免装 App 直连**：在 Windows 11 蓝牙中配对 Android 手机并允许通讯录/信息访问权限，直接在左侧设备栏点击连接，即可使用 PBAP 通讯录/通话、MAP 短信收发与 HFP 拨号。
2. **局域网实时通知（伴侣网关）**：点击应用顶部 **「Android 局域网」** 启动网关服务，Android 手机连同一 Wi-Fi 后用浏览器打开显示的局域网地址并输入 6 位配对码，即可实时推送通知、电量、短信与来电（兼容 Tasker / MacroDroid 自动转发）。

---

## 里程碑与后续规划

- [x] 扩展 Android 双模式支持（经典蓝牙 PBAP/MAP/HFP + 局域网伴侣网关实时推送）
- [x] 支持电脑端直接回复短信与发起拨号（HFP / MAP PushMessage）
- [x] Windows `.exe` 一键打包（Electron Builder 便携版 + 免解压目录版，内置蓝牙服务，运行需 .NET 8 Runtime）
- [x] 提交 / PR 自动化代码审查工作流（本地 Git Hooks + GitHub Actions）
- [ ] 应用设置页内置「开机自动启动 / 启动静默缩进托盘」开关
- [ ] 蓝牙核心自包含（Self-Contained）打包，免除目标电脑预装 .NET 8 Runtime
- [ ] 安全与架构加固（Electron 渲染沙盒、导航拦截、LocalStore 异步防抖写盘与蓝牙服务崩溃自愈）
