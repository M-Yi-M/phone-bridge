import React, { useEffect, useState } from 'react';
import { Eye, EyeOff, Info, Loader2, Lock, Mail, ShieldCheck, X } from 'lucide-react';
import { EMAIL_PROVIDER_PRESETS, detectEmailProvider } from '../../shared/otp';
import { EmailAccountInput, EmailAccountPublic, EmailProviderId } from '../../shared/types';

interface EmailAccountModalProps {
  open: boolean;
  onClose: () => void;
  onAddAccount: (
    input: EmailAccountInput
  ) => Promise<{ ok: boolean; account?: EmailAccountPublic; error?: string }>;
}

export const EmailAccountModal: React.FC<EmailAccountModalProps> = ({
  open,
  onClose,
  onAddAccount
}) => {
  const [provider, setProvider] = useState<EmailProviderId>('qq');
  const [email, setEmail] = useState('');
  const [authCode, setAuthCode] = useState('');
  const [showAuthCode, setShowAuthCode] = useState(false);
  const [host, setHost] = useState('imap.qq.com');
  const [port, setPort] = useState('993');
  const [secure, setSecure] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activePreset =
    EMAIL_PROVIDER_PRESETS.find((p) => p.id === provider) ?? EMAIL_PROVIDER_PRESETS[0];

  useEffect(() => {
    if (!open) return;
    setError(null);
  }, [open]);

  if (!open) return null;

  const handleSelectProvider = (nextId: EmailProviderId) => {
    setProvider(nextId);
    const preset = EMAIL_PROVIDER_PRESETS.find((p) => p.id === nextId);
    if (preset && nextId !== 'custom') {
      setHost(preset.host);
      setPort(String(preset.port));
      setSecure(preset.secure);
    }
    setError(null);
  };

  const handleEmailChange = (value: string) => {
    setEmail(value);
    if (value.includes('@')) {
      const detected = detectEmailProvider(value);
      if (detected !== 'custom' && detected !== provider) {
        handleSelectProvider(detected);
      }
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const trimmedEmail = email.trim();
    const trimmedCode = authCode.trim();
    const parsedPort = Number(port) || 993;

    if (!trimmedEmail || !trimmedEmail.includes('@')) {
      setError('请输入正确的邮箱地址。');
      return;
    }
    if (!trimmedCode) {
      setError('请输入 IMAP 授权码或客户端专用密码。');
      return;
    }
    if (!host.trim()) {
      setError('请输入 IMAP 服务器地址。');
      return;
    }

    setSubmitting(true);
    try {
      const res = await onAddAccount({
        email: trimmedEmail,
        authCode: trimmedCode,
        provider,
        host: host.trim(),
        port: parsedPort,
        secure
      });
      if (res.ok) {
        setEmail('');
        setAuthCode('');
        setError(null);
        onClose();
      } else {
        setError(res.error || '邮箱连接失败，请检查账号和授权码。');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '连接邮箱时出现异常');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/65 flex items-center justify-center p-4">
      <div className="w-full max-w-[540px] rounded-2xl bg-[#252120] border border-white/10 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-white/[0.06] flex items-center justify-between bg-[#1f1c1b]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#f08a6c]/20 border border-[#f08a6c]/35 flex items-center justify-center text-[#f7a890]">
              <Mail className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-semibold text-[#f5f2f0]">添加邮箱账号</h3>
              <p className="text-[11px] text-[#9b928d]">
                一次登录后永久保存状态，后台自动抓取新验证码
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            disabled={submitting}
            className="p-1.5 rounded-lg text-[#9b928d] hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="p-5 space-y-4">
          {/* Provider Presets */}
          <div>
            <label className="block text-xs font-medium text-[#cfc8c3] mb-2">选择邮箱服务商</label>
            <div className="grid grid-cols-4 gap-2">
              {EMAIL_PROVIDER_PRESETS.map((p) => {
                const active = provider === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => handleSelectProvider(p.id)}
                    className={`px-2.5 py-2 rounded-lg text-xs font-medium border transition-colors cursor-pointer truncate ${
                      active
                        ? 'bg-[#f08a6c]/20 border-[#f08a6c]/60 text-[#fbd2c5]'
                        : 'bg-[#1d1a19] border-white/[0.06] text-[#a89f9a] hover:text-[#f5f2f0] hover:border-white/15'
                    }`}
                  >
                    {p.name}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Auth Code Guide */}
          <div className="px-3.5 py-2.5 rounded-xl bg-[#2f2723] border border-[#f08a6c]/25 flex items-start gap-2.5">
            <Info className="w-4 h-4 text-[#f08a6c] shrink-0 mt-0.5" />
            <div className="text-[12px] leading-[19px] text-[#e0d6d0]">
              <span className="font-semibold text-[#fbd2c5]">{activePreset.name}指引：</span>
              {activePreset.guide}
            </div>
          </div>

          {/* Email Address */}
          <div>
            <label className="block text-xs font-medium text-[#cfc8c3] mb-1.5">邮箱地址</label>
            <input
              type="email"
              value={email}
              onChange={(e) => handleEmailChange(e.target.value)}
              placeholder="例如 12345678@qq.com 或 name@163.com"
              autoFocus
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#1a1716] border border-white/10 focus:border-[#f08a6c]/70 outline-none text-sm text-[#f5f2f0] placeholder:text-[#6f6762]"
            />
          </div>

          {/* Auth Code */}
          <div>
            <label className="block text-xs font-medium text-[#cfc8c3] mb-1.5">
              IMAP 授权码 / 客户端专用密码
            </label>
            <div className="relative">
              <input
                type={showAuthCode ? 'text' : 'password'}
                value={authCode}
                onChange={(e) => setAuthCode(e.target.value)}
                placeholder="粘贴邮箱后台生成的 16 位授权码"
                className="w-full pl-3.5 pr-10 py-2.5 rounded-xl bg-[#1a1716] border border-white/10 focus:border-[#f08a6c]/70 outline-none text-sm text-[#f5f2f0] placeholder:text-[#6f6762] font-mono"
              />
              <button
                type="button"
                onClick={() => setShowAuthCode((v) => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-[#8f8681] hover:text-[#f5f2f0] cursor-pointer"
                title={showAuthCode ? '隐藏授权码' : '显示授权码'}
              >
                {showAuthCode ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          {/* Custom / Advanced IMAP Server */}
          {provider === 'custom' ? (
            <div className="grid grid-cols-3 gap-3">
              <div className="col-span-2">
                <label className="block text-xs font-medium text-[#cfc8c3] mb-1.5">
                  IMAP 服务器地址
                </label>
                <input
                  type="text"
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  placeholder="imap.example.com"
                  className="w-full px-3 py-2 rounded-xl bg-[#1a1716] border border-white/10 focus:border-[#f08a6c]/70 outline-none text-xs text-[#f5f2f0]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#cfc8c3] mb-1.5">端口 (SSL)</label>
                <input
                  type="number"
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#1a1716] border border-white/10 focus:border-[#f08a6c]/70 outline-none text-xs text-[#f5f2f0]"
                />
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between text-[11px] text-[#8f8681] px-1">
              <span className="flex items-center gap-1.5">
                <Lock className="w-3 h-3 text-emerald-400" />
                <span>
                  服务器：{host}:{port}（TLS/SSL 加密直连）
                </span>
              </span>
            </div>
          )}

          {/* Error Banner */}
          {error && (
            <div className="px-3.5 py-2.5 rounded-xl bg-red-500/15 border border-red-500/35 text-xs text-red-200 leading-relaxed">
              {error}
            </div>
          )}

          {/* Footer */}
          <div className="pt-2 flex items-center justify-between border-t border-white/[0.06]">
            <div className="flex items-center gap-1.5 text-[11px] text-[#8f8681]">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>授权码经 Windows 系统加密保存，绝不明文落盘</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onClose}
                disabled={submitting}
                className="px-3.5 py-2 rounded-xl text-xs font-medium text-[#b8afa9] hover:text-white hover:bg-white/[0.06] transition-colors cursor-pointer"
              >
                取消
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-[#f08a6c] hover:bg-[#f49b80] text-[#1b1817] flex items-center gap-1.5 transition-colors cursor-pointer disabled:opacity-60"
              >
                {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{submitting ? '正在验证并同步...' : '验证并保存登录'}</span>
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
