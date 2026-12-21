import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { cachedInstallers, pruneCompletedUpdates } from '../../desktop/main/updates/installer-cache';

it('offers only recognized installers up to the running release inside real update attempts', async () => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'installer-cache-'));
  try {
    const scan = () => cachedInstallers(profile, '0.1.21-rc.2');
    expect(await scan()).toEqual(new Map());
    const updates = path.join(profile, 'client-updates');
    const attempt = path.join(updates, randomUUID());
    await mkdir(attempt, { recursive: true });
    const old = 'portal-desktop-0.1.9-macos-arm64.zip';
    const current = 'portal-desktop-0.1.21-rc.2-windows-x64-Setup.exe';
    for (const name of [old, current, 'portal-desktop-0.1.21-macos-arm64.zip',
      'portal-desktop-0.1.21-rc.3-windows-x64-Setup.exe', 'portal-desktop-invalid-macos-x64.zip',
      'install.log', 'notes.zip']) await writeFile(path.join(attempt, name), 'data');
    const other = path.join(updates, 'other');
    await mkdir(other);
    await writeFile(path.join(other, old), 'other');
    await symlink(other, path.join(updates, randomUUID()), 'junction');
    expect(await scan()).toEqual(new Map([[path.join(attempt, old), 4], [path.join(attempt, current), 4]]));
    expect(await cachedInstallers(profile, 'development')).toEqual(new Map());
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});

it('automatically removes only completed downloads after the installed version catches up', async () => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'installer-success-'));
  try {
    const files = new Map<string, string>();
    for (const stage of ['completed', 'failed', 'running-setup', 'legacy', 'partial', 'retry']) {
      const attempt = path.join(profile, 'client-updates', randomUUID());
      await mkdir(attempt, { recursive: true });
      const file = path.join(attempt, 'portal-desktop-0.1.22-windows-x64-Setup.exe');
      await writeFile(file, 'package');
      files.set(stage, file);
      if (stage === 'legacy') continue;
      await writeFile(path.join(attempt, 'install-' + randomUUID() + '.json'),
        stage === 'partial' ? '{' : JSON.stringify({ stage: stage === 'retry' ? 'completed' : stage }));
      if (stage === 'retry') await writeFile(path.join(attempt, 'install-' + randomUUID() + '.json'),
        JSON.stringify({ stage: 'waiting-for-client' }));
    }
    await pruneCompletedUpdates(profile, '0.1.22-rc.1');
    expect(await readFile(files.get('completed')!, 'utf8')).toBe('package');
    await pruneCompletedUpdates(profile, '0.1.22-rc.4');
    await expect(readFile(files.get('completed')!, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await pruneCompletedUpdates(profile, '0.1.22');
    for (const [stage, file] of files) {
      if (stage === 'completed') await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
      else expect(await readFile(file, 'utf8')).toBe('package');
    }
    expect([...(await cachedInstallers(profile, '0.1.22')).keys()].sort()).toEqual(
      [files.get('legacy'), files.get('failed')].sort());
  } finally {
    await rm(profile, { recursive: true, force: true });
  }
});
