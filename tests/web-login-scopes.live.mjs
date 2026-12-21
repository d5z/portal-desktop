// Run explicitly against DEV. Starts a login transaction without following the
// redirect or retaining cookies. Never print the authorization URL or state.
import assert from 'node:assert/strict';

const home = new URL('https://dev.beings.town/being-home/');
const portal = new URL('http://127.0.0.1:5174/');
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
const web = await read('portal/auth/login', {
  method: 'POST',
  headers: {
    Origin: portal.origin,
    'X-Being-Portal': portal.href,
    'Content-Type': 'application/json',
  },
  body: JSON.stringify({ return_to: portal.pathname }),
});
const auth = new URL(web.authorization_url);
assert.equal(auth.origin + auth.pathname, new URL('oidc/oauth2/auth', home).href);
assert.equal(auth.searchParams.get('redirect_uri'), new URL('auth/callback', portal).href);
assert.match(auth.searchParams.get('client_id'), /^being-portal-web-[\w-]+$/);
const requested = new Set(auth.searchParams.get('scope')?.split(/\s+/));
const missing = desktop.scope.split(/\s+/).filter((scope) => !requested.has(scope));
console.log('Web client', auth.searchParams.get('client_id'));
console.log('Desktop scopes missing from Web', missing.join(' '));
// Portal does not use an ID token. Compare resource access independently.
assert.deepEqual(
  missing.filter((scope) => scope.includes(':')),
  [],
  'Web resource scope mismatch',
);
