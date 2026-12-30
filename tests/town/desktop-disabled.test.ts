import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { DesktopAPI } from '../../desktop/shared/types';
import type { PluginCallContext } from '../../desktop/main/plugins/services';

const electron = vi.hoisted(() => ({
  contextBridge: { exposeInMainWorld: vi.fn() },
  ipcRenderer: { invoke: vi.fn() },
  webUtils: {},
}));
vi.mock('electron', () => electron);

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('PORTAL_DESKTOP_ENVIRONMENT', 'cn');
});
afterEach(() => vi.unstubAllGlobals());

it('exposes Home and local Kit operations without Town or Grove in preload', async () => {
  vi.stubGlobal('process', { ...process, isMainFrame: true });
  await import('../../desktop/preload/preload');
  const api = electron.contextBridge.exposeInMainWorld.mock.calls[0][1] as DesktopAPI;
  expect(Object.keys(api).filter((name) => /town/i.test(name))).toEqual([]);
  expect(api.plugins?.installGrove).toBeUndefined();
  expect(api.home?.connectors?.catalog).toBeTypeOf('function');
  await expect(api.prepareKit('grove-id')).rejects.toThrow();
  expect(electron.ipcRenderer.invoke).not.toHaveBeenCalled();
  const { downloadKit } = await import('../../desktop/main/kits/install');
  const fetcher = vi.fn<typeof fetch>();
  await expect(downloadKit('grove-id', fetcher)).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
  await api.localKits();
  expect(electron.ipcRenderer.invoke).toHaveBeenCalledWith('beings:kits');
});

it('rejects Town plugin queries, subscriptions and navigation while keeping chat available', async () => {
  const { capabilityFor, createPluginServices } =
    await import('../../desktop/main/plugins/services');
  expect(() => capabilityFor('town.query', { kind: 'contacts' })).toThrow();
  expect(() => capabilityFor('events.subscribe', { topic: 'town.changed' })).toThrow();
  expect(capabilityFor('events.subscribe', { topic: 'work.changed' })).toBe('work.read');
  const services = createPluginServices({
    contextKey: () => 'a',
    endpoint: () => 'a',
    being: vi.fn(),
    proxy: { handle: vi.fn() },
    confirmChat: vi.fn(),
  });
  const { parsePluginManifest, PLUGIN_CAPABILITIES } =
    await import('../../desktop/shared/plugins/manifest');
  const manifest = parsePluginManifest({
    schemaVersion: 1,
    apiVersion: 1,
    id: 'example.local',
    name: 'Fixture',
    version: '1.0.0',
    author: 'Test',
    description: 'Local tool',
    entry: 'index.html',
    capabilities: ['ui', 'workspace.read'],
    contributes: { views: [{ id: 'board', title: 'Board' }] },
  });
  expect(PLUGIN_CAPABILITIES['workspace.read']).not.toMatch(/Town/);
  for (const capability of ['town.public.read', 'town.private.read'])
    expect(() => parsePluginManifest({ ...manifest, capabilities: [capability] })).toThrow();
  const context: PluginCallContext = {
    manifest,
    signal: new AbortController().signal,
    check: vi.fn(),
    emit: vi.fn(),
  };
  for (const view of ['town', 'bonfire', 'firesides', 'mail', 'contacts', 'kits'])
    await expect(services.call('ui.navigate', { view }, context)).rejects.toThrow();
  await expect(services.call('ui.navigate', { view: 'chat' }, context)).resolves.toMatchObject({
    view: 'chat',
  });
});

it('keeps Work available without the contact directory or Town assignees', async () => {
  const { WorkNetwork } = await import('../../desktop/main/work/network');
  const network = new WorkNetwork(
    () => 'beings://desktop/',
    () => ({ endpoint: 'fixture', directory: '.' }),
  );
  const help = JSON.parse(await network.context('help'));
  expect(help.commands).toHaveProperty('create');
  expect(help.commands).not.toHaveProperty('assign');
  expect(help.context.join(' ')).not.toMatch(/contacts|Town/);
  await expect(network.context('contacts')).rejects.toThrow();
  expect(network.matches('/api/work/items/work_a/notes')).toBe(true);
  expect(network.matches('/api/work/results/assignee')).toBe(true);
  for (const method of ['OPTIONS', 'PATCH']) {
    const request = new Request('beings://desktop/api/work/items/work_a/assignee', { method });
    expect((await network.handle(request)).status).toBe(404);
  }
});
