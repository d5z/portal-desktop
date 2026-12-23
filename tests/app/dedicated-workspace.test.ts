import { it, expect, afterEach } from 'vitest';
import { mkdtemp, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import os from 'node:os';
import path from 'node:path';
import { SettingsStore } from '../../desktop/main/app/settings';
import { homeConnection } from '../../desktop/main/chat/connection';
import { portalArguments } from '../../desktop/main/portal/config';
import { permissionSubject } from '../../desktop/main/portal/service-record';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'workspace-profile-'));
  roots.push(profile);
  const open = () =>
    new SettingsStore(
      profile,
      {
        isEncryptionAvailable: () => true,
        encryptString: (value) => Buffer.from(value),
        decryptString: (value) => value.toString(),
      },
      process.execPath,
    );
  const store = open();
  const link = 'https://example.org/alice/?token=fixture';
  return { profile, store, open, link };
}

it('keeps command choices across Home logout, account changes and credential rotation', async () => {
  const { store, open } = await fixture();
  const home = (account: string, credential: string) =>
    homeConnection({
      endpoint: 'https://fixture.test/same', heart_being_id: 'same',
      auth_mode: 'loom_token', credential,
    }, account)!;
  await store.save(store.settings, true, home('first', 'initial'));
  expect(store.settings.allowExec).toBe(true);
  await store.save({ ...store.settings, allowExec: false });
  const first = store.settings.workspace;
  await store.forgetConnection();
  expect(store.settings.allowExec).toBe(true);
  await store.save(store.settings, true, home('second', 'other'));
  expect(store.settings.allowExec).toBe(true);
  expect(store.settings.workspace).not.toBe(first);
  await store.forgetConnection();
  const next = open();
  await next.save(next.settings, true, home('first', 'rotated'));
  expect(next.settings).toMatchObject({ workspace: first, allowExec: false });
  const reloaded = open();
  await reloaded.load();
  const args = portalArguments(reloaded.settings.portalConfigPath!, reloaded.settings);
  expect(args[args.indexOf('--exec-enabled') + 1]).toBe('false');
});

it('restores the direct subject during staging without copying the prior switch', async () => {
  const { store, open, link } = await fixture();
  await store.save({ ...store.settings, connectionLink: link, allowExec: false });
  const next = open();
  await next.load();
  const second = 'https://example.org/alice/?token=other';
  await next.save({ ...next.settings, connectionLink: second }, false);
  expect(next.settings.allowExec).toBe(true);
  await next.save(next.settings);
  await next.save({ ...next.settings, connectionLink: link }, false);
  expect(next.settings.allowExec).toBe(false);
  await next.save({ ...next.settings, allowExec: true });
  await next.save({ ...next.settings, connectionLink: second });
  await next.save({ ...next.settings, connectionLink: link });
  expect(next.settings.allowExec).toBe(true);
});

it('creates an isolated empty folder and restores the binding only for the same subject', async () => {
  const { profile, store, open, link } = await fixture();
  const untouched = path.join(profile, 'workspaces', 'workspace-existing');
  await mkdir(untouched, { recursive: true });
  await writeFile(path.join(untouched, 'original'), 'keep');
  await store.save({ ...store.settings, connectionLink: link });
  const original = store.settings.workspace;
  expect(original).not.toBe(untouched);
  expect(await readdir(original)).toEqual([]);
  await writeFile(path.join(original, 'copy'), 'retained');
  await store.save({ ...store.settings, connectionLink: 'https://example.org/bob/?token=second' });
  expect(store.settings.workspace).not.toBe(original);
  expect(await readdir(store.settings.workspace)).toEqual([]);
  await store.forgetConnection();
  const next = open();
  await next.save({ ...next.settings, connectionLink: link });
  expect(next.settings.workspace).toBe(original);
  expect(await readFile(path.join(original, 'copy'), 'utf8')).toBe('retained');
  await rename(original, original + '-old');
  await expect(next.save(next.settings)).rejects.toThrow();
  await mkdir(original);
  await expect(next.save(next.settings)).rejects.toThrow();
  expect(await readFile(path.join(untouched, 'original'), 'utf8')).toBe('keep');
});

it.each([false, true])(
  'recovers the matching connection after interruption with receipt=%s',
  async (committed) => {
    const { profile, store, open, link } = await fixture();
    await store.save({ ...store.settings, connectionLink: link });
    const before = store.settings.workspace;
    const newer = path.join(profile, 'selected');
    await mkdir(newer);
    const id = store.stagePermissionWorkspace(newer);
    await store.save({ ...store.settings, workspace: newer });
    expect(store.snapshotSettings.workspace).toBe(before);
    const dir = path.join(profile, 'permissions');
    await mkdir(dir);
    const db = new DatabaseSync(path.join(dir, 'permissions.sqlite3'));
    try {
      db.exec('CREATE TABLE workspace_commits(subject TEXT PRIMARY KEY,id TEXT NOT NULL)');
      const subject = permissionSubject(store.connection!);
      db.prepare('INSERT INTO workspace_commits VALUES(?,?)').run(
        subject,
        committed ? id : 'previous-commit',
      );
    } finally {
      db.close();
    }
    for (let pass = 0; pass < 2; pass++) {
      const reopened = open();
      await reopened.load();
      expect(reopened.settings.workspace).toBe(committed ? newer : before);
      expect(reopened.connection?.being).toBe('alice');
    }
    expect(await readdir(profile)).not.toContain('workspace-pending.json');
  },
);
