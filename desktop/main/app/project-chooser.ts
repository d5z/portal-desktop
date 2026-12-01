import { createRequire } from 'node:module';
import path from 'node:path';
import type { BrowserWindow, BrowserWindowConstructorOptions, OpenDialogOptions, OpenDialogReturnValue } from 'electron';

const CHOOSER_WIDTH = 560;
const CHOOSER_HEIGHT = 160;
const TITLE = 'Being 请求添加 Work 项目';

/** The window showOpenDialog is parented to. Destroying it is the only way to dismiss the dialog. */
interface ChooserWindow {
  isDestroyed(): boolean;
  isVisible(): boolean;
  show(): void;
  focus(): void;
  destroy(): void;
  close?(): void;
  showInactive?(): void;
  moveTop?(): void;
  isAlwaysOnTop?(): boolean;
  setAlwaysOnTop?(flag: boolean, level?: 'normal' | 'floating' | 'torn-off-menu' | 'modal-panel' | 'main-menu' | 'status' | 'pop-up-menu' | 'screen-saver' | 'dock', relativeLevel?: number): void;
}

interface ChooserOwner {
  isDestroyed(): boolean;
  getBounds(): { x: number; y: number; width: number; height: number };
}

/**
 * Cancels the native open panel. Electron's dialog has no close method, and closing the
 * parent with a sheet still attached makes AppKit report the current folder as the choice.
 * Returns false when this process has no addon, so the caller must not close the window itself.
 */
function cancelNativePanel() {
  if (process.platform !== 'darwin') return false;
  try {
    const req = createRequire(path.join(process.cwd(), 'package.json'));
    const addon = req(path.join(process.cwd(), 'desktop/main/app/mac-panel.node')) as { cancelOpenPanels?: () => number };
    if (typeof addon.cancelOpenPanels !== 'function') return false;
    addon.cancelOpenPanels();
    return true;
  } catch {
    return false;
  }
}

/**
 * Opens the Work project directory dialog on a visible window.
 * On macOS the dialog is a sheet of that window: a hidden parent keeps the sheet off screen,
 * and a modal child is itself a sheet, which cannot present another sheet. The window stays a
 * normal child of the main window, centered over it. A child shown while this app is not active
 * stays out of the on-screen list; a floating level orders it (and its sheet) on screen without
 * the other app having to give up the front. The child is destroyed when the person finishes,
 * cancels, or the wait expires.
 */
export function createProjectChooser<T extends ChooserWindow>(input: {
  BrowserWindow: new (options: BrowserWindowConstructorOptions) => T;
  showOpenDialog: (window: T, options: OpenDialogOptions) => Promise<OpenDialogReturnValue>;
  owner: () => ChooserOwner | null | undefined;
  log: (detail: string) => void;
  /** Makes this app active so a sheet that was showing over another app can finish closing. */
  activate?: () => void;
}) {
  let projectChooser: T | undefined;
  let opened: { suggestedDirectory: string | null; at: number; closed: boolean } | undefined;
  let native = false;
  let released = false;
  const logClosed = (result: string) => {
    if (!opened || opened.closed) return;
    opened.closed = true;
    input.log(JSON.stringify({ event: 'closed', suggestedDirectory: opened.suggestedDirectory, result, durationMs: Date.now() - opened.at }));
  };
  // A window that hosted the panel stays in the window server after close until some other window
  // is shown. Show a short-lived child to commit that, then close the child the same way a child
  // that never hosted a panel goes away.
  const pump = () => {
    if (!native) return;
    try {
      const owner = input.owner();
      const alive = owner && !owner.isDestroyed() ? owner : undefined;
      const flush = new input.BrowserWindow({
        show: true, width: 90, height: 70, skipTaskbar: true, x: 0, y: 0,
        ...(alive ? { parent: alive as BrowserWindow } : {}),
      });
      flush.setAlwaysOnTop?.(true, 'floating');
      flush.showInactive?.();
      setTimeout(() => {
        try {
          if (!flush.isDestroyed()) flush.close?.();
          if (!flush.isDestroyed()) flush.destroy();
        } catch { /* The flush window already went away. */ }
      }, 500);
    } catch { /* The app is already quitting. */ }
  };
  const release = (chooser: T) => {
    if (released) return;
    released = true;
    if (native) {
      input.activate?.();
      // close() while the sheet is still attached confirms whatever folder is showing. Only close after cancel: has run.
      const cancelled = cancelNativePanel();
      if (chooser.isAlwaysOnTop?.()) chooser.setAlwaysOnTop?.(false);
      if (cancelled && !chooser.isDestroyed()) chooser.close?.();
    }
    if (!chooser.isDestroyed()) chooser.destroy();
    pump();
  };
  const cancelProjectChoice = () => {
    const chooser = projectChooser;
    if (!chooser || chooser.isDestroyed()) return;
    logClosed('timeout');
    release(chooser);
  };
  const chooseProject = async (suggestedDirectory?: string) => {
    const openedAt = Date.now();
    opened = { suggestedDirectory: suggestedDirectory || null, at: openedAt, closed: false };
    released = false;
    input.log(JSON.stringify({ event: 'opened', suggestedDirectory: suggestedDirectory || null, result: null, durationMs: 0 }));
    const owner = input.owner();
    const alive = owner && !owner.isDestroyed() ? owner : undefined;
    const bounds = alive?.getBounds();
    const options: BrowserWindowConstructorOptions = {
      show: true,
      width: CHOOSER_WIDTH,
      height: CHOOSER_HEIGHT,
      title: TITLE,
      skipTaskbar: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      ...(bounds
        ? { x: Math.round(bounds.x + (bounds.width - CHOOSER_WIDTH) / 2), y: Math.round(bounds.y + (bounds.height - CHOOSER_HEIGHT) / 2) }
        : { center: true }),
    };
    if (alive) options.parent = alive as BrowserWindow;
    const parent = new input.BrowserWindow(options);
    projectChooser = parent;
    native = typeof parent.setAlwaysOnTop === 'function';
    // Order the parent on screen before the sheet attaches. A sheet parented to a window that is not shown never appears.
    if (!parent.isVisible()) parent.show();
    if (native) {
      parent.setAlwaysOnTop?.(true, 'floating');
      parent.showInactive?.();
      parent.moveTop?.();
    }
    parent.focus();
    try {
      const result = await input.showOpenDialog(parent, { title: TITLE, message: '选择任务将要使用的项目目录。', defaultPath: suggestedDirectory, properties: ['openDirectory', 'createDirectory'] });
      const directory = result.canceled ? null : result.filePaths[0];
      logClosed(directory || 'cancelled');
      return directory ?? null;
    } finally {
      if (projectChooser === parent) projectChooser = undefined;
      release(parent);
    }
  };
  return { chooseProject, cancelProjectChoice };
}
