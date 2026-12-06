export type DevicePlatform = 'ios' | 'android' | 'mock';
export type ConnectionTransport = 'ble-ancs' | 'lan-wifi' | 'mock';

export interface DeviceInfo {
  id: string;
  name: string;
  platform: DevicePlatform;
  connected: boolean;
  paired: boolean;
  batteryLevel: number | null;
  lastSeenAt: string;
  transport: ConnectionTransport;
  ancsReady?: boolean;
  errorHint?: string;
}

export type NotificationCategory =
  | 'other'
  | 'incoming_call'
  | 'missed_call'
  | 'voicemail'
  | 'social'
  | 'schedule'
  | 'email'
  | 'news'
  | 'health_fitness'
  | 'business_finance'
  | 'location'
  | 'entertainment';

export interface PhoneNotification {
  uid: number;
  deviceId: string;
  appId: string;
  appName: string;
  category: NotificationCategory;
  title: string;
  subtitle?: string;
  message: string;
  timestamp: string;
  read: boolean;
  dismissed: boolean;
  positiveActionLabel?: string;
  negativeActionLabel?: string;
}

export interface SmsMessage {
  id: string;
  uid: number;
  sender: string;
  body: string;
  timestamp: string;
  read: boolean;
  extractedOtp?: string | null;
  direction?: 'incoming' | 'outgoing';
  status?: 'sending' | 'sent' | 'failed';
}

export interface SmsThread {
  threadId: string;
  sender: string;
  phoneNumber?: string;
  messages: SmsMessage[];
  unreadCount: number;
  lastMessageAt: string;
  lastMessagePreview: string;
}

export type CallStatus = 'ringing' | 'dialing' | 'answered' | 'declined' | 'missed' | 'ended';

export interface CallRecord {
  id: string;
  uid: number;
  caller: string;
  subtitle?: string;
  status: CallStatus;
  startedAt: string;
  endedAt?: string;
  durationSec: number;
  direction?: 'incoming' | 'outgoing';
  phoneNumber?: string;
}

export interface ActionResult {
  ok: boolean;
  error?: string;
  messageId?: string;
  callId?: string;
}

export interface ContactItem {
  id: string;
  name: string;
  phones: string[];
}

export interface AndroidLanStatus {
  running: boolean;
  port: number;
  urls: string[];
  pairingCode: string;
  connectedDevice: {
    id: string;
    name: string;
    batteryLevel: number | null;
    lastSeenAt: string;
  } | null;
  lastError: string | null;
}

export type EmailProviderId =
  | 'qq'
  | '163'
  | '126'
  | 'aliyun'
  | 'aliyun_enterprise'
  | 'qq_exmail'
  | 'custom';

export type EmailAccountStatus = 'connected' | 'connecting' | 'error' | 'paused';

export interface EmailAccountPublic {
  id: string;
  email: string;
  label: string;
  provider: EmailProviderId;
  host: string;
  port: number;
  secure: boolean;
  enabled: boolean;
  status: EmailAccountStatus;
  lastSyncAt: string | null;
  lastError: string | null;
}

export interface EmailAccountInput {
  email: string;
  authCode: string;
  provider: EmailProviderId;
  label?: string;
  host?: string;
  port?: number;
  secure?: boolean;
}

export interface EmailMessage {
  id: string;
  accountId: string;
  accountEmail: string;
  uid: number;
  from: string;
  subject: string;
  snippet: string;
  textBody: string;
  receivedAt: string;
  read: boolean;
  extractedOtp: string | null;
  isOtpEmail: boolean;
}

export interface AppSettings {
  minimizeToTray: boolean;
  desktopNotifications: boolean;
  mockMode: boolean;
  lastDeviceId: string | null;
  autoCopyEmailOtp: boolean;
}

export interface AppStateSnapshot {
  devices: DeviceInfo[];
  activeDevice: DeviceInfo | null;
  notifications: PhoneNotification[];
  smsThreads: SmsThread[];
  callHistory: CallRecord[];
  contacts: ContactItem[];
  activeCall: CallRecord | null;
  androidLan: AndroidLanStatus;
  emailAccounts: EmailAccountPublic[];
  emailMessages: EmailMessage[];
  syncingEmail: boolean;
  settings: AppSettings;
  bridgeHealthy: boolean;
  bridgeStatusText: string;
  syncingHistory: boolean;
}

export type ActiveTab = 'sms' | 'calls' | 'email';

export type MockActionType =
  | 'toggle_connect'
  | 'random_battery'
  | 'send_notification'
  | 'send_sms_otp'
  | 'send_sms_chat'
  | 'incoming_call'
  | 'send_email_otp';

export interface BridgeCommand {
  type:
    | 'list_devices'
    | 'connect'
    | 'disconnect'
    | 'perform_action'
    | 'refresh_battery'
    | 'sync_history'
    | 'sync_sms_quick'
    | 'seed_known_handles'
    | 'send_sms'
    | 'dial_call'
    | 'hangup_call'
    | 'ping';
  deviceId?: string;
  uid?: number;
  action?: 'positive' | 'negative';
  handles?: string[];
  requestId?: string;
  recipient?: string;
  body?: string;
  phoneNumber?: string;
  callerName?: string;
}

export interface BridgeEvent {
  type:
    | 'ready'
    | 'pong'
    | 'device_list'
    | 'connection_state'
    | 'battery_update'
    | 'notification_added'
    | 'notification_removed'
    | 'incoming_call'
    | 'call_ended'
    | 'contacts_synced'
    | 'calls_synced'
    | 'sms_synced'
    | 'sync_status'
    | 'sms_sent'
    | 'call_dialed'
    | 'call_hangup'
    | 'log'
    | 'error';
  devices?: DeviceInfo[];
  deviceId?: string;
  deviceName?: string;
  connected?: boolean;
  ancsReady?: boolean;
  batteryLevel?: number | null;
  notification?: Omit<PhoneNotification, 'read' | 'dismissed'>;
  contacts?: ContactItem[];
  calls?: CallRecord[];
  smsList?: Array<{
    handle: string;
    sender: string;
    senderAddress?: string;
    body: string;
    timestamp: string;
  }>;
  incremental?: boolean;
  syncing?: boolean;
  uid?: number;
  caller?: string;
  subtitle?: string;
  message?: string;
  timestamp?: string;
  requestId?: string;
  success?: boolean;
  recipient?: string;
  body?: string;
  handle?: string;
  phoneNumber?: string;
  callerName?: string;
  error?: string;
}
