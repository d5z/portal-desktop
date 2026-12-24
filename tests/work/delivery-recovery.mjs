import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { build } from '../../scripts/renderer-build.mjs';

const { outputFiles } = await build({
  stdin: {
    contents: `
    import { ChatState } from './desktop/renderer/chat/models/chat';
    import { createChatRuntime } from './tests/support/scene-runtime';
    import { PendingRuns } from './desktop/renderer/work/runtime/pending-runs';
    import { WorkSubmissionRejected } from './desktop/shared/work/domain';
    const nativeFetch = window.fetch;
    window.fetch = async (input, init) => {
      const {pathname} = new URL(input, location.href);
      if (init?.method === 'POST') return nativeFetch(pathname, init);
      if (pathname === '/api/stream/active') return new Response(null, {status:204});
      if (pathname === '/health') return new Response('OK fixture');
      return Response.json({messages:[],sbs_enabled:true});
    };
    const state = new ChatState();
    Object.assign(state, {desktop:true});
    const runtime = createChatRuntime(state);
    const scope = state.params.get('history_scope');
    const pending = new PendingRuns(scope, () => {});
    Object.assign(window, {state, runtime, pending, WorkSubmissionRejected});
    runtime.start().then(() => window.started = true);
  `,
    resolveDir: process.cwd(),
    loader: 'tsx',
  },
  bundle: true,
  platform: 'browser',
  format: 'iife',
  jsx: 'automatic',
  write: false,
  define: { 'process.env.NODE_ENV': '"production"' },
});
const posts = [];
const server = createServer(async (req, res) => {
  if (req.method === 'POST') {
    let body = '';
    for await (const part of req) body += part;
    posts.push([req.url, body]);
    if (req.url === '/api/chat/stream' && JSON.parse(body).message === 'lost stream') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': heartbeat\n\n');
      setTimeout(() => res.destroy(), 100);
      return;
    }
    req.socket.destroy();
    return;
  }
  res.setHeader('Content-Type', 'text/html');
  res.end('<!doctype html><title>Delivery recovery</title>');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const dir = await mkdtemp(path.join(tmpdir(), 'delivery-recovery-'));
let context;
async function launch(scope) {
  context = await chromium.launchPersistentContext(dir, { channel: 'chrome', headless: true });
  const page = context.pages()[0];
  page.on('pageerror', (error) => console.error(error));
  page.setDefaultTimeout(10000);
  await page.goto(
    'http://127.0.0.1:' +
      server.address().port +
      '/?scene_id=room&scene_strict=1&history_scope=' +
      scope,
  );
  await page.addScriptTag({ content: outputFiles[0].text });
  await page.waitForFunction(() => window.started && !window.pending.loading);
  return page;
}
try {
  let page = await launch('first');
  await page.evaluate(() => window.runtime.send('one request'));
  await page.waitForFunction(() => window.state.items.some((row) => row.notice === 'network'));
  await page.evaluate(async () => {
    const draft = {
      creating: false,
      target: 'task',
      sceneId: 'room',
      executor: 'internal',
      destination: 'task',
      text: 'original text',
      files: [new File(['source bytes'], 'note.txt', { type: 'text/plain' })],
    };
    await window.pending
      .submit(
        draft,
        () => true,
        () => fetch('/work', { method: 'POST', body: draft.text }),
      )
      .catch(() => {});
  });
  assert.equal(posts.length, 2);
  await context.close();
  page = await launch('other');
  assert.deepEqual(
    await page.evaluate(() => [
      window.pending.rows.length,
      window.state.items.filter((row) => row.queueNotice).length,
    ]),
    [0, 0],
  );
  await context.close();
  page = await launch('first');
  await page.waitForFunction(() => window.state.items.some((row) => row.queuePhase === 'sending'));
  const restored = await page.evaluate(async () => {
    const [row] = window.pending.rows;
    const message = window.state.items.find((row) => row.queueNotice);
    return [row.text, row.target, await row.files[0].text(), message.text, !!message.queueNotice];
  });
  assert.deepEqual(restored, ['original text', 'task', 'source bytes', 'one request', true]);
  await page.evaluate(async () => {
    const [row] = window.pending.rows;
    const { id, ...draft } = row;
    await window.pending
      .submit(
        draft,
        () => true,
        async () => {
          throw new window.WorkSubmissionRejected('rejected');
        },
      )
      .catch(() => {});
    await window.pending.submit(
      draft,
      () => true,
      async () => ({ accepted: true }),
    );
    if (window.pending.rows.length !== 1 || window.pending.rows[0].id !== id)
      throw Error('wrong receipt');
    await window.pending.dismiss(id);
    await window.state.items.find((row) => row.queueNotice).cancelQueued();
  });
  assert.equal(posts.length, 2);
  assert.deepEqual(
    await page.evaluate(() => [
      window.pending.rows.length,
      window.state.items.filter((row) => row.queueNotice).length,
    ]),
    [0, 0],
  );
  await page.evaluate(() => window.runtime.send('lost stream'));
  await page.waitForFunction(() =>
    window.state.items.some((row) => row.role === 'system' && !row.retry),
  );
  assert.equal(posts.length, 3);
  await context.close();
  page = await launch('first');
  await page.waitForFunction(() =>
    window.state.items.some((row) => row.queueNotice && row.text === 'lost stream'),
  );
  assert.equal(posts.length, 3);
  await page.evaluate(async () => {
    await window.state.items.find((row) => row.queueNotice).cancelQueued();
    IDBObjectStore.prototype.put = () => {
      throw new DOMException('test', 'QuotaExceededError');
    };
    await window.runtime.send('not saved');
  });
  await page.waitForFunction(() =>
    window.state.items.some((row) => row.role === 'system' && row.text.includes('未发送')),
  );
  assert.equal(posts.length, 3);
  console.log(
    'PASS: HTTP 200 with interrupted stream before meta, no replay on restart, simulated storage failure blocked POST',
  );
  console.log(
    'PASS: two dropped HTTP responses, Chrome profile restart, separate accounts, original draft, file bytes, local dismissal, no replay',
  );
} finally {
  await context?.close();
  server.close();
  await rm(dir, { recursive: true, force: true });
}
