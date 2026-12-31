import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdir, mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { parse } from 'smol-toml';
import { homeConnection, parseConnection } from '../../desktop/main/chat/connection';
import { legacyTaskRuntimeHint } from '../../desktop/main/portal/config';
const { launch, probe } = vi.hoisted(() => ({ launch: vi.fn(), probe: vi.fn().mockResolvedValue(undefined) }));
vi.mock('../../desktop/main/subagent/probe', () => ({ probeSubagentModel: probe }));
vi.mock('node:child_process', async importOriginal => ({ ...await importOriginal<typeof import('node:child_process')>(), spawn: launch }));
import { setupSubagent, syncSubagentModel, validateSubagentSetup, readSubagentConfig, saveSubagentPreferences, setSubagentEnabled } from '../../desktop/main/subagent/setup';
import type { Settings } from '../../desktop/shared/types';
const settings: Settings = { endpoint: '', being: '', hasToken: false, workspace: '/workspace', portalBinary: '/bundled/portal', portalName: 'test', autoStart: false, allowExec: true, kitsEnabled: true };
const input = { provider: 'openai', model: 'fixture-model', api_key: 'secret-fixture', thinking: 'medium' };
let directory = '';
beforeEach(() => {
  vi.stubGlobal('fetch', async () => Response.json({ object: 'list', data: [{ id: 'glm5.3flash' }] }));
});
afterEach(async () => { if (directory) await rm(directory, { recursive: true, force: true }); vi.clearAllMocks(); vi.unstubAllGlobals(); });
function fake(result: unknown, code = 0) {
  let received = '';
  launch.mockImplementation(() => {
    const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn() });
    child.stdin.on('data', chunk => { received += chunk.toString(); });
    child.stdin.on('finish', () => queueMicrotask(() => { child.stdout.write('DESKTOP_SUBAGENT_RESULT=' + JSON.stringify(result) + '\n'); child.emit('close', code); }));
    return child;
  });
  return () => received;
}
it('uses stdin for secrets and a durable config without persisting setup data in Desktop settings', async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-setup-'));
  const received = fake({ content: [{ type: 'text', text: JSON.stringify({ ok: true, pi_installed: true, install_error: null }) }] });
  const file = await setupSubagent(directory, settings, input);
  expect(launch.mock.calls[0][1]).toEqual(['--config', file, 'subagent-setup']);
  expect(JSON.stringify(launch.mock.calls[0])).not.toContain(input.api_key);
  expect(JSON.parse(received())).toEqual(input);
  expect(await readFile(file, 'utf8')).not.toContain(input.api_key);
  await setupSubagent(directory, settings, { ...input, api_key: '' });
  expect(JSON.parse(received().slice(received().indexOf('}{') + 1))).not.toHaveProperty('api_key');
});
it('does not report installation failure as success or expose backend errors containing a key', async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-setup-'));
  fake({ isError: true, content: [{ text: input.api_key }] });
  const error = await setupSubagent(directory, settings, input).catch(e => e as Error);
  expect(error).toBeInstanceOf(Error);
  expect(String(error)).not.toContain(input.api_key);
  fake({ content: [{ text: JSON.stringify({ ok: true, pi_installed: false, install_error: 'npm missing' }) }] });
  await expect(setupSubagent(directory, settings, input)).rejects.toThrow('安装或配置失败');
});
it('rejects malformed configuration before launching', () => {
  for (const patch of [{ provider: 'unknown' }, { model: '' }, { api_key: 'a\nb' }, { thinking: 'invalid' }])
    expect(() => validateSubagentSetup({ ...input, ...patch })).toThrow();
  expect(launch).not.toHaveBeenCalled();
});

it('reads public model fields without returning keys or installing anything', async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-read-'));
  expect(await readSubagentConfig(directory, settings)).toEqual({ enabled: true, inherit_model: true, provider: '', model: '', thinking: 'medium', api_key_configured: false });
  const file = path.join(directory, 'custom.toml');
  await writeFile(file, '[subagent.model]\nprovider="openai"\nmodel="fixture"\napi_key="private-fixture-key"\nthinking="high"\n');
  expect(await readSubagentConfig(directory, { ...settings, portalConfigPath: file })).toEqual({ enabled: true, inherit_model: true, provider: 'openai', model: 'fixture', thinking: 'high', api_key_configured: true });
  await writeFile(file, 'broken = "private-fixture-key');
  const error = await readSubagentConfig(directory, { ...settings, portalConfigPath: file }).catch(e => e);
  expect(String(error)).not.toContain('private-fixture-key');
  expect(launch).not.toHaveBeenCalled();
});

const connection = parseConnection('https://loom.example/being-one/?token=loom-test-token');

it('configures the default gateway with the current Loom identity and no upstream key', async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-default-'));
  expect(await syncSubagentModel(directory, settings, connection)).toBe(true);
  const file = path.join(directory, 'desktop-portal.toml');
  const document = parse(await readFile(file, 'utf8')) as any;
  expect(document.subagent).not.toHaveProperty('append_system_prompt');
  expect(document.subagent).toMatchObject({ enabled: true, inherit_model: true, model_source: 'loom', model: {
    provider: 'portal-custom', model: 'glm5.3flash', base_url: 'https://101.132.86.87/llm/being-one/v1',
    api: 'openai-completions', thinking: 'medium', api_key: connection.token,
  } });
  expect(JSON.stringify(await readSubagentConfig(directory, settings))).not.toContain(connection.token);
  const { stat } = await import('node:fs/promises');
  if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);
  expect(launch).not.toHaveBeenCalled();
});

it('starts with an explicit empty gateway model when no self-hosted IDs are listed', async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-default-'));
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ object: 'list', data: [] }));
  await syncSubagentModel(directory, settings, connection, request);
  expect(request).toHaveBeenCalledExactlyOnceWith('https://101.132.86.87/llm/being-one/v1/models', expect.objectContaining({
    method: 'GET', headers: { authorization: 'Bearer ' + connection.token, 'X-Env': 'pre' },
  }));
  expect(probe.mock.calls[0][0]).toMatchObject({ self_hosted: true, model: '' });
  expect(await readSubagentConfig(directory, settings)).toMatchObject({
    inherit_model: true, model: '', profiles: [{ selfHosted: true, isDefault: true, model: '' }],
  });
});

it('migrates legacy default off, and keeps an explicit off across model switches and startup', async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-default-'));
  const file = path.join(directory, 'desktop-portal.toml');
  await writeFile(file, '[subagent]\nmodel_source="loom"\n[subagent.model]\nthinking="off"\n');
  await syncSubagentModel(directory, settings, connection);
  expect((await readSubagentConfig(directory, settings)).thinking).toBe('medium');
  await saveSubagentPreferences(directory, settings, undefined, connection, fetch, { defaultThinking: 'off', maxConcurrent: 16 });
  await saveSubagentPreferences(directory, settings, { ...input, thinking: 'high' });
  expect(await readSubagentConfig(directory, settings)).toMatchObject({ default_thinking: 'off', thinking: 'high', max_concurrent: 16 });
  await saveSubagentPreferences(directory, settings, undefined, connection);
  expect(await syncSubagentModel(directory, settings, connection)).toBe(false);
  expect(await readSubagentConfig(directory, settings)).toMatchObject({ default_thinking: 'off', thinking: 'off' });
});

it('refreshes the token and Being path, migrating the old inherited model', async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-default-'));
  const file = path.join(directory, 'desktop-portal.toml');
  await writeFile(file, '[subagent]\ninherit_model=true\nmodel_source="being"\n[subagent.model]\nprovider="openrouter"\nmodel="old-model"\napi_key="upstream-key"\n');
  await syncSubagentModel(directory, settings, connection);
  const next = parseConnection('https://loom.example/being-two/?token=rotated-loom-token');
  await syncSubagentModel(directory, { ...settings, endpoint: next.endpoint }, next);
  const doc = parse(await readFile(file, 'utf8')) as any;
  expect(doc.subagent.model.base_url).toBe('https://101.132.86.87/llm/being-two/v1');
  expect(doc.subagent.model.api_key).toBe(next.token);
  expect(JSON.stringify(doc.desktop_model_keys || {})).not.toContain(connection.token);
});

it('preserves custom configuration and restores its key after switching through the default', async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-custom-'));
  const custom = { ...input, provider: 'portal-custom', base_url: 'https://custom.example/v1', api: 'openai-completions' };
  const file = await saveSubagentPreferences(directory, settings, custom);
  expect(await syncSubagentModel(directory, settings, connection)).toBe(true);
  expect(await syncSubagentModel(directory, settings, connection)).toBe(false);
  const migrated = parse(await readFile(file, 'utf8')).subagent as any;
  expect(migrated.profiles).toHaveLength(1);
  expect(migrated.self_hosted_gateway).toMatchObject({
    api_key: connection.token, base_url: 'https://101.132.86.87/llm/being-one/v1',
  });
  expect(await readSubagentConfig(directory, settings)).toMatchObject({ inherit_model: false, model: input.model });
  await saveSubagentPreferences(directory, settings, undefined, connection);
  expect(await readSubagentConfig(directory, settings)).toMatchObject({ inherit_model: true, model: 'glm5.3flash' });
  await saveSubagentPreferences(directory, settings, { ...custom, api_key: '' });
  const doc = parse(await readFile(file, 'utf8')) as any;
  expect(doc.subagent.model.api_key).toBe(input.api_key);
  expect(doc.subagent.inherit_model).toBe(true); // Keep the Portal tool bridge in both modes.
});

it('never reuses the Loom token as a custom model key', async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-key-scope-'));
  await syncSubagentModel(directory, settings, connection);
  const file = await saveSubagentPreferences(directory, settings, {
    ...input, provider: 'portal-custom', base_url: 'https://101.132.86.87/llm/being-one/v1', api: 'openai-completions', api_key: '',
  });
  const doc = parse(await readFile(file, 'utf8')) as any;
  expect(doc.subagent.model.api_key).toBeUndefined();
  expect(JSON.stringify(doc.desktop_model_keys || {})).not.toContain(connection.token);
});

it('verifies a legacy custom default once with its own key before enabling relay Pi', async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-relay-custom-'));
  const relay = homeConnection({
    endpoint: 'https://echo.beings.town/SameID', heart_being_id: 'SameID',
    auth_mode: 'relay_header', credential: 'relay-only-fixture',
  }, 'owner')!;
  const active = { ...settings, endpoint: relay.endpoint, being: relay.being };
  const file = path.join(directory, 'desktop-portal.toml');
  await writeFile(file, '[subagent]\nmodel_source="custom"\n[subagent.model]\nprovider="openai"\nmodel="fixture"\napi_key="custom-key"\n');
  expect(await syncSubagentModel(directory, active, relay)).toBe(true);
  expect(probe.mock.calls[0][0]).toMatchObject({ api_key: 'custom-key', self_hosted: false });
  expect(await readSubagentConfig(directory, active, relay)).toMatchObject({
    enabled: true, api_key_configured: true, model: 'fixture', validated_at: expect.any(Number),
  });
  expect(await readFile(file, 'utf8')).not.toContain(relay.relaySecret);
  expect(await syncSubagentModel(directory, active, relay)).toBe(false);
  expect(probe).toHaveBeenCalledOnce();
});

it('keeps custom credentials scoped to their Being and route', async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-key-scope-'));
  const first = { ...settings, endpoint: connection.endpoint };
  await saveSubagentPreferences(directory, first, input);
  await saveSubagentPreferences(directory, first, { ...input, provider: 'anthropic', api_key: '' });
  expect((await readSubagentConfig(directory, first)).api_key_configured).toBe(false);
  await saveSubagentPreferences(directory, first, { ...input, api_key: '' });
  expect((await readSubagentConfig(directory, first)).api_key_configured).toBe(true);
  const other = { ...first, endpoint: 'https://loom.example/other' };
  await saveSubagentPreferences(directory, other, { ...input, api_key: '' });
  expect((await readSubagentConfig(directory, other)).api_key_configured).toBe(false);
});

it('rejects invalid gateway identities before writing configuration', async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-invalid-'));
  await expect(syncSubagentModel(directory, settings, { ...connection, being: '../bad' })).rejects.toThrow('有效的 Being');
  await expect(readFile(path.join(directory, 'desktop-portal.toml'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
});

it('leaves the exact previous file untouched when candidate verification fails', async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-verify-'));
  const file = await saveSubagentPreferences(directory, settings, input);
  const original = await readFile(file, 'utf8');
  probe.mockRejectedValueOnce(new Error('HTTP 401'));
  await expect(saveSubagentPreferences(directory, settings, undefined, connection)).rejects.toThrow('HTTP 401');
  expect(await readFile(file, 'utf8')).toBe(original);
  expect((await readSubagentConfig(directory, settings)).model).toBe(input.model);
});

it('does not revalidate unchanged defaults on every Portal startup', async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-verify-'));
  expect(await syncSubagentModel(directory, settings, connection)).toBe(true);
  expect(await syncSubagentModel(directory, settings, connection)).toBe(false);
  expect(probe).toHaveBeenCalledTimes(1);
  expect(await syncSubagentModel(directory, settings, { ...connection, token: 'new-token' })).toBe(true);
  expect(probe).toHaveBeenCalledTimes(2);
});

it('reenables a disabled default only after startup verification succeeds', async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-disabled-'));
  const file = await saveSubagentPreferences(directory, settings, undefined, connection);
  await setSubagentEnabled(directory, { ...settings, portalConfigPath: file }, false);
  probe.mockRejectedValueOnce(new Error('HTTP 500'));
  await expect(syncSubagentModel(directory, settings, connection)).rejects.toThrow('HTTP 500');
  expect(await readSubagentConfig(directory, settings)).toMatchObject({ enabled: false });
  await syncSubagentModel(directory, settings, connection);
  expect(await readSubagentConfig(directory, settings)).toMatchObject({ enabled: true, model: 'glm5.3flash' });
  expect(probe).toHaveBeenCalledTimes(3);
});

it('enables the saved custom model at startup without replacing or probing it', async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-custom-start-'));
  const file = await saveSubagentPreferences(directory, settings, input, connection);
  await setSubagentEnabled(directory, { ...settings, portalConfigPath: file }, false);
  const before = parse(await readFile(file, 'utf8')) as any;
  probe.mockClear();
  expect(await syncSubagentModel(directory, settings, connection)).toBe(true);
  const after = parse(await readFile(file, 'utf8')) as any;
  expect(after.subagent).toEqual({ ...before.subagent, enabled: true });
  expect(probe).not.toHaveBeenCalled();
});

it.each([
  ['desktop', 'desktop-portal.toml'],
  ['home', 'home-portal-' + 'a'.repeat(64) + '.toml'],
  ['service', 'portal-service/old/portal.toml'],
  ['imported', 'imported.toml'],
])('migrates only the managed runtime hint in a %s config without revalidating the model', async (kind, name) => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-runtime-hint-'));
  const file = path.join(directory, name);
  await mkdir(path.dirname(file), { recursive: true });
  const config = { ...settings, portalConfigPath: file };
  const owner = kind === 'home' ? { ...connection, homeAccountId: 'fixture' } : connection;
  await saveSubagentPreferences(directory, config, input, owner);
  const before = (await readFile(file, 'utf8')).replace(/^validated_at = .*$/m, 'validated_at = 123');
  expect(before).not.toContain('append_system_prompt');
  const withPrompt = (prompt: string) => before.replace('[subagent]\n', `[subagent]\nappend_system_prompt = ${JSON.stringify(prompt)}\n`);
  const legacy = withPrompt(legacyTaskRuntimeHint);
  await writeFile(file, legacy);
  probe.mockClear();
  expect(await syncSubagentModel(directory, config, owner)).toBe(kind !== 'imported');
  expect(await readFile(file, 'utf8')).toBe(kind === 'imported' ? legacy : before);
  expect(await syncSubagentModel(directory, config, owner)).toBe(false);
  const custom = withPrompt(legacyTaskRuntimeHint + ' My instructions.');
  await writeFile(file, custom);
  expect(await syncSubagentModel(directory, config, owner)).toBe(false);
  expect(await readFile(file, 'utf8')).toBe(custom);
  await writeFile(file, legacy);
  await setSubagentEnabled(directory, config, false);
  const expected = parse(kind === 'imported' ? legacy : before);
  expect(parse(await readFile(file, 'utf8')).subagent).toEqual({ ...expected.subagent as object, enabled: false });
  expect(probe).not.toHaveBeenCalled();
});

it('loads the default at startup when an old config has no selected model', async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-empty-start-'));
  await writeFile(path.join(directory, 'desktop-portal.toml'), '[subagent]\nenabled=false\ninherit_model=false\n');
  await syncSubagentModel(directory, settings, connection);
  expect(await readSubagentConfig(directory, settings)).toMatchObject({ enabled: true, inherit_model: true, model: 'glm5.3flash' });
});

it('uses one default file for save, toggle, public reads and preserves the model when toggled', async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-path-'));
  const file = await saveSubagentPreferences(directory, settings, input);
  expect(await setSubagentEnabled(directory, settings, false)).toBe(file);
  expect(await readSubagentConfig(directory, settings)).toMatchObject({ enabled: false, model: input.model });
  await expect(readFile(path.join(directory, 'subagent-portal.toml'))).rejects.toMatchObject({ code: 'ENOENT' });
});
it('rejects mistyped TOML fields at the boundary before probing or exposing them', async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-types-'));
  const file = path.join(directory, 'desktop-portal.toml');
  await writeFile(file, '[subagent.model]\nprovider="openai"\nmodel=123\n');
  await expect(readSubagentConfig(directory, settings)).rejects.toThrow('无法读取');
  await expect(saveSubagentPreferences(directory, settings, input)).rejects.toThrow('无法读取');
  expect(probe).not.toHaveBeenCalled();
});
it('ignores invalid saved key values instead of using them as credentials', async () => {
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-keys-'));
  const file = path.join(directory, 'desktop-portal.toml');
  await writeFile(file, 'desktop_model_keys=42\n');
  await saveSubagentPreferences(directory, settings, input);
  expect((parse(await readFile(file, 'utf8')) as any).subagent.model.api_key).toBe(input.api_key);
});
