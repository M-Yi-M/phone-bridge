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
  /(?:验证码|校验码|动态码|确认码|安全码|登录码|取件码|一次性密码|\b(?:verification\s+code|security\s+code|login\s+code|passcode|otp|verification)\b)/i;

const EMAIL_OTP_CONTEXT_PATTERN =
  /(?:验证码|校验码|动态码|确认码|安全码|登录码|一次性密码|\b(?:verification\s+code|security\s+code|login\s+code|sign[- ]?in\s+code|auth(?:entication)?\s+code|confirm(?:ation)?\s+code|recovery\s+code|one[- ]?time\s+(?:code|passcode|password)|passcode|otp|2fa|two[- ]?factor|verify\s+(?:your|this|email|device|account|identity)|confirm\s+(?:your|this)\s+email|set\s+up\s+recovery)\b)/i;

const NON_OTP_NUMBER_PREFIX_RE =
  /(?:订单号?|运单号?|快递单号?|单号|流水号|编号|邮编|邮政编码|电话|手机|客服|热线|金额|价格|合计|order\s*(?:id|no\.?|number|#)?|invoice\s*(?:id|no\.?|#)?|tracking\s*(?:id|no\.?|#)?|zip(?:\s*code)?|postal(?:\s*code)?|singapore|street|road|ave(?:nue)?|crescent|#)\s*[:：#\-]?\s*$/i;

const OTP_CODE_PATTERNS: RegExp[] = [
  /(?:验证码|校验码|动态码|确认码|安全码|登录码|取件码|code|otp|passcode|verification)[^0-9]{0,12}(\d{4,8})\b/i,
  /\b(\d{4,8})\b[^0-9]{0,12}(?:为您的验证码|是您的验证码|短信登录验证码|用于登录|内有效|minutes?|mins?)/i
];

const EMAIL_OTP_PATTERNS: RegExp[] = [
  // Google style: G-328698 (extract 6 digits)
  /\bG-(\d{6})\b/i,
  // Explicit CN/EN label followed by hyphenated 6-digit code like 123-456
  /(?:验证码|校验码|动态码|安全码|verification\s+code|security\s+code|login\s+code|passcode|\botp\b|\buse\s+code\b)[\s:：为是\-—]*(\d{3}-\d{3})\b/i,
  // Explicit CN/EN label followed by 4-8 digits (allowing colon/spaces/newlines)
  /(?:验证码|校验码|动态码|确认码|安全码|登录码|一次性密码|verification\s+code|security\s+code|login\s+code|sign[- ]?in\s+code|one[- ]?time\s+(?:code|passcode|password)|passcode|\botp\b|\buse\s+code\b)[\s:：为是()【】[\]\-—]*(\d{4,8})\b/i,
  // Explicit "Use 328206 to set up / verify / sign in"
  /\buse\s+(\d{4,8})\s+to\s+(?:verify|confirm|sign\s+in|log\s+in|set\s+up|reset|continue)/i,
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

function hasNonOtpPrefix(text: string, matchIndex: number): boolean {
  const before = text.slice(Math.max(0, matchIndex - 32), matchIndex);
  return NON_OTP_NUMBER_PREFIX_RE.test(before);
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
 * requiring strong OTP context and filtering out URLs, addresses/postcodes,
 * order numbers, and standalone 4-digit years.
 */
export function extractEmailOtp(subject: string, textBody: string): string | null {
  const cleanSubject = (subject || '').trim();
  const cleanBody = stripUrlsAndEmails(textBody || '');
  const combined = cleanSubject ? `${cleanSubject}\n${cleanBody}` : cleanBody;
  if (!combined.trim()) return null;

  // Require strong OTP verification context (ignores generic words like "Claude Code" or "Codex")
  if (!EMAIL_OTP_CONTEXT_PATTERN.test(combined)) {
    return null;
  }

  for (const pattern of EMAIL_OTP_PATTERNS) {
    const match = combined.match(pattern);
    const candidate = match?.[1]?.trim();
    if (!candidate || isLikelyYear(candidate)) continue;
    const tokenOffset =
      typeof match?.index === 'number'
        ? match.index + match[0].indexOf(candidate)
        : -1;
    if (tokenOffset >= 0 && hasNonOtpPrefix(combined, tokenOffset)) {
      continue;
    }
    return candidate;
  }

  // Scoped fallback: only match a 6-digit code in the subject, or within 80 chars of an OTP keyword
  const subjectSix = cleanSubject.match(/\b(\d{6})\b/);
  if (
    subjectSix?.[1] &&
    typeof subjectSix.index === 'number' &&
    !hasNonOtpPrefix(cleanSubject, subjectSix.index)
  ) {
    return subjectSix[1];
  }

  for (const m of combined.matchAll(/\b(\d{6})\b/g)) {
    const token = m[1];
    const idx = m.index ?? -1;
    if (!token || idx < 0 || hasNonOtpPrefix(combined, idx)) continue;
    const windowText = combined.slice(Math.max(0, idx - 80), Math.min(combined.length, idx + 80));
    if (EMAIL_OTP_CONTEXT_PATTERN.test(windowText)) {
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
