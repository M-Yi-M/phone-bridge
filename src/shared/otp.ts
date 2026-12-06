import { EmailProviderId } from './types';

export interface EmailProviderPreset {
  id: EmailProviderId;
  name: string;
  host: string;
  port: number;
  secure: boolean;
  domains: string[];
  guide: string;
}

export const EMAIL_PROVIDER_PRESETS: EmailProviderPreset[] = [
  {
    id: 'qq',
    name: 'QQ 邮箱',
    host: 'imap.qq.com',
    port: 993,
    secure: true,
    domains: ['qq.com', 'foxmail.com'],
    guide: '网页版 QQ 邮箱 → 设置 → 账号 → 开启 IMAP/SMTP 服务 → 生成 16 位授权码（非 QQ 密码）'
  },
  {
    id: '163',
    name: '163 邮箱',
    host: 'imap.163.com',
    port: 993,
    secure: true,
    domains: ['163.com'],
    guide: '网页版 163 邮箱 → 设置 → POP3/SMTP/IMAP → 开启 IMAP/SMTP 服务 → 新增授权密码'
  },
  {
    id: '126',
    name: '126 邮箱',
    host: 'imap.126.com',
    port: 993,
    secure: true,
    domains: ['126.com'],
    guide: '网页版 126 邮箱 → 设置 → POP3/SMTP/IMAP → 开启 IMAP/SMTP 服务 → 新增授权密码'
  },
  {
    id: 'aliyun',
    name: '阿里邮箱',
    host: 'imap.aliyun.com',
    port: 993,
    secure: true,
    domains: ['aliyun.com'],
    guide: '阿里邮箱网页版 → 设置 → 账户与安全 → 开启 IMAP 服务并使用客户端密码'
  },
  {
    id: 'aliyun_enterprise',
    name: '阿里企业邮箱',
    host: 'imap.qiye.aliyun.com',
    port: 993,
    secure: true,
    domains: [],
    guide: '企业邮箱 → 设置 → 账户安全 → 开启第三方客户端安全密码并填入此处'
  },
  {
    id: 'qq_exmail',
    name: '腾讯企业邮',
    host: 'imap.exmail.qq.com',
    port: 993,
    secure: true,
    domains: [],
    guide: '企业微信邮箱 → 设置 → 微信绑定/客户端专用密码 → 生成客户端专用密码'
  },
  {
    id: 'custom',
    name: '自定义 IMAP',
    host: '',
    port: 993,
    secure: true,
    domains: [],
    guide: '支持任意开启 IMAP TLS(993) 的邮箱（如 Gmail 应用专用密码、iCloud 专用密码、企业自建邮局等）'
  }
];

export function detectEmailProvider(email: string): EmailProviderId {
  const domain = (email.split('@')[1] ?? '').trim().toLowerCase();
  if (!domain) return 'qq';
  for (const preset of EMAIL_PROVIDER_PRESETS) {
    if (preset.domains.includes(domain)) {
      return preset.id;
    }
  }
  return 'custom';
}

const OTP_CONTEXT_PATTERN =
  /(?:验证码|校验码|动态码|确认码|安全码|登录码|取件码|一次性密码|code|otp|passcode|verification|verify|one-time|security code)/i;

const OTP_CODE_PATTERNS: RegExp[] = [
  /(?:验证码|校验码|动态码|确认码|安全码|登录码|取件码|code|otp|passcode|verification)[^0-9]{0,12}(\d{4,8})\b/i,
  /\b(\d{4,8})\b[^0-9]{0,12}(?:为您的验证码|是您的验证码|短信登录验证码|用于登录|内有效|minutes?|mins?)/i
];

const EMAIL_OTP_PATTERNS: RegExp[] = [
  // Google style: G-328698 (extract 6 digits)
  /\bG-(\d{6})\b/i,
  // Explicit CN/EN label followed by hyphenated 6-digit code like 123-456
  /(?:验证码|校验码|动态码|安全码|verification\s+code|security\s+code|login\s+code|passcode|otp|\bcode\b)[\s:：为是\-—]*(\d{3}-\d{3})\b/i,
  // Explicit CN/EN label followed by 4-8 digits (allowing colon/spaces/newlines)
  /(?:验证码|校验码|动态码|确认码|安全码|登录码|一次性密码|verification\s+code|security\s+code|login\s+code|one-time\s+(?:code|passcode|password)|passcode|otp|\bcode\b)[\s:：为是()【】[\]\-—]*(\d{4,8})\b/i,
  // Code before CN/EN suffix
  /\b(\d{4,8})\b[\s，,。.!！]*(?:是您的|为您的|用于|内有效|分钟内有效|is your|is the|expires in)/i,
  // Standalone 6-digit code on its own line (very common in HTML-to-text emails like GitHub/OpenAI/Cloudflare)
  /(?:^|\n)[ \t]*(\d{6})[ \t]*(?:\n|$)/
];

function isLikelyYear(token: string): boolean {
  if (!/^\d{4}$/.test(token)) return false;
  const num = Number(token);
  return num >= 1900 && num <= 2099;
}

function stripUrlsAndEmails(text: string): string {
  return text
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, ' ');
}

/**
 * Extracts a 4-8 digit verification code (OTP) from an SMS body when
 * verification-code context is present.
 */
export function extractOtpCode(text: string): string | null {
  if (!text) return null;
  for (const pattern of OTP_CODE_PATTERNS) {
    const match = text.match(pattern);
    if (match?.[1]) {
      return match[1];
    }
  }
  if (OTP_CONTEXT_PATTERN.test(text)) {
    const fallback = text.match(/\b(\d{4,8})\b/);
    if (fallback?.[1]) {
      return fallback[1];
    }
  }
  return null;
}

/**
 * Extracts a verification code from an email subject + plain-text body,
 * filtering out URLs, email addresses, and standalone 4-digit years.
 */
export function extractEmailOtp(subject: string, textBody: string): string | null {
  const cleanSubject = (subject || '').trim();
  const cleanBody = stripUrlsAndEmails(textBody || '');
  const combined = cleanSubject ? `${cleanSubject}\n${cleanBody}` : cleanBody;
  if (!combined.trim()) return null;

  // Require OTP context somewhere in subject or body before extracting
  if (!OTP_CONTEXT_PATTERN.test(combined)) {
    return null;
  }

  for (const pattern of EMAIL_OTP_PATTERNS) {
    const match = combined.match(pattern);
    const candidate = match?.[1]?.trim();
    if (candidate && !isLikelyYear(candidate)) {
      return candidate;
    }
  }

  // Fallback: prefer 6-digit code, then 4-8 digit non-year token
  const sixDigit = combined.match(/\b(\d{6})\b/);
  if (sixDigit?.[1]) {
    return sixDigit[1];
  }

  const allDigits = combined.matchAll(/\b(\d{4,8})\b/g);
  for (const m of allDigits) {
    const token = m[1];
    if (token && !isLikelyYear(token)) {
      return token;
    }
  }

  return null;
}

const APP_DISPLAY_NAMES: Record<string, string> = {
  'com.apple.MobileSMS': '信息',
  'com.apple.mobilephone': '电话',
  'com.apple.mobilemail': '邮件',
  'com.apple.mobilecal': '日历',
  'com.tencent.xin': '微信',
  'com.tencent.mqq': 'QQ',
  'com.alipay.iphoneclient': '支付宝',
  'com.ss.iphone.ugc.Aweme': '抖音',
  'com.xingin.discover': '小红书',
  'com.sina.weibo': '微博',
  'com.apple.facetime': 'FaceTime',
  'com.zhihu.ios': '知乎',
  'com.taobao.taobao4iphone': '淘宝',
  'com.360buy.jdmobile': '京东',
  'com.meituan.imeituan': '美团',
  'com.dianping.dpscope': '大众点评',
  'com.atebits.Tweetie2': 'X',
  'ph.telegra.Telegraph': 'Telegram',
  'net.whatsapp.WhatsApp': 'WhatsApp',
  'com.android.mms': '信息',
  'com.google.android.apps.messaging': '信息',
  'com.tencent.mm': '微信',
  'com.tencent.mobileqq': 'QQ',
  'com.eg.android.AlipayGphone': '支付宝',
  'com.alibaba.android.rimet': '钉钉',
  'com.ss.android.lark': '飞书'
};

export function resolveAppDisplayName(appId: string, fallbackName?: string): string {
  if (fallbackName && fallbackName.trim().length > 0 && fallbackName !== appId) {
    return fallbackName.trim();
  }
  if (APP_DISPLAY_NAMES[appId]) {
    return APP_DISPLAY_NAMES[appId];
  }
  const parts = appId.split('.');
  const last = parts[parts.length - 1];
  return last ? last.charAt(0).toUpperCase() + last.slice(1) : appId || '系统通知';
}

export function isSmsNotification(appId: string, appName?: string): boolean {
  const lowerId = (appId || '').toLowerCase();
  const lowerName = (appName || '').toLowerCase();
  return (
    lowerId === 'com.apple.mobilesms' ||
    lowerId === 'com.android.mms' ||
    lowerId === 'com.google.android.apps.messaging' ||
    lowerId.includes('mobilesms') ||
    lowerName === 'messages' ||
    lowerName === '信息' ||
    lowerName === '短信'
  );
}
