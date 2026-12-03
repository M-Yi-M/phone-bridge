import React from 'react';
import {
  Battery,
  BatteryCharging,
  BatteryLow,
  Bell,
  Bluetooth,
  BluetoothConnected,
  BluetoothOff,
  RefreshCw,
  Smartphone,
  X
} from 'lucide-react';
import { DeviceInfo, PhoneNotification } from '../../shared/types';

interface SidebarProps {
  devices: DeviceInfo[];
  activeDevice: DeviceInfo | null;
  notifications: PhoneNotification[];
  mockMode: boolean;
  onSelectAndConnect: (deviceId: string) => void;
  onDisconnect: () => void;
  onRefreshDevices: () => void;
  onRefreshBattery: () => void;
  onDismissNotification: (uid: number) => void;
  onOpenNotification: (n: PhoneNotification) => void;
  onClearAllNotifications: () => void;
}

function formatRelativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return new Date(iso).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
}

export const Sidebar: React.FC<SidebarProps> = ({
  devices,
  activeDevice,
  notifications,
  mockMode,
  onSelectAndConnect,
  onDisconnect,
  onRefreshDevices,
  onRefreshBattery,
  onDismissNotification,
  onOpenNotification,
  onClearAllNotifications
}) => {
  const isConnected = Boolean(activeDevice?.connected);
  const battery = activeDevice?.batteryLevel;

  const BatteryIcon =
    battery == null ? Battery : battery <= 20 ? BatteryLow : battery >= 95 ? BatteryCharging : Battery;

  return (
    <aside className="w-[300px] shrink-0 bg-[#1b1817] border-r border-white/[0.06] flex flex-col h-full">
      {/* Device Status Card */}
      <div className="px-4 pt-3 pb-4 border-b border-white/[0.07]">
        <div className="flex items-center justify-between gap-2 mb-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-9 rounded-md bg-gradient-to-b from-[#d94646] to-[#9b2c2c] border border-white/15 flex items-center justify-center shrink-0 shadow-sm">
              <Smartphone className="w-4 h-4 text-white/95" />
            </div>
            <div className="min-w-0">
              {devices.length > 1 && !mockMode ? (
                <select
                  value={activeDevice?.id ?? ''}
                  onChange={(e) => onSelectAndConnect(e.target.value)}
                  className="bg-transparent text-sm font-semibold text-[#f5f2f0] focus:outline-none cursor-pointer truncate max-w-[180px]"
                >
                  {devices.map((d) => (
                    <option key={d.id} value={d.id} className="bg-[#262221] text-[#f5f2f0]">
                      {d.name} ({d.transport === 'lan-wifi' ? 'Wi-Fi' : d.platform === 'android' ? 'Android' : 'iOS'})
                    </option>
                  ))}
                </select>
              ) : (
                <div className="text-sm font-semibold text-[#f5f2f0] truncate">
                  {activeDevice?.name ?? '未发现已配对手机'}
                </div>
              )}
              <div className="text-[11px] text-[#a39a95] flex items-center gap-1.5 mt-0.5">
                {activeDevice && (
                  <span
                    className={`px-1.5 py-0.2 rounded text-[10px] font-semibold ${
                      activeDevice.transport === 'lan-wifi'
                        ? 'bg-emerald-500/20 text-emerald-300'
                        : activeDevice.platform === 'android'
                          ? 'bg-sky-500/20 text-sky-300'
                          : 'bg-[#f08a6c]/20 text-[#f9b59f]'
                    }`}
                  >
                    {activeDevice.transport === 'lan-wifi'
                      ? 'Wi-Fi'
                      : activeDevice.platform === 'android'
                        ? 'Android'
                        : activeDevice.platform === 'mock'
                          ? 'Mock'
                          : 'iOS'}
                  </span>
                )}
                <span className="truncate">
                  {mockMode
                    ? '模拟模式'
                    : activeDevice?.transport === 'lan-wifi'
                      ? '局域网伴侣'
                      : activeDevice?.ancsReady
                        ? 'ANCS 已就绪'
                        : activeDevice?.platform === 'android'
                          ? '经典蓝牙'
                          : 'BLE 蓝牙'}
                </span>
              </div>
            </div>
          </div>
        </div>

        {/* Status Pill + Refresh + Battery */}
        <div className="flex items-center gap-1.5">
          <button
            onClick={() => {
              if (!activeDevice) {
                onRefreshDevices();
              } else if (isConnected) {
                onDisconnect();
              } else {
                onSelectAndConnect(activeDevice.id);
              }
            }}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
              isConnected
                ? 'bg-[#2a3b31] text-[#7ee2a8] hover:bg-[#32473b]'
                : 'bg-[#2a2625] text-[#c7bfba] hover:bg-[#363130]'
            }`}
            title={isConnected ? '点击断开连接' : '点击连接此设备'}
          >
            {isConnected ? (
              <BluetoothConnected className="w-3.5 h-3.5" />
            ) : activeDevice ? (
              <Bluetooth className="w-3.5 h-3.5" />
            ) : (
              <BluetoothOff className="w-3.5 h-3.5" />
            )}
            <span>{isConnected ? '已连接' : '已断开连接'}</span>
          </button>

          <button
            onClick={() => {
              onRefreshDevices();
              if (activeDevice && !isConnected) {
                onSelectAndConnect(activeDevice.id);
              }
            }}
            className="p-1.5 rounded-md bg-[#2a2625] text-[#c7bfba] hover:bg-[#363130] hover:text-white transition-colors cursor-pointer"
            title="刷新设备与重连"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>

          <button
            onClick={onRefreshBattery}
            className="ml-auto flex items-center gap-1 px-2 py-1 rounded-md text-xs text-[#b5aca7] hover:bg-white/[0.06] transition-colors cursor-pointer"
            title="点击刷新手机电量"
          >
            <BatteryIcon
              className={`w-4 h-4 ${
                battery != null && battery <= 20 ? 'text-rose-400' : 'text-[#b5aca7]'
              }`}
            />
            <span>{battery != null ? `${battery}%` : '--'}</span>
          </button>
        </div>
      </div>

      {/* Notifications Header */}
      <div className="px-4 py-3 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <h2 className="text-[17px] font-semibold text-[#f5f2f0]">通知</h2>
          {notifications.length > 0 && (
            <span className="text-[11px] px-1.5 py-0.5 rounded-full bg-[#f08a6c]/20 text-[#f08a6c] font-medium">
              {notifications.length}
            </span>
          )}
        </div>
        <button
          onClick={onClearAllNotifications}
          disabled={notifications.length === 0}
          title={
            notifications.length > 20
              ? '清空电脑端全部通知（同时向 iPhone 同步清除最近 20 条，避免蓝牙指令拥堵）'
              : '清空全部通知并同步至手机'
          }
          className="text-xs text-[#a39a95] hover:text-[#f5f2f0] disabled:opacity-40 disabled:cursor-default transition-colors cursor-pointer"
        >
          全部清除
        </button>
      </div>

      {notifications.length > 20 && (
        <div className="mx-3 mb-2 px-2.5 py-1.5 rounded-lg bg-white/[0.03] border border-white/[0.05] text-[11px] text-[#8f8782] leading-snug">
          提示：「全部清除」会清空电脑端全部通知，并向 iPhone 同步清除最近 20 条（避免蓝牙指令拥堵）。
        </div>
      )}

      {/* Notification List */}
      <div className="flex-1 overflow-y-auto px-3 pb-4 space-y-2">
        {notifications.length === 0 ? (
          <div className="h-44 flex flex-col items-center justify-center text-center px-4">
            <Bell className="w-7 h-7 text-[#5e5652] mb-2.5" />
            <p className="text-sm text-[#a39a95]">没有新通知</p>
            <p className="text-xs text-[#6f6763] mt-1">
              连接手机后，微信、系统与短信提醒会实时同步到这里
            </p>
          </div>
        ) : (
          notifications.map((n) => (
            <div
              key={`${n.uid}-${n.timestamp}`}
              onClick={() => onOpenNotification(n)}
              title="点击跳转到对应详情并清除此通知"
              className="group relative rounded-xl bg-[#252120] hover:bg-[#2d2827] border border-white/[0.05] p-3 transition-colors cursor-pointer"
            >
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  onDismissNotification(n.uid);
                }}
                className="absolute top-2.5 right-2.5 p-1 rounded-md opacity-0 group-hover:opacity-100 hover:bg-white/10 text-[#a39a95] hover:text-white transition-all cursor-pointer"
                title="清除通知（同步回手机）"
              >
                <X className="w-3.5 h-3.5" />
              </button>

              <div className="flex items-center justify-between pr-6 mb-1">
                <span className="text-[11px] font-medium text-[#f08a6c] truncate">{n.appName}</span>
                <span className="text-[10px] text-[#837a75] shrink-0">
                  {formatRelativeTime(n.timestamp)}
                </span>
              </div>

              {n.title && (
                <div className="text-xs font-semibold text-[#f5f2f0] truncate mb-0.5">{n.title}</div>
              )}
              <p className="text-xs text-[#c7bfba] leading-relaxed line-clamp-3 select-text">
                {n.message || n.subtitle || '（无正文内容）'}
              </p>
            </div>
          ))
        )}
      </div>
    </aside>
  );
};
