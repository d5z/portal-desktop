import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { parse, stringify } from 'smol-toml';
import { app } from 'electron';
import * as runtime from '../../desktop/main/updates/runtime';
import { ClientErrorLog } from '../../desktop/main/app/error-log';
import { MutationQueue } from '../../desktop/main/app/mutations';
import { SettingsStore } from '../../desktop/main/app/settings';
import { parseConnection } from '../../desktop/main/chat/connection';
import { kitLocation } from '../../desktop/main/kits/catalog';
import type { ChatProxy } from '../../desktop/main/chat/proxy';
import { BackgroundPortal } from '../../desktop/main/portal/background';
import { type Command } from '../../desktop/main/portal/command';
import { createPortalController } from '../../desktop/main/portal/controller';
import { PortalSupervisor } from '../../desktop/main/portal/supervisor';
import { PortalTakeover } from '../../desktop/main/portal/takeover';

const { probe } = vi.hoisted(() => ({ probe: vi.fn() }));
vi.mock('electron', () => ({ app: { get isPackaged() { return false; } }, net: { fetch: vi.fn() }, dialog: {} }));
vi.mock('../../desktop/main/chat/ready', () => ({ verifyBeingConnection: vi.fn() }));
vi.mock('../../desktop/main/subagent/probe', () => ({ probeSubagentModel: probe }));

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function fixture(contents?: string, installed = false, run?: Command) {
  probe.mockReset().mockResolvedValue(undefined);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-apply-'));
  const file = installed ? path.join(directory, 'portal-service', 'previous', 'portal.toml') : path.join(directory, 'desktop-portal.toml');
  await mkdir(path.dirname(file), { recursive: true });
  if (contents !== undefined) await writeFile(file, contents);
  const errorLog = new ClientErrorLog(directory);
  cleanups.push(async () => { await errorLog.flush(); await rm(directory, { recursive: true, force: true }); });
  const binary = run ? path.join(directory, 'fixture-engine') : '/unused/portal';
  if (run) await writeFile(binary, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
  const store = new SettingsStore(directory, {
    isEncryptionAvailable: () => true, encryptString: value => Buffer.from(value), decryptString: value => value.toString(),
  }, binary);
  store.connection = parseConnection('https://example.org/alice/?token=alice-token');
  await store.save({ ...store.settings, workspace: directory, backgroundEnabled: false,
    ...(contents !== undefined ? { portalConfigPath: file } : {}) });
  const portal = new PortalSupervisor(directory);
  const background = run ? new BackgroundPortal(directory, run, 'darwin', directory) : new BackgroundPortal(directory);
  const start = vi.spyOn(portal, 'start').mockResolvedValue(portal.state);
  const stop = vi.spyOn(portal, 'stop').mockResolvedValue(portal.state);
  const ready = vi.spyOn(portal, 'waitReady').mockResolvedValue(undefined);
  vi.spyOn(background, 'portalState').mockResolvedValue(portal.state);
  vi.spyOn(PortalTakeover.prototype, 'run').mockImplementation(async (_connection, _intent, start) => { await start(false); return true; });
  const changed = vi.fn();
  const controller = await createPortalController({
    directory, binary, store, portal, background, errorLog,
    mutations: new MutationQueue(), proxy: { portalStateChanged: vi.fn() } as unknown as ChatProxy,
    window: () => null, isQuitting: () => false, reusePreviousConfig: async () => {}, connectionChanged: changed,
    cleanup: async () => {}, quit: () => {}, resumeAfterFailedShutdown: async () => {},
  });
  return { controller, store, file, start, stop, ready, changed, background };
}

const original = '[subagent]\nenabled=true\nmodel_source="custom"\n[subagent.model]\nprovider="openai"\nmodel="old-model"\napi_key="old-key"\n';
const custom = { provider: 'openai', model: 'new-model', api_key: 'new-key', thinking: 'off' };

it.each([original, undefined])('rolls back the model file if readiness fails (previous=%s)', async contents => {
  const { controller, store, file, ready, changed } = await fixture(contents);
  const previous = { ...store.settings };
  ready.mockImplementationOnce(async () => {
    expect(changed).not.toHaveBeenCalled();
    throw new Error('runtime did not start');
  });
  await expect(controller.save({ ...store.settings, subagentSetup: custom })).rejects.toThrow('runtime did not start');
  if (contents === undefined) await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
  else expect(await readFile(file, 'utf8')).toBe(contents);
  expect(store.settings).toEqual(previous);
  // Staged settings are private. Notify Home only after restoring the saved connection.
  expect(changed).toHaveBeenCalledOnce();
});

it.each([
  { subagentEnabled: true }, { subagentSetup: custom },
])('resumes the legacy job with its original TOML after a failed settings migration (%o)', async input => {
  const contents = original.replace('enabled=true', 'enabled=false');
  let loaded = false;
  const launches: string[] = [];
  const run: Command = async (_file, args) => {
    if (args[0] === 'bootstrap') {
      launches.push(await readFile(file, 'utf8'));
      loaded = true;
    }
    if (args[0] === 'bootout') loaded = false;
    if (args[0] === 'print') {
      if (!loaded) throw new Error('not loaded');
      return 'state = running';
    }
    return '';
  };
  const { controller, store, file, background } = await fixture(contents, true, run);
  await store.save({ ...store.settings, backgroundEnabled: true });
  const ready = vi.spyOn(background, 'waitReady').mockImplementation(async service => { await background.refresh(service); });
  await background.enable(store.settings, store.connection!);
  const previous = { ...background.installedService! };
  delete previous.binary;
  await background.setService(previous);
  launches.length = 0;
  ready.mockRejectedValueOnce(new Error('candidate failed'));
  await expect(controller.save({ ...store.settings, ...input })).rejects.toThrow('candidate failed');
  expect(launches).toHaveLength(2);
  expect(parse(launches[0]).subagent).toMatchObject({ enabled: 'subagentEnabled' in input });
  expect(launches[1]).toBe(contents);
  expect(background.installedService).toEqual(previous);
  expect(await background.refresh()).toMatchObject({ enabled: true, running: true });
});

it('rolls back a subagent enable toggle when readiness fails', async () => {
  const { controller, store, file, ready } = await fixture(original);
  const previous = { ...store.settings };
  ready.mockRejectedValueOnce(new Error('runtime did not start'));
  await expect(controller.save({ ...store.settings, subagentEnabled: false })).rejects.toThrow('runtime did not start');
  expect(parse(await readFile(file, 'utf8')).subagent).toMatchObject({ enabled: true });
  expect(store.settings).toEqual(previous);
});

it('does not stop the working runtime or change its file when generation fails', async () => {
  const { controller, store, file, stop, start } = await fixture(original);
  const settingsFile = path.join(path.dirname(file), 'connection.json');
  const settingsBefore = await readFile(settingsFile, 'utf8');
  probe.mockRejectedValueOnce(new Error('HTTP 500'));
  await mkdir(path.join(path.dirname(file),'candidate'));
  await expect(controller.save({ ...store.settings, workspace: path.join(path.dirname(file), 'candidate'), subagentInherit: true })).rejects.toThrow('HTTP 500');
  expect(await readFile(file, 'utf8')).toBe(original);
  expect(await readFile(settingsFile, 'utf8')).toBe(settingsBefore);
  expect(store.settings.workspace).not.toContain('candidate');
  expect(stop).not.toHaveBeenCalled();
  expect(start).not.toHaveBeenCalled();
});

it('keeps a verified model only after runtime startup succeeds', async () => {
  const { controller, store, file } = await fixture(original);
  await controller.save({ ...store.settings, subagentSetup: custom });
  expect(parse(await readFile(file, 'utf8')).subagent).toMatchObject({
    model_source: 'custom', model: { model: 'new-model', api_key: 'new-key' },
  });
});

it('restores the model without stopping the old engine when takeover is rejected', async () => {
  const { controller, store, file, stop } = await fixture(original);
  vi.mocked(PortalTakeover.prototype.run).mockRejectedValueOnce(new Error('takeover rejected'));
  await expect(controller.save({ ...store.settings, subagentSetup: custom })).rejects.toThrow('takeover rejected');
  expect(await readFile(file, 'utf8')).toBe(original);
  expect(stop).not.toHaveBeenCalled();
});

it('disables the old identity when a new Being cannot validate its default model', async () => {
  const old = stringify({ subagent: { enabled: true, inherit_model: true, model_source: 'loom', validated_at: 1,
    inherited_from: 'https://example.org/alice', model: { provider: 'portal-custom', model: 'glm5.3flash',
      base_url: 'https://101.132.86.87/llm/alice/v1', api: 'openai-completions', thinking: 'off', api_key: 'alice-token' } } });
  const { controller, store, file, start } = await fixture(old);
  probe.mockRejectedValueOnce(new Error('HTTP 500'));
  await controller.save({ ...store.settings, connectionLink: 'https://example.org/bob/?token=bob-token' });
  expect(store.connection?.being).toBe('bob');
  expect(parse(await readFile(file, 'utf8')).subagent).toMatchObject({ enabled: false });
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ portalConfigPath: file }), expect.objectContaining({ being: 'bob' }));
});

it('starts other tools with subagent disabled if initial default verification fails', async () => {
  const { controller, store, file, start } = await fixture();
  probe.mockRejectedValueOnce(new Error('HTTP 500'));
  await controller.save(store.settings);
  expect(parse(await readFile(file, 'utf8')).subagent).toMatchObject({ enabled: false });
  expect(store.settings.portalConfigPath).toBe(file);
  expect(start).toHaveBeenCalledOnce();
});

it('loads and enables the default on startup, recovering after a failed verification', async () => {
  const { controller, store, file, start } = await fixture();
  probe.mockRejectedValueOnce(new Error('HTTP 500'));
  await controller.start();
  expect(parse(await readFile(file, 'utf8')).subagent).toMatchObject({ enabled: false });
  await controller.start();
  expect(parse(await readFile(file, 'utf8')).subagent).toMatchObject({
    enabled: true, model_source: 'loom', model: { model: 'glm5.3flash', api_key: 'alice-token' },
  });
  expect(store.settings.portalConfigPath).toBe(file);
  expect(start).toHaveBeenCalledTimes(2);
});

it('preserves the disabled custom executor at startup without loading the default', async () => {
  const { controller, file } = await fixture(original.replace('enabled=true', 'enabled=false'));
  await controller.start();
  expect(parse(await readFile(file, 'utf8')).subagent).toMatchObject({
    enabled: false, model_source: 'custom', model: { model: 'old-model', api_key: 'old-key' },
  });
  const saved = await controller.subagentConfig();
  expect(saved).toMatchObject({enabled:false,model:'old-model'});
  expect(JSON.stringify(saved)).not.toContain('old-key');
  expect(probe).not.toHaveBeenCalled();
});

it.each([true, false])('initializes and synchronizes the installed runtime config after upgrade (generated=%s)', async generatedConfig => {
  const { controller, store, file, start, background } = await fixture('[subagent]\nenabled=false\ndesktop_retry_sync=true\n', true);
  vi.spyOn(app, 'isPackaged', 'get').mockReturnValue(true);
  vi.spyOn(runtime, 'loadRuntimeBundle').mockResolvedValue({ binary: '/unused/portal', bundle: {
    schema: 1, id: 'fixture', clientVersion: '1.0.0', portalVersion: '1.0.0', sha256: '', platform: process.platform, arch: process.arch,
  } });
  vi.spyOn(runtime.RuntimeUpdater.prototype, 'sync').mockResolvedValue({ phase: 'current', message: '' });
  vi.spyOn(background, 'installedService', 'get').mockReturnValue({ root: path.join(background.runtimeDirectory, 'current'), label: background.label, file: '', existing: false, configPath: file, generatedConfig });
  await controller.restoreStartup();
  expect(parse(await readFile(file, 'utf8')).subagent).toMatchObject({ enabled: true, model_source: 'loom', model: { model: 'glm5.3flash' } });
  expect(store.settings.portalConfigPath).toBe(file);
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ portalConfigPath: file }), store.connection);
  await controller.save({ ...store.settings, connectionLink: 'https://example.org/bob/?token=bob-token' });
  expect(parse(await readFile(file, 'utf8')).subagent).toMatchObject({
    model_source: 'loom', model: { base_url: 'https://101.132.86.87/llm/bob/v1', api_key: 'bob-token' },
  });
  probe.mockRejectedValueOnce(new Error('HTTP 500'));
  await controller.save({ ...store.settings, connectionLink: 'https://example.org/carol/?token=carol-token' });
  expect(parse(await readFile(file, 'utf8')).subagent).toMatchObject({ enabled: false });
  expect(store.settings.portalConfigPath).toBe(file);
});

it.each(['[subagent]\nenabled=false\n', original.replace('enabled=true', 'enabled=false')])('does not re-enable a disabled background runtime on startup (%s)', async contents => {
  const { controller, store, file, background } = await fixture(contents, true);
  await store.save({ ...store.settings, backgroundEnabled: true });
  vi.spyOn(app, 'isPackaged', 'get').mockReturnValue(true);
  vi.spyOn(runtime, 'loadRuntimeBundle').mockResolvedValue({ binary: '/unused/portal', bundle: {
    schema: 1, id: 'fixture', clientVersion: '1.0.0', portalVersion: '1.0.0', sha256: '', platform: process.platform, arch: process.arch,
  } });
  vi.spyOn(runtime.RuntimeUpdater.prototype, 'sync').mockResolvedValue({ phase: 'current', message: '' });
  vi.spyOn(background, 'installedService', 'get').mockReturnValue({ root: path.dirname(file), label: background.label, file: '', existing: false, configPath: file, generatedConfig: true });
  background.state = { ...background.state, enabled: true, running: true };
  let runtimeEnabled = false;
  const enable = vi.spyOn(background, 'enable').mockImplementation(async (_settings, _connection, restart) => {
    if (restart) runtimeEnabled = (parse(await readFile(file, 'utf8')).subagent as { enabled: boolean }).enabled;
    return background.state;
  });
  await controller.restoreStartup();
  expect(runtimeEnabled).toBe(false);
  expect(enable.mock.lastCall?.[2]).toBe(false);
  await controller.restoreStartup();
  expect(enable.mock.lastCall?.[2]).toBe(false);
});

it('persists the default config path even when startup finds an unchanged model', async () => {
  const { controller, store, file } = await fixture();
  await controller.start();
  await store.save({ ...store.settings, portalConfigPath: undefined });
  probe.mockClear();
  await controller.start();
  expect(store.settings.portalConfigPath).toBe(file);
  expect(probe).not.toHaveBeenCalled();
});

it('does not initialize an imported custom config merely because the service uses it', async () => {
  const { controller, store, file, background } = await fixture();
  const imported = path.join(path.dirname(file), 'imported-portal.toml');
  const contents = '[subagent]\nenabled=false\n';
  await writeFile(imported, contents);
  await store.save({ ...store.settings, portalConfigPath: imported });
  vi.spyOn(background, 'installedService', 'get').mockReturnValue({
    root: path.join(background.runtimeDirectory, 'current'), label: background.label,
    file: '', existing: false, configPath: imported, generatedConfig: false,
  });
  await controller.start();
  expect(await readFile(imported, 'utf8')).toBe(contents);
  expect(probe).not.toHaveBeenCalled();
});

it('edits only the active catalog without restarting the runtime or applying unrelated inputs', async () => {
  const { controller, store, file, start, stop, changed } = await fixture(original);
  const previous = { ...store.settings };
  const profile = { action: 'add', endpoint: store.connection!.endpoint } as const;
  const input = { ...previous, workspace: '/ignored', subagentSetup: custom, subagentProfile: profile };
  await expect(controller.save({ ...input, subagentProfile: { ...profile, endpoint: 'https://example.org/bob' } })).rejects.toThrow();
  expect(await readFile(file, 'utf8')).toBe(original);
  expect(probe).not.toHaveBeenCalled();
  await controller.save(input);
  const profiles = (await controller.subagentConfig()).profiles!;
  expect(profiles).toMatchObject([{ model: 'old-model', isDefault: true }, { model: custom.model, isDefault: false }]);
  await controller.save({ ...previous, subagentProfile: { ...profile, action: 'remove', id: profiles[1].id } });
  expect((await controller.subagentConfig()).profiles).toEqual([profiles[0]]);
  expect(store.settings).toEqual(previous);
  expect(probe).toHaveBeenCalledOnce();
  expect(start).not.toHaveBeenCalled();
  expect(stop).not.toHaveBeenCalled();
  expect(changed).not.toHaveBeenCalled();
});

it('keeps the generated Home profile when adding a model after automatic binding', async () => {
  const { controller, store, start, stop } = await fixture();
  const home = { ...store.connection!, homeAccountId: 'home-account', authMode: 'loom_token' as const };
  await store.save(store.settings, true, home);
  await controller.startHomeConnection(home, 'automatic');
  const file = start.mock.calls[0][0].portalConfigPath;
  expect(file).toBeTruthy();
  const primary = (await controller.subagentConfig()).profiles![0];
  await controller.save({
    ...store.settings,
    subagentSetup: custom,
    subagentProfile: { action: 'add', endpoint: home.endpoint },
  });
  expect((await controller.subagentConfig()).profiles).toMatchObject([
    primary,
    { model: custom.model, isDefault: false },
  ]);
  expect(store.settings.portalConfigPath).toBe(file);
  await store.load();
  expect(store.settings.portalConfigPath).toBe(file);
  expect(start).toHaveBeenCalledOnce();
  expect(stop).not.toHaveBeenCalled();
});

async function homeFixture() {
  const client = await fixture();
  const { controller, store } = client;
  const home = { ...store.connection!, homeAccountId: 'home-account', authMode: 'loom_token' as const };
  const bind = async (connection = home) => {
    await store.forgetConnection();
    await store.save(store.settings, true, connection);
    await controller.startHomeConnection(connection, 'automatic');
  };
  const add = () => controller.save({
    ...store.settings, workspace: '/ignored', subagentSetup: custom,
    subagentProfile: { action: 'add', endpoint: home.endpoint },
  });
  return { ...client, home, bind, add };
}

it.each(['logout', 'being', 'account'])('restores only the same Home account and Being after %s', async mode => {
  const { controller, store, bind, home, add } = await homeFixture();
  await bind();
  await add();
  const before = (await controller.subagentConfig()).profiles!;
  const saved = store.settings.portalConfigPath;
  if (mode !== 'logout') {
    const other = mode === 'being'
      ? { ...parseConnection('https://example.org/bob/?token=bob-token'), homeAccountId: home.homeAccountId, authMode: home.authMode }
      : { ...home, homeAccountId: 'someone-else', token: 'other-token' };
    await bind(other);
    expect(store.settings.portalConfigPath).not.toBe(saved);
    await expect(controller.save({
      ...store.settings, portalConfigPath: saved, subagentSetup: custom,
      subagentProfile: { action: 'add', endpoint: home.endpoint },
    })).rejects.toThrow();
    expect((await controller.subagentConfig()).profiles).toHaveLength(1);
    const contents = await readFile(store.settings.portalConfigPath!, 'utf8');
    expect(contents).not.toContain(custom.api_key);
    expect(contents).not.toContain(home.token);
  }
  await bind({ ...home, token: 'refreshed-token' });
  expect(store.settings.portalConfigPath).toBe(saved);
  expect((await controller.subagentConfig()).profiles).toEqual(before);
  const contents = await readFile(saved!, 'utf8');
  expect(contents).toContain(custom.api_key);
  expect(contents).toContain('refreshed-token');
  expect(contents).not.toContain(home.token);
});

it('migrates a legacy generated Home TOML only when its owner is saved', async () => {
  const { controller, store, file, bind, home } = await homeFixture();
  await writeFile(file, original);
  await store.save(store.settings, true, home);
  await rm(store.settings.portalConfigPath!, { force: true });
  const connection = path.join(path.dirname(file), 'connection.json');
  const legacy = JSON.parse(await readFile(connection, 'utf8'));
  legacy.settings.portalConfigPath = file;
  await writeFile(connection, JSON.stringify(legacy));
  await store.load();
  await controller.startHomeConnection(home, 'automatic');
  expect(await controller.subagentConfig()).toMatchObject({ model: 'old-model' });
  await bind({ ...home, homeAccountId: 'someone-else' });
  expect(await readFile(store.settings.portalConfigPath!, 'utf8')).not.toContain('old-key');
  await bind();
  expect(await controller.subagentConfig()).toMatchObject({ model: 'old-model' });
});

it('publishes a readable private configuration before Home can launch Portal, including relay-only bindings', async () => {
  const { home, store, file, controller } = await homeFixture();
  await writeFile(file, original);
  await store.forgetConnection();
  await store.save(store.settings, true, { ...home, authMode: 'relay_header', token: '', relaySecret: 'secret' });
  await expect(kitLocation(store.settings)).resolves.toMatchObject({ enabled: true });
  expect((await controller.subagentConfig()).profiles).toEqual([]);
  expect(await readFile(store.settings.portalConfigPath!, 'utf8')).not.toContain('secret');
  await store.load();
  await expect(kitLocation(store.settings)).resolves.toMatchObject({ enabled: true });
  expect(await readFile(file, 'utf8')).toBe(original);
  expect(probe).not.toHaveBeenCalled();
});

it('rejects a stale Home configuration when reconnecting directly', async () => {
  const { bind, store, add } = await homeFixture();
  await bind();
  await add();
  const stale = { ...store.settings };
  await store.forgetConnection();
  await expect(store.save({ ...stale, connectionLink: 'https://example.org/alice/?token=direct' })).rejects.toThrow();
  expect(store.savedConnection).toBeNull();
});

it('preserves an explicit Home disable across rotation and verifies the new token when enabled', async () => {
  const { controller, bind, store, home } = await homeFixture();
  await bind();
  await controller.save({ ...store.settings, subagentEnabled: false });
  await bind({ ...home, token: 'rotated' });
  expect((await controller.subagentConfig()).enabled).toBe(false);
  expect(probe).toHaveBeenCalledOnce();
  await controller.save({ ...store.settings, subagentEnabled: true });
  expect(probe).toHaveBeenCalledTimes(2);
  expect(probe.mock.lastCall![0]).toMatchObject({ api_key: 'rotated' });
  const contents = await readFile(store.settings.portalConfigPath!, 'utf8');
  expect(contents).toContain('rotated');
  expect(contents).not.toContain(home.token);
});

it('cancels automatic recovery when the user disables a failed Home configuration', async () => {
  const { controller, store, bind, add } = await homeFixture();
  probe.mockRejectedValueOnce(new Error('HTTP 503'));
  await bind();
  await controller.save({ ...store.settings, subagentEnabled: false });
  await controller.start(true);
  expect(probe).toHaveBeenCalledOnce();
  await add();
  await controller.start(true);
  expect(await controller.subagentConfig()).toMatchObject({ enabled: false, model: custom.model });
});

it('retries an automatic Home model failure after a restart but honors an explicit disable', async () => {
  const { controller, store, bind } = await homeFixture();
  probe.mockRejectedValueOnce(new Error('HTTP 503'));
  await bind();
  expect((await controller.subagentConfig()).enabled).toBe(false);
  await store.load();
  await controller.start(true);
  expect(probe).toHaveBeenCalledTimes(2);
  expect(await controller.subagentConfig()).toMatchObject({ enabled: true, model: 'glm5.3flash' });
  await controller.save({ ...store.settings, subagentEnabled: false });
  await store.load();
  await controller.start(true);
  expect(probe).toHaveBeenCalledTimes(2);
  expect((await controller.subagentConfig()).enabled).toBe(false);
});

it('restarts Home with the first verified profile after a failed automatic probe', async () => {
  const { controller, store, bind, add, start, stop } = await homeFixture();
  probe.mockRejectedValueOnce(new Error('HTTP 503'));
  await bind();
  const previous = { ...store.settings };
  expect((await controller.subagentConfig()).enabled).toBe(false);
  await add();
  expect(store.settings).toEqual(previous);
  expect(stop).toHaveBeenCalledOnce();
  expect(start).toHaveBeenCalledTimes(2);
  expect(await controller.subagentConfig()).toMatchObject({ enabled: true, model: custom.model });
});

it('restores the retryable Home config when the first verified profile cannot start', async () => {
  const { controller, store, bind, add, ready } = await homeFixture();
  probe.mockRejectedValueOnce(new Error('HTTP 503'));
  await bind();
  const file = store.settings.portalConfigPath!;
  const before = await readFile(file, 'utf8');
  ready.mockRejectedValueOnce(new Error('candidate failed'));
  await expect(add()).rejects.toThrow('candidate failed');
  expect(await readFile(file, 'utf8')).toBe(before);
  await controller.start(true);
  expect(await controller.subagentConfig()).toMatchObject({ enabled: true, model: 'glm5.3flash' });
});

it.each([
  ['syntax', '[subagent\n'],
  ['structure', '[subagent]\nenabled="yes"\n'],
  ['owner', '[subagent]\ninherited_from="https://example.org/bob"\n'],
])('backs up an invalid Home file and starts from a valid configuration (%s)', async (_, invalid) => {
  const { controller, store, bind } = await homeFixture();
  await bind();
  const file = store.settings.portalConfigPath!;
  await writeFile(file, invalid);
  await store.load();
  await expect(controller.subagentConfig()).resolves.toMatchObject({ model: '' });
  await controller.start(true);
  expect(await controller.subagentConfig()).toMatchObject({ enabled: true, model: 'glm5.3flash' });
  const backups = (await readdir(path.dirname(file))).filter(name => name.startsWith(path.basename(file) + '.'));
  expect(backups).toHaveLength(1);
  expect(await readFile(path.join(path.dirname(file), backups[0]), 'utf8')).toBe(invalid);
});

it('recovers a damaged Home config on manual Portal restart without reloading the client', async () => {
  const { controller, store, bind } = await homeFixture();
  await bind();
  await writeFile(store.settings.portalConfigPath!, '[subagent\n');
  await controller.start(true);
  expect(await controller.subagentConfig()).toMatchObject({ enabled: true, model: 'glm5.3flash' });
});

it.each(['default', 'edit'] as const)('recovers a temporarily disabled Home runtime when a verified profile becomes active (%s)', async action => {
  const { controller, bind, store, home, add, start, ready } = await homeFixture();
  await bind();
  probe.mockRejectedValueOnce(new Error('HTTP 503'));
  await bind({ ...home, token: 'rotated' });
  await add();
  const failed = await controller.subagentConfig();
  expect(failed.enabled).toBe(false);
  expect(start).toHaveBeenCalledTimes(2);
  const id = failed.profiles!.find(p => p.isDefault === (action === 'edit'))!.id;
  const setup = action === 'edit' ? { ...custom, model: 'edited' } : custom;
  const apply = () => controller.save({ ...store.settings, subagentSetup: setup,
    subagentProfile: { action, id, endpoint: home.endpoint } });
  const file = store.settings.portalConfigPath!;
  const before = await readFile(file, 'utf8');
  ready.mockRejectedValueOnce(new Error('candidate failed'));
  await expect(apply()).rejects.toThrow('candidate failed');
  expect(await readFile(file, 'utf8')).toBe(before);
  await apply();
  expect(start).toHaveBeenCalledTimes(4);
  expect(await controller.subagentConfig()).toMatchObject({ enabled: true, model: setup.model });
  expect(await readFile(file, 'utf8')).not.toContain('desktop_retry_sync');
});

it('keeps a manually disabled Home runtime disabled when changing the default model', async () => {
  const { controller, bind, store, home, add, start } = await homeFixture();
  await bind();
  await add();
  await controller.save({ ...store.settings, subagentEnabled: false });
  const id = (await controller.subagentConfig()).profiles!.find(p => !p.isDefault)!.id;
  await controller.save({ ...store.settings, subagentSetup: custom,
    subagentProfile: { action: 'default', id, endpoint: home.endpoint } });
  expect(await controller.subagentConfig()).toMatchObject({ enabled: false, model: custom.model });
  expect(start).toHaveBeenCalledTimes(2);
});
