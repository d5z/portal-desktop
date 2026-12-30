import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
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
      '/v1/me/heart/chat/api/history',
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

it('accepts only the CN instance directory and sends its credential only to Heart', async () => {
  build();
  const { homeConnection, supportsSkydive, parseConnection } =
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
    { endpoint: endpoint.slice(0, -1) },
    { heart_being_id: 'a_b9' },
    { auth_mode: 'loom_token' },
  ])
    expect(homeConnection({ ...binding, ...change }, 'owner')).toBeUndefined();
  const connection = homeConnection(binding, 'owner')!;
  expect(connection).toMatchObject({ endpoint, link: endpoint, token: '' });
  expect(supportsSkydive(connection)).toBe(false);
  expect(supportsSkydive(parseConnection(endpoint + '?token=fixture-valid-loom-token'))).toBe(true);
  const request = upstreamRequest(new Request('beings://chat/api/history?limit=30'), connection);
  expect(request.url).toBe(endpoint + 'api/history?limit=30');
  expect(request.headers.get('X-Relay-Secret')).toBe('fixture');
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
