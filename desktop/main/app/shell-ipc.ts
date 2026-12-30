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
import { sceneKey } from '../chat/scene-guide';
import { deliveryScope } from '../portal/service-record';
import { showConfirmation } from './confirmation';
import { focusedFloatingComposer, requestFloatingComposer } from './floating-composer';
import { editChat } from './context-menu';
import type { RegisterHandler } from './ipc';
import { LocalApps } from './local-apps';
import { runningMacApp } from './resources';
import { type LocalFilePreviews } from './local-file-preview';
import type { Exclusive } from './mutations';
import { type SettingsStore } from './settings';
import type { createSkydiveLauncher } from './skydive';
import { clientStartup } from './startup';
import { windowPresentation } from './window-presentation';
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
  skydive: ReturnType<typeof createSkydiveLauncher>;
  localFiles: LocalFilePreviews;
  attachmentDownloads: AttachmentDownloads;
  currentScene(): string | undefined;
  approvalDialogs: ApprovalDialogs;
  resources: import('../portal/resource-access').ResourceAccess;
  computerModeSaved(): void;
  errorLog: ClientErrorLog;
  window(): BrowserWindow | null;
  showWindow(): void;
  browser(): ClientBrowser | undefined;
}) {
  const {
    handle,
    exclusive,
    directory,
    store,
    skydive,
    localFiles,
    attachmentDownloads,
    approvalDialogs,
    errorLog,
    window: getWindow,
    browser: getBrowser,
  } = options;
  handle('beings:local-file-preview', (reference, withHash) =>
    localFiles.previewForWindow(reference, withHash, getWindow()!.webContents),
  );
  handle('beings:permission-locations', () => options.resources.list());
  handle(
    'beings:edit-permission-location',
    async (change: import('../../shared/security').LocationChange) => {
      const connection = store.connection;
      if (
        !connection ||
        !change ||
        typeof change !== 'object' ||
        (change.level !== undefined && change.level !== 'read' && change.level !== 'write')
      )
        throw new Error(t('invalidComputerAccessPermission'));
      if ('id' in change && typeof change.id === 'string') {
        await options.resources.edit(change.id, change.level);
      } else if (
        'pick' in change &&
        (change.pick === 'file' || change.pick === 'folder') &&
        change.level
      ) {
        const result = await dialog.showOpenDialog(getWindow()!, {
          properties: [change.pick === 'folder' ? 'openDirectory' : 'openFile'],
        });
        if (connection !== store.connection) throw new Error(t('thisApprovalExpiredOrNoLonger'));
        if (!result.canceled && result.filePaths[0])
          await options.resources.set(result.filePaths[0], change.level);
      } else throw new Error(t('invalidComputerAccessPermission'));
      return options.resources.list();
    },
  );
  handle('beings:tool-approval-pending', () => approvalDialogs.current());
  handle('beings:tool-approval-answer', (id: unknown, allowed: unknown) =>
    approvalDialogs.answer(id, allowed),
  );
  handle('beings:tool-approval-mode', async (id: unknown, mode: unknown, scope) => {
    if (mode !== 'supervised' && mode !== 'full-access')
      throw new Error(t('invalidComputerAccessPermission'));
    const connection = store.connection;
    const validate = () => {
      if (!connection || store.connection !== connection || scope !== deliveryScope(connection))
        throw new Error(t('thisApprovalExpiredOrNoLonger'));
      if (id === undefined) return;
      const current = approvalDialogs.current();
      if (!current || current.id !== id) throw new Error(t('thisApprovalExpiredOrNoLonger'));
      if (!current.livePermissionMode) throw new Error(t('approvalModeUnsupported'));
    };
    validate();
    if (store.effectivePermissions.permissionMode === mode) return mode;
    if (mode === 'full-access') {
      const window = getWindow();
      if (!window) throw new Error(t('thisApprovalExpiredOrNoLonger'));
      const result = await showConfirmation(window, {
        title: t('enableFullAccess'),
        message: t('fullAccessWarning'),
        detail: t('fullAccessPending'),
        buttons: [t('cancel'), t('enableFullAccess')],
      });
      if (result.response !== 1) return null;
    }
    return exclusive(async () => {
      validate();
      await store.save({ ...store.settings, permissionMode: mode });
      options.computerModeSaved();
      approvalDialogs.renewScope(mode === 'full-access');
      errorLog.info('approval', JSON.stringify({ event: 'permission-mode-saved', id, mode }));
      return store.effectivePermissions.permissionMode;
    });
  });
  handle('beings:local-files-check', (references: unknown) => localFiles.available(references));
  handle('beings:local-directory-open', (reference: unknown) =>
    localFiles.reveal(
      reference,
      async (directory) => {
        const error = await shell.openPath(directory);
        if (error) throw new Error(error);
      },
      'directory',
    ),
  );
  handle('beings:local-file-copy-path', (reference: unknown) =>
    localFiles.reveal(reference, (file) => clipboard.writeText(file)),
  );
  handle('beings:reveal-running-app', () => {
    const bundle = runningMacApp();
    if (bundle) shell.showItemInFolder(bundle);
  });
  handle('beings:local-file-reveal', (reference: unknown) =>
    localFiles.reveal(reference, (file) => shell.showItemInFolder(file)),
  );
  handle('beings:local-file-hash', (id) => localFiles.digest(id, getWindow()!.webContents));
  handle('beings:local-file-chunk', (id, offset, length) =>
    localFiles.chunk(id, offset, length, getWindow()!.webContents),
  );
  handle('beings:local-file-release', (id: unknown) =>
    localFiles.release(id, getWindow()!.webContents),
  );
  handle('beings:download-directory', (change) =>
    attachmentDownloads.downloadDirectory(change === true),
  );
  handle('beings:attachment-source', (filename: string) => {
    const connection = store.connection;
    const scene = options.currentScene();
    return connection && scene
      ? attachmentDownloads.registerSource(filename, sceneKey(connection, scene))
      : null;
  });
  handle('beings:client-startup', (enabled?: boolean) =>
    clientStartup(app, process.platform, process.execPath, enabled),
  );
  handle('beings:open-skydive', async (scope) => {
    const window = getWindow()!;
    const session = await skydive.open(scope, exclusive);
    if (session.signal.aborted || window !== getWindow() || window.isDestroyed()) return null;
    requestFloatingComposer(window, false);
    try {
      await windowPresentation(window).hide();
    } catch (error) {
      if (!session.signal.aborted) {
        skydive.close();
        options.showWindow();
      }
      throw error;
    }
    if (!session.finished) return null; // The original caller owns the return and confirmation.
    const tasks = await session.finished;
    if (window !== getWindow() || window.isDestroyed()) return null;
    options.showWindow();
    if (!tasks || session.signal.aborted) return null;
    const intro = t('skydiveSummary');
    const entries = tasks.map(({ goal, result }, index) => ({
      id: index + 1,
      heading: t('skydiveTask', { goal }),
      text: t('skydiveResult', { result: result ?? t('skydiveUnverified') }),
    }));
    const answer = await showConfirmation(
      window,
      {
        title: t('skydiveSyncTitle'),
        message: t('skydiveSyncMessage', { being: session.being, count: entries.length }),
        detail: { intro, entries },
        buttons: [t('skydiveSkip'), t('skydiveSync')],
      },
      session.signal,
    );
    if (answer.response !== 1 || session.signal.aborted) return null;
    return [intro, ...entries.map(({ heading, text }) => `${heading}\n${text}`)].join('\n\n');
  });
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
    return editChat(widget ?? getWindow(), command, 'shell');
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
}
