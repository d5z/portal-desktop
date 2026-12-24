import { preference, profileError, userData } from './app/launch';
import { CLIENT_NAME } from './app/branding';
import { t } from './locales/app';
import { app, dialog, protocol } from 'electron';
import path from 'node:path';
import { createDesktopApplication } from './app/bootstrap';
import { watchConsoleOutput } from './app/console-output';
import { handleInstallerEvent, installerEvent, installerTarget } from './updates/installer-events';

declare const MAIN_WINDOW_VITE_DEV_SERVER_URL: string | undefined;
declare const MAIN_WINDOW_VITE_NAME: string;
declare const PORTAL_DESKTOP_DEV_ASSETS: string | null;
declare const PORTAL_DESKTOP_BUILD: string;
const startedAt = new Date().toISOString();

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'beings',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);
const desktop = createDesktopApplication({
  userData,
  language: preference,
  clientName: CLIENT_NAME,
  startedAt,
  shellURL: () => new URL(MAIN_WINDOW_VITE_DEV_SERVER_URL || 'beings://desktop/').href,
  get assets() {
    return (
      PORTAL_DESKTOP_DEV_ASSETS ?? path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}`)
    );
  },
  get development() {
    return Boolean(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  },
  get build() {
    return PORTAL_DESKTOP_BUILD;
  },
});
const { errorLog } = desktop;
for (const name of ['stdout', 'stderr'] as const) {
  watchConsoleOutput(process[name], (code) =>
    errorLog.info('console-disconnected', `${name} ${code}`),
  );
}
const squirrelEvent = process.platform === 'win32' ? installerEvent(process.argv) : undefined;
if (profileError) {
  const message = errorLog.report(
    'profile-initialization',
    profileError,
    t('theAppProfileIsUnavailableCheck'),
  );
  void app.whenReady().then(async () => {
    dialog.showErrorBox(t('clientLaunchFailed', { CLIENT_NAME }), message);
    await errorLog.flush();
    app.quit();
  });
} else if (squirrelEvent) {
  void handleInstallerEvent(squirrelEvent, process.execPath)
    .catch((error) => {
      errorLog.report('installer-event', error);
      process.exitCode = 1;
    })
    .finally(() => app.quit());
} else if (!app.requestSingleInstanceLock()) app.quit();
// The target can exit between the installer's process scan and its control launch.
// A first-instance control request must never start a new client or Portal.
else if (installerTarget(process.argv) || process.argv.includes('--quit-for-update')) app.quit();
else desktop.start();
