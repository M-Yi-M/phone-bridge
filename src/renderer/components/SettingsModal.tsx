import React from 'react';
import { Trash2, X } from 'lucide-react';
import { AppSettings } from '../../shared/types';

interface SettingsModalProps {
  open: boolean;
  settings: AppSettings;
  bridgeStatusText: string;
  onClose: () => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onClearHistory: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  settings,
  bridgeStatusText,
  onClose,
  onUpdateSettings,
  onClearHistory
}) => {
  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl bg-[#252120] border border-white/[0.08] shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-white/[0.06] flex items-center justify-between">
          <h3 className="text-base font-semibold text-[#f5f2f0]">应用设置</h3>
          <button
            onClick={onClose}
            className="p-1 rounded-md text-[#a39a95] hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-sm">
          <label className="flex items-center justify-between gap-4 cursor-pointer">
            <div>
              <div className="font-medium text-[#f5f2f0]">最小化窗口时缩进系统托盘</div>
              <div className="text-xs text-[#9b928d]">点击最小化在后台持续接收通知与短信，点 × 直接退出程序</div>
            </div>
            <input
              type="checkbox"
              checked={settings.minimizeToTray}
              onChange={(e) => onUpdateSettings({ minimizeToTray: e.target.checked })}
              className="w-4 h-4 accent-[#f08a6c]"
            />
          </label>

          <label className="flex items-center justify-between gap-4 cursor-pointer">
            <div>
              <div className="font-medium text-[#f5f2f0]">Windows 系统右下角弹窗提醒</div>
              <div className="text-xs text-[#9b928d]">收到新短信、来电或通知时触发系统级 Toast</div>
            </div>
            <input
              type="checkbox"
              checked={settings.desktopNotifications}
              onChange={(e) => onUpdateSettings({ desktopNotifications: e.target.checked })}
              className="w-4 h-4 accent-[#f08a6c]"
            />
          </label>

          <label className="flex items-center justify-between gap-4 cursor-pointer">
            <div>
              <div className="font-medium text-[#f5f2f0]">模拟调试模式 (Mock Mode)</div>
              <div className="text-xs text-[#9b928d]">无真机蓝牙连接时可一键模拟全套交互流程</div>
            </div>
            <input
              type="checkbox"
              checked={settings.mockMode}
              onChange={(e) => onUpdateSettings({ mockMode: e.target.checked })}
              className="w-4 h-4 accent-[#f08a6c]"
            />
          </label>

          <div className="rounded-xl bg-[#1d1a19] border border-white/[0.06] p-3 text-xs">
            <div className="text-[#8f8681] mb-1">蓝牙桥接引擎状态</div>
            <div className="text-[#e3dcd7]">{bridgeStatusText}</div>
          </div>

          <div className="pt-2 border-t border-white/[0.06] flex items-center justify-between">
            <span className="text-xs text-[#9b928d]">清理所有本地短信、通知和通话记录</span>
            <button
              onClick={onClearHistory}
              className="px-3 py-1.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>清空本地记录</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
