// Run explicitly against DEV. Starts a login transaction without following the
// redirect or retaining cookies. Never print the authorization URL or state.
import assert from 'node:assert/strict';

const home = new URL(process.env.WEB_HOME_API_URL);
const portal = new URL(process.env.PORTAL_WEB_PUBLIC_URL);
const issuer = new URL(process.env.WEB_OAUTH_ISSUER);
const clientId = process.env.PORTAL_WEB_CLIENT_ID;
assert.ok(clientId);
async function read(path, init) {
  const response = await fetch(new URL(path, home), {
    ...init,
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 200, path + ' returned ' + response.status);
  return response.json();
}
const desktop = await read('native/client-config/being-desktop');
const web = await read('auth/session/login', {
  method: 'POST',
  headers: {
    Origin: portal.origin,
    'X-Being-Web-Client': clientId,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ return_to: portal.pathname }),
});
const auth = new URL(web.authorization_url);
assert.equal(auth.origin + auth.pathname, new URL('oauth2/auth', issuer).href);
assert.equal(auth.searchParams.get('redirect_uri'), new URL('auth/session/callback', home).href);
assert.equal(auth.searchParams.get('client_id'), clientId);
const requested = new Set(auth.searchParams.get('scope')?.split(/\s+/));
const missing = desktop.scope.split(/\s+/).filter((scope) => !requested.has(scope));
console.log('Web client', auth.searchParams.get('client_id'));
console.log('Desktop scopes missing from Web', missing.join(' '));
// Web uses read-only preview and an explicit handoff, not Desktop command execution.
const required = [
  'being:read',
  'being:write',
  'account:write',
  'files:read',
  'files:write',
  'computer:read',
  'computer:write',
  'computer:connect',
  'offline_access',
];
assert.deepEqual(
  required.filter((scope) => !requested.has(scope)),
  [],
  'Missing Web permissions',
);
assert.deepEqual(
  missing.filter((scope) => scope.includes(':') && scope !== 'computer:exec'),
  [],
);
