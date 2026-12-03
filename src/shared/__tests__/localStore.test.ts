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

  it('stores MAP senderAddress on SmsThread.phoneNumber during mergeSyncedSms', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phonebridge-map-addr-'));
    const storePath = path.join(tmpDir, 'data.json');
    const store = new LocalStore(storePath);

    const added = store.mergeSyncedSms([
      {
        handle: '1001',
        sender: '王小明',
        senderAddress: '+8613800138000',
        body: '明天上午十点开会',
        timestamp: '2026-12-03T09:00:00.000Z'
      },
      {
        handle: '1002',
        sender: '中国银行',
        senderAddress: 'non-numeric-label',
        body: '账单提醒',
        timestamp: '2026-12-03T09:05:00.000Z'
      }
    ]);

    expect(added).toHaveLength(2);
    const wangThread = store.getSmsThreads().find((t) => t.sender === '王小明');
    expect(wangThread?.phoneNumber).toBe('+8613800138000');

    const bankThread = store.getSmsThreads().find((t) => t.sender === '中国银行');
    expect(bankThread?.phoneNumber).toBeUndefined();

    // Subsequent sync providing senderAddress backfills phoneNumber even if message is already known
    store.mergeSyncedSms([
      {
        handle: '1002',
        sender: '中国银行',
        senderAddress: 'tel:95566',
        body: '账单提醒',
        timestamp: '2026-12-03T09:05:00.000Z'
      }
    ]);
    const reloaded = new LocalStore(storePath);
    expect(reloaded.getSmsThreads().find((t) => t.sender === '中国银行')?.phoneNumber).toBe('95566');

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('adds outgoing SMS, updates status (sending -> sent / failed), and persists reload', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phonebridge-out-sms-'));
    const storePath = path.join(tmpDir, 'data.json');
    const store = new LocalStore(storePath);

    const first = store.addOutgoingSms({
      senderName: '陈静',
      phoneNumber: '13900139000',
      body: '收到，马上到'
    });
    expect(first.message.direction).toBe('outgoing');
    expect(first.message.status).toBe('sending');
    expect(first.message.read).toBe(true);
    expect(first.message.extractedOtp).toBeNull();
    expect(first.thread.phoneNumber).toBe('13900139000');
    expect(first.thread.lastMessagePreview).toBe('我: 收到，马上到');

    expect(store.updateSmsStatus(first.message.id, 'sent')).toBe(true);
    expect(store.updateSmsStatus('non-existent-id', 'failed')).toBe(false);

    const second = store.addOutgoingSms({
      threadId: first.thread.threadId,
      phoneNumber: '13900139000',
      body: '补充一条消息'
    });
    expect(second.thread.threadId).toBe(first.thread.threadId);
    expect(store.updateSmsStatus(second.message.id, 'failed')).toBe(true);

    const reloaded = new LocalStore(storePath);
    const thread = reloaded.getSmsThreads().find((t) => t.threadId === first.thread.threadId);
    expect(thread?.messages).toHaveLength(2);
    expect(thread?.messages[0].status).toBe('sent');
    expect(thread?.messages[1].status).toBe('failed');
    expect(thread?.lastMessagePreview).toBe('我: 补充一条消息');

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('resolves phone numbers from thread phoneNumber, numeric sender, and contacts', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phonebridge-resolve-phone-'));
    const storePath = path.join(tmpDir, 'data.json');
    const store = new LocalStore(storePath);

    store.mergeSyncedSms([
      {
        handle: '2001',
        sender: '赵强',
        senderAddress: '+8613700137000',
        body: '你好',
        timestamp: '2026-12-03T10:00:00.000Z'
      },
      {
        handle: '2002',
        sender: '林小雨',
        body: '中午吃啥',
        timestamp: '2026-12-03T10:05:00.000Z'
      }
    ]);
    store.setContacts([
      { id: 'c1', name: '林小雨', phones: ['136-1234-5678'] },
      { id: 'c2', name: '无号联系人', phones: [] }
    ]);

    expect(store.resolvePhoneNumberForThread('赵强')).toBe('+8613700137000');
    expect(store.resolvePhoneNumberForThread('林小雨')).toBe('136-1234-5678');
    expect(store.resolvePhoneNumberForThread('+86 138-0013-8000')).toBe('+86 138-0013-8000');
    expect(store.resolvePhoneNumberForThread('无号联系人')).toBeNull();
    expect(store.resolvePhoneNumberForThread('不存在的人')).toBeNull();

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('creates outgoing dialing call and transitions status cleanly', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'phonebridge-out-call-'));
    const storePath = path.join(tmpDir, 'data.json');
    const store = new LocalStore(storePath);

    const call = store.addOutgoingCall('13800138000', '张三');
    expect(call.direction).toBe('outgoing');
    expect(call.status).toBe('dialing');
    expect(call.phoneNumber).toBe('13800138000');
    expect(call.caller).toBe('张三');
    expect(call.subtitle).toBe('13800138000');

    const answered = store.updateCallStatus(call.uid, 'answered');
    expect(answered?.id).toBe(call.id);
    expect(answered?.status).toBe('answered');

    const ended = store.updateCallStatus(call.uid, 'ended', call.id);
    expect(ended?.status).toBe('ended');
    expect(ended?.endedAt).toBeTruthy();

    const unnamedCall = store.addOutgoingCall('10086');
    expect(unnamedCall.caller).toBe('10086');
    expect(unnamedCall.subtitle).toBe('电脑发起外呼');
    expect(unnamedCall.uid).not.toBe(call.uid);

    const reloaded = new LocalStore(storePath);
    const persisted = reloaded.getCallHistory().find((c) => c.id === call.id);
    expect(persisted?.direction).toBe('outgoing');
    expect(persisted?.status).toBe('ended');
    expect(persisted?.phoneNumber).toBe('13800138000');

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
