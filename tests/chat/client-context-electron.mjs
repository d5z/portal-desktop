// Real sandboxed Electron IDB + authenticated Desktop bridge; no visible chat needed.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { WebSocketServer } from 'ws';

const directory = await mkdtemp(path.join(os.tmpdir(), 'portal-client-context-'));
let application, portal;
const relayServer = createServer(async (request, response) => {
  if (request.url === '/client-context.js') {
    response.writeHead(200,{'content-type':'text/javascript'});
    response.end(await readFile('desktop/generated/client-context.js'));
  } else if (request.url === '/client-context-host.html') {
    response.writeHead(200, {'content-type':'text/html'});
    response.end('<!doctype html><script src="client-context.js"></script>');
  } else { response.writeHead(404); response.end(); }
});
const sockets = new WebSocketServer({ server: relayServer, path: '/_relay' });
let connected;
const ready = new Promise(resolve => { connected = resolve; });
const pending = new Map();
let nextId = 0, relay;
sockets.on('connection', socket => {
  let handshaken = false;
  socket.on('message', bytes => {
    const message = JSON.parse(bytes.toString());
    if (!handshaken) {
      assert.equal(message.loom_token, 'client-context-fixture');
      handshaken = true; relay = socket;
      socket.send(JSON.stringify({ ok: true, relay_keepalive: 'text-v1' })); connected(); return;
    }
    if (message.type === 'keepalive') { socket.send(JSON.stringify({ type: 'keepalive_ack' })); return; }
    const request = pending.get(message.id);
    if (request) { pending.delete(message.id); clearTimeout(request.timer); request.resolve(message); }
  });
});
await new Promise(resolve => relayServer.listen(0, '127.0.0.1', resolve));
const endpoint = `http://127.0.0.1:${relayServer.address().port}/client-context-fixture`;
const relayRequest = (method, params) => new Promise((resolve, reject) => {
  const id = ++nextId;
  const timer = setTimeout(() => { pending.delete(id); reject(new Error('Rust client command timed out')); }, 15000);
  pending.set(id, { resolve, timer });
  relay.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
});
const rpc = (name, args, sceneId) => relayRequest('tools/call', { name, arguments: args, _meta: { scene_id: sceneId } });
try {
  const entry = path.join(directory, 'fixture.cjs');
  await build({ stdin: { contents: `
    import { app, protocol, BrowserWindow } from 'electron';
    import { registerLocalProtocol, configureLocalSession } from './desktop/main/app/protocol';
    import { ClientContextReader } from './desktop/main/chat/client-context';
    import { chatCacheScope } from './desktop/shared/chat/history';
    import { ClientCommandServer } from './desktop/main/chat/client-server';
    import { ChatSessions } from './desktop/main/chat/scene';
    import { createSceneCommand } from './desktop/main/chat/scene-commands';
    import { MutationQueue } from './desktop/main/app/mutations';
    import { ApprovalDialogs } from './desktop/main/chat/approval-dialogs';
    import { WorkNetwork } from './desktop/main/work/network';
    import { readFile } from 'node:fs/promises';
    const disabled = app.commandLine.getSwitchValue('disable-features').split(',').filter(name => name !== 'ThirdPartyStoragePartitioning');
    app.commandLine.removeSwitch('disable-features');
    app.commandLine.appendSwitch('disable-features', disabled.join(','));
    app.setPath('userData', ${JSON.stringify(path.join(directory, 'profile'))});
    protocol.registerSchemesAsPrivileged([{ scheme: 'beings', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
    app.on('window-all-closed', () => {});
    app.whenReady().then(async () => {
      registerLocalProtocol(${JSON.stringify(path.resolve('desktop/generated'))}, { handle: async () => new Response('', {status:404}) });
      configureLocalSession();
      let accountId;
      const reader = new ClientContextReader(${JSON.stringify(new URL('/', endpoint).href)}, endpoint =>
        chatCacheScope(endpoint, accountId ? { desktopAccess: 'linked', accountId } : undefined));
      let activeEndpoint = ${JSON.stringify(endpoint)};
      const work = new WorkNetwork(() => 'beings://desktop/', () => ({directory:${JSON.stringify(directory)},endpoint:activeEndpoint}));
      work.readTasks = async () => ({endpoint:activeEndpoint,tasks:[],subagentReady:false});
      work.sceneIds = () => ['scene-b'];
      const approvals = new ApprovalDialogs(() => {});
      work.confirmCommand = (title, detail, signal, count) =>
        approvals.request({ title, detail, signal, removal:count===undefined?undefined:{kind:'work',count}, message: '允许 Being 执行此事项操作？' });
      const sessions = new ChatSessions(${JSON.stringify(directory)}, {scene_id:'desktop-main',scene_meta:{client:'test',scene_label:'主对话'}}, (endpoint,id) => reader.hasSceneSends(endpoint,id), endpoint=>endpoint);
      await sessions.load();
      const sceneChanges = [];
      const sceneCommand = createSceneCommand(sessions, new MutationQueue().run, () => activeEndpoint, (...change) => sceneChanges.push(change), () => accountId || activeEndpoint, input => approvals.request(input));
      const server = new ClientCommandServer(${JSON.stringify(path.join(directory, 'client.json'))}, () => activeEndpoint, (request, signal) =>
        // Stub the outer tool gate only. Deletion still requires a distinct desktop decision.
        request.verb === 'security-approve' ? Promise.resolve('allow-once')
          : request.verb === 'work' ? work.context(request.args, signal, request.sceneId)
          : request.verb === 'scene' ? sceneCommand(request, signal)
          : reader.execute({...request, scenes: [{scene_id:"desktop-empty",scene_meta:{client:"test",scene_label:"新会话"}}]}));
      await server.start();
      globalThis.fixture = { reader, server, sessions, sceneChanges, approvals, work, switchBeing: id => { activeEndpoint = id; }, switchAccount: id => { accountId = id; }, registration: JSON.parse(await readFile(${JSON.stringify(path.join(directory, 'client.json'))}, 'utf8')) };
      const seed = new BrowserWindow({show:false, webPreferences:{sandbox:true, contextIsolation:true, nodeIntegration:false}});
      await seed.loadURL(${JSON.stringify(new URL('/client-context-host.html', endpoint).href)});
      const frame = seed.webContents.mainFrame;
      for (const row of [
        [activeEndpoint, 'scene-b', '跨场景 Electron 历史'],
        ['loom:alice:' + encodeURIComponent(activeEndpoint), 'scene-alice', 'Alice 的历史'],
      ]) {
        await frame.executeJavaScript('(' + (async (scope, sceneId, content) => {
          await window.clientCommand(scope, 'scenes', '');
          const db = await new Promise((resolve, reject) => { const req = indexedDB.open('loom-history-' + encodeURIComponent(scope)); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
          const tx = db.transaction('messages', 'readwrite');
          tx.objectStore('messages').put({ seq: 1, role: 'user', content, scene_id: sceneId, at: '2026-09-21T00:00:00Z' });
          await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = reject; }); db.close();
        }).toString() + ')(...' + JSON.stringify(row) + ')');
      }
      seed.destroy();
      globalThis.fixture.ready = true;
    });
  `, resolveDir: process.cwd(), loader: 'ts' }, bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: entry });
  application = await electron.launch({ args: [entry], env: { ...process.env } });
  for (let i = 0; i < 100 && !await application.evaluate(() => globalThis.fixture?.ready); i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(await application.evaluate(() => globalThis.fixture?.ready), true);
  const registration = await application.evaluate(() => globalThis.fixture.registration);
  const invoke = async (verb, args = '', sceneId) => {
    const response = await fetch(`http://127.0.0.1:${registration.port}/command`, { method: 'POST', headers: { authorization: `Bearer ${registration.token}` }, body: JSON.stringify({ endpoint, verb, args, sceneId }) });
    assert.equal(response.status, 200);
    const data = await response.json();
    assert.equal(data.error, undefined);
    return data.text;
  };
  assert.match(await invoke('context', 'scene-b'), /跨场景 Electron 历史/);
  assert.equal(await invoke('context', '', 'scene-b'), await invoke('context', 'scene-b'));
  assert.match(await invoke('scenes'), /scene-b.*messages: 1/);
  await application.evaluate(() => globalThis.fixture.switchAccount('alice'));
  assert.match(await invoke('context', 'scene-alice'), /Alice 的历史/);
  assert.match(await invoke('context', 'scene-b'), /no locally cached/);
  const linkedScenes = await invoke('scenes');
  assert.match(linkedScenes, /scene-alice.*messages: 1/);
  assert.doesNotMatch(linkedScenes, /scene-b/);
  await application.evaluate(() => globalThis.fixture.switchAccount('bob'));
  assert.match(await invoke('context', 'scene-alice'), /no locally cached/);
  assert.doesNotMatch(await invoke('scenes'), /scene-alice|scene-b/);
  await application.evaluate(() => globalThis.fixture.switchAccount(undefined));
  await application.evaluate(() => globalThis.fixture.reader.close());
  assert.match(await invoke('context', 'scene-b'), /跨场景 Electron 历史/);
  await writeFile(path.join(directory, 'portal.toml'), `name = "client-context-fixture"\nworkspace = ${JSON.stringify(directory)}\nkits_enabled = false\n[tools]\nexec = true\ncustom_tools_enabled = false\n`);
  portal = spawn(process.env.PORTAL_CLIENT_CONTEXT_BINARY || path.resolve('resources', process.platform === 'win32' ? 'heart-portal.exe' : 'heart-portal'), ['--config', path.join(directory, 'portal.toml')], {
    cwd: directory, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env,
      PORTAL_CONNECT_LINK: endpoint + '/?token=client-context-fixture',
      HEART_PORTAL_CLIENT_FILE: path.join(directory, 'client.json'),
      HEART_PORTAL_CLIENT_MANAGED: '1', HEART_PORTAL_SUPERVISED: '1',
    },
  });
  let diagnostics = '';
  portal.stderr.on('data', data => { diagnostics += data; });
  let readyTimer;
  try { await Promise.race([ready, new Promise((_, reject) => { readyTimer = setTimeout(() => reject(new Error('Relay did not connect: ' + diagnostics)), 15000); })]); }
  finally { clearTimeout(readyTimer); }
  const contextResult = await rpc('portal_exec', { command: '@context' }, 'scene-b');
  assert.equal(contextResult.error, undefined);
  assert.match(contextResult.result.content[0].text, /跨场景 Electron 历史/);
  const scenesResult = await rpc('portal_exec', { command: '@scenes' });
  assert.match(scenesResult.result.content[0].text, /scene-b.*messages: 1/);
  assert.match(scenesResult.result.content[0].text, /desktop-empty — 新会话.*messages: 0/);
  // Reserved client verbs must never execute their arguments as shell syntax.
  const unknown = await rpc('portal_exec', { command: '@context missing-scene ; echo forbidden' });
  assert.ok(unknown.error || unknown.result?.isError);
  const resultValue = reply => {
    assert.equal(reply.error, undefined);
    assert(!reply.result.isError, JSON.stringify(reply.result.content));
    return JSON.parse(reply.result.content[0].text);
  };
  assert.deepEqual(resultValue(await rpc('portal_client', {}, 'scene-b')), { capabilities: ['work', 'scene'] });
  const serviceHelp = resultValue(await rpc('portal_client', {operation:'/help'}, 'desktop-main'));
  assert.match(serviceHelp.services.scene, /capability=scene/);
  assert.match(serviceHelp.services.context, /@context/);
  assert.match(serviceHelp.services.plugins, /@plugins/);
  assert.match(serviceHelp.services.connector, /kit_search_tools/);
  assert.match(serviceHelp.services.connector, /confirmation_required.*user confirmation/);
  assert.match(serviceHelp.services.connector, /Do not request enablement again.*installation, account and tool/);
  assert.match(serviceHelp.services.subagent, /portal_subagent_spawn.*scene_id/);
  assert.match(serviceHelp.services.subagent, /fresh local session without the parent conversation/);
  assert.match(serviceHelp.services.subagent, /task permissions.*app authorizations.*never pass credentials/);
  assert.match(serviceHelp.services.work, /portal_work/);
  assert.match(serviceHelp.services.files, /remove the file manually/);
  const published = (await relayRequest('tools/list', {})).result.tools;
  assert.match(serviceHelp.services.sending, /sender, recipients, full message or attachments.*original app/);
  assert(!published.some(row => row.name === 'portal_mail_send'));
  for (const [tool, args] of [['portal_mail_send', {}], ['portal_desktop_action', {action:'send'}]]) {
    const denied = await rpc(tool, args, 'desktop-main');
    assert.ok(denied.error || denied.result?.isError);
  }
  const original = path.join(directory, 'keep-me.txt');
  await writeFile(original, 'unchanged');
  assert(!published.some(row => row.name === 'portal_file_delete'));
  const unsupported = await rpc('portal_file_delete', {path:original}, 'desktop-main');
  assert.ok(unsupported.error || unsupported.result?.isError);
  assert.equal(await readFile(original,'utf8'),'unchanged');
  assert.deepEqual(serviceHelp.built_in_tools.sort(), published.map(tool => tool.name).sort());
  assert.match(published.find(tool => tool.name === 'portal_client').description, /\/help/);
  assert.doesNotMatch(JSON.stringify(serviceHelp), /跨场景 Electron 历史|client-context-fixture/);
  assert.deepEqual(await application.evaluate(() => globalThis.fixture.sceneChanges), []);
  const approval = async (title, allow, scope, beforeAnswer, count) => {
    let pending;
    for (let i = 0; i < 40 && !pending; i++) {
      pending = await application.evaluate(() => globalThis.fixture.approvals.current());
      if (!pending) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(pending?.title, title);
    assert.match(pending.detail, scope);
    assert.deepEqual(pending.removal,count===undefined?{kind:'scene'}:{kind:'work',count});
    assert(!pending.remember && !pending.items);
    await beforeAnswer?.(pending);
    await application.evaluate((_electron, { id, allow }) => globalThis.fixture.approvals.answer(id, allow), { id: pending.id, allow });
  };
  const sceneCall = (operation, args = {}, source = 'desktop-main') => rpc('portal_client', {capability:'scene',operation:'scene.'+operation,...args},source);
  assert.deepEqual(resultValue(await sceneCall('list')).scenes, [{scene_id:'desktop-main',name:'主对话',is_main:true}]);
  assert.deepEqual(resultValue(await sceneCall('update.help')).actions, [{operation:'scene.update',fields:['scene_id','name'],description:'修改已有对话名称，保留对话 ID 和历史。'}]);
  assert.match(resultValue(await sceneCall('create.help')).actions[0].optional.activate, /true/);
  const activeScene = () => application.evaluate((_, key) => globalThis.fixture.sessions.current(key).scene_id, endpoint);
  const createdScene = resultValue(await sceneCall('create', {input_json:JSON.stringify({name:'项目讨论'})}));
  assert.match(createdScene.scene_id, /^desktop-/);
  assert.equal(createdScene.name, '项目讨论');
  assert.equal(await activeScene(),'desktop-main');
  const sceneId = createdScene.scene_id;
  assert.deepEqual(resultValue(await sceneCall('get',{id:sceneId})), createdScene);
  const renamed = resultValue(await sceneCall('update',{input:{scene_id:sceneId,name:'交付讨论'}}));
  assert.deepEqual(renamed,{...createdScene,name:'交付讨论'});
  for (const denied of [
    await sceneCall('create',{input:{name:'越权场景'}},sceneId),
    await sceneCall('create',{input:{name:'缺少来源'}},null),
    await sceneCall('update',{input:{scene_id:'desktop-main',name:'改主对话'}}),
    await sceneCall('delete',{id:'desktop-main'}),
    await sceneCall('update',{input:{scene_id:sceneId,name:'无效字段',endpoint:'other'}}),
    await sceneCall('create',{input:{name:'无效布尔值',activate:'true'}}),
    await sceneCall('select',{id:sceneId},'web-scene'),
    await sceneCall('select',{id:'missing-scene'}),
  ]) assert.ok(denied.error || denied.result?.isError);
  assert.deepEqual(resultValue(await sceneCall('select',{id:sceneId})),{...renamed,selected:true});
  assert.equal(await activeScene(),sceneId);
  assert.deepEqual(resultValue(await sceneCall('list',{},sceneId)).scenes[1],renamed);
  assert.deepEqual(resultValue(await sceneCall('select',{id:'desktop-main'},sceneId)),
    {scene_id:'desktop-main',name:'主对话',is_main:true,selected:true});
  assert.equal(await activeScene(),'desktop-main');
  const opened = resultValue(await sceneCall('create',{input:{name:'创建后打开',activate:true}}));
  assert.equal(opened.selected,true);
  assert.equal(await activeScene(),opened.scene_id);
  const declined = sceneCall('delete',{id:opened.scene_id});
  await approval('移除 1 个对话？', false, /创建后打开[\s\S]*返回主对话/);
  assert.deepEqual(resultValue(await declined),{cancelled:true});
  assert.equal(await activeScene(),opened.scene_id);
  const stale = sceneCall('delete',{id:opened.scene_id});
  await approval('移除 1 个对话？', true, /创建后打开/, async () => {
    await application.evaluate(() => globalThis.fixture.switchAccount('other'));
  });
  const rejected = await stale;
  assert.ok(rejected.error || rejected.result?.isError);
  await application.evaluate(() => globalThis.fixture.switchAccount(undefined));
  assert.equal(await activeScene(),opened.scene_id);
  const setPending=async queued=>{
    const host=application.windows().find(win=>win.url().endsWith('/client-context-host.html'));
    assert(host);
    await host.evaluate(async ({endpoint,id,queued})=>{
      const db=await new Promise((resolve,reject)=>{
        const request=indexedDB.open('portal-scene-outbox');
        request.onsuccess=()=>resolve(request.result);
        request.onerror=()=>reject(request.error);
      });
      const tx=db.transaction('sends','readwrite');
      const store=tx.objectStore('sends');
      if(queued)store.put({id,endpoint,scene:{sceneId:id},text:'待核实',phase:'sending',files:[]});
      else store.delete(id);
      await new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
      db.close();
    },{endpoint,id:opened.scene_id,queued});
  };
  const changedQueue=sceneCall('delete',{id:opened.scene_id});
  await approval('移除 1 个对话？',true,/创建后打开/,()=>setPending(true));
  const late=await changedQueue;
  assert.ok(late.error||late.result?.isError);
  const beforeApproval=await sceneCall('delete',{id:opened.scene_id});
  assert.ok(beforeApproval.error||beforeApproval.result?.isError);
  assert.equal(await activeScene(),opened.scene_id);
  assert(!await application.evaluate(()=>globalThis.fixture.approvals.current()));
  await setPending(false);
  console.log('PASS Being removal refused for both existing and newly pending records');
  const removeOpened = sceneCall('delete',{id:opened.scene_id});
  await approval('移除 1 个对话？', true, new RegExp(opened.scene_id), async () => {
    // Exceed both legacy transport deadlines while the desktop decision is pending.
    if (process.argv.includes('--slow-review')) await new Promise(resolve => setTimeout(resolve, 11000));
  });
  assert.deepEqual(resultValue(await removeOpened),{scene_id:opened.scene_id,deleted:true});
  assert.equal(await activeScene(),'desktop-main');
  const removeOther = rpc('portal_exec', {command:'heart-portal scene scene delete ' + sceneId}, 'desktop-main');
  await approval('移除 1 个对话？', true, /交付讨论/);
  assert.deepEqual(resultValue(await removeOther),{scene_id:sceneId,deleted:true});
  assert.equal(resultValue(await sceneCall('list')).scenes.length,1);
  assert.deepEqual(await application.evaluate(() => globalThis.fixture.sceneChanges),[
    [endpoint,false,false],[endpoint,false,false],[endpoint,true,true],[endpoint,true,true],
    [endpoint,true,true],[endpoint,false,true],[endpoint,false,false],
  ]);
  const savedScenes = JSON.parse(await readFile(path.join(directory, 'chat-sessions.json'),'utf8'));
  assert.deepEqual(savedScenes.groups[endpoint].scenes.map(scene=>scene.scene_id),['desktop-main']);
  const catalogTool = published.find(tool => tool.name === 'portal_work');
  assert.match(catalogTool.description, /task\.get.*task\.attention/);
  assert.match(catalogTool.inputSchema.properties.operation.description, /group\.action\.help/);
  assert(!Object.hasOwn(catalogTool.inputSchema.properties, 'capability'));
  const catalog = resultValue(await rpc('portal_work', {}, 'scene-b'));
  assert.deepEqual(catalog.groups, ['goal', 'project', 'task', 'run', 'delivery']);
  assert(catalog.groups.every(group => typeof catalog.descriptions[group] === 'string'));
  const legacyHelp = resultValue(await rpc('portal_exec', { command: 'heart-portal work task --help' }, 'scene-b'));
  const help = resultValue(await rpc('portal_work', { operation: 'task' }, 'scene-b'));
  assert.deepEqual(help.actions.map(row => row.operation), legacyHelp.actions.map(row => row.operation));
  assert.match(legacyHelp.actions[0].command, /^heart-portal work /);
  const declineHelp = resultValue(await rpc('portal_work', {operation:'run.decline.help'}, 'scene-b'));
  assert.match(declineHelp.actions[0].fields, /dispatch_id/);
  const plan = await rpc('portal_work', {operation:'goal.plan'}, 'scene-b');
  assert.match(plan.result.content[0].text, /work-plan/);
  assert.doesNotMatch(JSON.stringify([catalog,help,declineHelp,plan.result.content]), /@work|heart-portal work|portal_exec/);
  assert(help.actions.every(row => typeof row.description === 'string'));
  const getHelp = resultValue(await rpc('portal_work', { operation: 'task.get.help' }, 'scene-b'));
  assert.deepEqual(getHelp.actions, [help.actions.find(row => row.operation === 'task.get')]);
  assert.equal(getHelp.actions[0].requiredId, 'item_id');
  assert.match(getHelp.actions[0].pagination, /next_cursor/);
  const projectHelp = resultValue(await rpc('portal_work', { operation: 'project.add.help' }, 'scene-b'));
  assert.match(projectHelp.actions[0].description, /目录选择窗口/);
  const pageHelp = resultValue(await rpc('portal_work', { operation: 'run.page.help' }, 'scene-b'));
  assert.match(pageHelp.actions[0].fields, /snapshot, offset/);
  const created = resultValue(await rpc('portal_work', { operation: 'task.create', input_json: JSON.stringify({ title: '原子事项测试' }) }, 'scene-b'));
  assert.equal(created.sourceSceneId, 'scene-b');
  assert.equal(created.stage, 'todo');
  const workItem = resultValue(await rpc('portal_exec', { command: 'heart-portal work task get ' + created.id }, 'scene-b'));
  assert.equal(workItem.id, created.id);
  assert.equal(workItem.title, '原子事项测试');
  assert.equal(workItem.latest_run.status, 'not_started');
  assert.deepEqual(resultValue(await rpc('portal_work', { operation: 'task.get', id: created.id }, 'scene-b')), workItem);
  assert.deepEqual(resultValue(await rpc('portal_client', { capability: 'work', operation: 'task.get', id: created.id }, 'scene-b')), workItem);
  const answerWithoutId = await rpc('portal_work', {
    operation: 'task.answer', input: { item_id: created.id, prompt: 'Unexpected question' },
  }, 'scene-b');
  assert.ok(answerWithoutId.error || answerWithoutId.result?.isError);
  const question = resultValue(await rpc('portal_work', {
    operation: 'task.ask', input: { item_id: created.id, prompt: 'Which option?', options: ['A', 'B'] },
  }, 'scene-b'));
  assert.equal(question.status, 'open');
  const askWithId = await rpc('portal_work', {
    operation: 'task.ask', input: { item_id: created.id, id: question.id, action: 'defer' },
  }, 'scene-b');
  assert.ok(askWithId.error || askWithId.result?.isError);
  const answer = resultValue(await rpc('portal_work', {
    operation: 'task.answer', input: { item_id: created.id, id: question.id, action: 'answer', answer: 'A' },
  }, 'scene-b'));
  assert.equal(answer.status, 'answered');
  assert.equal(answer.answer, 'A');
  const workCall = (operation, input) => rpc('portal_work', { operation, input }, 'scene-b');
  const operation = async (name, input) => resultValue(await workCall(name, input));
  const failed = async (name, input, reason) => {
    const reply = await workCall(name, input);
    assert.ok(reply.error || reply.result?.isError);
    assert.match(JSON.stringify(reply), reason);
  };
  const goalDetail = async id => resultValue(await rpc('portal_work', { operation: 'goal.get', id }, 'scene-b'));
  const projectDetail = async id => resultValue(await rpc('portal_work', { operation: 'project.get', id }, 'scene-b'));
  const taskDetail = async id => resultValue(await rpc('portal_work', { operation: 'task.get', id }, 'scene-b'));
  const manual = await application.evaluate(async (_electron, endpoint) => {
    const response = await globalThis.fixture.work.handle(new Request('beings://desktop/api/work/goals', {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint }, body: JSON.stringify({ title: '人创建的目标', outcome: '保留原始描述' }),
    }));
    return response.json();
  }, endpoint);
  const changedGoal = await operation('goal.update', { goal_id: manual.id, title: 'Being 改标题', expectedVersion: manual.version });
  assert.equal(changedGoal.id, manual.id);
  assert.equal(changedGoal.outcome, manual.outcome);
  await failed('goal.update', { goal_id: manual.id, title: '过期版本', expectedVersion: manual.version }, /已更新/);
  assert.equal((await operation('goal.update', { goal_id: manual.id, status: 'done', expectedVersion: changedGoal.version })).status, 'done');
  assert.equal((await operation('goal.update', { goal_id: manual.id, status: 'active', expectedVersion: changedGoal.version })).status, 'active');

  const beingGoal = await operation('goal.create', { title: 'Being 创建的目标' });
  assert.equal(beingGoal.sourceSceneId, 'scene-b');
  const records = await application.evaluate(async (_electron, endpoint) => (await globalThis.fixture.work.handle(new Request('beings://desktop/api/work/goals', {
    headers: { 'X-Being-Endpoint': endpoint },
  }))).json(), endpoint);
  assert.equal(records.find(row => row.id === beingGoal.id).title, beingGoal.title);
  for (const name of ['project.rename', 'goal.delete', 'project.delete']) {
    assert.equal((await operation(name + '.help')).actions[0].operation, name);
  }
  const { project } = await operation('project.add', { name: '同名项目' });
  const { project: sameName } = await operation('project.add', { name: '同名项目' });
  assert.equal(project.directory, '');
  assert.notEqual(project.id, sameName.id);
  const renamedProject = await operation('project.rename', { project_id: project.id, name: '新项目名' });
  assert.deepEqual(renamedProject, { id: project.id, name: '新项目名' });
  assert.equal((await projectDetail(sameName.id)).project.name, sameName.name);
  assert.equal((await projectDetail(project.id)).project.directory, '');
  await failed('project.rename', { project_id: project.id, executor: '' }, /名称/);
  await operation('project.rules', { project_id: project.id, instruction: '项目额外要求' });
  const linked = await operation('project.link', { project_id: project.id, goal_id: manual.id });
  assert.equal(linked.goalId, manual.id);
  await operation('project.link', { project_id: project.id, goal_id: '', expectedGoalId: manual.id });
  assert.equal((await projectDetail(project.id)).project.goalId, undefined);
  await failed('project.link', { project_id: project.id, goal_id: beingGoal.id, expectedGoalId: manual.id }, /已变化/);
  await operation('project.link', { project_id: project.id, goal_id: manual.id });
  assert.equal((await projectDetail(project.id)).project.rules.instruction, '项目额外要求');
  const parent = await operation('task.create', { title: '独立任务', goalIds: [manual.id] });
  const child = await operation('task.create', { title: '子任务', parentId: parent.id });
  assert.equal(parent.projectId, '');
  assert.equal(child.parentId, parent.id);
  assert.equal((await taskDetail(child.id)).parent_id, parent.id);
  const pageOfChildren = await operation('task.get', { item_id: parent.id, section: 'subtasks' });
  assert.deepEqual(pageOfChildren.entries.map(row => row.id), [child.id]);
  await operation('task.update', { item_id: child.id, parentId: '' });
  await operation('task.update', { item_id: parent.id, projectId: project.id });
  const moved = await operation('task.update', { item_id: child.id, projectId: project.id, parentId: parent.id });
  assert.equal(moved.projectId, project.id);
  assert.equal(moved.parentId, parent.id);
  assert.equal(resultValue(await rpc('portal_work', { operation: 'task.detail', id: child.id }, 'scene-b')).parentId, parent.id);
  await operation('task.link-goal', { item_id: child.id, goalId: beingGoal.id, add: true });
  assert.deepEqual((await taskDetail(child.id)).goal_ids, [beingGoal.id]);
  assert((await goalDetail(beingGoal.id)).tasks.some(task => task.id === child.id));
  const done = await operation('task.update', { item_id: child.id, stage: 'done' });
  assert.deepEqual(done.runIds, []);
  assert.equal(done.stage, 'done');
  assert.equal((await operation('task.update', { item_id: child.id, stage: 'todo' })).stage, 'todo');

  await failed('goal.delete', { goal_id: manual.id, deleteProjects: 'true' }, /布尔/);
  const cancelledDelete = operation('goal.delete', { goal_id: manual.id });
  await approval('删除目标', false, /保留/, undefined, 1);
  assert.deepEqual(await cancelledDelete, { cancelled: true });
  assert.equal((await goalDetail(manual.id)).id, manual.id);
  const removeGoal = operation('goal.delete', { goal_id: manual.id });
  await approval('删除目标', true, /保留/, undefined, 1);
  assert.deepEqual(await removeGoal, { id: manual.id });
  assert.equal((await projectDetail(project.id)).project.goalId, undefined);
  assert.deepEqual((await taskDetail(parent.id)).goal_ids, []);
  const removeProject = operation('project.delete', { project_id: project.id });
  await approval('删除项目', true, /保留/, undefined, 1);
  assert.deepEqual(await removeProject, { id: project.id });
  assert.equal((await taskDetail(child.id)).project_id, '');
  assert.equal((await taskDetail(child.id)).parent_id, parent.id);
  await failed('project.rename', { project_id: project.id, name: '已删除' }, /尚未同步/);

  const { project: disposable } = await operation('project.add', { name: '测试级联项目', goal_id: beingGoal.id });
  const disposableTask = await operation('task.create', { title: '测试级联任务', projectId: disposable.id });
  const cascade = operation('goal.delete', { goal_id: beingGoal.id, deleteProjects: true });
  await approval('删除目标', true, /同时删除/, undefined, 3);
  assert.deepEqual(await cascade, { id: beingGoal.id });
  await failed('task.get', { item_id: disposableTask.id }, /不存在/);
  assert.equal((await taskDetail(child.id)).id, child.id);
  assert.deepEqual((await taskDetail(child.id)).goal_ids, []);
  const { project: cascadeProject } = await operation('project.add', { name: '只级联项目的任务' });
  const cascadeTask = await operation('task.create', { title: '另一个级联任务', projectId: cascadeProject.id });
  const removeBoth = operation('project.delete', { project_id: cascadeProject.id, deleteTasks: true });
  await approval('删除项目', true, /同时删除/, undefined, 2);
  assert.deepEqual(await removeBoth, { id: cascadeProject.id });
  await failed('task.get', { item_id: cascadeTask.id }, /不存在/);
  const removeParent = operation('task.delete', { item_id: parent.id });
  await approval('删除任务', true, /work_/, undefined, 1);
  assert.deepEqual(await removeParent, { id: parent.id });
  assert.equal((await taskDetail(child.id)).parent_id, undefined);
  await application.evaluate(() => globalThis.fixture.switchBeing('another-being'));
  const foreign = await workCall('task.get', { item_id: child.id });
  assert.ok(foreign.error || foreign.result?.isError);
  await application.evaluate((_electron, endpoint) => globalThis.fixture.switchBeing(endpoint), endpoint);
  assert.equal((await taskDetail(child.id)).id, child.id);

  await application.evaluate(async () => { globalThis.fixture.reader.close(); await globalThis.fixture.server.close(); });
  if (process.argv.includes('--slow-review')) console.log('PASS: confirmed after 11s, denied stale account, preserved file with unavailable delete tool');
  console.log('PASS: Rust MCP relay, Desktop authentication, scene CRUD, Work CRUD, confirmation and Being isolation.');
} finally {
  if (portal && portal.exitCode === null) {
    portal.kill('SIGTERM');
    await new Promise(resolve => portal.once('exit', resolve));
  }
  sockets.clients.forEach(socket => socket.terminate());
  await new Promise(resolve => sockets.close(resolve));
  await new Promise(resolve => relayServer.close(resolve));
  await application?.close();
  await rm(directory, { recursive: true, force: true });
}
