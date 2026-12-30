// Run with node tests/chat/chat-post-electron.mjs. No upstream or shared profile.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { _electron as electron } from 'playwright';

const dir = await mkdtemp(path.join(tmpdir(), 'chat-post-'));
const main = path.join(dir, 'main.cjs');
const posts = [];
let warmSocket;
const server = createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/') {
    warmSocket = req.socket;
    return res.end('OK');
  }
  let body = '';
  req.setEncoding('utf8');
  for await (const part of req) body += part;
  posts.push({
    path: req.url,
    body,
    type: req.headers['content-type'],
    reused: req.socket === warmSocket,
  });
  switch (req.url) {
    case '/drop':
      return res.destroy();
    case '/redirect':
      return res.writeHead(307, { location: '/unexpected' }).end();
    case '/error':
      return res.writeHead(429, { 'Content-Type': 'text/plain' }).end('限流');
    case '/empty':
      return res.writeHead(204).end();
    case '/hold':
      return;
    case '/stream':
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write('data: hello\n\n');
      return;
    default:
      return res.writeHead(404).end();
  }
});
let application;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
      import { app } from 'electron';
      import { postChatStream } from './desktop/main/chat/chat-post';
      app.setPath('userData', process.env.HOME);
      globalThis.post = postChatStream;
    `,
    },
    bundle: true,
    platform: 'node',
    external: ['electron'],
    outfile: main,
  });
  application = await electron.launch({
    args: [main, '--use-mock-keychain', '--user-data-dir=' + dir],
    env: { HOME: dir, TMPDIR: dir, PATH: process.env.PATH },
  });
  const input = JSON.stringify({ message: '同一条消息' });
  const results = await Promise.race([
    new Promise((_, reject) =>
      setTimeout(() => reject(Error('POST test timed out')), 10000).unref(),
    ),
    application.evaluate(
      async ({ app, net }, { origin, input }) => {
        await app.whenReady();
        const warm = async () => {
          const response = await net.fetch(origin, { credentials: 'omit', cache: 'no-store' });
          if ((await response.text()) !== 'OK') throw Error('Unexpected warm-up response');
        };
        const post = (route, signal = AbortSignal.timeout(5000)) =>
          globalThis.post(origin + route, input, {
            headers: { 'Content-Type': 'application/json' },
            signal,
          });
        const failed = (promise) =>
          promise.then(
            () => 'unexpected success',
            (error) => error.name,
          );
        await warm();
        const redirect = await failed(post('/redirect'));
        const error = await post('/error');
        const detail = [error.status, error.headers.get('content-type'), await error.text()];
        const empty = await post('/empty');
        const timer = new AbortController();
        setTimeout(() => timer.abort(new DOMException('timeout', 'TimeoutError')), 300);
        const hold = await failed(post('/hold', timer.signal));
        const controller = new AbortController();
        const stream = await post('/stream', controller.signal);
        const reader = stream.body.getReader();
        const first = new TextDecoder().decode((await reader.read()).value);
        const pending = failed(reader.read());
        controller.abort();
        const aborted = await pending;
        // Test the broken connection last. Chromium can still be releasing the
        // failed upload when another request starts on the same origin.
        await warm();
        const drop = await failed(post('/drop'));
        return { drop, redirect, detail, empty: empty.status, hold, first, aborted };
      },
      { origin: 'http://127.0.0.1:' + server.address().port, input },
    ),
  ]);
  assert.equal(posts.at(-1).reused, true);
  assert.deepEqual(
    posts.map((p) => p.path),
    ['/redirect', '/error', '/empty', '/hold', '/stream', '/drop'],
  );
  assert.ok(posts.every((p) => p.body === input && p.type === 'application/json'));
  assert.deepEqual(results, {
    drop: 'Error',
    redirect: 'Error',
    detail: [429, 'text/plain', '限流'],
    empty: 204,
    hold: 'TimeoutError',
    first: 'data: hello\n\n',
    aborted: 'AbortError',
  });
  console.log(
    'PASS one POST per action on a reused connection, redirects, errors, cancellation and SSE',
  );
} finally {
  await application?.close();
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true, force: true });
}
