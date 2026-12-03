import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import http, { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';

export interface AndroidLanConnectedDevice {
  id: string;
  name: string;
  batteryLevel: number | null;
  lastSeenAt: string;
}

export interface AndroidLanStatus {
  running: boolean;
  port: number;
  urls: string[];
  pairingCode: string;
  connectedDevice: AndroidLanConnectedDevice | null;
  lastError: string | null;
}

export type AndroidLanCommandType =
  | 'dismiss_notification'
  | 'send_sms'
  | 'dial_call'
  | 'hangup_call';

export interface AndroidLanCommandInput {
  type: AndroidLanCommandType;
  payload: Record<string, unknown>;
}

export interface AndroidLanQueuedCommand extends AndroidLanCommandInput {
  id: number;
  createdAt: string;
}

export interface AndroidLanBridgeOptions {
  port?: number;
  host?: string;
}

const DEFAULT_PORT = 17890;
const DEFAULT_HOST = '0.0.0.0';
const MAX_BODY_BYTES = 64 * 1024;
const MAX_COMMAND_QUEUE = 100;
const PAIR_THROTTLE_WINDOW_MS = 60_000;
const PAIR_MAX_FAILURES = 5;
const INITIAL_EVENT_UID = 700_000_000;

const VIRTUAL_IFACE_PATTERN =
  /clash|mihomo|utun|tun|tap|vethernet|wsl|vmware|virtualbox|docker/i;

class PayloadTooLargeError extends Error {
  constructor() {
    super('Payload Too Large');
    this.name = 'PayloadTooLargeError';
  }
}

class InvalidJsonError extends Error {
  constructor() {
    super('Invalid JSON');
    this.name = 'InvalidJsonError';
  }
}

function generatePairingCode(): string {
  return crypto.randomInt(100000, 1000000).toString();
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    crypto.timingSafeEqual(bufA, bufA);
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function clampBattery(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  return Math.max(0, Math.min(100, Math.round(value)));
}

function sanitizeString(value: unknown, maxLength: number, fallback = ''): string {
  if (typeof value !== 'string') {
    return fallback;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return fallback;
  }
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

function sanitizeTimestamp(value: unknown): string {
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed)) {
      return new Date(parsed).toISOString();
    }
  }
  return new Date().toISOString();
}

function isPrivateLanIpv4(ip: string): boolean {
  if (ip.startsWith('192.168.') || ip.startsWith('10.')) {
    return true;
  }
  if (ip.startsWith('172.')) {
    const second = Number(ip.split('.')[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

function discoverLanIpv4Addresses(): string[] {
  const interfaces = os.networkInterfaces();
  const candidates: string[] = [];

  for (const [name, entries] of Object.entries(interfaces)) {
    if (!entries || VIRTUAL_IFACE_PATTERN.test(name)) {
      continue;
    }
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal) {
        continue;
      }
      const addr = entry.address;
      if (
        addr.startsWith('127.') ||
        addr.startsWith('169.254.') ||
        addr.startsWith('198.18.')
      ) {
        continue;
      }
      candidates.push(addr);
    }
  }

  candidates.sort((a, b) => {
    const aPriv = isPrivateLanIpv4(a) ? 0 : 1;
    const bPriv = isPrivateLanIpv4(b) ? 0 : 1;
    return aPriv - bPriv;
  });

  return candidates;
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const contentLengthHeader = req.headers['content-length'];
    if (contentLengthHeader) {
      const declared = Number(contentLengthHeader);
      if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
        req.resume();
        reject(new PayloadTooLargeError());
        return;
      }
    }

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
      totalBytes += buf.length;
      if (totalBytes > MAX_BODY_BYTES) {
        req.destroy();
        fail(new PayloadTooLargeError());
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        resolve({});
        return;
      }
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new InvalidJsonError());
          return;
        }
        resolve(parsed as Record<string, unknown>);
      } catch {
        reject(new InvalidJsonError());
      }
    });

    req.on('error', (err) => {
      fail(err);
    });
  });
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  res.end(payload);
}

function extractBearerToken(req: IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (typeof header !== 'string') {
    return null;
  }
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

const WEB_COMPANION_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no" />
  <title>PhoneBridge Android 局域网伴侣</title>
  <style>
    :root {
      --bg: #0f1117;
      --surface: #181b24;
      --surface-2: #202430;
      --border: rgba(255, 255, 255, 0.08);
      --text: #f3f5f8;
      --muted: #9aa3b2;
      --accent: #4cc2ff;
      --accent-hover: #36b2f0;
      --danger: #ff6b6b;
      --ok: #4ade80;
      --radius: 12px;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 16px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    .container {
      max-width: 520px;
      margin: 0 auto;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 16px;
    }
    h1 {
      margin: 0 0 4px;
      font-size: 20px;
      font-weight: 600;
    }
    h2 {
      margin: 0 0 12px;
      font-size: 15px;
      font-weight: 600;
      color: var(--accent);
    }
    .sub {
      margin: 0;
      font-size: 13px;
      color: var(--muted);
    }
    .row {
      display: flex;
      gap: 10px;
      align-items: center;
    }
    .col {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    label {
      font-size: 12px;
      color: var(--muted);
    }
    input, textarea, select {
      width: 100%;
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: 8px;
      color: var(--text);
      padding: 10px 12px;
      font-size: 14px;
      outline: none;
    }
    input:focus, textarea:focus, select:focus {
      border-color: var(--accent);
    }
    button {
      background: var(--accent);
      color: #08121a;
      border: none;
      border-radius: 8px;
      padding: 10px 14px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
    }
    button:hover { background: var(--accent-hover); }
    button.secondary {
      background: var(--surface-2);
      color: var(--text);
      border: 1px solid var(--border);
    }
    button.danger {
      background: rgba(255, 107, 107, 0.16);
      color: var(--danger);
      border: 1px solid rgba(255, 107, 107, 0.35);
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      padding: 4px 10px;
      border-radius: 999px;
      background: var(--surface-2);
      color: var(--muted);
    }
    .badge.ok {
      color: var(--ok);
      background: rgba(74, 222, 128, 0.12);
    }
    pre {
      margin: 0;
      background: #0b0d12;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px;
      font-size: 12px;
      overflow-x: auto;
      color: #d6deeb;
    }
    .grid-2 {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 8px;
    }
    .toast {
      font-size: 13px;
      min-height: 20px;
      color: var(--accent);
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="card">
      <div class="row" style="justify-content: space-between;">
        <div>
          <h1>PhoneBridge 局域网伴侣</h1>
          <p class="sub">无需安装应用，通过同一 Wi-Fi 实时同步 Android 状态与通知</p>
        </div>
        <span id="connBadge" class="badge">未配对</span>
      </div>
    </div>

    <div class="card col" id="pairCard">
      <h2>1. 输入 6 位配对码</h2>
      <div>
        <label for="pairingCode">电脑端显示的 6 位配对码</label>
        <input id="pairingCode" type="tel" maxlength="6" placeholder="例如 123456" />
      </div>
      <div>
        <label for="deviceName">设备名称</label>
        <input id="deviceName" type="text" maxlength="40" value="Android 手机" />
      </div>
      <div class="row">
        <button id="pairBtn" style="flex:1;">立即配对</button>
        <button id="disconnectBtn" class="danger" style="display:none;">断开连接</button>
      </div>
      <div id="statusMsg" class="toast"></div>
    </div>

    <div class="card col">
      <h2>2. 同步电量与测试事件</h2>
      <div class="row">
        <input id="batteryInput" type="number" min="0" max="100" value="85" style="width:100px;" />
        <button id="batteryBtn" class="secondary" style="flex:1;">同步电量</button>
        <button id="readBatteryBtn" class="secondary">读取本机电量</button>
      </div>
      <div>
        <label for="testTitle">标题 / 来电人</label>
        <input id="testTitle" type="text" value="验证码通知" />
      </div>
      <div>
        <label for="testBody">内容</label>
        <input id="testBody" type="text" value="您的验证码是 482910，5分钟内有效。" />
      </div>
      <div class="grid-2">
        <button id="sendNotifBtn" class="secondary">发送测试通知</button>
        <button id="sendSmsBtn" class="secondary">发送测试短信</button>
        <button id="sendCallBtn" class="secondary">模拟来电</button>
        <button id="endCallBtn" class="secondary">模拟挂断</button>
      </div>
    </div>

    <div class="card col">
      <h2>3. Tasker / MacroDroid HTTP POST 模板</h2>
      <p class="sub">将以下 JSON 发送至 <code id="endpointUrl"></code>，并在 Header 中添加 <code>Authorization: Bearer &lt;token&gt;</code>。</p>
      <pre id="templatePre"></pre>
      <button id="copyTemplateBtn" class="secondary">复制模板与 Token</button>
    </div>
  </div>

  <script>
    const STORAGE_KEY = 'phonebridge_android_lan';
    let auth = null;
    try {
      auth = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null');
    } catch (_) { auth = null; }

    const el = (id) => document.getElementById(id);
    const setMsg = (msg, isErr) => {
      const node = el('statusMsg');
      node.textContent = msg;
      node.style.color = isErr ? '#ff6b6b' : '#4cc2ff';
    };

    function renderState() {
      const badge = el('connBadge');
      const disBtn = el('disconnectBtn');
      const origin = window.location.origin;
      el('endpointUrl').textContent = origin + '/api/event';
      const tokenPreview = auth && auth.token ? auth.token : '<配对后自动填充>';
      const tpl = {
        url: origin + '/api/event',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + tokenPreview
        },
        body_examples: {
          sms: { kind: 'sms', title: '%SMSRN', message: '%SMSRB' },
          notification: { kind: 'notification', appId: '%evtprm1', appName: '%evtprm2', title: '%evtprm3', message: '%evtprm4' },
          battery: { kind: 'battery', batteryLevel: 85 },
          incoming_call: { kind: 'incoming_call', caller: '%CNAME' },
          call_ended: { kind: 'call_ended' }
        }
      };
      el('templatePre').textContent = JSON.stringify(tpl, null, 2);

      if (auth && auth.token) {
        badge.textContent = '已配对: ' + (auth.deviceName || 'Android');
        badge.className = 'badge ok';
        disBtn.style.display = 'inline-block';
      } else {
        badge.textContent = '未配对';
        badge.className = 'badge';
        disBtn.style.display = 'none';
      }
    }

    async function postEvent(payload) {
      if (!auth || !auth.token) {
        setMsg('请先输入 6 位配对码完成配对', true);
        return;
      }
      const res = await fetch('/api/event', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': 'Bearer ' + auth.token
        },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok) {
        if (res.status === 401) {
          auth = null;
          localStorage.removeItem(STORAGE_KEY);
          renderState();
        }
        setMsg('发送失败: ' + (data.error || res.status), true);
        return;
      }
      setMsg('已同步到电脑 (' + payload.kind + ')', false);
    }

    el('pairBtn').addEventListener('click', async () => {
      const pairingCode = el('pairingCode').value.trim();
      const deviceName = el('deviceName').value.trim() || 'Android 手机';
      const batteryLevel = Number(el('batteryInput').value);
      const res = await fetch('/api/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairingCode, deviceName, batteryLevel })
      });
      const data = await res.json();
      if (!res.ok) {
        setMsg('配对失败: ' + (data.error || res.status), true);
        return;
      }
      auth = { token: data.token, deviceId: data.deviceId, deviceName };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(auth));
      renderState();
      setMsg('配对成功！', false);
    });

    el('disconnectBtn').addEventListener('click', async () => {
      if (auth && auth.token) {
        await fetch('/api/disconnect', {
          method: 'POST',
          headers: { 'Authorization': 'Bearer ' + auth.token }
        }).catch(() => {});
      }
      auth = null;
      localStorage.removeItem(STORAGE_KEY);
      renderState();
      setMsg('已断开连接', false);
    });

    el('batteryBtn').addEventListener('click', () => {
      postEvent({ kind: 'battery', batteryLevel: Number(el('batteryInput').value) });
    });

    el('readBatteryBtn').addEventListener('click', async () => {
      if (!navigator.getBattery) {
        setMsg('当前浏览器不支持读取电池 API，请手动输入', true);
        return;
      }
      const b = await navigator.getBattery();
      const pct = Math.round(b.level * 100);
      el('batteryInput').value = String(pct);
      postEvent({ kind: 'battery', batteryLevel: pct });
    });

    el('sendNotifBtn').addEventListener('click', () => {
      postEvent({
        kind: 'notification',
        appId: 'com.android.companion',
        appName: 'Android 伴侣',
        category: 'other',
        title: el('testTitle').value,
        message: el('testBody').value
      });
    });

    el('sendSmsBtn').addEventListener('click', () => {
      postEvent({
        kind: 'sms',
        title: el('testTitle').value,
        message: el('testBody').value
      });
    });

    el('sendCallBtn').addEventListener('click', () => {
      postEvent({
        kind: 'incoming_call',
        caller: el('testTitle').value || '13800138000'
      });
    });

    el('endCallBtn').addEventListener('click', () => {
      postEvent({ kind: 'call_ended' });
    });

    el('copyTemplateBtn').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(el('templatePre').textContent);
        setMsg('模板已复制到剪贴板', false);
      } catch (_) {
        setMsg('复制失败，请手动长按选择', true);
      }
    });

    renderState();
  </script>
</body>
</html>`;

export class AndroidLanBridge extends EventEmitter {
  private readonly configuredPort: number;
  private readonly host: string;
  private server: http.Server | null = null;
  private running = false;
  private boundPort: number;
  private pairingCode: string;
  private connectedDevice: AndroidLanConnectedDevice | null = null;
  private authToken: string | null = null;
  private lastError: string | null = null;
  private eventUid = INITIAL_EVENT_UID;
  private commandCounter = 0;
  private commandQueue: AndroidLanQueuedCommand[] = [];
  private pairFailedTimestamps: number[] = [];

  constructor(options?: AndroidLanBridgeOptions) {
    super();
    this.configuredPort = options?.port ?? DEFAULT_PORT;
    this.host = options?.host ?? DEFAULT_HOST;
    this.boundPort = this.configuredPort;
    this.pairingCode = generatePairingCode();
  }

  public getStatus(): AndroidLanStatus {
    const urls = this.running ? this.buildUrls() : [];
    return {
      running: this.running,
      port: this.running ? this.boundPort : this.configuredPort,
      urls,
      pairingCode: this.pairingCode,
      connectedDevice: this.connectedDevice
        ? { ...this.connectedDevice }
        : null,
      lastError: this.lastError
    };
  }

  public regeneratePairingCode(): string {
    this.pairingCode = generatePairingCode();
    this.emitStatus();
    return this.pairingCode;
  }

  public queueCommand(cmd: AndroidLanCommandInput): boolean {
    if (!this.connectedDevice || !this.authToken) {
      return false;
    }
    if (this.commandQueue.length >= MAX_COMMAND_QUEUE) {
      this.commandQueue.shift();
    }
    this.commandQueue.push({
      id: ++this.commandCounter,
      type: cmd.type,
      payload: cmd.payload ?? {},
      createdAt: new Date().toISOString()
    });
    return true;
  }

  public start(): Promise<AndroidLanStatus> {
    if (this.running && this.server) {
      return Promise.resolve(this.getStatus());
    }

    return new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => {
        void this.handleRequest(req, res);
      });

      const onStartupError = (err: Error) => {
        this.lastError = err.message;
        this.running = false;
        this.server = null;
        this.emitStatus();
        reject(err);
      };

      server.once('error', onStartupError);

      server.listen(this.configuredPort, this.host, () => {
        server.removeListener('error', onStartupError);
        server.on('error', (err: Error) => {
          this.lastError = err.message;
          this.emitStatus();
        });

        const address = server.address();
        this.boundPort =
          address && typeof address === 'object' ? address.port : this.configuredPort;
        this.server = server;
        this.running = true;
        this.lastError = null;
        const status = this.getStatus();
        this.emit('status', status);
        resolve(status);
      });
    });
  }

  public stop(): Promise<void> {
    const server = this.server;
    if (!server) {
      this.running = false;
      this.boundPort = this.configuredPort;
      return Promise.resolve();
    }

    return new Promise((resolve) => {
      const previousDevice = this.connectedDevice;
      this.server = null;
      this.running = false;
      this.boundPort = this.configuredPort;
      this.connectedDevice = null;
      this.authToken = null;
      this.commandQueue = [];

      server.close(() => {
        if (previousDevice) {
          this.emit('device_disconnected', { id: previousDevice.id });
        }
        this.emitStatus();
        resolve();
      });

      if (typeof server.closeAllConnections === 'function') {
        server.closeAllConnections();
      }
    });
  }

  private buildUrls(): string[] {
    const ips = discoverLanIpv4Addresses();
    if (ips.length === 0) {
      return [`http://127.0.0.1:${this.boundPort}`];
    }
    return ips.map((ip) => `http://${ip}:${this.boundPort}`);
  }

  private emitStatus(): void {
    this.emit('status', this.getStatus());
  }

  private isAuthorized(req: IncomingMessage): boolean {
    if (!this.authToken || !this.connectedDevice) {
      return false;
    }
    const token = extractBearerToken(req);
    if (!token) {
      return false;
    }
    return timingSafeEqualStrings(token, this.authToken);
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method || 'GET').toUpperCase();
    const urlPath = (req.url || '/').split('?')[0];

    try {
      if (method === 'GET' && urlPath === '/') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store'
        });
        res.end(WEB_COMPANION_HTML);
        return;
      }

      if (method === 'POST' && urlPath === '/api/pair') {
        const body = await readJsonBody(req);
        this.handlePair(body, res);
        return;
      }

      if (method === 'POST' && urlPath === '/api/event') {
        if (!this.isAuthorized(req)) {
          sendJson(res, 401, { ok: false, error: 'Unauthorized' });
          return;
        }
        const body = await readJsonBody(req);
        this.handleEvent(body, res);
        return;
      }

      if (method === 'GET' && urlPath === '/api/commands') {
        if (!this.isAuthorized(req)) {
          sendJson(res, 401, { ok: false, error: 'Unauthorized' });
          return;
        }
        if (this.connectedDevice) {
          this.connectedDevice.lastSeenAt = new Date().toISOString();
        }
        const commands = this.commandQueue.splice(0);
        sendJson(res, 200, { ok: true, commands });
        return;
      }

      if (method === 'POST' && urlPath === '/api/disconnect') {
        if (!this.isAuthorized(req)) {
          sendJson(res, 401, { ok: false, error: 'Unauthorized' });
          return;
        }
        const deviceId = this.connectedDevice!.id;
        this.connectedDevice = null;
        this.authToken = null;
        this.commandQueue = [];
        this.emit('device_disconnected', { id: deviceId });
        this.emitStatus();
        sendJson(res, 200, { ok: true });
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Not Found' });
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { ok: false, error: 'Payload Too Large' });
        return;
      }
      if (err instanceof InvalidJsonError) {
        sendJson(res, 400, { ok: false, error: 'Invalid JSON' });
        return;
      }
      sendJson(res, 500, { ok: false, error: 'Internal Server Error' });
    }
  }

  private handlePair(body: Record<string, unknown>, res: ServerResponse): void {
    const nowMs = Date.now();
    this.pairFailedTimestamps = this.pairFailedTimestamps.filter(
      (ts) => nowMs - ts < PAIR_THROTTLE_WINDOW_MS
    );

    if (this.pairFailedTimestamps.length >= PAIR_MAX_FAILURES) {
      sendJson(res, 429, { ok: false, error: 'Too many failed pairing attempts' });
      return;
    }

    const code = typeof body.pairingCode === 'string' ? body.pairingCode.trim() : '';
    if (!code || !timingSafeEqualStrings(code, this.pairingCode)) {
      this.pairFailedTimestamps.push(nowMs);
      if (this.pairFailedTimestamps.length >= PAIR_MAX_FAILURES) {
        this.pairingCode = generatePairingCode();
        this.emitStatus();
        sendJson(res, 429, {
          ok: false,
          error: 'Too many failed pairing attempts, pairing code rotated'
        });
        return;
      }
      sendJson(res, 401, { ok: false, error: 'Invalid pairing code' });
      return;
    }

    this.pairFailedTimestamps = [];

    const previous = this.connectedDevice;
    const clientId = crypto.randomBytes(6).toString('hex');
    const deviceId = `android-lan|${clientId}`;
    const token = crypto.randomBytes(32).toString('hex');
    const name = sanitizeString(body.deviceName, 64, 'Android 设备');
    const batteryLevel = clampBattery(body.batteryLevel);
    const lastSeenAt = new Date().toISOString();

    const device: AndroidLanConnectedDevice = {
      id: deviceId,
      name,
      batteryLevel,
      lastSeenAt
    };

    if (previous) {
      this.emit('device_disconnected', { id: previous.id });
    }

    this.connectedDevice = device;
    this.authToken = token;
    this.commandQueue = [];
    this.pairingCode = generatePairingCode();

    this.emit('device_paired', { ...device });
    this.emitStatus();

    sendJson(res, 200, { ok: true, deviceId, token });
  }

  private handleEvent(body: Record<string, unknown>, res: ServerResponse): void {
    const device = this.connectedDevice;
    if (!device) {
      sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      return;
    }
    const kind = typeof body.kind === 'string' ? body.kind : '';
    const now = new Date().toISOString();
    device.lastSeenAt = now;

    switch (kind) {
      case 'battery': {
        const level = clampBattery(body.batteryLevel);
        if (level === null) {
          sendJson(res, 400, { ok: false, error: 'Invalid batteryLevel' });
          return;
        }
        device.batteryLevel = level;
        this.emit('battery_update', { deviceId: device.id, batteryLevel: level });
        this.emitStatus();
        sendJson(res, 200, { ok: true });
        return;
      }

      case 'notification': {
        const title = sanitizeString(body.title, 200);
        const message = sanitizeString(body.message, 2000);
        if (!title && !message) {
          sendJson(res, 400, { ok: false, error: 'Notification title or message is required' });
          return;
        }
        const subtitle = sanitizeString(body.subtitle, 200);
        const uid = ++this.eventUid;
        const payload = {
          uid,
          deviceId: device.id,
          appId: sanitizeString(body.appId, 128, 'com.android.system'),
          appName: sanitizeString(body.appName, 64, 'Android 通知'),
          category: sanitizeString(body.category, 32, 'other'),
          title: title || '通知',
          ...(subtitle ? { subtitle } : {}),
          message,
          timestamp: sanitizeTimestamp(body.timestamp)
        };
        this.emit('notification_added', payload);
        sendJson(res, 200, { ok: true, uid });
        return;
      }

      case 'sms': {
        const title = sanitizeString(body.title ?? body.sender, 200, '短信');
        const message = sanitizeString(body.message ?? body.body, 2000);
        if (!message) {
          sendJson(res, 400, { ok: false, error: 'SMS message is required' });
          return;
        }
        const subtitle = sanitizeString(body.subtitle, 200);
        const uid = ++this.eventUid;
        const payload = {
          uid,
          deviceId: device.id,
          appId: 'com.android.mms',
          appName: '信息',
          category: 'social',
          title,
          ...(subtitle ? { subtitle } : {}),
          message,
          timestamp: sanitizeTimestamp(body.timestamp)
        };
        this.emit('notification_added', payload);
        sendJson(res, 200, { ok: true, uid });
        return;
      }

      case 'incoming_call': {
        const caller = sanitizeString(body.caller ?? body.title, 200, '未知来电');
        const subtitle = sanitizeString(body.subtitle, 200);
        const uid = ++this.eventUid;
        const payload = {
          uid,
          deviceId: device.id,
          caller,
          ...(subtitle ? { subtitle } : {}),
          timestamp: sanitizeTimestamp(body.timestamp)
        };
        this.emit('incoming_call', payload);
        sendJson(res, 200, { ok: true, uid });
        return;
      }

      case 'call_ended': {
        const uid = ++this.eventUid;
        this.emit('call_ended', {
          uid,
          deviceId: device.id,
          timestamp: sanitizeTimestamp(body.timestamp)
        });
        sendJson(res, 200, { ok: true, uid });
        return;
      }

      case 'heartbeat': {
        const level = clampBattery(body.batteryLevel);
        if (level !== null && level !== device.batteryLevel) {
          device.batteryLevel = level;
          this.emit('battery_update', { deviceId: device.id, batteryLevel: level });
        }
        this.emitStatus();
        sendJson(res, 200, { ok: true });
        return;
      }

      default:
        sendJson(res, 400, { ok: false, error: 'Unsupported event kind' });
    }
  }
}
