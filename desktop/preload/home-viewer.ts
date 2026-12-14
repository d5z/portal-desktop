import { locale } from '../shared/i18n';
import { subscribe } from './ipc';
import { contextBridge, ipcRenderer } from 'electron';
import type { ViewerAPI } from '../shared/home/viewer';
const api: ViewerAPI = {
  locale,
  request: (operation: string, value?: unknown) =>
    ipcRenderer.invoke('home-viewer:request', operation, value),
  send: (id, data) => ipcRenderer.send('home-viewer:send', id, data),
  ack: (id, sequence) => ipcRenderer.send('home-viewer:ack', id, sequence),
  subscribe: subscribe('home-viewer:event'),
};
contextBridge.exposeInMainWorld('homeViewer', api);
