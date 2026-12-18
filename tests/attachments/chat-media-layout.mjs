import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { standaloneChat } from '../support/standalone-chat.mjs';

const assets = await standaloneChat();
const messageId = 'msg_' + 'a'.repeat(64);
const scene = 'media';
const receipt = (id) =>
  JSON.stringify({
    type: 'being.image-generation',
    version: 1,
    being_id: 'fixture',
    jobs: [
      {
        index: 1,
        title: '日落',
        submission: 'accepted',
        generation_id: id,
        client_request_id: id,
        error_code: null,
      },
    ],
  });
const messages = [
  '[attachment-message:v1:' + messageId + ']',
  receipt('gen_running'),
  receipt('gen_failed'),
  receipt('gen_done'),
  receipt('gen_loading'),
  '第一张是海边日落。\n\n' + receipt('gen_mixed') + '\n\n请查看原图。',
].map((content, index) => ({
  seq: index + 1,
  role: index ? 'being' : 'user',
  proactive: !!index,
  content,
  scene_id: scene,
  at: new Date().toISOString(),
}));
const server = createServer((request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost');
  const json = (value) => {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(value));
  };
  if (assets.has(pathname)) {
    response.setHeader(
      'Content-Type',
      pathname.endsWith('.js')
        ? 'text/javascript'
        : pathname.endsWith('.css')
          ? 'text/css'
          : 'text/html; charset=utf-8',
    );
    return response.end(assets.get(pathname));
  }
  if (pathname === '/api/history') return json({ messages });
  if (pathname === '/api/stream/active') {
    response.writeHead(204);
    return response.end();
  }
  if (pathname === '/api/attachment-messages/' + messageId)
    return json({
      version: 1,
      message_id: messageId,
      channel: 'portal',
      scene_id: scene,
      created_at: Date.now(),
      delivery_status: 'accepted',
      parts: [
        {
          type: 'attachment',
          attachment_id: 'att_voice',
          mime: 'audio/wav',
          name: '海边日落.wav',
          size: 8000,
          parse_status: 'ready',
        },
      ],
    });
  if (pathname === '/photo.svg') {
    response.setHeader('Content-Type', 'image/svg+xml');
    return response.end(
      '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><circle cx="320" cy="240" r="60"/></svg>',
    );
  }
  if (pathname.startsWith('/api/being-service/v1/generations/')) {
    const id = pathname.split('/').at(-1);
    const done = id !== 'gen_running' && id !== 'gen_failed';
    return json({
      id,
      client_request_id: id,
      status: done ? 'succeeded' : id === 'gen_failed' ? 'failed' : 'running',
      stage: done ? 'complete' : 'generating',
      availability: done ? 'available' : 'pending',
      error_code: id === 'gen_failed' ? 'TEST_FAILURE' : null,
      deadline: Date.now() + 60000,
      outputs: done
        ? [{ id: 'out_1', view_url: origin + '/photo.svg?' + id, mime: 'image/png' }]
        : [],
    });
  }
  return json({ being_name: 'fixture', sbs_enabled: false });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({
    hasTouch: true,
    viewport: { width: 1100, height: 1800 },
    reducedMotion: 'reduce',
  });
  page.setDefaultTimeout(7000);
  await page.addInitScript(() => {
    const request = window.fetch;
    window.fetch = (url, init) =>
      request(typeof url === 'string' ? url.replace('beings://chat/', '/') : url, init);
  });
  let loading;
  await page.route('**/photo.svg?gen_loading', (route) => {
    loading = route;
  });
  await page.goto(
    origin + '/chat.html?scene_id=media&history_scope=https%3A%2F%2Fecho.beings.town%2Ffixture',
  );
  await page.locator('.image-generation-photo[data-loaded="true"]').nth(1).waitFor();
  await page.locator('.image-generation-status-frame').waitFor();
  await page.locator('.image-generation-placeholder[data-status="running"]').waitFor();
  await page.locator('.image-generation-photo[data-loaded="false"]').waitFor();
  await page.getByText('第一张是海边日落。', { exact: true }).waitFor();
  await page.getByText('请查看原图。', { exact: true }).waitFor();
  const push = page.locator('.message-push-bubble').filter({ hasText: '请查看原图。' });
  assert.notEqual(await push.evaluate((node) => getComputedStyle(node).boxShadow), 'none');
  assert.deepEqual(
    await push
      .locator('.chat-message-body')
      .evaluateAll((nodes) => nodes.map((node) => getComputedStyle(node).boxShadow)),
    ['none', 'none'],
    'Only the outer proactive message should cast a shadow around the prose',
  );
  await page.locator('.attachment-audio audio').evaluate((audio) => {
    Object.defineProperty(audio, 'duration', { value: 120 });
    audio.dispatchEvent(new Event('loadedmetadata'));
  });
  const failures = [];
  for (const width of [1100, 375, 320]) {
    await page.setViewportSize({ width, height: 1800 });
    const cards = await page
      .locator('.message-push-bubble .image-generation-grid')
      .evaluateAll((nodes) =>
        nodes.map((node) => {
          const bubble = node.closest('.message-push-bubble');
          const style = getComputedStyle(bubble);
          return {
            grid: node.clientWidth,
            bubble: bubble.clientWidth,
            available:
              bubble.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
          };
        }),
      );
    assert.equal(cards.length, 5);
    // A desktop generation occupies a 300px bubble, including its two 18px insets.
    const sizes = cards.map((card) => card.grid);
    if (
      cards.some((card) => Math.abs(card.available - card.grid) > 1) ||
      (width > 400 && cards.slice(0, 4).some((card) => card.bubble !== 300)) ||
      Math.min(...sizes) < (width > 400 ? 300 - 2 * 18 : 100) ||
      Math.max(...sizes.slice(0, 4)) - Math.min(...sizes.slice(0, 4)) > 1
    )
      failures.push({ width, cards });
    const range = page.locator('.audio-waveform input');
    const seek = await range.boundingBox();
    if (!seek || seek.width < 44 || seek.height < 44) failures.push({ width, seek });
    else {
      await range.tap();
      assert.ok(Number(await range.inputValue()) > 0);
    }
    assert.ok(
      await page.locator('#messages').evaluate((node) => node.scrollWidth <= node.clientWidth),
    );
  }
  await loading.continue();
  await page.locator('.image-generation-photo[data-loaded="true"]').nth(2).waitFor();
  assert.deepEqual(failures, []);
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
