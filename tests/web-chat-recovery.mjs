// Run with node tests/web-chat-recovery.mjs. Only the transport is simulated.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `export { ChatState } from './desktop/renderer/chat/models/chat';
      export { createChatRuntime } from './tests/support/scene-runtime';`,
  },
  define: { PORTAL_DESKTOP_HOME_DEV: 'true' },
  bundle: true, write: false, globalName: 'Chat',
});
const browser = await chromium.launch(process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
  ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE }
  : { channel: 'chrome' });
try {
  for (const withStreamId of [true, false]) {
    for (const existing of [false, true]) {
      for (const early of [false, true]) await recover(withStreamId, existing, early);
    }
  }
} finally {
  await browser.close();
}

async function recover(withStreamId, existing, early) {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const lines = Array.from({ length: 12 }, (_, i) => 'K47-' + String(i + 1).padStart(2, '0') + ' 周六北门');
  const partial = lines.slice(0, 4).join('\n');
  const full = lines.join('\n');
  const seq = existing ? 4 : 2;
  await page.route('https://web.test/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  await page.goto('https://web.test/?scene_id=room');
  const start = async () => {
    await page.addScriptTag({ content: outputFiles[0].text });
    await page.evaluate(async ({ withStreamId, existing, seq, partial }) => {
      window.rows = existing ? [
        { seq: 1, role: 'user', scene_id: 'room', content: '之前的问题' },
        { seq: 2, role: 'assistant', scene_id: 'room', content: '之前的回答', from: 'final' },
      ] : [];
      window.posts = 0;
      window.fetch = async input => {
        const url = new URL(input);
        if (url.pathname === '/health') return new Response('OK');
        if (url.pathname === '/api/stream/active') return new Response(null, { status: 204 });
        // The next history page overlaps the recovered row with an older snapshot.
        if (url.pathname === '/api/history' && url.searchParams.get('after') === String(seq) && rows.length === seq)
          return Response.json({ messages: [{ ...rows.at(-1), content: partial, from: 'partial' }] });
        if (url.pathname === '/api/history')
          return Response.json({ messages: rows.filter(row => row.seq > Number(url.searchParams.get('after'))) });
        if (url.pathname === '/api/chat/stream') {
          posts++;
          return new Response(new ReadableStream({
            start(controller) {
              window.stream = controller;
              controller.enqueue(new TextEncoder().encode(
                (withStreamId ? 'event: meta\ndata: {"stream_id":"s","scene_id":"room"}\n\n' : '') +
                'event: content_block_delta\ndata: ' +
                JSON.stringify({ scene_id: 'room', delta: { text: partial } }) + '\n\n',
              ));
            },
          }));
        }
        return Response.json({ sbs_enabled: false });
      };
      window.state = new Chat.ChatState();
      window.runtime = Chat.createChatRuntime(state);
      window.answers = () => state.items.filter(item => item.kind === 'message' && item.role === 'being');
      await runtime.start();
    }, { withStreamId, existing, seq, partial });
  };
  await start();
  await page.evaluate(() => runtime.send('结果如何？'));
  await page.waitForFunction(text => answers().at(-1)?.text === text, partial);
  await page.evaluate(async ({ seq, full, early }) => {
    rows.push({ seq: seq - 1, role: 'user', scene_id: 'room', content: '结果如何？' });
    await runtime.refreshHistory();
    const final = { seq, role: 'assistant', scene_id: 'room', content: full, from: 'final' };
    if (early) {
      rows.push(final);
      await runtime.refreshHistory();
    }
    stream.error(new TypeError('Failed to fetch'));
    if (!early) {
      await new Promise(resolve => setTimeout(resolve, 80));
      rows.push(final);
      await runtime.refreshHistory();
    }
  }, { seq, full, early });
  await page.waitForFunction(() => state.items.some(item => item.kind === 'run' && item.end));
  const snapshot = () => page.evaluate(() => ({
    replies: answers().map(item => [item.historySeq, item.text, item.persistedFrom, item.interim]),
    runs: state.items.filter(item => item.kind === 'run').map(item => [item.outcome, item.hint]),
    retry: state.items.some(item => !!item.retry),
    posts,
  }));
  const previous = existing ? [[2, '之前的回答', 'final', false]] : [];
  const expected = { replies: [...previous, [seq, full, 'final', false]], runs: [['done', '']], retry: false, posts: 1 };
  assert.deepEqual(await snapshot(), expected);
  await page.evaluate(async ({ partial, seq }) => {
    // An overlapping history read started before completion and writes back late.
    await runtime.historySearchCache().write([{ ...rows.at(-1), content: partial, from: 'partial' }], seq);
  }, { partial, seq });
  await page.reload();
  await start();
  assert.deepEqual(await snapshot(), { ...expected, runs: [], posts: 0 });
  await page.close();
  console.log('PASS: 12 lines restored once after late partial and reload', { withStreamId, existing, early });
}
