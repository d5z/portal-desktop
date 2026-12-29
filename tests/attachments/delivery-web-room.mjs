// Run from the checkout root. Bundle the real conversation document and simulate its parent.
import { strict as assert } from 'node:assert';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { build } from '../../scripts/renderer-build.mjs';

// node tests/attachments/delivery-web-room.mjs [before|after]
const phase = process.argv[2] ?? 'latest';
assert(['before', 'after', 'latest'].includes(phase));
const out = 'test-results/pb93-v2/web-room/' + phase;
await mkdir(out, { recursive: true });
const origin = 'http://127.0.0.1:7191';
const revision = 'synthetic-initial';
const history_scope = origin + '/account/user/chat-id#' + encodeURIComponent(origin + '/');
const query = new URLSearchParams({
  revision,
  history_scope,
  name: 'Demo',
  history_limit: '50',
  main_scene_id: 'room-A',
  scene_id: 'room-A',
  scene_label: 'A',
  scene_scope: 'current',
  scene_strict: '0',
});
const scenes = ['A', 'B'].map((id) => ({
  scene_id: 'room-' + id,
  scene_meta: { client: 'town-web', scene_label: id },
}));
const sha = (value) => createHash('sha256').update(value).digest('hex');
const bytes = 'QA-NORTH-V2\n合成件 北岸 第二版';
const file = {
  name: 'note.txt',
  path: 'north/note.txt',
  size: Buffer.byteLength(bytes),
  url: 'https://home.beings.town/v1/me/files/content?path=north%2Fnote.txt',
  content_type: 'text/plain',
  sha256: sha('QA-NORTH-V1\n合成件 北岸 第一版'),
};
const rows = [
  { seq: 1, role: 'user', scene_id: 'room-A', content: 'Room A only' },
  {
    seq: 2,
    role: 'assistant',
    scene_id: 'room-A',
    content: JSON.stringify({ type: 'being.files', version: 1, files: [file] }),
  },
  { seq: 3, role: 'user', scene_id: 'room-B', content: 'Room B only' },
];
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
    user_id: 'user',
    expires_at: new Date(Date.now() + 360000).toISOString(),
  },
  '/v1/me': {
    user: { id: 'user' },
    being: { id: 'profile', being_id: 'chat-id', display_name: 'Demo' },
    computer_enabled: true,
    storage_enabled: true,
    files_enabled: true,
    lifecycle: { computer: 'unprovisioned', filesystem: 'enabled' },
    storage: { status: 'ready' },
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
const bundle = await build({
  entryPoints: ['web/chat.tsx'],
  bundle: true,
  write: false,
  outdir: '/fixture',
  format: 'esm',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"' },
});
const browser = await chromium.launch({
  channel: 'chrome',
  args: ['--disable-background-networking'],
});
const results = {
  browser: browser.version(),
  revision,
  history_scope,
  receipt: file.sha256,
  disk: sha(bytes),
  errors: [],
  unexpected: [],
  records: [],
};
try {
  for (const [target, held] of [
    ['A', true],
    ['B', true],
    ['B', false],
  ]) {
    const id = (held ? 'held' : 'opened') + '-' + target;
    const record = { id, target, held, trace: [] };
    const trace = record.trace;
    results.records.push(record);
    const page = await browser.newPage({
      locale: 'zh-CN',
      viewport: { width: 1120, height: 800 },
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(7500);
    page.on('pageerror', (e) => {
      results.errors.push(e.message);
      console.error(e.message);
    });
    const gate = Promise.withResolvers(),
      released = Promise.withResolvers();
    let delay = false;
    await page.route('**/*', async (route) => {
      const u = new URL(route.request().url()),
        path = u.pathname;
      if (u.origin !== origin) {
        results.unexpected.push(u.origin);
        return route.abort();
      }
      if (path === '/')
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: `<!doctype html><style>body{margin:0}iframe{border:0; width:100vw;height:100vh}</style><iframe src="/conversation.html?${query}"></iframe><script>
        const frame=document.querySelector('iframe');
        const revision=${JSON.stringify(revision)};
        window.acks=[];
        window.addEventListener('message',e=>{
          if(e.source===frame.contentWindow&&e.origin===location.origin&&e.data?.revision===revision&&['beings:session-selected','beings:chat-refreshed'].includes(e.data.type)) acks.push(e.data)
        });
        window.post=msg=>frame.contentWindow.postMessage({...msg,revision},location.origin);
        </script>`,
        });
      if (path === '/conversation.html')
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><html lang="zh"><link rel="stylesheet" href="/chat.css"><div id="root"></div><script type="module" src="/chat.js"></script>',
        });
      const asset = bundle.outputFiles.find((f) => f.path.endsWith(path));
      if (asset)
        return route.fulfill({
          contentType: path.endsWith('.css') ? 'text/css' : 'text/javascript',
          body: Buffer.from(asset.contents),
        });
      trace.push(path + u.search);
      if (path.endsWith('/api/history'))
        return route.fulfill({
          json: { messages: rows.filter((r) => r.seq > Number(u.searchParams.get('after'))) },
        });
      if (path.endsWith('/api/stream/active')) return route.fulfill({ status: 204 });
      if (path === '/v1/me/files/content' && u.searchParams.get('path') === file.path) {
        const pending = delay;
        if (pending) {
          delay = false;
          trace.push('held');
          await gate.promise;
          trace.push('released');
        }
        try {
          await route.fulfill({ contentType: 'text/plain; charset=utf-8', body: bytes });
        } finally {
          if (pending) released.resolve();
        }
        return;
      }
      return route.fulfill({ json: replies[path] ?? {} });
    });
    await page.goto(origin);
    const frame = page.frames().find((f) => f.parentFrame());
    const card = frame.locator('[data-slot=file-card]');
    const modal = frame.locator('.web-file-dialog[open]');
    const body = modal.locator('.client-file-body pre');
    const frames = () =>
      frame.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() =>
              requestAnimationFrame(() => requestAnimationFrame(() => done(true))),
            ),
          ),
      );
    const snapshot = async (stage) => {
      await frames();
      const text = (await body.allTextContents())[0];
      const screenshot = id + '-' + stage + '.png';
      await page.screenshot({ path: out + '/' + screenshot, animations: 'disabled' });
      record[stage] = {
        screenshot,
        chat: await frame.locator('#messages').innerText(),
        dialogs: await modal.count(),
        cards: await card.count(),
        actual: text ? sha(text) : null,
        notice: (await modal.locator('[data-slot=delivery-version]').allTextContents()).join(''),
      };
    };
    try {
      await card
        .getByText(/源文件已变更/)
        .first()
        .waitFor();
      delay = held;
      const requested = held
        ? page.waitForRequest((r) => r.url().includes('/files/content'))
        : null;
      await card.locator('[data-slot=file-card-open]').click();
      if (held) await requested;
      else await body.waitFor();
      await snapshot('start');
      // Wrong revision must leave both the current room and its pending preview in place.
      await page.evaluate(
        (payload) =>
          document.querySelector('iframe').contentWindow.postMessage(payload, location.origin),
        {
          type: 'beings:session-select',
          scene: scenes[1],
          scenes,
          scope: 'current',
          revision: 'stale',
        },
      );
      await frames();
      assert.equal(await card.count(), 1);
      assert.equal(await modal.count(), 1);
      assert.deepEqual(await page.evaluate(() => window.acks), []);
      const scene = scenes.find((s) => s.scene_meta.scene_label === target);
      await page.evaluate((payload) => window.post(payload), {
        type: 'beings:session-select',
        scene,
        scenes,
        scope: 'current',
      });
      await page.waitForFunction((s) => window.acks.some((a) => a.sceneId === s), scene.scene_id);
      await frame
        .locator('#messages')
        .getByText('Room ' + target + ' only', { exact: true })
        .waitFor();
      await snapshot('selected');
      if (held) assert.ok(trace.includes('held'));
      trace.push('selected ' + target);
      gate.resolve();
      if (held) await released.promise;
      await snapshot('returned');
      const refreshAt = trace.length;
      await page.evaluate((id) => window.post({ type: 'beings:chat-refresh', id }), id);
      await page.waitForFunction(
        (id) => window.acks.some((a) => a.type === 'beings:chat-refreshed' && a.id === id && a.ok),
        id,
      );
      assert.ok(trace.slice(refreshAt).some((url) => url.includes('/api/history')));
      if (target === 'A') await body.waitFor();
      await snapshot('refreshed');
      record.acks = await page.evaluate(() => window.acks);
      const states = [record.selected, record.returned, record.refreshed];
      assert.ok(
        states.every(
          (s) =>
            s.chat.includes('Room ' + target + ' only') &&
            !s.chat.includes('Room ' + (target === 'A' ? 'B' : 'A') + ' only'),
        ),
      );
      assert.equal(record.start.dialogs, 1);
      assert.equal(record.start.actual, held ? null : sha(bytes));
      assert.equal(
        frame,
        page.frames().find((f) => f.parentFrame()),
      );
      assert.equal(trace.filter((path) => path === '/auth/session').length, 1);
      record.pass =
        target === 'A'
          ? record.refreshed.actual === sha(bytes) && record.refreshed.cards === 1
          : states.every((s) => !s.dialogs && !s.actual && !s.cards);
      console.log(
        id,
        record.pass,
        states.map((s) => [s.dialogs, s.actual?.slice(0, 8)]),
        record.acks,
      );
    } catch (e) {
      console.log(trace, (await frame.locator('body').innerText()).slice(0, 320));
      throw e;
    } finally {
      gate.resolve();
      await page.close();
    }
  }
  assert.deepEqual(results.errors, []);
  assert.deepEqual(results.unexpected, []);
  assert.deepEqual(
    results.records.filter((r) => !r.pass).map((r) => r.id),
    [],
  );
} finally {
  await browser.close();
  await writeFile(out + '/rooms.json', JSON.stringify(results, null, 2) + '\n');
}
