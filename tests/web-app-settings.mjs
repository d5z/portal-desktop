// Independent protocol tests with in-memory request/response substitutes.
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { Readable, Writable } from 'node:stream';
import { test } from 'node:test';
const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
    export * from './web/home';
    export {ConnectorCatalog} from './desktop/renderer/connectors/components/connector-catalog';
    export * from './web/portal';
    export * from './web/portal-server';
    export * from './web/app-routes';
  `,
  },
  external: ['react', 'react/*'],
  loader: { '.scss': 'empty', '.svg': 'text' },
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
const api = mod.exports;
const portal = { base: 'https://web.example/app/', home: 'https://home.example/dev/' };
const connection = api.portalConnection(
  portal,
  'user',
  { stage: 'ready', being: 'b', name: 'name' },
  () => {},
);
const signal = new AbortController().signal;
test('Portal app identity, pagination, search, installation and account isolation', async (t) => {
  let being_id = 'b';
  const routes = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, 'https://web.example');
    assert.equal(init.headers.get('X-Being-Expected-User'), 'user');
    assert.equal(init.headers.get('X-Being-Portal'), portal.base);
    assert.equal(init.credentials, 'same-origin');
    assert.equal(init.redirect, 'error');
    routes.push(url.pathname);
    if (url.pathname === '/app/api/v1/me')
      return Response.json({ user: { id: 'user' }, being: { being_id, id: 'profile' } });
    if (url.pathname.endsWith('/kit-installations'))
      return Response.json({ items: [{ id: 'installed' }] });
    assert.equal(url.searchParams.get('q'), '应用');
    const next = url.searchParams.has('after');
    return Response.json({
      items: [{ name: next ? 'second' : 'first', icon_url: next ? '/dev/b' : '/a' }],
      enabled: true,
      next_after: next ? null : 'more',
    });
  });
  assert.equal((await api.appIdentity(connection, signal)).being.id, 'profile');
  const page = await api.catalog(connection, signal, '应用');
  assert.deepEqual(
    page.kits.items.map((item) => item.icon_url),
    ['https://home.example/dev/a', 'https://home.example/dev/b'],
  );
  assert.deepEqual(
    page.kits.items.map((item) => item.name),
    ['first', 'second'],
  );
  assert.equal(page.installations[0].id, 'installed');
  assert.equal(
    api.installURL(connection, 'release'),
    'https://home.example/dev/#kit-connector/release',
  );
  being_id = 'unexpected';
  await assert.rejects(api.appIdentity(connection, signal));
  assert.ok(!routes.some((route) => route.endsWith('/heart')));
});
test('proxy only permits named resources, checks write origin and preserves PUT body', async (t) => {
  const handler = api.portalServer({ sites: [new URL(portal.base)], accountBase: portal.home });
  const path = 'api/v1/me/kit-installations/id-1/connector-tools';
  const body = '{"enabled":false}';
  const request = async (route, method, origin) => {
    const req = Readable.from([Buffer.from(body)]);
    Object.assign(req, {
      method,
      url: '/app/' + route,
      headers: {
        host: 'web.example',
        origin,
        'x-being-portal': portal.base,
        'x-being-expected-user': 'user',
        'content-type': 'application/json',
        'idempotency-key': 'operation-1',
      },
    });
    const res = new Writable({
      write(chunk, encoding, done) {
        done();
      },
    });
    res.setHeader = () => {};
    res.writeHead = (status) => {
      res.statusCode = status;
    };
    await handler(req, res, () => assert.fail());
    return res.statusCode;
  };
  const upstream = t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (init.method === 'POST') {
      assert.equal(url.href, portal.home + 'portal/api/v1/me/computer/ensure');
      assert.equal(init.headers.get('Idempotency-Key'), 'operation-1');
      return new Response(null, { status: 204 });
    }
    assert.equal(url.href, portal.home + 'portal/' + path);
    assert.equal(init.method, 'PUT');
    assert.equal(await new Response(init.body).text(), body);
    return new Response(null, { status: 204 });
  });
  assert.equal(await request(path, 'POST'), 405);
  assert.equal(await request(path, 'PUT'), 403);
  assert.equal(await request(path, 'PUT', 'https://unrelated.example'), 403);
  assert.equal(await request(path.replace('id-1', 'a%2Fb'), 'GET'), 404);
  assert.equal(await request('api/v1/me/files', 'PUT'), 405);
  assert.equal(await request('api/v1/me/files/other', 'GET'), 404);
  assert.equal(await request(path, 'PUT', 'https://web.example'), 204);
  assert.equal(await request('api/v1/me/computer/ensure', 'POST', 'https://web.example'), 204);
  assert.equal(await request('api/v1/me/computer/stop', 'GET'), 405);
  assert.equal(await request('api/v1/me/computer/remove', 'POST', 'https://web.example'), 404);
  assert.equal(upstream.mock.callCount(), 2);
});
test('shared app cards respect host capabilities and runtime filters', () => {
  const kit = (name, runtimes) => ({
    name,
    release_id: name,
    kit_id: name,
    runtimes,
    availability: 'listed',
    installation_ids: [],
  });
  const catalog = [
    kit('OnlyLocal', ['local']),
    kit('CloudKit', ['shared']),
    kit('HybridKit', ['cloud', 'local']),
  ];
  const render = (runtimeFilter, desktop = false) =>
    renderToStaticMarkup(
      createElement(api.ConnectorCatalog, {
        catalog,
        runtimeFilter,
        catalogEnabled: true,
        catalogQuery: '',
        localKits: [],
        installations: [],
        localKitsReady: desktop,
        ...(desktop ? { onInstallLocal: () => {} } : { localUnavailable: 'desktop-required' }),
      }),
    );
  const local = render('local');
  assert.match(local, /OnlyLocal/);
  assert.doesNotMatch(local, /CloudKit/);
  assert.match(local, /desktop-required[^>]*disabled/);
  const cloud = render('cloud');
  assert.match(cloud, /CloudKit/);
  assert.match(cloud, /HybridKit/);
  assert.doesNotMatch(cloud, /OnlyLocal|desktop-required|disabled/);
  assert.doesNotMatch(render('all', true), /desktop-required|disabled/);
});

for (const status of [404, 405, 401, 403]) {
  test('catalog fallback with HTTP ' + status, async (t) => {
    const cursors = [];
    t.mock.method(globalThis, 'fetch', async (url) => {
      if (url.pathname.endsWith('/kit-installations')) return new Response(null, { status: 404 });
      if (url.pathname.endsWith('/app-catalog')) return new Response(null, { status });
      assert.equal(url.pathname, '/app/api/v1/me/kit-catalog');
      assert.equal(url.searchParams.get('q'), '云端');
      cursors.push(url.searchParams.get('after'));
      return Response.json({
        items: [{ name: 'cloud' }],
        next_after: cursors.length === 1 ? 'more' : null,
      });
    });
    const pending = api.catalog(connection, signal, '云端');
    if (status === 401 || status === 403) {
      await assert.rejects(pending, { status });
      assert.deepEqual(cursors, []);
    } else {
      const page = await pending;
      assert.equal(page.installationsAvailable, false);
      assert.equal(page.kits.items.length, 2);
      assert.deepEqual(cursors, [null, 'more']);
    }
  });
}
test('Portal computer initialization, ownership and desktop ticket validation', async (t) => {
  const vm = { id: 'vm', being_profile_id: 'profile', status: 'running', generation: 1 };
  let status = 404,
    data = {};
  const ticket = {
    ticket: 'test',
    connect_url: '/dev/desktop/connect?ticket=test',
    expires_at: new Date(Date.now() + 60000).toISOString(),
  };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.headers.get('X-Being-Expected-User'), 'user');
    if (url.pathname.endsWith('/desktop-ticket')) {
      assert.equal(init.method, 'POST');
      return Response.json(ticket);
    }
    return Response.json(data, { status });
  });
  const read = () => api.computerStatus(connection, 'profile', signal);
  await assert.rejects(read, { status: 404 });
  data = { error: 'computer_not_initialized' };
  assert.equal((await read()).computer, null);
  status = 200;
  data = { ...vm, being_profile_id: 'another' };
  await assert.rejects(read);
  data = vm;
  const navigations = [];
  const tab = { location: { replace: (url) => navigations.push(url) } };
  const open = () => api.openComputer(connection, vm, signal, tab);
  await open();
  assert.deepEqual(navigations, [portal.home + 'desktop/connect?ticket=test']);
  data = { ...vm, generation: 2 };
  await assert.rejects(open);
  data = vm;
  ticket.expires_at = '2000-01-01';
  await assert.rejects(open);
  ticket.expires_at = new Date(Date.now() + 60000).toISOString();
  ticket.connect_url = 'https://other.example/dev/desktop/connect?ticket=test';
  await assert.rejects(open);
  assert.equal(navigations.length, 1);
});
