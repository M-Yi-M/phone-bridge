import { EventEmitter } from 'node:events';
import { ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { BridgeCommand, BridgeEvent } from '../../shared/types';

export class BleBridgeManager extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private healthy = false;
  private statusText = '正在初始化蓝牙服务...';
  private readonly projectRoot: string;
  private readonly resourcesDir: string;
  private readonly logFilePath: string | null;

  constructor(projectRoot: string, resourcesDir?: string, logFilePath?: string) {
    super();
    this.projectRoot = projectRoot;
    this.resourcesDir = resourcesDir ?? path.join(projectRoot, 'resources');
    this.logFilePath = logFilePath ?? null;
  }

  private appendDiagLog(line: string): void {
    if (!this.logFilePath) return;
    try {
      const dir = path.dirname(this.logFilePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      if (fs.existsSync(this.logFilePath) && fs.statSync(this.logFilePath).size > 200 * 1024) {
        fs.writeFileSync(this.logFilePath, '', 'utf-8');
      }
      fs.appendFileSync(this.logFilePath, `[${new Date().toISOString()}] ${line}\n`, 'utf-8');
    } catch {
      // Never block bridge events on log I/O failure
    }
  }

  isHealthy(): boolean {
    return this.healthy;
  }

  getStatusText(): string {
    return this.statusText;
  }

  start(): void {
    if (this.proc) return;

    const exePath = path.join(this.resourcesDir, 'ble-bridge', 'PhoneBridge.Ble.exe');
    const csprojPath = path.join(this.projectRoot, 'bridge-ble', 'PhoneBridge.Ble.csproj');
    const dotnetExe = this.resolveDotnetPath();

    if (fs.existsSync(exePath)) {
      this.spawnBridge(exePath, [], path.dirname(exePath));
      return;
    }

    if (dotnetExe && fs.existsSync(csprojPath)) {
      this.spawnBridge(dotnetExe, ['run', '--project', csprojPath, '--no-launch-profile'], this.projectRoot);
      return;
    }

    this.healthy = false;
    this.statusText = '未找到蓝牙桥接服务（请先编译 bridge-ble 或开启模拟模式）';
    this.emit('status', { healthy: false, text: this.statusText });
  }

  private resolveDotnetPath(): string | null {
    const candidates = [
      path.join(os.homedir(), '.dotnet', 'dotnet.exe'),
      'C:\\Program Files\\dotnet\\dotnet.exe',
      'dotnet'
    ];
    for (const c of candidates) {
      if (c === 'dotnet' || fs.existsSync(c)) {
        return c;
      }
    }
    return null;
  }

  private spawnBridge(command: string, args: string[], cwd: string): void {
    try {
      this.statusText = '正在启动 Windows WinRT 蓝牙服务...';
      this.proc = spawn(command, args, {
        cwd,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: {
          ...process.env,
          DOTNET_ROOT: process.env.DOTNET_ROOT || path.join(os.homedir(), '.dotnet')
        }
      });

      this.proc.stdin.on('error', () => {
        // Ignore EPIPE if the bridge exits while writing a command
      });

      const rl = readline.createInterface({ input: this.proc.stdout });
      rl.on('line', (line) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        try {
          const evt = JSON.parse(trimmed) as BridgeEvent;
          if (
            evt.type === 'ready' ||
            evt.type === 'connection_state' ||
            evt.type === 'notification_added' ||
            evt.type === 'incoming_call' ||
            evt.type === 'call_ended' ||
            evt.type === 'error' ||
            evt.type === 'log'
          ) {
            this.appendDiagLog(`EVT ${evt.type}: ${trimmed.slice(0, 260)}`);
          }
          if (evt.type === 'ready') {
            this.healthy = true;
            this.statusText = 'Windows 蓝牙服务已就绪';
            this.emit('status', { healthy: true, text: this.statusText });
          }
          this.emit('event', evt);
        } catch {
          this.emit('event', { type: 'log', message: trimmed } satisfies BridgeEvent);
        }
      });

      this.proc.stderr.on('data', (chunk: Buffer) => {
        const msg = chunk.toString('utf-8').trim();
        if (msg) {
          this.emit('event', { type: 'log', message: `[BLE stderr] ${msg}` } satisfies BridgeEvent);
        }
      });

      this.proc.on('exit', (code) => {
        this.proc = null;
        this.healthy = false;
        this.statusText = `蓝牙服务已退出 (code=${code ?? 'unknown'})`;
        this.emit('status', { healthy: false, text: this.statusText });
      });

      this.proc.on('error', (err) => {
        this.proc = null;
        this.healthy = false;
        this.statusText = `蓝牙服务启动失败: ${err.message}`;
        this.emit('status', { healthy: false, text: this.statusText });
      });
    } catch (err) {
      this.healthy = false;
      this.statusText = `蓝牙服务异常: ${(err as Error).message}`;
      this.emit('status', { healthy: false, text: this.statusText });
    }
  }

  send(cmd: BridgeCommand): boolean {
    if (!this.proc || !this.proc.stdin.writable) {
      return false;
    }
    this.proc.stdin.write(`${JSON.stringify(cmd)}\n`);
    return true;
  }

  stop(): void {
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        // ignore
      }
      this.proc = null;
    }
    this.healthy = false;
  }
}
