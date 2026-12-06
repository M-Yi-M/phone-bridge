import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCheck,
  ClipboardCheck,
  Copy,
  Inbox,
  Mail,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2
} from 'lucide-react';
import {
  EmailAccountInput,
  EmailAccountPublic,
  EmailMessage
} from '../../shared/types';
import { EmailAccountModal } from './EmailAccountModal';

interface EmailViewProps {
  accounts: EmailAccountPublic[];
  messages: EmailMessage[];
  syncing: boolean;
  autoCopyEmailOtp: boolean;
  selectedEmailId: string | null;
  onSelectEmail: (id: string | null) => void;
  onAddAccount: (
    input: EmailAccountInput
  ) => Promise<{ ok: boolean; account?: EmailAccountPublic; error?: string }>;
  onRemoveAccount: (accountId: string) => void;
  onSyncNow: () => void;
  onMarkRead: (emailId: string) => void;
  onMarkAllRead: (accountId?: string) => void;
  onToggleAutoCopy: (enabled: boolean) => void;
  onCopyText: (text: string) => void;
}

function formatEmailTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  if (sameDay) return `${hh}:${mm}`;
  return `${date.getMonth() + 1}/${date.getDate()} ${hh}:${mm}`;
}

export const EmailView: React.FC<EmailViewProps> = ({
  accounts,
  messages,
  syncing,
  autoCopyEmailOtp,
  selectedEmailId,
  onSelectEmail,
  onAddAccount,
  onRemoveAccount,
  onSyncNow,
  onMarkRead,
  onMarkAllRead,
  onToggleAutoCopy,
  onCopyText
}) => {
  const [modalOpen, setModalOpen] = useState(false);
  const [selectedAccountId, setSelectedAccountId] = useState<string>('all');
  const [otpOnly, setOtpOnly] = useState<boolean>(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // If the currently filtered account was removed, reset to 'all'
  useEffect(() => {
    if (selectedAccountId !== 'all' && !accounts.some((a) => a.id === selectedAccountId)) {
      setSelectedAccountId('all');
    }
  }, [accounts, selectedAccountId]);

  const filteredMessages = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return messages.filter((m) => {
      if (selectedAccountId !== 'all' && m.accountId !== selectedAccountId) return false;
      if (otpOnly && !m.isOtpEmail) return false;
      if (q) {
        const hay = `${m.from} ${m.subject} ${m.snippet} ${m.extractedOtp ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [messages, selectedAccountId, otpOnly, searchQuery]);

  const activeMessage = useMemo(() => {
    if (selectedEmailId) {
      const exact = messages.find((m) => m.id === selectedEmailId);
      if (exact) return exact;
    }
    return filteredMessages[0] ?? null;
  }, [messages, filteredMessages, selectedEmailId]);

  const errorAccounts = useMemo(
    () => accounts.filter((a) => a.status === 'error' && a.lastError),
    [accounts]
  );

  const otpCount = useMemo(
    () =>
      messages.filter(
        (m) =>
          m.isOtpEmail &&
          (selectedAccountId === 'all' || m.accountId === selectedAccountId)
      ).length,
    [messages, selectedAccountId]
  );

  const handleCopyOtp = (code: string, tagId: string) => {
    onCopyText(code);
    setCopiedId(tagId);
    setTimeout(() => {
      setCopiedId((prev) => (prev === tagId ? null : prev));
    }, 1800);
  };

  const handleSelectItem = (msg: EmailMessage) => {
    onSelectEmail(msg.id);
    if (!msg.read) {
      onMarkRead(msg.id);
    }
  };

  const showEmptyOnboarding = accounts.length === 0 && messages.length === 0;

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#252221]">
      {/* Top Toolbar: Accounts + Filter + Auto-Copy + Actions */}
      <div className="px-4 py-2.5 border-b border-white/[0.06] bg-[#211e1d] flex items-center justify-between gap-3 flex-wrap shrink-0">
        {/* Left: Account Pills */}
        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
          <button
            onClick={() => setSelectedAccountId('all')}
            className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
              selectedAccountId === 'all'
                ? 'bg-[#f08a6c]/20 text-[#fbd2c5] border border-[#f08a6c]/45'
                : 'bg-white/[0.04] text-[#a89f9a] hover:text-white border border-transparent'
            }`}
          >
            全部邮箱 ({accounts.length})
          </button>

          {accounts.map((acc) => {
            const active = selectedAccountId === acc.id;
            const dotClass =
              acc.status === 'connected'
                ? 'bg-emerald-400'
                : acc.status === 'error'
                  ? 'bg-red-400'
                  : 'bg-amber-400';
            return (
              <div
                key={acc.id}
                className={`group flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-lg text-xs border transition-colors ${
                  active
                    ? 'bg-[#f08a6c]/20 text-[#fbd2c5] border-[#f08a6c]/45'
                    : 'bg-white/[0.04] text-[#c7beb9] border-white/[0.05] hover:border-white/15'
                }`}
              >
                <button
                  onClick={() => setSelectedAccountId(acc.id)}
                  className="flex items-center gap-1.5 cursor-pointer max-w-[180px]"
                  title={acc.lastError ? `${acc.email} · ${acc.lastError}` : acc.email}
                >
                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotClass}`} />
                  <span className="truncate">{acc.email}</span>
                </button>
                <button
                  onClick={() => onRemoveAccount(acc.id)}
                  className="p-0.5 rounded text-[#8f8681] hover:text-red-300 hover:bg-white/10 transition-colors cursor-pointer"
                  title={`移除邮箱 ${acc.email}`}
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>

        {/* Right: Mode Toggle + Auto-copy + Sync + Add */}
        <div className="flex items-center gap-2 shrink-0">
          {/* OTP Only vs All */}
          <div className="flex items-center rounded-lg bg-[#1a1716] p-0.5 border border-white/[0.06]">
            <button
              onClick={() => setOtpOnly(true)}
              className={`px-2.5 py-1 rounded-md text-[11px] font-medium flex items-center gap-1 transition-colors cursor-pointer ${
                otpOnly
                  ? 'bg-[#f08a6c] text-[#1b1817] font-semibold'
                  : 'text-[#a39a95] hover:text-white'
              }`}
            >
              <Sparkles className="w-3 h-3" />
              <span>仅看验证码 ({otpCount})</span>
            </button>
            <button
              onClick={() => setOtpOnly(false)}
              className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                !otpOnly
                  ? 'bg-white/15 text-white font-semibold'
                  : 'text-[#a39a95] hover:text-white'
              }`}
            >
              全部最近邮件
            </button>
          </div>

          {/* Auto Copy Toggle */}
          <button
            onClick={() => onToggleAutoCopy(!autoCopyEmailOtp)}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-medium flex items-center gap-1 border transition-colors cursor-pointer ${
              autoCopyEmailOtp
                ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/35'
                : 'bg-white/[0.04] text-[#9b928d] border-white/[0.06] hover:text-white'
            }`}
            title="收到新的邮箱验证码时，自动写入电脑剪贴板，直接 Ctrl+V 粘贴"
          >
            <ClipboardCheck className="w-3.5 h-3.5" />
            <span>{autoCopyEmailOtp ? '自动复制：开' : '自动复制：关'}</span>
          </button>

          {/* Refresh */}
          {accounts.length > 0 && (
            <button
              onClick={onSyncNow}
              disabled={syncing}
              className="px-2.5 py-1 rounded-lg text-[11px] font-medium bg-white/[0.05] hover:bg-white/[0.1] text-[#dfd8d3] flex items-center gap-1 transition-colors cursor-pointer disabled:opacity-50"
              title="立即同步所有邮箱新邮件"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              <span>{syncing ? '同步中' : '刷新'}</span>
            </button>
          )}

          {/* Add Account */}
          <button
            onClick={() => setModalOpen(true)}
            className="px-3 py-1 rounded-lg text-[11px] font-semibold bg-[#f08a6c] hover:bg-[#f49b80] text-[#1b1817] flex items-center gap-1 transition-colors cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>添加邮箱</span>
          </button>
        </div>
      </div>

      {/* Account Error Notice */}
      {errorAccounts.length > 0 && (
        <div className="px-4 py-2 bg-red-500/10 border-b border-red-500/25 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 text-xs text-red-200 min-w-0">
            <AlertTriangle className="w-4 h-4 text-red-300 shrink-0" />
            <span className="truncate">
              <strong>{errorAccounts[0].email}</strong>：{errorAccounts[0].lastError}
            </span>
          </div>
          <button
            onClick={onSyncNow}
            className="px-2.5 py-1 rounded-md bg-red-500/20 hover:bg-red-500/30 text-red-100 text-[11px] font-medium shrink-0 cursor-pointer"
          >
            重试连接
          </button>
        </div>
      )}

      {/* Main Content */}
      {showEmptyOnboarding ? (
        <div className="flex-1 flex flex-col items-center justify-center p-8 text-center">
          <div className="w-16 h-16 rounded-2xl bg-[#f08a6c]/15 border border-[#f08a6c]/30 flex items-center justify-center mb-4">
            <Mail className="w-8 h-8 text-[#f08a6c]" />
          </div>
          <h2 className="text-base font-semibold text-[#f5f2f0] mb-1.5">
            绑定邮箱，实时抓取并自动复制验证码
          </h2>
          <p className="text-xs text-[#a39a95] max-w-md leading-relaxed mb-5">
            支持 QQ 邮箱、163、126、阿里邮箱、腾讯企业邮及自定义 IMAP。
            只需填写一次授权码，凭据将由 Windows 系统安全加密持久化，重启软件自动保持登录。
          </p>
          <button
            onClick={() => setModalOpen(true)}
            className="px-5 py-2.5 rounded-xl bg-[#f08a6c] hover:bg-[#f49b80] text-[#1b1817] text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>立即添加第一个邮箱</span>
          </button>
        </div>
      ) : (
        <div className="flex-1 flex min-h-0">
          {/* Left Email List */}
          <div className="w-[330px] shrink-0 border-r border-white/[0.06] flex flex-col min-h-0 bg-[#201d1c]">
            <div className="p-3 border-b border-white/[0.05] flex items-center gap-2 shrink-0">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-[#877e79] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索发件人、主题或验证码..."
                  className="w-full pl-8 pr-3 py-1.5 rounded-lg bg-[#181514] border border-white/[0.07] focus:border-[#f08a6c]/60 outline-none text-xs text-[#f5f2f0] placeholder:text-[#736b66]"
                />
              </div>
              <button
                onClick={() =>
                  onMarkAllRead(selectedAccountId === 'all' ? undefined : selectedAccountId)
                }
                className="p-1.5 rounded-lg text-[#9b928d] hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
                title="全部标为已读"
              >
                <CheckCheck className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto min-h-0 divide-y divide-white/[0.04]">
              {filteredMessages.length === 0 ? (
                <div className="p-8 text-center text-xs text-[#8f8681] space-y-2">
                  <Inbox className="w-8 h-8 mx-auto text-[#5e5652]" />
                  <div>
                    {otpOnly ? '当前筛选下暂无验证码邮件' : '暂无最近邮件'}
                  </div>
                  {otpOnly && messages.length > 0 && (
                    <button
                      onClick={() => setOtpOnly(false)}
                      className="text-[#f08a6c] hover:underline cursor-pointer"
                    >
                      切换到「全部最近邮件」查看 ({messages.length})
                    </button>
                  )}
                </div>
              ) : (
                filteredMessages.map((msg) => {
                  const isSelected = activeMessage?.id === msg.id;
                  const isCopied = copiedId === `list-${msg.id}`;
                  return (
                    <div
                      key={msg.id}
                      onClick={() => handleSelectItem(msg)}
                      className={`px-3.5 py-3 cursor-pointer transition-colors ${
                        isSelected
                          ? 'bg-[#312926] border-l-2 border-l-[#f08a6c]'
                          : 'hover:bg-white/[0.03] border-l-2 border-l-transparent'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1">
                        <div className="flex items-center gap-1.5 min-w-0">
                          {!msg.read && (
                            <span className="w-2 h-2 rounded-full bg-[#f08a6c] shrink-0" />
                          )}
                          <span className="text-xs font-semibold text-[#f3eeeb] truncate">
                            {msg.from}
                          </span>
                        </div>
                        <span className="text-[11px] text-[#8a817c] shrink-0">
                          {formatEmailTime(msg.receivedAt)}
                        </span>
                      </div>

                      <div className="text-xs text-[#d6cec8] truncate mb-1.5">{msg.subject}</div>

                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[10px] text-[#877e79] truncate">
                          {msg.accountEmail}
                        </span>
                        {msg.extractedOtp && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleCopyOtp(msg.extractedOtp!, `list-${msg.id}`);
                            }}
                            className="px-2 py-0.5 rounded-full bg-[#382721] hover:bg-[#4a3128] border border-[#663f35] text-[#f9b59f] text-[11px] font-semibold flex items-center gap-1 shrink-0 cursor-pointer"
                            title="点击复制验证码"
                          >
                            {isCopied ? (
                              <>
                                <Check className="w-3 h-3 text-emerald-400" />
                                <span className="text-emerald-300">已复制</span>
                              </>
                            ) : (
                              <>
                                <Sparkles className="w-3 h-3" />
                                <span className="font-mono">{msg.extractedOtp}</span>
                              </>
                            )}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {/* Right Email Detail */}
          <div className="flex-1 flex flex-col min-w-0 min-h-0 bg-[#252221]">
            {activeMessage ? (
              <>
                {/* Detail Header */}
                <div className="px-6 py-4 border-b border-white/[0.06] shrink-0">
                  <h2 className="text-[15px] font-semibold text-[#f5f2f0] leading-[24px] mb-1.5">
                    {activeMessage.subject}
                  </h2>
                  <div className="flex items-center justify-between gap-4 text-xs text-[#9b928d] flex-wrap">
                    <div className="truncate">
                      <span className="text-[#d6cec8]">{activeMessage.from}</span>
                      <span className="mx-2 text-white/20">→</span>
                      <span>{activeMessage.accountEmail}</span>
                    </div>
                    <span className="shrink-0">
                      {new Date(activeMessage.receivedAt).toLocaleString('zh-CN')}
                    </span>
                  </div>
                </div>

                {/* OTP Hero Banner */}
                {activeMessage.extractedOtp && (
                  <div className="mx-6 mt-4 p-4 rounded-2xl bg-[#2f231f] border border-[#663f35] flex items-center justify-between gap-4 shrink-0">
                    <div>
                      <div className="text-[11px] font-medium text-[#f08a6c] flex items-center gap-1 mb-1">
                        <Sparkles className="w-3.5 h-3.5" />
                        <span>已识别邮箱验证码</span>
                      </div>
                      <div className="text-2xl font-bold tracking-[0.18em] text-[#fff6f2] font-mono select-all">
                        {activeMessage.extractedOtp}
                      </div>
                    </div>
                    <button
                      onClick={() =>
                        handleCopyOtp(activeMessage.extractedOtp!, `hero-${activeMessage.id}`)
                      }
                      className="px-4 py-2.5 rounded-xl bg-[#f08a6c] hover:bg-[#f49b80] text-[#1b1817] text-xs font-semibold flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
                    >
                      {copiedId === `hero-${activeMessage.id}` ? (
                        <>
                          <Check className="w-4 h-4" />
                          <span>已复制到剪贴板</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-4 h-4" />
                          <span>复制验证码</span>
                        </>
                      )}
                    </button>
                  </div>
                )}

                {/* Plain-text Body */}
                <div className="flex-1 overflow-y-auto min-h-0 px-6 py-4">
                  <div className="rounded-2xl bg-[#1e1b1a] border border-[#3a3431] p-5 text-[14px] leading-[24px] text-[#e8e1dc] whitespace-pre-wrap break-words select-text">
                    {activeMessage.textBody || activeMessage.snippet}
                  </div>
                </div>
              </>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center text-xs text-[#8f8681]">
                <Mail className="w-8 h-8 mb-2 text-[#5e5652]" />
                <span>选择左侧邮件查看验证码与正文</span>
              </div>
            )}
          </div>
        </div>
      )}

      <EmailAccountModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onAddAccount={onAddAccount}
      />
    </div>
  );
};
