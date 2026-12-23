import { afterEach, expect, it, vi } from 'vitest';
const shellTheme = vi.hoisted(() => ({ light: 0 }));
vi.mock('node:child_process', () => ({ execFile: (_file: string, _args: string[], _options: unknown, done: Function) =>
  done(null, `SystemUsesLightTheme    REG_DWORD    0x${shellTheme.light}`) }));

vi.mock('electron', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    app: { isPackaged: false, getAppPath: () => '/client' },
    nativeTheme: Object.assign(new EventEmitter(), {
      shouldUseDarkColors: false, shouldUseDarkColorsForSystemIntegratedUI: false,
    }),
    BrowserWindow: class extends EventEmitter {
      constructor(public options: unknown) { super(); }
      webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn() });
      setMenuBarVisibility = vi.fn();
      setAppDetails = vi.fn();
      setIcon = vi.fn();
      hookWindowMessage = vi.fn();
      isDestroyed = () => false;
      isResizable = () => true;
      loadURL = vi.fn();
    },
  };
});
vi.mock('../../desktop/main/browser/browser', () => ({ ClientBrowser: class {} }));
import { nativeTheme } from 'electron';
import { createMainWindow } from '../../desktop/main/app/window';
import { refreshSystemTheme, watchSystemTheme } from '../../desktop/main/app/system-theme';

afterEach(() => { nativeTheme.removeAllListeners(); vi.restoreAllMocks(); });

it('allows reloading the Town shell while blocking other main-window destinations', () => {
  const { window } = createMainWindow({
    shellURL: () => 'beings://desktop/', isQuitting: () => false, isSessionEnding: () => false,
    markSessionEnding: vi.fn(), openExternal: vi.fn(), onBrowser: vi.fn(), onClosed: vi.fn(), onHideError: vi.fn(),
  });
  for (const url of ['beings://desktop/', 'https://example.invalid/', 'beings://chat/', 'beings://desktop/other.html']) {
    const preventDefault = vi.fn();
    window.webContents.emit('will-navigate', { url, preventDefault });
    expect(preventDefault.mock.calls.length).toBe(url === 'beings://desktop/' ? 0 : 1);
  }
});

it('keeps the caption black while shell theme listeners follow Windows independently', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
  const { window } = createMainWindow({
    backgroundColor: '#11171B',
    shellURL: () => 'beings://desktop/', isQuitting: () => false, isSessionEnding: () => false,
    markSessionEnding: vi.fn(), openExternal: vi.fn(), onBrowser: vi.fn(), onClosed: vi.fn(), onHideError: vi.fn(),
  });
  expect(window).toMatchObject({ options: { backgroundColor: '#11171B' } });
  expect((window as unknown as { options: { icon: string } }).options.icon).toMatch(/logo\.png$/);
  expect(window.setAppDetails).not.toHaveBeenCalled();
  const shellIcon = vi.fn();
  const stopWatching = watchSystemTheme(shellIcon);
  await vi.waitFor(() => expect(shellIcon).toHaveBeenLastCalledWith(true));
  shellTheme.light = 1;
  Object.assign(nativeTheme, { shouldUseDarkColors: true, shouldUseDarkColorsForSystemIntegratedUI: false });
  nativeTheme.emit('updated');
  await vi.waitFor(() => expect(shellIcon).toHaveBeenLastCalledWith(false));
  shellTheme.light = 0;
  // The taskbar icon controller owns WM_SETTINGCHANGE for all client windows.
  refreshSystemTheme();
  await vi.waitFor(() => expect(shellIcon).toHaveBeenLastCalledWith(true));
  stopWatching();
  window.emit('closed');
  nativeTheme.emit('updated');
  await Promise.resolve();
  expect(window.setIcon).not.toHaveBeenCalled();
});
