// Standalone workspace protocol checks. All network responses are in memory.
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
    const portal = {
      base: 'https://web.example/app/',
      home: 'https://account.example/',
      api: direct ? 'https://home.example/dev/' : 'https://web.example/app/',
      clientId: 'web-test',
    };
    const connection = api.portalConnection(
      portal,
      'user',
      { stage: 'ready', being: 'chat' },
      'chat',
      () => {},
    );
    const signal = new AbortController().signal;
    const base = portal.api + 'v1/me';
    const folder = '工作区 + #';
    const path = folder + '/test.txt';
    let profile = 'profile';
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      assert.equal(init.method, 'GET');
      assert.equal(init.headers.get('X-Being-Expected-User'), 'user');
      assert.equal(init.headers.get('X-Being-Web-Client'), portal.clientId);
      assert.equal(init.credentials, 'include');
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
