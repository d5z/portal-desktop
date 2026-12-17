// Run against the local Web development server. All Loom and Home traffic is intercepted.
import { chromium, firefox, webkit } from 'playwright';
import assert from 'node:assert/strict';
const origin = 'http://127.0.0.1:5174',
  endpoint = origin + '/fixture',
  release = '11111111-1111-4111-8111-111111111111',
  url = 'https://home.beings.town/#kit-connector/' + release;
async function run(browser) {
  const b = await browser.launch(),
    p = await b.newPage({ viewport: { width: 1260, height: 820 } });
  p.setDefaultTimeout(15000);
  const errors = [];
  let bad = false,
    installed = false,
    writes = 0;
  p.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
  await p.context().route('**/*', (route) => {
    const req = route.request(),
      u = new URL(req.url()),
      path = u.pathname;
    if (u.origin === origin && !path.startsWith('/fixture')) return route.continue();
    if (u.hostname === 'home.beings.town') {
      assert.equal(req.headers().authorization, undefined);
      const tool = {
        connection_id: 'acc',
        component_id: 'c',
        contract_digest: 'test',
        export: 'make_task',
        description: 'Demo',
        revision: 1,
        enabled: false,
        read_only: false,
        account_authorized: true,
      };
      if (req.method() === 'PUT') {
        writes++;
        assert.equal(req.postDataJSON().confirm_write, true);
      }
      let json = path.endsWith('/connector-tools')
        ? req.method() === 'PUT'
          ? { ...tool, enabled: true }
          : [tool]
        : path.endsWith('/being-access')
          ? { enabled: true, being_profile_id: 'profile' }
          : path.endsWith('/kit-installations/inst')
            ? { id: 'inst', root_release_id: release, desired_state: 'enabled', status: 'ready' }
            : path === '/v1/me'
              ? { user: { id: 'a' }, being: { id: 'profile' }, computer_enabled: true }
              : path.endsWith('/heart')
                ? { configured: true, origin, heart_being_id: bad ? 'bad' : 'fixture' }
                : path.endsWith('/computer')
                  ? { id: 'test', status: 'running', generation: 1, being_profile_id: 'profile' }
                  : path.endsWith('/browser')
                    ? { ready: true }
                    : path.endsWith('/desktop-ticket')
                      ? {
                          ticket: 'demo',
                          expires_at: new Date(Date.now() + 60000).toISOString(),
                          connect_url: 'https://home.beings.town/desktop/connect?ticket=demo',
                        }
                      : path.endsWith('/app-catalog')
                        ? {
                            enabled: true,
                            items: [{ ...kit, installation_ids: ['inst'] }],
                            next_after: null,
                          }
                        : {
                            kind: 'cloud_connector',
                            app: { ...kit, installation_ids: installed ? ['inst'] : [] },
                            connector: {
                              methods: ['oauth2'],
                              accounts: [{ id: 'acc', usable: true, installation_ids: ['inst'] }],
                            },
                          };
      if (path.endsWith('/kit-installations')) {
        assert.equal(u.searchParams.get('limit'), '50');
        json = {
          items: [{ id: 'inst', desired_state: 'enabled', root_release_id: release }],
          next_after: null,
        };
      }
      if (path.endsWith('/files')) {
        json = { entries: [{ type: 'file', name: 'file.txt', path: 'file.txt', size: 4 }] };
      }
      return route.fulfill({
        json,
        headers: {
          'access-control-allow-origin': origin,
          'access-control-allow-credentials': 'true',
          'access-control-allow-headers': 'content-type,idempotency-key',
          'access-control-allow-methods': 'GET,POST,PUT',
        },
      });
    }
    if (path.endsWith('/api/history'))
      return route.fulfill({
        json: {
          messages:
            u.searchParams.get('after') > 0
              ? []
              : [
                  { role: 'user', content: 'Hello', seq: 1, scene_id: 'web-main' },
                  { role: 'being', content: '**Response**', seq: 2, scene_id: 'web-main' },
                  { role: 'being', content: url, seq: 3, scene_id: 'web-main' },
                ],
        },
      });
    return route.fulfill({ json: { being_name: 'Test', model: 'test', presets: [] } });
  });
  const kit = {
    name: 'Microsoft Teams',
    description: 'Test app',
    release_id: release,
    runtimes: ['shared'],
    availability: 'listed',
    installation_ids: [],
  };
  try {
    await p.goto(origin);
    await p.locator('#welcome button').click();
    await p.locator('dialog[open]').first().waitFor();
    await p.keyboard.press('Escape');
    await p.evaluate((endpoint) => {
      localStorage.setItem('town-web:connection', JSON.stringify({ endpoint, token: 'fixture' }));
      localStorage.setItem(
        'town-web:scenes:' + endpoint,
        JSON.stringify({
          active: 'web-main',
          scope: 'current',
          scenes: [
            { scene_id: 'web-main', scene_meta: { scene_label: 'Main', client: 'town-web' } },
          ],
        }),
      );
    }, endpoint);
    await p.evaluate(
      (theme) => localStorage.setItem('town-web:theme', theme),
      browser === webkit ? 'light' : 'dark',
    );
    await p.reload();
    const f = p.frameLocator('iframe');
    await f.locator('#input').waitFor();
    await f.locator('.message.being').first().waitFor();
    await f.locator('.chat-connector-card').first().waitFor();
    await f.getByText('Microsoft Teams', { exact: false }).first().waitFor();
    assert.equal(
      await f.locator('.message.being strong').filter({ hasText: 'Response' }).count(),
      1,
    );
    const newApp = p.waitForEvent('popup');
    await f.locator('.chat-connector-card button').last().click();
    const w = await newApp;
    await w.waitForURL(url);
    await w.close();
    await p.bringToFront();
    const dock = p.locator('.web-home-docked');
    await dock.waitFor();
    const before = await p.locator('.web-main').boundingBox();
    await p.locator('.web-home-trigger').click();
    await dock.waitFor({ state: 'hidden' });
    assert((await p.locator('.web-main').boundingBox()).width > before.width);
    await p.locator('.web-home-trigger').click();
    installed = true;
    await dock.locator('.being-avatar').waitFor();
    const tabs = dock.getByRole('tab');
    assert.equal(await tabs.count(), 3);
    await tabs.nth(1).click();
    await dock.locator('#web-home-content').getByRole('tab').nth(1).click();
    await dock.getByText('file.txt').first().waitFor();
    await tabs.first().click();
    await dock.locator('.web-being-group').last().getByRole('button').first().click();
    await p.locator('.connector-card').filter({ hasText: kit.name }).click();
    const sw = p.getByRole('switch', { name: 'make_task' });
    await sw.click();
    await p.keyboard.press('Escape');
    assert.equal(writes, 0);
    await sw.click();
    await p.locator('dialog[open] .primary').click();
    await p.locator('[role=switch][aria-checked=true]').waitFor();
    assert.equal(writes, 1);
    await p.keyboard.press('Escape');
    await tabs.nth(2).click();
    await p.locator('.being-computer button.being-computer-primary:enabled').waitFor();
    const popup = p.waitForEvent('popup');
    await p.locator('.being-computer button.being-computer-primary').click();
    let win = await popup;
    await win.waitForURL('**/desktop/connect?ticket=demo');
    await win.close();
    await p.bringToFront();
    await dock.locator('.dialog-heading .close').click();
    await dock.waitFor({ state: 'hidden' });
    for (const width of [1260, 390, 320]) {
      await p.setViewportSize({ width, height: 760 });
      await p.waitForTimeout(250);
      await f.locator('#input').click();
      await p.keyboard.type('Hello');
      const metrics = await f.locator('#input').evaluate((e) => ({
        value: e.innerText || e.value,
        focus: e === document.activeElement,
        overflow: document.documentElement.scrollWidth - innerWidth,
        box: e.getBoundingClientRect().width,
        card:
          document.querySelector('.chat-connector-card').getBoundingClientRect().right - innerWidth,
      }));
      assert(
        metrics.value.includes('Hello') &&
          metrics.focus &&
          metrics.overflow <= 1 &&
          metrics.box > 60 &&
          metrics.card <= 1,
      );
    }
    bad = true;
    await p.locator('.web-home-trigger').click();
    await p.locator('.web-home .web-catalog-error').filter({ hasText: /Being/ }).first().waitFor();
    assert.equal(await p.locator('.connector-card').count(), 0);
    assert.deepEqual(errors, []);
    console.log('PASS', browser.name());
  } finally {
    await b.close();
  }
}
await Promise.all([chromium, firefox, webkit].map(run));
