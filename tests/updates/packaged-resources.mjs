import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { createServer as createProxyServer } from 'node:http';
import { createServer } from 'node:https';
import { connect } from 'node:net';
import { randomBytes, X509Certificate } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'parse5';
import { portalSource } from '../../scripts/portal-source.mjs';
import { parseReleaseTag } from '../../scripts/release-tag.mjs';
import { desktopExecutable } from '../support/desktop.mjs';
import { launchDesktop } from '../support/electron-lifecycle.mjs';

const profile = await mkdtemp(path.join(os.tmpdir(), 'portal packaged resources '));
const options = { executablePath: await desktopExecutable(), cwd: profile, env: {
  ...process.env, PORTAL_DESKTOP_USER_DATA: profile, PORTAL_DESKTOP_TEST_MOCK_KEYCHAIN: '1',
} };
let app, server, proxy, heart;
try {
  app = await launchDesktop(options);
  assert(await app.evaluate(({ app }) => app.isPackaged));
  const resources = await app.evaluate(() => process.resourcesPath);
  if (['darwin', 'win32'].includes(process.platform)) {
    const mac = process.platform === 'darwin';
    const skydive = path.join(resources, mac ? 'beingdive.app/Contents' : 'beingdive');
    const notices = path.join(skydive, mac ? 'Resources' : '_internal', 'notices');
    assert.match(await readFile(path.join(notices, 'UPSTREAM.txt'), 'utf8'),
      /github\.com\/wpyNJU\/being-computer-use\/tree\/[0-9a-f]{40}/);
    assert.match(await readFile(path.join(notices, 'Silero-VAD-LICENSE.txt'), 'utf8'), /Silero Team/);
    const executable = path.join(skydive, mac ? 'MacOS/beingdive' : 'beingdive.exe');
    const options = {
      timeout: 60000,
      killSignal: 'SIGKILL',
      env: { ...process.env, HOME: profile, APPDATA: profile, LOCALAPPDATA: profile, QT_QPA_PLATFORM: 'offscreen' },
    };
    execFileSync(executable, ['--smoke-test'], options);
    // Exercise native GUI standard handles, including the Windows windowed bootloader.
    const theme = { preset: 'light', surface: '#FAFAFA', ink: '#191919', accent: '#656AD9' };
    const input = controlScope => JSON.stringify({ being: 'fixture', token: 'skydive-test-only', controlScope, theme }) + '\n' +
      JSON.stringify({ theme: { preset: 'dark', surface: '#1C1C1C', ink: '#E8E8E8', accent: '#8C8FE2' } }) + '\nfocus\n';
    const scope = randomBytes(32).toString('hex');
    const startup = 'starting-qt\nstarting-engine\nshowing-window\nready\n';
    const session = controlScope => execFileSync(executable, ['--town-session'], {
      ...options, encoding: 'utf8', input: input(controlScope),
    });
    if (mac) {
      // A standalone macOS helper must not fall back to local devices without Being.
      assert.throws(() => session(scope), error => error.status === 2 && !error.stdout);
      const controls = path.join(profile, 'Library/Preferences/being-skydive');
      await mkdir(controls, { recursive: true });
      await writeFile(path.join(controls, 'control-' + scope + '.enabled'), '');
      for (const valid of [false, true]) {
        const child = spawn(executable, ['--town-session'], {
          ...options, stdio: ['pipe', 'pipe', 'inherit', 'pipe'],
        });
        const exit = once(child, 'close');
        let output = '';
        child.stdout.on('data', chunk => { output += chunk; });
        const device = child.stdio[3];
        const requests = [];
        createInterface({ input: device }).on('line', line => {
          const request = JSON.parse(line);
          requests.push(request);
          device.write(JSON.stringify({ id: request.id, result: null }) + '\n');
        });
        child.stdin.end(input(valid ? scope : '../another-profile'));
        assert.equal((await exit)[0], valid ? 0 : 2);
        assert.equal(output, valid ? startup : '');
        assert.deepEqual(requests, valid ? [{ id: 1, op: 'check' }] : []);
      }
    } else {
      assert.throws(() => session('../another-profile'), error => error.status === 2 && !error.stdout);
      assert.equal(session(scope), startup);
    }
  }
  for (const file of ['LICENSE', 'NOTICE']) {
    assert.deepEqual(await readFile(path.join(resources, file)), await readFile(file), file);
    const bundled = await readFile(path.join(resources, 'HEART-PORTAL-' + file));
    assert.deepEqual(bundled, await readFile(path.join(portalSource, file)), 'Heart Portal ' + file);
    if (file === 'LICENSE') assert.deepEqual(bundled, await readFile('LICENSE'));
    else {
      // Heart Portal shares the original MIT terms across both attributions.
      const license = await readFile('desktop/main/portal/mac-launch.LICENSE', 'utf8');
      const notice = license.replace('Copyright (c) 2026 D5 Render\n',
        '$&Copyright (c) 2026 Lovecast Inc.\n');
      assert.ok(bundled.includes(notice), 'Heart Portal must retain the D5 Render and Lovecast MIT notice');
    }
  }
  // Follow each document's actual links through the packaged protocol, including
  // Vite's hashed bundle names and the chat origin's resource allowlist.
  for (const url of ['beings://chat/', 'beings://chat/?ui_examples=1', 'beings://chat/chat.html', 'beings://chat/chat.js','beings://desktop/chat.html','beings://desktop/chat.js']) {
    assert.equal(await app.evaluate(async ({net},url)=>(await net.fetch(url)).status,url),404,url);
  }
  const urls = new Set(['beings://desktop/', 'beings://chat/ui-examples.html', 'beings://chat/iui-runtime.html',
    'beings://desktop/client-context-host.html', 'beings://desktop/pptx-preview.html',
    'beings://desktop/pdf.worker.min.js', 'beings://desktop/pdf-cmaps/Adobe-GB1-UCS2.bcmap',
    'beings://desktop/pdf-fonts/FoxitSerif.pfb']);
  for (const url of urls) {
    const html = await app.evaluate(async ({ net }, url) => {
      const response = await net.fetch(url);
      if (!response.ok) throw Error(url + ': HTTP ' + response.status);
      if (response.headers.get('content-type')?.startsWith('text/html')) return response.text();
      if (!(await response.arrayBuffer()).byteLength) throw Error('Empty packaged resource: ' + url);
    }, url);
    if (!html) continue;
    const nodes = [parse(html)];
    for (const node of nodes) {
      nodes.push(...(node.childNodes || []));
      const target = node.attrs?.find(attr => (node.tagName === 'link' && attr.name === 'href') ||
        (['script', 'iframe'].includes(node.tagName) && attr.name === 'src'))?.value;
      if (target && new URL(target, url).protocol === 'beings:') urls.add(new URL(target, url).href);
    }
  }
  console.log('PASS packaged desktop, chat and preview resource URLs:', urls.size);
  // Seed an explicit Loom connection so chat can open while Home starts up.
  const {scene_id} = JSON.parse(await readFile(path.join(profile,'chat-scene.json'),'utf8'));
  const messages = [];
  for (const name of ['ccitt','jbig2','jpeg2000']) {
    const file = path.join(profile, name + '.pdf');
    await writeFile(file, await readFile(new URL('../fixtures/pdf-decoders/' + name + '.pdf', import.meta.url)));
    messages.push({seq:messages.length + 1, scene_id, role:'being', content:'['+name+'.pdf](<'+file+'>)', at:new Date().toISOString()});
  }
  heart = createProxyServer((req, res) => {
    if(req.url.includes('/api/stream/active')) { res.writeHead(204).end(); return; }
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({being_name:'test',messages}));
  });
  await new Promise(resolve => heart.listen(0,'127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + heart.address().port;
  const [connection, home] = await app.evaluate(({ safeStorage }, origin) => [
    { link: origin + '/test/?token=fixture', directLoom: true },
    { version: 1, tokens: { access: 'fixture', refresh: 'fixture', expires: Date.now() + 3600000, subject: 'fixture' } },
  ].map(value => safeStorage.encryptString(JSON.stringify(value)).toString('base64')),origin);
  const jpeg = Buffer.from(await app.evaluate(({ nativeImage }) => nativeImage.createFromBitmap(Buffer.alloc(4, 255), { width: 1, height: 1 }).toJPEG(90).toString('base64')), 'base64');
  await app.close(); app = undefined;
  await writeFile(path.join(profile, 'connection.json'), JSON.stringify({ version: 1, settings: { backgroundEnabled: false, autoStart: false, workspace: profile }, credential: connection }));
  // Select the fixture from the installed build, independent of the checkout's release tag.
  const { releaseVersion } = JSON.parse(await readFile(path.join(resources, 'runtime-bundle.json'), 'utf8'));
  const cn = parseReleaseTag('v' + releaseVersion).channel === 'stable';
  const host = cn ? 'api.meetbeing.cn' : 'home.beings.town';
  const sessionFile = cn ? `home-session-${host}.json` : 'home-session.json';
  await writeFile(path.join(profile, sessionFile), JSON.stringify({ credential: home }));

  // Both the Node Home API and the Chromium viewer connect only to this fixture.
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'key.pem', '-out', 'cert.pem', '-days', '1', '-subj', '/CN=' + host], { cwd: profile, stdio: 'ignore' });
  const cert = await readFile(path.join(profile, 'cert.pem'), 'utf8');
  const computer = { id: 'computer', being_profile_id: 'p', generation: 1, status: 'running' };
  const api = {
    // A restored Home session refreshes its OAuth token to look up the native binding.
    '/native/oauth/token': { access_token: 'fixture', refresh_token: 'fixture', token_type: 'Bearer', expires_in: 3600 },
    '/v1/me': { user: { id: 'fixture' }, being: { id: 'p', being_id: 'test' }, storage: { status: 'ready' }, computer_enabled: true },
    '/v1/me/eligibility': { state: 'active', can_redeem: false },
    '/v1/me/onboarding': { status: 'ready', being_id: 'test' },
    '/v1/me/first-use': { being_id: 'test', version: '1', requires_read: false, read_at: '2026-12-18T00:00:00Z' },
    '/v1/me/heart': { configured: true, heart_being_id: 'test', origin },
    '/v1/me/computer': computer, '/v1/me/computer/browser': { ready: true },
    '/v1/me/computer/desktop-ticket': { ticket: 'fixture', connect_url: 'https://' + host + '/desktop/connect?ticket=fixture', expires_at: new Date(Date.now() + 120000).toISOString() },
    '/desktop/computer/browser/state': { ready: true, can_control: false },
  };
  server = createServer({ cert, key: await readFile(path.join(profile, 'key.pem')) }, (req, res) => {
    if (req.url === '/desktop/connect?ticket=fixture') res.writeHead(302, { Location: '/desktop/computer/', 'Set-Cookie': 'bh_desktop=fixture; HttpOnly; Secure; SameSite=Strict; Path=/desktop; Max-Age=120' }).end();
    else if (req.url === '/desktop/computer/browser/frame') res.writeHead(200, { 'Content-Type': 'image/jpeg' }).end(jpeg);
    else if (Object.hasOwn(api, req.url)) res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(api[req.url]));
    else res.writeHead(404).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  // Route the main process's first Home request to the fixture, before the window opens.
  proxy = createProxyServer();
  proxy.on('connect', (request, socket, head) => {
    if (request.url !== `${host}:443`) { socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    const upstream = connect(port, '127.0.0.1', () => {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    socket.on('error', () => upstream.destroy());
    socket.on('close', () => upstream.destroy());
    upstream.on('error', () => socket.destroy());
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const proxyUrl = `http://127.0.0.1:${proxy.address().port}`;
  app = await launchDesktop({ ...options,
    env: { ...options.env, NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: proxyUrl, https_proxy: proxyUrl,
      NO_PROXY: '', no_proxy: '', NODE_EXTRA_CA_CERTS: path.join(profile, 'cert.pem') },
    args: ['--no-proxy-server', '--host-resolver-rules=MAP ' + host + ' 127.0.0.1:' + port],
  });
  const page = await app.firstWindow();
  await app.evaluate(({ app }, { host, fingerprint }) => {
    const { X509Certificate } = process.getBuiltinModule('node:crypto');
    app.on('session-created', jar => jar.setCertificateVerifyProc((request, done) => done(
      request.hostname === host && new X509Certificate(request.certificate.data).fingerprint256 === fingerprint ? 0 : -3
    )));
  }, { host, fingerprint: new X509Certificate(cert).fingerprint256 });
  const homeState = await page.evaluate(() => window.beings.home.refresh());
  assert.equal(homeState.binding, 'matched', homeState.error);
  await page.waitForFunction(async () => (await window.beings.home.state()).desktopAccess === 'linked');
  await page.locator('#chat-frame').locator('#input').waitFor({ state: 'attached' });
  // Exercise the shipped PdfPreview, worker and dynamically imported decoders.
  // A canvas can render successfully while PDF.js silently omits failed images,
  // so require the fixture's white/black pixels, not just a visible preview.
  const pdfErrors = [];
  page.on('console', message => {
    if (/Unable to decode image|#getJsModule|failed to initialize|Content Security Policy/i.test(message.text())) {
      pdfErrors.push(message.text()); console.error('Packaged PDF:', message.text());
    }
  });
  const chat = page.locator('#chat-frame');
  // The shell can stay wide while a side panel leaves only 400px for the transcript.
  assert.equal(await chat.evaluate(panel => {
    const width = panel.style.width;
    const last = document.createElement('div');
    last.className = 'scene-loading-last';
    panel.style.width = '400px';
    panel.append(last);
    const display = getComputedStyle(last).display;
    last.remove();
    panel.style.width = width;
    return display;
  }), 'none', 'Narrow conversation uses the compact loading state');
  const screenshots = path.resolve('test-results/packaged-pdf');
  await mkdir(screenshots, { recursive: true });
  for (const name of ['ccitt', 'jbig2', 'jpeg2000']) {
    await chat.getByText(name+'.pdf',{exact:true}).first().click();
    await page.getByRole('complementary', { name: `文件预览：${name}.pdf`, exact: true }).waitFor();
    await page.waitForFunction(() => {
      const canvas = document.querySelector('.pdf-page canvas');
      if (!canvas?.width || !canvas.height) return false;
      const context = canvas.getContext('2d');
      const white = context.getImageData(Math.floor(canvas.width / 4), Math.floor(canvas.height / 2), 1, 1).data;
      const black = context.getImageData(Math.floor(canvas.width * 3 / 4), Math.floor(canvas.height / 2), 1, 1).data;
      return white[0] > 245 && white[1] > 245 && white[2] > 245 && white[3] === 255 &&
        black[0] < 10 && black[1] < 10 && black[2] < 10 && black[3] === 255;
    }, null, { timeout: 15000 });
    assert.deepEqual(pdfErrors, [], `${name}: PDF decoding must not emit errors`);
    await page.locator('.client-file-viewer').screenshot({ path: path.join(screenshots, name + '.png'), animations: 'disabled' });
    await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
    await page.locator('.client-file-viewer').waitFor({ state: 'detached' });
    console.log(`PASS packaged PDF ${name}: production preview and decoded image pixels.`);
  }
  await page.evaluate(() => { window.viewerPhase = 'closed'; window.beings.home.subscribe(state => { window.viewerPhase = state.viewer; }); });
  const opened = await page.evaluate(() => window.beings.home.action('open'));
  assert(!opened.error, opened.error);
  await page.waitForFunction(() => ['page', 'error', 'expired'].includes(window.viewerPhase), null, { timeout: 20000 });
  assert.equal(await page.evaluate(() => window.viewerPhase), 'page', 'Packaged Home viewer must paint a frame');
  console.log(`PASS packaged Home (${releaseVersion}, ${host}): open action, local document, preload and first frame.`);
} finally {
  if (app) await app.close();
  if (heart) await new Promise(resolve => heart.close(resolve));
  if (proxy) await new Promise(resolve => proxy.close(resolve));
  if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  await rm(profile, { recursive: true, force: true });
}
