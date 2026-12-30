// Runs the packaged Electron app against a local HTTP + WSS fixture and the real Rust engine.
// Never sends a chat or executes a tool against a real Being.
import { launchDesktop } from '../support/electron-lifecycle.mjs';
import { WebSocketServer } from 'ws';
import { createServer } from 'node:http';
import { mkdtemp, rm, readFile, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { desktopExecutable, backgroundCoverage, waitForChatReady, clickChatControl, clickWhenPointerReady } from '../support/desktop.mjs';
import { c as archive } from 'tar';

const executablePath = await desktopExecutable();
const background = backgroundCoverage();
if (!background.enabled) console.log('SKIP: ' + background.reason);

const dir = await mkdtemp(path.join(tmpdir(), 'beings-e2e-'));
const token = 'local-fixture-token';
const sceneId = 'desktop-smoke-fixture';
const profile = path.join(dir, 'profile');
await mkdir(profile, { recursive: true });
await writeFile(path.join(profile, 'chat-scene.json'), JSON.stringify({ scene_id: sceneId }));
const messages = [{ seq: 1, role: 'being', content: '你好，我在这里。我们可以从一个想法开始。', scene_id: sceneId, at: new Date().toISOString() }];
let seq = 2, rpcID = 0, relay = null, chatBody = null, stopCount = 0, handshakeCount = 0;
let liveStream = null;
let llmConfig = {
  model: 'test-model',
  provider: 'test',
  presets: [
    { id: 'test', label: 'Test Model', provider: 'test', model: 'test-model', has_key: true },
    { id: 'alternate', label: 'Alternate Model', provider: 'anthropic', model: 'alternate-model', has_key: true },
  ],
};
const llmPatches = [];
const pending = new Map();
const rpc = (method, params = {}) => new Promise((resolve, reject) => {
  const id = ++rpcID;
  const timer = setTimeout(() => { pending.delete(id); reject(new Error(`RPC timed out: ${method} ${params?.name || ""}`)); }, 8000);
  pending.set(id, { resolve, reject, timer });
  relay.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
});
const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const json = (data, status = 200) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(data)); };
  if (url.searchParams.get('token') !== token) return json({ error: 'unauthorized' }, 401);
  if (url.pathname.endsWith('/api/status')) return json({ being_name: 'Willow', description: '在这里，陪你把想法变成现实。' });
  if (url.pathname.endsWith('/health')) return json({ status: 'ok', commit: 'test' });
  if (url.pathname.endsWith('/api/history')) return json({ messages });
  if (url.pathname.endsWith('/api/stream/active')) {
    if (liveStream) return json({...liveStream, events:liveStream.events.filter(item=>item.seq>Number(url.searchParams.get('after')||0))});
    response.writeHead(204); response.end(); return;
  }
  if (url.pathname.endsWith('/api/stop')) { stopCount++; return json({ ok: true }); }
  if (url.pathname.endsWith('/api/llm/config')) {
    assert.equal(request.headers['x-relay-secret'], token);
    if (request.method !== 'PATCH') return json(llmConfig);
    let body = ''; for await (const chunk of request) body += chunk;
    const patch = JSON.parse(body); llmPatches.push(patch);
    llmConfig = { ...llmConfig, ...patch };
    return json({ ok: true, config: llmConfig });
  }
  if (url.pathname.endsWith('/api/chat/stream')) {
    let body = ''; for await (const chunk of request) body += chunk;
    chatBody = JSON.parse(body);
    messages.push({ seq: seq++, role: 'user', content: chatBody.message, scene_id: chatBody.scene_id, at: new Date().toISOString() });
    response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const activity = liveStream = {stream_id:'fixture-stream',scene_id:chatBody.scene_id,origin:'human',finished:false,next_seq:1,events:[]};
    response.once('close', () => { if (liveStream === activity) liveStream = null; });
    const event = (name, data) => {
      if (name !== 'meta') activity.events.push({seq:activity.next_seq++,event:name,data});
      return response.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    event('meta', { stream_id: 'fixture-stream' });
    event('content_block_delta', { delta: { text: '正在整理你的想法。' } });
    await new Promise(resolve => setTimeout(resolve, 350));
    if (chatBody.message === 'test-stop') {
      event('content_block_delta', { delta: { text: '\n\n停止测试任务已开始。' } });
      event('thinking', { text: '测试停止中的任务' });
      const timer = setTimeout(() => { event('message_stop', {}); response.end(); }, 8000);
      response.on('close', () => clearTimeout(timer)); return;
    }
    event('tool_use', { name: 'portal_file_write', input: { path: 'hello.txt', content: '来自 Being 的问候' } });
    const result = await rpc('tools/call', { name: 'portal_file_write', arguments: { path: 'hello.txt', content: '来自 Being 的问候' } });
    assert.notEqual(result.isError, true, JSON.stringify(result));
    event('tool_result', { name: 'portal_file_write', content: result, is_error: false });
    event('content_block_delta', { delta: { text: '\n\n已在工作目录创建 **hello.txt**，本机 Portal 已完成操作。' } });
    messages.push({ seq: seq++, role: 'being', content: '正在整理你的想法。\n\n已在工作目录创建 **hello.txt**，本机 Portal 已完成操作。', scene_id: chatBody.scene_id, at: new Date().toISOString() });
    event('message_stop', { session_id: 'fixture-session' }); response.end(); return;
  }
  json({ error: 'not found' }, 404);
});
const wss = new WebSocketServer({ server, path: '/_relay' });
wss.on('connection', socket => {
  let ready = false;
  socket.on('message', data => {
    const msg = JSON.parse(data.toString());
    if (!ready) {
      assert.equal(msg.loom_token, token); assert.equal(msg.being_id, 'willow');
      socket.send(JSON.stringify({ ok: true, being_id: 'willow', relay_keepalive: 'text-v1' }));
      relay = socket; ready = true; handshakeCount++; return;
    }
    if (msg.type === 'keepalive') { socket.send(JSON.stringify({ type: 'keepalive_ack' })); return; }
    const entry = pending.get(msg.id);
    if (entry) { pending.delete(msg.id); clearTimeout(entry.timer); msg.error ? entry.reject(new Error(JSON.stringify(msg.error))) : entry.resolve(msg.result); }
  });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
let app;
let pid;
let backgroundTest = false;
let cleanupPromise;
let traceContext;
async function saveTrace() {
  if (!traceContext) return;
  const context = traceContext; traceContext = null;
  await mkdir('test-results', { recursive: true });
  await context.tracing.stop({ path: 'test-results/desktop-trace.zip' });
}
async function openOptions(page) {
  const options = page.locator('#conversation-options');
  if (await page.locator('#options-trigger').getAttribute('aria-expanded') !== 'true') await clickWhenPointerReady(page, options.locator('summary'));
  await page.waitForFunction(() => document.querySelector('#options-trigger').getAttribute('aria-expanded') === 'true');
  await options.locator('.options-menu').evaluate(async element => {
    await Promise.all(element.getAnimations().map(animation => animation.finished.catch(() => {})));
  });
  return options;
}
// Exercise the real approval UI for external tools and rejected host writes.
async function toolWithApproval(page, name, args, allow) {
  const dialog = page.locator('dialog#tool-approval-dialog');
  const [result] = await Promise.all([
    rpc('tools/call', { name, arguments: args }),
    dialog.locator(allow ? '[data-approval-action="allow"]' : '[data-approval-action="deny"]').click(),
  ]);
  await dialog.waitFor({ state: 'hidden' });
  return result;
}
async function openClientSettings(page) {
  const options = await openOptions(page);
  await clickWhenPointerReady(page, options.locator('#client-settings-button'));
  await page.locator('#client-settings-dialog').waitFor({ state: 'visible' });
}
async function openChatSearch(page) {
  const toggle = page.locator('#toggle-chat-search');
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}
async function openPlace(page, view) {
  if (view === 'chat') {
    if (await page.locator('#client-settings-dialog').isVisible()) {
      await page.locator('#close-client-settings').click();
      await page.locator('#client-settings-dialog').waitFor({ state: 'hidden' });
    }
    if (await page.locator('#back-to-chat').isVisible()) await page.locator('#back-to-chat').click();
    return;
  }
  if (view === 'portal') { await openClientSettings(page); await page.getByRole('tab',{name:'Portal',exact:true}).click(); }
  else await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:({town:'小镇广场',kits:'工具库',bonfire:'篝火',firesides:'围炉',mail:'私信'})[view],exact:true}).click();
}
function cleanup() {
  return cleanupPromise ??= (async () => {
    await saveTrace().catch(() => {});
    if (app) await app.close().catch(() => {});
    if (backgroundTest) {
      const label = 'town.beings.portal-desktop.portal.' + createHash('sha256').update(path.join(dir, 'profile')).digest('hex').slice(0, 16);
      const run = promisify(execFile);
      await run('/bin/launchctl', ['bootout', `gui/${process.getuid()}/${label}`]).catch(() => {});
      await rm(path.join(homedir(), 'Library/LaunchAgents', label + '.plist'), { force: true });
      await run('/bin/launchctl', ['enable', `gui/${process.getuid()}/${label}`]).catch(() => {});
    }
    for (const client of wss.clients) client.terminate();
    wss.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  })();
}
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.once(signal, () => { void cleanup().finally(() => process.exit(code)); });
}
try {
  app = await launchDesktop({ executablePath, env: { ...process.env, PORTAL_DESKTOP_USER_DATA: profile } });
  const page = await app.firstWindow();
  traceContext = app.context();
  await traceContext.tracing.start({ screenshots: true, snapshots: true });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: '连接我的 Being' }).waitFor();
  // First-run login is covered by the Home tests. This fixture connects to a local test Being.
  await page.evaluate(settings => window.beings.save(settings), {
    connectionLink: `http://127.0.0.1:${port}/willow/?token=${token}`,
    portalName: 'react-smoke', workspace: path.join(dir, '工作目录'), backgroundEnabled: false,
    autoStart: true, allowExec: false, kitsEnabled: false, permissionMode: 'supervised',
  });
  const frame = page.locator('#chat-frame');
  await frame.getByText('你好，我在这里。我们可以从一个想法开始。').waitFor();
  const childFrame = page.mainFrame();
  assert.equal(await page.locator('iframe#chat-frame').count(), 0);
  assert.equal(await childFrame.evaluate(() => typeof require), 'undefined');
  assert.equal(await childFrame.evaluate(() => document.documentElement.outerHTML.includes('local-fixture-token')), false);
  assert.equal(await childFrame.evaluate(async () => (await fetch('beings://chat/api/exec')).status), 404);
  // Load a real local stdio Kit through the same Portal configuration the client imports.
  const kitDir = path.join(dir, 'kits/desktop-fixture'); await mkdir(kitDir, { recursive: true });
  await writeFile(path.join(kitDir, 'manifest.json'), JSON.stringify({ name: 'desktop-fixture', version: '1.0.0', command: [process.execPath, 'server.mjs'], tools: [{ name: 'ping', description: 'Fixture ping', params: { type: 'object', properties: { value: { type: 'string' } } } }] }));
  await writeFile(path.join(kitDir, 'server.mjs'), `import readline from 'node:readline';
readline.createInterface({ input: process.stdin }).on('line', line => {
 const request = JSON.parse(line); if (request.id == null) return;
 const result = request.method === 'initialize' ? { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } } : request.method === 'tools/list' ? { tools: [{ name: 'ping', description: 'Fixture ping', inputSchema: { type: 'object' } }] } : { content: [{ type: 'text', text: 'Kit reply: ' + request.params.arguments.value }] };
 process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + String.fromCharCode(10));
});`);
  const importedConfig = path.join(dir, 'portal.toml');
  await writeFile(importedConfig, `workspace = ${JSON.stringify(path.join(dir, '工作目录'))}\nkits_dir = ${JSON.stringify(path.join(dir, 'kits'))}\nkits_enabled = true\n[tools]\nexec = false\nscreenshot = false\n`);
  await page.evaluate(async config => { const { settings } = await window.beings.snapshot(); await window.beings.save({ ...settings, portalConfigPath: config, kitsEnabled: true }); }, importedConfig);
  await openPlace(page, 'portal');
  await page.locator('#portal-phase').filter({ hasText: '已连接' }).waitFor({ timeout: 20000 });
  pid = (await page.evaluate(() => window.beings.snapshot())).portal.pid;
  const list = await rpc('tools/list');
  assert(list.tools.some(tool => tool.name === 'portal_file_write'));
  assert(list.tools.some(tool => tool.name === 'desktop_fixture_ping'));
  const kitReply = await toolWithApproval(page, 'desktop_fixture_ping', { value: 'connected' }, true);
  assert(JSON.stringify(kitReply).includes('Kit reply: connected'));
  // Install a second real Kit through the client's Grove download IPC. Portal
  // owns discovery and hot reload, so the connection must remain uninterrupted.
  const downloadedSource = path.join(dir, 'download-source'); await mkdir(downloadedSource);
  await writeFile(path.join(downloadedSource, 'manifest.json'), JSON.stringify({ name: 'client-download', version: '1.0', command: [process.execPath, 'server.mjs'], tools: [{ name: 'ping', description: 'Downloaded fixture ping' }] }));
  await writeFile(path.join(downloadedSource, 'server.mjs'), await readFile(path.join(kitDir, 'server.mjs')));
  const downloadedArchive = path.join(dir, 'download.tar.gz'); await archive({ gzip: true, cwd: downloadedSource, file: downloadedArchive }, ['manifest.json', 'server.mjs']);
  await app.evaluate(({ protocol }, bundle) => {
    protocol.handle('https', request => new URL(request.url).pathname === '/api/grove/download-fixture/download'
      ? new Response(Uint8Array.from(atob(bundle), c => c.charCodeAt(0)), { headers: { 'Content-Type': 'application/gzip' } }) : new URL(request.url).pathname === '/api/grove/download-fixture' ? Response.json({ name: 'client-download', version: '1.0', manifest: {} }) : new Response('fixture only', { status: 404 }));
  }, (await readFile(downloadedArchive)).toString('base64'));
  const installed = await page.evaluate(async () => {
    const plan = await window.beings.prepareKit('download-fixture');
    return window.beings.installKit({ ticket: plan.ticket, environment: {} });
  });
  assert.equal(installed.name, 'client-download');
  const beforeKitReload = handshakeCount, kitDeadline = Date.now() + 15000;
  let reloadedTools;
  while (Date.now() < kitDeadline) {
    reloadedTools = await rpc('tools/list');
    if (reloadedTools.tools.some(tool => tool.name === 'client_download_ping')) break;
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  assert(reloadedTools.tools.some(tool => tool.name === 'client_download_ping'));
  assert.equal(handshakeCount, beforeKitReload, 'Kit hot reload must not reconnect Portal');
  const downloadReply = await toolWithApproval(page, 'client_download_ping', { value: 'installed via client' }, true);
  assert(JSON.stringify(downloadReply).includes('Kit reply: installed via client'));
  console.log('PASS: client download, atomic installation, Portal hot reload and real downloaded Kit tool call without reconnecting.');
  const outside = path.join(dir, 'outside.txt');
  const rejected = await toolWithApproval(page, 'portal_file_write', { path: outside, content: 'no' }, false);
  assert.equal(rejected.isError, true, JSON.stringify(rejected));
  await assert.rejects(readFile(outside), { code: 'ENOENT' });
  await openPlace(page, 'chat');
  // Attachment upload/parse/delivery uses the dedicated real transport fixture
  // in tests/attachments/attachments-electron.mjs; this relay smoke test exercises Portal tool calls.
  await frame.locator('#input').fill('请帮我写一份问候。');
  await frame.locator('#send-btn').dispatchEvent('click');
  // Standard access permits ordinary workspace writes without a second decision.
  await frame.getByText('本机 Portal 已完成操作。', { exact: false }).waitFor();
  assert.equal(await page.evaluate(async () => (await window.beings.toolApprovalPending())?.id), undefined);
  assert.equal(chatBody.attachments, undefined);
  assert.equal(await readFile(path.join(dir, '工作目录/hello.txt'), 'utf8'), '来自 Being 的问候');
  // Latest-message navigation and global conversation search preserve the draft.
  await frame.locator('.message.user').first().waitFor();
  const appendHistory = (role, content) => messages.push({ indexOnly: true, seq: seq++, role, content, scene_id: sceneId, at: new Date().toISOString() });
  for (let i = 0; i < 10; i++) {
    appendHistory('user', `历史提问 ${i + 1}：讨论客户端的界面和工具`);
    appendHistory('being', '这是一条用于验证快速索引的历史回复。');
  }
  appendHistory('user', '第一项：核对客户端界面');
  appendHistory('being', Array.from({ length: 35 }, (_, i) => `段落 ${i + 1}：这是一段用于验证定位的长回复。`).join('\n\n'));
  appendHistory('user', '第二项：核对 Portal 配置');
  appendHistory('being', '配置检查完成。');
  // Feed real history through the API instead of calling retired DOM globals.
  await page.reload();
  await waitForChatReady(page);
  await childFrame.waitForFunction(() => document.querySelectorAll('.chat-index-tick').length === 13);
  await frame.locator('#input').fill('索引跳转保留的草稿');
  await frame.locator('#messages').hover();
  await page.mouse.wheel(0, -100000);
  await childFrame.waitForFunction(() => document.querySelector('#messages').scrollTop < 1);
  await frame.locator('#chat-jump-latest').waitFor();
  assert.equal(await frame.locator('#input').evaluate(el => el.value ?? el.editor.getMarkdown()), '索引跳转保留的草稿');
  const readingPosition = await childFrame.evaluate(() => document.querySelector('#messages').scrollTop);
  const previousCount = await frame.locator('#chat-jump-latest').textContent();
  appendHistory('being', '索引浏览时收到新回复。');
  await page.waitForTimeout(1600); // Pass the attention-refresh debounce.
  await childFrame.evaluate(() => window.dispatchEvent(new Event('focus')));
  // At the top, the virtualized transcript only mounts the visible rows and a buffer.
  await childFrame.waitForFunction(count => document.querySelector('#chat-jump-latest').textContent !== count, previousCount);
  await page.waitForTimeout(100);
  assert.equal(await childFrame.evaluate(() => document.querySelector('#messages').scrollTop), readingPosition);
  await openOptions(page);
  assert.match(await page.locator('#local-portal-status').getAttribute('aria-label'), /^本机 Portal：/);
  await page.locator('#options-trigger').click();
  await childFrame.evaluate(() => {
    document.querySelector('#input').addEventListener('keydown', event => event.stopPropagation(), { once: true });
  });
  await frame.locator('#input').focus();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
  await page.locator('#chat-search-panel[open]').waitFor();
  await page.locator('#chat-search-input').fill('第一项');
  await page.locator('.chat-search-result').waitFor();
  assert.equal(await page.locator('.chat-search-result').count(), 1);
  await page.locator('#chat-search-panel').evaluate(async el => { await Promise.all(el.getAnimations({ subtree: true }).map(animation => animation.finished.catch(() => {}))); });
  await page.screenshot({ path: 'test-results/chat-search.png' });
  await page.locator('.chat-search-result').click();
  assert.equal(await frame.locator('#input').evaluate(el => el.value ?? el.editor.getMarkdown()), '索引跳转保留的草稿');
  await openChatSearch(page);
  await page.locator('#chat-search-input').fill('不存在的提问');
  await page.getByRole('status').getByText('没有匹配的对话内容',{exact:true}).waitFor();
  await page.locator('#chat-search-input').fill('第一项');
  await page.locator('.chat-search-result').waitFor();
  await page.evaluate(() => window.postMessage({ type: 'beings:search-index', entries: [{ id: 'turn-1', text: '伪造目录' }] }, '*'));
  assert.equal(await page.locator('.chat-search-result').count(), 1);
  await page.locator('#chat-search-input').press('Escape');
  assert.equal(await page.locator('#toggle-chat-search').getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('#chat-search-panel').evaluate(el => el.open), false);
  await clickChatControl(page, '#chat-jump-latest');
  await frame.getByText('索引浏览时收到新回复。', { exact: true }).waitFor();
  await childFrame.waitForFunction(() => {
    const messages = document.querySelector('#messages');
    return messages.scrollHeight - messages.scrollTop - messages.clientHeight < 2;
  });
  await frame.locator('#input').fill('');
  console.log('PASS: message count/latest jump, sidebar search, scroll tracking, draft preservation and streaming scroll lock.');
  await mkdir('test-results', { recursive: true });
  await page.screenshot({ path: 'test-results/chat.png' });
  // Model settings and the compact options menu preserve the draft.
  await openClientSettings(page);
  await page.getByRole('tab',{name:'模型',exact:true}).click();
  await page.getByRole('tab', { name: 'Being 模型', exact: true }).click();
  const modelPanel = page.locator('#subagent-model-panel #settings-panel');
  await modelPanel.waitFor();
  await modelPanel.getByRole('button', { name: /^Alternate Model/ }).click();
  await modelPanel.getByRole('button', { name: '保存并使用' }).click();
  await modelPanel.getByText('Alternate Model', { exact: true }).first().waitFor();
  assert.deepEqual(llmPatches.at(-1), {
    model: 'alternate-model',
    provider: 'anthropic',
    base_url: 'https://api.anthropic.com',
  });
  await page.locator('#close-client-settings').click();
  await modelPanel.waitFor({ state: 'hidden' });
  await frame.locator('#input').fill('unsent draft');
  const options = await openOptions(page);
  assert.equal(await options.getAttribute('open'), '');
  assert.equal(await frame.locator('#input').evaluate(el => el.value ?? el.editor.getMarkdown()), 'unsent draft');
  await options.locator('summary').click();
  assert.equal(await frame.locator('#input').evaluate(el => el.value ?? el.editor.getMarkdown()), 'unsent draft');
  // Repeat the native dialog/menu transition that used to drop Intel CI input.
  for (let round = 0; round < 3; round++) {
    await openClientSettings(page);
    await page.locator('#close-client-settings').click();
    await page.locator('#client-settings-dialog').waitFor({ state: 'hidden' });
  }
  await openClientSettings(page);
  await page.locator('#settings-tab-appearance').click();
  await page.locator('#theme-toggle').selectOption('dark');
  await page.locator('#close-client-settings').click();
  await childFrame.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  assert.equal(await app.evaluate(({ nativeTheme }) => nativeTheme.themeSource), 'dark');
  await page.screenshot({ path: 'test-results/chat-dark.png' });
  await frame.locator('#messages').evaluate(el=>{el.scrollTop=0;el.dispatchEvent(new Event('scroll'));});
  await frame.locator('#chat-jump-latest').waitFor();
  await page.screenshot({ path: 'test-results/chat-latest-dark.png' });

  // Stream cancellation goes all the way from the local Loom frame to /api/stop.
  await frame.locator('#input').fill('test-stop'); await frame.locator('#send-btn').dispatchEvent('click');
  await frame.getByText('停止测试任务已开始。', {exact:true}).waitFor();
  await frame.locator('#send-btn.stop').click();
  const stopDeadline = Date.now() + 10000;
  while (!stopCount && Date.now() < stopDeadline) await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(stopCount, 1);
  await openPlace(page, 'portal');
  const beforeRestart = handshakeCount;
  await toolWithApproval(page, 'portal_restart', {}, true);
  const restartDeadline = Date.now() + 20000;
  while (handshakeCount === beforeRestart && Date.now() < restartDeadline) await new Promise(resolve => setTimeout(resolve, 100));
  assert(handshakeCount > beforeRestart, 'Portal restart must establish a new connection');
  await page.waitForFunction(async () => (await window.beings.snapshot()).portal.phase === 'connected', null, { timeout: 15000 });
  // Tool approval can dismiss settings. Reopen the view to check its rendered state.
  if (!await page.locator('#client-settings-dialog').isVisible()) await openClientSettings(page);
  await page.getByRole('tab', { name: 'Portal', exact: true }).click();
  await page.locator('#portal-phase').filter({ hasText: '已连接' }).waitFor({ timeout: 15000 });
  pid = (await page.evaluate(() => window.beings.snapshot())).portal.pid;
  await page.screenshot({ path: 'test-results/portal.png' });
  const saved = await readFile(path.join(dir, 'profile/connection.json'), 'utf8'); assert(!saved.includes(token));
  assert.equal(errors.length, 0, errors.join('\n'));
  await saveTrace();
  await app.close(); app = null;
  assert.throws(() => process.kill(pid, 0), /ESRCH/);
  // Retire the index fixture from the server; synchronized local history should
  // remain available after restart even when absent from the latest response.
  for (let i = messages.length - 1; i >= 0; i--) if (messages[i].indexOnly) messages.splice(i, 1);
  // Reload encrypted settings from disk, without asking for the token again.
  app = await launchDesktop({ executablePath, env: { ...process.env, PORTAL_DESKTOP_USER_DATA: profile } });
  const restored = await app.firstWindow();
  await waitForChatReady(restored);
  await restored.locator('#chat-frame').getByRole('button', { name: /跳转到提问.*请帮我写一份问候/ }).click();
  await restored.locator('#chat-frame').getByText('本机 Portal 已完成操作。', { exact: false }).waitFor();
  assert.equal(await restored.locator('#chat-frame').getByRole('button', { name: /跳转到提问.*第一项/ }).count(), 1, 'Restart preserves cached history absent from the latest server response');
  assert.equal((await restored.evaluate(() => window.beings.snapshot())).settings.hasToken, true);
  assert.equal(await restored.evaluate(() => window.beings.appearance()), 'dark');
  if (background.enabled) {
    backgroundTest = true;
    const beforeBackground = handshakeCount;
    await restored.evaluate(async () => { const { settings } = await window.beings.snapshot(); await window.beings.save({ ...settings, backgroundEnabled: true, permissionMode: 'full-access' }); });
    await restored.waitForFunction(async () => (await window.beings.snapshot()).portal.phase === 'connected', null, { timeout: 25000 });
    const backgroundSnapshot = await restored.evaluate(() => window.beings.snapshot());
    assert.equal(backgroundSnapshot.background.enabled, true);
    pid = backgroundSnapshot.portal.pid;
    assert(handshakeCount > beforeBackground);
    const beforeQuit = await rpc('tools/call', { name: 'portal_file_write', arguments: { path: 'before-quit.txt', content: 'background still connected' } });
    assert(!beforeQuit.isError);
    assert.equal(await readFile(path.join(dir, '工作目录/before-quit.txt'), 'utf8'), 'background still connected');
    await app.close(); app = null;
    process.kill(pid, 0);
    // The same engine can read the workspace, but writes require a live approval channel.
    const afterQuit = await rpc('tools/call', { name: 'portal_file_read', arguments: { path: 'before-quit.txt' } });
    assert(!afterQuit.isError);
    assert.equal(afterQuit.content[0].text, 'background still connected');
    const denied = await rpc('tools/call', { name: 'portal_file_write', arguments: { path: 'after-quit.txt', content: 'requires approval' } });
    assert.equal(denied.isError, true);
    assert.equal(denied.error.error, 'approval_unavailable');
    await assert.rejects(readFile(path.join(dir, '工作目录/after-quit.txt')), { code: 'ENOENT' });
    const beforeCrash = handshakeCount;
    process.kill(pid, 'SIGKILL');
    const deadline = Date.now() + 25000;
    while (handshakeCount === beforeCrash && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 250));
    assert(handshakeCount > beforeCrash, 'launchd must restart the crashed Portal while the client is closed');
    assert((await rpc('tools/list')).tools.some(tool => tool.name === 'portal_file_write'));
    // Reload the login registration with no Electron process, as launchd does at login.
    const serviceRecord = JSON.parse(await readFile(path.join(dir, 'profile/portal-service.json'), 'utf8'));
    const runSystem = promisify(execFile);
    const definition = JSON.parse((await runSystem('/usr/bin/plutil', ['-convert', 'json', '-o', '-', serviceRecord.file])).stdout);
    assert.equal(definition.RunAtLoad, true);
    assert.deepEqual(definition.KeepAlive, { PathState: { [path.join(serviceRecord.root, '.portal-start-failure')]: false } });
    assert(!JSON.stringify(definition).includes(token));
    await runSystem('/bin/launchctl', ['bootout', `gui/${process.getuid()}/${serviceRecord.label}`]);
    const beforeLogin = handshakeCount;
    for (let attempt = 0; ; attempt++) {
      try { await runSystem('/bin/launchctl', ['bootstrap', `gui/${process.getuid()}`, serviceRecord.file]); break; }
      catch (error) { if (attempt >= 19 || error.code !== 5) throw error; await new Promise(resolve => setTimeout(resolve, 500)); }
    }
    const loginDeadline = Date.now() + 20000;
    while (handshakeCount === beforeLogin && Date.now() < loginDeadline) await new Promise(resolve => setTimeout(resolve, 250));
    assert(handshakeCount > beforeLogin, 'loading the saved login registration must connect without launching the client');
    app = await launchDesktop({ executablePath, env: { ...process.env, PORTAL_DESKTOP_USER_DATA: profile } });
    const reopened = await app.firstWindow();
    await waitForChatReady(reopened);
    await reopened.waitForFunction(async () => (await window.beings.snapshot()).portal.phase === 'connected', null, { timeout: 15000 });
    const reattached = await reopened.evaluate(() => window.beings.snapshot());
    assert.notEqual(reattached.portal.pid, pid);
    pid = reattached.portal.pid;
    await openPlace(reopened, 'portal');
    await reopened.screenshot({ path: 'test-results/background-portal.png' });
    await reopened.getByRole('button',{name:'本机配置',exact:true}).click();
    assert.equal(await reopened.locator('#background-input').isChecked(), true);
    await reopened.getByText(/打开客户端时自动启动 Portal/).waitFor();
    await reopened.screenshot({ path: 'test-results/background-settings.png' });
    await reopened.locator('#close-client-settings').click();
    const stableHandshakes = handshakeCount;
    await reopened.waitForTimeout(1000); assert.equal(handshakeCount, stableHandshakes, 'reopening must not restart the existing background service');
    pid = (await reopened.evaluate(() => window.beings.snapshot())).portal.pid;
    assert((await rpc('tools/list')).tools.some(tool => tool.name === 'client_download_ping'));
    await reopened.evaluate(() => window.beings.stopPortal());
    const stopped = await reopened.evaluate(() => window.beings.snapshot());
    assert.equal(stopped.background.enabled, false); assert.equal(stopped.settings.backgroundEnabled, false);
    await reopened.waitForTimeout(1000); assert.throws(() => process.kill(pid, 0), /ESRCH/);
    await app.close(); app = null;
    app = await launchDesktop({ executablePath, env: { ...process.env, PORTAL_DESKTOP_USER_DATA: profile } });
    const disabledWindow = await app.firstWindow();
    await waitForChatReady(disabledWindow);
    await disabledWindow.locator('#rail-main-chat-trigger').and(
      disabledWindow.getByRole('button', { name: /^willow$/i, disabled: true }),
    ).waitFor();
    assert.equal((await disabledWindow.evaluate(() => window.beings.snapshot())).background.enabled, false);
    assert.throws(() => process.kill(pid, 0), /ESRCH/);
    console.log('PASS: real LaunchAgent install, tool call after client quit, SIGKILL recovery, login registration reload without client, reattach without restart, stop disables login startup across client restarts.');
  }
  console.log('PASS: packaged app, encrypted persistence, local chat + SSE, real Rust Relay/tool call + stdio Kit, workspace boundary, stop, restart, process cleanup.');
} catch (error) {
  console.error((await readFile(path.join(profile, 'logs', 'client-errors.log'), 'utf8').catch(() => '')).split('\n').slice(-15).join('\n'));
  if (app) {
    const page = app.windows()[0];
    if (page) {
      await mkdir('test-results', { recursive: true });
      console.error(await page.evaluate(async () => (await window.beings.snapshot()).portal.logs.slice(-12)).catch(() => []));
      await page.screenshot({ path: 'test-results/failure.png' }).catch(() => {});
      console.error((await page.locator('body').innerText().catch(() => '')).slice(-3000));
    }
  }
  throw error;
} finally { await cleanup(); }
