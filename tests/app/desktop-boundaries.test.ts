import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { registerConfirmationIpc, setConfirmationsBlocked, showConfirmation } from '../../desktop/main/app/confirmation';
import type { ClientErrorLog } from '../../desktop/main/app/error-log';
import { createTrustedHandler } from '../../desktop/main/app/ipc';
import { DesktopLifecycle } from '../../desktop/main/app/lifecycle';
import { MutationQueue } from '../../desktop/main/app/mutations';
import { windowPresentation } from '../../desktop/main/app/window-presentation';
import type { invoke } from '../../desktop/preload/ipc';
import { initializeLocale, locale, localeRuntime, type LanguagePreference } from '../../desktop/shared/i18n';
import type { DesktopAPI } from '../../desktop/shared/types';

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>(),
  app: undefined as unknown as EventEmitter & { whenReady: () => Promise<void>; quit: ReturnType<typeof vi.fn> },
  createWindow: vi.fn(),
  expose: vi.fn(),
  invoke: vi.fn(),
}));
vi.mock('electron', () => ({
  get app() { return mocks.app; },
  contextBridge: { exposeInMainWorld: mocks.expose },
  ipcRenderer: { invoke: mocks.invoke },
  nativeTheme: { on: vi.fn(), shouldUseDarkColors: false },
  ipcMain: { handle: (channel: string, callback: (event: IpcMainInvokeEvent) => Promise<unknown>) => mocks.handlers.set(channel, callback) },
  dialog: { showErrorBox: vi.fn() },
}));
vi.mock('../../desktop/main/app/window', () => ({ createMainWindow: mocks.createWindow }));

const log = () => ({ info: vi.fn(), report: vi.fn(() => 'redacted error'), flush: vi.fn(async () => {}) }) as unknown as ClientErrorLog;
const eventFor = (sender: unknown, senderFrame: unknown) => ({ sender, senderFrame }) as IpcMainInvokeEvent;

beforeEach(() => {
  mocks.handlers.clear();
  mocks.app = Object.assign(new EventEmitter(), { whenReady: () => new Promise<void>(() => {}), quit: vi.fn() });
  mocks.createWindow.mockReset();
});

describe('desktop mutation serialization', () => {
  it('serializes failures and later work, retaining a revision while reads are in flight', async () => {
    const queue = new MutationQueue();
    const initialRevision = queue.revision;
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const first = queue.run(async () => { order.push('first'); await gate; throw new Error('failed'); });
    const rejection = expect(first).rejects.toThrow('failed');
    const second = queue.run(async () => { order.push('second'); return 42; });
    expect(queue.pending).toBe(2);
    expect(queue.revision).not.toBe(initialRevision);
    await Promise.resolve();
    expect(order).toEqual(['first']);
    release();
    await rejection;
    expect(await second).toBe(42);
    await queue.revision;
    expect(queue.pending).toBe(0);
    expect(order).toEqual(['first', 'second']);
  });
});

describe('trusted desktop IPC', () => {
  const setup = () => {
    const frame = { url: 'beings://desktop/' };
    const contents = Object.assign(new EventEmitter(), { mainFrame: frame, isDestroyed: () => false, send: vi.fn() });
    const owner = Object.assign(new EventEmitter(), { webContents: contents, isDestroyed: () => false, isVisible: () => true }) as unknown as BrowserWindow;
    let window: BrowserWindow | null = owner;
    const state = { quitting: false, blocked: false };
    const errorLog = log();
    const handle = createTrustedHandler({ window: () => window, shellURL: () => 'beings://desktop/',
      isQuitting: () => state.quitting, recoveryBlocked: () => state.blocked, errorLog });
    const callback = vi.fn().mockResolvedValue('allowed');
    for (const channel of ['beings:save', 'beings:portal-start', 'beings:portal-stop', 'beings:portal-force-start', 'beings:diagnostics', 'beings:browser-bounds'] as const) handle(channel, callback);
    const invoke = (channel = 'beings:save', event = eventFor(contents, frame)) => mocks.handlers.get(channel)!(event);
    return { frame, contents, owner, state, callback, handle, invoke, errorLog, close: () => { window = null; } };
  };

  it('answers only the current confirmation and rejects stale or invalid choices', async () => {
    const { handle, owner, contents, frame, invoke } = setup();
    registerConfirmationIpc(handle, () => owner);
    const prompt = { title: 'Review', message: 'Install?', buttons: ['Cancel', 'Install'] };
    const first = showConfirmation(owner, prompt);
    const second = showConfirmation(owner, { ...prompt, checkboxLabel: 'Remember' });
    const current = () => invoke('beings:confirmation-pending') as ReturnType<NonNullable<DesktopAPI['confirmationPending']>>;
    const answer = (id: string, response: number) => mocks.handlers.get('beings:confirmation-answer')!(
      eventFor(contents, frame), id, { response, checkboxChecked: true });
    const id = (await current())!.id;
    expect(contents.send).toHaveBeenCalledOnce();
    for (const invalid of [-2, 0.5, 2]) await answer(id, invalid);
    expect((await current())!.id).toBe(id);
    await answer(id, 1);
    expect(await first).toEqual({ response: 1, checkboxChecked: false });
    const next = (await current())!.id;
    expect(next).not.toBe(id);
    await answer(id, 1);
    expect((await current())!.id).toBe(next);
    await answer(next, 1);
    expect(await second).toEqual({ response: 1, checkboxChecked: true });
    expect(await current()).toBeNull();
    expect(contents.eventNames()).toEqual([]);
    expect(owner.eventNames()).toEqual([]);
  });

  it('withdraws just the closed plugin session without consuming another confirmation', async () => {
    const { handle, owner, contents, invoke } = setup();
    registerConfirmationIpc(handle, () => owner);
    const prompt = { title: 'Plugin', message: 'Send?', buttons: ['Cancel', 'Send'] };
    const first = new AbortController();
    const second = new AbortController();
    const active = showConfirmation(owner, prompt, first.signal);
    const queued = showConfirmation(owner, prompt, second.signal);
    const install = showConfirmation(owner, { ...prompt, title: 'Install' });
    second.abort();
    expect((await queued).response).toBe(-1);
    expect(contents.send).toHaveBeenCalledOnce();
    expect(await invoke('beings:confirmation-pending')).toMatchObject({ title: 'Plugin' });
    first.abort();
    expect((await active).response).toBe(-1);
    expect(await invoke('beings:confirmation-pending')).toMatchObject({ title: 'Install' });
    owner.emit('hide');
    expect((await install).response).toBe(-1);
    expect((await showConfirmation(owner, prompt, first.signal)).response).toBe(-1);
    vi.spyOn(owner, 'isVisible').mockReturnValue(false);
    expect((await showConfirmation(owner, prompt)).response).toBe(-1);
    expect(await invoke('beings:confirmation-pending')).toBeNull();
  });

  it('cancels an installation when closing hides the window without a native hide event', async () => {
    const { handle, owner, invoke } = setup();
    registerConfirmationIpc(handle, () => owner);
    Object.assign(owner, { isResizable: () => true, isFullScreen: () => false, hide: vi.fn() });
    const install = showConfirmation(owner, { title: 'Plugin', message: 'Install?', buttons: ['Cancel', 'Install'] });
    await windowPresentation(owner).hide();
    expect(owner.hide).toHaveBeenCalledOnce();
    expect(await invoke('beings:confirmation-pending')).toBeNull();
    expect((await install).response).toBe(-1);
  });

  it.each(['navigate', 'hide', 'closed', 'crash', 'shutdown'])('cancels all requests on %s', async reason => {
    const { handle, owner, contents, invoke } = setup();
    registerConfirmationIpc(handle, () => owner);
    const requests = ['A', 'B'].map(title => showConfirmation(owner, { title, message: 'Install?', buttons: ['Cancel', 'Install'] }));
    contents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
    contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
    expect(await invoke('beings:confirmation-pending')).toMatchObject({ title: 'A' });
    if (reason === 'navigate') contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    else if (reason === 'crash') contents.emit('render-process-gone');
    else if (reason === 'shutdown') setConfirmationsBlocked(owner, true);
    else owner.emit(reason);
    expect(await invoke('beings:confirmation-pending')).toBeNull();
    expect((await Promise.all(requests)).map(answer => answer.response)).toEqual([-1, -1]);
    expect(contents.eventNames()).toEqual([]);
    expect(owner.eventNames()).toEqual([]);
  });

  it('rejects another window, child frames, navigated shells and closed windows before invoking capabilities', async () => {
    const fixture = setup();
    await expect(fixture.invoke('beings:save', eventFor({}, fixture.frame))).rejects.toThrow('Untrusted');
    await expect(fixture.invoke('beings:save', eventFor(fixture.contents, { url: fixture.frame.url }))).rejects.toThrow('Untrusted');
    fixture.frame.url = 'beings://desktop/?untrusted';
    await expect(fixture.invoke()).rejects.toThrow('Untrusted');
    fixture.frame.url = 'beings://desktop/';
    fixture.close();
    await expect(fixture.invoke()).rejects.toThrow('Untrusted');
    expect(fixture.callback).not.toHaveBeenCalled();
  });

  it('reads live shutdown and recovery flags while keeping manual recovery available', async () => {
    const fixture = setup();
    expect(await fixture.invoke()).toBe('allowed');
    fixture.state.blocked = true;
    for (const channel of ['beings:save', 'beings:portal-stop', 'beings:portal-force-start']) await expect(fixture.invoke(channel)).rejects.toThrow('升级恢复');
    expect(await fixture.invoke('beings:portal-start')).toBe('allowed');
    fixture.state.blocked = false;
    expect(await fixture.invoke()).toBe('allowed');
    fixture.state.quitting = true;
    await expect(fixture.invoke('beings:portal-start')).rejects.toThrow('正在退出');
    expect(await fixture.invoke('beings:diagnostics')).toBe('allowed');
    expect(await fixture.invoke('beings:browser-bounds')).toBe('allowed');
  });

  it('reports capability failures without leaking the original message', async () => {
    const fixture = setup();
    fixture.handle('beings:language', () => { throw new Error('private credential'); });
    await expect(fixture.invoke('beings:language')).rejects.toThrow('redacted error');
    expect(fixture.errorLog.report).toHaveBeenCalledWith('beings:language', expect.any(Error));
  });

  it('keeps named requests typed and validates language changes before committing them', async () => {
    const { handle, contents, frame } = setup();
    type LanguageHandler = Parameters<typeof handle<'beings:language'>>[1];
    expectTypeOf<LanguageHandler>().parameters.toEqualTypeOf<[preference?: LanguagePreference]>();
    expectTypeOf<LanguageHandler>().returns.toEqualTypeOf<LanguagePreference | Promise<LanguagePreference>>();
    expectTypeOf<typeof invoke<'beings:language'>>().returns.toEqualTypeOf<Promise<LanguagePreference>>();
    expectTypeOf<typeof invoke<'beings:attachment-source'>>().parameters.toEqualTypeOf<['beings:attachment-source', string]>();

    const directory = await mkdtemp(path.join(os.tmpdir(), 'town-ipc-'));
    const previous = locale;
    initializeLocale('zh');
    let stop: (() => void) | undefined;
    try {
      const { loadAppearance } = await import('../../desktop/main/app/appearance');
      const appearance = await loadAppearance(directory, () => null);
      const changed = vi.fn();
      const updateState: Awaited<ReturnType<DesktopAPI['updateState']>> = {
        phase: 'idle', currentVersion: '1.0.0-rc.1', channel: 'rc', message: '', releaseUrl: '',
      };
      handle('beings:update-state', () => updateState);
      handle('beings:check-updates', channel => ({ ...updateState, channel: channel ?? updateState.channel }));
      const download = vi.fn();
      handle('beings:download-update', download);
      mocks.invoke.mockImplementation((channel, ...args) => mocks.handlers.get(channel)!(eventFor(contents, frame), ...args));
      vi.stubGlobal('process', { ...process, isMainFrame: true });
      await import('../../desktop/preload/preload');
      stop = appearance.registerIpc(handle, new MutationQueue().run, vi.fn(), changed);
      const [name, api] = mocks.expose.mock.calls[0] as [string, DesktopAPI];
      expect(name).toBe('beings');
      expect(api).not.toHaveProperty('invoke');
      expect(await api.appearance()).toBe('light');
      expect(await api.updateState()).toEqual(updateState);
      expect(await api.checkUpdates('rc')).toMatchObject({ channel: 'rc' });
      await api.downloadUpdate('1.0.0');
      expect(download).toHaveBeenCalledWith('1.0.0');
      expect(await api.language!()).toBe('system');
      expect(await api.language!('en')).toBe('en');
      await expect(mocks.invoke('beings:language', 'invalid')).rejects.toThrow('redacted error');
      expect(await api.language!()).toBe('en');
      expect(await readFile(path.join(directory, 'language'), 'utf8')).toBe('en');
      expect(locale).toBe('en');
      expect(changed).toHaveBeenCalledTimes(1);
      const addPack = () => localeRuntime.addLanguage({ id: 'qab', label: 'Test', fallback: 'en' });
      const unload = addPack();
      try {
        expect(await api.language!('qab')).toBe('qab');
        expect(locale).toBe('qab');
      } finally {
        unload();
      }
      expect(locale).not.toBe('qab');
      expect(await api.language!()).toBe('qab');
      expect(await readFile(path.join(directory, 'language'), 'utf8')).toBe('qab');
      await expect(api.language!('qab')).rejects.toThrow('redacted error');
      const remove = addPack();
      try {
        expect(locale).toBe('qab');
        expect(await api.language!('en')).toBe('en');
      } finally {
        remove();
      }
      expect(changed).toHaveBeenCalledTimes(7);
      changed.mockClear();
      await mkdir(path.join(directory, 'language.tmp'));
      await expect(api.language!('zh')).rejects.toThrow('redacted error');
      expect(locale).toBe('en');
      expect(await api.language!()).toBe('en');
      expect(changed).not.toHaveBeenCalled();
    } finally {
      stop?.();
      initializeLocale(previous);
      vi.unstubAllGlobals();
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe('desktop lifecycle', () => {
  const setup = () => {
    const queue = new MutationQueue();
    const options = {
      clientName: 'Test Desktop', shellURL: () => 'beings://desktop/', errorLog: log(), exclusive: queue.run,
      canCleanup: () => true, cleanup: vi.fn(async () => {}), finishServices: vi.fn(),
      resumeAfterFailedShutdown: vi.fn(async () => {}), cancelPairing: vi.fn(), closePluginSessions: vi.fn(),
      closeComputerPreview: vi.fn(), recoverPlugins: vi.fn(), matchesPlugin: () => false,
    };
    const lifecycle = new DesktopLifecycle(options);
    const window = Object.assign(new EventEmitter(), {
      webContents: Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn() }),
      isDestroyed: () => false, isVisible: () => true, isMinimized: () => false, isResizable: () => true,
      show: vi.fn(), focus: vi.fn(),
    });
    mocks.createWindow.mockReturnValue({ window, browser: {} });
    lifecycle.start(async () => {});
    return { queue, options, lifecycle, window };
  };

  it('defers second-launch visibility until the shell is ready and reuses its native window', () => {
    const { lifecycle, window } = setup();
    mocks.app.emit('second-instance', {}, []);
    expect(mocks.createWindow).not.toHaveBeenCalled();
    lifecycle.openWhenReady();
    mocks.app.emit('second-instance', {}, []);
    expect(mocks.createWindow).toHaveBeenCalledTimes(1);
    expect(window.show).toHaveBeenCalledTimes(1);
    expect(window.focus).toHaveBeenCalledTimes(1);
  });

  it.each(['close', 'hide', 'minimize'])('ends the live preview on %s, but keeps it on blur', event => {
    const { lifecycle, window, options } = setup();
    lifecycle.openWhenReady();
    window.emit('blur');
    expect(options.closeComputerPreview).not.toHaveBeenCalled();
    window.emit(event);
    expect(options.closeComputerPreview).toHaveBeenCalledOnce();
  });

  it('retains an installer request arriving before startup registers its shutdown callback', async () => {
    const { lifecycle, queue } = setup();
    const shutdown = vi.fn(async () => {});
    mocks.app.emit('second-instance', {}, ['--prepare-installer=0.1.12']);
    lifecycle.setInstallerShutdown(shutdown);
    await queue.revision;
    expect(shutdown).toHaveBeenCalledExactlyOnceWith('0.1.12');
  });

  it.each(['quit', 'installer'] as const)('releases pending and queued plugin reviews before %s cleanup', async trigger => {
    const { lifecycle, queue, options, window } = setup();
    lifecycle.openWhenReady();
    const contents = window.webContents;
    const review = () => showConfirmation(lifecycle.window!, { title: 'Plugin', message: 'Install?', buttons: ['Cancel', 'Install'] });
    const active = queue.run(review);
    const queued = queue.run(review);
    await Promise.resolve();
    expect(contents.send).toHaveBeenCalledWith('beings:confirmation-changed');
    if (trigger === 'quit') {
      mocks.app.emit('before-quit', { preventDefault: vi.fn() });
    } else {
      lifecycle.setInstallerShutdown(options.cleanup);
      mocks.app.emit('second-instance', {}, ['--prepare-installer=0.1.12']);
    }
    await queue.revision;
    expect((await active).response).toBe(-1);
    expect((await queued).response).toBe(-1);
    expect(options.cleanup).toHaveBeenCalledOnce();
    expect(queue.pending).toBe(0);
    if (trigger === 'installer') {
      // The install callback returned without quitting. Reviews must work again.
      contents.send.mockClear();
      const resumed = review();
      expect(contents.send).toHaveBeenCalledWith('beings:confirmation-changed');
      window.emit('hide');
      await resumed;
    }
  });

  it('resumes after failed cleanup and permits an explicit retry', async () => {
    const { lifecycle, options, queue, window } = setup();
    lifecycle.openWhenReady();
    options.cleanup.mockRejectedValueOnce(new Error('stop failed'));
    const event = { preventDefault: vi.fn() };
    mocks.app.emit('before-quit', event);
    await queue.revision;
    await vi.waitFor(() => expect(lifecycle.error).toContain('退出未完成'));
    expect(lifecycle.quitting).toBe(false);
    expect(window.webContents.send).toHaveBeenCalledWith('beings:confirmation-changed');
    expect(options.resumeAfterFailedShutdown).toHaveBeenCalledOnce();
    expect(mocks.app.quit).not.toHaveBeenCalled();
    mocks.app.emit('before-quit', event);
    await vi.waitFor(() => expect(mocks.app.quit).toHaveBeenCalledOnce());
    expect(options.finishServices).toHaveBeenCalledOnce();
    expect(options.cleanup).toHaveBeenCalledTimes(2);
    expect(lifecycle.quitting).toBe(true);
    const finalEvent = { preventDefault: vi.fn() };
    mocks.app.emit('before-quit', finalEvent);
    expect(finalEvent.preventDefault).not.toHaveBeenCalled();
  });
});

describe('Portal save input boundary', () => {
  it('restores the prior settings when the selected folder changes before the location change is committed',async()=>{
    const {registerPortalIpc}=await import('../../desktop/main/portal/ipc');
    const handlers=new Map<string,(...args:any[])=>unknown>();
    const previous={workspace:'/original',allowExec:false};
    const candidate={workspace:'/chosen',workspaceSelection:{path:'/chosen',revision:1,object:'selected'}};
    const save=vi.fn(async()=>{});
    const afterSave=vi.fn();
    const commit=vi.fn(async(apply:()=>Promise<void>, restore:()=>Promise<void>)=>{
      await apply();
      await restore();
      throw Error('folder changed');
    });
    const prepareWorkspace=vi.fn(async()=>commit);
    registerPortalIpc({
      handle:(key,fn)=>{handlers.set(key,fn)},
      exclusive:new MutationQueue().run,
      controller:{save} as unknown as import('../../desktop/main/portal/controller').PortalController,
      snapshot:()=>({settings:previous}) as import('../../desktop/shared/types').Snapshot,
      beforeSave:()=>{},afterSave,prepareWorkspace,
    });
    const invoke=handlers.get('beings:save')!;
    await expect(invoke({...candidate,connectionLink:'other'})).rejects.toThrow();
    expect(save).not.toHaveBeenCalled();
    await expect(invoke(candidate)).rejects.toThrow('folder changed');
    expect(prepareWorkspace).toHaveBeenCalledWith(candidate.workspaceSelection,candidate.workspace);
    expect(save.mock.calls).toEqual([[candidate,undefined],[previous]]);
    expect(afterSave).not.toHaveBeenCalled();
  });
  it('rejects invalid setup before cancelling current work and forwards valid input', async () => {
    const { registerPortalIpc } = await import('../../desktop/main/portal/ipc');
    const handlers = new Map<string, (...args: any[]) => unknown>();
    const order: string[] = [];
    const save = vi.fn(async () => { order.push('save'); });
    registerPortalIpc({
      handle: (channel, callback) => { handlers.set(channel, callback); },
      exclusive: new MutationQueue().run,
      controller: { save } as unknown as import('../../desktop/main/portal/controller').PortalController,
      beforeSave: () => { order.push('before'); },
      afterSave: async () => { await new Promise(resolve => setTimeout(resolve, 0)); order.push('after'); },
      snapshot: () => { order.push('snapshot'); return {} as import('../../desktop/shared/types').Snapshot; },
    });
    const invoke = handlers.get('beings:save')!;
    await expect(invoke({ subagentEnabled: 'yes' })).rejects.toThrow('开关状态');
    await expect(invoke({ subagentSetup: { provider: 'unknown' } })).rejects.toThrow('提供商');
    expect(order).toEqual([]);
    expect(save).not.toHaveBeenCalled();
    const input = { workspace: '', portalBinary: '', portalName: '', autoStart: false, allowExec: true, kitsEnabled: true,
      subagentEnabled: false, subagentSetup: { provider: 'openai', model: 'fixture', api_key: '', thinking: 'medium' } };
    await invoke(input);
    expect(save).toHaveBeenCalledExactlyOnceWith(input, undefined);
    expect(order).toEqual(['before', 'save', 'after', 'snapshot']);
  });
});
