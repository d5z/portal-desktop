import { locale, localeRuntime } from '../../shared/i18n';
import { DEVTOOLS_ENABLED } from '../../shared/environment';
import { sendDesktopEvent } from './events';
import { BrowserWindow, nativeTheme, type BrowserWindowConstructorOptions } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { macWindowModule, nativeResource } from './resources';
import { CLIENT_NAME, systemIcon } from './branding';
import { windowPresentation } from './window-presentation';
import { floatingComposerWindow } from './floating-composer';
import { ClientBrowser } from '../browser/browser';

export interface MainWindowOptions {
  backgroundColor?: string;
  symbolColor?: string;
  shellURL: () => string;
  recoverPlugins?: () => void;
  pluginRoute?: (url: URL) => boolean;
  isQuitting: () => boolean;
  isSessionEnding: () => boolean;
  markSessionEnding: () => void;
  openExternal: (url: string) => void;
  onBrowser: (browser: ClientBrowser) => void;
  onClosed: (window: BrowserWindow) => void;
  onHideError: (error: unknown) => void;
}

export function createMainWindow(options: MainWindowOptions) {
  const window = new BrowserWindow({
    ...clientWindowOptions(),
    // Keep the system caption controls and maximize hit target for Windows Snap.
    ...(process.platform === 'win32'
      ? {
          titleBarStyle: 'hidden' as const,
          titleBarOverlay: {
            height: 32,
            color: '#00000000',
            symbolColor: options.symbolColor,
          },
        }
      : {}),
    ...(options.backgroundColor && { backgroundColor: options.backgroundColor }),
    ...(process.platform === 'darwin'
      ? { backgroundColor: '#00000000', vibrancy: 'hud' as const }
      : {}),
  });
  if (process.platform === 'darwin' && existsSync(nativeResource('macos-window.node'))) {
    const { layoutWindowButtons } = macWindowModule();
    const layoutButtons = () => {
      if (!window.isFullScreen()) layoutWindowButtons(window.getNativeWindowHandle());
    };
    layoutButtons();
    // AppKit restores the system spacing when it lays out the title bar.
    window.on('resize', layoutButtons);
    window.on('leave-full-screen', layoutButtons);
  }
  const syncFullscreen = () =>
    sendDesktopEvent(window.webContents, 'beings:window-fullscreen', window.isFullScreen());
  window.on('enter-full-screen', syncFullscreen);
  window.on('leave-full-screen', syncFullscreen);
  window.webContents.on('did-finish-load', syncFullscreen);
  // A reload reuses the BrowserWindow's original command-line arguments.
  window.webContents.on('did-finish-load', () =>
    sendDesktopEvent(window.webContents, 'beings:locale-changed', localeRuntime.hostState()),
  );
  const presentation = windowPresentation(window);
  if (process.platform === 'win32') {
    window.setMenuBarVisibility(false);
    // ICON_SMALL stays black; taskbar-icons updates ICON_BIG independently.
  }
  window.webContents.on('before-input-event', (event, input) => {
    if (
      input.type === 'keyDown' &&
      (input.control || input.meta) &&
      input.alt &&
      input.shift &&
      input.key.toLowerCase() === 'p'
    ) {
      event.preventDefault();
      options.recoverPlugins?.();
      return;
    }
    if (!DEVTOOLS_ENABLED || input.type !== 'keyDown' || input.key !== 'F12' || input.isAutoRepeat)
      return;
    event.preventDefault();
    if (window.webContents.isDevToolsOpened()) window.webContents.closeDevTools();
    else window.webContents.openDevTools({ mode: 'detach' });
  });
  const openComposer = floatingComposerWindow(window);
  window.webContents.setWindowOpenHandler((details) => {
    const composer = openComposer(details);
    if (composer) return composer;
    options.openExternal(details.url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event) => {
    // Renderer-initiated reload is needed to discard third-party global state.
    // Only the exact bundled shell may replace the main document.
    if (event.url !== options.shellURL()) event.preventDefault();
  });
  window.webContents.on('will-frame-navigate', (event) => {
    const url = event.url;
    const parsed = new URL(url);
    // Open web destinations without replacing the preview or exposing host pages.
    if (event.frame?.url.startsWith('beings://preview/')) {
      const scope = new URL(event.frame.url).pathname.match(/^\/[a-f0-9-]{36}\//)?.[0];
      if (
        !event.isMainFrame &&
        scope &&
        parsed.protocol === 'beings:' &&
        parsed.host === 'preview' &&
        parsed.pathname.startsWith(scope) &&
        /\.html?$/i.test(parsed.pathname)
      )
        return;
      event.preventDefault();
      if (['http:', 'https:', 'mailto:'].includes(parsed.protocol)) options.openExternal(url);
      return;
    }
    if (
      !event.isMainFrame &&
      event.frame?.parent?.url === options.shellURL() &&
      options.pluginRoute?.(parsed)
    )
      return;
    const localPreview =
      !event.isMainFrame &&
      parsed.protocol === 'beings:' &&
      parsed.hostname === 'preview' &&
      event.frame?.parent?.url === options.shellURL();
    if (localPreview) return;
    const pluginDocument =
      !event.isMainFrame &&
      parsed.protocol === 'beings:' &&
      parsed.hostname === 'plugins' &&
      /^\/[a-f0-9-]{36}\.html$/.test(parsed.pathname);
    if (pluginDocument) return;
    // Plugin documents cannot navigate to host pages, external sites or custom protocols.
    if (event.frame?.url.startsWith('beings://plugins/')) {
      event.preventDefault();
      return;
    }
    // Only the shell and its bundled examples may embed the isolated Intelligent UI runtime.
    // The runtime is an ordinary navigation, so CSP permission alone is insufficient.
    const parentURL = event.frame?.parent?.url;
    // DSH notification clicks focus this host instead of launching another app.
    if (url === 'dsh://open' && parentURL === options.shellURL()) {
      event.preventDefault();
      presentation.show();
      return;
    }
    const chatParent = parentURL ? new URL(parentURL) : undefined;
    const runtimeDocument =
      !event.isMainFrame &&
      parsed.protocol === 'beings:' &&
      parsed.hostname === 'chat' &&
      parsed.pathname === '/iui-runtime.html' &&
      !parsed.search &&
      !parsed.hash &&
      (parentURL === options.shellURL() ||
        (chatParent?.protocol === 'beings:' &&
          chatParent.hostname === 'chat' &&
          chatParent.pathname === '/ui-examples.html'));
    if (runtimeDocument) return;
    if (
      !event.isMainFrame &&
      parentURL === options.shellURL() &&
      url === 'beings://chat/legacy-storage.html'
    )
      return;
    // Only the shell may embed the bundled, sandboxed slide renderer.
    const previewURL = new URL('pptx-preview.html', options.shellURL()).href;
    if (!event.isMainFrame && parentURL === options.shellURL() && url === previewURL) return;
    if (parsed.protocol === 'beings:' && parsed.hostname === 'chat') {
      const examples =
        !event.isMainFrame &&
        parentURL === options.shellURL() &&
        parsed.pathname === '/ui-examples.html' &&
        !!parsed.searchParams.get('revision');
      if (!examples) event.preventDefault();
      return;
    }
    if (url !== options.shellURL()) {
      event.preventDefault();
      options.openExternal(url);
    }
  });

  const browser = new ClientBrowser(window, (state) => {
    if (!window.isDestroyed() && !window.webContents.isDestroyed())
      sendDesktopEvent(window.webContents, 'beings:browser-state', state);
  });
  options.onBrowser(browser);
  window.on('close', (event) => {
    if (options.isQuitting() || options.isSessionEnding()) return;
    event.preventDefault();
    void presentation.hide().catch((error) => {
      presentation.show();
      options.onHideError(error);
    });
  });
  // Let Windows logoff/shutdown close the app rather than hide the window.
  window.on('query-session-end', options.markSessionEnding);
  window.on('closed', () => options.onClosed(window));
  void window.loadURL(options.shellURL());
  return { window, browser };
}

/** Shared native caption, icon and platform styling for client-owned windows. */
export function clientWindowOptions(
  ...additionalArguments: string[]
): BrowserWindowConstructorOptions {
  return {
    width: 1280,
    height: 860,
    minWidth: 920,
    minHeight: 640,
    title: CLIENT_NAME,
    icon: systemIcon(false),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#212121' : '#ffffff',
    ...(process.platform === 'win32' ? { backgroundMaterial: 'none' as const } : {}),
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    autoHideMenuBar: process.platform === 'win32',
    trafficLightPosition: { x: 8, y: 12 },
    webPreferences: {
      devTools: DEVTOOLS_ENABLED,
      additionalArguments: ['--town-locale=' + locale, ...additionalArguments],
      preload: path.join(__dirname, 'preload.js'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
    },
  };
}
