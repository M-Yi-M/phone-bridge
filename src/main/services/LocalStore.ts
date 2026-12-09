import fs from 'node:fs';
import path from 'node:path';
import {
  AppSettings,
  CallRecord,
  CallStatus,
  ContactItem,
  EmailMessage,
  PhoneNotification,
  SmsMessage,
  SmsThread
} from '../../shared/types';
import {
  extractEmailOtp,
  extractOtpCode,
  isSmsNotification,
  resolveAppDisplayName
} from '../../shared/otp';

export interface PersistedData {
  notifications: PhoneNotification[];
  smsThreads: SmsThread[];
  callHistory: CallRecord[];
  contacts: ContactItem[];
  emailMessages: EmailMessage[];
  settings: AppSettings;
}

const DEFAULT_SETTINGS: AppSettings = {
  minimizeToTray: true,
  desktopNotifications: true,
  mockMode: false,
  lastDeviceId: null,
  autoCopyEmailOtp: true
};

const PHONE_CANDIDATE_RE = /^[\d+\-\s()]{3,24}$/;

function looksLikePhoneNumber(value?: string): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  return /\d/.test(trimmed) && PHONE_CANDIDATE_RE.test(trimmed);
}

function cleanSenderAddress(value?: string): string | undefined {
  if (!value) return undefined;
  const cleaned = value.replace(/^tel:/i, '').trim();
  return /\d/.test(cleaned) ? cleaned : undefined;
}

function normalizePhoneForMatch(value?: string): string {
  if (!value) return '';
  const stripped = value.replace(/^tel:/i, '').replace(/[\s\-()]/g, '');
  return /\d/.test(stripped) ? stripped : '';
}

export class LocalStore {
  private readonly filePath: string;
  private data: PersistedData;

  constructor(filePath: string) {
    this.filePath = filePath;
    this.data = this.load();
  }

  private load(): PersistedData {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<PersistedData>;
        const rawSettings = parsed.settings as Partial<AppSettings> | undefined;
        return {
          notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
          smsThreads: Array.isArray(parsed.smsThreads) ? parsed.smsThreads : [],
          callHistory: Array.isArray(parsed.callHistory) ? parsed.callHistory : [],
          contacts: Array.isArray(parsed.contacts) ? parsed.contacts : [],
          emailMessages: Array.isArray(parsed.emailMessages)
            ? parsed.emailMessages.map((m) => {
                const reExtracted = extractEmailOtp(m.subject || '', m.textBody || m.snippet || '');
                return {
                  ...m,
                  extractedOtp: reExtracted,
                  isOtpEmail: Boolean(reExtracted)
                };
              })
            : [],
          settings: {
            minimizeToTray:
              typeof rawSettings?.minimizeToTray === 'boolean'
                ? rawSettings.minimizeToTray
                : DEFAULT_SETTINGS.minimizeToTray,
            desktopNotifications:
              typeof rawSettings?.desktopNotifications === 'boolean'
                ? rawSettings.desktopNotifications
                : DEFAULT_SETTINGS.desktopNotifications,
            mockMode:
              typeof rawSettings?.mockMode === 'boolean'
                ? rawSettings.mockMode
                : DEFAULT_SETTINGS.mockMode,
            lastDeviceId:
              typeof rawSettings?.lastDeviceId === 'string' || rawSettings?.lastDeviceId === null
                ? rawSettings.lastDeviceId
                : DEFAULT_SETTINGS.lastDeviceId,
            autoCopyEmailOtp:
              typeof rawSettings?.autoCopyEmailOtp === 'boolean'
                ? rawSettings.autoCopyEmailOtp
                : DEFAULT_SETTINGS.autoCopyEmailOtp
          }
        };
      }
    } catch {
      // Fallback to clean defaults on corrupt JSON
    }
    return {
      notifications: [],
      smsThreads: [],
      callHistory: [],
      contacts: [],
      emailMessages: [],
      settings: structuredClone(DEFAULT_SETTINGS)
    };
  }

  private save(): void {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), 'utf-8');
    fs.renameSync(tmpPath, this.filePath);
  }

  getNotifications(): PhoneNotification[] {
    return this.data.notifications.filter((n) => !n.dismissed);
  }

  getSmsThreads(): SmsThread[] {
    return [...this.data.smsThreads].sort((a, b) =>
      b.lastMessageAt.localeCompare(a.lastMessageAt)
    );
  }

  getCallHistory(): CallRecord[] {
    return [...this.data.callHistory].sort((a, b) =>
      b.startedAt.localeCompare(a.startedAt)
    );
  }

  getContacts(): ContactItem[] {
    return [...this.data.contacts];
  }

  setContacts(contacts: ContactItem[]): void {
    this.data.contacts = contacts;
    this.save();
  }

  mergeSyncedCalls(calls: CallRecord[]): void {
    const existingIds = new Set(this.data.callHistory.map((c) => c.id));
    let changed = false;
    for (const c of calls) {
      if (!existingIds.has(c.id)) {
        this.data.callHistory.push(c);
        existingIds.add(c.id);
        changed = true;
      }
    }
    if (changed) {
      this.data.callHistory = this.data.callHistory
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
        .slice(0, 200);
      this.save();
    }
  }

  mergeSyncedSms(
    smsList: Array<{
      handle: string;
      sender: string;
      senderAddress?: string;
      body: string;
      timestamp: string;
    }>,
    markNewUnread = false
  ): SmsMessage[] {
    const newlyAdded: SmsMessage[] = [];
    let updatedMetadata = false;
    for (const item of smsList) {
      const sender = (item.sender || '未知发件人').trim();
      const threadId = sender.toLowerCase();
      const resolvedPhone = cleanSenderAddress(item.senderAddress);
      const normalizedPhone = normalizePhoneForMatch(resolvedPhone);
      const msgId = `map-${item.handle}`;
      const body = item.body || '';
      const msg: SmsMessage = {
        id: msgId,
        uid: 0,
        sender,
        body,
        timestamp: item.timestamp,
        read: !markNewUnread,
        extractedOtp: extractOtpCode(body),
        direction: 'incoming'
      };

      let thread =
        this.data.smsThreads.find((t) => t.threadId.toLowerCase() === threadId) ??
        (normalizedPhone
          ? this.data.smsThreads.find(
              (t) =>
                normalizePhoneForMatch(t.phoneNumber) === normalizedPhone ||
                normalizePhoneForMatch(t.sender) === normalizedPhone
            )
          : undefined);
      if (!thread) {
        thread = {
          threadId,
          sender,
          ...(resolvedPhone ? { phoneNumber: resolvedPhone } : {}),
          messages: [msg],
          unreadCount: markNewUnread ? 1 : 0,
          lastMessageAt: msg.timestamp,
          lastMessagePreview: msg.body
        };
        this.data.smsThreads.push(thread);
        newlyAdded.push(msg);
      } else {
        if (resolvedPhone && !thread.phoneNumber) {
          thread.phoneNumber = resolvedPhone;
          updatedMetadata = true;
        }
        if (
          !thread.messages.some(
            (m) => m.id === msgId || (m.body === body && m.timestamp === item.timestamp)
          )
        ) {
          thread.messages.push(msg);
          thread.messages.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
          const latest = thread.messages[thread.messages.length - 1];
          thread.lastMessageAt = latest.timestamp;
          thread.lastMessagePreview =
            latest.direction === 'outgoing' ? `我: ${latest.body}` : latest.body;
          if (markNewUnread) {
            thread.unreadCount += 1;
          }
          newlyAdded.push(msg);
        }
      }
    }
    if (newlyAdded.length > 0 || updatedMetadata) {
      this.save();
    }
    return newlyAdded;
  }

  resolvePhoneNumberForThread(threadIdOrSender: string): string | null {
    const query = (threadIdOrSender || '').trim();
    if (!query) return null;

    const queryLower = query.toLowerCase();
    const thread = this.data.smsThreads.find(
      (t) =>
        t.threadId.toLowerCase() === queryLower ||
        t.sender.trim().toLowerCase() === queryLower
    );

    if (thread?.phoneNumber && /\d/.test(thread.phoneNumber)) {
      return thread.phoneNumber.trim();
    }

    if (looksLikePhoneNumber(query)) {
      return query;
    }

    if (thread && looksLikePhoneNumber(thread.sender)) {
      return thread.sender.trim();
    }

    const candidateNames = new Set<string>();
    if (thread?.sender) candidateNames.add(thread.sender.trim().toLowerCase());
    candidateNames.add(queryLower);

    for (const contact of this.data.contacts) {
      if (candidateNames.has(contact.name.trim().toLowerCase())) {
        const phone = contact.phones.find((p) => p && /\d/.test(p));
        if (phone) {
          return phone.trim();
        }
      }
    }

    return null;
  }

  addOutgoingSms(params: {
    threadId?: string;
    senderName?: string;
    phoneNumber: string;
    body: string;
    status?: 'sending' | 'sent' | 'failed';
  }): { thread: SmsThread; message: SmsMessage } {
    const cleanPhone = params.phoneNumber.trim();
    const senderName = params.senderName?.trim() || undefined;
    const normalizedPhone = normalizePhoneForMatch(cleanPhone);
    const now = new Date().toISOString();

    const message: SmsMessage = {
      id: `out-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      uid: 0,
      sender: '我',
      body: params.body,
      timestamp: now,
      read: true,
      extractedOtp: null,
      direction: 'outgoing',
      status: params.status ?? 'sending'
    };

    const targetThreadIdLower = params.threadId?.trim().toLowerCase();
    const senderNameLower = senderName?.toLowerCase();

    let thread =
      (targetThreadIdLower
        ? this.data.smsThreads.find((t) => t.threadId.toLowerCase() === targetThreadIdLower)
        : undefined) ??
      (normalizedPhone
        ? this.data.smsThreads.find(
            (t) =>
              normalizePhoneForMatch(t.phoneNumber) === normalizedPhone ||
              normalizePhoneForMatch(t.sender) === normalizedPhone
          )
        : undefined) ??
      (senderNameLower
        ? this.data.smsThreads.find(
            (t) =>
              t.sender.trim().toLowerCase() === senderNameLower ||
              t.threadId.toLowerCase() === senderNameLower
          )
        : undefined);

    if (!thread) {
      const displaySender = senderName || cleanPhone;
      thread = {
        threadId: (params.threadId?.trim() || displaySender).toLowerCase(),
        sender: displaySender,
        phoneNumber: cleanPhone,
        messages: [message],
        unreadCount: 0,
        lastMessageAt: now,
        lastMessagePreview: `我: ${params.body}`
      };
      this.data.smsThreads.unshift(thread);
    } else {
      if (cleanPhone && !thread.phoneNumber) {
        thread.phoneNumber = cleanPhone;
      }
      thread.messages.push(message);
      thread.lastMessageAt = now;
      thread.lastMessagePreview = `我: ${params.body}`;
    }

    this.data.smsThreads.sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
    this.save();
    return { thread, message };
  }

  updateSmsStatus(messageId: string, status: 'sending' | 'sent' | 'failed'): boolean {
    for (const thread of this.data.smsThreads) {
      const target = thread.messages.find((m) => m.id === messageId);
      if (target) {
        target.status = status;
        this.save();
        return true;
      }
    }
    return false;
  }

  getSettings(): AppSettings {
    return this.data.settings;
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    this.data.settings = {
      ...this.data.settings,
      ...patch
    };
    this.save();
    return this.data.settings;
  }

  addNotification(
    raw: Omit<PhoneNotification, 'read' | 'dismissed'>
  ): { notification: PhoneNotification; smsMessage?: SmsMessage } {
    const appName = resolveAppDisplayName(raw.appId, raw.appName);
    const notification: PhoneNotification = {
      ...raw,
      appName,
      read: false,
      dismissed: false
    };

    // Replace existing notification with same uid if present
    this.data.notifications = [
      notification,
      ...this.data.notifications.filter((n) => n.uid !== notification.uid)
    ].slice(0, 200);

    let smsMessage: SmsMessage | undefined;
    if (isSmsNotification(raw.appId, appName)) {
      smsMessage = this.ingestSmsFromNotification(notification);
    }

    this.save();
    return { notification, smsMessage };
  }

  private ingestSmsFromNotification(n: PhoneNotification): SmsMessage {
    const sender = (n.title || '未知发件人').trim();
    const threadId = sender.toLowerCase();
    const body = n.message || n.subtitle || '';
    const extractedOtp = extractOtpCode(body);

    const msg: SmsMessage = {
      id: `${n.uid}-${n.timestamp}`,
      uid: n.uid,
      sender,
      body,
      timestamp: n.timestamp,
      read: false,
      extractedOtp
    };

    const existing = this.data.smsThreads.find((t) => t.threadId === threadId);
    if (existing) {
      if (
        !existing.messages.some(
          (m) =>
            (m.uid === msg.uid && m.body === msg.body) ||
            (m.body === msg.body && m.timestamp === msg.timestamp)
        )
      ) {
        existing.messages.push(msg);
        existing.unreadCount += 1;
        existing.lastMessageAt = msg.timestamp;
        existing.lastMessagePreview = msg.body;
      }
    } else {
      this.data.smsThreads.unshift({
        threadId,
        sender,
        messages: [msg],
        unreadCount: 1,
        lastMessageAt: msg.timestamp,
        lastMessagePreview: msg.body
      });
    }

    return msg;
  }

  dismissNotification(uid: number): void {
    const target = this.data.notifications.find((n) => n.uid === uid);
    if (target) {
      target.dismissed = true;
      target.read = true;
      this.save();
    }
  }

  clearAllNotifications(): number[] {
    const activeUids = this.data.notifications
      .filter((n) => !n.dismissed)
      .map((n) => n.uid);
    for (const n of this.data.notifications) {
      n.dismissed = true;
      n.read = true;
    }
    this.save();
    return activeUids;
  }

  markThreadRead(threadId: string): void {
    const targetLower = threadId.toLowerCase();
    const thread = this.data.smsThreads.find((t) => t.threadId.toLowerCase() === targetLower);
    if (thread) {
      if (thread.unreadCount > 0 || thread.messages.some((m) => !m.read)) {
        thread.unreadCount = 0;
        for (const m of thread.messages) {
          m.read = true;
        }
        this.save();
      }
    }
  }

  addIncomingCall(uid: number, caller: string, subtitle?: string, timestamp?: string): CallRecord {
    const now = timestamp || new Date().toISOString();
    const record: CallRecord = {
      id: `call-${uid}-${now}-${Math.random().toString(36).slice(2, 6)}`,
      uid,
      caller: caller || '未知来电',
      subtitle,
      status: 'ringing',
      startedAt: now,
      durationSec: 0,
      direction: 'incoming'
    };
    this.data.callHistory = [record, ...this.data.callHistory].slice(0, 150);
    this.save();
    return record;
  }

  addOutgoingCall(phoneNumber: string, callerName?: string): CallRecord {
    const cleanPhone = phoneNumber.trim();
    const trimmedName = callerName?.trim();
    const now = new Date().toISOString();
    let uid = Date.now() % 100000000 || 1;
    const usedUids = new Set(this.data.callHistory.map((c) => c.uid));
    while (usedUids.has(uid)) {
      uid = (uid + 1) % 100000000 || 1;
    }
    const record: CallRecord = {
      id: `call-out-${uid}-${now}-${Math.random().toString(36).slice(2, 6)}`,
      uid,
      caller: trimmedName || cleanPhone,
      subtitle: trimmedName ? cleanPhone : '电脑发起外呼',
      status: 'dialing',
      startedAt: now,
      durationSec: 0,
      direction: 'outgoing',
      phoneNumber: cleanPhone
    };
    this.data.callHistory = [record, ...this.data.callHistory].slice(0, 150);
    this.save();
    return record;
  }

  updateCallStatus(uid: number, status: CallStatus, callId?: string): CallRecord | null {
    // Prefer exact callId match; otherwise match an active (ringing/dialing/answered) call for this uid
    // so reused ANCS uids after reconnect never mutate an already completed call record.
    const record =
      (callId ? this.data.callHistory.find((c) => c.id === callId) : undefined) ??
      this.data.callHistory.find(
        (c) =>
          c.uid === uid &&
          (c.status === 'ringing' || c.status === 'dialing' || c.status === 'answered')
      );
    if (!record) return null;
    record.status = status;
    if (status === 'declined' || status === 'missed' || status === 'ended') {
      record.endedAt = new Date().toISOString();
      const startMs = Date.parse(record.startedAt);
      const endMs = Date.parse(record.endedAt);
      if (!Number.isNaN(startMs) && !Number.isNaN(endMs) && endMs >= startMs) {
        record.durationSec = Math.round((endMs - startMs) / 1000);
      }
    }
    this.save();
    return record;
  }

  getEmailMessages(): EmailMessage[] {
    return [...this.data.emailMessages].sort((a, b) =>
      b.receivedAt.localeCompare(a.receivedAt)
    );
  }

  mergeEmailMessages(incoming: EmailMessage[], markRead = false): EmailMessage[] {
    const existingIds = new Set(this.data.emailMessages.map((m) => m.id));
    const newlyAdded: EmailMessage[] = [];
    for (const item of incoming) {
      if (existingIds.has(item.id)) continue;
      const normalized: EmailMessage = {
        ...item,
        read: markRead ? true : item.read
      };
      this.data.emailMessages.push(normalized);
      existingIds.add(normalized.id);
      newlyAdded.push(normalized);
    }
    if (newlyAdded.length > 0) {
      this.data.emailMessages = this.data.emailMessages
        .sort((a, b) => b.receivedAt.localeCompare(a.receivedAt))
        .slice(0, 200);
      this.save();
    }
    return newlyAdded;
  }

  markEmailRead(emailId: string): void {
    const target = this.data.emailMessages.find((m) => m.id === emailId);
    if (target && !target.read) {
      target.read = true;
      this.save();
    }
  }

  markAllEmailsRead(accountId?: string): void {
    let changed = false;
    for (const m of this.data.emailMessages) {
      if (accountId && m.accountId !== accountId) continue;
      if (!m.read) {
        m.read = true;
        changed = true;
      }
    }
    if (changed) {
      this.save();
    }
  }

  removeEmailMessagesByAccount(accountId: string): void {
    const before = this.data.emailMessages.length;
    this.data.emailMessages = this.data.emailMessages.filter((m) => m.accountId !== accountId);
    if (this.data.emailMessages.length !== before) {
      this.save();
    }
  }

  clearAllHistory(): void {
    this.data.notifications = [];
    this.data.smsThreads = [];
    this.data.callHistory = [];
    this.data.emailMessages = [];
    this.save();
  }
}
