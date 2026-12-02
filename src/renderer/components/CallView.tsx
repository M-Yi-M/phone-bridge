import React, { useMemo, useState } from 'react';
import {
  Copy,
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOff,
  RefreshCw,
  Search,
  User,
  Users
} from 'lucide-react';
import { CallRecord, ContactItem } from '../../shared/types';

interface CallViewProps {
  callHistory: CallRecord[];
  contacts: ContactItem[];
  activeCall: CallRecord | null;
  syncingHistory: boolean;
  onRespondCall: (uid: number, action: 'positive' | 'negative') => void;
  onSyncHistory: () => void;
  onCopyText: (text: string) => void;
}

function statusLabel(status: CallRecord['status']): { text: string; color: string } {
  switch (status) {
    case 'ringing':
      return { text: '正在响铃...', color: 'text-[#f08a6c]' };
    case 'answered':
      return { text: '已接听', color: 'text-emerald-400' };
    case 'declined':
      return { text: '已拒接', color: 'text-rose-400' };
    case 'missed':
      return { text: '未接来电', color: 'text-amber-400' };
    default:
      return { text: '通话记录', color: 'text-[#a39a95]' };
  }
}

export const CallView: React.FC<CallViewProps> = ({
  callHistory,
  contacts,
  activeCall,
  syncingHistory,
  onRespondCall,
  onSyncHistory,
  onCopyText
}) => {
  const [subTab, setSubTab] = useState<'history' | 'contacts'>('history');
  const [query, setQuery] = useState('');

  const filteredContacts = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return contacts;
    return contacts.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.phones.some((p) => p.toLowerCase().includes(q))
    );
  }, [contacts, query]);

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#252221] p-6 overflow-y-auto">
      <div className="max-w-3xl w-full mx-auto space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-[#f5f2f0]">呼叫与通讯录</h2>
            <p className="text-xs text-[#9b928d] mt-0.5">
              通过蓝牙 PBAP 自动同步 iPhone 通讯录与历史通话，来电时支持电脑端接听/拒接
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
        <div className="flex items-center justify-between gap-3">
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

        {activeCall && activeCall.status === 'ringing' && (
          <div className="rounded-2xl bg-gradient-to-r from-[#3b2923] to-[#2c2422] border border-[#f08a6c]/40 p-5 flex items-center justify-between shadow-lg">
            <div className="flex items-center gap-4">
              <div className="w-12 h-12 rounded-full bg-[#f08a6c]/20 text-[#f08a6c] flex items-center justify-center animate-pulse">
                <PhoneIncoming className="w-6 h-6" />
              </div>
              <div>
                <div className="text-base font-semibold text-white">{activeCall.caller}</div>
                <div className="text-xs text-[#d6c9c2]">
                  {activeCall.subtitle || 'iPhone 正在响铃...'}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2.5">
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

        {subTab === 'history' ? (
          callHistory.length === 0 ? (
            <div className="rounded-2xl bg-[#1f1c1b] border border-white/[0.06] py-16 text-center">
              <Phone className="w-9 h-9 text-[#5a524e] mx-auto mb-3" />
              <p className="text-sm text-[#a89f9a]">暂无通话记录</p>
              <p className="text-xs text-[#736b67] mt-1">
                请在 iPhone 蓝牙详情中开启「同步通讯录」，再点击右上角「同步通讯录与通话」
              </p>
            </div>
          ) : (
            <div className="rounded-2xl bg-[#1f1c1b] border border-white/[0.06] divide-y divide-white/[0.05]">
              {callHistory.map((item) => {
                const badge = statusLabel(item.status);
                const Icon =
                  item.status === 'missed'
                    ? PhoneMissed
                    : item.status === 'declined'
                      ? PhoneOff
                      : PhoneIncoming;
                return (
                  <div
                    key={item.id}
                    className="px-4 py-3.5 flex items-center justify-between hover:bg-white/[0.02] transition-colors"
                  >
                    <div className="flex items-center gap-3.5">
                      <div className="w-9 h-9 rounded-full bg-[#2c2725] flex items-center justify-center text-[#d2c9c4]">
                        <Icon className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-sm font-medium text-[#f5f2f0]">{item.caller}</div>
                        <div className="text-xs text-[#8f8681] flex items-center gap-2">
                          <span className={badge.color}>{badge.text}</span>
                          {item.subtitle && <span>· {item.subtitle}</span>}
                          {item.durationSec > 0 && <span>· {item.durationSec}秒</span>}
                        </div>
                      </div>
                    </div>
                    <div className="text-xs text-[#857c77]">
                      {new Date(item.startedAt).toLocaleString('zh-CN', {
                        month: 'numeric',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit'
                      })}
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
              确认 iPhone「设置 → 蓝牙 → 本机电脑 ⓘ」已开启「同步通讯录」，再点「同步通讯录与通话」
            </p>
          </div>
        ) : (
          <div className="rounded-2xl bg-[#1f1c1b] border border-white/[0.06] divide-y divide-white/[0.05]">
            {filteredContacts.map((c) => (
              <div
                key={c.id}
                className="px-4 py-3 flex items-center justify-between hover:bg-white/[0.02] transition-colors"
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
                {c.phones[0] && (
                  <button
                    onClick={() => onCopyText(c.phones[0])}
                    className="px-2.5 py-1 rounded-md bg-white/[0.05] hover:bg-white/10 text-[11px] text-[#c7bfba] flex items-center gap-1 cursor-pointer shrink-0"
                    title="复制号码"
                  >
                    <Copy className="w-3 h-3" />
                    <span>复制号码</span>
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
