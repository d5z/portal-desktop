import { existsSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { repairDevelopmentShortcut, repairTaskbarShortcuts, updateNotificationShortcutIcon, windowsAppId, windowsRelaunchTarget } from '../../desktop/main/app/windows-identity';
it('keeps installation/notification identity stable and separates development', () => {
  expect(windowsAppId(true)).toBe('town.beings.portal-desktop');
  expect(windowsAppId(false)).toBe('town.beings.portal-desktop.development');
});
it('updates only the current installation notification shortcut icon, preserving its identity', () => {
  const target = 'C:/Apps/Being/Being.exe';
  const original = { target, appUserModelId: windowsAppId(true), icon: 'old.ico', iconIndex: 0 };
  const shell = { readShortcutLink: vi.fn(() => original), writeShortcutLink: vi.fn(() => true) };
  updateNotificationShortcutIcon('C:/user/AppData/Roaming', target, 'white.ico', shell);
  expect(shell.writeShortcutLink).toHaveBeenCalledWith(expect.stringMatching(/Being\.lnk$/), 'update', { target, icon: 'white.ico', iconIndex: 0 });
  shell.writeShortcutLink.mockClear();
  shell.readShortcutLink.mockReturnValue({ ...original, target: 'C:/Other/Being.exe' });
  updateNotificationShortcutIcon('C:/user/AppData/Roaming', target, 'white.ico', shell);
  expect(shell.writeShortcutLink).not.toHaveBeenCalled();
});
it('only migrates the conflicting development shortcut and preserves target/other fields', () => {
  const original = { target: 'D:\\code\\Town-Client\\node_modules\\electron\\dist\\electron.exe', appUserModelId: windowsAppId(true) };
  const shell = { readShortcutLink: vi.fn(() => original), writeShortcutLink: vi.fn(() => true) };
  repairDevelopmentShortcut('C:/user/AppData/Roaming', shell);
  expect(shell.writeShortcutLink).toHaveBeenCalledWith(expect.stringMatching(/Electron\.lnk$/), 'update', { target: original.target, appUserModelId: windowsAppId(false) });
  shell.writeShortcutLink.mockClear();
  for (const shortcut of [{ ...original, appUserModelId: 'other-app' }, { ...original, target: 'C:\\Apps\\Being.exe' }]) {
    shell.readShortcutLink.mockReturnValue(shortcut);
    repairDevelopmentShortcut('C:/user/AppData/Roaming', shell);
  }
  expect(shell.writeShortcutLink).not.toHaveBeenCalled();
  shell.readShortcutLink.mockImplementation(() => { throw new Error('missing'); });
  expect(() => repairDevelopmentShortcut('C:/user/AppData/Roaming', shell)).not.toThrow();
});

vi.mock('node:fs', async importOriginal => ({...await importOriginal<typeof import('node:fs')>(), existsSync:vi.fn()}));

it('relaunches the installed Being executable when the old updater starts the compatibility link', () => {
  const alias = 'C:/安装目录/Portal Desktop/portal-desktop.exe';
  vi.mocked(existsSync).mockReturnValueOnce(true);
  expect(windowsRelaunchTarget(alias)).toBe(String.raw`C:\安装目录\Portal Desktop\Being.exe`);
  expect(windowsRelaunchTarget(alias)).toBe(alias);
  expect(windowsRelaunchTarget('D:/Portable/Being.exe')).toBe('D:/Portable/Being.exe');
});

it('migrates only existing taskbar links owned by this installation and follows theme changes', () => {
  const target = String.raw`C:\安装目录\Portal Desktop\Being.exe`;
  const shortcut = {target:'c:/安装目录/Portal Desktop/portal-desktop.exe',appUserModelId:windowsAppId(true),icon:'old.ico',iconIndex:0};
  const shell = {
    readShortcutLink:vi.fn((file:string) => {
      if(file.endsWith('Portal Desktop.lnk')) return shortcut;
      if(file.endsWith('Being.lnk')) return {...shortcut,target:'D:/Other/Being.exe'};
      throw new Error('no link');
    }),
    writeShortcutLink:vi.fn(()=>true),
  };
  const report = vi.fn();
  const refresh = (icon:string) => repairTaskbarShortcuts('C:/用户/Roaming',target,icon,shell,report);
  refresh('white.ico');
  expect(shell.writeShortcutLink).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining(String.raw`User Pinned\TaskBar\Portal Desktop.lnk`), 'update', {target,icon:'white.ico',iconIndex:0});
  Object.assign(shortcut,{target,icon:'white.ico'});
  refresh('white.ico');
  expect(shell.writeShortcutLink).toHaveBeenCalledTimes(1);
  refresh('black.ico');
  expect(shell.writeShortcutLink).toHaveBeenCalledTimes(2);
  shortcut.appUserModelId='unrelated';
  refresh('black.ico');
  expect(shell.writeShortcutLink).toHaveBeenCalledTimes(2);
  expect(report).not.toHaveBeenCalled();
});
