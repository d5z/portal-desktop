import { t } from '../locales/app';
import path from 'node:path';
import { existsSync } from 'node:fs';
import type { ShortcutDetails } from 'electron';
import installer from '../../windows-installer.json';

export const windowsAppId = (packaged: boolean) =>
  installer.appId + (packaged ? '' : '.development');

interface ShortcutShell {
  readShortcutLink(file: string): ShortcutDetails;
  writeShortcutLink(file: string, operation: 'update', options: ShortcutDetails): boolean;
}

// The old updater can still launch the temporary portal-desktop.exe hard link.
// Explorer must keep using Being.exe after the next update removes that link.
export function windowsRelaunchTarget(executable: string) {
  if (path.win32.basename(executable).toLowerCase() !== 'portal-desktop.exe') return executable;
  const target = path.win32.join(path.win32.dirname(executable), installer.executableName + '.exe');
  return existsSync(target) ? target : executable;
}

export function repairTaskbarShortcuts(
  appData: string,
  target: string,
  icon: string,
  shell: ShortcutShell,
  report: (error: Error) => void,
) {
  const folder = path.win32.join(
    appData,
    'Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar',
  );
  const legacy = path.win32.join(path.win32.dirname(target), 'portal-desktop.exe').toLowerCase();
  const installed = path.win32.normalize(target).toLowerCase();
  for (const name of ['Portal Desktop', 'portal-desktop', installer.executableName]) {
    const file = path.win32.join(folder, name + '.lnk');
    let shortcut: ShortcutDetails;
    try {
      shortcut = shell.readShortcutLink(file);
    } catch {
      continue;
    }
    const current = path.win32.normalize(shortcut.target).toLowerCase();
    if (
      shortcut.appUserModelId !== installer.appId ||
      (current !== legacy && current !== installed)
    )
      continue;
    if (current === installed && shortcut.icon === icon && shortcut.iconIndex === 0) continue;
    if (!shell.writeShortcutLink(file, 'update', { target, icon, iconIndex: 0 }))
      report(new Error('Could not update the taskbar shortcut'));
  }
}

export function updateNotificationShortcutIcon(
  appData: string,
  executable: string,
  icon: string,
  shell: ShortcutShell,
) {
  const file = path.join(
    appData,
    `Microsoft/Windows/Start Menu/Programs/${installer.executableName}.lnk`,
  );
  let shortcut: ShortcutDetails;
  try {
    shortcut = shell.readShortcutLink(file);
  } catch {
    return;
  }
  if (
    shortcut.appUserModelId !== installer.appId ||
    path.resolve(shortcut.target).toLowerCase() !== path.resolve(executable).toLowerCase()
  )
    return;
  if (shortcut.icon === icon && shortcut.iconIndex === 0) return;
  if (!shell.writeShortcutLink(file, 'update', { target: shortcut.target, icon, iconIndex: 0 }))
    throw new Error(t('couldntUpdateTheNotificationIcon'));
}

export function repairDevelopmentShortcut(appData: string, shell: ShortcutShell) {
  const file = path.join(appData, 'Microsoft/Windows/Start Menu/Programs/Electron.lnk');
  let shortcut: ShortcutDetails;
  try {
    shortcut = shell.readShortcutLink(file);
  } catch {
    return;
  }
  // Electron 44 creates this link when notifications are used during development.
  // Only repair our own conflicting link; preserve its target and all other data.
  if (
    shortcut.appUserModelId !== installer.appId ||
    !/[\\/]node_modules[\\/]electron[\\/]dist[\\/]electron\.exe$/i.test(shortcut.target)
  )
    return;
  if (
    !shell.writeShortcutLink(file, 'update', {
      target: shortcut.target,
      appUserModelId: windowsAppId(false),
    })
  )
    throw new Error(t('shortcutRepairFailed'));
}
