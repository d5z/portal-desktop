// pnpm run build:chat && node tests/attachments/web-image-persistence.mjs [evidence directory]
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { chromium } from 'playwright';
import { standaloneChat } from '../support/standalone-chat.mjs';

const out = process.argv[2] ?? 'test-results/web-image-persistence';
await mkdir(out, { recursive: true });
const previous = process.env.CHAT_ASSETS;
const assets = previous
  ? new Map(
      await Promise.all(
        (await readdir(previous)).map(async (name) => [
          '/' + name,
          await readFile(path.join(previous, name)),
        ]),
      ),
    )
  : await standaloneChat();
const origin = 'http://127.0.0.1:7194';
const scene = 'print';
const sha = (data) => createHash('sha256').update(data).digest('hex');
const evidence = { bundle: sha(assets.get('/chat.js')), sends: [], checks: [], errors: [] };
const dir = await mkdtemp(path.join(tmpdir(), 'web-images-'));
GlobalFonts.register(assets.get('/NotoSansSC.ttf'), 'fixture');
function image(label, color) {
  const canvas = createCanvas(560, 320);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.fillStyle = '#fff';
  ctx.font = 'bold 86px fixture';
  ctx.textAlign = 'center';
  ctx.fillText('终稿 ' + label, 280, 190);
  return canvas.toBuffer('image/png');
}
const scenarios = [
  'moved',
  'kept',
  'restored',
  'after-send',
  'queued-quota',
  'history-ref',
  'history-no-ref',
  'missing',
  'damaged',
  'drop',
  'paste',
  'storage-blocked',
].map((id, index) => {
  const images =
    id === 'missing' || id === 'storage-blocked'
      ? []
      : id === 'damaged'
        ? [Buffer.from('invalid PNG')]
        : [image(String(index + 1), '#136276')];
  if (id === 'after-send') images.push(image('B', '#7E3C41'));
  const caption = id === 'after-send' ? '' : '请按终稿制版';
  const content = [
    ...(caption ? [{ type: 'text', text: caption }] : []),
    ...images.map((bytes) => ({
      type: 'image',
      media_type: 'image/png',
      data: bytes.toString('base64'),
    })),
  ];
  const files = images.map((_, i) => path.join(dir, id + i + '.png'));
  const rows = [];
  if (id.startsWith('history-') || !images.length || id === 'damaged') {
    rows.push({
      seq: 1,
      scene_id: scene,
      role: 'user',
      content: images.length ? content : caption,
      ...(id !== 'history-no-ref' && { scene_meta: { client_ref: 'img_' + randomUUID() } }),
    });
  }
  return { id, caption, content, files, images, rows, send: !rows.length };
});

async function openChat(context, { id, rows }) {
  const page = await context.newPage();
  if (id === 'storage-blocked')
    await page.addInitScript(() => {
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (key) {
        if (this.name === 'meta' && key?.[0] === 'images')
          throw new DOMException('Preview read blocked', 'SecurityError');
        return get.call(this, key);
      };
    });
  page.setDefaultTimeout(30000);
  page.on('pageerror', (error) => evidence.errors.push({ id, error: error.message }));
  await page.route('**/*', (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const p = url.pathname;
    if (assets.has(p)) {
      const type = {
        '.js': 'text/javascript',
        '.css': 'text/css',
        '.ttf': 'font/ttf',
        '.html': 'text/html; charset=utf-8',
      };
      return route.fulfill({ contentType: type[path.extname(p)], body: assets.get(p) });
    }
    if (p === '/api/history') {
      // A late receipt can overlap the cached page.
      const messages =
        id === 'history-no-ref'
          ? rows
          : rows.filter((row) => row.seq > Number(url.searchParams.get('after')));
      return route.fulfill({ json: { messages } });
    }
    if (p === '/api/stream/active') return route.fulfill({ status: 204 });
    if (p === '/api/chat/stream') {
      const { scene_id, scene_meta, content } = request.postDataJSON();
      const caption = content.find((part) => part.type === 'text')?.text ?? '';
      const hashes = content
        .filter((part) => part.type === 'image')
        .map((part) => sha(Buffer.from(part.data, 'base64')));
      evidence.sends.push({ id, scene_id, ref: scene_meta.client_ref, caption, hashes });
      const at = new Date().toISOString();
      rows.push(
        {
          seq: 1,
          role: 'user',
          content: caption,
          scene_id,
          scene_meta: { client_ref: scene_meta.client_ref },
          at,
        },
        { seq: 2, role: 'being', content: '已收到终稿', scene_id, at },
      );
      return route.fulfill({
        contentType: 'text/event-stream',
        body: 'event: content_block_delta\ndata: {"delta":{"text":"已收到终稿"}}\n\nevent: message_stop\ndata: {}\n\n',
      });
    }
    return route.fulfill({ json: { being_name: 'Print', sbs_enabled: false, presets: [] } });
  });
  const query = new URLSearchParams({
    scene_id: scene,
    scene_strict: '1',
    history_scope: origin + '/' + id,
  });
  await page.goto(origin + '/chat.html?' + query);
  await page.waitForFunction(() => performance.getEntriesByName('loom:ready').length > 0);
  return page;
}

async function send(page, { id, images, files, caption, content }) {
  const input = page.locator('#input');
  const queued = id === 'queued-quota';
  if (queued) {
    // Hold an earlier text turn so the photo uses the real browser outbox.
    await page.evaluate(() => {
      const request = window.fetch;
      window.fetch = (url, init) => {
        if (!String(url).endsWith('/api/chat/stream')) return request(url, init);
        window.fetch = request;
        const stream = new ReadableStream({
          start(controller) {
            const write = (text) => controller.enqueue(new TextEncoder().encode(text));
            write('event: reasoning\ndata: {"text":"准备中"}\n\n');
            window.finishTurn = () => {
              write(
                'event: content_block_delta\ndata: {"delta":{"text":"就绪"}}\n\nevent: message_stop\ndata: {}\n\n',
              );
              controller.close();
            };
          },
        });
        return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
      };
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, ...args) {
        if (this.name === 'meta' && value.key?.[0] === 'images')
          throw new DOMException('Preview quota exceeded', 'QuotaExceededError');
        return put.call(this, value, ...args);
      };
    });
    await input.fill('请准备');
    await input.press('Enter');
    await page.getByRole('button', { name: '停止处理', exact: true }).waitFor();
  }
  await Promise.all(files.map((file, i) => writeFile(file, images[i])));
  if (id === 'drop' || id === 'paste') {
    // Drive the browser handlers with disk-backed Files without using the system clipboard.
    const picker = await page.evaluateHandle(() =>
      document.body.appendChild(
        Object.assign(document.createElement('input'), { type: 'file', hidden: true }),
      ),
    );
    await picker.setInputFiles(files);
    await input.evaluate(
      (node, { picker, id }) => {
        const data = new DataTransfer();
        data.items.add(picker.files[0]);
        picker.remove();
        const options = { bubbles: true, cancelable: true };
        node.dispatchEvent(
          id === 'drop'
            ? new DragEvent('drop', { ...options, dataTransfer: data })
            : new ClipboardEvent('paste', { ...options, clipboardData: data }),
        );
      },
      { picker, id },
    );
    await picker.dispose();
  } else await page.locator('#file-input').setInputFiles(files);
  await page
    .locator('.pending-file:not([data-reading]) .pending-file-preview')
    .nth(files.length - 1)
    .waitFor();
  if (['moved', 'restored', 'drop', 'paste'].includes(id))
    await rename(files[0], files[0] + '.moved');
  if (caption) await input.fill(caption);
  const post = page.waitForResponse((r) => r.url() === origin + '/api/chat/stream');
  if (queued) {
    await input.press('ControlOrMeta+Enter');
    await page.locator('.composer-queue-item').waitFor();
    await page.evaluate(() => window.finishTurn());
  } else await page.locator('#send-btn').click();
  const request = (await post).request();
  assert.equal(request.method(), 'POST');
  const body = request.postDataJSON();
  assert.equal(body.scene_id, scene);
  assert.match(body.scene_meta.client_ref, /^img_[a-f0-9-]{36}$/);
  assert.deepEqual(body.content, content);
  assert.equal(body.attachments, undefined);
  await page.getByText('已收到终稿', { exact: true }).waitFor();
  if (id === 'after-send' || queued) for (const file of files) await rename(file, file + '.moved');
}

async function inspect(locator) {
  return locator.evaluate(async (img) => {
    await img.decode();
    const data = await (await fetch(img.currentSrc)).arrayBuffer();
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data)).toHex();
    return { hash, width: img.naturalWidth, height: img.naturalHeight, displayed: img.offsetWidth };
  });
}

async function storedImages([scene, ref]) {
  const read = (request) =>
    new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  const scope = new URLSearchParams(location.search).get('history_scope');
  const db = await read(indexedDB.open('loom-history-' + encodeURIComponent(scope)));
  const row = await read(db.transaction('meta').objectStore('meta').get(['images', scene, ref]));
  db.close();
  return Promise.all(
    (row?.images ?? []).map(async ({ blob }) => {
      const hash = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
      return new Uint8Array(hash).toHex();
    }),
  );
}

async function verify(page, { id, caption, images, files, rows, send }, phase) {
  const record = {
    id,
    phase,
    history: {
      ref: rows[0].scene_meta?.client_ref ?? null,
      inline: Array.isArray(rows[0].content),
    },
    sourcePresent: files.map((file) => existsSync(file)),
    expected: images.map(sha),
    thumbnails: [],
    previews: [],
  };
  evidence.checks.push(record);
  const shot = (suffix) => {
    const name = id + '-' + phase + '-' + suffix + '.png';
    (record.screenshots ??= []).push(name);
    return page.screenshot({
      path: path.join(out, name),
      animations: 'disabled',
    });
  };
  const bubble = page.locator('.message.user').filter({ hasText: caption });
  try {
    await bubble.waitFor();
    if (caption) await bubble.getByText(caption, { exact: true }).waitFor();
    if (id === 'queued-quota' && phase === 'live') {
      await page.getByText(/图片已送达.*保存预览/).waitFor({ timeout: 8000 });
      await shot('quota');
    }
    if (id === 'missing' || id === 'damaged' || id === 'storage-blocked') {
      await bubble
        .getByText(id === 'damaged' ? /读取或解码/ : /图片已送达/)
        .waitFor({ timeout: 8000 });
      record.text = await bubble.innerText();
      assert.match(record.text, /无法预览/);
      assert.match(record.text, /图片已送达/);
      if (id === 'storage-blocked') assert.match(record.text, /无法读取本机存储.*检查存储权限/);
      else {
        assert.match(record.text, /原图/);
        assert.match(record.text, id === 'damaged' ? /解码/ : /浏览器/);
      }
      assert.doesNotMatch(record.text, /重新发送|重发/);
      await shot('notice');
      return;
    }
    const thumbs = bubble.locator('[data-slot=image-thumbnail] img');
    for (const [i, hash] of record.expected.entries()) {
      const thumb = thumbs.nth(i);
      await thumb.waitFor({ timeout: 8000 });
      if (i === 0 && id === 'moved') await shot('thumbnail');
      await thumb.click();
      const viewer = page.locator('dialog[open] [data-ready] > img');
      await viewer.waitFor({ timeout: 8000 });
      const preview = await inspect(viewer);
      record.previews.push(preview);
      assert.equal(preview.hash, hash);
      const data = await inspect(thumb);
      record.thumbnails.push(data);
      assert.equal(data.hash, hash);
      assert.ok(preview.displayed > data.displayed);
      if (id === 'moved' || (phase === 'cold' && i === images.length - 1)) await shot('preview');
      await page.keyboard.press('Escape');
      await page.locator('dialog[open]').waitFor({ state: 'hidden' });
    }
    assert.equal(await thumbs.count(), images.length);
    if (send && phase === 'cold') {
      record.indexedDB = await page.evaluate(storedImages, [scene, rows[0].scene_meta.client_ref]);
      assert.deepEqual(record.indexedDB, record.expected);
    }
  } catch (error) {
    record.text = await page.locator('body').innerText();
    record.failure = error.message.split('\n')[0];
    await shot('failure');
    if (await page.locator('dialog[open]').count()) await page.keyboard.press('Escape');
    evidence.errors.push({ id, phase, error: record.failure });
  }
}

try {
  for (const cold of [false, true]) {
    const context = await chromium.launchPersistentContext(path.join(dir, 'profile'), {
      channel: 'chrome',
      locale: 'zh-CN',
      viewport: { width: 900, height: 680 },
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    evidence.browser = context.browser().version();
    try {
      for (const test of scenarios) {
        console.log(cold ? 'cold' : 'initial', test.id);
        // A receipt from another endpoint must never borrow our successful preview.
        if (test.id === 'missing') test.rows[0].scene_meta.client_ref = evidence.sends[0].ref;
        // Full history is available only on the first visit, even for legacy rows.
        if (cold && test.id.startsWith('history-')) test.rows[0].content = test.caption;
        if (cold && test.id === 'history-no-ref')
          test.rows[0].scene_meta = { client_ref: 'img_' + randomUUID() };
        const page = await openChat(context, test);
        if (!cold && test.send) await send(page, test);
        await verify(page, test, cold ? 'cold' : 'live');
        if (!cold && test.id === 'restored') {
          await rename(test.files[0] + '.moved', test.files[0]);
          await verify(page, test, 'put-back');
        }
        await page.close();
        if (!cold && test.send) {
          const reopened = await openChat(context, test);
          await verify(reopened, test, 'reopen');
          await reopened.close();
        }
      }
    } finally {
      await context.close();
    }
  }
  assert.deepEqual(
    evidence.sends.map((send) => send.id),
    scenarios.filter((test) => test.send).map((test) => test.id),
  );
  assert.deepEqual(evidence.errors, []);
  console.log(
    'PASS Web direct images, receipt-only history, original content, missing images, reopen and cold start',
  );
} finally {
  await writeFile(path.join(out, 'web.json'), JSON.stringify(evidence, null, 2) + '\n');
  await rm(dir, { recursive: true, force: true });
}
