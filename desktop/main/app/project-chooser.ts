import type { BrowserWindow, BrowserWindowConstructorOptions, OpenDialogOptions, OpenDialogReturnValue } from 'electron';

const CHOOSER_WIDTH = 560;
const CHOOSER_HEIGHT = 160;

/** The window showOpenDialog is parented to. Destroying it is the only way to dismiss the dialog. */
interface ChooserWindow {
  isDestroyed(): boolean;
  isVisible(): boolean;
  show(): void;
  focus(): void;
  destroy(): void;
}

interface ChooserOwner {
  isDestroyed(): boolean;
  getBounds(): { x: number; y: number; width: number; height: number };
}

/**
 * Opens the Work project directory dialog on a visible window.
 * On macOS the dialog is a sheet of that window: a hidden parent keeps the sheet off screen,
 * and a modal child is itself a sheet, which cannot present another sheet. The window stays a
 * normal child of the main window, centered over it, so the sheet is on screen and destroying
 * the child still dismisses the dialog. The child is destroyed when the person finishes, cancels, or the wait expires.
 */
export function createProjectChooser<T extends ChooserWindow>(input: {
  BrowserWindow: new (options: BrowserWindowConstructorOptions) => T;
  showOpenDialog: (window: T, options: OpenDialogOptions) => Promise<OpenDialogReturnValue>;
  owner: () => ChooserOwner | null | undefined;
  log: (detail: string) => void;
}) {
  let projectChooser: T | undefined;
  const cancelProjectChoice = () => {
    const chooser = projectChooser;
    if (chooser && !chooser.isDestroyed()) chooser.destroy();
  };
  const chooseProject = async (suggestedDirectory?: string) => {
    const openedAt = Date.now();
    input.log(JSON.stringify({ event: 'opened', suggestedDirectory: suggestedDirectory || null, result: null, durationMs: 0 }));
    const owner = input.owner();
    const alive = owner && !owner.isDestroyed() ? owner : undefined;
    const bounds = alive?.getBounds();
    const options: BrowserWindowConstructorOptions = {
      show: true,
      width: CHOOSER_WIDTH,
      height: CHOOSER_HEIGHT,
      title: 'Being 请求添加 Work 项目',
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
    // Order the parent on screen before the sheet attaches. A sheet parented to a window that is not shown never appears.
    if (!parent.isVisible()) parent.show();
    parent.focus();
    try {
      const result = await input.showOpenDialog(parent, { title: 'Being 请求添加 Work 项目', message: '选择任务将要使用的项目目录。', defaultPath: suggestedDirectory, properties: ['openDirectory', 'createDirectory'] });
      const directory = result.canceled ? null : result.filePaths[0];
      input.log(JSON.stringify({ event: 'closed', suggestedDirectory: suggestedDirectory || null, result: directory || 'cancelled', durationMs: Date.now() - openedAt }));
      return directory;
    } finally {
      if (projectChooser === parent) projectChooser = undefined;
      if (!parent.isDestroyed()) parent.destroy();
    }
  };
  return { chooseProject, cancelProjectChoice };
}
