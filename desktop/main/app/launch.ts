import { localeRuntime, storedLanguage, type LanguagePreference } from '../../shared/i18n';
import { app } from 'electron';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CLIENT_NAME, clientVersion } from './branding';
import { clientUserData } from './profile';
import { windowsAppId } from './windows-identity';

const CLIENT_ID = 'portal-desktop';

// Electron uses its internal name for encrypted storage. Keep that identity
// stable while the bundle, windows, menus and dialogs use the display name.
export let profileError: unknown;
export let userData: string;
try {
  app.setName(CLIENT_ID);
  if (process.platform === 'win32') app.setAppUserModelId(windowsAppId(app.isPackaged));
  app.setAboutPanelOptions({
    applicationName: CLIENT_NAME,
    applicationVersion: clientVersion(),
    version: '',
  });
  userData = clientUserData(() => app.getPath('appData'), process.env.PORTAL_DESKTOP_USER_DATA);
  app.setPath('userData', userData);
  app.setPath('sessionData', userData);
} catch (error) {
  profileError = error;
  // This directory only receives startup diagnostics; never start a fresh
  // client profile when the real profile cannot be resolved.
  userData = path.join(os.tmpdir(), 'portal-desktop-startup');
}

// Resolve the profile language before loading modules with static menu labels.
export let preference: LanguagePreference = 'system';
if (!profileError) {
  try {
    const saved = readFileSync(path.join(userData, 'language'), 'utf8').trim();
    preference = storedLanguage(saved);
  } catch {
    /* No saved language on first launch. */
  }
}
localeRuntime.adopt(
  preference === 'system' ? undefined : preference,
  app.getPreferredSystemLanguages(),
);
