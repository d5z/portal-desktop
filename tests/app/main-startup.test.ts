import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ directory: '', packaged: false, startup: undefined as Promise<void> | undefined, windows: [] as unknown[] }));
vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  const app = Object.assign(new EventEmitter(), {
    getPreferredSystemLanguages: () => ['zh-CN'], setName: vi.fn(), setAppUserModelId: vi.fn(), setAboutPanelOptions: vi.fn(), setPath: vi.fn(), setAsDefaultProtocolClient: vi.fn(),
    getPath: (name: string) => { if (name === 'appData') throw new Error("Failed to get 'appData' path"); return fixture.directory; },
    getAppPath: () => process.cwd(), getVersion: () => '0.1.6',
    requestSingleInstanceLock: () => true, quit: vi.fn(),
    whenReady: () => ({ then: (ready: () => Promise<void>) => (fixture.startup = Promise.resolve().then(ready)) }),
  });
  Object.defineProperty(app, 'isPackaged', { get: () => fixture.packaged });
  return { app, BrowserWindow: { getAllWindows: () => fixture.windows }, clipboard: {}, Notification: { isSupported: () => true }, ipcMain: { handle: vi.fn() }, net: { fetch: vi.fn() },
    dialog: { showErrorBox: vi.fn(), showMessageBox: vi.fn() }, nativeTheme: new EventEmitter(), nativeImage: {}, shell: { showItemInFolder: vi.fn() },
    safeStorage: { isEncryptionAvailable: () => true }, powerMonitor: new EventEmitter(),
    protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() },
    session: { defaultSession: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() } },
  };
});
vi.mock('../../desktop/main/app/tray', () => ({ installApplicationMenu: vi.fn(), createApplicationTray: () => ({ destroy: vi.fn() }) }));
vi.mock('../../desktop/main/app/window', () => ({ createMainWindow: vi.fn() }));
// Each simulated launch shares this test worker's actual output streams.
vi.mock('../../desktop/main/app/console-output', () => ({ watchConsoleOutput: vi.fn() }));
// Native taskbar workers are covered separately; this fixture has no real HWND.
vi.mock('../../desktop/main/app/taskbar-icons', () => ({ installWindowsTaskbarIcons: vi.fn() }));

it.each([undefined, 'connection.json', 'home-session.json', 'chat-scene.json', 'chat-sessions.json'])(
  'only remembers a readable 0.1.21 profile (invalid file: %s)',
  async invalid => {
    vi.resetModules();
    vi.clearAllMocks();
    const root = await mkdtemp(path.join(os.tmpdir(), 'portal-upgrade-'));
    const directory = path.join(root, 'Beings');
    fixture.directory = directory;
    fixture.windows = [];
    vi.stubEnv('PORTAL_DESKTOP_USER_DATA', undefined);
    vi.stubGlobal('MAIN_WINDOW_VITE_DEV_SERVER_URL', undefined);
    const { app, dialog, nativeTheme } = await import('electron');
    const { SettingsStore } = await import('../../desktop/main/app/settings');
    const { DesktopLifecycle } = await import('../../desktop/main/app/lifecycle');
    vi.spyOn(app, 'getPath').mockImplementation(name => name === 'appData' ? root : directory);
    vi.spyOn(SettingsStore.prototype, 'reusePortalConfig').mockResolvedValue();
    vi.spyOn(DesktopLifecycle.prototype, 'openWhenReady').mockImplementation(() => {});
    try {
      await mkdir(directory);
      await writeFile(path.join(directory, 'chat-scene.json'), '{"scene_id":"desktop-original"}');
      if (invalid) await writeFile(path.join(directory, invalid), '{');
      await import('../../desktop/main/main');
      await fixture.startup;
      expect(dialog.showErrorBox).not.toHaveBeenCalled();
      expect(app.setPath).toHaveBeenCalledWith('userData', directory);
      expect(app.setPath).toHaveBeenCalledWith('sessionData', directory);
      const marker = readFile(path.join(directory, '.desktop-profile'), 'utf8');
      if (invalid) {
        await expect(marker).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await readFile(path.join(directory, invalid), 'utf8')).toBe('{');
      } else {
        expect(await marker).toBe('');
      }
    } finally {
      app.emit('before-quit', { preventDefault() {} });
      await vi.waitFor(() => expect(app.quit).toHaveBeenCalled());
      app.emit('will-quit');
      nativeTheme.removeAllListeners();
      app.removeAllListeners();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
);

it.each(['normal', 'manual installer', 'test build update', 'quit after download', 'CN release'] as const)('initializes one usable window and allows it to close during %s shutdown', async shutdown => {
  vi.resetModules();
  vi.clearAllMocks();
  fixture.windows = [];
  fixture.directory = await mkdtemp(path.join(os.tmpdir(), 'portal-window-startup-'));
  const cn = shutdown === 'CN release';
  if (cn) vi.stubGlobal('PORTAL_DESKTOP_ENVIRONMENT', 'cn');
  const { TownCredentials } = await import('../../desktop/main/town/credentials');
  const { TownLive } = await import('../../desktop/shared/town/live');
  const loadTown = vi.spyOn(TownCredentials.prototype, 'load');
  const clearTown = vi.spyOn(TownCredentials.prototype, 'clear');
  const restartTown = vi.spyOn(TownLive.prototype, 'restart');
  vi.stubEnv('PORTAL_DESKTOP_USER_DATA', fixture.directory);
  vi.stubEnv('PORTAL_DESKTOP_RELEASE_SUFFIX', shutdown === 'test build update' || shutdown === 'quit after download' ? '-beta.2' : '');
  const { SettingsStore } = await import('../../desktop/main/app/settings');
  const { BackgroundPortal } = await import('../../desktop/main/portal/background');
  const { app, protocol, dialog, ipcMain, net, shell } = await import('electron');
  const { createMainWindow } = await import('../../desktop/main/app/window');
  let releaseSettings!: () => void;
  const settingsGate = new Promise<void>(resolve => { releaseSettings = resolve; });
  const load = vi.spyOn(SettingsStore.prototype, 'load').mockImplementation(() => settingsGate);
  const reuse = vi.spyOn(SettingsStore.prototype, 'reusePortalConfig');
  vi.spyOn(BackgroundPortal.prototype, 'discover').mockRejectedValueOnce(new Error('spawn powershell.exe ENOENT'));
  vi.stubGlobal('MAIN_WINDOW_VITE_DEV_SERVER_URL', undefined);
  const protocolReadyAtCreation: boolean[] = [];
  vi.mocked(createMainWindow).mockImplementation(options => {
    protocolReadyAtCreation.push(vi.mocked(protocol.handle).mock.calls.length > 0);
    const window = Object.assign(new EventEmitter(), {
      isDestroyed: () => false, isMinimized: vi.fn(() => false), isResizable: () => true, isFullScreen: () => false, isFullScreenable: () => true, setFullScreenable: vi.fn(),
      show: vi.fn(), focus: vi.fn(), restore: vi.fn(), setProgressBar: vi.fn(),
      webContents: Object.assign(new EventEmitter(), {
        isDestroyed: () => false, send: vi.fn(),
        mainFrame: { url: 'beings://desktop/', isDestroyed: () => false, detached: false },
      }),
    });
    const browser = { close: vi.fn() };
    fixture.windows = [window];
    options.onBrowser(browser as never);
    return { window, browser } as never;
  });
  try {
    await import('../../desktop/main/main');
    await vi.waitFor(() => expect(load).toHaveBeenCalledOnce());
    // NSIS launch plus updater fallback, or a double click during credential IO.
    app.emit('second-instance', {}, ['portal-desktop.exe']);
    app.emit('activate');
    const callback = { preventDefault: vi.fn() };
    app.emit('open-url', callback, 'being-app://login/complete');
    expect(callback.preventDefault).toHaveBeenCalledOnce();
    const earlyWindows = protocolReadyAtCreation.length;
    releaseSettings();
    await fixture.startup;
    expect(dialog.showErrorBox).not.toHaveBeenCalled();
    // The Being display name must not change the credential identity or split
    // the scene directory from Chromium's local history.
    expect(app.setName).toHaveBeenCalledWith('portal-desktop');
    expect(app.setPath).toHaveBeenCalledWith('userData', fixture.directory);
    expect(app.setPath).toHaveBeenCalledWith('sessionData', fixture.directory);
    await expect(readFile(path.join(fixture.directory, '.desktop-profile'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect({ earlyWindows, protocolReadyAtCreation }).toEqual({ earlyWindows: 0, protocolReadyAtCreation: [true] });
    app.emit('second-instance', {}, ['portal-desktop.exe']);
    app.emit('activate');
    expect(createMainWindow).toHaveBeenCalledOnce();
    expect(reuse).toHaveBeenCalledWith([]);
    const window = vi.mocked(createMainWindow).mock.results[0].value.window;
    expect(app.setAsDefaultProtocolClient).toHaveBeenCalledWith('being-app', process.execPath, [app.getAppPath()]);
    window.show.mockClear();
    app.emit('open-url', { preventDefault() {} }, 'being-app://connector/complete?token=fixture');
    app.emit('open-url', { preventDefault() {} }, 'being-app://login/complete#fixture');
    app.emit('second-instance', {}, ['portal-desktop.exe', 'being-app://login/complete?code=fixture']);
    expect(window.show).not.toHaveBeenCalled();
    app.emit('open-url', { preventDefault() {} }, 'being-app://connector/complete');
    app.emit('second-instance', {}, ['portal-desktop.exe', 'being-app://connector/complete']);
    app.emit('open-url', { preventDefault() {} }, 'being-app://login/complete');
    window.focus.mockClear();
    window.restore.mockClear();
    window.isMinimized.mockReturnValueOnce(true);
    app.emit('second-instance', {}, ['portal-desktop.exe', 'being-app://login/complete']);
    expect(window.restore).toHaveBeenCalledOnce();
    expect(window.focus).toHaveBeenCalledOnce();
    expect(window.show).toHaveBeenCalledTimes(4);
    expect(createMainWindow).toHaveBeenCalledOnce();
    const request = { sender: window.webContents, senderFrame: window.webContents.mainFrame };
    const handlers = new Map(vi.mocked(ipcMain.handle).mock.calls);
    if (process.platform === 'win32') expect(app.setAppUserModelId).toHaveBeenCalledWith('town.beings.portal-desktop.development');
    const notifications = await handlers.get('beings:notifications')!(request as never, { enabled: true, bonfire: true, scenes: true });
    expect(notifications.preferences).toMatchObject({ enabled: true, bonfire: !cn, scenes: true });
    expect(handlers.has('beings:kit-prepare-home')).toBe(true);
    expect(handlers.has('beings:plugins-import')).toBe(true);
    for (const channel of ['beings:town', 'beings:town-live', 'beings:town-pair', 'beings:kit-prepare', 'beings:plugins-install'])
      expect(handlers.has(channel)).toBe(!cn);
    if (cn) {
      expect(loadTown).not.toHaveBeenCalled();
      expect(clearTown).not.toHaveBeenCalled();
      expect(restartTown).not.toHaveBeenCalled();
      expect([...handlers.keys()].some(key => key.startsWith('beings:town'))).toBe(false);
      expect(notifications.message).not.toMatch(/私信|围炉|篝火|Town/);
      const route = vi.mocked(protocol.handle).mock.calls.find(([scheme]) => scheme === 'beings')![1];
      const response = await route(new Request('beings://desktop/api/contacts'));
      expect(response.status).toBe(404);
      expect(vi.mocked(net.fetch).mock.calls.some(([url]) => String(url).startsWith('https://beings.town/'))).toBe(false);
    } else {
      expect(loadTown).toHaveBeenCalledOnce();
      expect(restartTown).toHaveBeenCalled();
    }
    expect(await handlers.get('beings:notification-target')!(request as never)).toBeNull();
    await expect(handlers.get('beings:notifications')!({ ...request, senderFrame: {} } as never, { enabled: false })).rejects.toThrow('Untrusted');
    const snapshot = await handlers.get('beings:snapshot')!(request as never);
    const archives = await Promise.all([handlers.get('beings:collect-logs')!(request as never), handlers.get('beings:collect-logs')!(request as never)]);
    expect(archives[0]).toBe(archives[1]);
    expect(shell.showItemInFolder).toHaveBeenCalledExactlyOnceWith(archives[0]);
    expect((await readFile(archives[0])).subarray(0, 2).toString()).toBe('PK');
    expect(snapshot.portal.message).toBe('Windows 命令环境不可用，请检查后重试。');
    expect(snapshot.notice).not.toContain('ENOENT');
    const detail = 'powershell.exe (1): Error: Config file not found: status\n#< CLIXML\n<Objs>runtime details</Objs>';
    vi.spyOn(SettingsStore.prototype, 'save').mockRejectedValueOnce(new Error(detail));
    await expect(handlers.get('beings:save')!(request as never, {})).rejects.toThrow('旧 Portal 版本不兼容，请停止旧实例后重试。');
    await vi.waitFor(async () => expect(await readFile(path.join(fixture.directory, 'logs/client-errors.log'), 'utf8')).toContain(detail));

    // app.quit emits before-quit before asking windows to close. The real main
    // window hides and cancels that close unless this callback reports quitting.
    const closingStates: boolean[] = [];
    vi.mocked(app.quit).mockImplementation(() => {
      const event = { preventDefault: vi.fn() };
      app.emit('before-quit', event);
      if (!event.preventDefault.mock.calls.length) {
        closingStates.push(vi.mocked(createMainWindow).mock.calls[0][0].isQuitting());
      }
    });
    if (shutdown === 'test build update' || shutdown === 'quit after download') {
      expect(app.setAboutPanelOptions).toHaveBeenCalledWith(expect.objectContaining({ applicationName: 'Being', applicationVersion: '0.1.6-beta.2' }));
      const installer = await import('../../desktop/main/updates/manual-installer');
      const handoff = Object.assign(vi.fn(async () => {}), { discard: vi.fn(async () => {}) });
      const stage = vi.spyOn(installer, 'stageInstaller').mockResolvedValue(handoff);
      const downloadUrl = 'https://beings.town/api/v1/desktop/releases/v0.1.6-beta.3/assets/fixture/download';
      vi.mocked(net.fetch).mockResolvedValueOnce(Response.json({
        update_available: true, release: {
          tag: 'v0.1.6-beta.3', version: '0.1.6-beta.3', channel: 'beta',
          artifact: { asset_id: 'fixture', name: installer.assetName('0.1.6-beta.3'), platform: process.platform,
            arch: process.arch, kind: process.platform === 'darwin' ? 'archive' : 'installer',
            download_url: downloadUrl, sha256: 'a'.repeat(64), size: 123 },
        },
      }));
      fixture.packaged = true;
      await expect(handlers.get('beings:check-updates')!(request as never)).resolves.toMatchObject({
        phase: 'available', currentVersion: '0.1.6-beta.2', latestVersion: '0.1.6-beta.3',
      });
      await expect(handlers.get('beings:download-update')!(request as never, '0.1.6')).rejects.toThrow();
      expect(stage).not.toHaveBeenCalled();
      await handlers.get('beings:download-update')!(request as never, '0.1.6-beta.3');
      expect(stage.mock.calls[0].slice(1, 3)).toEqual(['0.1.6-beta.3', { downloadUrl, size: 123, sha256: 'a'.repeat(64) }]);
      if (shutdown === 'quit after download') {
        app.quit();
        await vi.waitFor(() => expect(handoff.discard).toHaveBeenCalledOnce());
        expect(handoff).not.toHaveBeenCalled();
      } else {
        await handlers.get('beings:install-update')!(request as never);
        expect(handoff).toHaveBeenCalledOnce();
        expect(handoff.discard).not.toHaveBeenCalled();
      }
    } else if (shutdown === 'manual installer') {
      app.emit('second-instance', {}, ['portal-desktop.exe', '--prepare-installer=0.1.9']);
    } else {
      app.quit();
    }
    await vi.waitFor(() => expect(closingStates).toHaveLength(1));
    expect(closingStates).toEqual([true]);
    if (shutdown === 'manual installer' || shutdown === 'test build update') {
      const target = shutdown === 'test build update' ? '0.1.6-beta.3' : '0.1.9';
      expect(JSON.parse(await readFile(path.join(fixture.directory, 'client-install.json'), 'utf8'))).toMatchObject({ from: '0.1.6', target });
    }
  } finally {
    fixture.packaged = false;
    releaseSettings();
    await fixture.startup;
    app.emit('before-quit', { preventDefault() {} });
    await vi.waitFor(() => expect(app.quit).toHaveBeenCalled());
    vi.mocked(app.quit).mockReset();
    app.removeAllListeners(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
    await rm(fixture.directory, { recursive: true, force: true });
  }
});

it.each(['--prepare-installer=0.1.9', '--quit-for-update'])('exits a first-instance %s request without initializing the client', async argument => {
  vi.resetModules();
  fixture.directory = await mkdtemp(path.join(os.tmpdir(), 'portal-installer-control-'));
  fixture.startup = undefined;
  vi.stubEnv('PORTAL_DESKTOP_USER_DATA', fixture.directory);
  const argv = process.argv;
  process.argv = ['portal-desktop.exe', argument];
  try {
    const { app } = await import('electron');
    const { createMainWindow } = await import('../../desktop/main/app/window');
    vi.mocked(app.quit).mockClear();
    vi.mocked(createMainWindow).mockClear();
    await import('../../desktop/main/main');
    expect(app.quit).toHaveBeenCalledOnce();
    expect(fixture.startup).toBeUndefined();
    expect(createMainWindow).not.toHaveBeenCalled();
    expect(app.listenerCount('second-instance')).toBe(0);
  } finally {
    process.argv = argv;
    vi.unstubAllEnvs();
    await rm(fixture.directory, { recursive: true, force: true });
  }
});
