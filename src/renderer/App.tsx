import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowDownToLine,
  FlaskConical,
  Mail,
  MessageSquare,
  Phone,
  Settings,
  Smartphone,
  Wifi,
  X
} from 'lucide-react';
import { ActionResult, ActiveTab, AppStateSnapshot, PhoneNotification } from '../shared/types';
import { isSmsNotification } from '../shared/otp';
import { Sidebar } from './components/Sidebar';
import { DraftSmsRecipient, SmsView } from './components/SmsView';
import { CallView } from './components/CallView';
import { EmailView } from './components/EmailView';
import { IncomingCallOverlay } from './components/IncomingCallOverlay';
import { SettingsModal } from './components/SettingsModal';
import { MockToolbar } from './components/MockToolbar';
import { AndroidConnectModal } from './components/AndroidConnectModal';

function normalizePhoneTail(raw: string | undefined): string {
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  return digits.length > 11 ? digits.slice(-11) : digits;
}

export const App: React.FC = () => {
  const [state, setState] = useState<AppStateSnapshot | null>(null);
  const [activeTab, setActiveTab] = useState<ActiveTab>('sms');
  const [selectedSmsThreadId, setSelectedSmsThreadId] = useState<string | null>(null);
  const [selectedEmailId, setSelectedEmailId] = useState<string | null>(null);
  const [draftSmsRecipient, setDraftSmsRecipient] = useState<DraftSmsRecipient | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [androidModalOpen, setAndroidModalOpen] = useState(false);
  const [bannerDismissed, setBannerDismissed] = useState(false);

  const handleClearDraftRecipient = useCallback(() => {
    setDraftSmsRecipient(null);
  }, []);

  const handleSendSms = useCallback(
    (payload: {
      recipient: string;
      body: string;
      threadId?: string;
      senderName?: string;
    }): Promise<ActionResult> => window.phoneBridge.sendSms(payload),
    []
  );

  const handleDialCall = useCallback(
    (phoneNumber: string, callerName?: string): Promise<ActionResult> =>
      window.phoneBridge.dialCall({ phoneNumber, callerName }),
    []
  );

  const handleHangupCall = useCallback(
    (): Promise<ActionResult> => window.phoneBridge.hangupCall(),
    []
  );

  const handleStartSmsTo = useCallback(
    (phoneNumber: string, name?: string) => {
      const targetTail = normalizePhoneTail(phoneNumber);
      const targetName = (name ?? '').trim().toLowerCase();
      const matchedThread = state?.smsThreads.find((t) => {
        if (targetTail && normalizePhoneTail(t.phoneNumber) === targetTail) return true;
        if (targetTail && normalizePhoneTail(t.sender) === targetTail) return true;
        if (targetName && t.sender.trim().toLowerCase() === targetName) return true;
        return false;
      });

      setActiveTab('sms');
      if (matchedThread) {
        setSelectedSmsThreadId(matchedThread.threadId);
        setDraftSmsRecipient(null);
        void window.phoneBridge.markThreadRead(matchedThread.threadId);
      } else {
        setDraftSmsRecipient({ phoneNumber, name });
      }
    },
    [state]
  );

  const handleOpenNotification = (n: PhoneNotification) => {
    void window.phoneBridge.dismissNotification(n.uid);
    if (n.category === 'incoming_call' || n.category === 'missed_call') {
      setActiveTab('calls');
      return;
    }
    if (n.appId === 'email.imap' || n.category === 'email') {
      setActiveTab('email');
      if (n.subtitle) {
        setSelectedEmailId(n.subtitle);
        void window.phoneBridge.markEmailRead(n.subtitle);
      }
      return;
    }
    const rawTitle = (n.title || '').trim().toLowerCase();
    const matchedThread = state?.smsThreads.find((t) => {
      const tid = t.threadId.trim().toLowerCase();
      const sender = t.sender.trim().toLowerCase();
      return (
        tid === rawTitle ||
        sender === rawTitle ||
        (rawTitle.length >= 3 && (sender.includes(rawTitle) || rawTitle.includes(sender)))
      );
    });
    if (matchedThread || (isSmsNotification(n.appId, n.appName) && rawTitle)) {
      const targetId = matchedThread ? matchedThread.threadId : rawTitle;
      setActiveTab('sms');
      setDraftSmsRecipient(null);
      setSelectedSmsThreadId(targetId);
      void window.phoneBridge.markThreadRead(targetId);
    }
  };

  useEffect(() => {
    void window.phoneBridge.getState().then(setState);
    const unsub = window.phoneBridge.onStateChange(setState);
    return unsub;
  }, []);

  if (!state) {
    return (
      <div className="h-screen w-screen bg-[#1b1817] flex items-center justify-center text-sm text-[#a39a95]">
        正在初始化 PhoneBridge...
      </div>
    );
  }

  const unreadSmsCount = state.smsThreads.reduce((sum, t) => sum + t.unreadCount, 0);
  const unreadEmailOtpCount = state.emailMessages.filter((m) => m.isOtpEmail && !m.read).length;
  const showDisconnectedBanner =
    !bannerDismissed && !state.settings.mockMode && !state.activeDevice?.connected;

  return (
    <div className="h-screen w-screen flex flex-col bg-[#1b1817] text-[#f5f2f0] overflow-hidden">
      {/* Custom Dark Titlebar (matching Windows 11 Phone Link) */}
      <header className="h-10 shrink-0 bg-[#1b1817] border-b border-white/[0.05] px-4 flex items-center justify-between titlebar-drag pr-36">
        <div className="flex items-center gap-2">
          <div className="w-5 h-5 rounded bg-gradient-to-br from-[#3b82f6] to-[#f08a6c] flex items-center justify-center">
            <Smartphone className="w-3.5 h-3.5 text-white" />
          </div>
          <span className="text-xs font-medium text-[#dfd8d3]">手机连接 · PhoneBridge</span>
        </div>

        <div className="flex items-center gap-2 titlebar-no-drag">
          <button
            onClick={() => setAndroidModalOpen(true)}
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
              state.androidLan.connectedDevice
                ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/35'
                : state.androidLan.running
                  ? 'bg-[#f08a6c]/20 text-[#f9b59f] border border-[#f08a6c]/35'
                  : 'bg-white/[0.05] text-[#a89f9a] hover:text-white'
            }`}
            title="Android 局域网伴侣连接与配对码"
          >
            <Wifi className="w-3 h-3" />
            <span>Android 局域网</span>
            {(state.androidLan.connectedDevice || state.androidLan.running) && (
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  state.androidLan.connectedDevice ? 'bg-emerald-400' : 'bg-[#f08a6c]'
                }`}
              />
            )}
          </button>
          <button
            onClick={() => void window.phoneBridge.minimizeToTray()}
            className="px-2.5 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 bg-white/[0.05] text-[#a89f9a] hover:text-white transition-colors cursor-pointer"
            title="最小化到右下角系统托盘（后台继续运行）"
          >
            <ArrowDownToLine className="w-3 h-3" />
            <span>缩进托盘</span>
          </button>
          <button
            onClick={() =>
              void window.phoneBridge.updateSettings({ mockMode: !state.settings.mockMode })
            }
            className={`px-2.5 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer ${
              state.settings.mockMode
                ? 'bg-[#f08a6c]/25 text-[#f9b59f] border border-[#f08a6c]/40'
                : 'bg-white/[0.05] text-[#a89f9a] hover:text-white'
            }`}
            title="切换模拟调试模式"
          >
            <FlaskConical className="w-3 h-3" />
            <span>{state.settings.mockMode ? '模拟模式：开' : '模拟调试'}</span>
          </button>
        </div>
      </header>

      {/* Main Two-Pane Body */}
      <div className="flex-1 flex min-h-0">
        <Sidebar
          devices={state.devices}
          activeDevice={state.activeDevice}
          notifications={state.notifications}
          mockMode={state.settings.mockMode}
          onSelectAndConnect={(id) => void window.phoneBridge.connectDevice(id)}
          onDisconnect={() => void window.phoneBridge.disconnectDevice()}
          onRefreshDevices={() => void window.phoneBridge.listDevices()}
          onRefreshBattery={() => void window.phoneBridge.refreshBattery()}
          onDismissNotification={(uid) => void window.phoneBridge.dismissNotification(uid)}
          onOpenNotification={handleOpenNotification}
          onClearAllNotifications={() => void window.phoneBridge.clearAllNotifications()}
        />

        {/* Right Workspace */}
        <main className="flex-1 flex flex-col min-w-0 bg-[#252221]">
          {/* Top Navigation Tabs */}
          <div className="h-12 shrink-0 px-5 border-b border-white/[0.06] bg-[#1f1c1b] flex items-center justify-between">
            <nav className="flex items-center gap-6 h-full">
              {(
                [
                  {
                    id: 'sms' as const,
                    label: '短信',
                    icon: MessageSquare,
                    badge: unreadSmsCount
                  },
                  {
                    id: 'calls' as const,
                    label: '呼叫',
                    icon: Phone,
                    badge:
                      state.activeCall &&
                      (state.activeCall.status === 'ringing' ||
                        state.activeCall.status === 'dialing' ||
                        state.activeCall.status === 'answered')
                        ? 1
                        : 0
                  },
                  {
                    id: 'email' as const,
                    label: '邮箱',
                    icon: Mail,
                    badge: unreadEmailOtpCount
                  }
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className={`relative h-full flex items-center gap-2 text-sm font-medium transition-colors cursor-pointer ${
                      active ? 'text-[#f5f2f0]' : 'text-[#9b928d] hover:text-[#e5ded9]'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span>{tab.label}</span>
                    {tab.badge > 0 && (
                      <span className="min-w-[16px] h-4 px-1 rounded-full text-[10px] font-bold flex items-center justify-center bg-[#f08a6c] text-[#1b1817]">
                        {tab.badge}
                      </span>
                    )}
                    {active && (
                      <span className="absolute bottom-0 left-0 right-0 h-[3px] rounded-t-full bg-[#f08a6c]" />
                    )}
                  </button>
                );
              })}
            </nav>

            <button
              onClick={() => setSettingsOpen(true)}
              className="p-2 rounded-lg text-[#a39a95] hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
              title="设置"
            >
              <Settings className="w-4 h-4" />
            </button>
          </div>

          {/* Optional Mock Simulator Toolbar */}
          {state.settings.mockMode && (
            <MockToolbar onTrigger={(action) => void window.phoneBridge.triggerMockAction(action)} />
          )}

          {/* Disconnected Alert Banner (inspired by screenshot) */}
          {showDisconnectedBanner && (
            <div className="px-5 py-3 bg-[#473a1b] border-b border-amber-500/25 flex items-center justify-between gap-4">
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertCircle className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                <div className="text-xs leading-relaxed">
                  <div className="font-semibold text-[#fdf3dc]">
                    {state.activeDevice?.errorHint
                      ? '连接移动设备时遇到提示'
                      : '尚未连接到你的移动设备'}
                  </div>
                  <div className="text-[#e3d2ab]">
                    {state.activeDevice?.errorHint ||
                      '请确保已在移动设备和电脑上打开蓝牙（iPhone 需开启「共享系统通知」），或点击右上角「Android 局域网」连接。你也可以点击「模拟调试」立即体验全套功能。'}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={() => void window.phoneBridge.openBluetoothSettings()}
                  className="px-3 py-1.5 rounded-md bg-[#f08a6c] hover:bg-[#f49b80] text-[#1b1817] text-xs font-semibold transition-colors cursor-pointer"
                >
                  检查蓝牙
                </button>
                <button
                  onClick={() => setBannerDismissed(true)}
                  className="p-1 rounded text-[#d6c59e] hover:text-white cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* Active Tab Content */}
          {activeTab === 'sms' && (
            <SmsView
              activeDevice={state.activeDevice}
              threads={state.smsThreads}
              contacts={state.contacts}
              selectedThreadId={selectedSmsThreadId}
              syncingHistory={state.syncingHistory}
              draftRecipient={draftSmsRecipient}
              onClearDraftRecipient={handleClearDraftRecipient}
              onSelectThread={setSelectedSmsThreadId}
              onMarkThreadRead={(id) => void window.phoneBridge.markThreadRead(id)}
              onCopyText={(text) => void window.phoneBridge.copyToClipboard(text)}
              onOpenBluetoothSettings={() => void window.phoneBridge.openBluetoothSettings()}
              onConnect={() => {
                if (state.activeDevice) {
                  void window.phoneBridge.connectDevice(state.activeDevice.id);
                }
              }}
              onSyncHistory={() => void window.phoneBridge.syncHistory()}
              onSendSms={handleSendSms}
              onDialCall={handleDialCall}
            />
          )}

          {activeTab === 'calls' && (
            <CallView
              callHistory={state.callHistory}
              contacts={state.contacts}
              activeCall={state.activeCall}
              syncingHistory={state.syncingHistory}
              onRespondCall={(uid, action) => void window.phoneBridge.respondCall(uid, action)}
              onDialCall={handleDialCall}
              onHangupCall={handleHangupCall}
              onStartSmsTo={handleStartSmsTo}
              onSyncHistory={() => void window.phoneBridge.syncHistory()}
              onCopyText={(text) => void window.phoneBridge.copyToClipboard(text)}
            />
          )}

          {activeTab === 'email' && (
            <EmailView
              accounts={state.emailAccounts}
              messages={state.emailMessages}
              syncing={state.syncingEmail}
              autoCopyEmailOtp={state.settings.autoCopyEmailOtp}
              selectedEmailId={selectedEmailId}
              onSelectEmail={setSelectedEmailId}
              onAddAccount={(input) => window.phoneBridge.addEmailAccount(input)}
              onRemoveAccount={(id) => void window.phoneBridge.removeEmailAccount(id)}
              onSyncNow={() => void window.phoneBridge.syncEmailsNow()}
              onMarkRead={(id) => void window.phoneBridge.markEmailRead(id)}
              onMarkAllRead={(accountId) => void window.phoneBridge.markAllEmailsRead(accountId)}
              onToggleAutoCopy={(enabled) =>
                void window.phoneBridge.updateSettings({ autoCopyEmailOtp: enabled })
              }
              onCopyText={(text) => void window.phoneBridge.copyToClipboard(text)}
            />
          )}
        </main>
      </div>

      {/* Global Incoming Call Overlay */}
      {state.activeCall && (
        <IncomingCallOverlay
          call={state.activeCall}
          onRespond={(uid, action) => void window.phoneBridge.respondCall(uid, action)}
        />
      )}

      {/* Settings Modal */}
      <SettingsModal
        open={settingsOpen}
        settings={state.settings}
        bridgeStatusText={state.bridgeStatusText}
        onClose={() => setSettingsOpen(false)}
        onUpdateSettings={(patch) => void window.phoneBridge.updateSettings(patch)}
        onClearHistory={() => void window.phoneBridge.clearAllHistory()}
      />

      {/* Android LAN Companion Modal */}
      <AndroidConnectModal
        open={androidModalOpen}
        androidLan={state.androidLan}
        onClose={() => setAndroidModalOpen(false)}
        onStart={() => void window.phoneBridge.startAndroidLan()}
        onStop={() => void window.phoneBridge.stopAndroidLan()}
        onRegenerateCode={() => void window.phoneBridge.regenerateAndroidCode()}
        onCopyText={(text) => void window.phoneBridge.copyToClipboard(text)}
      />
    </div>
  );
};
