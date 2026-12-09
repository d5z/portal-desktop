import { app, type BrowserWindow } from 'electron';
import { createRequire } from 'node:module';
import path from 'node:path';
import { isPackagedClient } from './resources';

/** Only the main window can hand its foreground permission to the locally supervised Portal. */
export function installWindowHandoff(window: BrowserWindow, managedPid: () => number | undefined) {
  if (process.platform !== 'win32') return;
  const binary = isPackagedClient() ? path.join(process.resourcesPath, 'koffi.node')
    : path.join(app.getAppPath(), 'node_modules/koffi/build/koffi', `win32_${process.arch}`, 'koffi.node');
  const koffi: typeof import('koffi') = createRequire(process.execPath)(binary);
  const user32 = koffi.load('user32.dll');
  const register = user32.func('uint32 __stdcall RegisterWindowMessageW(str16)');
  const grant = user32.func('int __stdcall AllowSetForegroundWindow(uint32)');
  const reply = user32.func('int __stdcall ReplyMessage(intptr_t)');
  const message = register('PortalDesktop.GuardedCapture.1');
  if (!message) throw new Error('注册受保护截图的前台授权消息失败');
  window.hookWindowMessage(message, requested => {
    const pid = managedPid();
    const allowed = pid && requested.readUInt32LE() === pid && window.isFocused() && grant(pid);
    reply(allowed ? 1 : 0);
  });
}
