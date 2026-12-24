// Inspect the anonymous authorization redirect without opening the login form,
// retaining cookies or printing authorization parameters.
import assert from 'node:assert/strict';

const site = new URL(process.env.PORTAL_WEB_PUBLIC_URL);
const home = new URL(process.env.WEB_HOME_API_URL);
const issuer = new URL(process.env.WEB_OAUTH_ISSUER);
const clientId = process.env.PORTAL_WEB_CLIENT_ID;
assert.ok(clientId);
const origin = site.origin;
const checkCors = (response) => {
  if (origin === home.origin) return;
  assert.equal(response.headers.get('access-control-allow-origin'), origin);
  assert.equal(response.headers.get('access-control-allow-credentials'), 'true');
};
for (const [path, method] of [
  ['session', 'GET'],
  ['login', 'POST'],
]) {
  const url = new URL(path === 'session' ? 'auth/session' : 'auth/session/login', home);
  const headers = { 'x-being-web-client': clientId };
  if (method === 'POST') headers['content-type'] = 'application/json';
  const request = (init) =>
    fetch(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(10000) });
  try {
    if (origin !== home.origin) {
      const preflight = await request({
        method: 'OPTIONS',
        headers: {
          origin,
          'access-control-request-method': method,
          'access-control-request-headers': Object.keys(headers).sort().join(','),
        },
      });
      console.log('OPTIONS', url.pathname, preflight.status);
      assert.ok(preflight.ok, 'preflight failed');
      checkCors(preflight);
      const allowed = preflight.headers
        .get('access-control-allow-headers')
        ?.toLowerCase()
        .split(/\s*,\s*/);
      for (const key of Object.keys(headers)) assert.ok(allowed?.includes(key), 'missing ' + key);
    }
    const response = await request({
      method,
      headers: { origin, ...headers },
      body: method === 'POST' ? JSON.stringify({ return_to: site.pathname }) : undefined,
    });
    console.log(method, url.pathname, response.status);
    checkCors(response);
    if (path === 'session') assert.equal(response.status, 401);
    else {
      assert.equal(response.status, 200);
      const auth = new URL((await response.json()).authorization_url);
      assert.equal(auth.origin + auth.pathname, new URL('oauth2/auth', issuer).href);
      assert.ok(
        auth.searchParams.get('redirect_uri') === new URL('auth/session/callback', home).href,
      );
      assert.equal(auth.searchParams.get('client_id'), clientId);
      assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
      const redirect = await fetch(auth, { redirect: 'manual', signal: AbortSignal.timeout(10000) });
      const location = redirect.headers.get('location');
      assert.ok([302, 303].includes(redirect.status) && location, 'Missing login redirect');
      const page = new URL(location, auth);
      const expected = new URL('auth/login', process.env.BEING_HOME_BASE_URL);
      assert.ok(page.origin + page.pathname === expected.href, 'Unexpected login page');
      assert.ok(page.searchParams.get('login_challenge'), 'Missing login challenge');
      console.log('Login page', expected.href);
    }
  } catch (error) {
    console.error(path, error instanceof assert.AssertionError ? error.message : error.name);
    process.exitCode = 1;
  }
}
