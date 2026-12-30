// Standalone browser fixture. No real Home credentials or cloud computers.
import { createServer } from 'node:http';
import { once } from 'node:events';
import { compile } from 'sass';
import { build } from 'esbuild';
import { WebSocketServer } from 'ws';
import { chromium } from 'playwright';
import assert from 'node:assert/strict';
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
import Preview from './web/read-only-preview';
const api = new URLSearchParams(location.search).get('api');
const portal = {api,clientId:'web-test'};
if (location.search.includes('phone=1')) {
  const panel = document.querySelector('aside');
  const dialog = document.createElement('dialog');
  dialog.id = 'web-home-dialog';
  dialog.className = panel.className;
  dialog.append(...panel.childNodes);
  panel.replaceWith(dialog);
  dialog.showModal();
}
const root=createRoot(document.getElementById('root'));
root.render(<figure className="being-computer"><div className="being-computer-screen"><button id="fallback">Open desktop</button><Preview portal={portal} user="owner" computer={{id:'abc',generation:1,being_profile_id:'p'}} open={()=>document.title='opened'} disabled={false}/></div><figcaption>Being</figcaption></figure>);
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
let jpeg;
let created = 0,
  revoked = 0;
const privateBase = '/desktop/abc/browser/preview/';
const home = createServer(async (req, res) => {
  const json = (x) => res.end(JSON.stringify(x));
  if (req.url.startsWith(privateBase) || req.url === '/v1/me/computer/live-view-session') {
    assert.equal(req.headers.origin, new URL(base).origin);
    res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
    res.setHeader('Access-Control-Allow-Credentials', 'true');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'X-Being-Web-Client, X-Being-Expected-User, Content-Type',
    );
    if (req.method === 'OPTIONS') return res.writeHead(204).end();
    assert.equal(req.headers['x-being-web-client'], 'web-test');
    assert.equal(req.headers['x-being-expected-user'], 'owner');
    assert.match(req.headers.cookie, /session=demo/);
    if (req.url.endsWith('/live-view-session')) {
      created++;
      res.setHeader('Set-Cookie', 'view=bound; HttpOnly; SameSite=Strict; Path=/');
      return json({
        computer_id: 'abc',
        generation: 1,
        expires_at: new Date(Date.now() + 60000).toISOString(),
        base_url: privateBase,
        stream_url: privateBase + 'stream',
      });
    }
    assert.match(req.headers.cookie, /view=bound/);
    if (req.url.endsWith('/revoke')) {
      revoked++;
      return json({ revoked: true });
    }
    if (jpeg && req.url.endsWith('/frame'))
      return res.writeHead(200, { 'Content-Type': 'image/jpeg' }).end(jpeg);
    if (req.url.endsWith('/state'))
      return json({ can_control: false, live_view: { protocol: 'rfb', available: !jpeg } });
    assert.fail('Unexpected preview operation');
  }
  res.writeHead(404).end();
});
const accountBase = await listen(home);
const wss = new WebSocketServer({ server: home });
wss.on('connection', (socket, req) => {
  if (req.url === privateBase + 'stream') {
    assert.equal(req.headers.origin, new URL(base).origin);
    assert.equal(req.headers['x-being-web-client'], undefined);
    assert.match(req.headers.cookie, /view=bound/);
    assert.match(req.headers.cookie, /session=demo/);
    assert.equal(socket.protocol, 'binary');
  } else assert.fail('Unexpected WebSocket path');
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
const browser = await chromium.launch({ channel: 'chrome' });
try {
  const direct = await browser.newPage();
  direct.setDefaultTimeout(5000);
  const socket = direct.waitForEvent('websocket', (ws) =>
    ws.url().endsWith(privateBase + 'stream'),
  );
  await direct.goto(base + '?api=' + encodeURIComponent(accountBase));
  await direct.waitForFunction(
    () =>
      document.querySelector('[data-live=true] canvas')?.getContext('2d')?.getImageData(1, 1, 1, 1)
        .data[1] === 170,
  );
  const stream = await socket;
  const directCanvas = await direct.locator('canvas').elementHandle();
  const enlarge = direct.locator('[data-readonly-preview]:not([data-computer-expanded]) button');
  await direct.fill('#chat-view', 'draft');
  const small = await direct.locator('aside').boundingBox();
  await enlarge.click();
  const panel = direct.locator('[data-computer-expanded]');
  const toggle = panel.locator('header button').first();
  assert.ok((await panel.boundingBox()).width > small.width);
  assert.ok(await direct.locator('.web-main').isVisible());
  await toggle.click();
  assert.equal(await direct.locator('.web-main').isVisible(), false);
  await toggle.click();
  assert.equal(await direct.inputValue('#chat-view'), 'draft');
  await direct.keyboard.press('Escape');
  assert.ok(await enlarge.evaluate((el) => el === document.activeElement));
  await enlarge.click();
  await direct.keyboard.press('a');
  assert.notEqual(await direct.title(), 'opened');
  assert.equal(await directCanvas.evaluate((el) => el === document.querySelector('canvas')), true);
  assert.equal(stream.isClosed(), false);
  assert.equal(created, 1);
  assert.equal(revoked, 0);
  await panel.locator('header div button[title]').click();
  assert.equal(await direct.title(), 'opened');
  const revoke = direct.waitForResponse(
    (r) => r.url().endsWith('/revoke') && r.request().method() === 'POST',
  );
  for (const client of wss.clients)
    if (client.protocol === 'binary') client.close(4001, 'view_session_ended');
  await revoke;
  await direct.waitForSelector('[data-live=false]');
  assert.equal(await direct.locator('canvas').count(), 0);
  assert.equal(created, 1);
  assert.equal(revoked, 1);
  const phone = await browser.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
  });
  phone.setDefaultTimeout(5000);
  await phone.goto(base + '?phone=1&api=' + encodeURIComponent(accountBase));
  await phone.locator('[data-live=true] button').tap();
  const full = phone.locator('[data-computer-expanded]');
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 844, height: 390 },
  ]) {
    await phone.setViewportSize(viewport);
    const bounds = await full.boundingBox();
    assert.ok(Math.abs(bounds.width - viewport.width) < 3, JSON.stringify(bounds));
    assert.ok(Math.abs(bounds.height - viewport.height) < 3, JSON.stringify(bounds));
    assert.equal(await full.locator('header button:visible').count(), 2);
    assert.ok(await full.locator('canvas').isVisible());
  }
  await full.locator('header button.close').tap();
  assert.equal(await phone.locator(':modal').count(), 1);
  assert.equal(await full.count(), 0);
  assert.equal(created, 2);
  assert.equal(revoked, 1);
  assert.notEqual(await phone.title(), 'opened');
  jpeg = await phone.screenshot({ type: 'jpeg' });
  await phone.close();

  const fallback = await browser.newPage();
  fallback.setDefaultTimeout(5000);
  let sockets = 0;
  fallback.on('websocket', () => sockets++);
  await fallback.goto(base + '?api=' + encodeURIComponent(accountBase));
  await fallback.waitForFunction(() => document.querySelector('[data-live=true] img')?.naturalWidth > 0);
  assert.equal(sockets, 0);
  const exit = fallback.waitForResponse(
    (r) => r.url().endsWith('/revoke') && r.request().method() === 'POST',
  );
  await fallback.locator('#leave').evaluate((button) => button.click());
  assert.ok((await exit).ok());
  assert.equal(created, 3);
  await fallback.close();
  console.log('Preview passed');
} finally {
  await browser.close();
  wss.close();
  server.close();
  home.close();
}
