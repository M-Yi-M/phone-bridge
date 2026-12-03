import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractOtpCode, isSmsNotification, resolveAppDisplayName } from '../otp';
import { LocalStore } from '../../main/services/LocalStore';

describe('OTP & App Name utilities', () => {
  it('extracts Chinese and English verification codes without false positives', () => {
    expect(extractOtpCode('【招商银行】您的登录验证码是 839201，5分钟内有效。')).toBe('839201');
    expect(extractOtpCode('【哔哩哔哩】756243短信登录验证码，5分钟内有效，请勿泄露。')).toBe('756243');
    expect(extractOtpCode('Your verification code is 482910 for Apple ID.')).toBe('482910');
    expect(extractOtpCode('【中国电信】尊敬的客户，您的账户余额为10.48元，请回复10001查询。')).toBeNull();
    expect(extractOtpCode('晚上 7 点一起吃火锅吗？')).toBeNull();
  });

  it('resolves known iOS bundle IDs to friendly Chinese names', () => {
    expect(resolveAppDisplayName('com.apple.MobileSMS')).toBe('信息');
    expect(resolveAppDisplayName('com.tencent.xin')).toBe('微信');
    expect(isSmsNotification('com.apple.MobileSMS')).toBe(true);
    expect(isSmsNotification('com.tencent.xin')).toBe(false);
  });
});

describe('LocalStore persistence & SMS aggregation', () => {
  it('persists notifications, groups SMS threads, extracts OTP, and tracks calls', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phonebridge-test-'));
    const storePath = path.join(tmpDir, 'data.json');

    const store = new LocalStore(storePath);
    const { smsMessage } = store.addNotification({
      uid: 101,
      deviceId: 'iphone-1',
      appId: 'com.apple.MobileSMS',
      appName: 'com.apple.MobileSMS',
      category: 'social',
      title: '中国移动',
      message: '【中国移动】您的动态验证码：529104，请勿泄露。',
      timestamp: '2026-12-02T14:00:00.000Z'
    });

    expect(smsMessage?.extractedOtp).toBe('529104');
    expect(store.getSmsThreads()).toHaveLength(1);
    expect(store.getSmsThreads()[0].unreadCount).toBe(1);

    store.markThreadRead('中国移动');
    expect(store.getSmsThreads()[0].unreadCount).toBe(0);

    store.addIncomingCall(202, '林小雨', '上海 · 移动', '2026-12-02T14:05:00.000Z');
    const declined = store.updateCallStatus(202, 'declined');
    expect(declined?.status).toBe('declined');

    // Verify atomic reload from disk
    const reloaded = new LocalStore(storePath);
    expect(reloaded.getSmsThreads()[0].messages[0].extractedOtp).toBe('529104');
    expect(reloaded.getCallHistory()[0].caller).toBe('林小雨');
    expect(reloaded.getCallHistory()[0].status).toBe('declined');

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('does not mutate historical call records when ANCS uid is reused', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phonebridge-call-uid-'));
    const storePath = path.join(tmpDir, 'data.json');
    const store = new LocalStore(storePath);

    const first = store.addIncomingCall(7, '张三', undefined, '2026-12-02T10:00:00.000Z');
    store.updateCallStatus(7, 'missed', first.id);

    // Extra call_ended for an already completed uid should not overwrite it
    expect(store.updateCallStatus(7, 'ended')).toBeNull();
    expect(store.getCallHistory().find((c) => c.id === first.id)?.status).toBe('missed');

    // Reconnect reuses ANCS uid=7 for a brand-new caller
    const second = store.addIncomingCall(7, '李四', undefined, '2026-12-02T11:00:00.000Z');
    const answered = store.updateCallStatus(7, 'answered');
    expect(answered?.id).toBe(second.id);
    expect(store.getCallHistory().find((c) => c.id === first.id)?.status).toBe('missed');
    expect(store.getCallHistory().find((c) => c.id === second.id)?.status).toBe('answered');

    store.updateCallStatus(7, 'ended', second.id);
    expect(store.getCallHistory().find((c) => c.id === first.id)?.status).toBe('missed');
    expect(store.getCallHistory().find((c) => c.id === second.id)?.status).toBe('ended');

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
