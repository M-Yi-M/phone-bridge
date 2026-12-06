import { EventEmitter } from 'node:events';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import {
  EMAIL_PROVIDER_PRESETS,
  extractEmailOtp
} from '../../shared/otp';
import {
  EmailAccountInput,
  EmailAccountPublic,
  EmailAccountStatus,
  EmailMessage
} from '../../shared/types';
import { EmailCredentialStore, StoredEmailAccount } from './EmailCredentialStore';

const INITIAL_FETCH_LIMIT = 25;
const INCREMENTAL_FETCH_LIMIT = 30;
const POLL_INTERVAL_MS = 15_000;
const MAX_BODY_CHARS = 8_000;

interface AccountRuntimeState {
  status: EmailAccountStatus;
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface EmailSyncBatchEvent {
  account: EmailAccountPublic;
  messages: EmailMessage[];
  isInitialSync: boolean;
}

function stripHtmlToPlainText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h[1-6])\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function formatFriendlyImapError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '未知错误');
  const lower = raw.toLowerCase();
  if (lower.includes('unsafe login')) {
    return '邮箱拒绝了不安全登录，请确认已开启 IMAP 服务并使用客户端授权码（网易 163/126 需在设置中开启 IMAP）。';
  }
  if (
    lower.includes('authentication') ||
    lower.includes('login') ||
    lower.includes('invalid credentials') ||
    lower.includes('command failed')
  ) {
    return '账号或授权码验证失败：请确认填写的是邮箱「IMAP 授权码 / 客户端专用密码」（而非网页登录密码），且已开启 IMAP 服务。';
  }
  if (lower.includes('enotfound') || lower.includes('eai_again')) {
    return '无法解析 IMAP 服务器地址，请检查网络连接或服务器主机名是否正确。';
  }
  if (lower.includes('etimedout') || lower.includes('timeout')) {
    return '连接 IMAP 服务器超时，请检查网络或代理设置后重试。';
  }
  if (lower.includes('econnrefused')) {
    return 'IMAP 服务器拒绝连接，请检查服务器地址和端口（通常为 993 SSL）。';
  }
  return raw.slice(0, 180);
}

function resolveConnectionConfig(input: EmailAccountInput): {
  host: string;
  port: number;
  secure: boolean;
  label: string;
} {
  const preset = EMAIL_PROVIDER_PRESETS.find((p) => p.id === input.provider);
  const host = (input.host?.trim() || preset?.host || '').trim();
  const port = input.port && input.port > 0 && input.port <= 65535 ? input.port : preset?.port ?? 993;
  const secure = typeof input.secure === 'boolean' ? input.secure : preset?.secure ?? true;
  const label = input.label?.trim() || (preset && preset.id !== 'custom' ? `${preset.name} (${input.email.trim()})` : input.email.trim());

  if (!host) {
    throw new Error('请填写 IMAP 服务器地址（例如 imap.qq.com）。');
  }
  return { host, port, secure, label };
}

export class EmailOtpService extends EventEmitter {
  private readonly credStore: EmailCredentialStore;
  private readonly runtime = new Map<string, AccountRuntimeState>();
  private readonly inFlightAccounts = new Set<string>();
  private pollTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(credStore: EmailCredentialStore) {
    super();
    this.credStore = credStore;
    for (const acc of this.credStore.listAccounts()) {
      this.runtime.set(acc.id, {
        status: acc.enabled ? 'connecting' : 'paused',
        lastSyncAt: null,
        lastError: null
      });
    }
  }

  getAccounts(): EmailAccountPublic[] {
    return this.credStore.listAccounts().map((acc) => this.toPublicAccount(acc));
  }

  isSyncing(): boolean {
    return this.inFlightAccounts.size > 0;
  }

  start(): void {
    this.stopped = false;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
    }
    if (this.credStore.listAccounts().length > 0) {
      void this.syncAllNow();
    }
    this.pollTimer = setInterval(() => {
      if (this.stopped) return;
      void this.syncAllNow();
    }, POLL_INTERVAL_MS);
  }

  stopAll(): void {
    this.stopped = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async addAccount(input: EmailAccountInput): Promise<{ ok: boolean; account?: EmailAccountPublic; error?: string }> {
    const email = (input.email || '').trim();
    const authCode = (input.authCode || '').trim();
    if (!email || !email.includes('@')) {
      return { ok: false, error: '请输入有效的邮箱地址。' };
    }
    if (!authCode) {
      return { ok: false, error: '请输入邮箱 IMAP 授权码或客户端专用密码。' };
    }

    let resolved: ReturnType<typeof resolveConnectionConfig>;
    try {
      resolved = resolveConnectionConfig(input);
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '服务器配置无效' };
    }

    // Verify IMAP connectivity before persisting credentials
    try {
      const testClient = this.createImapClient({
        email,
        authCode,
        host: resolved.host,
        port: resolved.port,
        secure: resolved.secure
      });
      await testClient.connect();
      const lock = await testClient.getMailboxLock('INBOX', { readOnly: true });
      lock.release();
      await testClient.logout().catch(() => {});
    } catch (err) {
      return { ok: false, error: formatFriendlyImapError(err) };
    }

    try {
      const stored = this.credStore.upsertAccount({
        email,
        label: resolved.label,
        provider: input.provider,
        host: resolved.host,
        port: resolved.port,
        secure: resolved.secure,
        authCode,
        enabled: true
      });
      this.runtime.set(stored.id, {
        status: 'connecting',
        lastSyncAt: null,
        lastError: null
      });
      this.emit('accounts_changed');

      // Initial history fetch (does not trigger toast or auto-copy)
      await this.syncAccount(stored.id, true);
      return { ok: true, account: this.toPublicAccount(stored) };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : '保存邮箱凭据失败' };
    }
  }

  removeAccount(accountId: string): boolean {
    const removed = this.credStore.removeAccount(accountId);
    this.runtime.delete(accountId);
    this.inFlightAccounts.delete(accountId);
    if (removed) {
      this.emit('accounts_changed');
    }
    return removed;
  }

  async syncAllNow(): Promise<void> {
    const accounts = this.credStore.listAccounts().filter((a) => a.enabled);
    if (accounts.length === 0) return;
    await Promise.allSettled(accounts.map((acc) => this.syncAccount(acc.id, acc.lastSeenUid === 0)));
  }

  async syncAccount(accountId: string, forceInitial = false): Promise<void> {
    if (this.stopped || this.inFlightAccounts.has(accountId)) return;

    const stored = this.credStore.getAccount(accountId);
    if (!stored || !stored.enabled) return;

    const authCode = this.credStore.getDecryptedAuthCode(accountId);
    if (!authCode) {
      this.runtime.set(accountId, {
        status: 'error',
        lastSyncAt: this.runtime.get(accountId)?.lastSyncAt ?? null,
        lastError: '授权码解密失败，请重新添加该邮箱。'
      });
      this.emit('accounts_changed');
      return;
    }

    this.inFlightAccounts.add(accountId);
    this.emit('sync_state', true);

    const client = this.createImapClient({
      email: stored.email,
      authCode,
      host: stored.host,
      port: stored.port,
      secure: stored.secure
    });

    try {
      await client.connect();
      const lock = await client.getMailboxLock('INBOX', { readOnly: true });
      try {
        const isInitialSync = forceInitial || stored.lastSeenUid <= 0;
        const mailbox = client.mailbox;
        const totalExists = mailbox && typeof mailbox !== 'boolean' ? mailbox.exists : 0;

        let targetUids: number[] = [];
        if (totalExists > 0) {
          if (isInitialSync) {
            const startSeq = Math.max(1, totalExists - INITIAL_FETCH_LIMIT + 1);
            for await (const msg of client.fetch(`${startSeq}:*`, { uid: true })) {
              if (msg.uid > 0) targetUids.push(msg.uid);
            }
          } else {
            const range = `${stored.lastSeenUid + 1}:*`;
            const searched = await client.search({ uid: range }, { uid: true });
            const uids = Array.isArray(searched) ? searched : [];
            targetUids = uids
              .filter((uid) => uid > stored.lastSeenUid)
              .sort((a, b) => a - b)
              .slice(-INCREMENTAL_FETCH_LIMIT);
          }
        }

        const fetchedMessages: EmailMessage[] = [];
        let maxUid = stored.lastSeenUid;

        if (targetUids.length > 0) {
          const uidRange = targetUids.join(',');
          for await (const msg of client.fetch(uidRange, { uid: true, source: true, internalDate: true }, { uid: true })) {
            if (msg.uid > maxUid) {
              maxUid = msg.uid;
            }
            if (!msg.source) continue;
            const parsed = await this.parseRawEmail(stored, msg.uid, msg.source, msg.internalDate);
            if (parsed) {
              fetchedMessages.push(parsed);
            }
          }
        }

        if (maxUid > stored.lastSeenUid) {
          this.credStore.updateLastSeenUid(accountId, maxUid);
        }

        this.runtime.set(accountId, {
          status: 'connected',
          lastSyncAt: new Date().toISOString(),
          lastError: null
        });

        const updatedAccount = this.toPublicAccount(this.credStore.getAccount(accountId) ?? stored);
        if (fetchedMessages.length > 0) {
          const batch: EmailSyncBatchEvent = {
            account: updatedAccount,
            messages: fetchedMessages,
            isInitialSync
          };
          this.emit('new_emails', batch);
        }
        this.emit('accounts_changed');
      } finally {
        lock.release();
      }
      await client.logout().catch(() => {});
    } catch (err) {
      this.runtime.set(accountId, {
        status: 'error',
        lastSyncAt: this.runtime.get(accountId)?.lastSyncAt ?? null,
        lastError: formatFriendlyImapError(err)
      });
      this.emit('accounts_changed');
    } finally {
      this.inFlightAccounts.delete(accountId);
      this.emit('sync_state', this.inFlightAccounts.size > 0);
    }
  }

  private createImapClient(params: {
    email: string;
    authCode: string;
    host: string;
    port: number;
    secure: boolean;
  }): ImapFlow {
    return new ImapFlow({
      host: params.host,
      port: params.port,
      secure: params.secure,
      auth: {
        user: params.email,
        pass: params.authCode
      },
      // RFC 2971 IMAP ID: required by NetEase 163/126 mail servers to avoid "Unsafe Login" rejection
      clientInfo: {
        name: 'PhoneBridge',
        version: '0.1.0',
        vendor: 'PhoneBridge'
      },
      logger: false,
      connectionTimeout: 15_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000
    });
  }

  private async parseRawEmail(
    account: StoredEmailAccount,
    uid: number,
    source: Buffer,
    internalDate?: Date | string
  ): Promise<EmailMessage | null> {
    try {
      const parsed = await simpleParser(source);
      const fromText = parsed.from?.text?.trim() || '未知发件人';
      const subject = (parsed.subject || '（无主题）').trim();

      let textBody = (parsed.text || '').trim();
      if (!textBody && typeof parsed.html === 'string' && parsed.html.trim()) {
        textBody = stripHtmlToPlainText(parsed.html);
      }
      textBody = textBody.replace(/\r\n/g, '\n').trim().slice(0, MAX_BODY_CHARS);

      const snippet = textBody.replace(/\s+/g, ' ').slice(0, 140) || subject;
      const extractedOtp = extractEmailOtp(subject, textBody);
      const receivedDate =
        parsed.date instanceof Date
          ? parsed.date
          : internalDate instanceof Date
            ? internalDate
            : typeof internalDate === 'string' && !Number.isNaN(Date.parse(internalDate))
              ? new Date(internalDate)
              : new Date();

      return {
        id: `${account.id}:${uid}`,
        accountId: account.id,
        accountEmail: account.email,
        uid,
        from: fromText,
        subject,
        snippet,
        textBody,
        receivedAt: receivedDate.toISOString(),
        read: false,
        extractedOtp,
        isOtpEmail: Boolean(extractedOtp)
      };
    } catch {
      return null;
    }
  }

  private toPublicAccount(acc: StoredEmailAccount): EmailAccountPublic {
    const rt = this.runtime.get(acc.id);
    return {
      id: acc.id,
      email: acc.email,
      label: acc.label,
      provider: acc.provider,
      host: acc.host,
      port: acc.port,
      secure: acc.secure,
      enabled: acc.enabled,
      status: rt?.status ?? (acc.enabled ? 'connecting' : 'paused'),
      lastSyncAt: rt?.lastSyncAt ?? null,
      lastError: rt?.lastError ?? null
    };
  }
}
