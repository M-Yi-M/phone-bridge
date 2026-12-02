import type { PhoneBridgeApi } from '../main/preload';

declare global {
  interface Window {
    phoneBridge: PhoneBridgeApi;
  }
}
