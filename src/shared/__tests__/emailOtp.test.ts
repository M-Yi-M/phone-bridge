import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { detectEmailProvider, extractEmailOtp } from '../otp';
import { EmailCredentialStore, SecretCipher } from '../../main/services/EmailCredentialStore';
import { LocalStore } from '../../main/services/LocalStore';

const tmpDirs: string[] = [];

function createTempPath(filename: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-email-test-'));
  tmpDirs.push(dir);
  return path.join(dir, filename);
}

function createFakeCipher(available = true): SecretCipher {
  return {
    isAvailable: () => available,
    encrypt: (plain: string) => Buffer.from(`enc:${plain}`, 'utf-8').toString('base64'),
    decrypt: (cipherB64: string) => {
      const decoded = Buffer.from(cipherB64, 'base64').toString('utf-8');
      if (!decoded.startsWith('enc:')) throw new Error('bad cipher');
      return decoded.slice(4);
    }
  };
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('extractEmailOtp & detectEmailProvider', () => {
  it('detects common Chinese email providers from address domain', () => {
    expect(detectEmailProvider('123456@qq.com')).toBe('qq');
    expect(detectEmailProvider('user@foxmail.com')).toBe('qq');
    expect(detectEmailProvider('user@163.com')).toBe('163');
    expect(detectEmailProvider('user@126.com')).toBe('126');
    expect(detectEmailProvider('user@aliyun.com')).toBe('aliyun');
    expect(detectEmailProvider('user@company.io')).toBe('custom');
  });

  it('extracts Chinese and English OTP codes from email subject/body', () => {
    expect(
      extractEmailOtp(
        '【阿里云】登录验证码',
        '尊敬的用户，您本次登录的验证码为：849201，5分钟内有效。'
      )
    ).toBe('849201');

    expect(
      extractEmailOtp(
        '[GitHub] Please verify your device',
        'Verification code: 492817\n\nCopyright 2026 GitHub, Inc.'
      )
    ).toBe('492817');

    expect(
      extractEmailOtp(
        'Google Verification Code',
        'G-328698 is your Google verification code.'
      )
    ).toBe('328698');

    expect(
      extractEmailOtp(
        'Your OpenAI verification code',
        'Enter the following code to continue:\n\n731904\n\nThis code expires in 10 minutes.'
      )
    ).toBe('731904');

    expect(
      extractEmailOtp(
        'Security code for your account',
        'Use code 518-294 to sign in. Visit https://example.com/verify/999999 for help.'
      )
    ).toBe('518-294');

    expect(
      extractEmailOtp(
        'Use 328206 to set up recovery email',
        'Google Account: Use 328206 to set up recovery email.'
      )
    ).toBe('328206');
  });

  it('ignores non-OTP emails, postcodes, order numbers, and standalone 4-digit years', () => {
    expect(
      extractEmailOtp(
        '2026 年度账单已生成',
        '感谢您在 2026 年使用我们的服务，详情请登录官网查看。'
      )
    ).toBeNull();

    expect(
      extractEmailOtp(
        'Your verification notice',
        'Copyright 2026 Example Corp. Please visit https://example.com/2026/123456'
      )
    ).toBeNull();

    // Real false-positive sample #1: marketing email mentioning "Claude Code" + Singapore postcode
    expect(
      extractEmailOtp(
        'Welcome to ego lite',
        'ego lite is a browser built for AI agents. Give your Claude Code, Codex, or Cursor a real browser.\n---\nCitro Labs Pte. Ltd., 67 Ayer Rajah Crescent, #02-10, Singapore 139950'
      )
    ).toBeNull();

    // Real false-positive sample #2: shipping notification with order number
    expect(
      extractEmailOtp(
        'Bawodu发货通知，订单号 1764，日期 2026-12-06',
        '您的订单号 1764 已发货，感谢支持。'
      )
    ).toBeNull();
  });
});

describe('EmailCredentialStore persistence & encryption', () => {
  it('encrypts auth codes on disk and restores accounts across restarts', () => {
    const filePath = createTempPath('email-accounts.json');
    const cipher = createFakeCipher(true);

    const store1 = new EmailCredentialStore(filePath, cipher);
    const saved = store1.upsertAccount({
      email: 'alice@qq.com',
      label: 'QQ 邮箱 (alice@qq.com)',
      provider: 'qq',
      host: 'imap.qq.com',
      port: 993,
      secure: true,
      authCode: 'abcd-efgh-ijkl-mnop'
    });
    store1.updateLastSeenUid(saved.id, 42);

    // Ensure raw plaintext auth code never appears on disk
    const rawOnDisk = fs.readFileSync(filePath, 'utf-8');
    expect(rawOnDisk).not.toContain('abcd-efgh-ijkl-mnop');

    // Re-open in a fresh instance simulating app restart
    const store2 = new EmailCredentialStore(filePath, cipher);
    const accounts = store2.listAccounts();
    expect(accounts).toHaveLength(1);
    expect(accounts[0].email).toBe('alice@qq.com');
    expect(accounts[0].lastSeenUid).toBe(42);
    expect(store2.getDecryptedAuthCode(saved.id)).toBe('abcd-efgh-ijkl-mnop');

    expect(store2.removeAccount(saved.id)).toBe(true);
    expect(store2.listAccounts()).toHaveLength(0);
  });

  it('refuses to save credentials when OS encryption is unavailable', () => {
    const filePath = createTempPath('email-accounts-unavail.json');
    const store = new EmailCredentialStore(filePath, createFakeCipher(false));
    expect(() =>
      store.upsertAccount({
        email: 'bob@163.com',
        label: '163',
        provider: '163',
        host: 'imap.163.com',
        port: 993,
        secure: true,
        authCode: 'secret'
      })
    ).toThrow(/safeStorage/);
  });
});

describe('LocalStore email messages', () => {
  it('deduplicates, marks read, and cleans up messages by account', () => {
    const filePath = createTempPath('phone-bridge-data.json');
    const store = new LocalStore(filePath);
    expect(store.getSettings().autoCopyEmailOtp).toBe(true);

    const added1 = store.mergeEmailMessages(
      [
        {
          id: 'acc1:101',
          accountId: 'acc1',
          accountEmail: 'alice@qq.com',
          uid: 101,
          from: 'GitHub',
          subject: 'Verify 123456',
          snippet: 'Your code is 123456',
          textBody: 'Your code is 123456',
          receivedAt: '2026-12-06T06:00:00.000Z',
          read: false,
          extractedOtp: '123456',
          isOtpEmail: true
        }
      ],
      false
    );
    expect(added1).toHaveLength(1);

    // Duplicate merge should add nothing
    const added2 = store.mergeEmailMessages(added1, false);
    expect(added2).toHaveLength(0);

    store.markEmailRead('acc1:101');
    expect(store.getEmailMessages()[0].read).toBe(true);

    store.removeEmailMessagesByAccount('acc1');
    expect(store.getEmailMessages()).toHaveLength(0);
  });
});
