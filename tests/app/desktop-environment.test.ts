import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { HomeClient } from '../../desktop/main/home/client';
import {
  feedbackLogArchive,
  feedbackTickets,
  feedbackUploads,
  recoveryEmail,
} from '../../desktop/shared/home/feedback';
import { version } from '../../package.json';
import { desktopDefines } from '../../scripts/home-environment.mjs';

function build(suffix = '') {
  vi.stubEnv('CI_COMMIT_TAG', undefined);
  vi.stubEnv('PORTAL_DESKTOP_RELEASE_TAG', (suffix ? 'v' : 'cn-v') + version + suffix);
  vi.stubEnv('PORTAL_DESKTOP_GITHUB_MIGRATION', undefined);
  vi.resetModules();
  vi.stubGlobal(
    'PORTAL_DESKTOP_ENVIRONMENT',
    JSON.parse(desktopDefines(false).PORTAL_DESKTOP_ENVIRONMENT),
  );
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([
  ['-rc.1', 'https://home.beings.town'],
  ['-beta.1', 'https://home.beings.town'],
  ['', 'https://api.meetbeing.cn'],
  ['dev', 'https://dev.beings.town/being-home'],
  ['pre', 'https://home.beings.town'],
  ['cn', 'https://api.meetbeing.cn'],
])('routes desktop feedback through the selected Home for "%s"', async (target, home) => {
  if (target === 'dev' || target === 'pre' || target === 'cn')
    vi.stubGlobal('PORTAL_DESKTOP_ENVIRONMENT', target);
  else build(target);
  const { accountMethod } = await import('../../desktop/shared/home/onboarding');
  const { HOME_DEV } = await import('../../desktop/shared/home/api');
  const { homeURL } = await import('../../desktop/main/home/protocol');
  expect(HOME_DEV).toBe(target === 'dev');
  expect(accountMethod(feedbackTickets)).toBe('POST');
  expect(accountMethod(feedbackUploads)).toBe('POST');
  expect(accountMethod(recoveryEmail)).toBe('GET');
  expect(accountMethod(feedbackLogArchive)).toBe('GET');
  for (const route of [feedbackTickets, feedbackUploads, recoveryEmail])
    expect(homeURL(route).href).toBe(home + route);
});

it.each(['dev', 'pre', 'cn'])('keeps feedback out of the Web account routes on %s', async (env) => {
  vi.stubGlobal('PORTAL_WEB_ENVIRONMENT', env);
  const { accountMethods } = await import('../../desktop/shared/home/onboarding');
  for (const route of [feedbackTickets, feedbackUploads, recoveryEmail, feedbackLogArchive])
    expect(accountMethods[route]).toBeUndefined();
});

it.each([
  [
    '',
    'cn',
    'https://api.meetbeing.cn',
    'https://account.meetbeing.cn',
    'https://api.meetbeing.cn',
  ],
  ['-rc.1', 'pre', 'https://home.beings.town', 'https://home.beings.town', 'https://beings.town'],
  ['-beta.1', 'pre', 'https://home.beings.town', 'https://home.beings.town', 'https://beings.town'],
])(
  'fixes Home, account and gateway origins for release suffix "%s"',
  async (suffix, env, home, account, gateway) => {
    build(suffix);
    const { ENVIRONMENT, GATEWAY_ORIGIN, TOWN_ENABLED, HEART_MODELS_ENABLED } =
      await import('../../desktop/shared/environment');
    const { HOME_ACCOUNT_URL } = await import('../../desktop/shared/home/api');
    const { homeURL, HOME_LOGIN_RESULT } = await import('../../desktop/main/home/protocol');
    const { connectorInstallReply, connectorReplyText } =
      await import('../../desktop/shared/chat/connectors');
    expect(ENVIRONMENT).toBe(env);
    expect(TOWN_ENABLED).toBe(env === 'pre');
    expect(HEART_MODELS_ENABLED).toBe(env === 'pre');
    expect(GATEWAY_ORIGIN).toBe(gateway);
    expect(HOME_ACCOUNT_URL).toBe(account);
    expect(HOME_LOGIN_RESULT).toBe(home + '/loginDeepPage');
    for (const route of [
      '/native/client-config/being-desktop',
      '/oidc/.well-known/openid-configuration',
      '/native/oauth/token',
      '/v1/me/heart',
      '/v1/me/initial-letter',
      '/grove/v1/kits',
    ])
      expect(homeURL(route).href).toBe(home + route);
    const other = env === 'cn' ? 'https://home.beings.town' : 'https://api.meetbeing.cn';
    const releaseId = '12345678-1234-1234-1234-123456789abc';
    const link = '/#kit-connector/' + releaseId;
    expect(connectorInstallReply(home + link)).toEqual({ kind: 'connect', releaseId });
    expect(connectorReplyText(home + link)).toBe('');
    for (const origin of [other, 'https://api.meetbeing.com']) {
      expect(() => homeURL(origin + '/v1/me')).toThrow();
      expect(connectorInstallReply(origin + link)).toBeUndefined();
    }
  },
);

it.each([
  ['', 'api.beings.global', 'echo.beings.town'],
  ['-rc.1', 'echo.beings.town', 'api.beings.global'],
  ['-beta.1', 'echo.beings.town', 'api.beings.global'],
])('rejects links to the other deployment before connecting (%s)', async (suffix, host, other) => {
  build(suffix);
  const { parseConnection, homeConnection, supportsHomePortal } =
    await import('../../desktop/main/chat/connection');
  const binding = {
    heart_being_id: 'Ab9',
    auth_mode: 'relay_header',
    credential: 'fixture',
    endpoint: `https://${host}/Ab9/`,
  };
  expect(supportsHomePortal(homeConnection(binding, 'owner'))).toBe(true);
  for (const authority of [other, other.toUpperCase() + ':443', other + '.', other + ':444']) {
    const endpoint = `https://${authority}/Ab9/`;
    expect(() => parseConnection(endpoint + '?token=fixture')).toThrow();
    for (const auth_mode of ['relay_header', 'loom_token'])
      expect(homeConnection({ ...binding, endpoint, auth_mode }, 'owner')).toBeUndefined();
  }
  for (const authority of [host, 'private.example.org'])
    expect(parseConnection(`https://${authority}/Ab9/?token=fixture`).being).toBe('Ab9');
  if (suffix) {
    const endpoint = 'https://private.example.org/Ab9/';
    const privateRelay = homeConnection({ ...binding, endpoint }, 'owner');
    expect(privateRelay?.endpoint).toBe('https://private.example.org/Ab9');
    expect(supportsHomePortal(privateRelay)).toBe(false);
    expect(supportsHomePortal(homeConnection({ ...binding, endpoint, auth_mode: 'loom_token' }, 'owner'))).toBe(true);
  }
});

it.each([
  ['', 'Being Workspace', 'portal-desktop-api.meetbeing.cn Workspace'],
  ['-rc.1', 'PRE Being Workspace', 'portal-desktop Workspace'],
  ['-beta.1', 'PRE Being Workspace', '自定义工作目录'],
  ['dev', 'DEV Being Workspace', 'portal-desktop Workspace'],
])('uses the new workspace only for unconfigured bindings (%s)', async (suffix, name, previous) => {
  if (suffix === 'dev') vi.stubGlobal('PORTAL_DESKTOP_ENVIRONMENT', 'dev');
  else build(suffix);
  const { SettingsStore } = await import('../../desktop/main/app/settings');
  const { homeConnection } = await import('../../desktop/main/chat/connection');
  const { HEART_ORIGIN } = await import('../../desktop/shared/environment');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'being-workspace-'));
  const home = vi.spyOn(os, 'homedir').mockReturnValue(directory);
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (text: string) => Buffer.from(text),
    decryptString: (bytes: Buffer) => bytes.toString(),
  };
  try {
    const connection = homeConnection(
      {
        endpoint: HEART_ORIGIN + '/Ab9/',
        heart_being_id: 'Ab9',
        auth_mode: 'relay_header',
        credential: 'fixture',
      },
      'owner',
    )!;
    const store = new SettingsStore(directory, storage, '/unused');
    expect(store.settings.workspace).toBe(path.join(directory, name));
    const workspace = path.join(directory, previous);
    await store.save({ ...store.settings, workspace }, true, connection);
    const reopened = new SettingsStore(directory, storage, '/unused');
    await reopened.load();
    expect(reopened.settings.workspace).toBe(workspace);
    await reopened.forgetConnection();
    await reopened.save(reopened.settings, true, connection);
    expect(reopened.settings.workspace).toBe(workspace);
  } finally {
    home.mockRestore();
    await rm(directory, { recursive: true, force: true });
  }
});

it('keeps the CN workspace and synced model with their account and Heart across directory changes', async () => {
  build();
  const { SettingsStore } = await import('../../desktop/main/app/settings');
  const { homeConnection } = await import('../../desktop/main/chat/connection');
  const { readSubagentConfig, syncSubagentModel } = await import('../../desktop/main/subagent/setup');
  const { parse } = await import('smol-toml');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cn-workspace-'));
  const home = vi.spyOn(os, 'homedir').mockReturnValue(directory);
  const store = new SettingsStore(directory, {
    isEncryptionAvailable: () => true,
    encryptString: (text: string) => Buffer.from(text),
    decryptString: (bytes: Buffer) => bytes.toString(),
  }, '/unused');
  const bind = async (heart_being_id: string, endpoint: string, workspace?: string, owner = 'owner') => {
    await store.forgetConnection();
    const credential = `fixture-${owner}-${heart_being_id}`;
    const connection = homeConnection(
      { heart_being_id, endpoint, auth_mode: 'relay_header', credential }, owner,
    )!;
    await store.save({ ...store.settings, workspace: workspace ?? store.settings.workspace }, true, connection);
    await syncSubagentModel(directory, store.settings, connection, async (_url, init) =>
      init?.method === 'POST'
        ? new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
        : Response.json({ object: 'list', data: [{ id: 'default' }] }),
    );
    const contents = await readFile(store.settings.portalConfigPath!, 'utf8');
    expect(contents).not.toContain(credential);
    expect(parse(contents).subagent).toMatchObject({ inherited_from: endpoint });
    const config = await readSubagentConfig(directory, store.settings, connection);
    expect(config.profiles).toMatchObject([{ isDefault: true, selfHosted: true, model: 'default' }]);
    return config.profiles![0].id;
  };
  try {
    const previous = 'https://api.beings.global/Ab9/';
    const first = 'https://api.beings.global/opaque/A/';
    const routed = 'https://api.beings.global/opaque/B/';
    const personal = path.join(directory, 'My work');
    const profile = await bind('Ab9', previous, personal);
    const oldOwner = createHash('sha256').update(JSON.stringify(['owner', previous])).digest('hex');
    expect(store.workspaceOwner).toBe(oldOwner);
    expect(await bind('Ab9', first)).toBe(profile);
    expect(store.settings.workspace).toBe(personal);
    expect(await bind('Ab9', routed)).toBe(profile);
    expect(store.workspaceOwner).toBe(oldOwner);
    expect(store.settings.workspace).toBe(personal);
    expect(store.settings.endpoint).toBe(routed);
    expect(await bind('ab9', routed)).not.toBe(profile);
    expect(store.settings.workspace).toBe(path.join(directory, 'Being Workspace'));
    expect(await bind('Ab9', routed, undefined, 'other')).not.toBe(profile);
    expect(store.settings.workspace).toBe(path.join(directory, 'Being Workspace'));
    expect(await bind('Ab9', routed)).toBe(profile);
    expect(store.settings.workspace).toBe(personal);
  } finally {
    home.mockRestore();
    await rm(directory, { recursive: true, force: true });
  }
});

it('keeps CN chat sessions and caches with the Heart when Home changes the HTTP directory', async () => {
  build();
  const { ChatSessions, loadDesktopScene } = await import('../../desktop/main/chat/scene');
  const { chatCacheScope } = await import('../../desktop/shared/chat/history');
  const { deliveryScope } = await import('../../desktop/main/portal/service-record');
  const { homeConnection } = await import('../../desktop/main/chat/connection');
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cn-sessions-'));
  const previous = 'https://api.beings.global/Ab9/';
  const endpoint = 'https://api.beings.global/Segment/Opaque/';
  const home = { desktopAccess: 'linked', accountId: 'owner' } as const;
  const bind = (heart_being_id: string) => homeConnection(
    { endpoint, heart_being_id, auth_mode: 'relay_header', credential: 'fixture' }, home.accountId,
  )!;
  try {
    const main = await loadDesktopScene(directory, 'fixture');
    const original = await new ChatSessions(directory, main).create(previous, 'Private scene');
    let connection = bind('Ab9');
    const sessions = new ChatSessions(directory, main, () => connection);
    await sessions.load();
    expect(sessions.select(endpoint, original.scene_id)).toEqual(original);
    const oldScope = chatCacheScope(previous, home);
    expect(chatCacheScope(endpoint, home, connection.being)).toBe(oldScope);
    expect(deliveryScope(connection)).toBe(oldScope);
    await sessions.rename(endpoint, original.scene_id, 'Updated');
    connection = bind('ab9');
    expect(sessions.list(endpoint)).toEqual([main]);
    expect(chatCacheScope(endpoint, home, connection.being)).not.toBe(oldScope);
    expect(deliveryScope(connection)).not.toBe(oldScope);
    connection = bind('Ab9');
    await sessions.load();
    expect(sessions.list(endpoint)[1].scene_meta.scene_label).toBe('Updated');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.each([
  ['cn', 'cn'],
  ['pre', 'pre'],
  ['dev', 'pre'],
])('authenticates both subagent proxy routes with the current %s Heart', async (env, expected) => {
  vi.stubGlobal('PORTAL_DESKTOP_ENVIRONMENT', env);
  const { HEART_ORIGIN } = await import('../../desktop/shared/environment');
  const { parseConnection } = await import('../../desktop/main/chat/connection');
  const { SubagentModelNetwork } = await import('../../desktop/main/subagent/network');
  const { gatewayModel } = await import('../../desktop/main/subagent/profiles');
  const { probeSubagentModel } = await import('../../desktop/main/subagent/probe');
  const { subagentModelRequest } = await import('../../desktop/shared/subagent/model');
  const connection = parseConnection(`${HEART_ORIGIN}/A_${env}/?token=fixture-${env}&secret=relay`);
  const model = env === 'cn' ? 'default' : 'test-model';
  const upstream = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ object: 'list', data: [{ id: model }] }))
    .mockResolvedValueOnce(new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
  const network = new SubagentModelNetwork(() => 'beings://desktop/', String, upstream, () => connection);
  expect(await network.workModelIds()).toEqual([model]);
  await probeSubagentModel({ ...gatewayModel(connection, 'medium', model), self_hosted: true }, upstream);
  expect(JSON.parse(String(upstream.mock.calls[1][1]?.body)).model).toBe(model);
  const automatic = subagentModelRequest({ ...gatewayModel(connection, 'medium', ''), self_hosted: true });
  if (env === 'cn') expect(JSON.parse(automatic.body).model).toBe('default');
  else expect(JSON.parse(automatic.body)).not.toHaveProperty('model');
  const base = `https://101.132.86.87/llm/A_${env}/v1`;
  for (const [method, path] of [['GET', '/models'], ['POST', '/chat/completions']]) {
    expect(upstream).toHaveBeenCalledWith(base + path, expect.objectContaining({
      method, redirect: 'error',
      headers: expect.objectContaining({ authorization: `Bearer fixture-${env}`, 'X-Env': expected }),
    }));
  }
});

it.each([
  ['cn', '', 'https://api.beings.global/Shard/Opaque/'],
  ['pre', '-rc.1', 'https://echo.beings.town/Ab_9/'],
])('uses the verified %s relay binding for model sync, settings and Work', async (env, suffix, endpoint) => {
  build(suffix);
  const { SettingsStore } = await import('../../desktop/main/app/settings');
  const { homeConnection } = await import('../../desktop/main/chat/connection');
  const { SubagentModelNetwork } = await import('../../desktop/main/subagent/network');
  const { readSubagentConfig, syncSubagentModel } = await import('../../desktop/main/subagent/setup');
  const { subagentModelGroups } = await import('../../desktop/main/work/model-selection');
  const model = env === 'cn' ? 'default' : 'glm5.3flash';
  const models = env === 'cn' ? [{ id: model }] : [{ id: model }, { id: 'pre-test' }];
  const directory = await mkdtemp(path.join(os.tmpdir(), 'relay-models-'));
  const store = new SettingsStore(directory, {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(value),
    decryptString: (bytes) => bytes.toString(),
  }, '/unused');
  const credential = `fixture+${env}/only=`;
  const binding = homeConnection({
    endpoint, heart_being_id: 'Ab_9', auth_mode: 'relay_header', credential,
  }, 'owner')!;
  const upstream = vi.fn<typeof fetch>(async (_url, init) =>
    init?.method === 'POST'
      ? new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
      : Response.json({ object: 'list', data: models }),
  );
  try {
    await store.save({ ...store.settings, workspace: directory }, true, binding);
    await syncSubagentModel(directory, store.settings, binding, upstream);
    const config = await readSubagentConfig(directory, store.settings, binding);
    expect(config).toMatchObject({
      enabled: true, model, api_key_configured: true,
      profiles: [{ selfHosted: true, isDefault: true }],
    });
    expect(JSON.stringify(config)).not.toContain(credential);
    expect(await readFile(store.settings.portalConfigPath!, 'utf8')).not.toContain(credential);
    const network = new SubagentModelNetwork(() => 'beings://desktop/', String, upstream, () => store.connection);
    const catalog = () => network.handle(new Request('beings://desktop/llm/Ab_9/v1/models', {
      headers: { 'X-Portal-Being-Endpoint': binding.endpoint },
    }));
    expect((await catalog()).status).toBe(200);
    const groups = subagentModelGroups(config, await network.workModelIds());
    expect(groups[0]).toMatchObject({ id: 'self-hosted', models });
    expect(upstream.mock.calls.map(([url]) => url)).toEqual(
      ['models', 'chat/completions', 'models'].map(route => 'https://101.132.86.87/llm/Ab_9/v1/' + route),
    );
    for (const [, init] of upstream.mock.calls) {
      const headers = new Headers(init?.headers);
      expect(headers.get('authorization')).toBe('Bearer ' + credential);
      expect(headers.get('X-Env')).toBe(env);
      expect(headers.has('X-Relay-Secret')).toBe(false);
      expect(String(init?.body)).not.toContain(credential);
      if (init?.method === 'POST') expect(JSON.parse(String(init.body)).model).toBe(model);
    }
    // The same Heart and HTTP directory can receive a new private credential.
    const file = store.settings.portalConfigPath!;
    const before = await readFile(file, 'utf8');
    const rotated = { ...binding, relaySecret: 'fixture-rotated' };
    store.connection = rotated;
    const interrupted = store.homeSignal!;
    const request = vi.fn<typeof fetch>(async (url, init) => {
      const reply = await upstream(url, init);
      if (init?.method === 'POST') store.connection = { ...rotated, relaySecret: 'fixture-current' };
      return reply;
    });
    await expect(syncSubagentModel(directory, store.settings, rotated, request, 'startup', interrupted))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(request.mock.calls.map(([, init]) => init?.method)).toEqual(['GET', 'POST']);
    expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
    expect(store.homeSignal?.aborted).toBe(false);
    expect(await readFile(file, 'utf8')).toBe(before);
    store.connection = { ...binding, homeAccountId: undefined };
    expect(await network.workModelIds()).toBeNull();
    expect((await catalog()).status).toBe(403);
    expect(upstream).toHaveBeenCalledTimes(5);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(['cn', 'pre', 'dev'])('gates Home chat preflight and dispatch in %s', async (env) => {
  vi.stubGlobal('PORTAL_DESKTOP_ENVIRONMENT', env);
  const { createLocalRequestHandler } = await import('../../desktop/main/app/protocol');
  const { ChatProxy } = await import('../../desktop/main/chat/proxy');
  const { HomeChat } = await import('../../desktop/main/home/chat');
  const { homeChatMethods } = await import('../../desktop/shared/home/onboarding');
  const request = vi.fn();
  const client = { sessionVersion: 1, request } as unknown as HomeClient;
  const chat = new HomeChat(
    client,
    vi.fn(),
    () => true,
    () => 'profile',
  );
  const handle = createLocalRequestHandler('', new ChatProxy(() => null, vi.fn()), {
    homeChat: () => chat,
  });
  expect(homeChatMethods['/api/history']).toBe('GET');
  expect(homeChatMethods['/api/chat/stream']).toBe('POST');
  expect(homeChatMethods['/api/stop']).toBe('POST');
  for (const [path, method] of Object.entries(homeChatMethods)) {
    const url = 'beings://chat/v1/me/heart/chat' + path;
    const message = new Request(url, {
      method,
      headers: { 'X-Home-Session': '1' },
      body: method === 'POST' ? JSON.stringify({ message: 'fixture' }) : undefined,
    });
    const expected = env === 'cn' ? 404 : 204;
    expect((await handle(new Request(url, { method: 'OPTIONS' }))).status).toBe(expected);
    expect((await handle(message)).status).toBe(expected);
    if (env === 'cn') expect((await chat.handle(message)).status).toBe(404);
  }
  expect(request).toHaveBeenCalledTimes(env === 'cn' ? 0 : Object.keys(homeChatMethods).length);
});

it('keeps CN onboarding available and starts Portal only after Home and Heart agree', async () => {
  build();
  const { HomeService } = await import('../../desktop/main/home/service');
  const { installHomeBeingConnection } = await import('../../desktop/main/home/being-connection');
  const { SettingsStore } = await import('../../desktop/main/app/settings');
  const { MutationQueue } = await import('../../desktop/main/app/mutations');
  const heart = { configured: true, origin: 'https://api.beings.global', heart_being_id: 'A_b9' };
  const first = { being_id: 'being', version: '1', requires_read: true };
  const responses: Record<string, unknown> = {
    '/v1/me': { user: { id: 'owner' }, being: { id: 'profile', being_id: 'being' } },
    '/v1/me/eligibility': { state: 'active', can_redeem: false },
    '/v1/me/onboarding': { status: 'linked', being_id: 'being' },
    '/v1/me/first-use': first,
    '/v1/me/heart': heart,
  };
  const client = {
    sessionVersion: 1,
    accountId: 'owner',
    authenticated: true,
    request: async (path: string) => responses[path],
    cancelRequests: vi.fn(),
    refreshBeingConnection: vi.fn(async () => {}),
  } as unknown as HomeClient;
  const directory = await mkdtemp(path.join(os.tmpdir(), 'cn-relay-'));
  const store = new SettingsStore(
    directory,
    {
      isEncryptionAvailable: () => true,
      encryptString: (text: string) => Buffer.from(text),
      decryptString: (bytes: Buffer) => bytes.toString(),
    },
    '/unused',
  );
  store.settings.workspace = directory;
  const home = new HomeService(
    client,
    { open: vi.fn(), close: vi.fn() },
    () => store.savedConnection,
    vi.fn(),
  );
  home.setAutomaticConnection(1, 'unavailable');
  // First-use letters are paused. A ready account still needs a verified Heart.
  expect((await home.refresh()).access?.stage).toBe('ready');
  first.requires_read = false;
  expect(await home.refresh()).toMatchObject({
    access: { stage: 'ready' },
    desktopAccess: 'locked',
    beingConnection: 'unavailable',
    chatBeingId: undefined,
  });
  const startPortal = vi.fn(async () => {});
  const stopPortal = vi.fn(async () => {});
  const endpoint = heart.origin + '/Shard-A/opaque.%7eRoute/';
  const relayEndpoint = 'wss://api.beings.global/A_b9/_relay';
  const credential = 'fixture+/%&=secret';
  const verify = vi.fn<typeof fetch>(async (url, options) => {
    expect(url).toBe(endpoint + 'api/status');
    expect(new Headers(options?.headers).get('X-Relay-Secret')).toBe(credential);
    return Response.json({ being_id: 'A_b9' });
  });
  const queue = new MutationQueue();
  installHomeBeingConnection(client, home, store, {
    startPortal,
    stopPortal,
    fetch: verify,
    exclusive: queue.run,
  });
  try {
    const binding = {
      status: 'ready',
      endpoint,
      heart_being_id: 'A_b9',
      auth_mode: 'relay_header',
      credential,
    };
    client.onBeingConnection!(binding, 1);
    await home.refresh();
    await queue.revision;
    expect(startPortal).toHaveBeenCalledOnce();
    expect(startPortal).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint,
        relayEndpoint,
        link: endpoint,
        token: '',
        relaySecret: credential,
      }),
    );
    expect(home.state).toMatchObject({
      desktopAccess: 'linked',
      chatBeingId: 'being',
      localPortalUnavailable: false,
      subagentModelsUnavailable: false,
    });
    await store.load();
    expect(store.savedConnection).toMatchObject({ being: 'A_b9', endpoint, relayEndpoint });
    responses['/v1/me/heart'] = { ...heart, endpoint, relay_endpoint: relayEndpoint };
    client.onBeingConnection!({ ...binding, relay_endpoint: relayEndpoint }, 1);
    await home.refresh();
    await queue.revision;
    expect(startPortal).toHaveBeenCalledOnce();
    responses['/v1/me/heart'] = { ...heart, heart_being_id: 'other' };
    expect(await home.refresh()).toMatchObject({
      desktopAccess: 'locked',
      beingConnection: 'unavailable',
      chatBeingId: undefined,
    });
    await queue.revision;
    expect(stopPortal).toHaveBeenCalledOnce();
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(['pre', 'dev'] as const)(
  'supports provisioned %s Portal without promoting the credential to a Loom link',
  async (env) => {
    vi.stubGlobal('PORTAL_DESKTOP_ENVIRONMENT', env);
    const { homeConnection, supportsHomePortal, supportsSkydive } =
      await import('../../desktop/main/chat/connection');
    const binding = {
      endpoint: 'https://echo.beings.town/A_b9/',
      heart_being_id: 'A_b9',
      auth_mode: 'relay_header',
      credential: 'fixture+header/only=',
    };
    const home = homeConnection(binding, 'owner')!;
    expect(home).toMatchObject({
      link: 'https://echo.beings.town/A_b9',
      token: '',
      relaySecret: binding.credential,
    });
    expect(supportsHomePortal(home)).toBe(true);
    expect(home.relayEndpoint).toBeUndefined();
    expect(
      homeConnection({ ...binding, relay_endpoint: 'wss://api.beings.global/A_b9/_relay' }, 'owner')
        ?.relayEndpoint,
    ).toBeUndefined();
    expect(supportsSkydive(home)).toBe(false);
    const { verifyBeingConnection } = await import('../../desktop/main/chat/ready');
    await verifyBeingConnection(home, async () => Response.json({ being_id: 'A_b9' }));
    const diagnostic = vi.fn();
    await expect(
      verifyBeingConnection(home, async () => new Response(null, { status: 403 }), diagnostic),
    ).rejects.toThrow();
    expect(diagnostic).toHaveBeenCalledWith(expect.objectContaining({ status: 403, failure: 'forbidden' }));
    expect(homeConnection({ ...binding, endpoint: 'https://echo.beings.town/group/Opaque/' }, 'owner')).toBeUndefined();
    await expect(
      verifyBeingConnection(home, async () =>
        Response.json({ being_id: 'a_b9', being_name: 'Other' }),
      ),
    ).rejects.toThrow();
    for (const endpoint of [
      'https://api.beings.global/A_b9/',
      'https://echo.beings.town:444/A_b9',
      'https://other.example/A_b9',
    ])
      expect(supportsHomePortal(homeConnection({ ...binding, endpoint }, 'owner'))).toBe(false);
    expect(supportsHomePortal({ ...home, relaySecret: '' })).toBe(false);
    expect(supportsHomePortal({ ...home, homeAccountId: undefined })).toBe(false);
  },
);

it('accepts only the CN instance directory and sends its credential only to Heart', async () => {
  build();
  const { homeConnection, supportsHomePortal, supportsSkydive, parseConnection } =
    await import('../../desktop/main/chat/connection');
  const { upstreamRequest, ChatProxy } = await import('../../desktop/main/chat/proxy');
  const endpoint = 'https://api.beings.global/A_b9/';
  const binding = {
    endpoint,
    heart_being_id: 'A_b9',
    auth_mode: 'relay_header',
    credential: 'fixture',
  };
  for (const change of [
    { endpoint: 'https://echo.beings.town/A_b9/' },
    { endpoint: 'https://api.meetbeing.cn/A_b9/' },
    { endpoint: endpoint.slice(0, -1) },
    { heart_being_id: '' },
    { heart_being_id: '../A_b9' },
    { auth_mode: 'loom_token' },
  ])
    expect(homeConnection({ ...binding, ...change }, 'owner')).toBeUndefined();
  const connection = homeConnection(binding, 'owner')!;
  expect(connection).toMatchObject({ endpoint, link: endpoint, token: '' });
  expect(supportsHomePortal(connection)).toBe(true);
  expect(connection.relayEndpoint).toBe('wss://api.beings.global/A_b9/_relay');
  expect(supportsSkydive(connection)).toBe(false);
  expect(supportsSkydive(parseConnection(endpoint + '?token=fixture-valid-loom-token'))).toBe(true);
  const opaque = 'https://api.beings.global/Zone.1/MiX%7e%E5%90%8D/';
  const routed = homeConnection({ ...binding, endpoint: opaque }, 'owner')!;
  expect(routed).toMatchObject({ endpoint: opaque, link: opaque, being: 'A_b9', relayEndpoint: connection.relayEndpoint });
  for (const [method, route] of [
    ['GET', 'health'],
    ['GET', 'api/status'],
    ['POST', 'api/chat/stream'],
    ['GET', 'api/stream/active'],
    ['GET', 'api/history?limit=30&after=12&history_epoch=epoch1'],
    ['POST', 'api/stop'],
  ]) {
    const request = upstreamRequest(new Request('beings://chat/' + route, { method }), routed);
    expect(request.url).toBe(opaque + route);
    expect(request.headers.get('X-Relay-Secret')).toBe('fixture');
    expect(request.headers.has('Authorization')).toBe(false);
  }
  const { verifyBeingConnection } = await import('../../desktop/main/chat/ready');
  await verifyBeingConnection(connection, async () => Response.json({ being_id: 'A_b9' }));
  const diagnostic = vi.fn();
  await expect(
    verifyBeingConnection(routed, async () => new Response(null, { status: 403 }), diagnostic),
  ).rejects.toThrow();
  expect(diagnostic).toHaveBeenCalledWith(expect.objectContaining({ status: 403, failure: 'credentials' }));
  await expect(
    verifyBeingConnection(connection, async () =>
      Response.json({ being_id: 'a_b9', name: 'Other' }),
    ),
  ).rejects.toThrow();
  const fetcher = vi.fn();
  const proxy = new ChatProxy(() => connection, fetcher);
  for (const route of ['attachments', 'attachment-messages', 'media-jobs/test', 'llm/config'])
    expect((await proxy.handle(new Request('beings://chat/api/' + route))).status).toBe(404);
  const query = new Request('beings://chat/api/being-service/v1/generations/gen_1', {
    headers: { 'X-Portal-Being-Endpoint': endpoint },
  });
  expect((await proxy.handle(query)).status).toBe(409);
  expect(fetcher).not.toHaveBeenCalled();
});

it('keeps the CN directory opaque and requires a separate, consistent Heart identity', async () => {
  build();
  const { homeConnection, supportsHomePortal } = await import('../../desktop/main/chat/connection');
  const { matchesHomeHeart } = await import('../../desktop/shared/home/api');
  const origin = 'https://api.beings.global';
  const endpoint = origin + '/RouTe/v2/Shard%2dOne/';
  const heart = { endpoint, heart_id: 'Ab_9', relay_endpoint: 'wss://api.beings.global/Ab_9/_relay' };
  const fields = { auth_mode: 'relay_header', credential: 'fixture' };
  const binding = { ...fields, heart };
  const cn = homeConnection(binding, 'owner')!;
  expect(cn).toMatchObject({ endpoint, being: heart.heart_id, relayEndpoint: heart.relay_endpoint });
  expect(supportsHomePortal(cn)).toBe(true);
  expect(homeConnection({ ...fields, endpoint }, 'owner')).toBeUndefined();
  expect(homeConnection({ ...binding, endpoint: endpoint.toLowerCase() }, 'owner')).toBeUndefined();
  expect(homeConnection({ ...binding, heart_being_id: 'ab_9' }, 'owner')).toBeUndefined();
  const status = { configured: true, origin, heart_being_id: heart.heart_id, endpoint };
  expect(matchesHomeHeart(cn, status)).toBe(true);
  expect(matchesHomeHeart(cn, { ...status, endpoint: endpoint.toLowerCase() })).toBe(false);
  for (const suffix of ['/', '/./', '/a/../', '/%2e%2e/', '/a//b/', '/%2F/', '/%5c/', '/%252f/', '/%00/', '/%ff/', '/%/', '/a/?token=fake/', '/a/#bad/', ':443/a/', '.example.org/a/', '@example.org/a/']) {
    const bad = origin + suffix;
    expect(homeConnection({ ...fields, endpoint: bad, heart_being_id: 'Ab_9' }, 'owner')).toBeUndefined();
    expect(supportsHomePortal({ ...cn, endpoint: bad })).toBe(false);
  }
});

it('binds CN Portal to the verified Heart instance for supplied and legacy relay addresses', async () => {
  build();
  const { homeConnection, supportsHomePortal } = await import('../../desktop/main/chat/connection');
  const { matchesHomeHeart } = await import('../../desktop/shared/home/api');
  const origin = 'https://api.beings.global';
  const relay_endpoint = 'wss://api.beings.global/A_b9/_relay';
  const binding = {
    endpoint: origin + '/A_b9/',
    heart_being_id: 'A_b9',
    auth_mode: 'relay_header',
    credential: 'fixture+/%&=secret',
  };
  const heart = { configured: true, origin, heart_being_id: 'A_b9', relay_endpoint };
  for (const fields of [{}, { relay_endpoint }, { heart }]) {
    const connection = homeConnection({ ...binding, ...fields }, 'owner')!;
    expect(connection.relayEndpoint).toBe(relay_endpoint);
    expect(supportsHomePortal(connection)).toBe(true);
    expect(matchesHomeHeart(connection, heart)).toBe(true);
    expect(matchesHomeHeart(connection, { ...heart, relay_endpoint: undefined })).toBe(true);
  }
  const connection = homeConnection(binding, 'owner')!;
  for (const invalid of [
    'wss://api.beings.global/_relay',
    'wss://api.beings.global/a_b9/_relay',
    'wss://echo.beings.town/A_b9/_relay',
    'ws://api.beings.global/A_b9/_relay',
    'wss://api.beings.global/other/../A_b9/_relay',
    relay_endpoint + '?token=untrusted',
    relay_endpoint + '#fragment',
    '',
  ]) {
    expect(homeConnection({ ...binding, relay_endpoint: invalid }, 'owner')).toBeUndefined();
    expect(homeConnection({ ...binding, heart, relay_endpoint: invalid }, 'owner')).toBeUndefined();
    expect(
      homeConnection({ ...binding, heart: { relay_endpoint: invalid } }, 'owner'),
    ).toBeUndefined();
    expect(matchesHomeHeart(connection, { ...heart, relay_endpoint: invalid })).toBe(false);
    expect(supportsHomePortal({ ...connection, relayEndpoint: invalid })).toBe(false);
  }
});

it('keeps bearer-authenticated Being Service requests on CN and preserves upstream errors', async () => {
  build();
  vi.stubEnv('PORTAL_ATTACHMENT_GATEWAY_URL', 'https://beings.town');
  const { parseConnection } = await import('../../desktop/main/chat/connection');
  const { ChatProxy } = await import('../../desktop/main/chat/proxy');
  const connection = parseConnection('https://api.beings.global/example/?token=fixture');
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response('busy', { status: 429 }));
  const proxy = new ChatProxy(() => connection, fetcher);
  const route = '/api/being-service/v1/generations/gen_1';
  const response = await proxy.handle(
    new Request('beings://chat' + route, {
      headers: { 'X-Portal-Being-Endpoint': connection.endpoint },
    }),
  );
  expect(fetcher).toHaveBeenCalledWith(
    'https://api.meetbeing.cn' + route,
    expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer fixture' }),
      redirect: 'error',
    }),
  );
  expect(response.status).toBe(429);
  expect(await response.text()).toBe('busy');
});

it('isolates Shanghai from PRE and the previous CN host, even for the same account', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'client-environments-'));
  const storage = {
    isEncryptionAvailable: () => true,
    encryptString: (value: string) => Buffer.from(value),
    decryptString: (value: Buffer) => value.toString(),
  };
  try {
    for (const [file, subject] of [
      ['home-session.json', 'pre'],
      ['home-session-cn.json', 'old-cn'],
      ['home-session-api.meetbeing.cn.json', 'cn'],
    ]) {
      const tokens = { subject, access: 'access', refresh: 'refresh', expires: Date.now() + 60000 };
      const credential = storage
        .encryptString(JSON.stringify({ version: 1, tokens }))
        .toString('base64');
      await writeFile(path.join(directory, file), JSON.stringify({ credential }));
    }
    const endpoint = 'https://example.org/being';
    const { historyCacheDatabaseName } =
      await import('../../desktop/renderer/chat/history/history-cache');
    for (const [suffix, profile, account, prefix] of [
      ['', 'portal-desktop-api.meetbeing.cn', 'cn', 'loom:cn:'],
      ['-rc.1', 'portal-desktop', 'pre', 'loom:'],
    ]) {
      build(suffix);
      const { clientUserData } = await import('../../desktop/main/app/profile');
      const { HomeClient } = await import('../../desktop/main/home/client');
      const { chatCacheScope } = await import('../../desktop/shared/chat/history');
      expect(clientUserData(directory)).toBe(path.join(directory, profile));
      const client = new HomeClient(directory, storage, async () => {});
      await client.load();
      expect(client.accountId).toBe(account);
      const scope = chatCacheScope(endpoint, { desktopAccess: 'linked', accountId: 'same' });
      expect(scope).toBe(prefix + 'same:' + encodeURIComponent(endpoint));
      expect(historyCacheDatabaseName(scope)).toBe('loom-history-' + encodeURIComponent(scope));
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
