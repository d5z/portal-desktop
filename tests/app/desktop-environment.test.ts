import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { HomeClient } from '../../desktop/main/home/client';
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
    const { ENVIRONMENT, GATEWAY_ORIGIN, TOWN_ENABLED } =
      await import('../../desktop/shared/environment');
    const { HOME_ACCOUNT_URL } = await import('../../desktop/shared/home/api');
    const { homeURL, HOME_LOGIN_RESULT } = await import('../../desktop/main/home/protocol');
    const { connectorInstallReply, connectorReplyText } =
      await import('../../desktop/shared/chat/connectors');
    expect(ENVIRONMENT).toBe(env);
    expect(TOWN_ENABLED).toBe(env === 'pre');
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
  const connection = parseConnection(`${HEART_ORIGIN}/A_${env}/?token=fixture-${env}&secret=relay`);
  const upstream = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ object: 'list', data: [{ id: 'test-model' }] }))
    .mockResolvedValueOnce(new Response('data: {"choices":[{"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'));
  const network = new SubagentModelNetwork(() => 'beings://desktop/', String, upstream, () => connection);
  expect(await network.workModelIds()).toEqual(['test-model']);
  await probeSubagentModel({ ...gatewayModel(connection, 'medium', 'test-model'), self_hosted: true }, upstream);
  const base = `https://101.132.86.87/llm/A_${env}/v1`;
  for (const [method, path] of [['GET', '/models'], ['POST', '/chat/completions']]) {
    expect(upstream).toHaveBeenCalledWith(base + path, expect.objectContaining({
      method, redirect: 'error',
      headers: expect.objectContaining({ authorization: `Bearer fixture-${env}`, 'X-Env': expected }),
    }));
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

it('keeps CN onboarding available and requires a verified direct connection for chat', async () => {
  build();
  const { HomeService } = await import('../../desktop/main/home/service');
  const { homeConnection } = await import('../../desktop/main/chat/connection');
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
  let connection: ReturnType<typeof homeConnection>;
  const home = new HomeService(
    client,
    { open: vi.fn(), close: vi.fn() },
    () => connection ?? null,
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
  connection = homeConnection(
    {
      ...heart,
      endpoint: heart.origin + '/A_b9/',
      auth_mode: 'relay_header',
      credential: 'fixture',
    },
    'owner',
  );
  home.setAutomaticConnection(1, 'ready', true, true);
  expect(await home.refresh()).toMatchObject({ desktopAccess: 'linked', chatBeingId: 'being' });
  heart.heart_being_id = 'other';
  expect(await home.refresh()).toMatchObject({
    desktopAccess: 'locked',
    beingConnection: 'unavailable',
    chatBeingId: undefined,
  });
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
    expect(supportsSkydive(home)).toBe(false);
    const { verifyBeingConnection } = await import('../../desktop/main/chat/ready');
    await verifyBeingConnection(home, async () => Response.json({ being_id: 'A_b9' }));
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
    { heart_being_id: 'a_b9' },
    { auth_mode: 'loom_token' },
  ])
    expect(homeConnection({ ...binding, ...change }, 'owner')).toBeUndefined();
  const connection = homeConnection(binding, 'owner')!;
  expect(connection).toMatchObject({ endpoint, link: endpoint, token: '' });
  expect(supportsHomePortal(connection)).toBe(false);
  expect(supportsSkydive(connection)).toBe(false);
  expect(supportsSkydive(parseConnection(endpoint + '?token=fixture-valid-loom-token'))).toBe(true);
  for (const [method, route] of [
    ['GET', 'api/status'],
    ['POST', 'api/chat/stream'],
    ['GET', 'api/stream/active'],
    ['GET', 'api/history?limit=30&after=12&history_epoch=epoch1'],
    ['POST', 'api/stop'],
  ]) {
    const request = upstreamRequest(new Request('beings://chat/' + route, { method }), connection);
    expect(request.url).toBe(endpoint + route);
    expect(request.headers.get('X-Relay-Secret')).toBe('fixture');
    expect(request.headers.has('Authorization')).toBe(false);
  }
  const { verifyBeingConnection } = await import('../../desktop/main/chat/ready');
  await verifyBeingConnection(connection, async () => Response.json({ being_id: 'A_b9' }));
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
