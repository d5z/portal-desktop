import { t } from '../locales/app';
import path from 'node:path';
import { existsSync } from 'node:fs';
import type { App } from 'electron';
import type { ClientStartup } from '../../shared/host/system';

// NSIS keeps the executable path stable. Retain the legacy Squirrel launcher
// lookup for clients still running from a versioned app-* directory.
export function loginItemOptions(platform: string, executable: string, exists = existsSync) {
  if (platform !== 'win32') return {};
  const directory = path.win32.dirname(executable);
  const launcher = path.win32.resolve(directory, '..', path.win32.basename(executable));
  const installed = /^app-/i.test(path.win32.basename(directory)) && exists(launcher);
  return { path: installed ? launcher : executable, args: [] as string[] };
}

export function clientStartup(
  app: Pick<App, 'isPackaged' | 'getLoginItemSettings' | 'setLoginItemSettings'>,
  platform: string,
  executable: string,
  enabled?: boolean,
): ClientStartup {
  if (enabled !== undefined && typeof enabled !== 'boolean')
    throw new Error(t('invalidLaunchAtLoginSetting'));
  const supported = app.isPackaged && ['darwin', 'win32'].includes(platform);
  if (!supported) {
    if (enabled !== undefined) throw new Error(t('loginRequiresInstallation'));
    return { supported: false, enabled: false, message: t('loginPlatformHint') };
  }
  const options = loginItemOptions(platform, executable);
  if (enabled !== undefined) app.setLoginItemSettings({ ...options, openAtLogin: enabled });
  const state = app.getLoginItemSettings(options);
  const active = state.openAtLogin && (platform !== 'win32' || state.executableWillLaunchAtLogin);
  if (enabled !== undefined && active !== enabled)
    throw new Error(t('yourSystemDidntApplyThisChange'));
  return { supported: true, enabled: active, message: t('openTheAppWhenYouSign') };
}
