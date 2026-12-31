// Run with an existing Web dev server. Only local frontend assets use the network.
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
const origin = 'http://127.0.0.1:' + (process.env.PORTAL_TEST_PORT || '5174');
const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1340, height: 850 } });
page.setDefaultTimeout(9500);
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const replies = {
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
    user_id: 'user',
  },
  '/v1/me': {
    user: { id: 'user' },
    being: { id: 'profile', being_id: 'chat-id', display_name: 'Demo' },
    lifecycle: { computer: 'stopped', filesystem: 'enabled' },
  },
  '/v1/me/eligibility': { state: 'active', can_redeem: false },
  '/v1/me/onboarding': { status: 'linked', being_id: 'chat-id' },
  '/v1/me/first-use': {
    being_id: 'chat-id',
    version: '1',
    requires_read: false,
    read_at: '2026-12-18T00:00:00Z',
  },
  '/v1/me/initial-letter': { being_id: 'chat-id', version: '1', zh_cn: '你好', en: 'Hello' },
};
let lists = 0;
const contents = [];
let offline = true,
  receipts = 0,
  downloads = 0,
  rows = [];
const original = Buffer.from([0, 255, 13, 42]);
const paths = new Set();
await page.route('**/*', async (route) => {
  const req = route.request(),
    url = new URL(req.url()),
    path = url.pathname;
  if (url.origin !== origin) return route.abort();
  if (path in replies) return route.fulfill({ json: replies[path] });
  if (!/^\/(v1|auth)\//.test(path)) return route.continue();
  paths.add(path);
  if (path.endsWith('/api/stream/active')) return route.fulfill({ status: 204 });
  if (path.endsWith('/api/history')) {
    const after = Number(url.searchParams.get('after') || 0);
    return route.fulfill({ json: { messages: rows.filter((r) => r.seq > after) } });
  }
  if (path.includes('/api/attachment-messages/')) {
    receipts++;
    if (offline) return route.fulfill({ status: 429, json: { error: 'busy' } });
    return route.fulfill({
      json: {
        version: 1,
        message_id: path.split('/').pop(),
        channel: 'web',
        created_at: 1,
        delivery_status: 'accepted',
        scene_id: rows[0].scene_id,
        parts: [
          {
            type: 'attachment',
            name: '原件.bin',
            mime: 'application/octet-stream',
            size: 4,
            attachment_id: 'att_1',
            parse_status: 'done',
          },
        ],
      },
    });
  }
  if (path.endsWith('/api/attachments/att_1/content')) {
    downloads++;
    return route.fulfill({ body: original });
  }
  if (path === '/v1/me/files') {
    lists++;
    return route.fulfill({
      json: { entries: [{ path: '报告 #%.bin', name: '报告 #%.bin', type: 'file', size: 4 }] },
    });
  }
  if (path === '/v1/me/files/content') {
    contents.push(url.searchParams.get('path'));
    if (contents.length === 1) return route.fulfill({ status: 503, json: { error: 'busy' } });
    return route.fulfill({ body: original });
  }
  if (path.endsWith('/api/status'))
    return route.fulfill({ json: { being_name: 'Test', sbs_enabled: false } });
  return route.fulfill({ json: {} });
});
try {
  await page.goto(origin);
  const frame = page.frameLocator('iframe[src*="conversation.html"]');
  const input = frame.locator('#input');
  await input.waitFor();
  const add = frame.locator('.composer-add-trigger');
  await add.click();
  const download = frame.getByRole('menuitem', { name: /下载桌面端，发送附件/ });
  await download.waitFor();
  assert.equal(await download.isEnabled(), true);
  await input.press('Escape');
  for (const mime of ['text/plain', 'application/pdf', 'image/png']) {
    for (const type of ['paste', 'drop']) {
      const cancelled = await input.evaluate(
        (el, { type, mime }) => {
          const dt = new DataTransfer();
          dt.items.add(new File(['sample'], 'demo.' + mime.split('/')[1], { type: mime }));
          const opts = { cancelable: true, bubbles: true };
          const ev =
            type === 'paste'
              ? new ClipboardEvent('paste', { ...opts, clipboardData: dt })
              : new DragEvent('drop', { ...opts, dataTransfer: dt });
          return !el.dispatchEvent(ev);
        },
        { type, mime },
      );
      assert.equal(cancelled, true, mime + ' ' + type);
    }
  }
  assert.ok(![...paths].some((x) => x.endsWith('/api/chat/stream')));
  assert.ok(![...paths].some((x) => x.includes('attachment')));
  console.log('PASS PB-128 paste and drop, no file uploads');
  await input.evaluate(() =>
    parent.postMessage(
      {
        type: 'beings:open-place',
        view: 'work',
        id: 'work_12345678-1234-1234-1234-123456789abc',
        revision: new URL(location.href).searchParams.get('revision'),
      },
      location.origin,
    ),
  );
  await page.getByRole('dialog', { name: '事项仅限桌面端使用' }).waitFor();
  await page.keyboard.press('Escape');
  console.log('PASS PB-132 work link opens guidance from current frame');
  // A second client has sent an attachment to the same conversation.
  const scene = await input.evaluate(() => new URL(location.href).searchParams.get('scene_id'));
  rows = [
    {
      seq: 1,
      scene_id: scene,
      role: 'user',
      content: '原件 Original',
      scene_meta: { client_ref: 'msg_' + 'a'.repeat(64) },
    },
  ];
  await page.reload();
  await input.waitFor();
  const retry = frame.locator('.message.user').getByRole('button', { name: /重试|重新加载/ });
  await retry.waitFor();
  // Resume the service only after the reader has exhausted its transient retries.
  offline = false;
  const old = receipts;
  await retry.click();

  const card = frame.locator('.message.user button').filter({ hasText: '原件' }).first();
  await card.waitFor();
  assert.equal(receipts, old + 1);
  const downloadEvent = page.waitForEvent('download', { timeout: 6500 });
  await card.click();
  const downloaded = await downloadEvent;
  assert.equal(downloaded.suggestedFilename(), '原件.bin');
  assert.deepEqual(await readFile(await downloaded.path()), original);
  assert.equal(downloads, 1);
  console.log('PASS PB-130 receipt retried once, exact original downloaded once');
  await page.getByText('资料库', { exact: true }).first().click();
  await page.getByText('工作区', { exact: true }).first().click();
  const entry = page.getByText('报告 #%.bin', { exact: true }).first();
  await entry.click({ button: 'right' });
  const before = lists;
  await page.getByText('下载', { exact: true }).last().click();
  const reDownload = page.getByRole('button', { name: '重试下载' });
  await reDownload.waitFor();
  assert.equal(contents.length, 1);
  const fileEvent = page.waitForEvent('download');
  await reDownload.click();
  const workspace = await fileEvent;
  assert.deepEqual(await readFile(await workspace.path()), original);
  assert.deepEqual(contents, ['报告 #%.bin', '报告 #%.bin']);
  assert.equal(lists, before);
  console.log('PASS PB-131 retry original path, no directory reload');

  // Keep receipts separate from POST attempts. A lost response can still
  // represent an accepted message whose history row is not yet visible.
  const attempts = [];
  const received = [];
  let failure;
  await page.route(origin + '/v1/me/heart/chat/api/chat/stream', async (route) => {
    const { message, scene_id, scene_meta } = route.request().postDataJSON();
    const row = { role: 'user', scene_id, content: message, scene_meta };
    attempts.push(row);
    if (failure === 'reset') {
      received.push(row);
      return route.abort('connectionreset');
    }
    if (failure === 204) return route.fulfill({ status: 204 });
    if (failure) return route.fulfill({ status: failure, json: { error: 'fixture' } });
    received.push(row);
    rows.push({ ...row, seq: rows.length + 1 });
    const delta = JSON.stringify({ scene_id, delta: { text: '收到 ' + message } });
    return route.fulfill({
      contentType: 'text/event-stream',
      body: `event: content_block_delta\ndata: ${delta}\n\nevent: message_stop\ndata: ${JSON.stringify({ scene_id })}\n\n`,
    });
  });
  await page.goto(origin);
  for (const mode of [429, 'reset', 502, 503, 204]) {
    failure = mode;
    const text = '请确认明天的安排 ' + mode;
    const start = attempts.length;
    const posts = () => attempts.slice(start);
    const bubble = frame.locator('.message.user').filter({ hasText: text });
    const action = bubble.getByRole('button', {
      name: mode === 429 ? '重试' : '重新核对',
      exact: true,
    });
    await input.fill(text);
    await frame.locator('#send-btn').click();
    await action.waitFor();
    assert.equal(posts().length, 1);
    assert.equal(posts()[0].scene_id, scene);
    assert.match(posts()[0].scene_meta.client_ref, /^send_/);
    await page.reload();
    await action.waitFor();
    assert.equal(posts().length, 1);
    assert.equal(await input.evaluate((el) => el.editor.getMarkdown()), '');
    await input.fill('下一条草稿');
    failure = undefined;
    await action.click();
    if (mode !== 429) {
      const resend = bubble.getByRole('button', { name: '重发原文', exact: true });
      await resend.waitFor();
      assert.equal(posts().length, 1);
      if (mode === 'reset') {
        rows.push({ ...received.at(-1), seq: rows.length + 1 });
        await action.click();
      } else {
        await resend.click();
        const dialog = frame.getByRole('dialog', { name: '重发原文' });
        await dialog.getByText(text, { exact: true }).waitFor();
        await dialog.getByRole('button', { name: '已确认未送达，重发' }).click();
      }
    }
    await action.waitFor({ state: 'detached' });
    if (mode !== 'reset') await frame.getByText('收到 ' + text, { exact: true }).waitFor();
    assert.equal(await input.evaluate((el) => el.editor.getMarkdown()), '下一条草稿');
    await page.reload();
    await bubble.waitFor();
    assert.equal(await bubble.count(), 1);
    assert.equal(await action.count(), 0);
    const count = mode === 'reset' ? 1 : 2;
    assert.deepEqual(posts().map((row) => row.content), Array(count).fill(text));
    assert.equal(new Set(posts().map((row) => row.scene_meta.client_ref)).size, count);
    assert.equal(received.filter((row) => row.content === text).length, 1);
    console.log('PASS PB-61 Web', mode, { posts: posts().length, received: 1 });
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
