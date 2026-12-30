// Independent test with an existing Web server. All account and chat requests are simulated.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
const origin = 'http://127.0.0.1:5174';
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage({
    hasTouch: true,
    locale: 'zh-CN',
    viewport: { width: 1320, height: 840 },
  });
  page.setDefaultTimeout(4500);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let running = false,
    main,
    other,
    sent;
  const me = {
    user: { id: 'user' },
    being: { id: 'profile', being_id: 'chat-id', display_name: 'Demo' },
    computer_enabled: true,
    lifecycle: { computer: 'unprovisioned', filesystem: 'enabled' },
    storage: { status: 'ready' },
  };
  const computerRequests = [];
  const replies = {
    '/auth/session': {
      authenticated: true,
      user_id: 'user',
      expires_at: new Date(Date.now() + 600000).toISOString(),
    },
    '/v1/me': me,
    '/v1/me/eligibility': { state: 'active', can_redeem: false },
    '/v1/me/onboarding': { status: 'linked', being_id: 'chat-id' },
    '/v1/me/first-use': {
      being_id: 'chat-id',
      version: '1',
      requires_read: false,
      read_at: '2026-12-18T00:00:00Z',
    },
    '/v1/me/initial-letter': { being_id: 'chat-id', version: '1', zh_cn: '你好', en: 'Hello' },
    '/v1/me/computer/browser': { ready: true },
    '/v1/me/computer/operations/op1': { id: 'op1', computer_id: 'vm', status: 'succeeded' },
  };
  await page.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname;
    if (url.origin !== origin) return route.abort();
    if (path === '/web-config.json') return route.fulfill({json:{
      mode:'server', apiBase:'', portalBase:origin+'/', accountBase:origin+'/',
      homeApi:origin+'/', issuer:origin+'/oidc/',clientId:'web-test'
    }});
    if (path.startsWith('/v1/me/computer')) {
      computerRequests.push(path);
      assert.equal(request.headers()['x-being-expected-user'], 'user');
      if (path.endsWith('/computer'))
        return me.lifecycle.computer === 'enabled'
          ? route.fulfill({
              json: {
                id: 'vm',
                being_profile_id: 'profile',
                generation: 1,
                status: running ? 'running' : 'stopped',
              },
            })
          : route.fulfill({ status: 404, json: { error: 'computer_not_initialized' } });
      if (path.endsWith('/ensure') || path.endsWith('/stop')) {
        assert.ok(request.headers()['idempotency-key']);
        running = path.endsWith('/ensure');
        if (running) me.lifecycle.computer = 'enabled';
        return route.fulfill({
          json: { operation: { id: 'op1', computer_id: 'vm', status: 'pending' } },
        });
      }
    }
    if (path.endsWith('/api/history')) {
      main ??= new URL(request.frame().url()).searchParams.get('scene_id');
      const rows = [
        { seq: 1, role: 'user', scene_id: main, content: '主对话内容' },
        { seq: 2, role: 'user', scene_id: 'other-device', content: '外部记录' },
        { seq: 3, role: 'user', content: '旧记录' },
      ];
      if (other) rows.push({ seq: 4, role: 'user', scene_id: other, content: '新对话内容' });
      return route.fulfill({
        json: { messages: rows.filter((row) => row.seq > Number(url.searchParams.get('after'))) },
      });
    }
    if (path.endsWith('/api/chat/stream')) {
      sent = request.postDataJSON();
      return route.fulfill({
        contentType: 'text/event-stream',
        body: 'event: content_block_delta\ndata: {"delta":{"text":"收到"}}\n\nevent: message_stop\ndata: {}\n\n',
      });
    }
    if (path.startsWith('/v1/') || path.startsWith('/auth/'))
      return route.fulfill({ json: replies[path] ?? {} });
    if (request.method() !== 'GET') return route.abort();
    return route.continue();
  });
  await page.goto(origin + '/#settings');
  await page.locator('#settings-tab-appearance').click();
  await page.locator('#enable-scene-creation').click();
  await page.locator('#close-client-settings').click();
  const button = (name) => page.getByRole('button', { name, exact: true });
  const picker = button('查看历史对话');
  const frame = page.frameLocator('.web-chat iframe');
  const msg = (text) => frame.locator('#messages').getByText(text, { exact: true });
  await msg('主对话内容').waitFor();
  await msg('旧记录').waitFor();
  assert.equal(await msg('外部记录').count(), 0);
  const chat = page.locator('.web-chat iframe');
  const source = await chat.getAttribute('src');
  const header = page.locator('#conversation-name');
  assert.equal(await header.textContent(), 'Demo');
  me.being.display_name = 'allen';
  await page.bringToFront();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await header.filter({ hasText: 'allen' }).waitFor();
  assert.equal(await page.locator('.web-monogram').textContent(), 'a');
  assert.equal(await page.locator('.being-profile h2').textContent(), 'allen');
  assert.equal(await chat.getAttribute('src'), source);
  await page.locator('#web-tab-computer').click();
  await page.getByText('云电脑尚未创建', { exact: true }).waitFor();
  await page.getByText('allen 的屏幕', { exact: true }).waitFor();
  assert.deepEqual(computerRequests, []);
  await button('创建并启动').click();
  await page.getByRole('region', { name: '云电脑实时画面' }).waitFor();
  assert.equal(computerRequests.filter((path) => path.endsWith('/ensure')).length, 1);
  await button('云电脑更多操作').click();
  page.once('dialog', async dialog => {
    assert.equal(dialog.type(), 'confirm');
    assert.match(dialog.message(), /停止云电脑/);
    await dialog.accept();
  });
  await button('停止云电脑…').click();
  await page.getByText('电脑正在休眠', { exact: true }).waitFor();
  await button('启动云电脑').waitFor();
  console.log('Portal computer status, ensure, polling and stop passed');
  await picker.click();
  await button('新建对话').click();
  await page.getByLabel('对话名称').fill('项目笔记');
  await page.locator('dialog[open] button[type=submit]').click();
  await picker.filter({ hasText: '项目笔记' }).waitFor();
  await msg('主对话内容').waitFor({ state: 'hidden' });
  const input = frame.locator('#input');
  await input.fill('测试消息');
  await input.press('Enter');
  for (let n = 0; n < 40 && !sent; n++) await new Promise((resolve) => setTimeout(resolve, 50));
  assert.ok(sent?.scene_id && sent.scene_id !== main);
  assert.equal(sent.scene_meta.scene_label, '项目笔记');
  other = sent.scene_id;
  await page.reload();
  await msg('主对话内容').waitFor();
  await msg('旧记录').waitFor();
  assert.equal(await msg('新对话内容').count(), 0);
  const search = button('搜索对话');
  const query = page.locator('#web-search input');
  const result = page.locator('.web-search-results button').filter({ hasText: '新对话内容' });
  await search.click();
  await query.fill('新对话内容');
  await result.waitFor();
  await query.press('Escape');
  await result.waitFor({ state: 'detached' });
  // A final page can already be in transit from the current frame when Escape is pressed.
  await frame.locator('html').evaluate(async (_, sceneId) => {
    const revision = new URLSearchParams(location.search).get('revision');
    parent.postMessage({
      type: 'beings:search-index', revision, query: '新对话内容',
      entries: [{ id: 'history-4', text: '新对话内容', sceneId }],
    }, location.origin);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, other);
  assert.equal(await result.count(), 0, 'Late results cannot repopulate a closed search');
  await search.click();
  assert.equal(await query.inputValue(), '新对话内容');
  await result.click();
  await msg('新对话内容').waitFor();
  await picker.press('ArrowDown');
  const first = page.locator(`[data-scene-id="${main}"]`);
  await first.and(page.locator(':focus')).waitFor();
  await first.press('Enter');
  await msg('主对话内容').waitFor();
  await first.waitFor({ state: 'detached' });
  console.log('Search dismissal, reopening, cross-scene jump and keyboard history switch passed');
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(await header.textContent(), 'allen');
  await picker.click();
  await page.locator('[data-scene-id="' + other + '"]').click();
  await msg('新对话内容').waitFor();
  assert.equal(await msg('旧记录').count(), 0);
  assert.equal(await msg('主对话内容').count(), 0);
  await picker.click();
  await button('删除对话：项目笔记').click();
  await button('确认删除').click();
  await msg('主对话内容').waitFor();
  await msg('旧记录').waitFor();
  assert.equal(await msg('新对话内容').count(), 0);
  assert.deepEqual(errors, []);
  console.log('Local scenes, send, reload, narrow switch, isolation and removal passed');
} finally {
  await browser.close();
}
