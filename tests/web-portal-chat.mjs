// Run with an existing Web dev server. Only local frontend assets use the network.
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
  if (path.endsWith('/api/history')) return route.fulfill({ json: { messages: [] } });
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
  const unavailable = frame.getByRole('menuitem', { name: /Home 对话暂不支持上传附件/ });
  await unavailable.waitFor();
  assert.equal(await unavailable.isDisabled(), true);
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
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
