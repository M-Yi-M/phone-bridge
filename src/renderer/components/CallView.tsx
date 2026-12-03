import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Check,
  Copy,
  Delete,
  Grid3x3,
  Loader2,
  MessageSquare,
  Phone,
  PhoneCall,
  PhoneIncoming,
  PhoneMissed,
  PhoneOff,
  PhoneOutgoing,
  RefreshCw,
  Search,
  User,
  Users,
  X
} from 'lucide-react';
import { ActionResult, CallRecord, ContactItem } from '../../shared/types';

interface CallViewProps {
  callHistory: CallRecord[];
  contacts: ContactItem[];
  activeCall: CallRecord | null;
  syncingHistory: boolean;
  onRespondCall: (uid: number, action: 'positive' | 'negative') => void;
  onDialCall: (phoneNumber: string, callerName?: string) => Promise<ActionResult>;
  onHangupCall: () => Promise<ActionResult>;
  onStartSmsTo: (phoneNumber: string, name?: string) => void;
  onSyncHistory: () => void;
  onCopyText: (text: string) => void;
}

const DIALPAD_KEYS: Array<{ digit: string; sub?: string; alt?: string; disabled?: boolean }> = [
  { digit: '1', sub: ' ' },
  { digit: '2', sub: 'ABC' },
  { digit: '3', sub: 'DEF' },
  { digit: '4', sub: 'GHI' },
  { digit: '5', sub: 'JKL' },
  { digit: '6', sub: 'MNO' },
  { digit: '7', sub: 'PQRS' },
  { digit: '8', sub: 'TUV' },
  { digit: '9', sub: 'WXYZ' },
  { digit: '*', disabled: true },
  { digit: '0', sub: '+', alt: '+' },
  { digit: '#', disabled: true }
];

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

function resolveCallPhone(item: CallRecord, contacts: ContactItem[]): string | null {
  const direct = cleanDialablePhone(item.phoneNumber);
  if (direct) return direct;

  const callerNum = cleanDialablePhone(item.caller);
  if (callerNum) return callerNum;

  const callerLower = item.caller.trim().toLowerCase();
  if (callerLower) {
    const matched = contacts.find(
      (c) => c.name.trim().toLowerCase() === callerLower && c.phones.length > 0
    );
    if (matched) {
      for (const p of matched.phones) {
        const cleaned = cleanDialablePhone(p);
        if (cleaned) return cleaned;
      }
    }
  }
  return null;
}

function statusLabel(
  status: CallRecord['status'],
  direction?: CallRecord['direction']
): { text: string; color: string } {
  switch (status) {
    case 'ringing':
      return { text: '正在响铃...', color: 'text-[#f08a6c]' };
    case 'dialing':
      return { text: '外呼中', color: 'text-emerald-400' };
    case 'answered':
      return { text: '通话中', color: 'text-emerald-400' };
    case 'declined':
      return { text: '已拒接', color: 'text-rose-400' };
    case 'missed':
      return { text: '未接来电', color: 'text-amber-400' };
    default:
      return direction === 'outgoing'
        ? { text: '已拨出', color: 'text-[#a39a95]' }
        : { text: '通话记录', color: 'text-[#a39a95]' };
  }
}

export const CallView: React.FC<CallViewProps> = ({
  callHistory,
  contacts,
  activeCall,
  syncingHistory,
  onRespondCall,
  onDialCall,
  onHangupCall,
  onStartSmsTo,
  onSyncHistory,
  onCopyText
}) => {
  const [subTab, setSubTab] = useState<'history' | 'contacts' | 'dialpad'>('history');
  const [query, setQuery] = useState('');
  const [dialNumber, setDialNumber] = useState('');
  const [dialingTarget, setDialingTarget] = useState<string | null>(null);
  const [hangingUp, setHangingUp] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [copiedContactId, setCopiedContactId] = useState<string | null>(null);

  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current);
      }
    };
  }, []);

  const filteredContacts = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.phones.some((p) => p.toLowerCase().includes(q))
    );
  }, [contacts, query]);

  // Quick matching contacts as user types on the dialpad
  const dialMatches = useMemo(() => {
    const digits = dialNumber.replace(/\D/g, '');
    if (digits.length < 2) return [];
    const results: Array<{ key: string; name: string; phone: string; exact: boolean }> = [];
    for (const c of contacts) {
      for (const phone of c.phones) {
        const phoneDigits = phone.replace(/\D/g, '');
        if (!phoneDigits) continue;
        if (phoneDigits.includes(digits)) {
          const exact =
            phoneDigits === digits ||
            (phoneDigits.length >= 11 && digits.length >= 11 && phoneDigits.slice(-11) === digits.slice(-11));
          results.push({ key: `${c.id}-${phone}`, name: c.name, phone, exact });
          if (results.length >= 4) return results;
        }
      }
    }
    return results;
  }, [contacts, dialNumber]);

  const exactDialMatch = useMemo(
    () => dialMatches.find((m) => m.exact) ?? null,
    [dialMatches]
  );

  const handleDial = async (phoneNumber: string, callerName?: string) => {
    const trimmed = phoneNumber.trim();
    if (!trimmed || dialingTarget !== null) return;
    setDialingTarget(trimmed);
    setActionError(null);
    try {
      const result = await onDialCall(trimmed, callerName);
      if (!result.ok) {
        setActionError(result.error || '发起拨号失败，请确认 iPhone 经典蓝牙 HFP 已连接');
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '发起拨号时发生未知错误');
    } finally {
      setDialingTarget(null);
    }
  };

  const handleHangup = async () => {
    if (hangingUp) return;
    setHangingUp(true);
    setActionError(null);
    try {
      const result = await onHangupCall();
      if (!result.ok) {
        setActionError(result.error || '挂断失败，请检查 HFP 蓝牙通道状态');
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : '挂断通话时发生未知错误');
    } finally {
      setHangingUp(false);
    }
  };

  const handleCopyContactPhone = (contactId: string, phone: string) => {
    onCopyText(phone);
    setCopiedContactId(contactId);
    if (copiedTimerRef.current) {
      clearTimeout(copiedTimerRef.current);
    }
    copiedTimerRef.current = setTimeout(() => {
      setCopiedContactId((prev) => (prev === contactId ? null : prev));
    }, 2000);
  };

  const appendDialChar = (char: string) => {
    setDialNumber((prev) => {
      if (char === '+') {
        if (prev.startsWith('+') || prev.length >= 24) return prev;
        return `+${prev}`;
      }
      return prev.length < 24 ? prev + char : prev;
    });
    if (actionError) setActionError(null);
  };

  const backspaceDial = () => {
    setDialNumber((prev) => prev.slice(0, -1));
  };

  const isLiveOutgoingOrAnswered =
    activeCall && (activeCall.status === 'dialing' || activeCall.status === 'answered');

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#252221] p-6 overflow-y-auto">
      <div className="max-w-3xl w-full mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-[#f5f2f0]">呼叫与通讯录</h2>
            <p className="text-xs text-[#9b928d] mt-0.5">
              通过蓝牙 PBAP 同步通讯录与通话记录，支持 HFP 电脑端拨号、一键回拨与接听挂断
            </p>
          </div>

          <button
            onClick={onSyncHistory}
            disabled={syncingHistory}
            className="px-3.5 py-2 rounded-lg bg-[#332e2c] hover:bg-[#3f3937] disabled:opacity-60 text-xs font-medium text-[#f5f2f0] flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncingHistory ? 'animate-spin text-[#f08a6c]' : ''}`} />
            <span>{syncingHistory ? '正在从手机同步...' : '同步通讯录与通话'}</span>
          </button>
        </div>

        {/* Sub-tab Switcher */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-xl bg-[#1c1918] p-1 border border-white/[0.06]">
            <button
              onClick={() => setSubTab('history')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                subTab === 'history'
                  ? 'bg-[#352f2d] text-[#f5f2f0]'
                  : 'text-[#9b928d] hover:text-white'
              }`}
            >
              <Phone className="w-3.5 h-3.5" />
              <span>最近通话 ({callHistory.length})</span>
            </button>
            <button
              onClick={() => setSubTab('contacts')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                subTab === 'contacts'
                  ? 'bg-[#352f2d] text-[#f5f2f0]'
                  : 'text-[#9b928d] hover:text-white'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>通讯录联系人 ({contacts.length})</span>
            </button>
            <button
              onClick={() => setSubTab('dialpad')}
              className={`px-3.5 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                subTab === 'dialpad'
                  ? 'bg-[#352f2d] text-[#f5f2f0]'
                  : 'text-[#9b928d] hover:text-white'
              }`}
            >
              <Grid3x3 className="w-3.5 h-3.5" />
              <span>拨号盘</span>
            </button>
          </div>

          {subTab === 'contacts' && (
            <div className="relative w-60">
              <Search className="w-3.5 h-3.5 text-[#8a817c] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索姓名或手机号..."
                className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[#1c1918] border border-white/[0.06] text-xs text-[#f5f2f0] placeholder-[#827974] focus:outline-none focus:border-[#f08a6c]/60"
              />
            </div>
          )}
        </div>

        {/* Inline Action Error Toast */}
        {actionError && (
          <div className="px-4 py-2.5 rounded-xl bg-rose-500/15 border border-rose-500/35 text-xs text-rose-200 flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />
              <span className="break-words">{actionError}</span>
            </div>
            <button
              onClick={() => setActionError(null)}
              className="text-rose-300 hover:text-white shrink-0 cursor-pointer"
              title="关闭提示"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Incoming Ringing Banner */}
        {activeCall && activeCall.status === 'ringing' && (
          <div className="rounded-2xl bg-gradient-to-r from-[#3b2923] to-[#2c2422] border border-[#f08a6c]/40 p-5 flex items-center justify-between gap-4 shadow-lg">
            <div className="flex items-center gap-4 min-w-0">
              <div className="w-12 h-12 rounded-full bg-[#f08a6c]/20 text-[#f08a6c] flex items-center justify-center animate-pulse shrink-0">
                <PhoneIncoming className="w-6 h-6" />
              </div>
              <div className="min-w-0">
                <div className="text-base font-semibold text-white truncate">{activeCall.caller}</div>
                <div className="text-xs text-[#d6c9c2] truncate">
                  {activeCall.subtitle || '手机正在响铃...'}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2.5 shrink-0">
              <button
                onClick={() => onRespondCall(activeCall.uid, 'negative')}
                className="px-4 py-2 rounded-xl bg-rose-600/90 hover:bg-rose-500 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <PhoneOff className="w-3.5 h-3.5" />
                <span>拒接</span>
              </button>
              <button
                onClick={() => onRespondCall(activeCall.uid, 'positive')}
                className="px-4 py-2 rounded-xl bg-emerald-600/90 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <Phone className="w-3.5 h-3.5" />
                <span>接听</span>
              </button>
            </div>
          </div>
        )}

        {/* Active Outgoing / In-Call Banner */}
        {isLiveOutgoingOrAnswered && (
          <div className="rounded-2xl bg-gradient-to-r from-[#1f3329] via-[#232b26] to-[#272322] border border-emerald-500/35 p-5 flex items-center justify-between gap-4 shadow-lg">
            <div className="flex items-center gap-4 min-w-0">
              <div className="w-12 h-12 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center animate-pulse shrink-0">
                {activeCall.status === 'dialing' ? (
                  <PhoneOutgoing className="w-6 h-6" />
                ) : (
                  <PhoneCall className="w-6 h-6" />
                )}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-base font-semibold text-white truncate">
                    {activeCall.caller}
                  </span>
                  {activeCall.phoneNumber && activeCall.phoneNumber !== activeCall.caller && (
                    <span className="text-xs font-mono text-emerald-200/80 shrink-0">
                      {activeCall.phoneNumber}
                    </span>
                  )}
                </div>
                <div className="text-xs text-emerald-300/90 mt-0.5 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-ping" />
                  <span>
                    {activeCall.status === 'dialing' ? '正在通过 HFP 拨号...' : '通话中'}
                  </span>
                  {activeCall.subtitle && (
                    <span className="text-[#b5aca7]">· {activeCall.subtitle}</span>
                  )}
                </div>
              </div>
            </div>

            <button
              onClick={() => void handleHangup()}
              disabled={hangingUp}
              className="px-4 py-2 rounded-xl bg-rose-600/90 hover:bg-rose-500 disabled:opacity-60 text-white text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
            >
              {hangingUp ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <PhoneOff className="w-3.5 h-3.5" />
              )}
              <span>{hangingUp ? '正在挂断...' : '挂断'}</span>
            </button>
          </div>
        )}

        {/* Tab Content */}
        {subTab === 'dialpad' ? (
          <div className="rounded-2xl bg-[#1f1c1b] border border-white/[0.06] p-6 max-w-md mx-auto space-y-5">
            {/* Editable Number Display */}
            <div className="space-y-2">
              <div className="flex items-center gap-2 rounded-xl bg-[#2a2624] border border-white/[0.08] px-3 py-2 focus-within:border-[#f08a6c]/60">
                <input
                  type="tel"
                  value={dialNumber}
                  onChange={(e) => {
                    const cleaned = e.target.value
                      .replace(/[^+\d\s\-()]/g, '')
                      .replace(/(?!^)\+/g, '')
                      .slice(0, 24);
                    setDialNumber(cleaned);
                    if (actionError) setActionError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && dialNumber.trim() && dialingTarget === null) {
                      e.preventDefault();
                      void handleDial(dialNumber, exactDialMatch?.name);
                    }
                  }}
                  placeholder="输入电话号码..."
                  className="flex-1 min-w-0 bg-transparent text-xl font-mono tracking-wider text-[#f5f2f0] placeholder-[#6f6763] focus:outline-none text-center"
                />
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => appendDialChar('+')}
                    className="w-7 h-7 rounded-lg bg-white/[0.05] hover:bg-white/10 text-xs font-mono font-semibold text-[#c7bfba] hover:text-white flex items-center justify-center transition-colors cursor-pointer"
                    title="插入国际区号 +"
                  >
                    +
                  </button>
                  <button
                    type="button"
                    onClick={backspaceDial}
                    disabled={!dialNumber}
                    className="w-7 h-7 rounded-lg bg-white/[0.05] hover:bg-white/10 disabled:opacity-35 text-[#c7bfba] hover:text-white flex items-center justify-center transition-colors cursor-pointer"
                    title="退格"
                  >
                    <Delete className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDialNumber('')}
                    disabled={!dialNumber}
                    className="w-7 h-7 rounded-lg bg-white/[0.05] hover:bg-white/10 disabled:opacity-35 text-[#c7bfba] hover:text-white flex items-center justify-center transition-colors cursor-pointer"
                    title="清空"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* Matching Contacts Preview */}
              {dialMatches.length > 0 && (
                <div className="flex flex-wrap items-center justify-center gap-1.5 pt-0.5">
                  {dialMatches.map((m) => (
                    <button
                      key={m.key}
                      type="button"
                      onClick={() => setDialNumber(m.phone)}
                      className={`px-2.5 py-1 rounded-full text-[11px] flex items-center gap-1.5 border transition-colors cursor-pointer ${
                        m.exact
                          ? 'bg-[#f08a6c]/20 border-[#f08a6c]/40 text-[#f9b59f]'
                          : 'bg-white/[0.04] hover:bg-white/[0.08] border-white/[0.08] text-[#c7bfba]'
                      }`}
                    >
                      <User className="w-3 h-3 text-[#f08a6c]" />
                      <span className="font-medium">{m.name}</span>
                      <span className="font-mono text-[#9b928d]">{m.phone}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* 3x4 Numeric Keypad */}
            <div className="grid grid-cols-3 gap-2.5">
              {DIALPAD_KEYS.map((k) => (
                <button
                  key={k.digit}
                  type="button"
                  disabled={k.disabled}
                  onClick={(e) => {
                    if (k.disabled) return;
                    appendDialChar(e.shiftKey && k.alt ? k.alt : k.digit);
                  }}
                  onContextMenu={(e) => {
                    if (!k.disabled && k.alt) {
                      e.preventDefault();
                      appendDialChar(k.alt);
                    }
                  }}
                  title={
                    k.disabled
                      ? '出于安全限制，暂不支持 * / # 运营商功能码'
                      : k.alt
                        ? '点击输入 0，Shift+点击或右键在开头插入 +'
                        : undefined
                  }
                  className="h-14 rounded-xl bg-[#2a2624] hover:bg-[#35302d] active:scale-[0.98] disabled:opacity-35 disabled:cursor-not-allowed disabled:hover:bg-[#2a2624] disabled:active:scale-100 border border-white/[0.06] flex flex-col items-center justify-center transition-all cursor-pointer select-none"
                >
                  <span className="text-lg font-semibold text-[#f5f2f0] leading-none">
                    {k.digit}
                  </span>
                  {k.sub && (
                    <span className="text-[10px] tracking-widest text-[#8f8681] mt-1 leading-none">
                      {k.sub}
                    </span>
                  )}
                </button>
              ))}
            </div>

            {/* Dial & Quick SMS Actions */}
            <div className="flex items-center gap-2.5 pt-1">
              <button
                type="button"
                onClick={() => void handleDial(dialNumber, exactDialMatch?.name)}
                disabled={!dialNumber.trim() || dialingTarget !== null}
                className="flex-1 py-3 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-45 disabled:cursor-not-allowed text-white text-sm font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer shadow-md"
              >
                {dialingTarget !== null ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <PhoneCall className="w-4 h-4" />
                )}
                <span>{dialingTarget !== null ? '正在发起拨号...' : '发起拨号'}</span>
              </button>

              {dialNumber.trim() && (
                <button
                  type="button"
                  onClick={() => onStartSmsTo(dialNumber.trim(), exactDialMatch?.name)}
                  className="px-4 py-3 rounded-xl bg-[#f08a6c]/15 hover:bg-[#f08a6c]/25 border border-[#f08a6c]/35 text-[#f7a890] text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
                  title="向该号码发送短信"
                >
                  <MessageSquare className="w-4 h-4" />
                  <span>发短信</span>
                </button>
              )}
            </div>

            <p className="text-[11px] text-center text-[#7d7570]">
              通过经典蓝牙 HFP 免提通道指令手机拨号，接通后可在手机或电脑蓝牙音频继续通话
            </p>
          </div>
        ) : subTab === 'history' ? (
          callHistory.length === 0 ? (
            <div className="rounded-2xl bg-[#1f1c1b] border border-white/[0.06] py-16 text-center">
              <Phone className="w-9 h-9 text-[#5a524e] mx-auto mb-3" />
              <p className="text-sm text-[#a89f9a]">暂无通话记录</p>
              <p className="text-xs text-[#736b67] mt-1">
                请在手机蓝牙详情中开启通讯录同步（iPhone 需开启「同步通讯录」），再点击右上角「同步通讯录与通话」
              </p>
            </div>
          ) : (
            <div className="rounded-2xl bg-[#1f1c1b] border border-white/[0.06] divide-y divide-white/[0.05]">
              {callHistory.map((item) => {
                const badge = statusLabel(item.status, item.direction);
                const isOutgoing = item.status === 'dialing' || item.direction === 'outgoing';
                const Icon = isOutgoing
                  ? PhoneOutgoing
                  : item.status === 'missed'
                    ? PhoneMissed
                    : item.status === 'declined'
                      ? PhoneOff
                      : PhoneIncoming;
                const callbackNumber = resolveCallPhone(item, contacts);
                const isDialingThis = callbackNumber !== null && dialingTarget === callbackNumber;

                return (
                  <div
                    key={item.id}
                    className="px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-white/[0.02] transition-colors"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div
                        className={`w-9 h-9 rounded-full flex items-center justify-center shrink-0 ${
                          item.status === 'dialing'
                            ? 'bg-emerald-500/20 text-emerald-400'
                            : isOutgoing
                              ? 'bg-[#2c2725] text-emerald-300/90'
                              : 'bg-[#2c2725] text-[#d2c9c4]'
                        }`}
                      >
                        <Icon className="w-4 h-4" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium text-[#f5f2f0] truncate">
                            {item.caller}
                          </span>
                          {item.phoneNumber && item.phoneNumber !== item.caller && (
                            <span className="text-[11px] font-mono text-[#8f8681] truncate">
                              {item.phoneNumber}
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-[#8f8681] flex flex-wrap items-center gap-2">
                          <span className={badge.color}>{badge.text}</span>
                          {item.subtitle && <span>· {item.subtitle}</span>}
                          {item.durationSec > 0 && <span>· {item.durationSec}秒</span>}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      <span className="text-xs text-[#857c77]">
                        {new Date(item.startedAt).toLocaleString('zh-CN', {
                          month: 'numeric',
                          day: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit'
                        })}
                      </span>

                      {callbackNumber && (
                        <button
                          onClick={() => void handleDial(callbackNumber, item.caller)}
                          disabled={dialingTarget !== null}
                          className="px-2.5 py-1 rounded-md bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-45 border border-emerald-500/30 text-[11px] font-medium text-emerald-300 flex items-center gap-1 transition-colors cursor-pointer"
                          title={`回拨 ${callbackNumber}`}
                        >
                          {isDialingThis ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <PhoneOutgoing className="w-3 h-3" />
                          )}
                          <span>回拨</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : filteredContacts.length === 0 ? (
          <div className="rounded-2xl bg-[#1f1c1b] border border-white/[0.06] py-16 text-center">
            <Users className="w-9 h-9 text-[#5a524e] mx-auto mb-3" />
            <p className="text-sm text-[#a89f9a]">
              {contacts.length === 0 ? '尚未同步通讯录联系人' : '没有匹配的联系人'}
            </p>
            <p className="text-xs text-[#736b67] mt-1">
              确认手机蓝牙已开启通讯录同步权限（iPhone 需开启「同步通讯录」），再点「同步通讯录与通话」
            </p>
          </div>
        ) : (
          <div className="rounded-2xl bg-[#1f1c1b] border border-white/[0.06] divide-y divide-white/[0.05]">
            {filteredContacts.map((c) => {
              const primaryPhone = c.phones[0];
              const isDialingThis = primaryPhone !== undefined && dialingTarget === primaryPhone;
              return (
                <div
                  key={c.id}
                  className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-white/[0.02] transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-full bg-[#352b27] text-[#f08a6c] flex items-center justify-center shrink-0">
                      <User className="w-4 h-4" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-[#f5f2f0] truncate">{c.name}</div>
                      <div className="text-xs text-[#9b928d] truncate select-text">
                        {c.phones.join(' · ') || '无号码'}
                      </div>
                    </div>
                  </div>

                  {primaryPhone && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        onClick={() => void handleDial(primaryPhone, c.name)}
                        disabled={dialingTarget !== null}
                        className="px-2.5 py-1 rounded-md bg-emerald-500/15 hover:bg-emerald-500/25 disabled:opacity-45 border border-emerald-500/30 text-[11px] font-medium text-emerald-300 flex items-center gap-1 transition-colors cursor-pointer"
                        title={`拨打 ${primaryPhone}`}
                      >
                        {isDialingThis ? (
                          <Loader2 className="w-3 h-3 animate-spin" />
                        ) : (
                          <Phone className="w-3 h-3" />
                        )}
                        <span>拨号</span>
                      </button>

                      <button
                        onClick={() => onStartSmsTo(primaryPhone, c.name)}
                        className="px-2.5 py-1 rounded-md bg-[#f08a6c]/15 hover:bg-[#f08a6c]/25 border border-[#f08a6c]/30 text-[11px] font-medium text-[#f7a890] flex items-center gap-1 transition-colors cursor-pointer"
                        title={`向 ${c.name} 发送短信`}
                      >
                        <MessageSquare className="w-3 h-3" />
                        <span>发短信</span>
                      </button>

                      <button
                        onClick={() => handleCopyContactPhone(c.id, primaryPhone)}
                        className="px-2.5 py-1 rounded-md bg-white/[0.05] hover:bg-white/10 text-[11px] text-[#c7bfba] flex items-center gap-1 transition-colors cursor-pointer"
                        title="复制号码"
                      >
                        {copiedContactId === c.id ? (
                          <>
                            <Check className="w-3 h-3 text-emerald-400" />
                            <span>已复制</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            <span>复制号码</span>
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
