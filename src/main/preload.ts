import { contextBridge, ipcRenderer } from 'electron';
import {
  ActionResult,
  AndroidLanStatus,
  AppSettings,
  AppStateSnapshot,
  EmailAccountInput,
  EmailAccountPublic,
  MockActionType
} from '../shared/types';

export interface PhoneBridgeApi {
  getState: () => Promise<AppStateSnapshot>;
  onStateChange: (listener: (state: AppStateSnapshot) => void) => () => void;
  listDevices: () => Promise<void>;
  connectDevice: (deviceId: string) => Promise<void>;
  disconnectDevice: () => Promise<void>;
  refreshBattery: () => Promise<void>;
  syncHistory: () => Promise<void>;
  dismissNotification: (uid: number) => Promise<void>;
  clearAllNotifications: () => Promise<void>;
  markThreadRead: (threadId: string) => Promise<void>;
  sendSms: (payload: {
    recipient: string;
    body: string;
    threadId?: string;
    senderName?: string;
  }) => Promise<ActionResult>;
  dialCall: (payload: { phoneNumber: string; callerName?: string }) => Promise<ActionResult>;
  hangupCall: () => Promise<ActionResult>;
  respondCall: (uid: number, action: 'positive' | 'negative') => Promise<void>;
  startAndroidLan: () => Promise<AndroidLanStatus>;
  stopAndroidLan: () => Promise<AndroidLanStatus>;
  regenerateAndroidCode: () => Promise<AndroidLanStatus>;
  addEmailAccount: (
    input: EmailAccountInput
  ) => Promise<{ ok: boolean; account?: EmailAccountPublic; error?: string }>;
  removeEmailAccount: (accountId: string) => Promise<void>;
  syncEmailsNow: () => Promise<void>;
  markEmailRead: (emailId: string) => Promise<void>;
  markAllEmailsRead: (accountId?: string) => Promise<void>;
  updateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  clearAllHistory: () => Promise<void>;
  triggerMockAction: (action: MockActionType) => Promise<void>;
  openBluetoothSettings: () => Promise<void>;
  openExternalUrl: (url: string) => Promise<void>;
  copyToClipboard: (text: string) => Promise<void>;
  minimizeToTray: () => Promise<void>;
}

const api: PhoneBridgeApi = {
  getState: () => ipcRenderer.invoke('pb:get-state'),
  onStateChange: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: AppStateSnapshot) => {
      listener(state);
    };
    ipcRenderer.on('pb:state-changed', handler);
    return () => ipcRenderer.removeListener('pb:state-changed', handler);
  },
  listDevices: () => ipcRenderer.invoke('pb:list-devices'),
  connectDevice: (deviceId) => ipcRenderer.invoke('pb:connect-device', deviceId),
  disconnectDevice: () => ipcRenderer.invoke('pb:disconnect-device'),
  refreshBattery: () => ipcRenderer.invoke('pb:refresh-battery'),
  syncHistory: () => ipcRenderer.invoke('pb:sync-history'),
  dismissNotification: (uid) => ipcRenderer.invoke('pb:dismiss-notification', uid),
  clearAllNotifications: () => ipcRenderer.invoke('pb:clear-all-notifications'),
  markThreadRead: (threadId) => ipcRenderer.invoke('pb:mark-thread-read', threadId),
  sendSms: (payload) => ipcRenderer.invoke('pb:send-sms', payload),
  dialCall: (payload) => ipcRenderer.invoke('pb:dial-call', payload),
  hangupCall: () => ipcRenderer.invoke('pb:hangup-call'),
  respondCall: (uid, action) => ipcRenderer.invoke('pb:respond-call', uid, action),
  startAndroidLan: () => ipcRenderer.invoke('pb:start-android-lan'),
  stopAndroidLan: () => ipcRenderer.invoke('pb:stop-android-lan'),
  regenerateAndroidCode: () => ipcRenderer.invoke('pb:regenerate-android-code'),
  addEmailAccount: (input) => ipcRenderer.invoke('pb:email-add-account', input),
  removeEmailAccount: (accountId) => ipcRenderer.invoke('pb:email-remove-account', accountId),
  syncEmailsNow: () => ipcRenderer.invoke('pb:email-sync-now'),
  markEmailRead: (emailId) => ipcRenderer.invoke('pb:email-mark-read', emailId),
  markAllEmailsRead: (accountId) => ipcRenderer.invoke('pb:email-mark-all-read', accountId),
  updateSettings: (patch) => ipcRenderer.invoke('pb:update-settings', patch),
  clearAllHistory: () => ipcRenderer.invoke('pb:clear-all-history'),
  triggerMockAction: (action) => ipcRenderer.invoke('pb:trigger-mock', action),
  openBluetoothSettings: () => ipcRenderer.invoke('pb:open-bluetooth-settings'),
  openExternalUrl: (url) => ipcRenderer.invoke('pb:open-external-url', url),
  copyToClipboard: (text) => ipcRenderer.invoke('pb:copy-clipboard', text),
  minimizeToTray: () => ipcRenderer.invoke('pb:minimize-to-tray')
};

contextBridge.exposeInMainWorld('phoneBridge', api);
