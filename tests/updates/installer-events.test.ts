import { expect, it } from 'vitest';
import path from 'node:path';
import { handleInstallerEvent, installerEvent, installerTarget } from '../../desktop/main/updates/installer-events';

it('keeps the full Windows release target only when it matches the numeric installer argument', () => {
  const base = '--prepare-installer=0.1.22';
  for (const target of ['0.1.22', '0.1.22-rc.8', '0.1.22-beta.1']) {
    expect(installerTarget([base, '--installer-release=' + target])).toBe(target);
  }
  for (const target of ['0.1.23-rc.8', '0.1.22-rc.01', '0.1.22-test.2', '']) {
    expect(installerTarget([base, '--installer-release=' + target])).toBeUndefined();
  }
  expect(installerTarget(['--installer-release=0.1.22-rc.8'])).toBeUndefined();
});

it('handles installer shortcut events without normal application startup', async () => {
  const calls: [string, string[]][] = [];
  const executable = path.resolve('install/app-0.1.1/portal-desktop.exe');
  const run = async (file: string, args: string[]) => { calls.push([file, args]); return ''; };
  expect(installerEvent(['portal-desktop.exe', '--squirrel-updated'])).toBe('--squirrel-updated');
  expect(installerEvent(['portal-desktop.exe', '--anything'])).toBeUndefined();
  expect(installerTarget(['portal-desktop.exe', '--prepare-installer=0.1.5'])).toBe('0.1.5');
  expect(installerTarget(['portal-desktop.exe', '--prepare-installer=bad'])).toBeUndefined();
  expect(installerTarget()).toBeUndefined();
  await handleInstallerEvent('--squirrel-updated', executable, run);
  await handleInstallerEvent('--squirrel-uninstall', executable, run);
  await handleInstallerEvent('--squirrel-obsolete', executable, run);
  expect(calls).toEqual([
    [path.resolve('install/Update.exe'), ['--createShortcut', 'portal-desktop.exe']],
    [path.resolve('install/Update.exe'), ['--removeShortcut', 'portal-desktop.exe']],
  ]);
});
