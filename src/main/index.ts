import {
  app,
  BrowserWindow,
  clipboard,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  powerMonitor,
  safeStorage,
  screen,
  shell,
  Tray
} from 'electron';
import crypto from 'node:crypto';
import path from 'node:path';
import {
  ActionResult,
  AppSettings,
  AppStateSnapshot,
  BridgeEvent,
  CallRecord,
  DeviceInfo,
  EmailAccountInput,
  EmailMessage,
  MockActionType,
  PhoneNotification
} from '../shared/types';
import { LocalStore } from './services/LocalStore';
import { BleBridgeManager } from './services/BleBridgeManager';
import { AndroidLanBridge, AndroidLanConnectedDevice } from './services/AndroidLanBridge';
import { EmailCredentialStore } from './services/EmailCredentialStore';
import { EmailOtpService, EmailSyncBatchEvent } from './services/EmailOtpService';
import { MockDeviceSimulator } from './services/MockDeviceSimulator';
import { extractOtpCode } from '../shared/otp';

// Prevent Windows Chromium GPU 256px tile tearing/text clipping in dark scrollable chat bubbles.
app.disableHardwareAcceleration();

const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

function getResourcesDir(projectRoot: string): string {
  return app.isPackaged ? process.resourcesPath : path.join(projectRoot, 'resources');
}

let mainWindow: BrowserWindow | null = null;
let toastWindow: BrowserWindow | null = null;
let toastHideTimer: NodeJS.Timeout | null = null;
let callToastWindow: BrowserWindow | null = null;
let callToastHideTimer: NodeJS.Timeout | null = null;
let activeCallToastUid: number | null = null;
let lastToastCopyText = '';
let tray: Tray | null = null;
let isQuitting = false;

let store: LocalStore;
let bleBridge: BleBridgeManager;
let androidLan: AndroidLanBridge;
let emailService: EmailOtpService;
let mockSim: MockDeviceSimulator;

let devices: DeviceInfo[] = [];
let activeDevice: DeviceInfo | null = null;
let activeCall: CallRecord | null = null;
let hasAttemptedAutoConnect = false;
let hasTriggeredInitialSync = false;
let syncingHistory = false;
let syncingEmail = false;
let emailNotifCounter = 800_000_000;
let disconnectDebounceTimer: NodeJS.Timeout | null = null;

interface PendingBridgeRequest {
  resolve: (res: ActionResult) => void;
  timer: NodeJS.Timeout;
  messageId?: string;
  callId?: string;
  callUid?: number;
  phoneNumber?: string;
}

const BRIDGE_REQUEST_TIMEOUT_MS = 35_000;
const pendingBridgeRequests = new Map<string, PendingBridgeRequest>();

function createRequestId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID()}`;
}

function sanitizeSmsRecipient(raw: string): string | null {
  if (/[\r\n\0]/.test(raw)) return null;
  const cleaned = raw.replace(/^tel:/i, '').trim().replace(/[\s\-()]/g, '');
  if (!/^\+?\d{2,24}$/.test(cleaned)) return null;
  return cleaned;
}

function sanitizeDialNumber(raw: string): string | null {
  if (/[\r\n\0]/.test(raw)) return null;
  const stripped = raw.replace(/^tel:/i, '').trim().replace(/[\s\-()]/g, '');
  if (!stripped || stripped.length > 32) return null;
  if (!/^\+?\d+$/.test(stripped)) return null;
  return stripped;
}

function sanitizeDisplayLabel(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = raw.replace(/[\r\n\0]/g, ' ').trim();
  return cleaned ? cleaned.slice(0, 100) : undefined;
}

function failAllPendingRequests(reason: string): void {
  if (pendingBridgeRequests.size === 0) return;
  for (const [reqId, pending] of pendingBridgeRequests.entries()) {
    pendingBridgeRequests.delete(reqId);
    clearTimeout(pending.timer);
    if (pending.messageId) {
      store.updateSmsStatus(pending.messageId, 'failed');
    }
    if (pending.callId) {
      store.updateCallStatus(pending.callUid ?? 0, 'ended', pending.callId);
      if (activeCall?.id === pending.callId) {
        activeCall = null;
      }
    }
    pending.resolve({
      ok: false,
      error: reason,
      ...(pending.messageId ? { messageId: pending.messageId } : {}),
      ...(pending.callId ? { callId: pending.callId } : {})
    });
  }
}

function buildSnapshot(): AppStateSnapshot {
  const settings = store.getSettings();
  const visibleDevices = settings.mockMode ? [mockSim.getDevice()] : devices;
  const currentActive = settings.mockMode ? mockSim.getDevice() : activeDevice;

  return {
    devices: visibleDevices,
    activeDevice: currentActive,
    notifications: store.getNotifications(),
    smsThreads: store.getSmsThreads(),
    callHistory: store.getCallHistory(),
    contacts: store.getContacts(),
    activeCall,
    androidLan: androidLan.getStatus(),
    emailAccounts: emailService ? emailService.getAccounts() : [],
    emailMessages: store.getEmailMessages(),
    syncingEmail,
    settings,
    bridgeHealthy: settings.mockMode ? true : bleBridge.isHealthy(),
    bridgeStatusText: settings.mockMode
      ? '模拟调试模式已开启（无需真机即可全功能演示）'
      : bleBridge.getStatusText(),
    syncingHistory
  };
}

function broadcastState(): void {
  const snapshot = buildSnapshot();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('pb:state-changed', snapshot);
  }
  updateTrayMenu();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

interface ToastOptions {
  explicitOtp?: string | null;
  autoCopied?: boolean;
}

function showFloatingToast(title: string, body: string, options?: ToastOptions): void {
  const workArea = screen.getPrimaryDisplay().workArea;
  const width = 360;
  const height = 116;
  const x = workArea.x + workArea.width - width - 16;
  const y = workArea.y + workArea.height - height - 16;

  const otp = options?.explicitOtp ?? extractOtpCode(body);
  lastToastCopyText = otp ?? body;
  const autoCopied = Boolean(options?.autoCopied && otp);
  const actionHint = autoCopied
    ? `✓ 已自动复制验证码：${otp}（点击可再次复制）`
    : otp
      ? `点击复制验证码：${otp}`
      : '点击复制整条消息';

  if (!toastWindow || toastWindow.isDestroyed()) {
    toastWindow = new BrowserWindow({
      width,
      height,
      x,
      y,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    toastWindow.setAlwaysOnTop(true, 'screen-saver');
    toastWindow.webContents.on('will-navigate', (event, url) => {
      event.preventDefault();
      if (url.startsWith('phonebridge://copy') && lastToastCopyText) {
        clipboard.writeText(lastToastCopyText);
      }
      if (toastHideTimer) {
        clearTimeout(toastHideTimer);
        toastHideTimer = null;
      }
      if (toastWindow && !toastWindow.isDestroyed()) {
        toastWindow.hide();
      }
    });
    toastWindow.on('closed', () => {
      toastWindow = null;
    });
  } else {
    toastWindow.setBounds({ x, y, width, height });
  }

  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;background:transparent;font-family:"Segoe UI Variable","Microsoft YaHei UI",sans-serif;overflow:hidden;user-select:none;}
    .card{position:relative;box-sizing:border-box;width:360px;height:116px;background:rgba(33,29,28,0.97);border:1px solid rgba(240,138,108,0.52);border-radius:14px;padding:12px 34px 10px 16px;color:#f5f2f0;box-shadow:0 12px 28px rgba(0,0,0,0.48);display:flex;flex-direction:column;justify-content:space-between;cursor:pointer;}
    .card:hover{background:rgba(44,38,36,0.98);border-color:rgba(240,138,108,0.85);}
    .close{position:absolute;top:8px;right:10px;width:22px;height:22px;border-radius:6px;border:none;background:transparent;color:#a89f9a;font-size:14px;line-height:22px;text-align:center;cursor:pointer;}
    .close:hover{background:rgba(255,255,255,0.1);color:#fff;}
    .hdr{display:flex;align-items:center;gap:8px;}
    .dot{width:8px;height:8px;border-radius:999px;background:#f08a6c;flex-shrink:0;}
    .title{font-size:13px;font-weight:600;color:#f9b59f;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .body{font-size:12.5px;line-height:1.4;color:#e8e1dc;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;}
    .hint{font-size:11px;color:${autoCopied ? '#6ee7b7' : otp ? '#f7a890' : '#a39a95'};font-weight:${otp ? '600' : '400'};}
  </style></head><body>
    <div class="card" onclick="location.href='phonebridge://copy'">
      <button class="close" title="仅关闭提示" onclick="event.stopPropagation();location.href='phonebridge://dismiss'">×</button>
      <div class="hdr"><span class="dot"></span><div class="title">${escapeHtml(title)}</div></div>
      <div class="body">${escapeHtml(body)}</div>
      <div class="hint">${escapeHtml(actionHint)}</div>
    </div>
  </body></html>`;

  void toastWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  toastWindow.showInactive();

  if (toastHideTimer) clearTimeout(toastHideTimer);
  toastHideTimer = setTimeout(() => {
    toastHideTimer = null;
    if (toastWindow && !toastWindow.isDestroyed()) {
      toastWindow.hide();
    }
  }, 10000);
}

function hideIncomingCallToast(): void {
  activeCallToastUid = null;
  if (callToastHideTimer) {
    clearTimeout(callToastHideTimer);
    callToastHideTimer = null;
  }
  if (callToastWindow && !callToastWindow.isDestroyed()) {
    callToastWindow.hide();
  }
}

function respondToIncomingCall(uid: number, action: 'positive' | 'negative'): void {
  if (!store.getSettings().mockMode) {
    bleBridge.send({ type: 'perform_action', uid, action });
  }
  const targetCallId = activeCall?.uid === uid ? activeCall.id : undefined;
  const status = action === 'positive' ? 'answered' : 'declined';
  const updated = store.updateCallStatus(uid, status, targetCallId);
  if (activeCall?.uid === uid) {
    activeCall = action === 'positive' ? updated : null;
    if (action === 'positive' && updated) {
      const answeredId = updated.id;
      setTimeout(() => {
        if (activeCall?.id === answeredId) {
          store.updateCallStatus(uid, 'ended', answeredId);
          activeCall = null;
          broadcastState();
        }
      }, 4000);
    }
  }
  hideIncomingCallToast();
  broadcastState();
}

function showIncomingCallToast(call: CallRecord): void {
  const workArea = screen.getPrimaryDisplay().workArea;
  const width = 360;
  const height = 152;
  const x = workArea.x + workArea.width - width - 16;
  const y = workArea.y + workArea.height - height - 16;

  activeCallToastUid = call.uid;

  if (!callToastWindow || callToastWindow.isDestroyed()) {
    callToastWindow = new BrowserWindow({
      width,
      height,
      x,
      y,
      frame: false,
      transparent: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    callToastWindow.setAlwaysOnTop(true, 'screen-saver');
    callToastWindow.webContents.on('will-navigate', (event, url) => {
      event.preventDefault();
      const uid = activeCallToastUid;
      if (url.startsWith('phonebridge://call-accept') && typeof uid === 'number') {
        respondToIncomingCall(uid, 'positive');
      } else if (url.startsWith('phonebridge://call-decline') && typeof uid === 'number') {
        respondToIncomingCall(uid, 'negative');
      } else {
        hideIncomingCallToast();
      }
    });
    callToastWindow.on('closed', () => {
      callToastWindow = null;
    });
  } else {
    callToastWindow.setBounds({ x, y, width, height });
  }

  const subtitleText = call.subtitle ? `${call.subtitle} · 正在呼叫您的手机` : '正在呼叫您的手机';
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    html,body{margin:0;padding:0;background:transparent;font-family:"Microsoft YaHei UI","Segoe UI",sans-serif;overflow:hidden;user-select:none;}
    .card{position:relative;box-sizing:border-box;width:360px;height:152px;background:rgba(28,24,23,0.98);border:1px solid rgba(52,211,153,0.55);border-radius:16px;padding:14px 16px 14px 16px;color:#f5f2f0;box-shadow:0 14px 32px rgba(0,0,0,0.58);display:flex;flex-direction:column;justify-content:space-between;}
    .close{position:absolute;top:10px;right:10px;width:24px;height:24px;border-radius:7px;border:none;background:transparent;color:#9b928d;font-size:15px;line-height:24px;text-align:center;cursor:pointer;}
    .close:hover{background:rgba(255,255,255,0.1);color:#fff;}
    .top{display:flex;align-items:center;gap:10px;padding-right:24px;}
    .badge{width:38px;height:38px;border-radius:999px;background:rgba(16,185,129,0.18);border:1px solid rgba(52,211,153,0.45);display:flex;align-items:center;justify-content:center;font-size:18px;flex-shrink:0;}
    .info{min-width:0;flex:1;}
    .label{font-size:11px;color:#6ee7b7;font-weight:600;display:flex;align-items:center;gap:6px;margin-bottom:2px;}
    .dot{width:7px;height:7px;border-radius:999px;background:#34d399;display:inline-block;}
    .caller{font-size:16px;font-weight:700;color:#ffffff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
    .sub{font-size:11.5px;color:#b8afa9;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px;}
    .actions{display:flex;gap:10px;margin-top:8px;}
    .btn{flex:1;height:38px;border:none;border-radius:10px;font-size:13px;font-weight:700;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;transition:filter 0.15s;}
    .btn:hover{filter:brightness(1.1);}
    .decline{background:#dc2626;color:#fff;}
    .accept{background:#10b981;color:#081c15;}
  </style></head><body>
    <div class="card">
      <button class="close" title="仅隐藏浮窗" onclick="location.href='phonebridge://dismiss'">×</button>
      <div class="top">
        <div class="badge">📞</div>
        <div class="info">
          <div class="label"><span class="dot"></span>来电提醒</div>
          <div class="caller">${escapeHtml(call.caller)}</div>
          <div class="sub">${escapeHtml(subtitleText)}</div>
        </div>
      </div>
      <div class="actions">
        <button class="btn decline" onclick="location.href='phonebridge://call-decline'">挂断 / 拒接</button>
        <button class="btn accept" onclick="location.href='phonebridge://call-accept'">接听电话</button>
      </div>
    </div>
  </body></html>`;

  void callToastWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  callToastWindow.showInactive();

  if (callToastHideTimer) clearTimeout(callToastHideTimer);
  callToastHideTimer = setTimeout(() => {
    hideIncomingCallToast();
  }, 65_000);
}

function showDesktopToast(title: string, body: string, options?: ToastOptions): void {
  if (!store.getSettings().desktopNotifications) return;
  showFloatingToast(title, body, options);
  if (Notification.isSupported()) {
    const toast = new Notification({ title, body, silent: false });
    toast.on('click', () => {
      if (mainWindow) {
        mainWindow.show();
        mainWindow.focus();
      }
    });
    toast.show();
  }
}

function notifyNewOtpEmail(msg: EmailMessage): void {
  const otp = msg.extractedOtp;
  if (!otp) return;

  const shouldAutoCopy = store.getSettings().autoCopyEmailOtp;
  if (shouldAutoCopy) {
    clipboard.writeText(otp);
  }

  emailNotifCounter += 1;
  store.addNotification({
    uid: emailNotifCounter,
    deviceId: msg.accountId,
    appId: 'email.imap',
    appName: '邮箱验证码',
    category: 'email',
    title: msg.subject,
    subtitle: msg.id,
    message: `验证码 ${otp} · ${msg.from}`,
    timestamp: msg.receivedAt
  });

  showDesktopToast(
    `邮箱验证码 · ${msg.from}`,
    `${msg.subject}\n${msg.snippet}`,
    {
      explicitOtp: otp,
      autoCopied: shouldAutoCopy
    }
  );
}

function createTrayIcon(): Electron.NativeImage {
  const pngPath = path.join(getResourcesDir(PROJECT_ROOT), 'icon.png');
  return nativeImage.createFromPath(pngPath).resize({ width: 16, height: 16 });
}

function updateTrayMenu(): void {
  if (!tray) return;
  const snap = buildSnapshot();
  const statusLabel = snap.activeDevice?.connected
    ? `${snap.activeDevice.name} · 已连接${snap.activeDevice.batteryLevel != null ? ` (${snap.activeDevice.batteryLevel}%)` : ''}`
    : '未连接手机';

  const menu = Menu.buildFromTemplate([
    { label: `PhoneBridge — ${statusLabel}`, enabled: false },
    { type: 'separator' },
    {
      label: '打开主界面',
      click: () => {
        mainWindow?.show();
        mainWindow?.focus();
      }
    },
    { type: 'separator' },
    {
      label: '退出 PhoneBridge',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);
  tray.setContextMenu(menu);
}

function setupTray(): void {
  tray = new Tray(createTrayIcon());
  tray.setToolTip('PhoneBridge — 无线手机连接');
  tray.on('double-click', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
  updateTrayMenu();
}

function handleBridgeEvent(evt: BridgeEvent): void {
  if (store.getSettings().mockMode) return;

  switch (evt.type) {
    case 'ready': {
      // Seed already-persisted MAP SMS handles so the bridge only fetches truly new SMS
      const knownHandles: string[] = [];
      for (const thread of store.getSmsThreads()) {
        for (const msg of thread.messages) {
          if (msg.id.startsWith('map-')) {
            knownHandles.push(msg.id.slice(4));
          }
        }
      }
      if (knownHandles.length > 0) {
        bleBridge.send({ type: 'seed_known_handles', handles: knownHandles });
      }
      bleBridge.send({ type: 'list_devices' });
      break;
    }
    case 'device_list': {
      const lanDevices = devices.filter((d) => d.transport === 'lan-wifi');
      devices = [...(evt.devices ?? []), ...lanDevices];
      if (devices.length > 0) {
        const lastId = store.getSettings().lastDeviceId;
        const matched =
          (activeDevice &&
            (devices.find((d) => d.id === activeDevice!.id) ??
              devices.find((d) => d.name === activeDevice!.name))) ??
          devices.find((d) => d.id === lastId) ??
          devices[0];
        activeDevice = matched;

        if (
          !hasAttemptedAutoConnect &&
          activeDevice &&
          activeDevice.transport !== 'lan-wifi' &&
          (activeDevice.platform === 'ios' || activeDevice.platform === 'android')
        ) {
          hasAttemptedAutoConnect = true;
          bleBridge.send({ type: 'connect', deviceId: activeDevice.id });
        }
      } else {
        activeDevice = null;
      }
      break;
    }
    case 'connection_state': {
      const target = devices.find(
        (d) => d.id === evt.deviceId || d.id === `ble|${evt.deviceId}` || d.name === evt.deviceName
      );
      if (evt.connected) {
        if (disconnectDebounceTimer) {
          clearTimeout(disconnectDebounceTimer);
          disconnectDebounceTimer = null;
        }
        if (target) {
          target.connected = true;
          target.ancsReady = Boolean(evt.ancsReady);
          target.lastSeenAt = evt.timestamp || new Date().toISOString();
          activeDevice = target;
        } else if (evt.deviceId) {
          activeDevice = {
            id: evt.deviceId,
            name: evt.deviceName || 'iPhone',
            platform: 'ios',
            connected: true,
            paired: true,
            batteryLevel: null,
            lastSeenAt: evt.timestamp || new Date().toISOString(),
            transport: 'ble-ancs',
            ancsReady: Boolean(evt.ancsReady)
          };
        }
        if (!hasTriggeredInitialSync) {
          hasTriggeredInitialSync = true;
          const hasLocalCache =
            store.getContacts().length > 0 || store.getSmsThreads().length > 0;
          bleBridge.send({ type: hasLocalCache ? 'sync_sms_quick' : 'sync_history' });
        }
      } else {
        // Debounce transient 1-2s BLE radio blips (e.g. during RFCOMM MAP activity)
        if (!disconnectDebounceTimer) {
          disconnectDebounceTimer = setTimeout(() => {
            disconnectDebounceTimer = null;
            if (target) {
              target.connected = false;
              target.ancsReady = false;
            }
            if (activeDevice && (activeDevice.id === evt.deviceId || activeDevice.id === `ble|${evt.deviceId}`)) {
              activeDevice.connected = false;
              activeDevice.ancsReady = false;
            }
            broadcastState();
          }, 4000);
        }
      }
      break;
    }
    case 'contacts_synced': {
      if (Array.isArray(evt.contacts)) {
        store.setContacts(evt.contacts);
      }
      break;
    }
    case 'calls_synced': {
      if (Array.isArray(evt.calls)) {
        store.mergeSyncedCalls(evt.calls);
      }
      break;
    }
    case 'sms_synced': {
      if (Array.isArray(evt.smsList)) {
        const isInc = Boolean(evt.incremental);
        const newlyAdded = store.mergeSyncedSms(evt.smsList, isInc);
        if (isInc && newlyAdded.length > 0) {
          for (const msg of newlyAdded) {
            store.addNotification({
              uid: Date.now() % 100000000,
              deviceId: activeDevice?.id ?? 'ios',
              appId: 'com.apple.MobileSMS',
              appName: '信息',
              category: 'social',
              title: msg.sender,
              message: msg.body,
              timestamp: msg.timestamp
            });
            showDesktopToast(`新短信 · ${msg.sender}`, msg.body);
          }
        }
      }
      break;
    }
    case 'sync_status': {
      syncingHistory = Boolean(evt.syncing);
      break;
    }
    case 'battery_update': {
      const target = devices.find(
        (d) => d.id === evt.deviceId || d.id === `ble|${evt.deviceId}`
      );
      if (target) target.batteryLevel = evt.batteryLevel ?? null;
      if (
        activeDevice &&
        (activeDevice.id === evt.deviceId || activeDevice.id === `ble|${evt.deviceId}`)
      ) {
        activeDevice.batteryLevel = evt.batteryLevel ?? null;
      }
      break;
    }
    case 'notification_added': {
      if (evt.notification) {
        const { notification, smsMessage } = store.addNotification(evt.notification);
        if (smsMessage) {
          showDesktopToast(`新短信 · ${smsMessage.sender}`, smsMessage.body);
        } else {
          showDesktopToast(`${notification.appName} · ${notification.title}`, notification.message);
        }
      }
      break;
    }
    case 'notification_removed': {
      if (typeof evt.uid === 'number') {
        store.dismissNotification(evt.uid);
      }
      break;
    }
    case 'incoming_call': {
      if (typeof evt.uid === 'number') {
        activeCall = store.addIncomingCall(
          evt.uid,
          evt.caller || '未知来电',
          evt.subtitle,
          evt.timestamp
        );
        showIncomingCallToast(activeCall);
      }
      break;
    }
    case 'call_ended': {
      if (typeof evt.uid === 'number') {
        const targetCallId = activeCall?.uid === evt.uid ? activeCall.id : undefined;
        const nextStatus = activeCall?.status === 'ringing' ? 'missed' : 'ended';
        store.updateCallStatus(evt.uid, nextStatus, targetCallId);
        if (activeCall?.uid === evt.uid) {
          activeCall = null;
        }
        if (activeCallToastUid === evt.uid) {
          hideIncomingCallToast();
        }
      }
      break;
    }
    case 'sms_sent': {
      const pending = evt.requestId ? pendingBridgeRequests.get(evt.requestId) : undefined;
      if (pending && evt.requestId) {
        pendingBridgeRequests.delete(evt.requestId);
        clearTimeout(pending.timer);
        const ok = Boolean(evt.success);
        if (pending.messageId) {
          store.updateSmsStatus(pending.messageId, ok ? 'sent' : 'failed');
        }
        pending.resolve(
          ok
            ? { ok: true, messageId: pending.messageId }
            : { ok: false, error: evt.error || '短信发送失败', messageId: pending.messageId }
        );
      }
      break;
    }
    case 'call_dialed': {
      const pending = evt.requestId ? pendingBridgeRequests.get(evt.requestId) : undefined;
      const ok = Boolean(evt.success);
      if (pending && evt.requestId) {
        pendingBridgeRequests.delete(evt.requestId);
        clearTimeout(pending.timer);
      }
      if (!ok) {
        const targetCallId =
          pending?.callId ?? (activeCall?.status === 'dialing' ? activeCall.id : undefined);
        const targetUid = pending?.callUid ?? activeCall?.uid ?? 0;
        if (targetCallId) {
          store.updateCallStatus(targetUid, 'ended', targetCallId);
          if (activeCall?.id === targetCallId) {
            activeCall = null;
          }
        }
      }
      if (pending) {
        pending.resolve(
          ok
            ? { ok: true, callId: pending.callId }
            : { ok: false, error: evt.error || '拨号失败', callId: pending.callId }
        );
      }
      break;
    }
    case 'call_hangup': {
      const pending = evt.requestId ? pendingBridgeRequests.get(evt.requestId) : undefined;
      if (pending && evt.requestId) {
        pendingBridgeRequests.delete(evt.requestId);
        clearTimeout(pending.timer);
      }
      if (activeCall) {
        store.updateCallStatus(activeCall.uid, 'ended', activeCall.id);
        activeCall = null;
      }
      if (pending) {
        const ok = evt.success !== false;
        pending.resolve(ok ? { ok: true } : { ok: false, error: evt.error || '挂断失败' });
      }
      break;
    }
    case 'error': {
      if (activeDevice && evt.message) {
        activeDevice.errorHint = evt.message;
      }
      break;
    }
    default:
      break;
  }

  broadcastState();
}

function registerIpcHandlers(): void {
  ipcMain.handle('pb:get-state', () => buildSnapshot());

  ipcMain.handle('pb:list-devices', () => {
    if (!store.getSettings().mockMode) {
      bleBridge.send({ type: 'list_devices' });
    }
    broadcastState();
  });

  ipcMain.handle('pb:connect-device', (_e, deviceId: string) => {
    store.updateSettings({ lastDeviceId: deviceId });
    if (store.getSettings().mockMode) {
      if (!mockSim.getDevice().connected) mockSim.toggleConnect();
    } else if (deviceId.startsWith('android-lan|')) {
      const target = devices.find((d) => d.id === deviceId);
      if (target) {
        target.errorHint = undefined;
        activeDevice = target;
      }
    } else {
      const target = devices.find((d) => d.id === deviceId);
      if (target) {
        target.errorHint = undefined;
        activeDevice = target;
      }
      bleBridge.send({ type: 'connect', deviceId });
    }
    broadcastState();
  });

  ipcMain.handle('pb:disconnect-device', () => {
    if (store.getSettings().mockMode) {
      if (mockSim.getDevice().connected) mockSim.toggleConnect();
    } else if (activeDevice?.transport === 'lan-wifi') {
      activeDevice.connected = false;
      void androidLan.stop();
    } else {
      bleBridge.send({ type: 'disconnect' });
    }
    broadcastState();
  });

  ipcMain.handle('pb:refresh-battery', () => {
    if (store.getSettings().mockMode) {
      mockSim.randomizeBattery();
    } else {
      bleBridge.send({ type: 'refresh_battery' });
    }
    broadcastState();
  });

  ipcMain.handle('pb:sync-history', () => {
    if (!store.getSettings().mockMode) {
      bleBridge.send({ type: 'sync_history' });
    }
    broadcastState();
  });

  ipcMain.handle('pb:dismiss-notification', (_e, uid: number) => {
    store.dismissNotification(uid);
    if (!store.getSettings().mockMode) {
      if (activeDevice?.transport === 'lan-wifi') {
        androidLan.queueCommand({ type: 'dismiss_notification', payload: { uid } });
      } else {
        bleBridge.send({ type: 'perform_action', uid, action: 'negative' });
      }
    }
    broadcastState();
  });

  ipcMain.handle('pb:clear-all-notifications', () => {
    const uids = store.clearAllNotifications();
    if (!store.getSettings().mockMode) {
      for (const uid of uids.slice(0, 20)) {
        bleBridge.send({ type: 'perform_action', uid, action: 'negative' });
      }
    }
    broadcastState();
  });

  ipcMain.handle('pb:mark-thread-read', (_e, threadId: string) => {
    if (typeof threadId === 'string' && threadId.trim()) {
      store.markThreadRead(threadId);
      broadcastState();
    }
  });

  ipcMain.handle('pb:send-sms', async (_e, rawPayload: unknown): Promise<ActionResult> => {
    if (!rawPayload || typeof rawPayload !== 'object') {
      return { ok: false, error: '无效的短信发送参数' };
    }
    const payload = rawPayload as {
      recipient?: unknown;
      body?: unknown;
      threadId?: unknown;
      senderName?: unknown;
    };

    if (typeof payload.body !== 'string') {
      return { ok: false, error: '短信内容不能为空' };
    }
    if (payload.body.includes('\0')) {
      return { ok: false, error: '短信内容包含非法字符' };
    }
    const trimmedBody = payload.body.trim();
    if (!trimmedBody) {
      return { ok: false, error: '短信内容不能为空' };
    }
    if (trimmedBody.length > 1000) {
      return { ok: false, error: '短信内容过长（最多 1000 字）' };
    }

    const threadId =
      typeof payload.threadId === 'string' && payload.threadId.trim()
        ? payload.threadId.trim().slice(0, 120)
        : undefined;
    const senderName = sanitizeDisplayLabel(payload.senderName);

    const rawRecipient = typeof payload.recipient === 'string' ? payload.recipient.trim() : '';
    let cleanPhone: string | null = rawRecipient ? sanitizeSmsRecipient(rawRecipient) : null;
    if (!cleanPhone && rawRecipient) {
      const resolvedFromRecipient = store.resolvePhoneNumberForThread(rawRecipient);
      if (resolvedFromRecipient) {
        cleanPhone = sanitizeSmsRecipient(resolvedFromRecipient);
      }
    }
    if (!cleanPhone && threadId) {
      const resolvedFromThread = store.resolvePhoneNumberForThread(threadId);
      if (resolvedFromThread) {
        cleanPhone = sanitizeSmsRecipient(resolvedFromThread);
      }
    }
    if (!cleanPhone && senderName) {
      const resolvedFromSender = store.resolvePhoneNumberForThread(senderName);
      if (resolvedFromSender) {
        cleanPhone = sanitizeSmsRecipient(resolvedFromSender);
      }
    }

    if (!cleanPhone) {
      return { ok: false, error: '未能识别有效的收件人手机号，请手动输入号码后重试' };
    }

    if (store.getSettings().mockMode) {
      const { message } = store.addOutgoingSms({
        threadId,
        senderName,
        phoneNumber: cleanPhone,
        body: trimmedBody,
        status: 'sent'
      });
      broadcastState();
      return { ok: true, messageId: message.id };
    }

    if (activeDevice?.transport === 'lan-wifi') {
      const { message } = store.addOutgoingSms({
        threadId,
        senderName,
        phoneNumber: cleanPhone,
        body: trimmedBody,
        status: 'sending'
      });
      const queued = androidLan.queueCommand({
        type: 'send_sms',
        payload: { recipient: cleanPhone, body: trimmedBody, messageId: message.id }
      });
      if (!queued) {
        store.updateSmsStatus(message.id, 'failed');
        broadcastState();
        return {
          ok: false,
          error: 'Android 局域网设备未连接，请先在「Android 局域网」完成配对',
          messageId: message.id
        };
      }
      store.updateSmsStatus(message.id, 'sent');
      broadcastState();
      return { ok: true, messageId: message.id };
    }

    const { message } = store.addOutgoingSms({
      threadId,
      senderName,
      phoneNumber: cleanPhone,
      body: trimmedBody,
      status: 'sending'
    });
    broadcastState();

    const requestId = createRequestId('sms');
    const sent = bleBridge.send({
      type: 'send_sms',
      requestId,
      recipient: cleanPhone,
      body: trimmedBody
    });
    if (!sent) {
      store.updateSmsStatus(message.id, 'failed');
      broadcastState();
      return { ok: false, error: '蓝牙桥接服务未就绪', messageId: message.id };
    }

    return new Promise<ActionResult>((resolve) => {
      const timer = setTimeout(() => {
        pendingBridgeRequests.delete(requestId);
        store.updateSmsStatus(message.id, 'failed');
        broadcastState();
        resolve({
          ok: false,
          error: '短信发送超时，请确认 iPhone 蓝牙已连接并开启「显示通知」',
          messageId: message.id
        });
      }, BRIDGE_REQUEST_TIMEOUT_MS);

      pendingBridgeRequests.set(requestId, {
        resolve,
        timer,
        messageId: message.id,
        phoneNumber: cleanPhone
      });
    });
  });

  ipcMain.handle('pb:dial-call', async (_e, rawPayload: unknown): Promise<ActionResult> => {
    if (!rawPayload || typeof rawPayload !== 'object') {
      return { ok: false, error: '无效的拨号参数' };
    }
    const payload = rawPayload as { phoneNumber?: unknown; callerName?: unknown };
    if (typeof payload.phoneNumber !== 'string') {
      return { ok: false, error: '请输入有效的电话号码' };
    }
    const cleanNumber = sanitizeDialNumber(payload.phoneNumber);
    if (!cleanNumber) {
      return { ok: false, error: '电话号码格式无效（仅支持数字及可选首位 + 号，且不超过 32 位）' };
    }
    const callerName = sanitizeDisplayLabel(payload.callerName);

    const call = store.addOutgoingCall(cleanNumber, callerName);
    activeCall = call;
    broadcastState();

    if (store.getSettings().mockMode) {
      const callId = call.id;
      const callUid = call.uid;
      setTimeout(() => {
        if (activeCall?.id === callId && activeCall.status === 'dialing') {
          const updated = store.updateCallStatus(callUid, 'answered', callId);
          if (updated) {
            activeCall = updated;
            broadcastState();
          }
        }
      }, 1500);
      return { ok: true, callId };
    }

    if (activeDevice?.transport === 'lan-wifi') {
      const queued = androidLan.queueCommand({
        type: 'dial_call',
        payload: { phoneNumber: cleanNumber, callerName, callId: call.id }
      });
      if (!queued) {
        store.updateCallStatus(call.uid, 'ended', call.id);
        if (activeCall?.id === call.id) {
          activeCall = null;
        }
        broadcastState();
        return {
          ok: false,
          error: 'Android 局域网设备未连接，请先在「Android 局域网」完成配对',
          callId: call.id
        };
      }
      return { ok: true, callId: call.id };
    }

    const requestId = createRequestId('dial');
    const sent = bleBridge.send({
      type: 'dial_call',
      requestId,
      phoneNumber: cleanNumber,
      callerName
    });
    if (!sent) {
      store.updateCallStatus(call.uid, 'ended', call.id);
      if (activeCall?.id === call.id) {
        activeCall = null;
      }
      broadcastState();
      return { ok: false, error: '蓝牙桥接服务未就绪', callId: call.id };
    }

    return new Promise<ActionResult>((resolve) => {
      const timer = setTimeout(() => {
        pendingBridgeRequests.delete(requestId);
        store.updateCallStatus(call.uid, 'ended', call.id);
        if (activeCall?.id === call.id) {
          activeCall = null;
        }
        broadcastState();
        resolve({
          ok: false,
          error: '拨号超时，请确认 iPhone 蓝牙通话 (HFP) 已连接',
          callId: call.id
        });
      }, BRIDGE_REQUEST_TIMEOUT_MS);

      pendingBridgeRequests.set(requestId, {
        resolve,
        timer,
        callId: call.id,
        callUid: call.uid,
        phoneNumber: cleanNumber
      });
    });
  });

  ipcMain.handle('pb:hangup-call', async (): Promise<ActionResult> => {
    if (store.getSettings().mockMode) {
      if (activeCall) {
        store.updateCallStatus(activeCall.uid, 'ended', activeCall.id);
        activeCall = null;
      }
      broadcastState();
      return { ok: true };
    }

    if (activeDevice?.transport === 'lan-wifi') {
      androidLan.queueCommand({
        type: 'hangup_call',
        payload: { callId: activeCall?.id }
      });
      if (activeCall) {
        store.updateCallStatus(activeCall.uid, 'ended', activeCall.id);
        activeCall = null;
      }
      broadcastState();
      return { ok: true };
    }

    const requestId = createRequestId('hangup');
    const sent = bleBridge.send({ type: 'hangup_call', requestId });
    if (!sent) {
      if (activeCall) {
        store.updateCallStatus(activeCall.uid, 'ended', activeCall.id);
        activeCall = null;
        broadcastState();
      }
      return { ok: false, error: '蓝牙桥接服务未就绪' };
    }

    return new Promise<ActionResult>((resolve) => {
      const timer = setTimeout(() => {
        pendingBridgeRequests.delete(requestId);
        if (activeCall) {
          store.updateCallStatus(activeCall.uid, 'ended', activeCall.id);
          activeCall = null;
          broadcastState();
        }
        resolve({ ok: false, error: '挂断指令超时' });
      }, BRIDGE_REQUEST_TIMEOUT_MS);

      pendingBridgeRequests.set(requestId, {
        resolve,
        timer
      });
    });
  });

  ipcMain.handle('pb:respond-call', (_e, uid: number, action: 'positive' | 'negative') => {
    respondToIncomingCall(uid, action);
  });

  ipcMain.handle('pb:start-android-lan', async () => {
    try {
      return await androidLan.start();
    } catch {
      return androidLan.getStatus();
    } finally {
      broadcastState();
    }
  });

  ipcMain.handle('pb:stop-android-lan', async () => {
    await androidLan.stop();
    broadcastState();
    return androidLan.getStatus();
  });

  ipcMain.handle('pb:regenerate-android-code', () => {
    androidLan.regeneratePairingCode();
    broadcastState();
    return androidLan.getStatus();
  });

  ipcMain.handle('pb:update-settings', (_e, patch: Partial<AppSettings>) => {
    const prevMock = store.getSettings().mockMode;
    const next = store.updateSettings(patch);
    if (prevMock !== next.mockMode && !next.mockMode) {
      bleBridge.send({ type: 'list_devices' });
    }
    broadcastState();
  });

  ipcMain.handle('pb:clear-all-history', () => {
    store.clearAllHistory();
    activeCall = null;
    broadcastState();
  });

  ipcMain.handle('pb:trigger-mock', (_e, action: MockActionType) => {
    if (!store.getSettings().mockMode) {
      store.updateSettings({ mockMode: true });
    }
    switch (action) {
      case 'toggle_connect':
        mockSim.toggleConnect();
        break;
      case 'random_battery':
        mockSim.randomizeBattery();
        break;
      case 'send_notification':
      case 'send_sms_otp':
      case 'send_sms_chat': {
        const sample = mockSim.createSampleNotification(action);
        const { notification, smsMessage } = store.addNotification(sample);
        if (smsMessage) {
          showDesktopToast(`新短信 · ${smsMessage.sender}`, smsMessage.body);
        } else {
          showDesktopToast(`${notification.appName} · ${notification.title}`, notification.message);
        }
        break;
      }
      case 'incoming_call': {
        const call = mockSim.createSampleIncomingCall();
        activeCall = store.addIncomingCall(call.uid, call.caller, call.subtitle, call.timestamp);
        showIncomingCallToast(activeCall);
        break;
      }
      case 'send_email_otp': {
        const code = String(Math.floor(100000 + Math.random() * 900000));
        const now = new Date().toISOString();
        const mockEmail: EmailMessage = {
          id: `mock-mail:${Date.now()}`,
          accountId: 'mock-account',
          accountEmail: 'demo@qq.com',
          uid: Date.now() % 1000000,
          from: 'GitHub <noreply@github.com>',
          subject: `[GitHub] Please verify your device (${code})`,
          snippet: `Your verification code is ${code}. It will expire in 10 minutes.`,
          textBody: `Hi there,\n\nA sign in attempt requires further verification.\n\nVerification code: ${code}\n\nThis code expires in 10 minutes. If you did not attempt to sign in, please ignore this email.`,
          receivedAt: now,
          read: false,
          extractedOtp: code,
          isOtpEmail: true
        };
        store.mergeEmailMessages([mockEmail], false);
        notifyNewOtpEmail(mockEmail);
        break;
      }
    }
    broadcastState();
  });

  ipcMain.handle('pb:email-add-account', async (_e, input: EmailAccountInput) => {
    const res = await emailService.addAccount(input);
    broadcastState();
    return res;
  });

  ipcMain.handle('pb:email-remove-account', (_e, accountId: string) => {
    if (typeof accountId === 'string' && accountId.trim()) {
      emailService.removeAccount(accountId);
      store.removeEmailMessagesByAccount(accountId);
      broadcastState();
    }
  });

  ipcMain.handle('pb:email-sync-now', async () => {
    await emailService.syncAllNow();
    broadcastState();
  });

  ipcMain.handle('pb:email-mark-read', (_e, emailId: string) => {
    if (typeof emailId === 'string' && emailId.trim()) {
      store.markEmailRead(emailId);
      broadcastState();
    }
  });

  ipcMain.handle('pb:email-mark-all-read', (_e, accountId?: string) => {
    store.markAllEmailsRead(typeof accountId === 'string' ? accountId : undefined);
    broadcastState();
  });

  ipcMain.handle('pb:open-bluetooth-settings', () => {
    void shell.openExternal('ms-settings:bluetooth');
  });

  ipcMain.handle('pb:open-external-url', (_e, url: string) => {
    if (/^https?:\/\//i.test(url)) {
      void shell.openExternal(url);
    }
  });

  ipcMain.handle('pb:copy-clipboard', (_e, text: string) => {
    clipboard.writeText(text);
  });

  ipcMain.handle('pb:minimize-to-tray', () => {
    mainWindow?.hide();
  });
}

function createWindow(): void {
  const windowIcon = path.join(getResourcesDir(PROJECT_ROOT), 'icon.png');
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 940,
    minHeight: 620,
    icon: windowIcon,
    backgroundColor: '#1b1817',
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#1b1817',
      symbolColor: '#d6cfc9',
      height: 40
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    void mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  }

  // Close (X) button exits the entire app cleanly; minimize keeps taskbar + tray icons
  mainWindow.on('close', () => {
    isQuitting = true;
    app.quit();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  // Use process.execPath so Windows 11 displays Electron Notification toasts in dev mode
  app.setAppUserModelId(process.execPath);

  const dataPath = path.join(app.getPath('userData'), 'phone-bridge-data.json');
  const emailCredPath = path.join(app.getPath('userData'), 'email-accounts.json');
  store = new LocalStore(dataPath);
  mockSim = new MockDeviceSimulator();
  const bleLogPath = path.join(app.getPath('userData'), 'ble-bridge.log');
  bleBridge = new BleBridgeManager(PROJECT_ROOT, getResourcesDir(PROJECT_ROOT), bleLogPath);
  androidLan = new AndroidLanBridge();
  const emailCredStore = new EmailCredentialStore(emailCredPath, {
    isAvailable: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plainText: string) => safeStorage.encryptString(plainText).toString('base64'),
    decrypt: (cipherTextBase64: string) =>
      safeStorage.decryptString(Buffer.from(cipherTextBase64, 'base64'))
  });
  emailService = new EmailOtpService(emailCredStore);

  emailService.on('accounts_changed', () => {
    broadcastState();
  });

  emailService.on('sync_state', (syncing: boolean) => {
    syncingEmail = syncing;
    broadcastState();
  });

  emailService.on('new_emails', (batch: EmailSyncBatchEvent) => {
    const added = store.mergeEmailMessages(batch.messages, batch.isInitialSync);
    if (!batch.isInitialSync && added.length > 0) {
      const otpEmails = added
        .filter((m) => m.isOtpEmail && m.extractedOtp)
        .sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
      for (const msg of otpEmails) {
        notifyNewOtpEmail(msg);
      }
    }
    broadcastState();
  });

  bleBridge.on('event', handleBridgeEvent);
  bleBridge.on('status', (status?: { healthy?: boolean; text?: string }) => {
    if (status && status.healthy === false) {
      failAllPendingRequests(status.text || '蓝牙桥接服务已断开');
    }
    broadcastState();
  });

  androidLan.on('status', () => {
    broadcastState();
  });

  androidLan.on('device_paired', (lanDev: AndroidLanConnectedDevice) => {
    const lanDeviceInfo: DeviceInfo = {
      id: lanDev.id,
      name: lanDev.name,
      platform: 'android',
      connected: true,
      paired: true,
      batteryLevel: lanDev.batteryLevel,
      lastSeenAt: lanDev.lastSeenAt,
      transport: 'lan-wifi'
    };
    const withoutStaleLan = devices.filter(
      (d) => !(d.transport === 'lan-wifi' && !d.connected && d.id !== lanDev.id)
    );
    const idx = withoutStaleLan.findIndex((d) => d.id === lanDev.id);
    if (idx >= 0) {
      withoutStaleLan[idx] = lanDeviceInfo;
      devices = withoutStaleLan;
    } else {
      devices = [...withoutStaleLan, lanDeviceInfo];
    }
    if (!activeDevice || !activeDevice.connected) {
      activeDevice = lanDeviceInfo;
    }
    broadcastState();
  });

  androidLan.on('device_disconnected', (payload: { id: string }) => {
    const target = devices.find((d) => d.id === payload.id);
    if (target) {
      target.connected = false;
    }
    if (activeDevice?.id === payload.id) {
      activeDevice.connected = false;
    }
    broadcastState();
  });

  androidLan.on('battery_update', (payload: { deviceId: string; batteryLevel: number | null }) => {
    const target = devices.find((d) => d.id === payload.deviceId);
    if (target) {
      target.batteryLevel = payload.batteryLevel;
    }
    if (activeDevice?.id === payload.deviceId) {
      activeDevice.batteryLevel = payload.batteryLevel;
    }
    broadcastState();
  });

  androidLan.on('notification_added', (payload: Omit<PhoneNotification, 'read' | 'dismissed'>) => {
    const { notification, smsMessage } = store.addNotification(payload);
    if (smsMessage) {
      showDesktopToast(`新短信 · ${smsMessage.sender}`, smsMessage.body);
    } else {
      showDesktopToast(`${notification.appName} · ${notification.title}`, notification.message);
    }
    broadcastState();
  });

  androidLan.on(
    'incoming_call',
    (payload: { uid: number; caller: string; subtitle?: string; timestamp?: string }) => {
      activeCall = store.addIncomingCall(
        payload.uid,
        payload.caller,
        payload.subtitle,
        payload.timestamp
      );
      showIncomingCallToast(activeCall);
      broadcastState();
    }
  );

  androidLan.on('call_ended', () => {
    if (activeCall) {
      const nextStatus = activeCall.status === 'ringing' ? 'missed' : 'ended';
      store.updateCallStatus(activeCall.uid, nextStatus, activeCall.id);
      activeCall = null;
    }
    hideIncomingCallToast();
    broadcastState();
  });

  registerIpcHandlers();
  setupTray();
  createWindow();

  bleBridge.start();
  emailService.start();

  // Re-establish BLE ANCS subscription & refresh email mailboxes after Windows sleep/hibernation resume
  powerMonitor.on('resume', () => {
    setTimeout(() => {
      if (!isQuitting) {
        void emailService?.syncAllNow();
      }
    }, 3000);
    if (
      store.getSettings().mockMode ||
      !activeDevice ||
      activeDevice.transport === 'lan-wifi'
    ) {
      return;
    }
    const targetId = activeDevice.id;
    setTimeout(() => {
      if (!isQuitting && !store.getSettings().mockMode && activeDevice?.id === targetId) {
        bleBridge.send({ type: 'connect', deviceId: targetId });
      }
    }, 2500);
  });

  // Incremental MAP SMS polling: every 12s when connected; when disconnected, back off to 60s
  // while attempting BLE auto-reconnect every 24s (also recover iOS when BLE connected but ANCS not ready).
  let pollTick = 0;
  const pollTimer = setInterval(() => {
    pollTick += 1;
    if (
      store.getSettings().mockMode ||
      syncingHistory ||
      !activeDevice ||
      activeDevice.transport === 'lan-wifi'
    ) {
      return;
    }
    if (activeDevice.connected) {
      bleBridge.send({ type: 'sync_sms_quick' });
      if (activeDevice.platform === 'ios' && !activeDevice.ancsReady && pollTick % 2 === 0) {
        bleBridge.send({ type: 'connect', deviceId: activeDevice.id });
      }
    } else {
      if (pollTick % 2 === 0) {
        bleBridge.send({ type: 'connect', deviceId: activeDevice.id });
      }
      if (pollTick % 5 === 0) {
        bleBridge.send({ type: 'sync_sms_quick' });
      }
    }
  }, 12000);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    } else {
      mainWindow?.show();
    }
  });

  app.on('before-quit', () => {
    clearInterval(pollTimer);
  });
});

app.on('before-quit', () => {
  isQuitting = true;
  failAllPendingRequests('应用正在退出');
  bleBridge?.stop();
  emailService?.stopAll();
  void androidLan?.stop();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !store?.getSettings().minimizeToTray) {
    app.quit();
  }
});
