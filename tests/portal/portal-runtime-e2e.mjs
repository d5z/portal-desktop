// Focused packaged-client test through its existing IPC API and a local relay.
// Uses a disposable profile/workspace; never contacts a real Being.
import { launchDesktop } from '../support/electron-lifecycle.mjs';
import { WebSocketServer } from 'ws';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import assert from 'node:assert/strict';
import { desktopExecutable, waitForChatReady, clickWhenPointerReady } from '../support/desktop.mjs';

import { managedChat } from '../support/managed-chat.mjs';
const chat=managedChat();
const temporary = await mkdtemp(path.join(os.tmpdir(), 'portal-runtime-e2e-'));
const token = 'local-runtime-fixture';
const chatRequests = [];
const server = createServer(async (request, response) => {
  if (chat.accepts(request)) return chat.receive(request,response);
  if (request.url.includes('/api/chat/stream') && request.method === 'POST') {
    let body = ''; for await (const chunk of request) body += chunk;
    chatRequests.push(JSON.parse(body));
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.end('event: content_block_delta\ndata: {"delta":{"text":"诊断日志已收到"}}\n\nevent: message_stop\ndata: {}\n\n');
    return;
  }
  if (request.url.includes('/api/stream/active')) { response.writeHead(204); response.end(); return; }
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({ being_name: 'fixture', messages: [] }));
});
const wss = new WebSocketServer({ server, path: '/_relay' });
let relay, handshakes = 0, nextId = 0, app, acceptRelay = true;
const pending = new Map();
wss.on('connection', socket => {
  let ready = false;
  socket.on('message', bytes => {
    const message = JSON.parse(bytes.toString());
    if (!ready) {
      if (!acceptRelay) { socket.close(); return; }
      assert.equal(message.loom_token, token);
      assert.equal(message.being_id, 'fixture');
      ready = true; relay = socket; handshakes++;
      socket.send(JSON.stringify({ ok: true, relay_keepalive: 'text-v1' })); return;
    }
    if (message.type === 'keepalive') { socket.send(JSON.stringify({ type: 'keepalive_ack' })); return; }
    const request = pending.get(message.id);
    if (request) {
      clearTimeout(request.timer); pending.delete(message.id);
      message.error ? request.reject(new Error(JSON.stringify(message.error))) : request.resolve(message.result);
    }
  });
});
const rpc = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++nextId;
  // A reviewed command includes the approval round trip and cold sandbox setup.
  const timeout = params.name === 'portal_exec' ? 60_000 : 10_000;
  const timer = setTimeout(() => { pending.delete(id); reject(new Error('Local MCP request timed out: '+(params.name ?? method))); }, timeout);
  pending.set(id, { resolve, reject, timer });
  relay.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
});
const until = async predicate => {
  const deadline = Date.now() + 20_000;
  while (!(await predicate())) {
    if (Date.now() > deadline) throw new Error('Runtime state did not converge');
    await new Promise(resolve => setTimeout(resolve, 100));
  }
};
try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  // An explicit profile must not import a real Being's global Portal config.
  app = await launchDesktop({ executablePath: await desktopExecutable(), timeout: 30_000,
    env: { ...process.env, PORTAL_DESKTOP_USER_DATA: path.join(temporary, 'profile') } });
  let page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.beings));
  await mkdir(path.join(temporary,'中文 workspace'));
  const defaults = (await page.evaluate(() => window.beings.snapshot())).settings;
  assert.equal(defaults.allowExec, true); assert.equal(defaults.kitsEnabled, true);
  await page.evaluate(async input => {
    const { settings } = await window.beings.snapshot();
    await window.beings.save({ ...settings, ...input, portalName: 'runtime-fixture', allowExec: false, kitsEnabled: false, permissionMode: 'full-access', autoStart: false, backgroundEnabled: false });
    await window.beings.startPortal();
  }, { connectionLink: `http://127.0.0.1:${server.address().port}/fixture/?token=${token}`, workspace: path.join(temporary, '中文 workspace') });
  const state = async () => (await page.evaluate(() => window.beings.snapshot())).portal;
  await until(async () => (await state()).phase === 'connected');
  // Login startup/background retention must not suppress starting Portal when
  // the user explicitly opens the client with an existing connection.
  const beforeReopen = handshakes;
  const previousPid = (await state()).pid;
  await app.close(); app = undefined;
  await until(async () => { try { process.kill(previousPid,0); return false; } catch { return true; } });
  app = await launchDesktop({ executablePath: await desktopExecutable(), timeout: 30_000,
    env: { ...process.env, PORTAL_DESKTOP_USER_DATA: path.join(temporary, 'profile') } });
  page = await app.firstWindow();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForFunction(() => Boolean(window.beings));
  await until(async () => (await state()).phase === 'connected');
  const reopened = await page.evaluate(() => window.beings.snapshot());
  assert.equal(reopened.settings.autoStart,false); assert.equal(reopened.settings.backgroundEnabled,false);
  assert.equal(reopened.portal.managed,true); assert.notEqual(reopened.portal.pid,previousPid);
  assert(handshakes > beforeReopen);
  assert.equal([...wss.clients].filter(socket=>socket.readyState===1).length,1,'Only one Portal may own the test Being');
  const ownedPid = reopened.portal.pid;
  await app.evaluate(({app})=>app.emit('second-instance',{},['portal-desktop.exe']));
  assert.equal((await state()).pid,ownedPid,'Opening an existing client must reuse its Portal');
  console.log('PASS: reopening a foreground-only client starts its bundled Portal without enabling login/background startup or creating duplicate engines.');
  const connected = await state();
  const pid = connected.pid;
  const startupSettings = (await page.evaluate(() => window.beings.snapshot())).settings;
  // The client-generated config is persisted so the selected subagent model
  // reaches the managed Portal on the next start; only user-imported configs
  // remain distinguishable through their original path.
  assert.equal(startupSettings.portalConfigPath, path.join(temporary, 'profile', 'desktop-portal.toml'));
  await readFile(startupSettings.portalConfigPath, 'utf8');
  assert.equal(startupSettings.workspace, path.join(temporary, '中文 workspace'));
  const missingConfig = path.join(temporary, 'missing-portal.toml');
  const conciseError = await page.evaluate(async portalConfigPath => {
    const { settings } = await window.beings.snapshot();
    return window.beings.save({ ...settings, portalConfigPath }).then(() => '', error => String(error));
  }, missingConfig);
  assert(conciseError.includes('所需文件不存在'));
  assert(!/ENOENT|CLIXML|missing-portal.toml/.test(conciseError));
  await until(async () => (await readFile(path.join(temporary, 'profile/logs/client-errors.log'), 'utf8').catch(() => '')).includes('missing-portal.toml'));
  assert(Number.isInteger(pid), `connected Portal must expose its PID: ${JSON.stringify(connected)}`);
  // Capture the OS browser handoff; never open a real browser or real Being.
  await app.evaluate(({ shell, session }) => {
    session.fromPartition('persist:beings-browser').protocol.handle('https', () => new Response('<title>Fixture</title>', { headers: { 'content-type': 'text/html' } }));
    session.defaultSession.protocol.handle('https', request => new URL(request.url).hostname === 'example.invalid'
      ? Response.json({ being_name: 'second_being', messages: [] })
      : new Response('fixture only', { status: 404 }));
    globalThis.browserTargets = [];
    shell.openExternal = async url => { globalThis.browserTargets.push(url); };
  });
  await waitForChatReady(page);
  assert.equal(await page.evaluate(() => 'openLoom' in window.beings), false);
  assert.equal(await page.locator('iframe#chat-frame').count(), 0);
  assert.equal(await page.locator('#chat-frame #input').count(), 1);
  await page.evaluate(() => window.beings.openBrowser('https://example.invalid/guide'));
  assert.equal((await page.evaluate(() => window.beings.browserState())).open, true);
  await page.evaluate(() => window.beings.browserAction('external'));
  assert.deepEqual(await app.evaluate(() => globalThis.browserTargets), ['https://example.invalid/guide']);
  assert.equal(await page.evaluate(value => document.documentElement.outerHTML.includes(value), token), false);
  const managedCall=(name,args,approve)=>chat.step(page,args.path || args.command,async _meta=>{
    const result=rpc('tools/call',{name,arguments:args,_meta});
    if(approve){
      const dialog=page.locator('#tool-approval-dialog[open]');
      await Promise.race([dialog.waitFor(),result.then(reply=>assert.fail(JSON.stringify(reply)))]);
      await dialog.locator('[data-approval-action=allow]').click();
    }
    return result;
  });
  const result = await managedCall('portal_file_write',{path:'result.txt',content:'本地运行成功'},true);
  assert.notEqual(result.isError, true);
  assert.equal(await readFile(path.join(temporary, '中文 workspace/result.txt'), 'utf8'), '本地运行成功');
  assert.equal((await managedCall('portal_exec',{command:'echo must-not-run'},false)).isError, true);
  assert.equal((await rpc('tools/call', { name: 'portal_file_read', arguments: { path: '../outside' } })).isError, true);
  // Closing the window hides it without dropping its managed Portal or drafts.
  await page.evaluate(() => { document.body.dataset.lifecycleDraft = '保留窗口状态'; });
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), false);
  assert.equal((await state()).pid, pid);
  assert.ok((await rpc('tools/list')).tools.length>0);
  const unbound=await rpc('tools/call',{name:'portal_file_write',arguments:{path:'after-close.txt',content:'窗口关闭后继续调用'}});
  assert.match(JSON.stringify(unbound),/source conversation|active submission/i);
  await assert.rejects(readFile(path.join(temporary,'中文 workspace/after-close.txt')),{code:'ENOENT'});
  await app.evaluate(({ app }) => { app.emit('activate'); });
  assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), true);
  assert.equal(await page.evaluate(() => document.body.dataset.lifecycleDraft), '保留窗口状态');
  const beforeReconnect = handshakes;
  relay.terminate();
  await until(() => handshakes > beforeReconnect);
  await until(async () => (await state()).phase === 'connected');
  assert.equal((await state()).pid, pid, 'network reconnect must not restart Portal');
  await rpc('ping');
  await page.evaluate(() => window.beings.browserAction('close'));
  const frame = page.locator('#chat-frame');
  await waitForChatReady(page);
  await frame.locator('#input').fill('保留未发送草稿');
  await frame.locator('#file-input').setInputFiles({ name: 'draft.txt', mimeType: 'text/plain', buffer: Buffer.from('private draft attachment') });
  await frame.locator('#pending-files.active').waitFor();
  const openPortal = async () => {
    await waitForChatReady(page);
    await page.locator('#options-trigger').click();
    await clickWhenPointerReady(page, page.locator('#client-settings-button'));
    await page.locator('#client-settings-dialog[open]').waitFor();
    await page.getByRole('tab',{name:'Portal',exact:true}).click();
    await page.locator('#portal-settings-page').waitFor({ state: 'visible' });
  };
  await openPortal();
  // Recover a stalled relay through the visible control, preserving runtime mode.
  const beforeRestart = await state();
  acceptRelay = false;
  relay.terminate();
  await until(async () => (await state()).phase === 'reconnecting');
  assert.equal(await page.locator('#restart-portal').isEnabled(), true);
  acceptRelay = true;
  await page.locator('#restart-portal').click();
  await until(async () => { const current = await state(); return current.phase === 'connected' && current.pid !== beforeRestart.pid; });
  assert.throws(() => process.kill(beforeRestart.pid, 0), /ESRCH/);
  assert.equal((await page.evaluate(() => window.beings.snapshot())).settings.backgroundEnabled, false);
  assert.ok((await rpc('tools/list')).tools.length > 0);
  if (process.platform === 'win32') {
    await page.screenshot({ path: path.join(os.tmpdir(), 'portal-force-recovery.png') });
    const beforeForce = await state();
    await page.locator('#force-start-portal').click();
    await until(async () => { const current = await state(); return current.phase === 'connected' && current.pid !== beforeForce.pid; });
    assert.throws(() => process.kill(beforeForce.pid, 0), /ESRCH/);
    assert.equal((await page.evaluate(() => window.beings.snapshot())).settings.backgroundEnabled, false);
    assert.ok((await rpc('tools/list')).tools.length > 0);
  }
  await app.evaluate(({ shell }) => {
    globalThis.openedLogDirectory = '';
    shell.openPath = async directory => { globalThis.openedLogDirectory = directory; return ''; };
  });
  await page.getByRole('button', { name: '打开日志文件夹', exact: true }).click();
  await until(async () => Boolean(await app.evaluate(() => globalThis.openedLogDirectory)));
  const logDirectory = await app.evaluate(() => globalThis.openedLogDirectory);
  assert.equal(logDirectory, path.join(temporary, 'profile/logs'));
  for (const file of ['client-errors.log', 'portal-runtime.log', 'portal-status.json'])
    assert((await readFile(path.join(logDirectory, file), 'utf8')).length > 0);
  // Portal logs use the existing Together preview and draft flow. Only the
  // final, explicit chat send may reach the local Being fixture.
  await page.getByRole('button', { name: '一起看日志', exact: true }).click();
  await page.locator('#companion-panel').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#scene-object-title').textContent(), 'Portal 日志');
  assert((await page.locator('#scene-object-source').textContent()).includes('Portal 设置'));
  const preview = await page.locator('#scene-object-text').textContent();
  assert(preview.includes('missing-portal.toml'));
  assert(!preview.includes(token));
  assert.equal(chatRequests.length, 0);
  await page.locator('#scene-compose').click();
  await page.getByText('对话输入框已有草稿，请先处理原草稿。', { exact: true }).waitFor();
  assert.equal(await frame.locator('#input').evaluate(el => el.value ?? el.editor.getMarkdown()), '保留未发送草稿');
  assert.equal(await frame.locator('#pending-files.active').count(), 1);
  assert.equal(chatRequests.length, 0);
  const draftInput = frame.locator('#input');
  await draftInput.press('ControlOrMeta+a');
  await draftInput.press('Backspace');
  assert.equal(await draftInput.evaluate(el => el.value ?? el.editor.getMarkdown()), '');
  await frame.locator('#pending-files .pending-file').hover();
  await frame.getByRole('button', { name: '移除 draft.txt', exact: true }).click();
  await page.locator('#companion-panel').waitFor({ state: 'hidden' });
  await page.locator('#toggle-companion').click();
  await page.locator('#scene-compose').click();
  await page.locator('#companion-panel').waitFor({ state: 'hidden' });
  const quote = await frame.locator('#input').evaluate(el => el.value ?? el.editor.getMarkdown());
  assert(quote.startsWith('一起看看Portal 设置'));
  const expectedQuote = await frame.locator('#input').evaluate((el, text) =>
    el.editor.markdown.serialize(el.editor.markdown.parse(text)), preview.split('\n').map(line => '> ' + line).join('\n'));
  assert(quote.includes(expectedQuote), 'Rich editor retains the quoted log document after Markdown normalization');
  assert.equal(chatRequests.length, 0);
  await frame.locator('#send-btn').click();
  await frame.getByText('诊断日志已收到', { exact: true }).waitFor();
  assert.equal(chatRequests.length, 1);
  assert.match(chatRequests[0].message, /^【客户端场景与 Portal：[^\n]+】\n\n/);
  assert.equal(chatRequests[0].message.replace(/^【客户端场景与 Portal：[^\n]+】\n\n/, ''),
    quote.split('\n\n')[0] + '\n\n' + preview.split('\n').map(line => '> ' + line).join('\n'));
  assert.equal(chatRequests[0].attachments, undefined);
  // Old TOMLs cannot disable the client's controls or silently override a save.
  const imported = path.join(temporary, 'imported.toml');
  const original = `workspace = ${JSON.stringify(startupSettings.workspace)}\nkits_dir = ${JSON.stringify(path.join(temporary, 'kits'))}\nkits_enabled = false\n[tools]\nexec = false\ncustom_tools_enabled = false\nscreenshot = true\n[security]\nexec_allowlist = []\n`;
  await writeFile(imported, original);
  await page.evaluate(async portalConfigPath => {
    const { settings } = await window.beings.snapshot();
    await window.beings.save({ ...settings, portalConfigPath });
  }, imported);
  await until(async () => (await state()).phase === 'connected');
  for (const enabled of [true, false]) {
    const previousKits=(await page.evaluate(()=>window.beings.snapshot())).settings.kitsEnabled;
    await openPortal();
    await page.getByRole('button',{name:'本机配置',exact:true}).click();
    assert.equal(await page.locator('#screenshot-input').count(), 0);
    assert.equal(await page.locator('#kits-input').count(), 0);
    await page.getByRole('tab',{name:'权限',exact:true}).click();
    assert.equal(await page.locator('#exec-input').isChecked(),!enabled);
    await page.locator('#exec-input').click();
    await page.waitForFunction(async enabled => (await window.beings.snapshot()).settings.allowExec === enabled && !document.querySelector('#exec-input').disabled, enabled);
    assert.equal((await page.evaluate(()=>window.beings.snapshot())).settings.kitsEnabled,previousKits);
    await page.locator('#close-client-settings').click();
    await page.locator('#client-settings-dialog').waitFor({ state: 'hidden' });
    await until(async () => (await state()).phase === 'connected');
    // The legacy flag can only seed a new catalog. It no longer disables discovery.
    await page.evaluate(async kitsEnabled => {
      const {settings}=await window.beings.snapshot();
      await window.beings.save({...settings,kitsEnabled});
    },enabled);
    await until(async () => (await state()).phase === 'connected');
    const result = await rpc('tools/call', { name: 'portal_status', arguments: {} });
    const status = JSON.parse(result.content.find(item => item.type === 'text').text);
    assert.equal(status.tools.exec, enabled);
    assert.equal(status.kits.enabled, true);
    assert.equal(status.tools.custom_tools_enabled, true);
    assert.equal(status.tools.screenshot, true);
    const names = (await rpc('tools/list')).tools.map(tool => tool.name);
    assert.equal(names.includes('portal_exec'), enabled);
    assert.equal(names.includes('portal_kits_status'), true);
    const execution = await managedCall('portal_exec',{command:'echo switch-fixture'},enabled);
    assert.equal(execution.isError === true, !enabled);
    assert.equal(await readFile(imported, 'utf8'), original);
  }
  await page.evaluate(() => window.beings.stopPortal());
  assert.equal((await state()).phase, 'stopped');
  await page.evaluate(async () => {
    const { settings } = await window.beings.snapshot();
    await window.beings.save({ ...settings, connectionLink: 'https://example.invalid/second_being/?token=second-fixture-token' });
    await window.beings.openBrowser('https://example.invalid/help?token=browser-fixture-token');
  });
  await page.evaluate(() => window.beings.browserAction('external'));
  assert.equal(await app.evaluate(() => globalThis.browserTargets.at(-1)), 'https://example.invalid/help?token=browser-fixture-token');
  await app.evaluate(({ shell }) => { shell.openExternal = async url => { throw new Error(url); }; });
  const openError = await page.evaluate(() => window.beings.browserAction('external').catch(error => String(error)));
  assert(openError.includes('无法打开系统浏览器'));
  assert(!openError.includes('browser-fixture-token'));
  await page.evaluate(async connectionLink => {
    const { settings } = await window.beings.snapshot();
    await window.beings.save({ ...settings, connectionLink });
  }, `http://127.0.0.1:${server.address().port}/fixture/?token=${token}`);
  await page.evaluate(() => window.beings.startPortal());
  await until(async () => (await state()).phase === 'connected');
  const exitPid = (await state()).pid;
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await app.close(); app = null;
  assert.throws(() => process.kill(exitPid, 0), /ESRCH/);
  console.log('PASS: bundled Portal lifecycle and reconnect, imported config switches on/off, screenshot without extra setting, nonempty log export, Together log preview and quotation with explicit user send, existing draft/attachment protection, concise errors, current Being routing and scoped file access');
} catch (error) {
  console.error((await readFile(path.join(path.join(temporary, 'profile'), 'logs', 'client-errors.log'), 'utf8').catch(() => '')).split('\n').slice(-15).join('\n'));
  const page = app?.windows()[0];
  if (page) console.error(await page.evaluate(async () => {
    const { portal, notice } = await window.beings.snapshot();
    return { phase: portal.phase, message: portal.message, notice, logs: portal.logs.slice(-12) };
  }).catch(() => 'Portal snapshot unavailable'));
  throw error;
} finally {
  if (app) await app.close().catch(() => {});
  for (const request of pending.values()) clearTimeout(request.timer);
  for (const client of wss.clients) client.terminate();
  wss.close(); server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  assert.equal(path.dirname(temporary), path.resolve(os.tmpdir()));
  await rm(temporary, { recursive: true, force: true });
}
