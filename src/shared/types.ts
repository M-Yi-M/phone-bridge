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
}

export interface SmsThread {
  threadId: string;
  sender: string;
  messages: SmsMessage[];
  unreadCount: number;
  lastMessageAt: string;
  lastMessagePreview: string;
}

export type CallStatus = 'ringing' | 'answered' | 'declined' | 'missed' | 'ended';

export interface CallRecord {
  id: string;
  uid: number;
  caller: string;
  subtitle?: string;
  status: CallStatus;
  startedAt: string;
  endedAt?: string;
  durationSec: number;
}

export interface ContactItem {
  id: string;
  name: string;
  phones: string[];
}

export interface AirPlayConfig {
  serviceName: string;
  resolution: '1920x1080' | '1280x720' | '2560x1440';
  fps: 30 | 60;
  audioEnabled: boolean;
}

export interface AirPlayStatus {
  running: boolean;
  config: AirPlayConfig;
  localIps: string[];
  bonjourInstalled: boolean;
  bonjourRunning: boolean;
  uxplayInstalled: boolean;
  uxplayPath: string | null;
  connectedClient: string | null;
  logs: string[];
  lastError: string | null;
}

export interface AppSettings {
  minimizeToTray: boolean;
  desktopNotifications: boolean;
  mockMode: boolean;
  lastDeviceId: string | null;
  airplay: AirPlayConfig;
}

export interface AppStateSnapshot {
  devices: DeviceInfo[];
  activeDevice: DeviceInfo | null;
  notifications: PhoneNotification[];
  smsThreads: SmsThread[];
  callHistory: CallRecord[];
  contacts: ContactItem[];
  activeCall: CallRecord | null;
  airplay: AirPlayStatus;
  settings: AppSettings;
  bridgeHealthy: boolean;
  bridgeStatusText: string;
  syncingHistory: boolean;
}

export type ActiveTab = 'sms' | 'calls' | 'mirror';

export type MockActionType =
  | 'toggle_connect'
  | 'random_battery'
  | 'send_notification'
  | 'send_sms_otp'
  | 'send_sms_chat'
  | 'incoming_call'
  | 'toggle_airplay_client';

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
    | 'ping';
  deviceId?: string;
  uid?: number;
  action?: 'positive' | 'negative';
  handles?: string[];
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
}
