import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { EmailProviderId } from '../../shared/types';

export interface SecretCipher {
  isAvailable(): boolean;
  encrypt(plainText: string): string;
  decrypt(cipherTextBase64: string): string;
}

export interface StoredEmailAccount {
  id: string;
  email: string;
  label: string;
  provider: EmailProviderId;
  host: string;
  port: number;
  secure: boolean;
  enabled: boolean;
  encryptedAuthCode: string;
  lastSeenUid: number;
  createdAt: string;
}

interface CredentialFileData {
  version: 1;
  accounts: StoredEmailAccount[];
}

export class EmailCredentialStore {
  private readonly filePath: string;
  private readonly cipher: SecretCipher;
  private accounts: StoredEmailAccount[] = [];

  constructor(filePath: string, cipher: SecretCipher) {
    this.filePath = filePath;
    this.cipher = cipher;
    this.accounts = this.load();
  }

  private load(): StoredEmailAccount[] {
    try {
      if (!fs.existsSync(this.filePath)) return [];
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Partial<CredentialFileData>;
      if (!Array.isArray(parsed.accounts)) return [];
      return parsed.accounts.filter(
        (a): a is StoredEmailAccount =>
          Boolean(
            a &&
              typeof a.id === 'string' &&
              typeof a.email === 'string' &&
              typeof a.host === 'string' &&
              typeof a.port === 'number' &&
              typeof a.encryptedAuthCode === 'string'
          )
      );
    } catch {
      return [];
    }
  }

  private save(): void {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const payload: CredentialFileData = {
      version: 1,
      accounts: this.accounts
    };
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.filePath);
  }

  listAccounts(): StoredEmailAccount[] {
    return this.accounts.map((a) => ({ ...a }));
  }

  getAccount(id: string): StoredEmailAccount | null {
    const found = this.accounts.find((a) => a.id === id);
    return found ? { ...found } : null;
  }

  upsertAccount(params: {
    id?: string;
    email: string;
    label: string;
    provider: EmailProviderId;
    host: string;
    port: number;
    secure: boolean;
    authCode: string;
    enabled?: boolean;
    lastSeenUid?: number;
  }): StoredEmailAccount {
    if (!this.cipher.isAvailable()) {
      throw new Error('系统安全加密组件（safeStorage）当前不可用，无法安全保存邮箱授权码。');
    }

    const normalizedEmail = params.email.trim().toLowerCase();
    const existing =
      (params.id ? this.accounts.find((a) => a.id === params.id) : undefined) ??
      this.accounts.find(
        (a) => a.email.toLowerCase() === normalizedEmail && a.host.toLowerCase() === params.host.trim().toLowerCase()
      );

    const encryptedAuthCode = this.cipher.encrypt(params.authCode);
    if (existing) {
      existing.email = params.email.trim();
      existing.label = params.label.trim() || params.email.trim();
      existing.provider = params.provider;
      existing.host = params.host.trim();
      existing.port = params.port;
      existing.secure = params.secure;
      existing.encryptedAuthCode = encryptedAuthCode;
      existing.enabled = params.enabled ?? true;
      if (typeof params.lastSeenUid === 'number') {
        existing.lastSeenUid = params.lastSeenUid;
      }
      this.save();
      return { ...existing };
    }

    const created: StoredEmailAccount = {
      id: params.id || `mail-${crypto.randomUUID().slice(0, 8)}`,
      email: params.email.trim(),
      label: params.label.trim() || params.email.trim(),
      provider: params.provider,
      host: params.host.trim(),
      port: params.port,
      secure: params.secure,
      enabled: params.enabled ?? true,
      encryptedAuthCode,
      lastSeenUid: params.lastSeenUid ?? 0,
      createdAt: new Date().toISOString()
    };

    this.accounts.push(created);
    this.save();
    return { ...created };
  }

  updateLastSeenUid(accountId: string, uid: number): void {
    const target = this.accounts.find((a) => a.id === accountId);
    if (!target || uid <= target.lastSeenUid) return;
    target.lastSeenUid = uid;
    this.save();
  }

  removeAccount(accountId: string): boolean {
    const before = this.accounts.length;
    this.accounts = this.accounts.filter((a) => a.id !== accountId);
    if (this.accounts.length !== before) {
      this.save();
      return true;
    }
    return false;
  }

  getDecryptedAuthCode(accountId: string): string | null {
    const target = this.accounts.find((a) => a.id === accountId);
    if (!target) return null;
    if (!this.cipher.isAvailable()) return null;
    try {
      return this.cipher.decrypt(target.encryptedAuthCode);
    } catch {
      return null;
    }
  }
}
