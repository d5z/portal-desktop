import assert from 'node:assert/strict';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { standaloneChat } from '../support/standalone-chat.mjs';

const assets = await standaloneChat(undefined, { inspectSession: true });
const posts = [];
const uploads = [];
const errors = [];
const reply =
  'event: content_block_delta\ndata: {"delta":{"text":"ok"}}\n\nevent: message_stop\ndata: {}\n\n';
let first, racing;
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (assets.has(pathname)) {
    res.setHeader(
      'Content-Type',
      pathname.endsWith('.js')
        ? 'text/javascript'
        : pathname.endsWith('.css')
          ? 'text/css'
          : 'text/html; charset=utf-8',
    );
    return res.end(assets.get(pathname));
  }
  if (pathname === '/health') return res.end('OK');
  if (pathname === '/api/stream/active') return res.writeHead(204).end();
  if (pathname === '/api/attachments' && req.method === 'POST') {
    let bytes = '';
    for await (const chunk of req) bytes += chunk;
    const name = new URL(req.url, 'http://localhost').searchParams.get('filename');
    uploads.push([req.headers['x-portal-scene-id'], name, bytes]);
    // A gateway rejection still uses the desktop original; it is not a missing file.
    return res.writeHead(415).end();
  }
  if (pathname === '/api/chat/stream') {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { scene_id, message } = JSON.parse(body);
    posts.push([scene_id ?? req.headers['x-portal-scene-id'], message]);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    if (message === 'old' && racing === true) {
      racing = res;
      return res.write('event: reasoning\ndata: {"text":"working"}\n\n');
    }
    if (message !== 'first') return res.end(reply);
    first = res;
    return res.write('event: reasoning\ndata: {"text":"busy"}\n\n');
  }
  res.setHeader('Content-Type', 'application/json');
  res.end(
    JSON.stringify(
      pathname === '/api/history'
        ? { messages: [] }
        : { sbs_enabled: false, being_name: 'Fixture' },
    ),
  );
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const url = `http://127.0.0.1:${server.address().port}/chat.html?scene_id=a&scene_strict=1`;
const options = { channel: 'chrome', headless: true };
const edit = (page) => page.getByRole('button', { name: '编辑消息：old' });
const editing = (page) => page.getByRole('textbox', { name: '编辑待发消息' });
const paused = (page) => page.getByText('已暂停，继续编辑', { exact: true });
async function select(page, id) {
  await page.locator('#input').waitFor();
  await page.evaluate(
    (sceneId) => window.session.runtime.selectScene({ sceneId, strict: true }),
    id,
  );
}
const expectPosts = (...messages) =>
  assert.deepEqual(
    posts,
    ['first', ...messages].map((text) => ['a', text]),
  );

async function open(context, desktop = false) {
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', (error) => errors.push(error.message));
  if (desktop)
    await page.addInitScript(() => {
      window.beings = { registerAttachmentSource: async () => crypto.randomUUID() };
      const request = window.fetch;
      window.fetch = (url, init) => request(String(url).replace('beings://chat/', '/'), init);
    });
  await page.goto(desktop ? url + '&desktop_probe=1' : url);
  await page.locator('#input').waitFor();
  assert.equal(await page.evaluate(() => window.session.state.desktop), desktop);
  if (desktop) await select(page, 'a');
  return page;
}
async function queue(page, beginEdit = true, blocker) {
  posts.length = 0;
  const input = page.getByRole('textbox', { name: '消息输入框' });
  await input.fill('first');
  await input.press('Enter');
  await page.getByRole('button', { name: '停止处理', exact: true }).waitFor();
  await input.fill('old');
  await input.press('ControlOrMeta+Enter');
  await edit(page).and(page.locator(':enabled')).waitFor();
  if (beginEdit) {
    await input.fill('unrelated draft');
    await edit(page).click();
    await editing(page).and(page.locator(':focus')).waitFor();
    // Hold another tab's transaction through navigation. This deterministically
    // prevents the editing tab's get callback from writing its final keystroke.
    if (blocker)
      await blocker.evaluate(
        () =>
          new Promise((resolve) => {
            const request = indexedDB.open('portal-scene-outbox');
            request.onsuccess = () => {
              const store = request.result.transaction('sends', 'readwrite').objectStore('sends');
              function hold() {
                store.getKey('block').onsuccess = () => {
                  resolve();
                  hold();
                };
              }
              hold();
            };
          }),
      );
    await editing(page).press('ControlOrMeta+a');
    await page.keyboard.insertText('new');
    assert.equal(await editing(page).evaluate((el) => el.editor.getMarkdown()), 'new');
  }
  expectPosts();
}
async function resume(page) {
  await paused(page).first().waitFor();
  expectPosts();
  await edit(page).click();
  await editing(page).waitFor();
  assert.equal(await editing(page).evaluate((el) => el.editor.getMarkdown()), 'new');
}
async function finishFirst(page) {
  first.end(reply);
  await page.waitForFunction(() => !window.session.state.streaming);
  expectPosts();
}
async function confirm(page, key = 'Enter') {
  await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/chat/stream')),
    editing(page).press(key),
  ]);
}
const drained = (page) => page.locator('.composer-queue-item').waitFor({ state: 'detached' });

async function queuedDocument(context, scenario) {
  posts.length = uploads.length = 0;
  const source = join(directory, 'brief.txt');
  const moved = join(directory, 'moved.txt');
  const original = 'QA / NORTH\nA 37\nFINAL CODE A-37';
  const caption = '留存制版清单';
  await writeFile(source, original);
  const page = await open(context, true);
  const input = page.locator('#input');
  const row = page.locator('.composer-queue-item');
  await input.fill('first');
  await input.press('Enter');
  await page.getByRole('button', { name: '停止处理', exact: true }).waitFor();
  await page.locator('#file-input').setInputFiles(source);
  await input.fill(caption);
  await input.press('ControlOrMeta+Enter');
  const cancel = row.getByRole('button', { name: '取消排队：' + caption });
  await cancel.and(page.locator(':enabled')).waitFor();
  const id = await row.getAttribute('data-queue-id');
  if (scenario !== 'intact') await rename(source, moved);
  await select(page, 'b');
  await row.waitFor({ state: 'detached' });
  await select(page, 'a');
  await input.fill('unrelated draft');
  first.end(reply);
  if (scenario !== 'intact') {
    const retry = row.getByRole('button', { name: '重试附件处理' });
    const notice = row.getByRole('alert').filter({ hasText: /无法读取.*brief\.txt/ });
    await notice.waitFor();
    await retry.click();
    await retry.and(page.locator(':enabled')).waitFor();
    await notice.waitFor();
    assert.equal(await row.getAttribute('data-queue-id'), id);
    assert.deepEqual(uploads, []);
    expectPosts();
    if (scenario === 'cancel') {
      await cancel.click();
      await drained(page);
      await page.reload();
      await select(page, 'a');
      await drained(page);
      expectPosts();
      assert.deepEqual(uploads, []);
      return page.close();
    }
    if (scenario === 'restore') await rename(moved, source);
    else {
      await page.reload();
      await select(page, 'a');
      await notice.waitFor();
      assert.equal(await retry.count(), 0, 'a cached copy does not prove the source is back');
      await input.fill('unrelated draft');
      const restoredId = await row.getAttribute('data-queue-id');
      const choose = row.getByRole('button', { name: '重新选择文件' });
      for (const selection of [[], moved]) {
        const picker = page.waitForEvent('filechooser');
        await choose.click();
        await (await picker).setFiles(selection);
        if (!selection.length) await notice.waitFor();
      }
      await row.getByText(/附件已替换/).waitFor();
      assert.equal(await row.getAttribute('data-queue-id'), restoredId);
      assert.equal(await input.evaluate((el) => el.editor.getMarkdown()), 'unrelated draft');
      await page.reload();
      await select(page, 'a');
      await row.getByText(/附件已替换/).waitFor();
      expectPosts();
      assert.deepEqual(uploads, []);
    }
    await retry.click();
  }
  await drained(page);
  await page.waitForFunction(() => !window.session.state.streaming);
  expectPosts(caption);
  assert.deepEqual(uploads, [['a', scenario === 'reselect' ? 'moved.txt' : 'brief.txt', original]]);
  await page.close();
}

const browser = await chromium.launch(options);
const directory = await mkdtemp(join(tmpdir(), 'being-queue-'));
let persistent;
try {
  persistent = await chromium.launchPersistentContext(directory, options);
  const blocker = persistent.pages()[0];
  await blocker.goto(new URL('/health', url).href);
  const initial = await open(persistent, true);
  await queue(initial, true, blocker);
  await finishFirst(initial);
  for (let i = 0; i < 2; i++) {
    await initial.reload();
    if (i === 0) await blocker.close();
    await select(initial, 'a');
    await paused(initial).first().waitFor();
    assert.equal(
      await initial.evaluate(() =>
        Object.keys(sessionStorage).some((key) => key.startsWith('beings:pending-queue-edit:')),
      ),
      false,
    );
    expectPosts();
  }
  await persistent.close();
  persistent = await chromium.launchPersistentContext(directory, options);
  const reopened = await open(persistent, true);
  await reopened.setViewportSize({ width: 375, height: 680 });
  await paused(reopened).first().waitFor();
  await reopened.locator('.composer-queue-item').hover();
  await reopened.locator('.composer-queue-preview-trigger').click();
  await reopened.getByRole('dialog').filter({ hasText: 'old' }).waitFor();
  await reopened.keyboard.press('Escape');
  await reopened.getByRole('button', { name: '取消排队：old' }).click({ trial: true });
  await resume(reopened);
  await confirm(reopened);
  await drained(reopened);
  expectPosts('new');
  await reopened.close();
  // A persistent profile exercises Chromium's actual IndexedDB blob writes.
  for (const scenario of ['intact', 'restore', 'reselect', 'cancel'])
    await queuedDocument(persistent, scenario);
  console.log('PASS: queued documents survive source restoration, reselection and cancellation');
  await persistent.close();
  persistent = undefined;

  for (const scenario of ['reload', 'switch', 'save', 'escape', 'cancel', 'stale', 'race']) {
    const context = await browser.newContext();
    // Force stale local copies to compete in IndexedDB even without peer notifications.
    if (scenario === 'race' || scenario === 'stale')
      await context.addInitScript(() => {
        window.BroadcastChannel = undefined;
      });
    const page = await open(context);
    await queue(page, scenario !== 'race');
    if (scenario === 'reload') {
      await page.reload();
      await paused(page).first().waitFor();
      first.end(reply);
      const peer = await open(context);
      await paused(peer).first().waitFor();
      await peer.close();
      await page.reload();
      await resume(page);
      await page.getByRole('button', { name: '取消排队', exact: true }).click();
      await editing(page).waitFor({ state: 'detached' });
      expectPosts();
    } else if (scenario === 'switch') {
      await select(page, 'b');
      first.end(reply);
      await page.getByRole('textbox', { name: '消息输入框' }).waitFor();
      await select(page, 'a');
      await resume(page);
      await confirm(page);
      await page.getByRole('textbox', { name: '消息输入框' }).waitFor();
      assert.equal(
        await page.locator('#input').evaluate((el) => el.editor.getMarkdown()),
        'unrelated draft',
      );
      expectPosts('new');
    } else {
      racing = scenario === 'race';
      if (scenario === 'save' || scenario === 'escape') await finishFirst(page);
      if (scenario === 'cancel') {
        // Release the original stream while the peer is still loading history.
        await context.route(
          '**/api/history?*',
          async (route) => {
            await finishFirst(page);
            await route.continue();
          },
          { times: 1 },
        );
      }
      const peer = await open(context);
      if (scenario === 'race') {
        await peer.getByRole('button', { name: '停止处理', exact: true }).waitFor();
        first.end(reply);
        await drained(page);
        expectPosts('old');
        racing.end(reply);
      } else {
        if (scenario === 'stale') first.end(reply);
        await paused(peer).first().waitFor();
        assert.ok(first.writableEnded, 'the first stream finished before the peer resumed');
        expectPosts();
        if (scenario === 'cancel') {
          await page.getByRole('button', { name: '取消排队', exact: true }).click();
          await editing(page).waitFor({ state: 'detached' });
          await drained(peer);
          expectPosts();
        } else if (scenario === 'stale') {
          await peer.getByRole('button', { name: '取消排队：old' }).click();
          await drained(peer);
          await editing(page).press('Enter');
          await editing(page).waitFor({ state: 'detached' });
          await page.reload();
          await page.locator('#input').waitFor();
          await drained(page);
          expectPosts();
        } else {
          await confirm(page, scenario === 'save' ? 'Enter' : 'Escape');
          await drained(peer);
          expectPosts(scenario === 'save' ? 'new' : 'old');
        }
      }
    }
    await context.close();
  }
  assert.deepEqual(errors, []);
  console.log(
    'PASS: paused edits survive reload, cold start and room changes; single-owner queue delivery, Escape and cancellation across tabs',
  );
} finally {
  await persistent?.close();
  await browser.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(directory, { recursive: true, force: true });
}
