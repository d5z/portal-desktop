// Independent protocol tests with in-memory request/response substitutes.
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { test } from 'node:test';
const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
    export * from './web/home';
    export {createFeishuClient} from './web/feishu';
    export {ConnectorCatalog} from './desktop/renderer/connectors/components/connector-catalog';
    export * from './web/portal';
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
const portal = {
  base: 'https://web.example/app/',
  home: 'https://home.example/dev/',
  api: 'https://api.example/dev/',
  clientId: 'web-test',
};
const connection = api.portalConnection(
  portal,
  'user',
  { stage: 'ready', being: 'b', name: 'name' },
  'b',
  () => {},
);
const signal = new AbortController().signal;
test('Portal app identity, pagination, search, installation and account isolation', async (t) => {
  let being_id = 'b';
  const routes = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.origin, 'https://api.example');
    assert.equal(init.headers.get('X-Being-Expected-User'), 'user');
    assert.equal(init.headers.get('X-Being-Web-Client'), portal.clientId);
    assert.equal(init.credentials, 'include');
    assert.equal(init.redirect, 'error');
    routes.push(url.pathname);
    if (url.pathname === '/dev/v1/me')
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
    ['https://api.example/dev/a', 'https://api.example/dev/b'],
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
test('Feishu targets the bot resource while the Portal session still owns the chat', async (t) => {
  const path = '/v1/me/feishu-bot';
  const me = { user: { id: 'user' }, being: { being_id: 'b', id: 'profile' } };
  const bot = { being_id: 'bot-being', state: 'not_connected' };
  const writes = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.headers.get('X-Being-Expected-User'), 'user');
    if (url.pathname === '/dev/v1/me') return Response.json(me);
    assert.equal(url.pathname, '/dev' + path);
    if (init.method === 'PUT') writes.push(JSON.parse(init.body));
    return Response.json(bot);
  });
  const { resources } = api.createFeishuClient(connection, 'user', 'profile', 1, signal);
  const ctx = await resources.context();
  const read = () => resources.request(ctx, path);
  const write = (expected_being_id) =>
    resources.request(ctx, path, 'PUT', { expected_being_id, action: 'begin' });
  const changed = { code: 'feishu_bot_changed' };
  await assert.rejects(write(bot.being_id), changed);
  const initial = await read();
  assert.equal(initial.state, 'not_connected');
  await assert.rejects(write(connection.beingId), changed);
  await write(initial.being_id);
  assert.deepEqual(writes, [{ expected_being_id: 'bot-being', action: 'begin' }]);
  me.being.id = 'other-profile';
  await assert.rejects(read(), { code: 'home_session_changed' });
  await assert.rejects(write(initial.being_id), { code: 'home_session_changed' });
  assert.equal(writes.length, 1);
  me.being.id = 'profile';
  bot.being_id = 'another-bot';
  await assert.rejects(read(), changed);
  await assert.rejects(write(initial.being_id), changed);
});
test('Web routes preserve allowed methods and reject unregistered computer actions', async (t) => {
  const send = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.href, portal.api + 'v1/me/computer/ensure');
    assert.equal(init.headers.get('Idempotency-Key'), 'stable');
    assert.equal(init.method, 'POST');
    return new Response(null, { status: 204 });
  });
  await api.computerRequest(connection, '/v1/me/computer/ensure', signal, 'POST', {}, 'stable');
  assert.throws(() => api.computerRequest(connection, '/v1/me/computer/remove', signal, 'POST'));
  assert.throws(() => api.computerRequest(connection, '/v1/me/computer/stop', signal, 'GET'));
  assert.throws(() => api.appRequest(connection, '/v1/me/files', signal, 'PUT'));
  assert.equal(send.mock.callCount(), 1);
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

for (const status of [200, 404, 405, 401, 403]) {
  test('unified catalog without fallback with HTTP ' + status, async (t) => {
    const cursors = [];
    t.mock.method(globalThis, 'fetch', async (url) => {
      if (url.pathname.endsWith('/kit-installations')) return new Response(null, { status: 404 });
      assert.equal(url.pathname, '/dev/v1/me/app-catalog');
      if (status !== 200) return new Response(null, { status });
      assert.equal(url.searchParams.get('q'), '云端');
      cursors.push(url.searchParams.get('after'));
      return Response.json({
        items: [{ name: 'cloud' }],
        next_after: cursors.length === 1 ? 'more' : null,
      });
    });
    const pending = api.catalog(connection, signal, '云端');
    if (status === 404) {
      assert.equal((await pending).kits, null);
      assert.deepEqual(cursors, []);
    } else if (status !== 200) {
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
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.headers.get('X-Being-Expected-User'), 'user');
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
  await assert.rejects(api.openComputer(connection, vm, signal));
});
