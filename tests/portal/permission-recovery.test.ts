import { expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { SettingsStore } from '../../desktop/main/app/settings';
import { registerPermissionIpc } from '../../desktop/main/portal/permissions';
import type { DesktopAPI } from '../../desktop/shared/types';

vi.mock('../../desktop/main/work/portal', () => ({
  portalCapability: async () => ({ port: 1, token: 'fixture' }),
}));

async function profile() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'permissions-test-'));
  const workspace = path.join(dir, 'workspace');
  await mkdir(workspace);
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (text: string) => Buffer.from(text),
    decryptString: (data: Buffer) => data.toString(),
  };
  const open = () => new SettingsStore(dir, storage, process.execPath);
  const store = open();
  await store.save({
    ...store.settings,
    workspace,
    allowExec: true,
    connectionLink: 'https://example.test/agent/?token=fixture',
  });
  return { dir, workspace, store, open };
}

it('keeps the live command stop visible when saving fails', async () => {
  const { dir, workspace, store, open } = await profile();
  try {
    await rm(workspace, { recursive: true });
    // The managed workspace is recreated when absent. A file prevents that save.
    await writeFile(workspace, 'occupied');
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await store.saveCommandStop(store.connection!);
    } finally {
      log.mockRestore();
    }
    expect(store.commandSavePending).toBe(true);
    expect(store.snapshotSettings.allowExec).toBe(false);
    await rm(workspace);
    await mkdir(workspace);
    await store.saveCommandStop(store.connection!);
    expect(store.commandSavePending).toBe(false);
    const reopened = open();
    await reopened.load();
    expect(reopened.snapshotSettings.allowExec).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it.each([false, true])(
  'explicit re-selection after identity replacement (directory %s)',
  async (directory) => {
    const { dir, workspace, store } = await profile();
    const selected = path.join(dir, 'external');
    const old = { path: selected, object: 'before', rule: 'edit' };
    let parent: string | null = null;
    const rows: Record<string, unknown>[] = [];
    try {
      vi.stubGlobal('fetch', async (_url: string, options: RequestInit) => {
        const input = JSON.parse(String(options.body));
        const path = input.path;
        switch (input.action) {
          case 'settings':
            return Response.json({ revision: 3, entries: [old] });
          case 'resource':
            return Response.json({
              revision: 3,
              entry: { path, object: path === workspace ? 'workspace' : 'after', rule: null },
              directory,
              parent,
            });
          case 'grants':
            return Response.json({ revision: 3, grants: [] });
          case 'save':
            rows.push(...input.entries);
            return Response.json({});
          default:
            throw Error(input.action);
        }
      });
      const handlers = new Map<string, unknown>();
      registerPermissionIpc(
        (name, fn) => {
          handlers.set(name, fn);
        },
        (fn) => fn(),
        store,
        () => ({ pid: 1, endpoint: store.connection!.endpoint, directory: dir }),
        undefined,
        { pick: async () => selected },
      );
      const list = handlers.get('beings:local-file-permissions') as NonNullable<
        DesktopAPI['localFilePermissions']
      >;
      const save = handlers.get('beings:save-file-rule') as NonNullable<DesktopAPI['saveFileRule']>;
      const before = (await list())!.resources[1];
      expect(before.available).toBe(false);
      await expect(save(before.id, 3, 'edit')).rejects.toThrow();
      await expect(save(before.id, 4, null)).rejects.toThrow();
      await save(before.id, 3, null);
      expect(rows.splice(0)).toEqual([{ ...old, rule: null }]);
      const after = (await list(directory ? 'folder' : 'file'))!.resources.find(
        (item) => item.path === selected,
      )!;
      expect(after.available).toBe(true);
      expect(after.rule).toBeNull();
      expect(after.id).not.toEqual(before.id);
      parent = 'deny';
      await expect(save(after.id, 3, 'read')).rejects.toThrow();
      expect(rows).toEqual([]);
      parent = null;
      await save(after.id, 3, 'read');
      expect(rows).toEqual([
        { ...old, rule: null },
        { path: selected, object: 'after', rule: 'read' },
      ]);
    } finally {
      vi.unstubAllGlobals();
      await rm(dir, { recursive: true, force: true });
    }
  },
);
