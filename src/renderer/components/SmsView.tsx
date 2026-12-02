import React, { useMemo, useState } from 'react';
import {
  Bluetooth,
  Check,
  Copy,
  ExternalLink,
  MessageSquare,
  RefreshCw,
  Search,
  Sparkles
} from 'lucide-react';
import { DeviceInfo, SmsThread } from '../../shared/types';

interface SmsViewProps {
  activeDevice: DeviceInfo | null;
  threads: SmsThread[];
  selectedThreadId: string | null;
  syncingHistory: boolean;
  onSelectThread: (threadId: string) => void;
  onMarkThreadRead: (threadId: string) => void;
  onCopyText: (text: string) => void;
  onOpenBluetoothSettings: () => void;
  onConnect: () => void;
  onSyncHistory: () => void;
}

export const SmsView: React.FC<SmsViewProps> = ({
  activeDevice,
  threads,
  selectedThreadId,
  syncingHistory,
  onSelectThread,
  onMarkThreadRead,
  onCopyText,
  onOpenBluetoothSettings,
  onConnect,
  onSyncHistory
}) => {
  const [search, setSearch] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const filteredThreads = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return threads;
    return threads.filter(
      (t) =>
        t.sender.toLowerCase().includes(q) ||
        t.messages.some((m) => m.body.toLowerCase().includes(q))
    );
  }, [threads, search]);

  const selectedThread =
    filteredThreads.find((t) => t.threadId === selectedThreadId) ?? filteredThreads[0] ?? null;

  const handleCopyOtp = (msgId: string, code: string) => {
    onCopyText(code);
    setCopiedId(msgId);
    setTimeout(() => setCopiedId((prev) => (prev === msgId ? null : prev)), 2000);
  };

  // Empty & disconnected onboarding screen matching Windows Phone Link style
  if (!activeDevice?.connected && threads.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center px-8 text-center">
        <div className="relative mb-6 flex items-end justify-center gap-2">
          <div className="w-32 h-22 rounded-xl bg-gradient-to-br from-[#f39e84] via-[#d9696b] to-[#874356] border border-white/15 shadow-lg flex items-center justify-center">
            <div className="w-8 h-8 rounded-full bg-[#2563eb] flex items-center justify-center shadow">
              <Bluetooth className="w-4 h-4 text-white" />
            </div>
          </div>
          <div className="w-14 h-28 rounded-xl bg-gradient-to-b from-[#6b5ce7] to-[#4338ca] border border-white/20 shadow-xl flex items-start justify-center pt-3 -ml-4">
            <div className="w-6 h-6 rounded-full bg-[#2563eb] flex items-center justify-center">
              <Bluetooth className="w-3.5 h-3.5 text-white" />
            </div>
          </div>
        </div>

        <h3 className="text-xl font-semibold text-[#f5f2f0] mb-2">通过蓝牙完成设备配对</h3>
        <p className="text-sm text-[#a89f9a] max-w-md leading-relaxed mb-6">
          连接后即可在此查看 iPhone 实时新短信、验证码与通话提醒。请确保已在 Windows 蓝牙中配对 iPhone，并在 iPhone 蓝牙详情里开启「共享系统通知」。
        </p>

        <div className="flex items-center gap-3">
          {activeDevice ? (
            <button
              onClick={onConnect}
              className="px-5 py-2.5 rounded-lg bg-[#f08a6c] hover:bg-[#f49b80] text-[#1c1715] text-sm font-semibold transition-colors cursor-pointer"
            >
              立即连接 {activeDevice.name}
            </button>
          ) : null}
          <button
            onClick={onOpenBluetoothSettings}
            className="px-4 py-2.5 rounded-lg bg-[#332e2c] hover:bg-[#3f3937] text-[#f5f2f0] text-sm font-medium flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <span>打开系统蓝牙设置</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex min-h-0">
      {/* Thread List */}
      <div className="w-[270px] border-r border-white/[0.06] flex flex-col bg-[#211e1d]">
        <div className="p-3 border-b border-white/[0.05] space-y-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-[#8a817c] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索联系人或短信内容..."
              className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[#2c2826] border border-white/[0.06] text-xs text-[#f5f2f0] placeholder-[#827974] focus:outline-none focus:border-[#f08a6c]/60"
            />
          </div>
          <button
            onClick={onSyncHistory}
            disabled={syncingHistory}
            className="w-full py-1.5 px-2.5 rounded-lg bg-[#2c2826] hover:bg-[#383330] disabled:opacity-60 text-[11px] font-medium text-[#dfd8d3] flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3 h-3 ${syncingHistory ? 'animate-spin text-[#f08a6c]' : ''}`} />
            <span>{syncingHistory ? '正在同步历史短信...' : '从 iPhone 同步历史短信'}</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {filteredThreads.length === 0 ? (
            <div className="py-12 text-center px-4">
              <MessageSquare className="w-7 h-7 text-[#5e5652] mx-auto mb-2" />
              <p className="text-xs text-[#9b928d]">暂无本地短信记录</p>
              <p className="text-[11px] text-[#706864] mt-1">
                iPhone 收到新短信后会自动归档到这里
              </p>
            </div>
          ) : (
            filteredThreads.map((t) => {
              const active = selectedThread?.threadId === t.threadId;
              return (
                <button
                  key={t.threadId}
                  onClick={() => {
                    onSelectThread(t.threadId);
                    onMarkThreadRead(t.threadId);
                  }}
                  className={`w-full text-left p-2.5 rounded-xl transition-colors cursor-pointer ${
                    active
                      ? 'bg-[#352f2d] border border-[#f08a6c]/30'
                      : 'hover:bg-white/[0.04] border border-transparent'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-0.5">
                    <span className="text-xs font-semibold text-[#f5f2f0] truncate">{t.sender}</span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {t.unreadCount > 0 && (
                        <span className="min-w-[16px] h-4 px-1 rounded-full bg-[#f08a6c] text-[#1b1817] text-[10px] font-bold flex items-center justify-center">
                          {t.unreadCount}
                        </span>
                      )}
                      <span className="text-[10px] text-[#837a75]">
                        {new Date(t.lastMessageAt).toLocaleTimeString('zh-CN', {
                          hour: '2-digit',
                          minute: '2-digit'
                        })}
                      </span>
                    </div>
                  </div>
                  <p className="text-[11px] text-[#a39a95] truncate">{t.lastMessagePreview}</p>
                </button>
              );
            })
          )}
        </div>
      </div>

      {/* Message Detail */}
      <div className="flex-1 flex flex-col min-w-0 bg-[#252221]">
        {selectedThread ? (
          <>
            <div className="px-5 py-3.5 border-b border-white/[0.06] flex items-center justify-between">
              <div>
                <h3 className="text-sm font-semibold text-[#f5f2f0]">{selectedThread.sender}</h3>
                <p className="text-[11px] text-[#8f8681]">
                  共 {selectedThread.messages.length} 条本地归档短信 · 通过 iPhone ANCS 实时同步
                </p>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-3">
              {selectedThread.messages.map((m) => (
                <div key={m.id} className="max-w-[78%]">
                  <div className="rounded-2xl rounded-tl-sm bg-[#322d2b] border border-white/[0.06] px-4 py-3 text-sm text-[#f2eeec] leading-relaxed select-text">
                    {m.body}
                  </div>
                  <div className="mt-1.5 flex items-center gap-3 px-1">
                    <span className="text-[11px] text-[#807772]">
                      {new Date(m.timestamp).toLocaleString('zh-CN', {
                        month: 'numeric',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit'
                      })}
                    </span>
                    {m.extractedOtp && (
                      <button
                        onClick={() => handleCopyOtp(m.id, m.extractedOtp!)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#f08a6c]/15 hover:bg-[#f08a6c]/25 border border-[#f08a6c]/35 text-[#f7a890] text-xs font-medium transition-colors cursor-pointer"
                      >
                        {copiedId === m.id ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-400" />
                            <span>已复制 {m.extractedOtp}</span>
                          </>
                        ) : (
                          <>
                            <Sparkles className="w-3 h-3" />
                            <span>复制验证码 {m.extractedOtp}</span>
                            <Copy className="w-3 h-3 opacity-80" />
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-center px-6">
            <MessageSquare className="w-10 h-10 text-[#554d49] mb-3" />
            <p className="text-sm text-[#a89f9a]">选择左侧会话查看短信详情</p>
            <p className="text-xs text-[#756d69] mt-1">
              收到包含验证码的短信时，会自动高亮并提供一键复制按钮
            </p>
          </div>
        )}
      </div>
    </div>
  );
};
