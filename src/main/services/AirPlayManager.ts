import { EventEmitter } from 'node:events';
import { ChildProcessWithoutNullStreams, execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AirPlayConfig, AirPlayStatus } from '../../shared/types';

export class AirPlayManager extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private readonly projectRoot: string;
  private status: AirPlayStatus;
  private mockRunning = false;

  constructor(projectRoot: string, initialConfig: AirPlayConfig) {
    super();
    this.projectRoot = projectRoot;
    this.status = {
      running: false,
      config: initialConfig,
      localIps: this.getLocalIPv4s(),
      bonjourInstalled: false,
      bonjourRunning: false,
      uxplayInstalled: false,
      uxplayPath: null,
      connectedClient: null,
      logs: [],
      lastError: null
    };
  }

  getStatus(): AirPlayStatus {
    return {
      ...this.status,
      localIps: this.getLocalIPv4s(),
      logs: [...this.status.logs]
    };
  }

  updateConfig(config: AirPlayConfig): void {
    this.status.config = { ...config };
    this.emitUpdate();
  }

  async checkEnvironment(): Promise<AirPlayStatus> {
    const uxplayPath = this.locateUxPlay();
    this.status.uxplayPath = uxplayPath;
    this.status.uxplayInstalled = Boolean(uxplayPath);
    this.status.localIps = this.getLocalIPv4s();

    const bonjour = await this.checkBonjourService();
    this.status.bonjourInstalled = bonjour.installed;
    this.status.bonjourRunning = bonjour.running;

    this.emitUpdate();
    return this.getStatus();
  }

  async start(mockMode = false): Promise<AirPlayStatus> {
    if (this.status.running) return this.getStatus();

    await this.checkEnvironment();
    this.status.lastError = null;

    if (mockMode) {
      this.mockRunning = true;
      this.status.running = true;
      this.pushLog(`[模拟] AirPlay 服务 "${this.status.config.serviceName}" 已在局域网广播 (${this.status.config.resolution}@${this.status.config.fps}fps)`);
      this.emitUpdate();
      return this.getStatus();
    }

    if (!this.status.uxplayPath) {
      this.status.lastError =
        '未检测到 UxPlay 引擎 (uxplay.exe)。请将 uxplay.exe 放入 resources/uxplay/ 目录，或点击「打开安装指引」完成一键配置。';
      this.pushLog(this.status.lastError);
      this.emitUpdate();
      return this.getStatus();
    }

    if (!this.status.bonjourRunning) {
      this.status.lastError =
        'Windows Bonjour (mDNS) 服务未运行，iPhone 控制中心可能无法发现本机。请安装 Apple Bonjour Print Services 并启动 Bonjour Service。';
      this.pushLog(this.status.lastError);
    }

    const args = [
      '-n',
      this.status.config.serviceName,
      '-s',
      `${this.status.config.resolution}@${this.status.config.fps}`,
      '-p'
    ];
    if (!this.status.config.audioEnabled) {
      args.push('-noaudio');
    }

    try {
      this.pushLog(`启动 UxPlay: ${path.basename(this.status.uxplayPath)} ${args.join(' ')}`);
      this.proc = spawn(this.status.uxplayPath, args, {
        cwd: path.dirname(this.status.uxplayPath),
        windowsHide: false
      });

      this.status.running = true;
      this.emitUpdate();

      const handleOutput = (chunk: Buffer) => {
        const lines = chunk.toString('utf-8').split(/\r?\n/);
        for (const raw of lines) {
          const line = raw.trim();
          if (!line) continue;
          this.pushLog(line);

          const clientMatch = line.match(/(?:Client|Connection from|raop_rtp_mirror).*?([\d.]+|iPhone[^\s]*)/i);
          if (clientMatch && !this.status.connectedClient) {
            this.status.connectedClient = clientMatch[1];
          }
          if (/connection closed|teardown|disconnected/i.test(line)) {
            this.status.connectedClient = null;
          }
        }
        this.emitUpdate();
      };

      this.proc.stdout.on('data', handleOutput);
      this.proc.stderr.on('data', handleOutput);

      this.proc.on('exit', (code) => {
        this.proc = null;
        this.status.running = false;
        this.status.connectedClient = null;
        this.pushLog(`UxPlay 进程已退出 (code=${code ?? 'unknown'})`);
        this.emitUpdate();
      });

      this.proc.on('error', (err) => {
        this.proc = null;
        this.status.running = false;
        this.status.lastError = `启动 UxPlay 失败: ${err.message}`;
        this.pushLog(this.status.lastError);
        this.emitUpdate();
      });
    } catch (err) {
      this.status.running = false;
      this.status.lastError = `AirPlay 启动异常: ${(err as Error).message}`;
      this.pushLog(this.status.lastError);
      this.emitUpdate();
    }

    return this.getStatus();
  }

  stop(): AirPlayStatus {
    if (this.proc) {
      try {
        this.proc.kill();
      } catch {
        // ignore
      }
      this.proc = null;
    }
    this.mockRunning = false;
    this.status.running = false;
    this.status.connectedClient = null;
    this.pushLog('AirPlay 无线投屏服务已停止');
    this.emitUpdate();
    return this.getStatus();
  }

  toggleMockClient(): void {
    if (!this.mockRunning) {
      this.mockRunning = true;
      this.status.running = true;
    }
    if (this.status.connectedClient) {
      this.status.connectedClient = null;
      this.pushLog('[模拟] iPhone 已断开 AirPlay 屏幕镜像');
    } else {
      this.status.connectedClient = 'iPhone 16 Pro (192.168.1.108)';
      this.pushLog('[模拟] 已建立 AirPlay 镜像会话: iPhone 16 Pro (192.168.1.108, H.264 60fps)');
    }
    this.emitUpdate();
  }

  private locateUxPlay(): string | null {
    const candidates = [
      path.join(this.projectRoot, 'resources', 'uxplay', 'uxplay-windows.exe'),
      path.join(this.projectRoot, 'resources', 'uxplay', 'uxplay.exe'),
      'D:\\Antigravity\\download\\installers\\uxplay\\uxplay-windows.exe',
      'D:\\Antigravity\\download\\installers\\uxplay\\uxplay.exe',
      'C:\\Program Files\\UxPlay\\uxplay.exe',
      'C:\\msys64\\mingw64\\bin\\uxplay.exe'
    ];
    for (const c of candidates) {
      if (fs.existsSync(c)) {
        return c;
      }
    }
    const pathDirs = (process.env.PATH || '').split(path.delimiter);
    for (const dir of pathDirs) {
      const full = path.join(dir, 'uxplay.exe');
      if (fs.existsSync(full)) {
        return full;
      }
    }
    return null;
  }

  private checkBonjourService(): Promise<{ installed: boolean; running: boolean }> {
    return new Promise((resolve) => {
      execFile('sc.exe', ['query', 'Bonjour Service'], { windowsHide: true }, (err, stdout) => {
        if (err) {
          resolve({ installed: false, running: false });
          return;
        }
        const running = /RUNNING/i.test(stdout);
        resolve({ installed: true, running });
      });
    });
  }

  private getLocalIPv4s(): string[] {
    const nets = os.networkInterfaces();
    const ips: string[] = [];
    for (const [name, iface] of Object.entries(nets)) {
      if (!iface) continue;
      if (/clash|mihomo|utun|tun|tap|vethernet|wsl|vmware|virtualbox|docker/i.test(name)) {
        continue;
      }
      for (const addr of iface) {
        if (
          addr.family === 'IPv4' &&
          !addr.internal &&
          !addr.address.startsWith('198.18.') &&
          !addr.address.startsWith('169.254.')
        ) {
          ips.push(addr.address);
        }
      }
    }
    return ips;
  }

  private pushLog(line: string): void {
    const time = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    this.status.logs = [...this.status.logs.slice(-79), `[${time}] ${line}`];
  }

  private emitUpdate(): void {
    this.emit('update', this.getStatus());
  }
}
