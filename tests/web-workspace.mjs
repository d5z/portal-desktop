// Standalone workspace protocol checks. All network responses are in memory.
import { Writable } from 'node:stream';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { build } from 'esbuild';

const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `
      export { appIdentity, listFiles, readFile, fileBlob } from './web/home';
      export { portalConnection } from './web/portal';
      export { portalServer } from './web/portal-server';
    `,
  },
  platform: 'node',
  format: 'cjs',
  bundle: true,
  write: false,
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', outputFiles[0].text)(
  mod,
  mod.exports,
  createRequire(import.meta.url),
);
const api = mod.exports;

for (const direct of [true, false]) {
  test('Workspace reads via ' + (direct ? 'direct Portal' : 'same-origin Portal'), async (t) => {
    const portal = { base: 'https://web.example/app/', home: 'https://home.example/dev/', direct };
    const connection = api.portalConnection(
      portal,
      'user',
      { stage: 'ready', being: 'chat' },
      () => {},
    );
    const signal = new AbortController().signal;
    const base = (direct ? portal.home + 'portal/' : portal.base) + 'api/v1/me';
    const folder = '工作区 + #';
    const path = folder + '/test.txt';
    let profile = 'profile';
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      assert.equal(init.method, 'GET');
      assert.equal(init.headers.get('X-Being-Expected-User'), 'user');
      assert.equal(init.headers.get('X-Being-Portal'), portal.base);
      assert.equal(init.credentials, direct ? 'include' : 'same-origin');
      if (url.href === base)
        return Response.json({ user: { id: 'user' }, being: { being_id: 'chat', id: profile } });
      if (url.href === base + '/files')
        return Response.json({
          entries: [{ name: folder, path: folder, type: 'directory', size: 0 }],
        });
      if (url.href === base + '/files?' + new URLSearchParams({ path: folder }))
        return Response.json({ entries: [{ name: 'test.txt', path, type: 'file', size: 2 }] });
      assert.equal(url.href, base + '/files/content?' + new URLSearchParams({ path }));
      return new Response('ok');
    });
    const owner = await api.appIdentity(connection, signal);
    assert.equal((await api.listFiles(connection, '', signal)).entries[0].path, folder);
    assert.equal((await api.listFiles(connection, folder, signal)).entries[0].path, path);
    assert.equal(
      new TextDecoder().decode((await api.readFile(connection, path, signal, owner)).bytes),
      'ok',
    );
    assert.equal(
      await (await api.fileBlob(connection, path, signal, owner, false)).blob.text(),
      'ok',
    );
    await assert.rejects(api.listFiles(connection, '../bad', signal));
    profile = 'other';
    await assert.rejects(api.readFile(connection, path, signal, owner));
  });
}

test('Workspace directory forwarding checks identity and preserves the query', async (t) => {
  const site = new URL('https://web.example/app/');
  const handler = api.portalServer({ sites: [site], accountBase: 'https://home.example/dev/' });
  const upstream = t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url.href, 'https://home.example/dev/portal/api/v1/me/files?path=a%2Fb');
    assert.equal(init.headers.get('X-Being-Expected-User'), 'user');
    return Response.json({ entries: [] });
  });
  async function request(user, method) {
    const res = new Writable({
      write(chunk, enc, done) {
        done();
      },
    });
    res.setHeader = () => {};
    res.writeHead = (status) => {
      res.statusCode = status;
    };
    await handler(
      {
        method,
        url: '/app/api/v1/me/files?path=a%2Fb',
        headers: {
          host: site.host,
          'x-being-portal': site.href,
          'x-being-expected-user': user,
        },
      },
      res,
      () => assert.fail(),
    );
    return res.statusCode;
  }
  assert.equal(await request(undefined, 'GET'), 403);
  assert.equal(await request('user', 'POST'), 405);
  assert.equal(await request('user', 'GET'), 200);
  assert.equal(upstream.mock.callCount(), 1);
});
