// Standalone browser fixture. No real Home credentials or cloud computers.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { compile } from 'sass';
import { build } from 'esbuild';
import { WebSocketServer } from 'ws';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
const require = createRequire(import.meta.url);
const serverJS = await build({
  entryPoints: ['web/computer-stream.ts'],
  platform: 'node',
  format: 'cjs',
  bundle: true,
  write: false,
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', serverJS.outputFiles[0].text)(
  mod,
  mod.exports,
  require,
);
const browserJS = await build({
  outdir: 'fixture',
  plugins: [
    {
      name: 'previewStyles',
      setup(builder) {
        builder.onLoad({ filter: /computer-preview\.module\.scss$/ }, ({ path }) => ({
          loader: 'local-css',
          contents: compile(path).css,
        }));
      },
    },
  ],
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
import {createRoot} from 'react-dom/client';
import Preview from './web/computer-preview';
const root=createRoot(document.getElementById('root'));
root.render(<figure className="being-computer"><div className="being-computer-screen"><button id="fallback">Open desktop</button><Preview portal={location.origin+'/'} user="owner" computer={{id:'vm',generation:1,being_profile_id:'p'}} open={()=>document.title='opened'} disabled={false}/></div><figcaption>Being</figcaption></figure>);
document.querySelector('#leave').onclick=()=>root.unmount();
`,
  },
  jsx: 'automatic',
  loader: { '.scss': 'empty', '.svg': 'dataurl' },
  bundle: true,
  write: false,
});
const listen = async (server) => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return 'http://127.0.0.1:' + server.address().port + '/';
};
let tickets = 0,
  states = 0;
let mode = 'rfb',
  image;
const actions = [];
const home = createServer(async (req, res) => {
  const json = (x) => res.end(JSON.stringify(x));
  if (req.url.startsWith('/portal/')) {
    assert.equal(req.headers.cookie, 'session=demo');
    assert.equal(req.headers['x-being-expected-user'], 'owner');
    if (req.url.endsWith('/desktop-ticket')) {
      tickets++;
      return json({
        ticket: 'demo',
        connect_url: '/desktop/connect?ticket=demo',
        expires_at: new Date(Date.now() + 60000).toISOString(),
      });
    }
    return json({
      id: 'vm',
      generation: mode === 'stale' ? 2 : 1,
      being_profile_id: 'p',
      status: 'running',
    });
  }
  if (req.url === '/desktop/connect?ticket=demo') {
    assert.equal(req.headers.cookie, undefined);
    return res
      .writeHead(303, {
        Location: '/desktop/vm/',
        'Set-Cookie':
          'bh_desktop=test; Secure; HttpOnly; SameSite=Strict; Max-Age=300; Path=/desktop',
      })
      .end();
  }
  assert.equal(req.headers.cookie, 'bh_desktop=test');
  if (req.url.endsWith('/control') || req.url.endsWith('/action')) {
    let body = '';
    for await (const chunk of req) body += chunk;
    const msg = JSON.parse(body);
    actions.push(msg.action);
    return json({
      can_control: msg.action !== 'release',
      lease_remaining_seconds: 60,
      view_mode: 'native',
      frame_width: 320,
      frame_height: 180,
    });
  }
  if (req.url.endsWith('/state'))
    return json({
      ready: ++states > 1,
      live_view: mode === 'rfb' ? { available: true, protocol: 'rfb' } : undefined,
    });
  assert.ok(req.url.endsWith('/frame'));
  res.writeHead(200, { 'Content-Type': 'image/jpeg' }).end(image);
});
const accountBase = await listen(home);
const wss = new WebSocketServer({ server: home });
wss.on('connection', (socket, req) => {
  assert.equal(req.url, '/desktop/vm/browser/stream');
  assert.equal(req.headers.cookie, 'bh_desktop=test');
  let phase = 0,
    pending = Buffer.alloc(0),
    frames = 0;
  socket.send(Buffer.from('RFB 003.008\n'));
  socket.on('message', (data) => {
    pending = Buffer.concat([pending, data]);
    while (pending.length) {
      if (phase === 0) {
        if (pending.length < 12) return;
        pending = pending.subarray(12);
        phase++;
        socket.send(Buffer.from([1, 1]));
      } else if (phase === 1) {
        pending = pending.subarray(1);
        phase++;
        socket.send(Buffer.alloc(4));
      } else if (phase === 2) {
        pending = pending.subarray(1);
        phase++;
        const init = Buffer.alloc(24);
        init.writeUInt16BE(320, 0);
        init.writeUInt16BE(180, 2);
        init[4] = 32;
        init[5] = 24;
        init[7] = 1;
        init.writeUInt16BE(255, 8);
        init.writeUInt16BE(255, 10);
        init.writeUInt16BE(255, 12);
        init[14] = 16;
        init[15] = 8;
        socket.send(init);
      } else {
        const type = pending[0];
        const length =
          type === 0
            ? 20
            : type === 2
              ? pending.length < 4
                ? Infinity
                : 4 + pending.readUInt16BE(2) * 4
              : type === 3
                ? 10
                : -1;
        assert(length > 0, 'RFB channel must not send keyboard, mouse or clipboard writes');
        if (pending.length < length) return;
        pending = pending.subarray(length);
        if (type === 3 && frames++ < 4) {
          const frame = Buffer.alloc(16 + 320 * 180 * 4);
          frame.writeUInt16BE(1, 2);
          frame.writeUInt16BE(320, 8);
          frame.writeUInt16BE(180, 10);
          for (let i = 16; i < frame.length; i += 4) {
            frame[i] = 100;
            frame[i + 1] = 170;
            frame[i + 2] = frames * 40;
          }
          socket.send(frame);
        }
      }
    }
  });
});
const workspace = compile('web/styles/_workspace.scss').css;
const server = createServer((req, res) => {
  if (req.url === '/preview.js')
    return res
      .writeHead(200, { 'Content-Type': 'text/javascript' })
      .end(browserJS.outputFiles[0].contents);
  res
    .writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'session=demo; Path=/; HttpOnly' })
    .end(
      `<!doctype html><style>${browserJS.outputFiles.find((f) => f.path.endsWith('.css')).text}
${workspace}
*{box-sizing:border-box}body{margin:0}.web-app{display:flex;height:100dvh}
.web-main{flex:1;min-width:0}
@media(max-width:1023px){.web-home-docked{flex:1;margin:0}.web-main,nav{display:none}}
</style>
<div class="web-app"><nav><button id="leave">leave</button></nav>
<main class="web-main"><input id="chat-view"></main>
<aside class="web-home web-home-docked"><div class="dialog-heading">Being Home</div>
<div class="dialog-body"><div class="being-profile">Profile</div><div class="web-home-content" id="root"></div></div></aside></div>
<script src="/preview.js"></script>`,
    );
});
const base = await listen(server);
mod.exports.attachComputerStream(server, { sites: [new URL(base)], accountBase });
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror', (e) => console.error(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') console.error(m.text().slice(0, 150));
  });
  await page.goto(base);
  await page.waitForSelector('[data-live=false] [role=status]');
  assert.equal(await page.locator('#fallback').isVisible(), false);
  await page.waitForFunction(
    () =>
      document.querySelector('[data-live=true] canvas')?.getContext('2d')?.getImageData(1, 1, 1, 1)
        .data[1] === 170,
  );
  assert.equal(await page.locator('#fallback').isVisible(), false);
  assert.equal(tickets, 1);
  const expand = page.locator('[data-live=true] button:visible');
  const column = page.locator('aside');
  const before = await column.boundingBox();
  await expand.click();
  await page.waitForSelector('[data-computer-expanded] canvas');
  assert.equal(wss.clients.size, 1);
  assert.equal(await page.locator(':modal').count(), 0);
  assert.deepEqual(await column.boundingBox(), before);
  const view = await page.locator('[data-computer-expanded]').boundingBox();
  assert.ok(
    Math.abs(view.height - before.height) < 4 && Math.abs(view.width - before.width) < 4,
    JSON.stringify({ view, before }),
  );
  await page.fill('#chat-view', 'still chatting');
  assert.equal(await page.locator('.being-profile').isVisible(), false);
  const split = page.locator('[data-computer-expanded] header button').first();
  const width = await page.locator('[data-computer-expanded]').evaluate((el) => el.clientWidth);
  await split.click();
  assert.ok(
    (await page.locator('[data-computer-expanded]').evaluate((el) => el.clientWidth)) > width,
  );
  await split.click();
  assert.equal(await page.inputValue('#chat-view'), 'still chatting');
  assert.ok(!actions.includes('claim'));
  await page.keyboard.press('Escape');
  await page.waitForSelector('section:not([data-computer-expanded]) canvas');
  assert.ok(await page.locator('.being-profile').isVisible());
  await expand.click();
  await page.locator('[data-computer-expanded] button:visible').last().click();
  await page.waitForSelector('[data-control=true]');
  const canvas = await page.locator('[data-computer-expanded] canvas').boundingBox();
  await page.mouse.click(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
  await page.keyboard.type('a');
  await page.locator('[data-computer-expanded] header button').last().click();
  await page.waitForSelector('section:not([data-computer-expanded]) canvas');
  assert.ok(actions.includes('claim'));

  const closed = once([...wss.clients][0], 'close');
  await page.click('#leave');
  await closed;
  assert.ok(actions.includes('native_click'), actions.join(','));
  assert.ok(actions.includes('native_type'), actions.join(','));
  assert.equal(actions.at(-1), 'release');
  image = await page.screenshot({ type: 'jpeg' });
  await page.setViewportSize({ width: 320, height: 620 });
  mode = 'jpeg';
  await page.reload();
  await page.waitForSelector('[data-live=true] img');
  await expand.click();
  assert.ok(
    await page
      .locator('[data-computer-expanded]')
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  );
  await page.keyboard.press('Escape');
  mode = 'stale';
  const ws = page.waitForEvent('websocket').then((s) => s.waitForEvent('close'));
  await page.reload();
  await ws;
  assert.equal(await page.locator('[data-live=false]').count(), 1);
  assert.equal(await page.locator('#fallback').isVisible(), false);
  const retry = page.locator('section .being-computer-primary');
  await retry.waitFor({ timeout: 14000 });
  mode = 'rfb';
  await retry.click();
  await page.waitForSelector('[data-live=true] canvas');
  console.log('Preview passed');
} finally {
  await browser.close();
  wss.close();
  server.close();
  home.close();
}
