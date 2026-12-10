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
const relayServer = createServer((request, response) => {
  if (request.url === '/client-context-host.html') {
    response.writeHead(200, {'content-type':'text/html'});
    response.end('<!doctype html><iframe src="beings://chat/client-context.html"></iframe>');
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
    import { ClientCommandServer } from './desktop/main/chat/client-server';
    import { ChatSessions } from './desktop/main/chat/scene';
    import { createSceneCommand } from './desktop/main/chat/scene-commands';
    import { MutationQueue } from './desktop/main/app/mutations';
    import { WorkNetwork } from './desktop/main/portal/work-network';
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
      const reader = new ClientContextReader(${JSON.stringify(new URL('/', endpoint).href)});
      const work = new WorkNetwork(() => 'beings://desktop/', () => ({directory:${JSON.stringify(directory)},endpoint:${JSON.stringify(endpoint)}}));
      work.readTasks = async () => ({endpoint:${JSON.stringify(endpoint)},tasks:[],subagentReady:false});
      const sessions = new ChatSessions(${JSON.stringify(directory)}, {scene_id:'desktop-main',scene_meta:{client:'test',scene_label:'主对话'}});
      await sessions.load();
      const sceneChanges = [];
      const sceneCommand = createSceneCommand(sessions, new MutationQueue().run, () => ${JSON.stringify(endpoint)}, (...change) => sceneChanges.push(change));
      const server = new ClientCommandServer(${JSON.stringify(path.join(directory, 'client.json'))}, () => ${JSON.stringify(endpoint)}, (request, signal) =>
        request.verb === 'work' ? work.context(request.args, signal, request.sceneId)
          : request.verb === 'scene' ? sceneCommand(request, signal)
          : reader.execute({...request, scenes: [{scene_id:"desktop-empty",scene_meta:{client:"test",scene_label:"新会话"}}]}));
      await server.start();
      globalThis.fixture = { reader, server, sessions, sceneChanges, registration: JSON.parse(await readFile(${JSON.stringify(path.join(directory, 'client.json'))}, 'utf8')) };
      const seed = new BrowserWindow({show:false, webPreferences:{sandbox:true, contextIsolation:true, nodeIntegration:false}});
      await seed.loadURL(${JSON.stringify(new URL('/client-context-host.html', endpoint).href)});
      const frame = seed.webContents.mainFrame.frames.find(frame => frame.url === 'beings://chat/client-context.html');
      if (!frame) throw new Error('Missing embedded cache frame');
      await frame.executeJavaScript('window.clientCommand(' + JSON.stringify(${JSON.stringify(endpoint)}) + ', "scenes", "")');
      await frame.executeJavaScript(
        '(' + (async () => {
          const db = await new Promise((resolve, reject) => { const req = indexedDB.open('loom-history-' + encodeURIComponent(${JSON.stringify(endpoint)})); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
          const tx = db.transaction('messages', 'readwrite');
          tx.objectStore('messages').put({ seq: 1, role: 'user', content: '跨场景 Electron 历史', scene_id: 'scene-b', at: '2026-09-21T00:00:00Z' });
          await new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onerror = reject; }); db.close();
        }).toString() + ')()');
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
    assert(!reply.result.isError);
    return JSON.parse(reply.result.content[0].text);
  };
  assert.deepEqual(resultValue(await rpc('portal_client', {}, 'scene-b')), { capabilities: ['work', 'scene'] });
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
  assert.deepEqual(resultValue(await sceneCall('delete',{id:opened.scene_id})),{scene_id:opened.scene_id,deleted:true});
  assert.equal(await activeScene(),'desktop-main');
  assert.deepEqual(resultValue(await sceneCall('delete',{id:sceneId})),{scene_id:sceneId,deleted:true});
  assert.equal(resultValue(await sceneCall('list')).scenes.length,1);
  assert.deepEqual(await application.evaluate(() => globalThis.fixture.sceneChanges),[
    [endpoint,false,false],[endpoint,false,false],[endpoint,true,true],[endpoint,true,true],
    [endpoint,true,true],[endpoint,false,true],[endpoint,false,false],
  ]);
  const savedScenes = JSON.parse(await readFile(path.join(directory, 'chat-sessions.json'),'utf8'));
  assert.deepEqual(savedScenes.groups[endpoint].scenes.map(scene=>scene.scene_id),['desktop-main']);
  const catalogTool = (await relayRequest('tools/list', {})).result.tools.find(tool => tool.name === 'portal_work');
  assert.match(catalogTool.description, /task\.get.*task\.attention/);
  assert.match(catalogTool.inputSchema.properties.operation.description, /group\.action\.help/);
  assert(!Object.hasOwn(catalogTool.inputSchema.properties, 'capability'));
  const catalog = resultValue(await rpc('portal_work', {}, 'scene-b'));
  assert.deepEqual(catalog.groups, ['goal', 'project', 'task', 'run', 'delivery']);
  assert(catalog.groups.every(group => typeof catalog.descriptions[group] === 'string'));
  const help = resultValue(await rpc('portal_exec', { command: 'heart-portal work task --help' }, 'scene-b'));
  assert.deepEqual(resultValue(await rpc('portal_work', { operation: 'task' }, 'scene-b')), help);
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
  await application.evaluate(async () => { globalThis.fixture.reader.close(); await globalThis.fixture.server.close(); });
  console.log('PASS: Rust MCP relay → authenticated Desktop bridge → scene CRUD, scene selection, and compatible Work operations.');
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
