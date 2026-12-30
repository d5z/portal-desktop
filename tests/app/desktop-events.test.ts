import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import { sendDesktopEvent } from '../../desktop/main/app/events';
import type { DesktopAPI } from '../../desktop/shared/types';
import type { PluginWindowAPI } from '../../desktop/shared/plugins/manifest';
import type { ViewerAPI } from '../../desktop/shared/home/viewer';

const bridge = vi.hoisted(() => ({ exposeInMainWorld: vi.fn() }));
const notifications = new EventEmitter();
vi.mock('electron', () => ({ contextBridge: bridge, ipcRenderer: notifications, webUtils: {} }));

const target = {
  isDestroyed: () => false,
  mainFrame: { isDestroyed: () => false, detached: false },
  send(channel: string, ...payload: unknown[]) {
    notifications.emit(channel, { sender: 'private electron event' }, ...payload);
  },
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  bridge.exposeInMainWorld.mockClear();
  notifications.removeAllListeners();
});

it('skips a lost renderer and resumes notifications on the replacement frame', () => {
  const send = vi.fn();
  const contents = { ...target, send, mainFrame: { isDestroyed: () => true, detached: false } };
  const notify = () => sendDesktopEvent(contents, 'beings:notification-open');
  notify();
  contents.mainFrame = { isDestroyed: () => false, detached: true };
  notify();
  expect(send).not.toHaveBeenCalled();
  contents.mainFrame = target.mainFrame;
  notify();
  contents.isDestroyed = () => true;
  notify();
  expect(send).toHaveBeenCalledExactlyOnceWith('beings:notification-open');
});

it('forwards only public payloads and releases each subscription independently', async () => {
  vi.stubGlobal('process', { ...process, isMainFrame: true });
  await import('../../desktop/preload/preload');
  const [name, api] = bridge.exposeInMainWorld.mock.calls[0] as [string, DesktopAPI];
  expect(name).toBe('beings');
  const changed = vi.fn();
  const first = api.onChatSessionsChanged!(changed);
  const second = api.onChatSessionsChanged!(changed);
  const open = vi.fn();
  const stop = api.onNotificationOpen(open);
  sendDesktopEvent(target, 'beings:notification-open');
  expect(open.mock.calls).toEqual([[]]);
  first();
  first();
  sendDesktopEvent(target, 'beings:chat-sessions-changed', 'example', false);
  expect(changed.mock.calls).toEqual([['example', false]]);
  const navigated = vi.fn();
  const unsubscribe = api.onLocalPreviewNavigated!(navigated);
  sendDesktopEvent(target, 'beings:local-preview-navigated', 'active-id');
  unsubscribe();
  sendDesktopEvent(target, 'beings:local-preview-navigated', 'inactive-id');
  expect(navigated.mock.calls).toEqual([['active-id']]);
  second();
  stop();
  expect(notifications.eventNames()).toEqual([]);
});

it('keeps plugin-window listeners separate from desktop capabilities', async () => {
  vi.stubGlobal('process', { ...process, isMainFrame: true, argv: [...process.argv, '--beings-plugin-window'] });
  await import('../../desktop/preload/preload');
  expect(bridge.exposeInMainWorld).toHaveBeenCalledTimes(1);
  const [name, api] = bridge.exposeInMainWorld.mock.calls[0] as [string, PluginWindowAPI];
  expect(name).toBe('beingsPluginWindow');
  expect(api).not.toHaveProperty('onPortal');
  const theme = vi.fn();
  const unsubscribe = api.onTheme(theme);
  sendDesktopEvent(target, 'beings:plugin-window-theme', 'dark');
  unsubscribe();
  sendDesktopEvent(target, 'beings:plugin-window-theme', 'light');
  expect(theme.mock.calls).toEqual([['dark']]);
});

it('removes the Home viewer stream listener without exposing the Electron event', async () => {
  await import('../../desktop/preload/home-viewer');
  const [name, api] = bridge.exposeInMainWorld.mock.calls[0] as [string, ViewerAPI];
  expect(name).toBe('homeViewer');
  const stream = vi.fn();
  const stop = api.subscribe(stream);
  const event = { type: 'stream', kind: 'open', id: 71 } as const;
  sendDesktopEvent(target, 'home-viewer:event', event);
  stop();
  expect(stream.mock.calls).toEqual([[event]]);
  expect(notifications.eventNames()).toEqual([]);
});

it('does not install the desktop bridge in a child frame', async () => {
  vi.stubGlobal('process', { ...process, isMainFrame: false });
  await import('../../desktop/preload/preload');
  expect(bridge.exposeInMainWorld).not.toHaveBeenCalled();
});
