const OTP_CONTEXT_PATTERN =
  /(?:验证码|校验码|动态码|确认码|安全码|登录码|取件码|code|otp|passcode|verification)/i;

const OTP_CODE_PATTERNS: RegExp[] = [
  /(?:验证码|校验码|动态码|确认码|安全码|登录码|取件码|code|otp|passcode|verification)[^0-9]{0,12}(\d{4,8})\b/i,
  /\b(\d{4,8})\b[^0-9]{0,12}(?:为您的验证码|是您的验证码|短信登录验证码|用于登录|内有效|minutes?|mins?)/i
];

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
  'net.whatsapp.WhatsApp': 'WhatsApp'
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
    lowerId.includes('mobilesms') ||
    lowerName === 'messages' ||
    lowerName === '信息' ||
    lowerName === '短信'
  );
}
