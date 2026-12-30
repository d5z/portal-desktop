import { t } from '../locales/app';
import { DEVTOOLS_ENABLED } from '../../shared/environment';
import { sendDesktopEvent } from './events';
import { randomUUID } from 'node:crypto';
import {
  BrowserWindow,
  screen,
  type HandlerDetails,
  type Rectangle,
  type WindowOpenHandlerResponse,
} from 'electron';
import type { FloatingComposerPlacement } from '../../shared/host/window';
import { macWindowModule } from './resources';
import { windowPresentation } from './window-presentation';

const controllers = new WeakMap<
  BrowserWindow,
  {
    request(enabled: boolean): string | undefined;
    focused(): BrowserWindow | undefined;
    layout(expanded: boolean, height: number): FloatingComposerPlacement | undefined;
    move(dx: number, dy: number): void;
  }
>();

export function requestFloatingComposer(shell: BrowserWindow | null, enabled: boolean) {
  return shell && !shell.isDestroyed() ? controllers.get(shell)?.request(enabled) : undefined;
}

export function focusedFloatingComposer(shell: BrowserWindow | null) {
  return shell ? controllers.get(shell)?.focused() : undefined;
}

export function layoutFloatingComposer(
  shell: BrowserWindow | null,
  expanded: boolean,
  height: number,
) {
  return shell && !shell.isDestroyed()
    ? controllers.get(shell)?.layout(expanded, height)
    : undefined;
}

export function moveFloatingComposer(shell: BrowserWindow | null, dx: number, dy: number) {
  if (shell && !shell.isDestroyed()) controllers.get(shell)?.move(dx, dy);
}

export function floatingComposerWindow(shell: BrowserWindow) {
  let widget: BrowserWindow | undefined;
  let authorization: { name: string; expires: number } | undefined;
  let rememberedPosition: { x: number; y: number } | undefined;
  const notifyClosed = () => {
    if (!shell.isDestroyed() && !shell.webContents.isDestroyed())
      sendDesktopEvent(shell.webContents, 'beings:floating-composer-closed');
  };

  const launcherWidth = 88;
  const launcherHeight = 44;
  const glass = process.platform === 'darwin' || process.platform === 'win32';
  let lastBounds: Rectangle | undefined;
  let panelOpen = false;
  let growUp = true;
  let growLeft = true;
  const updatePlacement = (bounds: Rectangle) => {
    const area = screen.getDisplayMatching(bounds).workArea;
    const up = bounds.y - area.y >= 220;
    const left = bounds.x + launcherWidth / 2 >= area.x + area.width / 2;
    if (up === growUp && left === growLeft) return;
    growUp = up;
    growLeft = left;
    if (!shell.isDestroyed() && !shell.webContents.isDestroyed()) {
      sendDesktopEvent(shell.webContents, 'beings:floating-composer-placement', {
        growUp,
        growLeft,
        glass,
      });
    }
  };
  const recordMovement = (bounds: Rectangle) => {
    if (lastBounds && rememberedPosition) {
      rememberedPosition.x += bounds.x - lastBounds.x;
      rememberedPosition.y += bounds.y - lastBounds.y;
    }
    lastBounds = bounds;
  };
  controllers.set(shell, {
    focused: () => (widget?.isFocused() ? widget : undefined),
    move(dx, dy) {
      if (!widget || widget.isDestroyed() || !rememberedPosition) return;
      const bounds = widget.getContentBounds();
      const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
      // The launcher remains reachable even while the details card is open.
      const anchorX = Math.max(
        area.x,
        Math.min(rememberedPosition.x + dx, area.x + area.width - launcherWidth),
      );
      const anchorY = Math.max(
        area.y,
        Math.min(rememberedPosition.y + dy, area.y + area.height - launcherHeight),
      );
      widget.setPosition(
        bounds.x + anchorX - rememberedPosition.x,
        bounds.y + anchorY - rememberedPosition.y,
      );
      recordMovement(widget.getContentBounds());
      if (!panelOpen)
        updatePlacement({ ...rememberedPosition, width: launcherWidth, height: launcherHeight });
    },
    request(enabled) {
      authorization = undefined;
      if (!enabled) {
        widget?.close();
        return;
      }
      if (widget && !widget.isDestroyed()) {
        widget.focus();
        return;
      }
      authorization = { name: `portal-composer-${randomUUID()}`, expires: Date.now() + 10_000 };
      return authorization.name;
    },
    layout(expanded, contentHeight) {
      if (!widget || widget.isDestroyed() || !rememberedPosition) return;
      recordMovement(widget.getContentBounds());
      const anchor = { ...rememberedPosition, width: launcherWidth, height: launcherHeight };
      const area = screen.getDisplayMatching(anchor).workArea;
      if (!panelOpen) updatePlacement(anchor);
      panelOpen = expanded;
      const { x, y } = rememberedPosition;
      const roomWidth = growLeft ? x + launcherWidth - area.x : area.x + area.width - x;
      const roomHeight = growUp ? y + launcherHeight - area.y : area.y + area.height - y;
      const width = expanded ? Math.max(launcherWidth, Math.min(352, roomWidth)) : launcherWidth;
      const height = expanded
        ? Math.max(launcherHeight, Math.min(contentHeight, roomHeight, 680))
        : launcherHeight;
      const next = {
        x: growLeft ? x + launcherWidth - width : x,
        y: growUp ? y + launcherHeight - height : y,
        width,
        height,
      };
      if (
        !lastBounds ||
        lastBounds.x !== next.x ||
        lastBounds.y !== next.y ||
        lastBounds.width !== next.width ||
        lastBounds.height !== next.height
      ) {
        // The native shell grows around the toolbar, whose screen position is unchanged.
        lastBounds = next;
        widget.setContentBounds(next);
      }
      if (!widget.isVisible()) widget.showInactive();
      return { growUp, growLeft, glass };
    },
  });

  shell.on('closed', () => widget?.destroy());
  shell.webContents.on('render-process-gone', () => widget?.destroy());

  return (details: HandlerDetails): WindowOpenHandlerResponse | undefined => {
    if (
      details.url !== 'about:blank' ||
      !authorization ||
      details.frameName !== authorization.name ||
      authorization.expires < Date.now()
    )
      return;
    authorization = undefined;
    const display = rememberedPosition
      ? screen.getDisplayNearestPoint(rememberedPosition)
      : screen.getDisplayMatching(shell.getBounds());
    const area = display.workArea;
    const x = Math.max(
      area.x,
      Math.min(
        rememberedPosition?.x ?? area.x + area.width - launcherWidth - 24,
        area.x + area.width - launcherWidth,
      ),
    );
    const y = Math.max(
      area.y,
      Math.min(
        rememberedPosition?.y ?? area.y + area.height - launcherHeight - 24,
        area.y + area.height - launcherHeight,
      ),
    );
    rememberedPosition = { x, y };
    lastBounds = undefined;
    panelOpen = false;
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        webPreferences: { devTools: DEVTOOLS_ENABLED },
        x,
        y,
        width: launcherWidth,
        height: launcherHeight,
        show: false,
        frame: false,
        transparent: true,
        backgroundColor: '#00000000',
        hasShadow: false,
        alwaysOnTop: true,
        skipTaskbar: true,
        type: process.platform === 'darwin' ? 'panel' : undefined,
        acceptFirstMouse: true,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        title: t('portalDesktopFloatingInput'),
      },
      createWindow: (options) => {
        const window = new BrowserWindow(options);
        widget = window;
        window.setAlwaysOnTop(true, 'floating');
        if (process.platform === 'darwin') {
          window.setVisibleOnAllWorkspaces(true, {
            visibleOnFullScreen: true,
            skipTransformProcessType: true,
          });
          const { configureFloatingWindow } = macWindowModule();
          configureFloatingWindow(window.getNativeWindowHandle());
        }
        const contents = window.webContents;
        contents.setWindowOpenHandler(() => ({ action: 'deny' }));
        contents.on('will-navigate', (event) => event.preventDefault());
        contents.on('will-frame-navigate', (event) => event.preventDefault());
        contents.on('content-bounds-updated', (event) => event.preventDefault());
        lastBounds = window.getContentBounds();
        window.on('move', () => {
          const bounds = window.getContentBounds();
          const moved = bounds.x !== lastBounds?.x || bounds.y !== lastBounds?.y;
          recordMovement(bounds);
          if (
            moved &&
            !panelOpen &&
            bounds.width === launcherWidth &&
            bounds.height === launcherHeight
          )
            updatePlacement(bounds);
        });
        contents.on('render-process-gone', () => window.destroy());
        window.on('closed', () => {
          if (widget === window) {
            widget = undefined;
            notifyClosed();
          }
        });
        return contents;
      },
    };
  };
}

/** Bring the existing chat forward without switching its selected scene. */
export function showComposerChat(shell: BrowserWindow | null) {
  if (shell && !shell.isDestroyed()) windowPresentation(shell).show();
}
