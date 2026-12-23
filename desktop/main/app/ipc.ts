import { t } from '../locales/app';
import { ipcMain, type BrowserWindow } from 'electron';
import type { DesktopRequests, DesktopResult } from '../../shared/host/ipc';
import type { ClientErrorLog } from './error-log';

export type RegisterHandler = <K extends keyof DesktopRequests>(
  channel: K,
  callback: (
    ...args: Parameters<DesktopRequests[K]>
  ) => DesktopResult<K> | Promise<DesktopResult<K>>,
) => void;

/** All desktop capability handlers pass through this top-level shell trust boundary. */
export function createTrustedHandler(options: {
  window(): BrowserWindow | null;
  shellURL(): string;
  isQuitting(): boolean;
  recoveryBlocked(): boolean;
  errorLog: ClientErrorLog;
}): RegisterHandler {
  return (channel, callback) => {
    ipcMain.handle(channel, async (event, ...args: Parameters<typeof callback>) => {
      const window = options.window();
      const frame = event.senderFrame;
      if (
        !window ||
        event.sender !== window.webContents ||
        frame !== window.webContents.mainFrame ||
        frame.url !== options.shellURL()
      )
        throw new Error('Untrusted IPC sender');
      if (
        options.isQuitting() &&
        !['beings:browser-bounds', 'beings:diagnostics'].includes(channel)
      )
        throw new Error(t('theAppIsQuittingPleaseWait'));
      if (
        options.recoveryBlocked() &&
        [
          'beings:save',
          'beings:change-access-mode',
          'beings:portal-stop',
          'beings:portal-force-start',
        ].includes(channel)
      )
        throw new Error(t('upgradeRecoveryPending'));
      try {
        return await callback(...args);
      } catch (error) {
        throw new Error(options.errorLog.report(channel, error));
      }
    });
  };
}
