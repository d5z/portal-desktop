// node tests/web-scenes-pb22.mjs from repository root. No server or on-disk build.
import assert from 'node:assert/strict';
import { build } from 'vite';
import { chromium } from 'playwright';
import { resolve } from 'node:path';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';

const origin = 'https://pb22.test';
const key =
  'town-web:scenes:' + origin + '/account/user/chat-id#' + encodeURIComponent(origin + '/');
const { output } = await build({
  configFile: false,
  envFile: false,
  root: 'web',
  publicDir: false,
  logLevel: 'error',
  define: { PORTAL_DESKTOP_HOME_DEV: 'false' },
  esbuild: { jsx: 'automatic' },
  build: {
    write: false,
    minify: false,
    target: 'esnext',
    rollupOptions: { input: ['index', 'conversation'].map((n) => resolve('web', n + '.html')) },
  },
});
const assets = new Map(output.map((item) => ['/' + item.fileName, item.code ?? item.source]));
const browser = await chromium.launch({ channel: 'chrome' });
console.log(
  new Date().toISOString(),
  execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  process.version,
  process.platform,
  browser.version(),
);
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
const x = '星河计划',
  y = '青禾计划',
  z = '山海计划';
const picker = (p) => p.getByRole('button', { name: '查看历史对话', exact: true });
const frame = (p) => p.frameLocator('iframe[src*="conversation.html"]');
const read = (p) => p.evaluate((k) => JSON.parse(localStorage.getItem(k)).scenes, key);
const label = (s) => s.scene_meta.scene_label;
const id = (s) => s.scene_id;
const entries = (scenes) => scenes.map((s) => [id(s), label(s)]).sort();
async function prepare(p, name, remove) {
  await picker(p).click();
  if (remove) {
    await p.locator('[data-scene-id="' + remove + '"] + button').press('Enter');
    return p.locator('dialog[open] footer button').last();
  }
  await p.locator('[popover]:popover-open button[aria-haspopup="dialog"]').first().click();
  await p.locator('dialog[open] input[name=name]').fill(name);
  return p.locator('dialog[open] button[type=submit]');
}

async function run(mode) {
  console.log('CASE', mode);
  const context = await browser.newContext({ locale: 'zh-CN', serviceWorkers: 'block' });
  context.setDefaultTimeout(7000);
  const rows = [],
    errors = [];
  await context.routeWebSocket('**/*', (ws) => ws.close());
  await context.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== origin) return route.abort();
    const path = u.pathname === '/' ? '/index.html' : u.pathname;
    if (assets.has(path))
      return route.fulfill({
        body: Buffer.from(assets.get(path)),
        contentType:
          { html: 'text/html', css: 'text/css', js: 'text/javascript', svg: 'image/svg+xml' }[
            path.split('.').pop()
          ] || 'application/octet-stream',
      });
    if (path.endsWith('/api/history'))
      return route.fulfill({
        json: { messages: rows.filter((r) => r.seq > Number(u.searchParams.get('after'))) },
      });
    if (path.endsWith('/api/stream/active')) return route.fulfill({ status: 204 });
    if (path.endsWith('/api/status'))
      return route.fulfill({ json: { being_name: 'Demo', sbs_enabled: false } });
    return route.fulfill({ json: replies[path] ?? {} });
  });
  const tabs = await Promise.all([context.newPage(), context.newPage()]);
  const [a, b] = tabs;
  for (const p of tabs) p.on('pageerror', (e) => errors.push(e.message));
  try {
    await a.goto(origin + '/#settings');
    await a.locator('#settings-tab-appearance').click();
    await a.locator('#enable-scene-creation').check();
    await a.locator('#close-client-settings').click();
    await b.goto(origin);
    await Promise.all(tabs.map((p) => frame(p).locator('#input').waitFor()));
    const initial = await read(a);
    assert.equal(initial.length, 1);
    assert.deepEqual(await read(b), initial);
    console.log('main', entries(initial));
    const deleting = mode.includes('delete');
    let old;
    if (deleting) {
      await (await prepare(a, z)).click();
      await picker(a).filter({ hasText: z }).waitFor();
      initial.push((await read(a))[1]);
      assert.equal(label(initial[1]), z);
      await (await prepare(a, '旧计划')).click();
      await picker(a).filter({ hasText: '旧计划' }).waitFor();
      old = (await read(a))[2];
      assert.equal(label(old), '旧计划');
      await b.reload();
      await frame(b).locator('#input').waitFor();
    }
    const before = await read(a);
    assert.deepEqual(before, await read(b));
    const removeFirst = mode === 'delete-create';
    const [first, second] = await Promise.all([
      mode === 'serial' ? null : prepare(a, x, removeFirst && id(old)),
      prepare(b, y, mode === 'create-delete' && id(old)),
    ]);
    // Observe the browser's native storage operations without modifying arguments or results.
    await Promise.all(
      tabs.map((p) =>
        p.evaluate((k) => {
          window.writes = [];
          const set = Storage.prototype.setItem;
          Storage.prototype.setItem = function (name, value) {
            const result = set.apply(this, arguments);
            if (name === k) window.writes.push(JSON.parse(value));
            return result;
          };
        }, key),
      ),
    );
    if (mode === 'simultaneous') await Promise.all([first.click(), second.click()]);
    else if (mode === 'serial') {
      await second.click();
      await picker(b).filter({ hasText: y }).waitFor();
      assert.deepEqual((await read(a)).map(label), [label(initial[0]), y]);
      await (await prepare(a, x)).click();
    } else {
      const session = await context.newCDPSession(a);
      await session.send('Debugger.enable');
      await a.evaluate((k) => {
        const get = Storage.prototype.getItem;
        Storage.prototype.getItem = function (name) {
          const result = get.apply(this, arguments);
          if (name === k) {
            Storage.prototype.getItem = get;
            // Stop once after the native read and before the caller can write.
            debugger;
          }
          return result;
        };
      }, key);
      const paused = once(session, 'Debugger.paused', { signal: AbortSignal.timeout(6000) });
      const click = first.click().then(
        () => null,
        (e) => e,
      );
      // Release independently of either form completing, even on a failed assertion.
      const timer = setTimeout(() => session.detach().catch(() => {}), 10000);
      try {
        await paused;
        const held = await b.evaluate(
          async (k) => (await navigator.locks.query()).held.filter((l) => l.name === k),
          key,
        );
        assert.equal(held.length, 1);
        assert.equal(held[0].mode, 'exclusive');
        await second.click();
        await b.waitForFunction(
          async (k) => (await navigator.locks.query()).pending.some((l) => l.name === k),
          key,
          { timeout: 3000, polling: 30 },
        );
        const locks = await b.evaluate(async () => navigator.locks.query());
        const pending = locks.pending.filter((l) => l.name === key);
        assert.deepEqual(
          locks.held.filter((l) => l.name === key),
          held,
        );
        assert.equal(pending.length, 1);
        assert.notEqual(pending[0].clientId, held[0].clientId);
        assert.deepEqual(await read(b), before);
        assert.deepEqual(await b.evaluate(() => window.writes), []);
        console.log('A paused after native read; B pending; directory unchanged', held, pending);
      } finally {
        await session.detach().catch(() => {});
        clearTimeout(timer);
      }
      assert.equal(await click, null);
    }
    await Promise.all(tabs.map((p) => p.locator('dialog[open]').waitFor({ state: 'hidden' })));
    const writes = await Promise.all(tabs.map((p) => p.evaluate(() => window.writes)));
    assert.deepEqual(
      writes.map((w) => w.length),
      [1, 1],
    );
    const [wa, wb] = writes.map((w) => w[0]);
    const added = (w, name) => {
      const scene = w.scenes.find((s) => id(s) === w.active);
      assert.equal(label(scene), name);
      return scene;
    };
    const expected = [...initial];
    if (!removeFirst) expected.push(added(wa, x));
    if (mode !== 'create-delete') expected.push(added(wb, y));
    assert.equal(new Set(expected.map(id)).size, expected.length);
    if (old) assert.ok(!expected.map(id).includes(id(old)));
    console.log('native writes A,B', JSON.stringify([wa, wb].map((w) => entries(w.scenes))));
    if (mode !== 'simultaneous') {
      const serial = mode === 'serial';
      const intermediate = removeFirst
        ? initial
        : [...before, serial ? expected[2] : expected[initial.length]];
      assert.deepEqual(entries((serial ? wb : wa).scenes), entries(intermediate));
      assert.deepEqual(entries((serial ? wa : wb).scenes), entries(expected));
    }
    for (const scene of expected)
      rows.push({
        role: 'user',
        seq: rows.length + 1,
        scene_id: id(scene),
        content: 'PB22-' + id(scene),
      });
    await Promise.all(tabs.map((p) => p.reload()));
    for (const [index, p] of tabs.entries()) {
      await frame(p).locator('#input').waitFor();
      assert.deepEqual(entries(await read(p)), entries(expected));
      for (const scene of [...expected.slice(1), expected[0]]) {
        await picker(p).click();
        const options = p.locator('[popover]:popover-open [data-scene-id]');
        assert.deepEqual(
          (await options.evaluateAll((nodes) => nodes.map((n) => n.dataset.sceneId))).sort(),
          expected.map(id).sort(),
        );
        const choice = p.locator('[popover]:popover-open [data-scene-id="' + id(scene) + '"]');
        assert.ok((await choice.innerText()).includes(label(scene)));
        await choice.click();
        await picker(p)
          .filter({ hasText: label(scene) })
          .waitFor();
        const messages = frame(p).locator('#messages');
        await messages.getByText('PB22-' + id(scene), { exact: true }).waitFor();
        const content = await messages.innerText();
        for (const other of expected)
          assert.equal(content.includes('PB22-' + id(other)), other === scene);
        console.log('OPEN', index ? '乙' : '甲', label(scene), id(scene), 'unique message visible');
      }
    }
    assert.deepEqual(errors, []);
    console.log('PASS', mode);
  } catch (e) {
    console.log(errors, (await a.locator('body').innerText()).slice(0, 400));
    throw e;
  } finally {
    await context.close();
  }
}
try {
  for (const mode of ['locked', 'simultaneous', 'serial', 'delete-create', 'create-delete'])
    await run(mode);
} finally {
  await browser.close();
}
