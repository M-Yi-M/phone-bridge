import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Battery,
  Check,
  Copy,
  Power,
  RefreshCw,
  Smartphone,
  Wifi,
  X
} from 'lucide-react';
import { AndroidLanStatus } from '../../shared/types';

interface AndroidConnectModalProps {
  open: boolean;
  androidLan: AndroidLanStatus;
  onClose: () => void;
  onStart: () => void;
  onStop: () => void;
  onRegenerateCode: () => void;
  onCopyText: (text: string) => void;
}

export const AndroidConnectModal: React.FC<AndroidConnectModalProps> = ({
  open,
  androidLan,
  onClose,
  onStart,
  onStop,
  onRegenerateCode,
  onCopyText
}) => {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  if (!open) return null;

  const handleCopy = (key: string, value: string) => {
    onCopyText(value);
    setCopiedKey(key);
    if (timerRef.current) {
      clearTimeout(timerRef.current);
    }
    timerRef.current = setTimeout(() => {
      setCopiedKey((prev) => (prev === key ? null : prev));
    }, 1800);
  };

  const connectedDevice = androidLan.connectedDevice;

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-lg rounded-2xl bg-[#252120] border border-white/[0.08] shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-white/[0.06] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Wifi className="w-4 h-4 text-[#f08a6c]" />
            <h3 className="text-base font-semibold text-[#f5f2f0]">Android 局域网伴侣网关</h3>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-[#a39a95] hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-sm max-h-[80vh] overflow-y-auto">
          {/* Service Status Card */}
          <div className="rounded-xl bg-[#1d1a19] border border-white/[0.06] p-3.5 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <span
                className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                  androidLan.running
                    ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.6)]'
                    : 'bg-[#6b625d]'
                }`}
              />
              <div className="min-w-0">
                <div className="font-medium text-[#f5f2f0]">
                  {androidLan.running ? '局域网网关运行中' : '局域网网关未启动'}
                </div>
                <div className="text-xs text-[#9b928d]">
                  {androidLan.running
                    ? `监听端口 ${androidLan.port} · 等待 Android 伴侣端或浏览器接入`
                    : '启动后可通过同一 Wi-Fi 接收 Android 实时通知与电量'}
                </div>
              </div>
            </div>

            <button
              onClick={androidLan.running ? onStop : onStart}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 ${
                androidLan.running
                  ? 'bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 border border-rose-500/30'
                  : 'bg-[#f08a6c] hover:bg-[#f49b80] text-[#1b1817]'
              }`}
            >
              <Power className="w-3.5 h-3.5" />
              <span>{androidLan.running ? '停止服务' : '启动服务'}</span>
            </button>
          </div>

          {androidLan.lastError && (
            <div className="px-3.5 py-2.5 rounded-xl bg-rose-500/15 border border-rose-500/35 text-xs text-rose-200 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span className="break-words">{androidLan.lastError}</span>
            </div>
          )}

          {/* Running Details: URLs, Pairing Code, Connected Device */}
          {androidLan.running && (
            <div className="space-y-3">
              {/* Pairing Code */}
              <div className="rounded-xl bg-[#1d1a19] border border-white/[0.06] p-3.5 flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs text-[#9b928d] mb-1">6 位安全配对码</div>
                  <div className="text-2xl font-bold font-mono tracking-[0.25em] text-[#f08a6c] select-all">
                    {androidLan.pairingCode}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => handleCopy('code', androidLan.pairingCode)}
                    className="px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/10 text-xs text-[#dfd8d3] flex items-center gap-1 transition-colors cursor-pointer"
                    title="复制配对码"
                  >
                    {copiedKey === 'code' ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span>已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>复制</span>
                      </>
                    )}
                  </button>
                  <button
                    onClick={onRegenerateCode}
                    className="px-2.5 py-1.5 rounded-lg bg-white/[0.06] hover:bg-white/10 text-xs text-[#dfd8d3] flex items-center gap-1 transition-colors cursor-pointer"
                    title="生成新的 6 位配对码"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>刷新配对码</span>
                  </button>
                </div>
              </div>

              {/* LAN URLs */}
              <div className="rounded-xl bg-[#1d1a19] border border-white/[0.06] p-3.5 space-y-2">
                <div className="text-xs text-[#9b928d]">
                  局域网访问地址（请在 Android 手机浏览器中打开）
                </div>
                {androidLan.urls.length === 0 ? (
                  <div className="text-xs text-[#7a716c]">暂未检测到可用局域网 IPv4 地址</div>
                ) : (
                  <div className="space-y-1.5">
                    {androidLan.urls.map((url) => (
                      <div
                        key={url}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[#262221] border border-white/[0.05]"
                      >
                        <button
                          onClick={() => handleCopy(url, url)}
                          className="text-xs font-mono text-[#e5ded9] hover:text-[#f08a6c] truncate text-left cursor-pointer"
                          title="点击复制地址"
                        >
                          {url}
                        </button>
                        <button
                          onClick={() => handleCopy(url, url)}
                          className="px-2 py-1 rounded-md bg-white/[0.06] hover:bg-white/10 text-[11px] text-[#c7bfba] flex items-center gap-1 shrink-0 cursor-pointer"
                        >
                          {copiedKey === url ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-400" />
                              <span>已复制</span>
                            </>
                          ) : (
                            <>
                              <Copy className="w-3 h-3" />
                              <span>复制</span>
                            </>
                          )}
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Connected Android Device Card */}
              {connectedDevice && (
                <div className="rounded-xl bg-[#1f2e26] border border-emerald-500/30 p-3.5 flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-lg bg-emerald-500/20 text-emerald-300 flex items-center justify-center shrink-0">
                      <Smartphone className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-emerald-200 truncate">
                        已配对设备：{connectedDevice.name}
                      </div>
                      <div className="text-[11px] text-emerald-300/75">
                        最近活跃：{new Date(connectedDevice.lastSeenAt).toLocaleTimeString('zh-CN')}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1 text-xs font-medium text-emerald-200 shrink-0">
                    <Battery className="w-4 h-4" />
                    <span>
                      {connectedDevice.batteryLevel != null ? `${connectedDevice.batteryLevel}%` : '--'}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* 2-Mode Android Guide */}
          <div className="rounded-xl bg-[#1d1a19] border border-white/[0.06] p-3.5 space-y-2.5 text-xs leading-relaxed">
            <div className="font-semibold text-[#f5f2f0]">Android 双模式连接指南</div>
            <div className="text-[#c7bfba]">
              <span className="font-semibold text-[#f08a6c]">1. 蓝牙免装 App 直连：</span>
              Windows 蓝牙配对 Android 后，直接在左侧设备栏连接，即可使用 PBAP 通讯录/通话、MAP 短信收发与 HFP 拨号。
            </div>
            <div className="text-[#c7bfba]">
              <span className="font-semibold text-[#f08a6c]">2. 局域网实时通知：</span>
              Android 手机连同一 Wi-Fi，用浏览器打开上方局域网地址输入 6 位配对码即可实时推送通知/电量/短信/来电（兼容 Tasker/MacroDroid 自动转发）。
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
