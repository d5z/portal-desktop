import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { afterEach, it, expect, vi } from 'vitest';
import { webCloudData } from '../web/cloud-data';
import { parseDeployment } from '../web/deployment';
import { login, portalConnection, portalRequest } from '../web/portal';
import { createFeishuClient } from '../web/feishu';
import { feishuBotPath, type FeishuAction } from '../desktop/shared/home/feishu';

const settings = {
  mode: 'static',
  apiBase: '',
  portalBase: 'https://www.example.test/work/',
  homeApi: 'https://api.example.test/home/',
  issuer: 'https://identity.example.test/oidc/',
  clientId: 'web-test',
  accountBase: 'https://account.example.test/',
};
const parse = (data: unknown) => parseDeployment(data, 'https://www.example.test').portal!;
const portal = parse(settings);
afterEach(() => vi.unstubAllGlobals());
it('keeps the CN site, account, API and issuer together on the Shanghai deployment', () => {
  const env = parseEnv(readFileSync('deploy/web-cn.env', 'utf8'));
  const cn = {
    mode: 'static',
    environment: env.WEB_DEPLOY_ENV,
    apiBase: env.WEB_STATIC_API_BASE,
    portalBase: env.PORTAL_WEB_PUBLIC_URL,
    homeApi: env.WEB_HOME_API_URL,
    accountBase: env.BEING_HOME_BASE_URL,
    issuer: env.WEB_OAUTH_ISSUER,
    clientId: env.PORTAL_WEB_CLIENT_ID,
  };
  expect(parseDeployment(cn, 'https://www.meetbeing.cn')).toMatchObject({
    environment: 'cn',
    townOrigin: null,
    portal: {
      base: 'https://www.meetbeing.cn/being-web/',
      api: 'https://api.meetbeing.cn/',
      home: 'https://account.meetbeing.cn/',
      issuer: 'https://api.meetbeing.cn/oidc/',
      clientId: 'being-web-cn',
    },
  });
  for (const key of ['portalBase', 'homeApi', 'accountBase', 'issuer'] as const) {
    const mixed = { ...cn, [key]: cn[key]!.replace('meetbeing.cn', 'meetbeing.com') };
    expect(() => parseDeployment(mixed, new URL(mixed.portalBase!).origin)).toThrow();
  }
});
it('checks the cloud preview again before writing and stores only the accepted receipt', async () => {
  const connection = portalConnection(
    portal,
    'user',
    { stage: 'ready', being: 'b', name: 'name', version: '1', readAt: null },
    vi.fn(),
  );
  const source = webCloudData(connection);
  const signal = AbortSignal.timeout(3000);
  const action = 'close_filesystem';
  const lifecycle = {
    revision: crypto.randomUUID(),
    computer: 'enabled',
    filesystem: 'enabled',
    allowed_actions: [action],
    impacts: [
      { action, will_close: ['computer'], will_erase: ['work'], will_keep: [], irreversible: true },
    ],
  };
  const me = { user: { id: 'user' }, being: { id: 'profile', being_id: 'b' }, lifecycle };
  const receipt = {
    action,
    id: crypto.randomUUID(),
    phase: 'drain',
    status: 'pending',
    error_code: null,
  };
  const setItem = vi.fn();
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem });
  const writes: RequestInit[] = [];
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    if (init.method === 'GET') return Response.json(me);
    writes.push(init);
    expect(url.href).toBe(settings.homeApi + 'v1/me/filesystem/close');
    return Response.json({ ...receipt, extra: 'ignored' }, { status: 202 });
  });
  const { contextVersion } = await source.refresh(signal);
  const submit = (revision: string) =>
    source.submit(
      contextVersion!,
      action,
      { revision, confirmed: true, current_password: 'test' },
      signal,
    );
  await expect(submit(crypto.randomUUID())).rejects.toMatchObject({ code: 'stale_revision' });
  me.being.id = 'another-profile';
  await expect(submit(lifecycle.revision)).rejects.toMatchObject({ code: 'home_session_changed' });
  expect(writes).toHaveLength(0);
  me.being.id = 'profile';
  await submit(lifecycle.revision);
  expect(writes).toHaveLength(1);
  expect(writes[0].method).toBe('POST');
  const headers = new Headers(writes[0].headers);
  expect(headers.get('X-Being-Expected-User')).toBe('user');
  expect(headers.has('Idempotency-Key')).toBe(true);
  expect(JSON.parse(setItem.mock.calls[0][1])).toEqual(receipt);
});

it('requires complete configuration and the registered site origin', () => {
  expect(portal.home).toBe(settings.accountBase);
  for (const key of ['homeApi', 'issuer', 'clientId', 'accountBase', 'portalBase']) {
    expect(() => parse({ ...settings, [key]: undefined })).toThrow();
  }
  expect(() => parse({ ...settings, portalBase: 'https://other.example.test/' })).toThrow();
});
it('pins the issuer, callback and client before navigating', async () => {
  const assign = vi.fn();
  vi.stubGlobal('location', { href: settings.portalBase, assign });
  const url = new URL('oauth2/auth', settings.issuer);
  url.search = new URLSearchParams({
    client_id: settings.clientId,
    redirect_uri: settings.homeApi + 'auth/session/callback',
    response_type: 'code',
    code_challenge_method: 'S256',
    code_challenge: 'challenge',
    state: 'state',
  }).toString();
  const fetch = vi.fn(async () => Response.json({ authorization_url: url.href }));
  vi.stubGlobal('fetch', fetch);
  const signal = AbortSignal.timeout(3000);
  await login(portal, signal);
  expect(assign).toHaveBeenCalledWith(url.href);
  for (const key of ['client_id', 'redirect_uri']) {
    url.searchParams.append(key, 'bad');
    await expect(login(portal, signal)).rejects.toThrow();
    url.searchParams.delete(key, 'bad');
  }
  url.host = 'other.example.test';
  await expect(login(portal, signal)).rejects.toThrow();
  expect(assign).toHaveBeenCalledTimes(1);
});
it('reports Feishu creation failures without a password prompt or a replay', async () => {
  const events = vi.fn();
  const error = 'reauthentication_required';
  const signal = AbortSignal.timeout(3000);
  const connection = {
    portalAccount: { portal, user: 'user' },
    endpoint: 'being',
    beingId: 'b',
    name: 'name',
    api: '',
    token: '',
    relaySecret: '',
  };
  const { resources } = createFeishuClient(connection, 'user', 'profile', 1, signal);
  const context = await resources.context();
  let rejectIdentity = false;
  const writes: FeishuAction[] = [];
  vi.stubGlobal('window', { dispatchEvent: events });
  vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
    if (url.pathname.endsWith('/v1/me') && !rejectIdentity)
      return Response.json({ user: { id: 'user' }, being: { being_id: 'b', id: 'profile' } });
    if (url.pathname.endsWith(feishuBotPath) && init.method === 'GET')
      return Response.json({ state: 'not_connected', being_id: 'bot' });
    if (init.method === 'PUT') writes.push(JSON.parse(String(init.body)).action);
    return Response.json({ error }, { status: 403 });
  });
  await resources.request(context, feishuBotPath);
  const write = (action: FeishuAction) =>
    resources.request(context, feishuBotPath, 'PUT', { expected_being_id: 'bot', action });
  const registration = { registration_id: '00000000-0000-4000-8000-000000000001' };
  const actions: FeishuAction[] = ['begin', { reopen: registration }, { cancel: registration }];
  for (const action of actions)
    await expect(write(action)).rejects.toMatchObject({ status: 403, code: error });
  expect(writes).toEqual(actions);
  rejectIdentity = true;
  for (const action of actions)
    await expect(write(action)).rejects.toMatchObject({ status: 403, code: error });
  expect(writes).toEqual(actions);
  expect(events).not.toHaveBeenCalled();
  rejectIdentity = false;
  await expect(write('unlink')).rejects.toMatchObject({ status: 403, code: error });
  expect(events).toHaveBeenCalledTimes(1);
  expect(events).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'being-reauthenticate', detail: { portal, user: 'user' } }),
  );
});

it('uses one client for session, API, models and streaming without replaying a sensitive write', async () => {
  const requests: { url: string; init: RequestInit }[] = [];
  const events = vi.fn();
  vi.stubGlobal('window', { dispatchEvent: events });
  vi.stubGlobal('fetch', async (input: URL | string, init: RequestInit) => {
    requests.push({ url: String(input), init });
    return init.method === 'PATCH'
      ? Response.json({ error: 'reauthentication_required' }, { status: 403 })
      : Response.json({ user: { id: 'user' }, being: { being_id: 'b' } });
  });
  const signal = AbortSignal.timeout(3000);
  await portalRequest(portal, '/auth/session', signal);
  const connection = portalConnection(
    portal,
    'user',
    { stage: 'ready', being: 'b', name: 'name', version: '1', readAt: null },
    vi.fn(),
  );
  const api = settings.homeApi + 'v1/me/heart/chat/api/';
  expect(connection.api).toBe(settings.homeApi + 'v1/me/heart/chat');
  await connection.portalFetch!(api + 'history?limit=20', {});
  await connection.portalFetch!(api + 'stream/active?after=3', {});
  await connection.portalFetch!(api + 'stop', { method: 'POST' });
  await connection.portalFetch!(api + 'llm/routes', {});
  await connection.portalFetch!(api + 'llm/models?route=demo', {});
  await connection.portalFetch!(api + 'llm/config', {});
  await connection.portalFetch!(api + 'llm/keys', { method: 'POST', body: '{}' });
  for (const url of [api + 'chat', 'https://echo.beings.town/b/api/chat/stream']) {
    expect((await connection.portalFetch!(url, { method: 'POST' })).status).toBe(404);
  }
  await connection.portalFetch!(api + 'status', { method: 'GET' });
  expect((await connection.portalFetch!(api + 'status', { method: 'POST' })).status).toBe(404);
  await connection.portalFetch!(api + 'chat/stream', { method: 'POST', body: '{}' });
  await connection.portalFetch!(api + 'llm/config', { method: 'PATCH', body: '{}' });
  expect(requests.map((r) => r.url)).toEqual([
    settings.homeApi + 'auth/session',
    api + 'history?limit=20',
    api + 'stream/active?after=3',
    api + 'stop',
    api + 'llm/routes',
    api + 'llm/models?route=demo',
    api + 'llm/config',
    settings.homeApi + 'v1/me',
    api + 'llm/keys',
    api + 'status',
    api + 'chat/stream',
    settings.homeApi + 'v1/me',
    api + 'llm/config',
  ]);
  expect(events).toHaveBeenCalledTimes(1);
  for (const { url, init } of requests) {
    const h = new Headers(init.headers);
    expect(init.credentials).toBe('include');
    expect(h.get('x-being-web-client')).toBe(settings.clientId);
    expect(h.has('authorization') || h.has('x-being-portal')).toBe(false);
    if (!url.endsWith('/session')) expect(h.get('x-being-expected-user')).toBe('user');
  }
});

it('binds logout to the active user and keeps native credentials out of Web', async () => {
  const send = vi.fn(async (_url: URL, _init: RequestInit) => new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', send);
  const signal = AbortSignal.timeout(3000);
  await portalRequest(portal, '/auth/session/logout', signal, 'user', {});
  const [url, init] = send.mock.calls[0];
  expect(url.href).toBe(settings.homeApi + 'auth/session/logout');
  expect(init.method).toBe('POST');
  expect(init.credentials).toBe('include');
  expect(new Headers(init.headers).get('X-Being-Expected-User')).toBe('user');
  await expect(
    portalRequest(portal, '/v1/me/computer/desktop-ticket', signal, 'user', {}),
  ).rejects.toThrow('Native credential unavailable');
  await expect(portalRequest(portal, '/v1/me', signal)).rejects.toThrow('Expected user');
  for (const path of ['/portal/api/v1/me', '/portal/auth/session', '/v1/me/../me']) {
    await expect(portalRequest(portal, path, signal, 'user')).rejects.toThrow('Invalid Home route');
  }
  expect(send).toHaveBeenCalledTimes(1);
});
