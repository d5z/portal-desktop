// Run independently with node tests/portal-login.mjs. No real credentials or Home service.
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const { outputFiles } = await build({
  stdin: {
    contents: `
export * from './web/portal';
export * from './web/portal-server';
export * from './desktop/shared/home/onboarding';
export {HomeService} from './desktop/main/home/service';
`,
    resolveDir: process.cwd(),
  },
  platform: 'node',
  bundle: true,
  write: false,
  format: 'cjs',
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', outputFiles[0].text)(
  mod,
  mod.exports,
  createRequire(import.meta.url),
);
const {
  HomeService,
  invitation,
  checkRead,
  letterContent,
  portalServer,
  webSettings,
  inspectPortal,
  returnPath,
  portalConnection,
  login,
} = mod.exports;
const sites = portalServer(
  webSettings(true, { PORTAL_WEB_ADDITIONAL_URLS: 'https://portal-dev.example.com/app/' }),
);
async function siteConfig(host) {
  let status, value;
  await sites(
    {
      url: '/app/web-config.json',
      headers: { host, 'x-forwarded-host': 'portal-dev.example.com' },
    },
    {
      writeHead(code) {
        status = code;
      },
      end(text) {
        value = text;
      },
    },
    () => assert.fail('unexpected route'),
  );
  return [status, value && JSON.parse(value).portalBase];
}
assert.deepEqual(await siteConfig('portal-dev.example.com'), [
  200,
  'https://portal-dev.example.com/app/',
]);
assert.deepEqual(await siteConfig('unregistered.example.com'), [404, undefined]);
const defaults = webSettings(true, {});
assert.deepEqual(defaults, webSettings(true, {}, true));
assert.equal(defaults.port, 5174);
assert.equal(defaults.host, '127.0.0.1');
assert.equal(defaults.accountBase, 'https://dev.beings.town/being-home/');
assert.equal(defaults.clientId, 'being-portal-web-dev');
assert.equal(
  new URL('auth/callback', defaults.portalBase).href,
  'http://127.0.0.1:5174/auth/callback',
);
assert.equal(webSettings(true, { PORT: '8080' }).portalBase, 'http://127.0.0.1:8080/');
assert.equal(webSettings(true, { PORTAL_WEB_PUBLIC_URL: 'http://127.0.0.1:8080/' }).port, 8080);
assert.equal(webSettings(false, {}).port, 4174);
assert.equal(portalServer(webSettings(false, {})), undefined);
assert.throws(() => webSettings(true, { PORT: 'bad' }));
assert.equal(invitation(' abc234 '), 'ABC234');
for (const bad of ['ABCDEF', '123456', 'ZZZZ01', 'O23456']) assert.equal(invitation(bad), '');
const first = { being_id: 'being', version: '1', requires_read: true, completed_at: '2020-02-02' };
assert.throws(() => checkRead(first, 'being', '1'));
assert.throws(() => letterContent({ ...first, en: 'hello', zh_cn: '你好' }, 'being', '2'));
const read = { ...first, read_at: new Date().toISOString() };
checkRead(read, 'being', '1');
const data = {
  '/v1/me': {
    user: { id: 'owner' },
    being: { id: 'profile', being_id: 'being', display_name: 'Being' },
  },
  '/v1/me/eligibility': { state: 'active', can_redeem: false },
  '/v1/me/onboarding': { status: 'linked', being_id: 'being' },
  '/v1/me/first-use': first,
  '/v1/me/heart': { configured: true, heart_being_id: 'other-id', origin: 'https://example.com' },
};
const calls = [];
const home = new HomeService(
  {
    authenticated: true,
    accountId: 'owner',
    sessionVersion: 1,
    cancelRequests() {},
    async request(path) {
      calls.push(path);
      return data[path];
    },
  },
  { close() {} },
  () => null,
  () => {},
);
assert.equal((await home.refresh()).desktopAccess, 'locked');
assert(!calls.includes('/v1/me/heart'));
data['/v1/me/first-use'] = read;
assert.equal((await home.refresh()).desktopAccess, 'home');
data['/v1/me/eligibility'].state = 'paused';
assert.equal((await home.refresh()).desktopAccess, 'locked');
data['/v1/me/eligibility'].state = 'active';
data['/v1/me/onboarding'].being_id = 'wrong';
assert.equal((await home.refresh()).access.stage, 'error');
data['/v1/me/onboarding'].being_id = 'being';
data['/v1/me/first-use'] = { ...first, requires_read: false };
const upstream = createServer(async (req, res) => {
  const path = req.url.replace(/^\/being-home\/portal\//, '');
  assert.equal(req.headers['x-being-portal'], portal.base);
  if (path.startsWith('auth/callback')) {
    assert.equal(path, 'auth/callback?code=test&state=demo');
    res.writeHead(303, { Location: '/done', 'Set-Cookie': ['one=1; HttpOnly', 'two=2; HttpOnly'] });
    res.end();
    return;
  }
  assert.equal(req.headers.authorization, undefined);
  const json = (value) => res.end(JSON.stringify(value));
  if (path === 'auth/session')
    return json({ authenticated: true, user_id: 'owner', expires_at: '2099-01-01T00:00:00Z' });
  if (path === 'auth/login') {
    let body = '';
    for await (const chunk of req) body += chunk;
    assert.deepEqual(JSON.parse(body), {
      return_to: new URL(portal.base).pathname + '?tab=chat#chat/welcome',
    });
    const url = new URL('oidc/oauth2/auth', portal.home);
    url.search = new URLSearchParams({
      client_id: 'being-portal-web-local',
      state: 'demo',
      code_challenge: 'demo',
      code_challenge_method: 'S256',
      response_type: 'code',
      redirect_uri: portal.base + 'auth/callback',
    });
    return json({ authorization_url: url.href });
  }
  if (req.headers['x-being-expected-user'] !== 'owner') {
    res.writeHead(409);
    return json({ error: 'session_user_changed' });
  }
  if (path.endsWith('/api/chat/stream')) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write('data: hello\n\n');
    setTimeout(() => res.end('data: end\n\n'), 50);
    return;
  }
  return json(data[path.slice(3)]);
});
async function start(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port + '/';
}
const accountBase = (await start(upstream)) + 'being-home/';
let portal;
const original = globalThis.fetch;
try {
  for (const prefix of ['', 'app/']) {
    let handler;
    const proxy = createServer((req, res) =>
      handler(req, res, () => {
        res.writeHead(404);
        res.end();
      }),
    );
    try {
      const base = (await start(proxy)) + prefix;
      portal = { base, home: accountBase };
      handler = portalServer(
        webSettings(false, {
          PORTAL_WEB_PUBLIC_URL: new URL('/', base).href,
          PORTAL_WEB_ADDITIONAL_URLS:
            new URL('/app/', base).href + ',https://portal-dev.example.com/app/',
          BEING_HOME_BASE_URL: accountBase,
        }),
      );
      globalThis.fetch = (url, init = {}) => {
        const headers = new Headers(init.headers);
        if (init.method === 'POST') headers.set('Origin', new URL(base).origin);
        return original(url, { ...init, headers });
      };
      for (const bad of [
        '//other.com',
        'https://other.com',
        'auth/login',
        'api/v1/me',
        '../outside',
        '%2e%2e/',
      ])
        assert.equal(returnPath(portal, bad), '/' + prefix);
      const config = await (await fetch(base + 'web-config.json')).json();
      assert.equal(config.portalBase, base);
      const spoof = { 'X-Being-Portal': 'https://portal-dev.example.com/app/' };
      assert.equal((await fetch(base + 'auth/session', { headers: spoof })).status, 403);
      assert.equal(
        (await fetch(base + 'auth/callback', { headers: spoof, redirect: 'manual' })).status,
        403,
      );
      const callback = await fetch(base + 'auth/callback?code=test&state=demo', {
        redirect: 'manual',
      });
      assert.equal(callback.status, 303);
      assert.equal(callback.headers.getSetCookie().length, 2);
      assert.equal((await fetch(base + 'api/v1/me')).status, 403);
      assert.equal((await fetch(base + 'api/v1/me/unknown')).status, 404);
      const signal = AbortSignal.timeout(5000);
      let assigned;
      globalThis.location = {
        href: base + '?tab=chat&token=remove#chat/welcome',
        assign: (url) => (assigned = url),
      };
      await login(portal, signal);
      assert(assigned.startsWith(accountBase + 'oidc/'));
      const session = await inspectPortal(portal, signal);
      assert.equal(session.access.stage, 'ready');
      let changed = false;
      const c = portalConnection(portal, session.user, session.access, () => (changed = true));
      const res = await c.portalFetch(c.api + '/api/chat/stream', {
        method: 'POST',
        body: '{"message":"test"}',
        signal,
      });
      assert.match(await res.text(), /hello[\s\S]*end/);
      const stale = portalConnection(portal, 'old', session.access, () => (changed = true));
      assert.equal((await stale.portalFetch(stale.api + '/api/history', { signal })).status, 409);
      assert(changed);
    } finally {
      proxy.close();
      proxy.closeAllConnections();
    }
  }
} finally {
  upstream.close();
  upstream.closeAllConnections();
  globalThis.fetch = original;
}
console.log(
  'PASS native access, first use, invitation, Portal root/subpath, callback, account guard, SSE',
);
