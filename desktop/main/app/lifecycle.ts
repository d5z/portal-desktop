import { HOME_SCHEME } from '../../shared/home/api';
import type { DesktopTheme } from '../../shared/theme';
import { setConfirmationsBlocked, showConfirmation } from './confirmation';
import { t } from '../locales/app';
import { homeFileReference } from '../../shared/files/being';
import { feishuAppId, feishuChatUrl } from '../../shared/home/feishu';
import { app, BrowserWindow, dialog, shell, type Tray } from 'electron';
import type { ClientBrowser } from '../browser/browser';
import { installerTarget } from '../updates/installer-events';
import type { ClientErrorLog } from './error-log';
import type { Exclusive } from './mutations';
import { createMainWindow } from './window';
import { windowPresentation } from './window-presentation';

interface LifecycleOptions {
  clientName: string;
  shellURL(): string;
  errorLog: ClientErrorLog;
  exclusive: Exclusive;
  canCleanup(): boolean;
  cleanup(): Promise<void>;
  finishServices(): void;
  resumeAfterFailedShutdown(): Promise<void>;
  cancelPairing(): void;
  closePluginSessions(): void;
  closeComputerPreview(): void;
  recoverPlugins(): Promise<unknown> | undefined;
  matchesPlugin(pathname: string): boolean;
}

/** Owns native window visibility, single-instance requests and process shutdown. */
export class DesktopLifecycle {
  window: BrowserWindow | null = null;
  browser: ClientBrowser | undefined;
  tray: Tray | undefined;
  quitting = false;
  error = '';
  private windowReady = false;
  private windowPalette?: () => DesktopTheme;
  private quitCleanupDone = false;
  private sessionEnding = false;
  private prepareInstallerShutdown: ((target: string) => void) | undefined;
  private pendingInstallerTarget: string | undefined;
  private pendingOAuthReturn = false;

  constructor(private options: LifecycleOptions) {}

  start(ready: () => Promise<void>) {
    app.on('browser-window-created', (_event, window) => {
      windowPresentation(window);
    });
    app.on('second-instance', (_event, argv) => {
      const args = argv ?? [];
      const callback = args.find((value) => /^being-app(?:-dev)?:/i.test(value));
      if (callback) {
        this.handleOAuthReturn(callback);
        return;
      }
      const target = installerTarget(args);
      if (target) {
        if (this.prepareInstallerShutdown) this.prepareInstallerShutdown(target);
        else this.pendingInstallerTarget = target;
        return;
      }
      if (args.includes('--quit-for-update')) {
        app.quit();
        return;
      }
      this.showWindow();
    });
    app.on('open-url', (event, url) => {
      event.preventDefault();
      this.handleOAuthReturn(url);
    });
    app
      .whenReady()
      .then(async () => {
        for (const value of process.argv) this.handleOAuthReturn(value);
        await ready();
      })
      .catch(async (error) => {
        dialog.showErrorBox(
          t('startupFailed', { clientName: this.options.clientName }),
          this.options.errorLog.report('client-startup', error, t('startupLogHint')),
        );
        await this.options.errorLog.flush();
        app.quit();
      });
    app.on('activate', this.showWindow);
    app.on('window-all-closed', () => {
      /* Explicit quit owns process cleanup. */
    });
    app.on('before-quit', (event) => {
      if (this.quitCleanupDone || this.sessionEnding || !this.options.canCleanup()) return;
      event.preventDefault();
      if (this.quitting) return;
      this.quitting = true;
      // An installer may own the mutation queue while waiting for an answer.
      // Once quitting, the shell can no longer answer through trusted IPC.
      setConfirmationsBlocked(this.window, true);
      this.options.cancelPairing();
      this.error = '';
      void this.options
        .exclusive(this.options.cleanup)
        .then(this.finishQuit)
        .catch(async (error) => {
          const detail = this.options.errorLog.report('client-quit', error);
          this.quitting = false;
          setConfirmationsBlocked(this.window, false);
          await this.options.resumeAfterFailedShutdown();
          this.error = t('quitFailureHint');
          this.showWindow();
          if (this.window && !this.window.isDestroyed())
            void showConfirmation(this.window, {
              title: t('couldntQuit'),
              message: this.error,
              detail,
              buttons: [t('ok')],
            }).catch(() => {});
        });
    });
  }

  /** OAuth result pages can only wake the window, never change the session. */
  private handleOAuthReturn(value: string) {
    if (value !== 'being-app://connector/complete' && value !== HOME_SCHEME + '://login/complete')
      return;
    if (!this.windowReady) this.pendingOAuthReturn = true;
    else this.showWindow();
  }

  setInstallerShutdown(shutdown: (target: string) => Promise<void>) {
    this.prepareInstallerShutdown = (target) => {
      setConfirmationsBlocked(this.window, true);
      void this.options
        .exclusive(async () => {
          if (this.quitting) return;
          try {
            await shutdown(target);
          } finally {
            if (!this.quitting) setConfirmationsBlocked(this.window, false);
          }
        })
        .catch((error) => {
          if (this.window && !this.window.isDestroyed())
            void showConfirmation(this.window, {
              title: t('couldntStartInstallation'),
              message: this.options.errorLog.report(
                'installer-start',
                error,
                t('installPreparationFailed'),
              ),
              detail: t('thePreviousClientAndPortalAre'),
              buttons: [t('ok')],
            });
        });
    };
    if (this.pendingInstallerTarget) {
      const target = this.pendingInstallerTarget;
      this.pendingInstallerTarget = undefined;
      this.prepareInstallerShutdown(target);
    }
  }

  readonly finishQuit = () => {
    this.options.finishServices();
    // Installer shutdown reaches here without the normal before-quit handler.
    this.quitting = true;
    this.options.cancelPairing();
    this.quitCleanupDone = true;
    this.tray?.destroy();
    app.quit();
  };

  async prepareWindowsForQuit() {
    const results = await Promise.allSettled(
      BrowserWindow.getAllWindows().map((window) => windowPresentation(window).prepareForQuit()),
    );
    const failed = results.find((result) => result.status === 'rejected');
    if (failed?.status === 'rejected') throw failed.reason;
  }

  restoreWindowsAfterFailedQuit() {
    for (const window of BrowserWindow.getAllWindows()) windowPresentation(window).cancelQuit();
  }

  openWhenReady(windowPalette?: () => DesktopTheme) {
    this.windowPalette = windowPalette;
    this.windowReady = true;
    this.createWindow();
    if (this.pendingOAuthReturn) {
      this.pendingOAuthReturn = false;
      this.showWindow();
    }
  }

  readonly showWindow = () => {
    // Second launches must not load the shell before protocols and IPC exist.
    if (this.quitting || !this.windowReady) return;
    if (!this.window) {
      this.createWindow();
      return;
    }
    windowPresentation(this.window).show();
  };

  private createWindow() {
    if (!this.windowReady || this.quitting || (this.window && !this.window.isDestroyed())) return;
    const { shellURL, errorLog, closePluginSessions, closeComputerPreview } = this.options;
    const palette = this.windowPalette?.();
    const created = createMainWindow({
      shellURL,
      backgroundColor: palette?.surface,
      symbolColor: palette?.ink,
      recoverPlugins: () => {
        void this.options.recoverPlugins()?.then(() => this.window?.webContents.reload());
      },
      pluginRoute: (url) => {
        const own = new URL(shellURL());
        // URL.origin is "null" for custom schemes; compare scheme/host explicitly.
        const sameOrigin = url.protocol === own.protocol && url.host === own.host;
        return (
          (sameOrigin || (url.protocol === 'beings:' && url.host === 'desktop')) &&
          this.options.matchesPlugin(url.pathname)
        );
      },
      isQuitting: () => this.quitting,
      isSessionEnding: () => this.sessionEnding,
      markSessionEnding: () => {
        this.sessionEnding = true;
      },
      openExternal: (url) => {
        try {
          if (homeFileReference(url)) return;
          const parsed = new URL(url);
          const appId = parsed.searchParams.get('appId');
          if (appId && feishuAppId.test(appId) && url === feishuChatUrl(appId)) {
            void shell.openExternal(url).catch(() => this.browser?.open(url));
            return;
          }
          if (['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password)
            this.browser?.open(url);
        } catch {
          /* Unsupported links stay inside the sandbox. */
        }
      },
      onBrowser: (value) => {
        this.browser = value;
      },
      onClosed: (value) => {
        if (this.window === value) this.window = null;
      },
      onHideError: (error) => {
        const message = errorLog.report('window-hide', error);
        if (this.window && !this.window.isDestroyed())
          void showConfirmation(this.window, {
            title: t('windowStillOpen'),
            message,
            buttons: [t('ok')],
          });
      },
    });
    const window = (this.window = created.window);
    this.browser = created.browser;
    errorLog.info('client-window', t('mainWindowCreated'));
    window.webContents.on('console-message', ({ level, message }) =>
      errorLog.info(`renderer-${level}`, message),
    );
    window.webContents.on('did-start-navigation', (_event, _url, inPlace, isMainFrame) => {
      if (isMainFrame && !inPlace) {
        closeComputerPreview();
        closePluginSessions();
      }
    });
    window.webContents.on('render-process-gone', (_event, details) => {
      errorLog.report('renderer-gone', JSON.stringify(details));
      closeComputerPreview();
      closePluginSessions();
    });
    window.on('unresponsive', () =>
      errorLog.report('window-unresponsive', t('mainWindowUnresponsive')),
    );
    window.on('responsive', () =>
      errorLog.info('window-responsive', t('mainWindowRespondingAgain')),
    );
    window.webContents.on('destroyed', closePluginSessions);
    window.webContents.on('destroyed', closeComputerPreview);
    // Closing on macOS can hide the window without a native hide event.
    window.on('close', closeComputerPreview);
    window.on('hide', closeComputerPreview);
    window.on('minimize', closeComputerPreview);
  }
}
