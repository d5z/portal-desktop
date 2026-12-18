import { protocol, type BrowserWindow } from 'electron';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { showConfirmation } from '../../desktop/main/app/confirmation';
import { registerLocalProtocol } from '../../desktop/main/app/protocol';
import { ChatProxy } from '../../desktop/main/chat/proxy';
import { bundledPluginDirectories } from '../../desktop/main/plugins/bundled';
import { installOfficialPlugin } from '../../desktop/main/plugins/ipc';
import { PluginRegistry, readPlugin } from '../../desktop/main/plugins/registry';
import board from '../support/plugin-manifest.json';

const notes = { ...board, id: 'test.notes', name: 'Notes' };

vi.mock('electron', () => ({
  app: {}, session: {}, shell: {}, protocol: { handle: vi.fn() },
}));
vi.mock('../../desktop/main/app/confirmation', () => ({
  showConfirmation: vi.fn(async () => ({ response: 1, checkboxChecked: false })),
}));

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'bundled-plugins-'));
});
afterEach(async () => {
  vi.clearAllMocks();
  await rm(root, { recursive: true, force: true });
});

async function fixture() {
  await writeFile(path.join(root, 'desktop.plugin.json'), JSON.stringify(board));
  await writeFile(path.join(root, board.entry), '<h1>Board</h1>');
  const notesDirectory = await mkdtemp(path.join(root, 'notes-'));
  await writeFile(path.join(notesDirectory, 'desktop.plugin.json'), JSON.stringify(notes));
  await writeFile(path.join(notesDirectory, notes.entry), '<h1>Notes</h1>');
  const directories = new Map([[notes.id, notesDirectory]]);
  directories.set(board.id, root);
  directories.set('example.mismatch', root);
  const registry = new PluginRegistry(path.join(root, 'registry'), undefined, undefined, directories);
  const host = { window: () => ({} as BrowserWindow), registry, closeWindows: vi.fn() };
  registerLocalProtocol('/unused', new ChatProxy(() => null, vi.fn()), {
    installOfficialPlugin: id => installOfficialPlugin(id, host),
  });
  const handle = vi.mocked(protocol.handle).mock.calls[0][1];
  const request = (id: string, method = 'POST', origin = 'beings://desktop') =>
    handle(new Request(`beings://desktop/api/plugins/${id}`, { method, headers: { Origin: origin } }));
  return { registry, request, closeWindows: host.closeWindows };
}

it('delists the Work example without losing an existing installation', async () => {
  const directories = bundledPluginDirectories(path.resolve('plugins'));
  expect([...directories.values()]).not.toContain(path.resolve('plugins/work-example'));
  const registry = new PluginRegistry(root, undefined, undefined, directories);
  const legacy = { ...board, id: 'beings.work-example' };
  await writeFile(path.join(root, 'desktop.plugin.json'), JSON.stringify(legacy));
  await writeFile(path.join(root, legacy.entry), '<h1>Legacy</h1>');
  await registry.install(await readPlugin(root), { kind: 'bundled' });
  const host = { registry, window: () => null };
  expect((await installOfficialPlugin(legacy.id, host)).status).toBe(404);
  const library = await registry.list();
  expect(library.official ?? []).not.toContainEqual(expect.objectContaining({ id: legacy.id }));
  expect(library.plugins).toMatchObject([{ manifest: legacy, enabled: true }]);
  expect(library.problems).toEqual([]);
});

it('installs one bundled release and upgrades another without changing its enabled state', async () => {
  const { registry, request, closeWindows } = await fixture();
  const old = await mkdtemp(path.join(root, 'old-'));
  await writeFile(path.join(old, 'desktop.plugin.json'), JSON.stringify({ ...board, version: '1.0.0' }));
  await writeFile(path.join(old, board.entry), '<h1>Old board</h1>');
  await registry.install(await readPlugin(old), { kind: 'local' });
  await registry.setEnabled(board.id, false);

  expect((await request(notes.id)).status).toBe(201);
  const upgrade = await request(board.id);
  expect(upgrade.status).toBe(200);
  expect(await upgrade.json()).toEqual({ installed: true, version: board.version });
  expect((await request(board.id)).status).toBe(409);
  expect(showConfirmation).toHaveBeenCalledTimes(2);
  expect(closeWindows).toHaveBeenCalledExactlyOnceWith(board.id);
  expect((await registry.list()).plugins).toEqual(expect.arrayContaining([
    expect.objectContaining({ manifest: notes, enabled: true, source: { kind: 'bundled' } }),
    expect.objectContaining({ manifest: board, enabled: false, source: { kind: 'bundled' } }),
  ]));
});

it.each([0, -1])('leaves the registry untouched after cancelling or dismissing a bundled install (%i)', async response => {
  const { registry, request, closeWindows } = await fixture();
  vi.mocked(showConfirmation).mockResolvedValueOnce({ response, checkboxChecked: false });
  const result = await request(board.id);
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ installed: false });
  expect(showConfirmation).toHaveBeenCalledOnce();
  expect((await registry.list()).plugins).toEqual([]);
  expect(closeWindows).not.toHaveBeenCalled();
});

it('isolates a mislabelled bundle and rejects unknown or unauthorized requests before confirmation', async () => {
  const { registry, request } = await fixture();
  const library = await registry.list();
  expect(library.official?.map(plugin => plugin.id)).toEqual(expect.arrayContaining([notes.id, board.id]));
  expect(library.problems).toEqual(['官方插件 example.mismatch 无法读取：官方插件 ID 不匹配。']);
  expect((await request(board.id, 'GET')).status).toBe(405);
  expect((await request(board.id, 'POST', 'https://untrusted.test')).status).toBe(403);
  expect((await request('example.unknown')).status).toBe(404);
  const mismatch = await request('example.mismatch');
  expect(mismatch.status).toBe(500);
  expect(mismatch.headers.get('content-type')).toBe('application/json');
  expect(await mismatch.json()).toEqual({ error: '官方插件 ID 不匹配。' });
  expect(showConfirmation).not.toHaveBeenCalled();
  expect((await registry.list()).plugins).toEqual([]);
});
