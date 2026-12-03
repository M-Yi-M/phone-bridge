import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bluetooth,
  Check,
  Copy,
  ExternalLink,
  Loader2,
  MessageSquare,
  Phone,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Sparkles,
  SquarePen,
  User,
  X
} from 'lucide-react';
import {
  ActionResult,
  ContactItem,
  DeviceInfo,
  SmsMessage,
  SmsThread
} from '../../shared/types';

export interface DraftSmsRecipient {
  phoneNumber: string;
  name?: string;
}

interface SmsViewProps {
  activeDevice: DeviceInfo | null;
  threads: SmsThread[];
  contacts: ContactItem[];
  selectedThreadId: string | null;
  syncingHistory: boolean;
  draftRecipient?: DraftSmsRecipient | null;
  onClearDraftRecipient?: () => void;
  onSelectThread: (threadId: string) => void;
  onMarkThreadRead: (threadId: string) => void;
  onCopyText: (text: string) => void;
  onOpenBluetoothSettings: () => void;
  onConnect: () => void;
  onSyncHistory: () => void;
  onSendSms: (payload: {
    recipient: string;
    body: string;
    threadId?: string;
    senderName?: string;
  }) => Promise<ActionResult>;
  onDialCall: (phoneNumber: string, callerName?: string) => Promise<ActionResult>;
}

function cleanDialablePhone(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || !/^[+\d\s\-().]+$/.test(trimmed)) return null;
  const normalized = trimmed.replace(/[\s\-().]/g, '');
  if (!/^\+?\d+$/.test(normalized)) return null;
  const digitCount = normalized.replace(/\D/g, '').length;
  if (digitCount < 3 || normalized.length > 24) return null;
  return normalized;
}

function phoneTailKey(raw: string | undefined): string {
  if (!raw) return '';
  const digits = raw.replace(/\D/g, '');
  if (digits.length > 11) return digits.slice(-11);
  return digits;
}

function resolveThreadPhone(thread: SmsThread, contacts: ContactItem[]): string | null {
  const fromField = cleanDialablePhone(thread.phoneNumber);
  if (fromField) return fromField;

  const senderLower = thread.sender.trim().toLowerCase();
  if (senderLower) {
    const matchedContact = contacts.find(
      (c) => c.name.trim().toLowerCase() === senderLower && c.phones.length > 0
    );
    if (matchedContact) {
      for (const phone of matchedContact.phones) {
        const cleaned = cleanDialablePhone(phone);
        if (cleaned) return cleaned;
      }
    }
  }

  return cleanDialablePhone(thread.sender);
}

function findMatchingThread(
  threads: SmsThread[],
  contacts: ContactItem[],
  phoneNumber: string,
  name?: string
): SmsThread | null {
  const targetTail = phoneTailKey(phoneNumber);
  const targetName = (name ?? '').trim().toLowerCase();

  for (const t of threads) {
    const tPhone = resolveThreadPhone(t, contacts);
    if (targetTail && tPhone && phoneTailKey(tPhone) === targetTail) {
      return t;
    }
    if (targetTail && phoneTailKey(t.sender) === targetTail) {
      return t;
    }
    if (targetName && t.sender.trim().toLowerCase() === targetName) {
      return t;
    }
  }
  return null;
}

export const SmsView: React.FC<SmsViewProps> = ({
  activeDevice,
  threads,
  contacts,
  selectedThreadId,
  syncingHistory,
  draftRecipient,
  onClearDraftRecipient,
  onSelectThread,
  onMarkThreadRead,
  onCopyText,
  onOpenBluetoothSettings,
  onConnect,
  onSyncHistory,
  onSendSms,
  onDialCall
}) => {
  const [search, setSearch] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Reply composer state
  const [replyText, setReplyText] = useState('');
  const [overrideRecipient, setOverrideRecipient] = useState('');
  const [editingRecipient, setEditingRecipient] = useState(false);
  const [sending, setSending] = useState(false);
  const [retryingMsgId, setRetryingMsgId] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [dialingThread, setDialingThread] = useState(false);
  const [dialError, setDialError] = useState<string | null>(null);

  // New SMS composer state
  const [composingNew, setComposingNew] = useState(false);
  const [newRecipientInput, setNewRecipientInput] = useState('');
  const [newSenderName, setNewSenderName] = useState('');
  const [newBody, setNewBody] = useState('');
  const [newSending, setNewSending] = useState(false);
  const [newSendError, setNewSendError] = useState<string | null>(null);
  const [pendingFocusTarget, setPendingFocusTarget] = useState<{
    phoneNumber: string;
    name?: string;
  } | null>(null);

  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const messagesListRef = useRef<HTMLDivElement | null>(null);
  const replyInputRef = useRef<HTMLTextAreaElement | null>(null);
  const newBodyInputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const filteredThreads = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return threads;
    return threads.filter(
      (t) =>
        t.sender.toLowerCase().includes(q) ||
        (t.phoneNumber && t.phoneNumber.toLowerCase().includes(q)) ||
        t.messages.some((m) => m.body.toLowerCase().includes(q))
    );
  }, [threads, search]);

  const selectedThread =
    filteredThreads.find((t) => t.threadId === selectedThreadId) ?? filteredThreads[0] ?? null;

  const resolvedThreadPhone = useMemo(
    () => (selectedThread ? resolveThreadPhone(selectedThread, contacts) : null),
    [selectedThread, contacts]
  );

  const effectiveReplyRecipient = useMemo(() => {
    if (editingRecipient || !resolvedThreadPhone) {
      return cleanDialablePhone(overrideRecipient) ?? overrideRecipient.trim();
    }
    return resolvedThreadPhone;
  }, [editingRecipient, overrideRecipient, resolvedThreadPhone]);

  // Reset per-thread transient composer state when switching threads
  const activeThreadId = selectedThread?.threadId ?? null;
  useEffect(() => {
    setReplyText('');
    setOverrideRecipient('');
    setEditingRecipient(false);
    setSendError(null);
    setDialError(null);
  }, [activeThreadId]);

  // Auto-scroll to newest message when thread changes or new messages arrive
  const activeMessageCount = selectedThread?.messages.length ?? 0;
  useEffect(() => {
    if (composingNew) return;
    const rafId = requestAnimationFrame(() => {
      if (messagesListRef.current) {
        messagesListRef.current.scrollTop = messagesListRef.current.scrollHeight;
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [activeThreadId, activeMessageCount, composingNew]);

  // Handle incoming draftRecipient as a one-shot trigger (e.g. triggered from CallView "发短信")
  useEffect(() => {
    if (!draftRecipient) return;
    const matched = findMatchingThread(
      threads,
      contacts,
      draftRecipient.phoneNumber,
      draftRecipient.name
    );
    let focusTimer: ReturnType<typeof setTimeout> | null = null;
    if (matched) {
      setSearch('');
      setComposingNew(false);
      onSelectThread(matched.threadId);
      onMarkThreadRead(matched.threadId);
      onClearDraftRecipient?.();
      focusTimer = setTimeout(() => replyInputRef.current?.focus(), 0);
    } else {
      setComposingNew(true);
      setNewRecipientInput(draftRecipient.phoneNumber);
      setNewSenderName(draftRecipient.name ?? '');
      setNewSendError(null);
      onClearDraftRecipient?.();
      focusTimer = setTimeout(() => newBodyInputRef.current?.focus(), 0);
    }
    return () => {
      if (focusTimer) clearTimeout(focusTimer);
    };
  }, [draftRecipient, threads, contacts, onSelectThread, onMarkThreadRead, onClearDraftRecipient]);

  // Focus newly created thread once state snapshot reflects the sent message
  useEffect(() => {
    if (!pendingFocusTarget) return;
    const matched = findMatchingThread(
      threads,
      contacts,
      pendingFocusTarget.phoneNumber,
      pendingFocusTarget.name
    );
    if (matched) {
      onSelectThread(matched.threadId);
      onMarkThreadRead(matched.threadId);
      setPendingFocusTarget(null);
    }
  }, [pendingFocusTarget, threads, contacts, onSelectThread, onMarkThreadRead]);

  // Flat contact entries for the New SMS recipient picker
  const pickerContacts = useMemo(() => {
    const q = newRecipientInput.trim().toLowerCase();
    const qDigits = newRecipientInput.replace(/\D/g, '');
    const items: Array<{ key: string; name: string; phone: string }> = [];
    for (const c of contacts) {
      for (const phone of c.phones) {
        const cleaned = phone.trim();
        if (!cleaned) continue;
        if (q) {
          const nameMatch = c.name.toLowerCase().includes(q);
          const phoneMatch =
            cleaned.toLowerCase().includes(q) ||
            (qDigits.length > 0 && cleaned.replace(/\D/g, '').includes(qDigits));
          if (!nameMatch && !phoneMatch) continue;
        }
        items.push({ key: `${c.id}-${cleaned}`, name: c.name, phone: cleaned });
        if (items.length >= 24) return items;
      }
    }
    return items;
  }, [contacts, newRecipientInput]);

  const handleCopyOtp = (msgId: string, code: string) => {
    onCopyText(code);
    setCopiedId(msgId);
    if (copiedTimerRef.current) {
      clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = setTimeout(() => {
      setCopiedId((prev) => (prev === msgId ? null : prev));
    }, 2000);
  };

  const handleSendReply = async () => {
    if (!selectedThread || sending) return;
    const body = replyText.trim();
    const recipient = effectiveReplyRecipient.trim();
    if (!body) return;
    if (!recipient) {
      setSendError('请输入有效的收件人手机号码后再发送');
      return;
    }

    setSending(true);
    setSendError(null);
    try {
      const result = await onSendSms({
        recipient,
        body,
        threadId: selectedThread.threadId,
        senderName: selectedThread.sender
      });
      if (result.ok) {
        setReplyText('');
        setEditingRecipient(false);
      } else {
        if (result.messageId) {
          setReplyText('');
        }
        setSendError(result.error || '短信发送失败，请检查蓝牙连接状态');
      }
    } catch (err) {
      setSendError(err instanceof Error ? err.message : '发送短信时发生未知错误');
    } finally {
      setSending(false);
    }
  };

  const handleRetryMessage = async (msg: SmsMessage) => {
    if (!selectedThread || sending || retryingMsgId) return;
    const recipient = effectiveReplyRecipient.trim();
    if (!recipient) {
      setSendError('无法识别收件人号码，请先在下方输入框补充手机号码后再重试');
      return;
    }

    setRetryingMsgId(msg.id);
    setSendError(null);
    try {
      const result = await onSendSms({
        recipient,
        body: msg.body,
        threadId: selectedThread.threadId,
        senderName: selectedThread.sender
      });
      if (!result.ok) {
        setSendError(result.error || '重试发送失败，请检查蓝牙连接状态');
      }
    } catch (err) {
      setSendError(err instanceof Error ? err.message : '重试发送时发生未知错误');
    } finally {
      setRetryingMsgId(null);
    }
  };

  const handleDialFromThread = async () => {
    if (!selectedThread || dialingThread) return;
    const target = effectiveReplyRecipient.trim();
    if (!target) return;

    setDialingThread(true);
    setDialError(null);
    try {
      const result = await onDialCall(target, selectedThread.sender);
      if (!result.ok) {
        setDialError(result.error || '无法发起拨号，请确认手机 HFP 蓝牙连接正常');
      }
    } catch (err) {
      setDialError(err instanceof Error ? err.message : '发起拨号时发生未知错误');
    } finally {
      setDialingThread(false);
    }
  };

  const handleSendNewSms = async () => {
    if (newSending) return;
    const rawRecipient = newRecipientInput.trim();
    const cleanedRecipient = cleanDialablePhone(rawRecipient) ?? rawRecipient;
    const body = newBody.trim();
    if (!cleanedRecipient) {
      setNewSendError('请输入收件人号码或从通讯录选择联系人');
      return;
    }
    if (!body) return;

    const existing = findMatchingThread(
      threads,
      contacts,
      cleanedRecipient,
      newSenderName || undefined
    );

    setNewSending(true);
    setNewSendError(null);
    try {
      const result = await onSendSms({
        recipient: cleanedRecipient,
        body,
        threadId: existing?.threadId,
        senderName: newSenderName.trim() || existing?.sender || undefined
      });
      if (result.ok) {
        setSearch('');
        setNewBody('');
        setComposingNew(false);
        setPendingFocusTarget({
          phoneNumber: cleanedRecipient,
          name: newSenderName.trim() || existing?.sender || undefined
        });
        setNewRecipientInput('');
        setNewSenderName('');
        onClearDraftRecipient?.();
      } else {
        setNewSendError(result.error || '短信发送失败，请检查蓝牙连接状态');
      }
    } catch (err) {
      setNewSendError(err instanceof Error ? err.message : '发送短信时发生未知错误');
    } finally {
      setNewSending(false);
    }
  };

  const handleOpenNewComposer = () => {
    setComposingNew(true);
    setNewSendError(null);
    setNewRecipientInput('');
    setNewSenderName('');
    setNewBody('');
  };

  const handleCloseNewComposer = () => {
    setComposingNew(false);
    setNewSendError(null);
    onClearDraftRecipient?.();
  };

  // Empty & disconnected onboarding screen matching Windows Phone Link style
  if (!activeDevice?.connected && threads.length === 0 && !composingNew && !draftRecipient) {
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

        <h3 className="text-xl font-semibold text-[#f5f2f0] mb-2">通过蓝牙或局域网连接手机</h3>
        <p className="text-sm text-[#a89f9a] max-w-md leading-relaxed mb-6">
          连接后即可在此查看和直接回复手机短信、提取验证码与一键回拨。请确保已在 Windows 蓝牙中配对手机（iPhone 需开启「共享系统通知」），或使用右上角「Android 局域网」连接。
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
      <div className="w-[276px] border-r border-white/[0.06] flex flex-col bg-[#211e1d] shrink-0">
        <div className="p-3 border-b border-white/[0.05] space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[#dfd8d3]">短信会话</span>
            <button
              onClick={handleOpenNewComposer}
              className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold flex items-center gap-1 transition-colors cursor-pointer ${
                composingNew
                  ? 'bg-[#f08a6c] text-[#1b1817]'
                  : 'bg-[#f08a6c]/15 hover:bg-[#f08a6c]/25 border border-[#f08a6c]/35 text-[#f7a890]'
              }`}
              title="新建一条短信"
            >
              <SquarePen className="w-3 h-3" />
              <span>新短信</span>
            </button>
          </div>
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
            <span>{syncingHistory ? '正在同步历史短信...' : '从手机同步历史短信'}</span>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {filteredThreads.length === 0 ? (
            <div className="py-12 text-center px-4">
              <MessageSquare className="w-7 h-7 text-[#5e5652] mx-auto mb-2" />
              <p className="text-xs text-[#9b928d]">暂无本地短信记录</p>
              <p className="text-[11px] text-[#706864] mt-1">
                手机收到新短信后会自动归档到这里，或点击上方「新短信」直接发送
              </p>
            </div>
          ) : (
            filteredThreads.map((t) => {
              const active = !composingNew && selectedThread?.threadId === t.threadId;
              return (
                <button
                  key={t.threadId}
                  onClick={() => {
                    setComposingNew(false);
                    onClearDraftRecipient?.();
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

      {/* Right Pane: New Message Composer OR Thread Detail + Reply Composer */}
      <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-[#252221]">
        {composingNew ? (
          <div className="flex-1 flex flex-col min-h-0">
            {/* New SMS Header */}
            <div className="px-5 py-3.5 border-b border-white/[0.06] flex items-center justify-between bg-[#221f1e]">
              <div>
                <h3 className="text-sm font-semibold text-[#f5f2f0]">新建短信</h3>
                <p className="text-[11px] text-[#8f8681]">
                  输入手机号或选择已同步联系人，通过蓝牙 MAP 经由手机发送
                </p>
              </div>
              <button
                onClick={handleCloseNewComposer}
                className="px-2.5 py-1.5 rounded-lg bg-white/[0.05] hover:bg-white/10 text-xs text-[#c7bfba] hover:text-white flex items-center gap-1 transition-colors cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                <span>取消</span>
              </button>
            </div>

            {/* Recipient Input & Contact Picker */}
            <div className="px-5 py-3.5 border-b border-white/[0.06] space-y-2.5 bg-[#201d1c]">
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-[#9b928d] shrink-0">收件人：</span>
                <input
                  type="text"
                  value={newRecipientInput}
                  onChange={(e) => {
                    setNewRecipientInput(e.target.value);
                    if (newSenderName) setNewSenderName('');
                    if (newSendError) setNewSendError(null);
                  }}
                  placeholder="输入手机号（如 13800138000）或搜索联系人姓名..."
                  className="flex-1 px-3 py-1.5 rounded-lg bg-[#2c2826] border border-white/[0.08] text-xs text-[#f5f2f0] placeholder-[#7f7671] focus:outline-none focus:border-[#f08a6c]/60"
                />
                {newRecipientInput && (
                  <button
                    onClick={() => {
                      setNewRecipientInput('');
                      setNewSenderName('');
                    }}
                    className="p-1.5 rounded-lg text-[#8a817c] hover:text-white hover:bg-white/[0.06] cursor-pointer"
                    title="清空收件人"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {newSenderName && (
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#f08a6c]/15 border border-[#f08a6c]/35 text-xs text-[#f7a890]">
                    <User className="w-3 h-3" />
                    <span>{newSenderName}</span>
                    <span className="text-[#d6b6ac] font-mono">{newRecipientInput}</span>
                    <button
                      onClick={() => setNewSenderName('')}
                      className="ml-0.5 hover:text-white cursor-pointer"
                      title="取消联系人关联"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </span>
                </div>
              )}
            </div>

            {/* Contacts Quick-Pick List */}
            <div className="flex-1 overflow-y-auto px-5 py-4">
              {pickerContacts.length > 0 ? (
                <div>
                  <div className="text-[11px] font-medium text-[#8a817c] mb-2">
                    从已同步通讯录选择（{pickerContacts.length}）
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {pickerContacts.map((item) => {
                      const picked =
                        newRecipientInput.trim() === item.phone && newSenderName === item.name;
                      return (
                        <button
                          key={item.key}
                          onClick={() => {
                            setNewRecipientInput(item.phone);
                            setNewSenderName(item.name);
                            setNewSendError(null);
                            newBodyInputRef.current?.focus();
                          }}
                          className={`p-2.5 rounded-xl border text-left flex items-center gap-2.5 transition-colors cursor-pointer ${
                            picked
                              ? 'bg-[#f08a6c]/15 border-[#f08a6c]/40'
                              : 'bg-[#1f1c1b] hover:bg-[#2c2725] border-white/[0.06]'
                          }`}
                        >
                          <div className="w-8 h-8 rounded-full bg-[#352b27] text-[#f08a6c] flex items-center justify-center shrink-0">
                            <User className="w-3.5 h-3.5" />
                          </div>
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-[#f5f2f0] truncate">
                              {item.name}
                            </div>
                            <div className="text-[11px] text-[#9b928d] font-mono truncate">
                              {item.phone}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="py-10 text-center">
                  <MessageSquare className="w-8 h-8 text-[#554d49] mx-auto mb-2" />
                  <p className="text-xs text-[#9b928d]">
                    {contacts.length === 0
                      ? '尚未同步通讯录，你可以直接在上方输入目标手机号码'
                      : '未匹配到联系人，可直接输入完整号码发送'}
                  </p>
                </div>
              )}
            </div>

            {/* New SMS Message Box */}
            <div className="p-4 border-t border-white/[0.06] bg-[#1f1c1b] space-y-2.5">
              {newSendError && (
                <div className="px-3 py-2 rounded-lg bg-rose-500/15 border border-rose-500/35 text-xs text-rose-200 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    <span className="truncate">{newSendError}</span>
                  </div>
                  <button
                    onClick={() => setNewSendError(null)}
                    className="text-rose-300 hover:text-white shrink-0 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <div className="flex items-end gap-2.5">
                <textarea
                  ref={newBodyInputRef}
                  rows={2}
                  value={newBody}
                  onChange={(e) => setNewBody(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void handleSendNewSms();
                    }
                  }}
                  placeholder="输入短信内容（Enter 发送，Shift+Enter 换行）..."
                  className="flex-1 resize-none rounded-xl bg-[#2a2624] border border-white/[0.08] px-3.5 py-2.5 text-sm text-[#f5f2f0] placeholder-[#7f7671] focus:outline-none focus:border-[#f08a6c]/60 leading-relaxed"
                />
                <button
                  onClick={() => void handleSendNewSms()}
                  disabled={newSending || !newBody.trim() || !newRecipientInput.trim()}
                  className="h-10 px-4 rounded-xl bg-[#f08a6c] hover:bg-[#f49b80] disabled:opacity-45 disabled:cursor-not-allowed text-[#1b1817] text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
                >
                  {newSending ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  <span>{newSending ? '发送中' : '发送'}</span>
                </button>
              </div>
            </div>
          </div>
        ) : selectedThread ? (
          <>
            {/* Thread Header */}
            <div className="px-5 py-3.5 border-b border-white/[0.06] flex items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h3 className="text-sm font-semibold text-[#f5f2f0] truncate">
                    {selectedThread.sender}
                  </h3>
                  {resolvedThreadPhone && resolvedThreadPhone !== selectedThread.sender && (
                    <span className="px-2 py-0.5 rounded-md bg-white/[0.05] text-[11px] font-mono text-[#b5aca7] shrink-0">
                      {resolvedThreadPhone}
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-[#8f8681]">
                  共 {selectedThread.messages.length} 条本地归档短信 · 支持蓝牙/局域网实时同步与 MAP 直接回复
                </p>
              </div>

              {effectiveReplyRecipient && (
                <button
                  onClick={() => void handleDialFromThread()}
                  disabled={dialingThread}
                  className="px-3 py-1.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-50 border border-emerald-500/30 text-emerald-300 text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
                  title={`通过蓝牙 HFP 拨打 ${effectiveReplyRecipient}`}
                >
                  {dialingThread ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Phone className="w-3.5 h-3.5" />
                  )}
                  <span>{dialingThread ? '拨号中...' : '拨打电话'}</span>
                </button>
              )}
            </div>

            {dialError && (
              <div className="mx-5 mt-3 px-3 py-2 rounded-lg bg-rose-500/15 border border-rose-500/35 text-xs text-rose-200 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                  <span className="truncate">{dialError}</span>
                </div>
                <button
                  onClick={() => setDialError(null)}
                  className="text-rose-300 hover:text-white shrink-0 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            {/* Message List */}
            <div ref={messagesListRef} className="flex-1 min-h-0 overflow-y-auto p-5 flex flex-col gap-3.5">
              {selectedThread.messages.map((m) => {
                const isOutgoing = m.direction === 'outgoing';
                const isRetryingThis = retryingMsgId === m.id;
                return (
                  <div
                    key={m.id}
                    className={`flex flex-col shrink-0 ${isOutgoing ? 'items-end' : 'items-start'}`}
                  >
                    <div className="max-w-[78%]">
                      <div
                        className={
                          isOutgoing
                            ? 'rounded-2xl rounded-tr-sm bg-[#f08a6c]/20 border border-[#663f35] px-4 py-3 text-[14px] leading-[24px] text-[#fff5f2] whitespace-pre-wrap break-words [overflow-wrap:anywhere] select-text'
                            : 'rounded-2xl rounded-tl-sm bg-[#322d2b] border border-[#433d3a] px-4 py-3 text-[14px] leading-[24px] text-[#f2eeec] whitespace-pre-wrap break-words [overflow-wrap:anywhere] select-text'
                        }
                      >
                        {m.body}
                      </div>

                      <div
                        className={`mt-1.5 flex flex-wrap items-center gap-2.5 px-1 ${
                          isOutgoing ? 'justify-end' : 'justify-start'
                        }`}
                      >
                        <span className="text-[11px] text-[#807772]">
                          {new Date(m.timestamp).toLocaleString('zh-CN', {
                            month: 'numeric',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit'
                          })}
                        </span>

                        {isOutgoing && m.status === 'sending' && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-[#f7a890]">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            <span>发送中...</span>
                          </span>
                        )}

                        {isOutgoing && (!m.status || m.status === 'sent') && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-emerald-400/90">
                            <Check className="w-3 h-3" />
                            <span>已发送</span>
                          </span>
                        )}

                        {isOutgoing && m.status === 'failed' && (
                          <div className="inline-flex items-center gap-2">
                            <span className="inline-flex items-center gap-1 text-[11px] text-rose-400">
                              <AlertCircle className="w-3 h-3" />
                              <span>发送失败</span>
                            </span>
                            <button
                              onClick={() => void handleRetryMessage(m)}
                              disabled={sending || retryingMsgId !== null}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-500/15 hover:bg-rose-500/25 disabled:opacity-50 border border-rose-400/35 text-rose-300 text-[11px] font-medium transition-colors cursor-pointer"
                            >
                              {isRetryingThis ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <RotateCcw className="w-3 h-3" />
                              )}
                              <span>{isRetryingThis ? '重试中...' : '重试'}</span>
                            </button>
                          </div>
                        )}

                        {!isOutgoing && m.extractedOtp && (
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
                  </div>
                );
              })}
            </div>

            {/* Reply Composer */}
            <div className="p-4 border-t border-white/[0.06] bg-[#1f1c1b] space-y-2.5">
              {/* Resolved or Editable Recipient Row */}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                {resolvedThreadPhone && !editingRecipient ? (
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="text-[#8f8681]">发送至</span>
                    <span className="px-2 py-0.5 rounded-md bg-white/[0.06] text-[#dfd8d3] font-mono text-[11px]">
                      {resolvedThreadPhone}
                    </span>
                    <button
                      onClick={() => {
                        setOverrideRecipient(resolvedThreadPhone);
                        setEditingRecipient(true);
                      }}
                      className="text-[11px] text-[#9b928d] hover:text-[#f08a6c] transition-colors cursor-pointer"
                    >
                      更改号码
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 flex-1 min-w-0">
                    <span className="text-[#f08a6c] shrink-0 text-[11px] font-medium">
                      {resolvedThreadPhone ? '目标号码：' : '未识别到号码，请填写：'}
                    </span>
                    <input
                      type="tel"
                      value={overrideRecipient}
                      onChange={(e) => {
                        setOverrideRecipient(e.target.value);
                        if (sendError) setSendError(null);
                      }}
                      placeholder="输入收件人号码（如 10086 或手机号）"
                      className="flex-1 max-w-xs px-2.5 py-1 rounded-lg bg-[#2a2624] border border-white/[0.08] text-xs font-mono text-[#f5f2f0] placeholder-[#78706b] focus:outline-none focus:border-[#f08a6c]/60"
                    />
                    {resolvedThreadPhone && (
                      <button
                        onClick={() => {
                          setEditingRecipient(false);
                          setOverrideRecipient('');
                        }}
                        className="text-[11px] text-[#9b928d] hover:text-white cursor-pointer shrink-0"
                      >
                        还原
                      </button>
                    )}
                  </div>
                )}

                <span className="text-[10px] text-[#78706b] hidden sm:inline">
                  Enter 发送 · Shift+Enter 换行
                </span>
              </div>

              {sendError && (
                <div className="px-3 py-2 rounded-lg bg-rose-500/15 border border-rose-500/35 text-xs text-rose-200 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <AlertCircle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                    <span className="truncate">{sendError}</span>
                  </div>
                  <button
                    onClick={() => setSendError(null)}
                    className="text-rose-300 hover:text-white shrink-0 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              <div className="flex items-end gap-2.5">
                <textarea
                  ref={replyInputRef}
                  rows={2}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void handleSendReply();
                    }
                  }}
                  placeholder={
                    effectiveReplyRecipient
                      ? `回复 ${selectedThread.sender}...`
                      : '请先在上方填写收件人手机号码，再输入回复内容...'
                  }
                  className="flex-1 resize-none rounded-xl bg-[#2a2624] border border-white/[0.08] px-3.5 py-2.5 text-sm text-[#f5f2f0] placeholder-[#7f7671] focus:outline-none focus:border-[#f08a6c]/60 leading-relaxed"
                />
                <button
                  onClick={() => void handleSendReply()}
                  disabled={sending || !replyText.trim() || !effectiveReplyRecipient.trim()}
                  className="h-10 px-4 rounded-xl bg-[#f08a6c] hover:bg-[#f49b80] disabled:opacity-45 disabled:cursor-not-allowed text-[#1b1817] text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
                >
                  {sending ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Send className="w-3.5 h-3.5" />
                  )}
                  <span>{sending ? '发送中' : '发送'}</span>
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-center px-6">
            <MessageSquare className="w-10 h-10 text-[#554d49] mb-3" />
            <p className="text-sm text-[#a89f9a]">选择左侧会话查看短信详情，或直接发起新短信</p>
            <p className="text-xs text-[#756d69] mt-1 mb-4">
              收到包含验证码的短信时会自动高亮并提供一键复制按钮
            </p>
            <button
              onClick={handleOpenNewComposer}
              className="px-4 py-2 rounded-lg bg-[#f08a6c] hover:bg-[#f49b80] text-[#1b1817] text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              <SquarePen className="w-3.5 h-3.5" />
              <span>发送新短信</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
