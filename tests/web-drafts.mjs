// pnpm run build:web && pnpm run build:chat && node tests/web-drafts.mjs
// Production Web Home allows text only. Use the standalone browser chat for file selection.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { standaloneChat } from './support/standalone-chat.mjs';

const assets = await standaloneChat(undefined, { inspectSession: true });
const server = await preview({
  configFile: false,
  build: { outDir: 'out/web/public' },
  preview: { host: '127.0.0.1', port: 0 },
});
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
const evidence = process.env.DRAFT_RESULTS;
const first = '甲的未发报价',
  second = '乙的未发合同';
const posts = [],
  errors = [];
let user = 'alice',
  unavailable = false,
  historyFailures = 0,
  browser;
try {
  if (evidence) await mkdir(evidence, { recursive: true });
  browser = await chromium.launch({ channel: 'chrome' });
  console.log(JSON.stringify({ chrome: browser.version(), origin, at: new Date().toISOString() }));
  const context = await browser.newContext({
    locale: 'zh-CN',
    reducedMotion: 'reduce',
    serviceWorkers: 'block',
  });
  context.setDefaultTimeout(20000);
  await context.routeWebSocket('**/*', (socket) => socket.close());
  await context.route('**/*', (route) => {
    const req = route.request();
    const url = new URL(req.url()),
      path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (assets.has(path)) {
      const contentType = path.endsWith('.js')
        ? 'text/javascript'
        : path.endsWith('.css')
          ? 'text/css'
          : 'text/html';
      return route.fulfill({ contentType, body: assets.get(path) });
    }
    if (path === '/health') return route.fulfill({ body: 'OK' });
    if (path.endsWith('/api/chat/stream')) {
      posts.push(req.postDataJSON());
      return route.fulfill({
        contentType: 'text/event-stream',
        body: 'event: content_block_delta\ndata: {"scene_id":"web-a","delta":{"text":"本地回执"}}\n\nevent: message_stop\ndata: {"scene_id":"web-a"}\n\n',
      });
    }
    if (path.endsWith('/api/stream/active')) return route.fulfill({ status: 204 });
    if (path.endsWith('/api/history')) {
      if (unavailable) {
        historyFailures++;
        return route.fulfill({ status: 503, json: { error: 'history unavailable' } });
      }
      const messages = ['web-a', 'web-b'].map((scene_id, i) => ({
        seq: i + 1,
        role: 'being',
        scene_id,
        content: user + ' · ' + scene_id,
      }));
      return route.fulfill({
        json: {
          messages: messages.filter((row) => row.seq > Number(url.searchParams.get('after'))),
        },
      });
    }
    const home = {
      '/web-config.json': {
        mode: 'server',
        apiBase: '',
        portalBase: origin + '/',
        accountBase: origin + '/',
        homeApi: origin + '/',
        issuer: origin + '/oidc/',
        clientId: 'web-test',
      },
      '/auth/session': {
        authenticated: true,
        expires_at: new Date(Date.now() + 600000).toISOString(),
        user_id: user,
      },
      '/v1/me': {
        user: { id: user },
        being: { id: 'profile', being_id: 'fixture', display_name: user },
        lifecycle: { computer: 'stopped', filesystem: 'enabled' },
      },
      '/v1/me/eligibility': { state: 'active', can_redeem: false },
      '/v1/me/onboarding': { status: 'linked', being_id: 'fixture' },
    };
    if (path in home) return route.fulfill({ json: home[path] });
    if (path.startsWith('/v1/') || path.startsWith('/api/'))
      return route.fulfill({ json: { being_name: user, sbs_enabled: false } });
    return route.continue();
  });
  const page = await context.newPage();
  page.on('pageerror', (err) => errors.push(err.message));
  await page.addInitScript(() => {
    for (const id of ['alice', 'bob']) {
      // Keep Being and both conversation IDs identical across accounts.
      const key =
        'town-web:scenes:' +
        location.origin +
        '/account/' +
        id +
        '/fixture#' +
        encodeURIComponent(location.origin + '/');
      const scenes = ['web-a', 'web-b'].map((scene_id) => ({
        scene_id,
        scene_meta: { scene_label: scene_id, client: 'town-web' },
      }));
      if (!localStorage.getItem(key))
        localStorage.setItem(key, JSON.stringify({ active: 'web-a', scope: 'current', scenes }));
    }
  });
  const frame = page.frameLocator('iframe[src*="conversation.html"]');
  const input = frame.locator('#input');
  const capture = async (label) => {
    if (evidence) await page.screenshot({ path: evidence + '/' + label + '.png' });
  };
  async function verify(label, scene, expected, chat = frame, count = 0) {
    await chat.getByText(user + ' · ' + scene, { exact: true }).waitFor();
    const editor = chat.locator('#input');
    if (expected) await editor.filter({ hasText: expected }).waitFor();
    await capture(label);
    const text = await editor.evaluate((el) => el.editor.getMarkdown());
    const files = await chat
      .locator('.pending-file .remove')
      .evaluateAll((nodes) => nodes.map((n) => n.ariaLabel));
    const queued = await chat.locator('.composer-queue-item').count();
    console.log(
      JSON.stringify({
        label,
        user,
        scene,
        text,
        files,
        queued,
        historyFailures,
        posts: posts.length,
      }),
    );
    assert.equal(text, expected);
    assert.equal(posts.length, count);
    assert.equal(queued, 0);
    return files;
  }
  async function select(scene) {
    await page.getByRole('button', { name: '查看历史对话' }).click();
    await page.locator('button[data-scene-id="' + scene + '"]').click();
    await frame.getByText(user + ' · ' + scene, { exact: true }).waitFor();
  }
  await page.goto(origin);
  await frame.locator('.composer-add-trigger').click();
  await frame.getByRole('menuitem', { name: '下载桌面端，发送附件' }).waitFor();
  await capture('home-menu');
  await page.keyboard.press('Escape');
  await input.fill(first);
  await select('web-b');
  await verify('home-b-empty', 'web-b', '');
  await input.fill(second);
  await select('web-a');
  await verify('home-a-warm', 'web-a', first);
  await page.reload();
  await verify('home-a-reloaded', 'web-a', first);
  await select('web-b');
  await verify('home-b-reloaded', 'web-b', second);
  user = 'bob';
  await page.reload();
  await verify('home-other-account', 'web-a', '');
  await input.fill('独立草稿');
  await page.reload();
  await verify('home-immediate-reload', 'web-a', '独立草稿');
  user = 'alice';
  await page.reload();
  await verify('home-original-account', 'web-a', first);
  unavailable = true;
  const unavailableHistory = page.waitForResponse(
    (response) => response.url().includes('/api/history') && response.status() === 503,
  );
  await input.fill(first + '（续写）');
  await Promise.all([page.reload(), unavailableHistory]);
  await verify('home-history-503', 'web-a', first + '（续写）');
  assert.ok(historyFailures > 0);
  unavailable = false;
  await input.fill('');
  await page.reload();
  await verify('home-erased', 'web-a', '');
  await select('web-b');
  await verify('home-b-retained', 'web-b', second);

  const direct = () =>
    origin + '/chat.html?scene_id=web-a&scene_strict=1&history_scope=direct-' + user;
  await page.goto(direct());
  await page.locator('#input').fill(first);
  assert.equal(await page.evaluate(() => window.session.state.desktop), false);
  const png = await readFile('resources/branding/logo.png');
  const txt = Buffer.from('PB-32 独立文件引用');
  await page.locator('.composer-add-trigger').click();
  const opening = page.waitForEvent('filechooser');
  await page.getByRole('menuitem', { name: '上传附件' }).click();
  const chooser = await opening;
  await chooser.setFiles([
    { name: 'proof.png', mimeType: 'image/png', buffer: png },
    { name: 'quote.txt', mimeType: 'text/plain', buffer: txt },
  ]);
  await page.locator('.pending-file-preview').waitFor();
  await page.locator('.pending-file[data-reading]').waitFor({ state: 'detached' });
  const names = ['移除 proof.png', '移除 quote.txt'];
  assert.deepEqual(await verify('direct-original', 'web-a', first, page), names);
  await page.reload();
  assert.deepEqual(await verify('direct-reloaded', 'web-a', first, page), names);
  user = 'bob';
  await page.goto(direct());
  assert.deepEqual(await verify('direct-other-account', 'web-a', '', page), []);
  user = 'alice';
  await page.goto(direct());
  assert.deepEqual(await verify('direct-original-account', 'web-a', first, page), names);
  await page.locator('.pending-file-open').click();
  const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const previewHash = await page
    .locator('dialog[open] img[alt="proof.png"]')
    .evaluate(async (img) => {
      await img.decode();
      const bytes = await (await fetch(img.src)).arrayBuffer();
      return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).toHex();
    });
  assert.equal(previewHash, sha(png));
  await capture('direct-preview');
  await page.keyboard.press('Escape');
  const automaticSends = posts.length;
  assert.equal(automaticSends, 0);

  // Only this explicit click may submit, exclusively to the local response fixture.
  await page.locator('#send-btn').click();
  await page.getByText('本地回执', { exact: true }).waitFor();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].scene_id, 'web-a');
  assert.deepEqual(posts[0].content, [
    { type: 'text', text: first },
    { type: 'image', media_type: 'image/png', data: png.toString('base64') },
  ]);
  assert.deepEqual(posts[0].attachments, [
    { media_type: 'text/plain', data: txt.toString('base64') },
  ]);
  console.log(
    JSON.stringify({
      explicitSend: true,
      previewHash,
      originalAndReceivedSHA256: { png: sha(png), txt: sha(txt) },
    }),
  );
  await page.reload();
  assert.deepEqual(await verify('direct-after-send', 'web-a', '', page, 1), []);

  // Restrict the storage failure to ordinary drafts, leaving history and the outbox live.
  await page.evaluate(() => {
    const transaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args) {
      if (this.name === 'portal-composer-drafts' && args[1] === 'readwrite')
        throw new DOMException('Test storage is full', 'QuotaExceededError');
      return transaction.apply(this, args);
    };
  });
  await page.locator('#input').fill('存储空间不足，仍可编辑');
  await page.getByText(/草稿未能保存在本机/).waitFor();
  await verify('direct-storage-failure', 'web-a', '存储空间不足，仍可编辑', page, 1);
  assert.deepEqual(errors, []);
  console.log(
    JSON.stringify({
      result: 'PASS',
      pageErrors: errors,
      automaticSends,
      explicitLocalSends: posts.length,
    }),
  );
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
