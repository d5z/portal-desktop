import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { parse } from 'smol-toml';
import { subagentHealth } from '../../desktop/main/portal/status';
import { subagentModelGroups } from '../../desktop/main/work/model-selection';
import { parseConnection } from '../../desktop/main/chat/connection';
import {
  readSubagentConfig,
  saveSubagentPreferences,
  syncSubagentModel,
} from '../../desktop/main/subagent/setup';
import type { Settings } from '../../desktop/shared/types';

const alice = parseConnection('https://example.org/alice/?token=alice-private');
const bob = parseConnection('https://example.org/bob/?token=bob-private');
const settings: Settings = {
  endpoint: alice.endpoint,
  being: alice.being,
  hasToken: true,
  portalName: 'test',
  portalBinary: '/unused',
  autoStart: false,
  workspace: '/workspace',
  allowExec: true,
  kitsEnabled: true,
};
const custom = {
  provider: 'portal-custom',
  api: 'openai-completions',
  base_url: 'https://models.example/v1',
  model: 'alpha',
  api_key: 'my-private-key',
  thinking: 'medium',
};
const add = { action: 'add', endpoint: alice.endpoint } as const;
const probe = vi.fn<typeof fetch>(async (_, init) =>
  init?.method === 'GET'
    ? Response.json({ object: 'list', data: [{ id: 'glm5.3flash' }, { id: 'hosted-a' }] })
    : new Response(
        'data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
      ),
);
let directory: string;
let file: string;
const contents = () => readFile(file, 'utf8');
const config = () => readSubagentConfig(directory, settings);
beforeEach(async () => {
  probe.mockClear();
  directory = await mkdtemp(path.join(os.tmpdir(), 'subagent-profiles-'));
  file = await saveSubagentPreferences(directory, settings, undefined, alice, probe, {
    selfHostedModel: 'hosted-a',
    defaultThinking: 'high',
  });
});
afterEach(() => rm(directory, { recursive: true, force: true }));

it.each(['empty', 'rejected', 'offline', 'malformed'])(
  'uses the empty gateway default when the catalog is %s',
  async (state) => {
    probe.mockClear();
    if (state === 'offline') probe.mockRejectedValueOnce(new Error('offline'));
    else if (state === 'rejected') probe.mockResolvedValueOnce(new Response(null, { status: 503 }));
    else if (state === 'malformed') probe.mockResolvedValueOnce(new Response('not JSON'));
    else probe.mockResolvedValueOnce(Response.json({ object: 'list', data: [] }));
    expect(await syncSubagentModel(directory, settings, alice, probe)).toBe(true);
    expect(probe.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'POST']);
    expect(probe.mock.calls[0][0]).toBe('https://101.132.86.87/llm/alice/v1/models');
    const body = JSON.parse(String(probe.mock.calls[1][1]?.body));
    expect(body).not.toHaveProperty('model');
    expect(body.reasoning_effort).toBe('max');
    const saved = await config();
    expect(saved).toMatchObject({ model: '', inherit_model: true, api_key_configured: true });
    expect(
      subagentHealth(
        saved,
        { endpoint: alice.endpoint, tasks: [], subagentReady: true },
        'connected',
      ),
    ).toMatchObject({ configured: true, health: 'ok' });
    expect(subagentModelGroups(saved, [])).toEqual([]);
    expect(subagentModelGroups(saved, ['new'])[0].models.map((row) => row.id)).toEqual([
      'new',
      'hosted-a',
    ]);
    probe.mockRejectedValueOnce(new Error('still offline'));
    expect(await syncSubagentModel(directory, settings, alice, probe)).toBe(false);
    expect(probe).toHaveBeenCalledTimes(3);
    expect(await config()).toEqual(saved);
    expect(await syncSubagentModel(directory, settings, alice, probe)).toBe(true);
    expect(probe.mock.calls.slice(-2).map(([, init]) => init?.method)).toEqual(['GET', 'POST']);
    expect(JSON.parse(String(probe.mock.lastCall?.[1]?.body)).model).toBe('hosted-a');
    expect(await config()).toMatchObject({ model: 'hosted-a', default_thinking: 'high' });
  },
);

it('keeps an explicitly saved gateway default when the catalog recovers', async () => {
  probe.mockRejectedValueOnce(new Error('offline'));
  await syncSubagentModel(directory, settings, alice, probe);
  await saveSubagentPreferences(directory, settings, undefined, alice, probe, {
    selfHostedModel: '',
  });
  probe.mockClear();
  expect(await syncSubagentModel(directory, settings, alice, probe)).toBe(false);
  expect(probe).not.toHaveBeenCalled();
  expect(await config()).toMatchObject({ model: '', enabled: true });
});

it('keeps a verified model on a failed fallback only while the same credentials are active', async () => {
  const before = await contents();
  const offline = () =>
    probe
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(new Response('failed', { status: 401 }));
  expect(await syncSubagentModel(directory, settings, alice, offline())).toBe(false);
  expect(await contents()).toBe(before);
  await expect(
    syncSubagentModel(directory, settings, { ...alice, token: 'rotated' }, offline()),
  ).rejects.toThrow('401');
  expect(await contents()).toBe(before);
});

it('keeps separate credentials on two routes, sharing only within one custom endpoint', async () => {
  await saveSubagentPreferences(directory, settings, custom, alice, probe, { profile: add });
  await saveSubagentPreferences(
    directory,
    settings,
    { ...custom, model: 'beta', api_key: '' },
    alice,
    probe,
    { profile: add },
  );
  const second = { ...custom, base_url: 'https://other.example/v1', api_key: 'other-private' };
  await saveSubagentPreferences(directory, settings, second, alice, probe, { profile: add });
  const current = await config();
  expect(current.profiles?.map((p) => [p.model, p.isDefault])).toEqual([
    ['hosted-a', true],
    ['alpha', false],
    ['beta', false],
    ['alpha', false],
  ]);
  expect(new Set(current.profiles?.map((p) => p.id)).size).toBe(4);
  expect(JSON.stringify(current)).not.toContain('private');
  const groups = subagentModelGroups(current, ['hosted-a']);
  expect(groups[1].models[0].name).not.toEqual(groups[3].models[0].name);
  expect(JSON.stringify(groups)).not.toMatch(/private|https?:|api_key/);
  expect(
    probe.mock.calls.map(([, init]) => new Headers(init?.headers).get('authorization')),
  ).toEqual(
    [alice.token, custom.api_key, custom.api_key, second.api_key].map((key) => 'Bearer ' + key),
  );
  const id = current.profiles![1].id;
  await saveSubagentPreferences(directory, settings, { ...custom, api_key: '' }, alice, probe, {
    profile: { ...add, action: 'default', id },
  });
  expect(await config()).toMatchObject({ model: 'alpha', inherit_model: false });
  expect(await syncSubagentModel(directory, settings, alice, probe)).toBe(false);
  expect(await syncSubagentModel(directory, settings, { ...alice, token: 'rotated' }, probe)).toBe(
    true,
  );
  expect(parse(await contents()).subagent).toMatchObject({
    default_profile: id,
    model: { model: 'alpha', api_key: custom.api_key },
    profiles: [
      { api_key: 'rotated' },
      { api_key: custom.api_key },
      { api_key: custom.api_key },
      { api_key: second.api_key },
    ],
  });
  expect(probe).toHaveBeenCalledTimes(5);
});

it('sends X-Env only for the managed model when a custom profile has the very same URL', async () => {
  await saveSubagentPreferences(
    directory,
    settings,
    { ...custom, base_url: 'https://101.132.86.87/llm/alice/v1' },
    alice,
    probe,
    { profile: add },
  );
  expect(probe.mock.calls[0][0]).toBe(probe.mock.calls[1][0]);
  expect(probe.mock.calls.map(([, init]) => new Headers(init?.headers).get('X-Env'))).toEqual([
    'pre',
    null,
  ]);
});

it('restores only the active Being’s catalog and rebuilds hosted routes with its current token', async () => {
  await saveSubagentPreferences(directory, settings, custom, alice, probe, { profile: add });
  const before = await config();
  const other = { ...settings, endpoint: bob.endpoint, being: bob.being };
  expect((await readSubagentConfig(directory, other)).profiles).toEqual([]);
  await syncSubagentModel(directory, other, bob, probe);
  expect((await readSubagentConfig(directory, other)).profiles).toMatchObject([
    { model: 'glm5.3flash', thinking: 'medium' },
  ]);
  expect(await contents()).not.toContain(alice.token);
  expect(JSON.stringify(parse(await contents()).subagent)).not.toContain(custom.api_key);
  const rotated = { ...alice, token: 'new-token' };
  await syncSubagentModel(directory, settings, rotated, probe);
  expect((await config()).profiles).toEqual(before.profiles);
  expect(parse(await contents()).subagent).toMatchObject({
    model: {
      base_url: 'https://101.132.86.87/llm/alice/v1',
      api_key: rotated.token,
      thinking: 'high',
    },
  });
  expect(await contents()).not.toContain(bob.token);
  expect(await syncSubagentModel(directory, settings, rotated, probe)).toBe(false);
});

it('keeps the last verified catalog on a rejected probe, duplicate, or removal of the default', async () => {
  const snapshot = await contents();
  const id = (await config()).profiles![0].id;
  probe.mockResolvedValueOnce(new Response('failed', { status: 401 }));
  await expect(
    saveSubagentPreferences(directory, settings, custom, alice, probe, { profile: add }),
  ).rejects.toThrow('401');
  await expect(
    saveSubagentPreferences(directory, settings, undefined, alice, probe, {
      profile: add,
      selfHostedModel: 'hosted-a',
    }),
  ).rejects.toThrow();
  await expect(
    saveSubagentPreferences(directory, settings, undefined, alice, probe, {
      profile: { ...add, action: 'remove', id },
    }),
  ).rejects.toThrow();
  expect(await contents()).toBe(snapshot);
  expect(probe).toHaveBeenCalledTimes(2);
});

it('rotates a selection when its destination changes and never forwards the old secret', async () => {
  await saveSubagentPreferences(directory, settings, custom, alice, probe, { profile: add });
  const id = (await config()).profiles![1].id;
  const edit = { ...add, action: 'edit', id, name: 'Label' } as const;
  await saveSubagentPreferences(directory, settings, { ...custom, api_key: '' }, alice, probe, {
    profile: edit,
  });
  expect((await config()).profiles![1]).toMatchObject({
    id,
    name: 'Label',
    api_key_configured: true,
  });
  await saveSubagentPreferences(
    directory,
    settings,
    {
      ...custom,
      base_url: 'http://127.0.0.1:9999/v1',
      api_key: '',
    },
    alice,
    probe,
    { profile: edit },
  );
  const profile = (await config()).profiles![1];
  expect(profile.id).not.toBe(id);
  expect(new Headers(probe.mock.calls.at(-1)![1]?.headers).has('authorization')).toBe(false);
  await saveSubagentPreferences(directory, settings, undefined, alice, probe, {
    profile: { ...add, action: 'remove', id: profile.id },
  });
  expect((await config()).profiles).toHaveLength(1);
});
