// Independent browser test against an already running Vite server. No account or remote writes.
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
const origin = 'http://127.0.0.1:5174';
const browser = await chromium.launch({
  channel: process.env.PORTAL_TEST_BROWSER_CHANNEL || 'chrome',
});
try {
  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1240, height: 820 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const kit = {
    name: 'Cloud Demo',
    release_id: 'release',
    kit_id: 'cloud',
    runtimes: ['cloud'],
    installation_ids: ['installed'],
    availability: 'listed',
    description: 'Demo',
  };
  const tool = {
    component_id: 'cmp',
    connection_id: 'acc',
    export: 'read.items',
    description: 'read demo',
    read_only: true,
    enabled: false,
    account_authorized: true,
    revision: 1,
    contract_digest: 'digest',
  };
  let missing = '',
    write;
  const replies = {
    '/auth/session': {
      authenticated: true,
      expires_at: new Date(Date.now() + 600000).toISOString(),
      user_id: 'user',
    },
    '/v1/me': {
      user: { id: 'user' },
      being: { id: 'profile', being_id: 'chat-id', display_name: 'Demo' },
    },
    '/v1/me/eligibility': { state: 'active', can_redeem: false },
    '/v1/me/onboarding': { status: 'linked', being_id: 'chat-id' },
    '/v1/me/first-use': { being_id: 'chat-id', version: '1', requires_read: false },
    '/v1/me/feishu-bot': { being_id: 'chat-id', state: 'not_connected' },
    '/v1/me/feishu-cli': {
      being_id: 'chat-id',
      binding: 'a'.repeat(64),
      state: 'connected',
      account: 'Cloud user',
      app_id: 'cli_cloudtest',
      connection_id: '10000000-0000-4000-8000-000000000000',
      enabled: [],
      pending: [],
    },
    '/v1/me/app-catalog': {
      enabled: true,
      items: [
        kit,
        {
          ...kit,
          name: 'Local Demo',
          kit_id: 'local',
          release_id: 'local',
          runtimes: ['local'],
          installation_ids: [],
        },
      ],
    },
    '/v1/me/kit-installations': {
      items: [
        { id: 'installed', root_release_id: 'release', kit_id: 'cloud', desired_state: 'enabled' },
      ],
    },
    '/v1/me/app-catalog/release': {
      kind: 'cloud_connector',
      app: kit,
      connector: { accounts: [{ id: 'acc', usable: true, installation_ids: ['installed'] }] },
    },
    '/v1/me/kit-installations/installed': {
      id: 'installed',
      root_release_id: 'release',
      status: 'ready',
      desired_state: 'enabled',
    },
    '/v1/me/kit-installations/installed/being-access': {
      enabled: true,
      being_profile_id: 'profile',
    },
    '/v1/me/kit-installations/installed/connector-tools': [tool],
  };
  await page.route('**/*', (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      path = url.pathname;
    if (path.endsWith('/api/grove')) {
      return route.fulfill({
        json: {
          kits: [
            {
              id: '1',
              name: 'cursor',
              description:
                'Cursor Agent SDK — create, send, manage AI coding agents. ' +
                '支持会话管理与任务查询。'.repeat(12),
            },
            { id: '2', name: 'hand', description: '查看屏幕并与浏览器和桌面应用交互。' },
            {
              id: '3',
              name: 'support-gateway',
              description: '查询知识库、创建工单、分配任务，协助处理客户问题。',
            },
            {
              id: '4',
              name: 'codex-async',
              description:
                'Codex CLI with a durable asynchronous control plane. Return a job ID and check progress later.',
            },
          ],
        },
      });
    }
    if (url.origin !== origin) return route.abort();
    if (path === '/web-config.json')
      return route.fulfill({
        json: {
          mode: 'server',
          apiBase: '',
          portalBase: origin + '/',
          accountBase: origin + '/',
          homeApi: origin + '/',
          issuer: origin + '/oidc/',
          clientId: 'web-test',
        },
      });
    if (path.startsWith('/v1/') || path.startsWith('/auth/')) {
      if (missing === 'both' && /\/(kit-installations|app-catalog)$/.test(path))
        return route.fulfill({ status: 404 });
      if (missing && path.endsWith(missing)) return route.fulfill({ status: 404 });
      if (request.method() === 'PUT' && path.endsWith('/connector-tools')) {
        write = request.postDataJSON();
        return route.fulfill({ json: { ...tool, enabled: true } });
      }
      return route.fulfill({ json: replies[path] ?? {} });
    }
    if (request.method() !== 'GET') return route.abort();
    return route.continue();
  });
  await page.goto(origin + '/#settings');
  const apps = page.locator('#settings-tab-apps');
  await apps.click();
  const panel = page.locator('#settings-panel-apps');
  const text = (name) => panel.getByText(name, { exact: true });
  await text('Cloud Demo').waitFor();
  const heading = page.locator('#web-settings-heading');
  const detailBack = page.locator('.settings-page-back');
  await text('飞书 · Bot 与 CLI').click();
  await text('我的飞书账号（CLI）').click();
  await text('Cloud user').waitFor();
  assert.equal(await heading.innerText(), '应用详情');
  assert.equal(await panel.locator('.web-app-back').count(), 0);
  assert.equal(await text('本地连接').isDisabled(), true);
  assert.equal(await text('云端托管').getAttribute('aria-checked'), 'true');
  for (const width of [1240, 390, 320]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(await detailBack.isVisible());
    assert.ok(await text('请使用桌面客户端').isVisible());
    assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  }
  await detailBack.click();
  await text('Cloud Demo').waitFor();
  assert.equal(await heading.textContent(), '应用');
  assert.equal(await detailBack.count(), 0);
  await page.setViewportSize({ width: 1240, height: 820 });
  await text('本地').click();
  await text('Local Demo').waitFor();
  assert.equal(await text('Cloud Demo').count(), 0);
  assert.equal(await text('请用客户端').isEnabled(), false);
  await text('云端').click();
  assert.equal(await text('Local Demo').count(), 0);
  await text('Cloud Demo').click();
  assert.equal(await panel.locator('.web-app-detail a').count(), 0);
  const summary = panel.locator('.connector-tools-toggle');
  await summary.getByText('已启用 0/1 个').waitFor();
  assert.equal(await summary.getAttribute('aria-expanded'), 'false');
  await summary.click();
  const toolSearch = panel.getByRole('searchbox', { name: '搜索工具' });
  await toolSearch.fill('unknown-tool');
  assert.equal(await panel.getByRole('switch').count(), 0);
  await toolSearch.fill('items read');
  const toggle = panel.getByRole('switch', { name: 'read.items' });
  await toggle.click();
  await summary.getByText('已启用 1/1 个').waitFor();
  assert.equal(await toggle.isChecked(), true);
  assert.equal(write.being_profile_id, 'profile');
  assert.equal(write.enabled, true);
  const backToApps = panel.getByRole('button', { name: '返回应用列表' });
  for (const width of [280, 320, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const rect = await backToApps.boundingBox();
    assert.ok(rect.width >= 44 && rect.height >= 44);
    assert.ok(
      await panel
        .locator('.connector-detail-heading')
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    );
  }
  await backToApps.click();
  await text('Cloud Demo').waitFor();
  await page.locator('#settings-tab-general').click();
  await page.setViewportSize({ width: 390, height: 844 });
  const dialog = page.locator('#client-settings-dialog');
  const nav = dialog.locator('.settings-tabs');
  await page.evaluate(() => window.dispatchEvent(new Event('appinstalled')));
  await dialog.getByText('已添加到设备').waitFor();
  for (const width of [280, 304, 390, 720]) {
    await page.setViewportSize({ width, height: 844 });
    await page.locator('#settings-tab-general').click();
    await page.mouse.move(0, 0);
    assert.ok(
      await nav.evaluate((el) => el.clientHeight <= 48 && el.scrollHeight <= el.clientHeight + 1),
    );
    assert.ok(
      await dialog
        .locator('.settings-inline-body')
        .evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    );
    assert.ok(await nav.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    if (process.env.SETTINGS_PREVIEW)
      await dialog.screenshot({ path: process.env.SETTINGS_PREVIEW + width + '.png' });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#web-language').selectOption('en');
  const largerText = await page.addStyleTag({
    content: '.settings-tabs button[role=tab] {font-size: 22px !important}',
  });
  await page.setViewportSize({ width: 280, height: 660 });
  assert.equal(await nav.locator('#settings-tab-shortcuts').count(), 1);
  for (const id of ['models', 'shortcuts', 'apps', 'general']) {
    const tab = page.locator('#settings-tab-' + id);
    await tab.click();
    if (id === 'shortcuts') {
      const row = dialog.locator('.shortcut-settings-row').first();
      const key = row.locator('.shortcut-record');
      const initial = await key.textContent();
      await key.click();
      await page.keyboard.press('Escape');
      assert.equal(await key.getAttribute('aria-pressed'), 'false');
      await key.click();
      await page.keyboard.press('Control+Shift+8');
      assert.match(await key.textContent(), /8/);
      await row.locator('.shortcut-reset').click();
      assert.equal(await key.textContent(), initial);
    }
    await tab.hover();
    await page.waitForFunction(
      () => {
        const el = document.querySelector('.settings-tabs [aria-selected=true]');
        const bounds = el.getBoundingClientRect();
        return (
          bounds.left >= -1 &&
          bounds.right <= window.innerWidth + 1 &&
          getComputedStyle(el).boxShadow === 'none'
        );
      },
      undefined,
      { timeout: 2000 },
    );
    assert.ok(
      await nav.evaluate(
        (el) =>
          el.scrollWidth > el.clientWidth &&
          [...el.querySelectorAll('button')].every(
            (btn) =>
              btn.scrollWidth <= btn.clientWidth + 1 && btn.scrollHeight <= btn.clientHeight + 1,
          ),
      ),
    );
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  }
  await largerText.evaluate((el) => el.remove());
  await page.locator('#web-language').selectOption('zh');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#settings-tab-general').press('End');
  await page.locator('#settings-panel-apps').waitFor();
  await page.locator('#settings-tab-apps').press('Home');
  await page.locator('#settings-panel-models').waitFor();
  assert.equal(await nav.locator('#settings-tab-town,#settings-tab-plugins').count(), 0);
  await dialog.locator('.mobile-settings-title button').click();
  const search = dialog.locator('.settings-nav-search input');
  await search.fill('通用');
  await search.press('Enter');
  await page.locator('#settings-panel-general').waitFor();
  missing = 'kit-installations';
  await apps.click();
  await text('Cloud Demo').waitFor();
  assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  missing = 'app-catalog';
  await panel.getByRole('button', { name: '刷新', exact: true }).click();
  await panel.locator('a[href*="kit-connector/release"]').waitFor();
  await text('已添加（1）').waitFor();
  missing = 'both';
  await panel.getByRole('button', { name: '刷新', exact: true }).click();
  await panel.getByRole('alert').waitFor();
  assert.equal(await panel.locator('.web-grove-directory').count(), 0);
  await page.setViewportSize({ width: 1240, height: 844 });
  await text('Grove 市集').waitFor();
  const card = panel.locator('summary').filter({ hasText: 'cursor' });
  await card.waitFor();
  assert.equal(await panel.getByText(/不包含账号连接状态/).count(), 0);
  for (const width of [820, 1240]) {
    await page.setViewportSize({ width, height: 844 });
    assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    assert.ok(
      await card
        .locator('small')
        .evaluate(
          (el) => el.scrollHeight > el.clientHeight && getComputedStyle(el).webkitLineClamp === '2',
        ),
    );
    await text('Grove 市集').click();
    if (process.env.APP_PREVIEW)
      await panel.screenshot({ path: process.env.APP_PREVIEW + width + '.png' });
    await card.press('Enter');
    await panel.locator('details[open] p').waitFor();
    await card.click();
    await panel.locator('details[open]').waitFor({ state: 'hidden' });
  }
  assert.equal(await text('已添加（1）').count(), 0);
  await text('本地').click();
  assert.equal(await panel.getByRole('alert').count(), 0);
  await text('云端').click();
  await panel.getByRole('link', { name: /打开 Being Home/ }).waitFor();
  assert.deepEqual(errors, []);
  console.log(
    'Passed desktop filters, local restrictions, cloud tools, mobile and partial responses.',
  );
} finally {
  await browser.close();
}
