// Runs the packaged Electron app against a local HTTP + WSS fixture and the real Rust engine.
// Never sends a chat or executes a tool against a real Being.
import { launchDesktop } from '../support/electron-lifecycle.mjs';
import { WebSocketServer } from 'ws';
import { createServer } from 'node:http';
import { mkdtemp, rm, readFile, mkdir, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { linkTestRuntime, desktopExecutable, backgroundCoverage, waitForChatReady, clickChatControl, clickWhenPointerReady } from '../support/desktop.mjs';
import { c as archive } from 'tar';

const executablePath = await desktopExecutable();
const background = backgroundCoverage();
if (!background.enabled) console.log('SKIP: ' + background.reason);

const dir = await mkdtemp(path.join(tmpdir(), 'beings-e2e-'));
const token = 'local-fixture-token';
const sceneId = 'desktop-smoke-fixture';
const profile = path.join(dir, 'profile');
await mkdir(profile, { recursive: true });
if(process.argv.includes('--local-permissions')) await linkTestRuntime(profile);
await writeFile(path.join(profile, 'chat-scene.json'), JSON.stringify({ scene_id: sceneId }));
const messages = [{ seq: 1, role: 'being', content: '你好，我在这里。我们可以从一个想法开始。', scene_id: sceneId, at: new Date().toISOString() }];
let seq = 2, rpcID = 0, relay = null, chatBody = null, stopCount = 0, handshakeCount = 0;
let expectedBeing = 'willow';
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
      assert.equal(msg.loom_token, token); assert.equal(msg.being_id, expectedBeing);
      socket.send(JSON.stringify({ ok: true, being_id: expectedBeing, relay_keepalive: 'text-v1' }));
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
  const [result] = await Promise.all([
    rpc('tools/call', { name, arguments: args }),
    page.getByRole('dialog', { name: '此操作需要你的允许' }).getByRole('button', { name: allow ? /^允许(这一次|并记住)$/ : '拒绝', exact: true }).click(),
  ]);
  await page.getByRole('dialog', { name: '此操作需要你的允许' }).waitFor({ state: 'hidden' });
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
    if (app) {
      const child = app.process();
      await app.close().catch(() => {});
      if(child.exitCode===null && child.signalCode===null) {
        const exited=new Promise(resolve=>child.once('exit',resolve));
        child.kill('SIGKILL');
        await exited;
      }
    }
    if (backgroundTest) {
      const label = 'town.beings.portal-desktop.portal.' + createHash('sha256').update(path.join(dir, 'profile')).digest('hex').slice(0, 16);
      const run = promisify(execFile);
      await run('/bin/launchctl', ['bootout', `gui/${process.getuid()}/${label}`]).catch(() => {});
      await rm(path.join(homedir(), 'Library/LaunchAgents', label + '.plist'), { force: true });
      await run('/bin/launchctl', ['enable', `gui/${process.getuid()}/${label}`]).catch(() => {});
    }
    for (const client of wss.clients) client.terminate();
    wss.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  })();
}
for (const [signal, code] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.once(signal, () => { void cleanup().finally(() => process.exit(code)); });
}
smoke: try {
  app = await launchDesktop({ executablePath, env: { ...process.env, PORTAL_DESKTOP_USER_DATA: profile } });
  const page = await app.firstWindow();
  traceContext = app.context();
  await traceContext.tracing.start({ screenshots: true, snapshots: true });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.getByRole('button', { name: '连接我的 Being' }).waitFor();
  const dedicated=process.argv.includes('--local-permissions');
  if(dedicated) assert.equal((await page.evaluate(()=>window.beings.snapshot())).settings.allowExec,true);
  if(!dedicated) await mkdir(path.join(dir,'工作目录'));
  // First-run login is covered by the Home tests. This fixture connects to a local test Being.
  await page.evaluate(settings => window.beings.save(settings), {
    connectionLink: `http://127.0.0.1:${port}/willow/?token=${token}`,
    portalName: 'react-smoke', workspace: dedicated?'':path.join(dir, '工作目录'), backgroundEnabled: false,
    autoStart: true, allowExec: false, kitsEnabled: false,
  });
  const frame = page.locator('#chat-frame');
  await frame.getByText('你好，我在这里。我们可以从一个想法开始。').waitFor();
  const childFrame = page.mainFrame();
  assert.equal(await page.locator('iframe#chat-frame').count(), 0);
  assert.equal(await childFrame.evaluate(() => typeof require), 'undefined');
  assert.equal(await childFrame.evaluate(() => document.documentElement.outerHTML.includes('local-fixture-token')), false);
  assert.equal(await childFrame.evaluate(async () => (await fetch('beings://chat/api/exec')).status), 404);
  if(process.argv.includes('--local-permissions')){
    const intro=page.getByRole('complementary',{name:'本机权限'});
    await intro.waitFor({timeout:10000});
    await intro.getByText(/默认可读写自己的 Portal 专属目录/).waitFor();
    assert.equal(await intro.getByRole('button',{name:'本机权限',exact:true}).count(),0);
    await intro.getByRole('button',{name:'跳过'}).click();
    await intro.waitFor({state:'hidden'});
    await openClientSettings(page);
    const settings=page.locator('#client-settings-dialog');
    const showConfig = async () => {
      await settings.locator('#settings-tab-portal').click();
      await settings.getByRole('button',{name:'本机配置',exact:true}).click();
      await settings.locator('#workspace-input').waitFor();
      assert.equal(await settings.getByRole('combobox',{name:'工作目录权限'}).count(),0);
    };
    await showConfig();
    await settings.locator('#settings-form').scrollIntoViewIfNeeded();
    await settings.locator('.portal-config').screenshot({path:'test-results/portal-settings-layout.png'});
    assert.equal(await settings.getByRole('button',{name:'本机权限',exact:true}).count(),0);
    assert.equal(await settings.locator('.capabilities').count(),0);
    await settings.getByRole('tab',{name:'权限',exact:true}).click();
    await settings.locator('input[name="access-mode"]:checked').waitFor();
    await settings.screenshot({path:'test-results/permissions-settings-layout.png'});
    for (const radio of await settings.locator('input[name="access-mode"]').all()) {
      const button=await radio.boundingBox(), row=await radio.locator('..').boundingBox();
      assert(button && row && button.width <= 24 && button.x - row.x < 24);
    }
    const closeSettings = settings.locator('#close-client-settings');
    await closeSettings.click({timeout:4000});
    await settings.waitFor({state:'hidden',timeout:3000}).catch(async error=>{
      console.log('After X',await settings.innerText());
      throw error;
    });
    console.log('PASS X closes local permissions opened through the sidebar');
    await openClientSettings(page);
    await showConfig();
    await settings.locator('#background-input').click();
    await settings.getByRole('tab',{name:'权限',exact:true}).click();
    await settings.locator('input[name="access-mode"]:checked').waitFor();
    await closeSettings.click({timeout:4000});
    await settings.screenshot({path:'test-results/settings-close-draft.png'});
    await settings.getByRole('button',{name:'放弃并关闭',exact:true}).click({timeout:4000});
    await settings.waitFor({state:'hidden',timeout:3000});
    console.log('PASS X offers discard on a pending configuration, then closes');
    await openClientSettings(page);
    await settings.locator('#settings-tab-permissions').click();
    const local=settings.locator('#settings-panel-permissions');
    const access=local.getByRole('combobox',{name:'工作目录',exact:true});
    await access.waitFor();
    const workspaceRevoke=access.locator('..').getByRole('button',{name:'撤销',exact:true});
    assert.equal(await workspaceRevoke.count(),0);
    assert.equal(await access.inputValue(),'edit');
    assert.deepEqual(await access.locator('option').allTextContents(),['只读','可读写']);
    const before=await page.evaluate(()=>window.beings.localFilePermissions());
    assert.equal(before.grants.length,0);
    assert.deepEqual(before.resources.map(item=>item.kind),['workspace']);
    assert.equal(before.resources[0].dedicated,true);
    assert.equal(before.resources[0].rule,'edit');
    assert.equal((await local.textContent()).includes('\\\\?\\'),false);
    assert.equal(await local.locator('#exec-input').isChecked(),false);
    await page.screenshot({path:'test-results/local-permissions-packaged.png'});
    const picker=local.locator('input[type=file][data-workspace-import]');
    const dropZone=local.locator('button[data-workspace-import]');
    const expectCopy=async (count,total)=>{
      await local.getByText('已复制 '+count+' / '+total+' 个文件到专属目录。',{exact:true})
        .waitFor({timeout:10000}).catch(async error=>{console.log(await local.innerText());throw error});
    };
    const sourceFile=path.join(dir,'资料 A.txt');
    const second=path.join(dir,'资料 B.txt');
    const dragged=path.join(dir,'drop.txt');
    const copyOf=file=>path.join(before.resources[0].path,path.basename(file));
    await writeFile(sourceFile,'first');
    await writeFile(second,'second');
    await writeFile(dragged,'dragged');
    const folder=path.join(dir,'Selected folder');
    await mkdir(folder);
    await picker.setInputFiles(sourceFile);
    await expectCopy(1,1);
    assert.equal(await readFile(copyOf(sourceFile),'utf8'),'first');
    await writeFile(copyOf(sourceFile),'separate');
    await picker.setInputFiles([sourceFile,second]);
    await expectCopy(1,2);
    await local.getByText(/已有同名文件，未覆盖/).waitFor();
    assert.equal(await readFile(sourceFile,'utf8'),'first');
    assert.equal(await readFile(copyOf(sourceFile),'utf8'),'separate');
    assert.equal(await readFile(copyOf(second),'utf8'),'second');
    await dropZone.scrollIntoViewIfNeeded();
    const bounds=await dropZone.boundingBox();
    const session=await page.context().newCDPSession(page);
    try {
      for(const type of ['dragEnter','dragOver','drop']){
        await session.send('Input.dispatchDragEvent',{
          type,x:bounds.x+bounds.width/2,y:bounds.y+bounds.height/2,
          data:{items:[],files:[dragged],dragOperationsMask:1},
        });
      }
    } finally {await session.detach()}
    await expectCopy(1,1);
    assert.equal(await readFile(copyOf(dragged),'utf8'),'dragged');
    assert.deepEqual(await page.evaluate(()=>window.beings.localFilePermissions()),before);
    await page.screenshot({path:'test-results/local-permissions-import.png'});
    await access.selectOption('read');
    await picker.waitFor({state:'detached'});
    await local.getByRole('button',{name:'保存',exact:true}).click();
    await page.waitForFunction(async()=>(await window.beings.workspacePermission()).rule==='read');
    await local.getByText('权限已保存。').waitFor();
    assert.equal(await dropZone.count(),0);
    assert.equal(await workspaceRevoke.count(),0);
    await access.selectOption('edit');
    await local.getByRole('button',{name:'保存',exact:true}).click();
    await picker.waitFor({state:'attached'});
    assert.equal(await workspaceRevoke.count(),0);
    const addLocation=local.getByRole('button',{name:'添加位置',exact:true});
    let revisionAfterRules=before.revision+2;
    for(const [name,chosen,property] of [['添加文件',sourceFile,'openFile'],['添加文件夹',folder,'openDirectory']]){
      await app.evaluate(({dialog},{chosen,property})=>{
        dialog.showOpenDialog=async(_window,options)=>{
          if(options.properties.length!==1||options.properties[0]!==property)throw Error('Unexpected picker');
          return {canceled:false,filePaths:[chosen]};
        };
      },{chosen,property});
      await addLocation.click();
      const item=local.getByRole('menuitem',{name,exact:true});
      await item.waitFor();
      if(property==='openFile')await settings.screenshot({path:'test-results/permission-add-location.png'});
      await item.click();
      await local.getByText(chosen,{exact:true}).first().waitFor({timeout:5000});
      assert.equal((await page.evaluate(()=>window.beings.workspacePermission())).revision,revisionAfterRules);
      const control=local.getByRole('combobox',{name:chosen,exact:true});
      const isFolder=property==='openDirectory';
      const actions=control.locator('..');
      const save=actions.getByRole('button',{name:'保存',exact:true});
      const discard=actions.getByRole('button',{name:'放弃修改',exact:true});
      const revoke=actions.getByRole('button',{name:isFolder?'删除':'撤销',exact:true});
      assert.equal(await control.locator('option:checked').textContent(),isFolder?'只读':'未授权');
      assert.deepEqual(await control.locator('option:not([hidden])').allTextContents(),
        isFolder?['禁止访问','只读','可读写']:['只读','可读写']);
      if(isFolder){
        await discard.click();
        await control.waitFor({state:'detached'});
        assert.equal((await page.evaluate(()=>window.beings.workspacePermission())).revision,revisionAfterRules);
        await addLocation.click();
        await item.click();
        await save.click();
        await revoke.waitFor();
        assert.equal(await control.inputValue(),'read');
        await control.selectOption('deny');
        await discard.click();
        assert.equal(await control.inputValue(),'read');
        assert.equal((await page.evaluate(()=>window.beings.workspacePermission())).revision,revisionAfterRules+1);
        await control.selectOption('deny');
        await save.click();
        await revoke.waitFor();
        assert.equal(await control.inputValue(),'deny');
        await local.getByRole('button',{name:'刷新',exact:true}).click();
        assert.equal(await control.inputValue(),'deny');
        await settings.screenshot({path:'test-results/permission-folder-denied.png'});
        revisionAfterRules+=2;
      }
      await control.selectOption(isFolder?'edit':'read');
      await save.click();
      await revoke.waitFor();
      const granted=await page.evaluate(()=>window.beings.localFilePermissions());
      const resource=granted.resources.find(item=>path.toNamespacedPath(item.path)===path.toNamespacedPath(chosen));
      assert.equal(resource.rule,property==='openFile'?'read':'edit');
      assert.equal(await workspaceRevoke.count(),0);
      await revoke.scrollIntoViewIfNeeded();
      if(isFolder)await settings.screenshot({path:'test-results/permission-folder-saved.png'});
      await revoke.click();
      await local.getByRole('status').filter({hasText:isFolder?'已删除目录配置':'已撤销'}).waitFor();
      await control.waitFor({state:'detached'});
      assert.equal(await revoke.count(),0);
      const saved=await page.evaluate(()=>window.beings.localFilePermissions());
      revisionAfterRules+=2;
      assert.equal(saved.revision,revisionAfterRules);
      assert.equal(saved.resources[0].rule,'edit');
      assert.deepEqual(saved.resources.map(item=>item.id),[before.resources[0].id]);
      if(isFolder){
        const selected=await page.evaluate(()=>window.beings.localFilePermissions('folder'));
        assert.equal(selected.resources.find(item=>item.id===resource.id).rule,null,'deletion must remove the database rule');
        await readdir(chosen);
      }
    }
    console.log('PASS workspace and file unchanged, folder defaults to read, discard, persist deny, edit and delete only its configuration');
    if(process.argv.includes('--folder-rules'))break smoke;
    const command=local.locator('#exec-input');
    const listsCommand=async()=>(await rpc('tools/list')).tools.some(tool=>tool.name==='portal_exec');
    assert.equal(await listsCommand(),false);
    for(const enabled of [true,false]){
      const earlier=handshakeCount;
      const engine=await page.evaluate(async()=>(await window.beings.snapshot()).portal.pid);
      assert(engine);
      await command.click();
      await page.waitForFunction(async enabled=>{
        const {settings}=await window.beings.snapshot();
        const toggle=document.querySelector('#exec-input');
        return settings.allowExec===enabled&&toggle?.checked===enabled&&!toggle.disabled;
      },enabled);
      await access.waitFor();
      assert.equal(handshakeCount,earlier);
      assert.equal(await page.evaluate(async()=>(await window.beings.snapshot()).portal.pid),engine);
      assert.equal(await listsCommand(),enabled);
      assert.equal(await access.inputValue(),'edit');
    }
    await closeSettings.click();
    await settings.waitFor({state:'hidden',timeout:3000});
    console.log('PASS X closes after permission changes and command toggle');
    await openClientSettings(page);
    await settings.locator('#settings-tab-portal').click();
    await settings.getByRole('button',{name:'本机配置',exact:true}).click();
    await settings.locator('#workspace-input').waitFor();
    assert.equal((await page.evaluate(()=>window.beings.localFilePermissions())).revision,revisionAfterRules);
    const original=await page.evaluate(async()=>(await window.beings.snapshot()).settings.workspace);
    const chosen=path.join(dir,'Selected workspace');
    await mkdir(chosen);
    await app.evaluate(({dialog},chosen)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[chosen]})},chosen);
    const pick=settings.getByRole('button',{name:'更改目录',exact:true});
    await pick.click();
    const accessChoice=settings.getByRole('combobox',{name:'工作目录权限',exact:true});
    await settings.getByText(/仅保存位置/).waitFor();
    assert.equal(await accessChoice.count(),0);
    assert.notEqual(await page.evaluate(async()=>(await window.beings.snapshot()).settings.workspace),chosen);
    assert.equal(await settings.locator('#save-settings').innerText(),'保存');
    const saveLocation=async()=>{
      await settings.locator('#save-settings').click();
      await settings.getByText(/新任务使用新位置/).waitFor({state:'hidden',timeout:45000});
      await settings.locator('#save-settings:enabled').waitFor();
    };
    await saveLocation();
    await page.waitForFunction(async chosen=>{
      const {settings}=await window.beings.snapshot();
      return settings.workspace===chosen && (await window.beings.workspacePermission().catch(()=>null))?.rule===null;
    },chosen,{timeout:30000});
    assert.equal((await page.evaluate(()=>window.beings.workspacePermission())).revision,revisionAfterRules);
    await settings.locator('#settings-tab-permissions').click();
    await access.waitFor();
    assert.equal(await access.inputValue(),'ask');
    assert.deepEqual(await access.locator('option:not([hidden])').allTextContents(),['只读','可读写']);
    await access.selectOption('read');
    await local.getByRole('button',{name:'保存',exact:true}).click();
    await local.getByText('权限已保存。').waitFor();
    await settings.locator('#settings-tab-portal').click();
    if(!await pick.isVisible())await settings.getByRole('button',{name:'本机配置',exact:true}).click();
    await pick.waitFor();
    console.log('PASS changing location does not grant access, only Local permissions saves a workspace rule');
    const inherited=path.join(chosen,'Inherited');
    await mkdir(inherited);
    const revision=await page.evaluate(async()=>(await window.beings.workspacePermission()).revision);
    for(const [directory,rule] of [[inherited,'read'],[folder,null],[original,'edit']]){
      await app.evaluate(({dialog},directory)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[directory]})},directory);
      await pick.click();
      await page.waitForFunction(directory=>document.querySelector('#workspace-input')?.value===directory,directory);
      await settings.getByText(/仅保存位置/).waitFor();
      assert.equal(await accessChoice.count(),0);
      await saveLocation();
      await page.waitForFunction(async ({directory,rule})=>{
        const {settings}=await window.beings.snapshot();
        return settings.workspace===directory && (await window.beings.workspacePermission().catch(()=>null))?.rule===rule;
      },{directory,rule},{timeout:45000});
      const list=await page.evaluate(()=>window.beings.localFilePermissions());
      assert.equal(list.revision,revision,'Position-only changes must preserve all permissions');
      assert.equal(list.resources[0].kind,'workspace');
      assert.equal(list.resources[0].rule,directory===inherited?null:rule);
      if(rule==='read')assert.equal(list.resources[0].parent,'read');
    }
    await openPlace(page, 'chat');
    const switchBeing=async (being,enabled)=>{
      expectedBeing=being;
      const beforeSwitch=handshakeCount;
      const next=await page.evaluate(async link=>{
        const {settings}=await window.beings.snapshot();
        return window.beings.save({...settings,connectionLink:link});
      },`http://127.0.0.1:${port}/${being}/?token=${token}`);
      assert.equal(next.settings.being,being);
      assert.equal(next.settings.allowExec,enabled);
      await page.waitForFunction(async () => (await window.beings.snapshot()).portal.phase === 'connected');
      assert(handshakeCount>beforeSwitch);
      assert.equal(await listsCommand(),enabled);
      return next.settings.workspace;
    };
    assert.notEqual(await switchBeing('cedar',true),original);
    assert.equal(await switchBeing('willow',false),original);
    await saveTrace();
    await app.close();
    const beforeRestart=handshakeCount;
    app=await launchDesktop({executablePath,env:{...process.env,PORTAL_DESKTOP_USER_DATA:profile}});
    const reopened=await app.firstWindow();
    await reopened.waitForFunction(async()=>{
      const {settings,portal}=await window.beings.snapshot();
      return settings.hasToken && !!portal.pid && portal.phase==='connected';
    });
    const saved=await reopened.evaluate(async()=>(await window.beings.snapshot()).settings);
    assert.equal(saved.being,'willow');
    assert.equal(saved.allowExec,false);
    assert(handshakeCount>beforeRestart);
    assert.equal(await listsCommand(),false);
    console.log('PASS command default on, explicit off, new Being on, original off after return and restart, including engine tool lists');
    assert.deepEqual(errors,[]);
    console.log('PASS packaged Electron + managed Portal, read-only list, file rule save, scoped revocation, live command availability without restarting and location-only changes preserving inheritance and revocation');
    break smoke;
  }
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
  const rejected = await toolWithApproval(page, 'portal_file_write', { path: '../outside.txt', content: 'no' }, false);
  assert(rejected.isError || JSON.stringify(rejected).includes('outside workspace'));
  await openPlace(page, 'chat');
  // Attachment upload/parse/delivery uses the dedicated real transport fixture
  // in tests/attachments/attachments-electron.mjs; this relay smoke test exercises Portal tool calls.
  await frame.locator('#input').fill('请帮我写一份问候。');
  await frame.locator('#send-btn').dispatchEvent('click');
  await page.getByRole('dialog', { name: '此操作需要你的允许' }).getByRole('button', { name: /^允许(这一次|并记住)$/ }).click();
  await frame.getByText('本机 Portal 已完成操作。', { exact: false }).waitFor();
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
    await app.close(); app = null;
    process.kill(pid, 0);
    // The client is gone: the same Rust engine still accepts real tool calls.
    const afterQuit = await rpc('tools/call', { name: 'portal_file_write', arguments: { path: 'after-quit.txt', content: 'background still connected' } });
    assert(!afterQuit.isError);
    assert.equal(await readFile(path.join(dir, '工作目录/after-quit.txt'), 'utf8'), 'background still connected');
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
    await disabledWindow.getByRole('button', { name: /^willow · 返回主对话$/i }).waitFor();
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
