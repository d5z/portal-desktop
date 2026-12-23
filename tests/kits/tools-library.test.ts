import { afterEach, expect, it } from 'vitest';
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { LocalApps } from '../../desktop/main/app/local-apps';
import { permissionKit, toolEntries } from '../../desktop/renderer/town/models/tool-library';
import { parsePluginManifest, pluginUpgradeAvailable, type InstalledPlugin } from '../../desktop/shared/plugins/manifest';
import officialWork from '../../plugins/work-example/desktop.plugin.json';
import type { LocalKit } from '../../desktop/shared/host/tools';
it('links permission controls to a single installation with consistent provenance', () => {
  const manual = { name: 'notes', directory: 'first' } as LocalKit;
  const installSource = { sourceId: 'publisher', releaseId: 'current', sha256: 'd'.repeat(64) };
  const installed = { ...manual, directory: 'second', installSource };
  const kits = [manual, installed];
  expect(permissionKit(kits, 'notes')).toBeUndefined();
  expect(permissionKit(kits, 'publisher')).toBe(installed);
  expect(permissionKit(kits, undefined, 'current')).toBe(installed);
  expect(permissionKit(kits, 'other', 'current')).toBeUndefined();
  expect(permissionKit(kits, 'publisher', 'older')).toBeUndefined();
  expect(permissionKit([...kits, { ...installed, directory: 'third' }], 'publisher')).toBeUndefined();
  expect(permissionKit([manual])).toBeUndefined();
});
const temporary: string[] = [];
afterEach(async () => { for (const folder of temporary.splice(0)) await rm(folder, { recursive: true, force: true }); });
it('merges local and remote entries by type while retaining sideloaded plugins and kits', () => {
  const plugin = { manifest: { id: 'example.plugin', name: 'Board', description: '' }, enabled: true, source: { kind: 'grove', id: 'board' } } as InstalledPlugin;
  const kit = { name: 'local-tool', description: '' } as LocalKit;
  const entries = toolEntries([{ id: 'board', name: 'Board', kind: 'app', tags: ['plugin'] }, { id: 'ordinary', name: 'Board', kind: 'app' }], [kit], [plugin], []);
  expect(entries).toHaveLength(3);
  expect(entries.filter(entry => entry.local).map(entry => entry.kind)).toEqual(['plugin', 'kit']);
  expect(entries.find(entry => entry.plugin)?.remote?.id).toBe('board');
});
it.each([false, true])('keeps remote plugins without plugin_id distinct regardless of order (reversed: %s)', reversed => {
  const remote = [
    { id: 'pipeline', name: '星图流程看板', kind: 'plugin' },
    { id: 'goals', name: '目标', kind: 'plugin' },
  ];
  if (reversed) remote.reverse();
  const local = { manifest: { id: 'local.goals', name: '目标', description: '' }, source: { kind: 'local' } } as InstalledPlugin;
  const entries = toolEntries(remote, [], [local], []);
  expect(entries).toHaveLength(3);
  expect(entries[0].remote).toBeUndefined();
  for (const record of remote) {
    const entry = entries.find(item => item.key === `grove:${record.id}`)!;
    expect(entry.name).toBe(record.name);
    expect(entry.remote).toBe(record);
  }
});
it('matches a sideloaded plugin only when Grove supplies its explicit plugin ID', () => {
  const plugin = { manifest: { id: 'community.goals', name: '目标', description: '' }, source: { kind: 'local' } } as InstalledPlugin;
  const remote = [{ id: 'goals', name: '目标', kind: 'plugin', plugin_id: 'community.goals' },
    { id: 'pipeline', name: '星图流程看板', kind: 'plugin' }];
  const entries = toolEntries(remote, [], [plugin], []);
  expect(entries).toHaveLength(2);
  expect(entries[0].remote).toBe(remote[0]);
  expect(entries[1].remote).toBe(remote[1]);
});
it('keeps the bundled Work entry at the same key through import and update', () => {
  const release = parsePluginManifest(officialWork);
  const catalog = [{ id: 'work', kind: 'plugin', plugin_id: release.id, name: release.name }];
  const [available] = toolEntries(catalog, [], [], [], [release]);
  expect(available).toMatchObject({ key: `plugin:${release.id}`, local: false, official: release });
  expect(toolEntries(catalog, [], [], [], [release])).toHaveLength(1);
  const previous = { manifest: { ...release, version: '1.1.0' }, enabled: false, source: { kind: 'local' } } as InstalledPlugin;
  const [existing] = toolEntries(catalog, [], [previous], [], [release]);
  expect(existing).toMatchObject({ key: available.key, local: true, plugin: previous, official: release });
  expect(pluginUpgradeAvailable(release.version, previous.manifest.version)).toBe(true);
  expect(pluginUpgradeAvailable(release.version, release.version)).toBe(false);
  expect(pluginUpgradeAvailable(previous.manifest.version, release.version)).toBe(false);
});
it('only confirms local Apps when their chosen program still exists; unlink preserves the program', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'local-app-test-')); temporary.push(root);
  const program = path.join(root, 'program.exe'); await writeFile(program, 'fixture');
  const registry = new LocalApps(path.join(root, 'associations.json'));
  await registry.associate({ id: 'app-1', name: 'Local App' }, program);
  expect((await registry.list())[0].exists).toBe(true);
  await registry.remove('app-1'); expect(await readFile(program, 'utf8')).toBe('fixture');
  await registry.associate({ id: 'app-1', name: 'Local App' }, program); await rm(program);
  const apps = await registry.list(); expect(apps[0].exists).toBe(false);
  expect(toolEntries([], [], [], apps).filter(entry => entry.local)).toHaveLength(0);
});
