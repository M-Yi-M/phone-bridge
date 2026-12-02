import { contextBridge, ipcRenderer } from 'electron';
import {
  AirPlayConfig,
  AppSettings,
  AppStateSnapshot,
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
  respondCall: (uid: number, action: 'positive' | 'negative') => Promise<void>;
  startAirPlay: () => Promise<void>;
  stopAirPlay: () => Promise<void>;
  checkAirPlayEnv: () => Promise<void>;
  updateAirPlayConfig: (config: AirPlayConfig) => Promise<void>;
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
  respondCall: (uid, action) => ipcRenderer.invoke('pb:respond-call', uid, action),
  startAirPlay: () => ipcRenderer.invoke('pb:start-airplay'),
  stopAirPlay: () => ipcRenderer.invoke('pb:stop-airplay'),
  checkAirPlayEnv: () => ipcRenderer.invoke('pb:check-airplay-env'),
  updateAirPlayConfig: (config) => ipcRenderer.invoke('pb:update-airplay-config', config),
  updateSettings: (patch) => ipcRenderer.invoke('pb:update-settings', patch),
  clearAllHistory: () => ipcRenderer.invoke('pb:clear-all-history'),
  triggerMockAction: (action) => ipcRenderer.invoke('pb:trigger-mock', action),
  openBluetoothSettings: () => ipcRenderer.invoke('pb:open-bluetooth-settings'),
  openExternalUrl: (url) => ipcRenderer.invoke('pb:open-external-url', url),
  copyToClipboard: (text) => ipcRenderer.invoke('pb:copy-clipboard', text),
  minimizeToTray: () => ipcRenderer.invoke('pb:minimize-to-tray')
};

contextBridge.exposeInMainWorld('phoneBridge', api);
