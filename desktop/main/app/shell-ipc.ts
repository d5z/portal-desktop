import { app, clipboard, ClipboardItem, dialog, nativeImage, shell, type BrowserWindow } from 'electron';
import path from 'node:path';
import { CLIPBOARD_TEXT_MAX_LENGTH } from '../../shared/clipboard';
import type { ClientBrowser } from '../browser/browser';
import { ApprovalDialogs } from '../chat/approval-dialogs';
import type { ClientErrorLog } from './error-log';
import { AttachmentDownloads } from '../chat/downloads';
import { focusedFloatingComposer } from './floating-composer';
import { editChat } from './context-menu';
import type { RegisterHandler } from './ipc';
import { LocalApps } from './local-apps';
import { LocalFilePreviews } from './local-file-preview';
import type { Exclusive } from './mutations';
import { SettingsStore } from './settings';
import { clientStartup } from './startup';
export function openCodexThread(id: unknown) {
  if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) throw new Error('Codex 会话 ID 无效。');
  return shell.openExternal(`codex://threads/${id}`);
}

export function registerShellIpc(options: {
  handle: RegisterHandler; exclusive: Exclusive; directory: string; store: SettingsStore;
  localFiles: LocalFilePreviews; attachmentDownloads: AttachmentDownloads; approvalDialogs: ApprovalDialogs; errorLog: ClientErrorLog;
  window(): BrowserWindow | null; browser(): ClientBrowser | undefined;
}) {
  const { handle, exclusive, directory, store, localFiles, attachmentDownloads, approvalDialogs, errorLog,
    window: getWindow, browser: getBrowser } = options;
  handle('beings:local-file-preview', (reference: unknown) => localFiles.preview(reference));
  handle('beings:tool-approval-pending', () => approvalDialogs.current());
  handle('beings:tool-approval-answer', (id: unknown, allowed: unknown) => approvalDialogs.answer(id, allowed));
  handle('beings:tool-approval-mode', (id: unknown, mode: unknown) => exclusive(async () => {
    const pending = approvalDialogs.current();
    if (!pending || pending.id !== id) throw new Error('审批已过期或不存在');
    if (!pending.livePermissionMode) throw new Error('此 Portal 版本不支持在审批中切换权限，请先完成本次审批');
    if (mode !== 'supervised' && mode !== 'full-access') throw new Error('无效的电脑操作权限');
    await store.save({ ...store.settings, permissionMode: mode });
    errorLog.info('approval', JSON.stringify({ event: 'permission-mode-saved', id, mode }));
  }));
  handle('beings:local-files-check', (references: unknown) => localFiles.available(references));
  handle('beings:local-file-reveal', (reference: unknown) => localFiles.reveal(reference, file => shell.showItemInFolder(file)));
  handle('beings:local-file-release', (id: unknown) => localFiles.release(id));
  handle('beings:download-directory', (change: boolean) => attachmentDownloads.downloadDirectory(change === true));
  handle('beings:attachment-source', (filename: string) => attachmentDownloads.registerSource(filename));
  handle('beings:client-startup', (enabled?: boolean) => clientStartup(app, process.platform, process.execPath, enabled));
  const localApps = new LocalApps(path.join(directory, 'local-apps.json'));
  handle('beings:local-apps', () => localApps.list());
  handle('beings:associate-app', (entry: unknown) => exclusive(async () => {
    const selection = await dialog.showOpenDialog(getWindow()!, {
      title: '关联已安装的 App', properties: ['openFile'],
      ...(process.platform === 'win32' ? { filters: [{ name: '应用程序', extensions: ['exe'] }] } : {})
    });
    if (selection.canceled || !selection.filePaths[0]) return false;
    await localApps.associate(entry, selection.filePaths[0]); return true;
  }));
  handle('beings:unlink-app', (id: string) => exclusive(() => localApps.remove(id)));
  handle('beings:quit', () => { setImmediate(() => app.quit()); });
  handle('beings:browser-state', () => getBrowser()?.state);
  handle('beings:browser-open', (url?: string) => getBrowser()?.open(url));
  handle('beings:open-codex-thread', openCodexThread);
  handle('beings:chat-edit', (command: import('../../shared/types').ChatEditCommand) => {
    const widget = focusedFloatingComposer(getWindow());
    return widget ? editChat(widget, command, 'shell') : editChat(getWindow(), command);
  });
  handle('beings:selection-edit', (command: import('../../shared/types').ChatEditCommand) => editChat(getWindow(), command, 'shell'));
  handle('beings:clipboard-copy', (text: string) => {
    if (typeof text !== 'string' || text.length > CLIPBOARD_TEXT_MAX_LENGTH) throw new Error('复制内容过长。');
    clipboard.writeText(text);
  });
  handle('beings:clipboard-image', (data: unknown, mime: unknown) => {
    const inputBytes = data instanceof ArrayBuffer
      ? new Uint8Array(data)
      : ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : null;
    if (!inputBytes || inputBytes.byteLength === 0 || inputBytes.byteLength > 128 * 1024 * 1024 ||
      typeof mime !== 'string' || !/^image\/(png|jpeg|gif|webp)$/.test(mime)) throw new Error('图片格式不支持复制。');
    const image = nativeImage.createFromBuffer(Buffer.from(inputBytes));
    if (image.isEmpty()) throw new Error('图片数据无效，无法复制。');
    const png = image.toPNG(), pngBytes = new ArrayBuffer(png.byteLength);
    new Uint8Array(pngBytes).set(png);
    return clipboard.write([new ClipboardItem({ 'image/png': new Blob([pngBytes], { type: 'image/png' }) })]);
  });
  handle('beings:browser-action', (action: import('../../shared/types').BrowserAction) => getBrowser()?.action(action));
  handle('beings:browser-bounds', (bounds: import('../../shared/types').BrowserBounds) => getBrowser()?.setBounds(bounds));
  handle('beings:choose', async (kind: string) => {
    if (kind !== 'workspace' && kind !== 'project') throw new Error('Invalid dialog');
    const result = await dialog.showOpenDialog(getWindow()!, { title: kind === 'project' ? '添加项目目录' : '选择 Being 工作目录', properties: ['openDirectory', 'createDirectory'] });
    return result.canceled ? null : result.filePaths[0];
  });
  handle('beings:workspace', async () => {
    if (!store.connection) throw new Error('请先保存工作目录。');
    const error = await shell.openPath(store.settings.workspace); if (error) throw new Error(error);
  });
  handle('beings:open-loom', () => exclusive(async () => {
    if (!store.connection || store.connection.homeAccountId) throw new Error('此连接仅在桌面端使用。');
    getBrowser()?.open(store.connection.link);
  }));
}
