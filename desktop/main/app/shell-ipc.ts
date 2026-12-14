import { t } from '../locales/app';
import {
  app,
  clipboard,
  ClipboardItem,
  dialog,
  nativeImage,
  shell,
  type BrowserWindow,
} from 'electron';
import path from 'node:path';
import { CLIPBOARD_TEXT_MAX_LENGTH } from '../../shared/host/window';
import type { ClientBrowser } from '../browser/browser';
import { type ApprovalDialogs } from '../chat/approval-dialogs';
import type { ClientErrorLog } from './error-log';
import { type AttachmentDownloads } from '../chat/downloads';
import { focusedFloatingComposer } from './floating-composer';
import { editChat } from './context-menu';
import type { RegisterHandler } from './ipc';
import { LocalApps } from './local-apps';
import { type LocalFilePreviews } from './local-file-preview';
import type { Exclusive } from './mutations';
import { type SettingsStore } from './settings';
import { clientStartup } from './startup';
export function openCodexThread(id: unknown) {
  if (typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))
    throw new Error(t('invalidCodexSessionId'));
  return shell.openExternal(`codex://threads/${id}`);
}

export function registerShellIpc(options: {
  handle: RegisterHandler;
  exclusive: Exclusive;
  directory: string;
  store: SettingsStore;
  localFiles: LocalFilePreviews;
  attachmentDownloads: AttachmentDownloads;
  approvalDialogs: ApprovalDialogs;
  errorLog: ClientErrorLog;
  window(): BrowserWindow | null;
  browser(): ClientBrowser | undefined;
}) {
  const {
    handle,
    exclusive,
    directory,
    store,
    localFiles,
    attachmentDownloads,
    approvalDialogs,
    errorLog,
    window: getWindow,
    browser: getBrowser,
  } = options;
  handle('beings:local-file-preview', (reference: unknown) => localFiles.preview(reference));
  handle('beings:tool-approval-pending', () => approvalDialogs.current());
  handle('beings:tool-approval-answer', (id: unknown, allowed: unknown) =>
    approvalDialogs.answer(id, allowed),
  );
  handle('beings:tool-approval-mode', (id: unknown, mode: unknown) =>
    exclusive(async () => {
      const pending = approvalDialogs.current();
      if (!pending || pending.id !== id) throw new Error(t('thisApprovalExpiredOrNoLonger'));
      if (!pending.livePermissionMode) throw new Error(t('approvalModeUnsupported'));
      if (mode !== 'supervised' && mode !== 'full-access')
        throw new Error(t('invalidComputerAccessPermission'));
      await store.save({ ...store.settings, permissionMode: mode });
      errorLog.info('approval', JSON.stringify({ event: 'permission-mode-saved', id, mode }));
    }),
  );
  handle('beings:local-files-check', (references: unknown) => localFiles.available(references));
  handle('beings:local-file-reveal', (reference: unknown) =>
    localFiles.reveal(reference, (file) => shell.showItemInFolder(file)),
  );
  handle('beings:local-file-release', (id: unknown) => localFiles.release(id));
  handle('beings:download-directory', (change) =>
    attachmentDownloads.downloadDirectory(change === true),
  );
  handle('beings:attachment-source', (filename: string) =>
    attachmentDownloads.registerSource(filename),
  );
  handle('beings:client-startup', (enabled?: boolean) =>
    clientStartup(app, process.platform, process.execPath, enabled),
  );
  const localApps = new LocalApps(path.join(directory, 'local-apps.json'));
  handle('beings:local-apps', () => localApps.list());
  handle('beings:associate-app', (entry: unknown) =>
    exclusive(async () => {
      const selection = await dialog.showOpenDialog(getWindow()!, {
        title: t('linkAnInstalledApp'),
        properties: ['openFile'],
        ...(process.platform === 'win32'
          ? { filters: [{ name: t('applications'), extensions: ['exe'] }] }
          : {}),
      });
      if (selection.canceled || !selection.filePaths[0]) return false;
      await localApps.associate(entry, selection.filePaths[0]);
      return true;
    }),
  );
  handle('beings:unlink-app', (id: string) => exclusive(() => localApps.remove(id)));
  handle('beings:quit', () => {
    setImmediate(() => app.quit());
  });
  // The shell receives its browser before the trusted document starts loading.
  handle('beings:browser-state', () => getBrowser()!.state);
  handle('beings:browser-open', (url?: string) => getBrowser()?.open(url));
  handle('beings:chat-edit', (command: import('../../shared/host/window').ChatEditCommand) => {
    const widget = focusedFloatingComposer(getWindow());
    return widget ? editChat(widget, command, 'shell') : editChat(getWindow(), command);
  });
  handle('beings:selection-edit', (command: import('../../shared/host/window').ChatEditCommand) =>
    editChat(getWindow(), command, 'shell'),
  );
  handle('beings:clipboard-copy', (text: string) => {
    if (typeof text !== 'string' || text.length > CLIPBOARD_TEXT_MAX_LENGTH)
      throw new Error(t('clipboardLimit'));
    clipboard.writeText(text);
  });
  handle('beings:clipboard-image', (data: unknown, mime: unknown) => {
    const inputBytes =
      data instanceof ArrayBuffer
        ? new Uint8Array(data)
        : ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : null;
    if (
      !inputBytes ||
      inputBytes.byteLength === 0 ||
      inputBytes.byteLength > 128 * 1024 * 1024 ||
      typeof mime !== 'string' ||
      !/^image\/(png|jpeg|gif|webp)$/.test(mime)
    )
      throw new Error(t('thisImageFormatCantBeCopied'));
    const image = nativeImage.createFromBuffer(Buffer.from(inputBytes));
    if (image.isEmpty()) throw new Error(t('invalidImageDataCouldntCopy'));
    const png = image.toPNG(),
      pngBytes = new ArrayBuffer(png.byteLength);
    new Uint8Array(pngBytes).set(png);
    return clipboard.write([
      new ClipboardItem({ 'image/png': new Blob([pngBytes], { type: 'image/png' }) }),
    ]);
  });
  handle('beings:browser-action', (action: import('../../shared/host/window').BrowserAction) =>
    getBrowser()?.action(action),
  );
  handle('beings:browser-bounds', (bounds: import('../../shared/host/window').BrowserBounds) =>
    getBrowser()?.setBounds(bounds),
  );
  handle('beings:choose', async (kind: string) => {
    if (kind !== 'workspace' && kind !== 'project') throw new Error('Invalid dialog');
    const result = await dialog.showOpenDialog(getWindow()!, {
      title: kind === 'project' ? t('addProjectFolder') : t('chooseBeingWorkingDirectory'),
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? null : result.filePaths[0];
  });
  handle('beings:workspace', async () => {
    if (!store.connection) throw new Error(t('saveTheWorkingDirectoryFirst'));
    const error = await shell.openPath(store.settings.workspace);
    if (error) throw new Error(error);
  });
  handle('beings:open-loom', () =>
    exclusive(async () => {
      if (!store.connection || store.connection.homeAccountId)
        throw new Error(t('thisConnectionIsForTheDesktop'));
      getBrowser()?.open(store.connection.link);
    }),
  );
}
