import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {
  AppSettings,
  CallRecord,
  CallStatus,
  ContactItem,
  PhoneNotification,
  SmsMessage,
  SmsThread
} from '../../shared/types';
import { extractOtpCode, isSmsNotification, resolveAppDisplayName } from '../../shared/otp';

export interface PersistedData {
  notifications: PhoneNotification[];
  smsThreads: SmsThread[];
  callHistory: CallRecord[];
  contacts: ContactItem[];
  settings: AppSettings;
}

const DEFAULT_SETTINGS: AppSettings = {
  minimizeToTray: true,
  desktopNotifications: true,
  mockMode: false,
  lastDeviceId: null,
  airplay: {
    serviceName: `PhoneBridge-${os.hostname().slice(0, 12)}`,
    resolution: '1920x1080',
    fps: 60,
    audioEnabled: true
  }
};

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
        return {
          notifications: Array.isArray(parsed.notifications) ? parsed.notifications : [],
          smsThreads: Array.isArray(parsed.smsThreads) ? parsed.smsThreads : [],
          callHistory: Array.isArray(parsed.callHistory) ? parsed.callHistory : [],
          contacts: Array.isArray(parsed.contacts) ? parsed.contacts : [],
          settings: {
            ...DEFAULT_SETTINGS,
            ...(parsed.settings ?? {}),
            airplay: {
              ...DEFAULT_SETTINGS.airplay,
              ...(parsed.settings?.airplay ?? {})
            }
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
    smsList: Array<{ handle: string; sender: string; body: string; timestamp: string }>,
    markNewUnread = false
  ): SmsMessage[] {
    const newlyAdded: SmsMessage[] = [];
    for (const item of smsList) {
      const sender = (item.sender || '未知发件人').trim();
      const threadId = sender.toLowerCase();
      const msgId = `map-${item.handle}`;
      const body = item.body || '';
      const msg: SmsMessage = {
        id: msgId,
        uid: 0,
        sender,
        body,
        timestamp: item.timestamp,
        read: !markNewUnread,
        extractedOtp: extractOtpCode(body)
      };

      let thread = this.data.smsThreads.find((t) => t.threadId === threadId);
      if (!thread) {
        thread = {
          threadId,
          sender,
          messages: [msg],
          unreadCount: markNewUnread ? 1 : 0,
          lastMessageAt: msg.timestamp,
          lastMessagePreview: msg.body
        };
        this.data.smsThreads.push(thread);
        newlyAdded.push(msg);
      } else if (
        !thread.messages.some(
          (m) => m.id === msgId || (m.body === body && m.timestamp === item.timestamp)
        )
      ) {
        thread.messages.push(msg);
        thread.messages.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
        const latest = thread.messages[thread.messages.length - 1];
        thread.lastMessageAt = latest.timestamp;
        thread.lastMessagePreview = latest.body;
        if (markNewUnread) {
          thread.unreadCount += 1;
        }
        newlyAdded.push(msg);
      }
    }
    if (newlyAdded.length > 0) {
      this.save();
    }
    return newlyAdded;
  }

  getSettings(): AppSettings {
    return this.data.settings;
  }

  updateSettings(patch: Partial<AppSettings>): AppSettings {
    this.data.settings = {
      ...this.data.settings,
      ...patch,
      airplay: {
        ...this.data.settings.airplay,
        ...(patch.airplay ?? {})
      }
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
    const thread = this.data.smsThreads.find((t) => t.threadId === threadId);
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
      durationSec: 0
    };
    this.data.callHistory = [record, ...this.data.callHistory].slice(0, 150);
    this.save();
    return record;
  }

  updateCallStatus(uid: number, status: CallStatus, callId?: string): CallRecord | null {
    // Prefer exact callId match; otherwise match an active (ringing/answered) call for this uid
    // so reused ANCS uids after reconnect never mutate an already completed call record.
    const record =
      (callId ? this.data.callHistory.find((c) => c.id === callId) : undefined) ??
      this.data.callHistory.find(
        (c) => c.uid === uid && (c.status === 'ringing' || c.status === 'answered')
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

  clearAllHistory(): void {
    this.data.notifications = [];
    this.data.smsThreads = [];
    this.data.callHistory = [];
    this.save();
  }
}
