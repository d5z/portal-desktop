import { ipcRenderer } from 'electron';
import type { DesktopEvents, DesktopRequests, DesktopResult } from '../shared/host/ipc';

export function invoke<K extends keyof DesktopRequests>(
  channel: K,
  ...args: Parameters<DesktopRequests[K]>
): Promise<DesktopResult<K>> {
  return ipcRenderer.invoke(channel, ...args);
}

/** Bind the channel in preload. Never expose ipcRenderer or the Electron event to the page. */
export function subscribe<K extends keyof DesktopEvents>(channel: K) {
  return (callback: (...payload: DesktopEvents[K]) => void) => {
    const listener = (_event: unknown, ...payload: DesktopEvents[K]) => callback(...payload);
    ipcRenderer.on(channel, listener);
    return () => {
      ipcRenderer.removeListener(channel, listener);
    };
  };
}
