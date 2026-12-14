import { subscribe } from './events';
import { contextBridge, ipcRenderer } from 'electron';
import type { ViewerAPI } from '../shared/home-viewer';
const api: ViewerAPI = {
  request: (operation, value) => ipcRenderer.invoke('home-viewer:request', operation, value),
  send: (id, data) => ipcRenderer.send('home-viewer:send', id, data),
  ack: (id, sequence) => ipcRenderer.send('home-viewer:ack', id, sequence),
  subscribe: subscribe('home-viewer:event'),
};
contextBridge.exposeInMainWorld('homeViewer', api);
