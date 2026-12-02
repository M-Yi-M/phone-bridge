import React, { useState } from 'react';
import {
  AlertTriangle,
  Cast,
  CheckCircle2,
  ExternalLink,
  Play,
  RefreshCw,
  Square,
  Terminal,
  Wifi
} from 'lucide-react';
import { AirPlayConfig, AirPlayStatus } from '../../shared/types';

interface MirrorViewProps {
  airplay: AirPlayStatus;
  mockMode: boolean;
  onStart: () => void;
  onStop: () => void;
  onCheckEnv: () => void;
  onUpdateConfig: (config: AirPlayConfig) => void;
  onOpenExternal: (url: string) => void;
}

export const MirrorView: React.FC<MirrorViewProps> = ({
  airplay,
  mockMode,
  onStart,
  onStop,
  onCheckEnv,
  onUpdateConfig,
  onOpenExternal
}) => {
  const [showLogs, setShowLogs] = useState(false);

  return (
    <div className="flex-1 overflow-y-auto bg-[#252221] p-6">
      <div className="max-w-3xl mx-auto space-y-5">
        {/* Hero Card */}
        <div className="rounded-2xl bg-gradient-to-br from-[#2f2927] to-[#211d1c] border border-white/[0.08] p-6">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-4">
              <div
                className={`w-13 h-13 rounded-2xl flex items-center justify-center ${
                  airplay.running
                    ? 'bg-[#f08a6c]/20 text-[#f08a6c] ring-2 ring-[#f08a6c]/40'
                    : 'bg-[#332e2c] text-[#a89f9a]'
                }`}
              >
                <Cast className="w-6 h-6" />
              </div>
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-semibold text-[#f5f2f0]">AirPlay 局域网无线投屏</h2>
                  <span
                    className={`text-[11px] px-2 py-0.5 rounded-full font-medium ${
                      airplay.connectedClient
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : airplay.running
                          ? 'bg-[#f08a6c]/20 text-[#f7a890]'
                          : 'bg-white/10 text-[#a89f9a]'
                    }`}
                  >
                    {airplay.connectedClient
                      ? `投屏中 · ${airplay.connectedClient}`
                      : airplay.running
                        ? '等待 iPhone 连接...'
                        : '未开启'}
                  </span>
                </div>
                <p className="text-xs text-[#a39a95] mt-1 flex items-center gap-2">
                  <Wifi className="w-3.5 h-3.5 text-[#f08a6c]" />
                  <span>
                    广播名：<strong className="text-[#f5f2f0]">{airplay.config.serviceName}</strong>
                  </span>
                  {airplay.localIps.length > 0 && (
                    <span>· 本机 IP：{airplay.localIps[0]}</span>
                  )}
                </p>
              </div>
            </div>

            <div>
              {airplay.running ? (
                <button
                  onClick={onStop}
                  className="px-5 py-2.5 rounded-xl bg-rose-600/90 hover:bg-rose-500 text-white text-sm font-semibold flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <Square className="w-4 h-4 fill-current" />
                  <span>停止投屏服务</span>
                </button>
              ) : (
                <button
                  onClick={onStart}
                  className="px-5 py-2.5 rounded-xl bg-[#f08a6c] hover:bg-[#f59c82] text-[#1b1817] text-sm font-semibold flex items-center gap-2 transition-colors cursor-pointer"
                >
                  <Play className="w-4 h-4 fill-current" />
                  <span>开启无线投屏</span>
                </button>
              )}
            </div>
          </div>

          {airplay.lastError && (
            <div className="mt-4 rounded-xl bg-[#4a3b1a]/80 border border-amber-500/30 px-4 py-3 text-xs text-amber-100 flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
              <span className="leading-relaxed">{airplay.lastError}</span>
            </div>
          )}
        </div>

        {/* 3-Step iPhone Guide */}
        <div className="grid grid-cols-3 gap-3">
          {[
            {
              step: '01',
              title: '连接同一 Wi-Fi',
              desc: '确认 iPhone 与这台 Windows 电脑处于同一个局域网 Wi-Fi 下。'
            },
            {
              step: '02',
              title: '打开控制中心',
              desc: '从 iPhone 屏幕右上角向下轻扫，点击「屏幕镜像」图标（无需装 App）。'
            },
            {
              step: '03',
              title: `选择 ${airplay.config.serviceName}`,
              desc: '点击列表中的电脑名称，画面与声音将实时无线投屏到电脑。'
            }
          ].map((item) => (
            <div
              key={item.step}
              className="rounded-xl bg-[#1f1c1b] border border-white/[0.06] p-4"
            >
              <div className="text-xs font-bold text-[#f08a6c] mb-1.5">STEP {item.step}</div>
              <div className="text-sm font-semibold text-[#f5f2f0] mb-1">{item.title}</div>
              <p className="text-xs text-[#9b928d] leading-relaxed">{item.desc}</p>
            </div>
          ))}
        </div>

        {/* Settings + Environment Health */}
        <div className="grid grid-cols-2 gap-4">
          {/* Config */}
          <div className="rounded-2xl bg-[#1f1c1b] border border-white/[0.06] p-4 space-y-3">
            <h3 className="text-sm font-semibold text-[#f5f2f0]">投屏参数设置</h3>
            <div>
              <label className="block text-xs text-[#9b928d] mb-1">AirPlay 广播名称</label>
              <input
                type="text"
                value={airplay.config.serviceName}
                onChange={(e) =>
                  onUpdateConfig({ ...airplay.config, serviceName: e.target.value })
                }
                className="w-full px-3 py-1.5 rounded-lg bg-[#2a2625] border border-white/[0.08] text-xs text-[#f5f2f0] focus:outline-none focus:border-[#f08a6c]"
              />
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-xs text-[#9b928d] mb-1">分辨率</label>
                <select
                  value={airplay.config.resolution}
                  onChange={(e) =>
                    onUpdateConfig({
                      ...airplay.config,
                      resolution: e.target.value as AirPlayConfig['resolution']
                    })
                  }
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#2a2625] border border-white/[0.08] text-xs text-[#f5f2f0] focus:outline-none"
                >
                  <option value="1920x1080">1920 × 1080</option>
                  <option value="1280x720">1280 × 720</option>
                  <option value="2560x1440">2560 × 1440</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-[#9b928d] mb-1">帧率</label>
                <select
                  value={airplay.config.fps}
                  onChange={(e) =>
                    onUpdateConfig({
                      ...airplay.config,
                      fps: Number(e.target.value) as 30 | 60
                    })
                  }
                  className="w-full px-2.5 py-1.5 rounded-lg bg-[#2a2625] border border-white/[0.08] text-xs text-[#f5f2f0] focus:outline-none"
                >
                  <option value={60}>60 FPS（流畅）</option>
                  <option value={30}>30 FPS（省带宽）</option>
                </select>
              </div>
            </div>
            <label className="flex items-center justify-between pt-1 cursor-pointer">
              <span className="text-xs text-[#c7bfba]">同步传输手机音频到电脑</span>
              <input
                type="checkbox"
                checked={airplay.config.audioEnabled}
                onChange={(e) =>
                  onUpdateConfig({ ...airplay.config, audioEnabled: e.target.checked })
                }
                className="accent-[#f08a6c]"
              />
            </label>
          </div>

          {/* Environment Check */}
          <div className="rounded-2xl bg-[#1f1c1b] border border-white/[0.06] p-4 flex flex-col justify-between">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[#f5f2f0]">AirPlay 引擎自检</h3>
                <button
                  onClick={onCheckEnv}
                  className="text-xs text-[#a39a95] hover:text-white flex items-center gap-1 cursor-pointer"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>刷新</span>
                </button>
              </div>

              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between p-2 rounded-lg bg-[#282423]">
                  <span className="text-[#c7bfba]">Bonjour (mDNS 服务)</span>
                  {airplay.bonjourRunning ? (
                    <span className="text-emerald-400 flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" /> 运行中
                    </span>
                  ) : (
                    <span className="text-amber-400">未运行 / 未安装</span>
                  )}
                </div>
                <div className="flex items-center justify-between p-2 rounded-lg bg-[#282423]">
                  <span className="text-[#c7bfba]">UxPlay 接收引擎</span>
                  {airplay.uxplayInstalled || mockMode ? (
                    <span className="text-emerald-400 flex items-center gap-1">
                      <CheckCircle2 className="w-3.5 h-3.5" /> {mockMode ? '模拟就绪' : '已就绪'}
                    </span>
                  ) : (
                    <span className="text-amber-400">待放置 uxplay.exe</span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 pt-3">
              <button
                onClick={() => onOpenExternal('https://github.com/FDH2/UxPlay')}
                className="flex-1 py-1.5 px-2.5 rounded-lg bg-[#2d2827] hover:bg-[#3a3432] text-xs text-[#e5ded9] flex items-center justify-center gap-1 transition-colors cursor-pointer"
              >
                <span>获取 UxPlay</span>
                <ExternalLink className="w-3 h-3" />
              </button>
              <button
                onClick={() =>
                  onOpenExternal('https://support.apple.com/en-us/106380')
                }
                className="flex-1 py-1.5 px-2.5 rounded-lg bg-[#2d2827] hover:bg-[#3a3432] text-xs text-[#e5ded9] flex items-center justify-center gap-1 transition-colors cursor-pointer"
              >
                <span>获取 Bonjour</span>
                <ExternalLink className="w-3 h-3" />
              </button>
            </div>
          </div>
        </div>

        {/* Collapsible Logs */}
        <div className="rounded-xl bg-[#1b1817] border border-white/[0.06] overflow-hidden">
          <button
            onClick={() => setShowLogs((v) => !v)}
            className="w-full px-4 py-2.5 flex items-center justify-between text-xs text-[#a39a95] hover:text-white cursor-pointer"
          >
            <span className="flex items-center gap-1.5">
              <Terminal className="w-3.5 h-3.5" />
              <span>投屏引擎日志 ({airplay.logs.length})</span>
            </span>
            <span>{showLogs ? '收起' : '展开'}</span>
          </button>
          {showLogs && (
            <div className="px-4 pb-3 max-h-44 overflow-y-auto font-mono text-[11px] text-[#b5aca7] space-y-1 border-t border-white/[0.05] pt-2 select-text">
              {airplay.logs.length === 0 ? (
                <div className="text-[#6f6763]">暂无日志输出</div>
              ) : (
                airplay.logs.map((line, i) => <div key={i}>{line}</div>)
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
