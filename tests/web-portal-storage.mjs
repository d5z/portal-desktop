// Run against the local Web dev server. All account responses are isolated fixtures.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const origin = 'http://127.0.0.1:' + (process.env.PORTAL_TEST_PORT || '5174');
const browser = await chromium.launch({ channel: 'chrome' });
try {
  for (const failure of ['access', 'getItem', 'removeItem', 'setItem', 'both', 'cleanup']) {
    const english = failure === 'access';
    const page = await browser.newPage({
      locale: english ? 'en-US' : 'zh-CN',
      serviceWorkers: 'block',
    });
    page.setDefaultTimeout(15000);
    const errors = [];
    const requests = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/web-config.json')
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
      if (!/^\/(auth|v1|oidc)\//.test(url.pathname)) return route.continue();
      requests.push(url.pathname);
      return route.fulfill({ status: 401, json: {} });
    });
    await page.addInitScript((failure) => {
      const storage = window.sessionStorage;
      let attempted = false;
      const deny = () => {
        throw new DOMException('Storage blocked', 'SecurityError');
      };
      Object.defineProperty(window, 'sessionStorage', {
        get: () => (failure === 'access' && !window.restored ? deny() : storage),
      });
      for (const op of ['getItem', 'setItem', 'removeItem']) {
        const original = Storage.prototype[op];
        Storage.prototype[op] = function (key, ...args) {
          if (this === storage && key.startsWith('portal-session:') && !window.restored) {
            if (op === 'setItem') attempted = true;
            if (
              failure === op ||
              (attempted && (failure === 'both' || (failure === 'cleanup' && op === 'removeItem')))
            )
              deny();
          }
          return original.call(this, key, ...args);
        };
      }
    }, failure);
    await page.goto(origin);
    const connect = page.locator('.welcome-connect');
    const message = page
      .getByRole('status')
      .filter({ hasText: english ? /session storage/i : /会话存储/ });
    await connect.waitFor();
    if (['access', 'getItem', 'removeItem'].includes(failure)) await message.waitFor();
    await connect.click();
    await message.waitFor();
    await connect.waitFor();
    assert.deepEqual(
      requests,
      failure === 'cleanup' ? ['/auth/session', '/auth/session/login'] : ['/auth/session'],
    );
    await page.evaluate(() => {
      window.restored = true;
    });
    await connect.click();
    await page.getByText(english ? /Could not open sign-in/ : /未能打开登录页/).waitFor();
    assert.equal(requests.at(-1), '/auth/session/login');
    assert.equal(requests.length, failure === 'cleanup' ? 3 : 2);
    assert.deepEqual(errors, []);
    console.log('PASS', failure);
    await page.close();
  }
} finally {
  await browser.close();
}
