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
import { withComputerFixture } from '../packaging/portal-computer-fixture.mjs';

const directory = await mkdtemp(path.join(os.tmpdir(), 'portal-client-context-'));
const testComputer = process.argv.includes('--computer');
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
    import {ClientCapabilityRuntime,defineCapability} from './desktop/main/capabilities/runtime';
    import {contextCapability} from './desktop/main/chat/context-capability';
    import {workCapability} from './desktop/main/work/capability';
    import {pluginCapability} from './desktop/main/plugins/capability';
    import { authorizeCapability } from './desktop/main/capabilities/policy';
    import { ToolApproval } from './desktop/main/chat/tool-approval';
    import { PortalComputer } from './desktop/main/computer/capability';
    import { ComputerPreview } from './desktop/main/computer/preview';
    import { computerDriver } from './desktop/main/computer/native';
    import { ClientCommandServer } from './desktop/main/portal/client-server';
    import { ChatSessions } from './desktop/main/chat/scene';
    import { ChatProxy } from './desktop/main/chat/proxy';
    import { createSceneCapability } from './desktop/main/chat/scene-commands';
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
      const approvals = new ApprovalDialogs(() => {});
      const workApproval = new ToolApproval(() => 'supervised', input => approvals.request(input));
      work.confirmCommand = (title, detail, signal, followsPortal) =>
        workApproval.confirm({ title, detail, signal, message: '允许 Being 执行此事项操作？' }, followsPortal);
      const sessions = new ChatSessions(${JSON.stringify(directory)}, {scene_id:'desktop-main',scene_meta:{client:'test',scene_label:'主对话'}});
      await sessions.load();
      const sceneChanges = [];
      const proxy = new ChatProxy(() => ({ endpoint:activeEndpoint,token:'fixture',homeAccountId:accountId }),
        async (_,init) => Response.json(JSON.parse(init.body)), () => sessions.current(activeEndpoint));
      const submitted = await proxy.handle(new Request('beings://chat/api/chat/stream', {method:'POST',
        body:JSON.stringify({message:'读取本轮资料',scene_meta:{guide:'x'.repeat(8000)+'结束'}})}));
      const guide = (await submitted.json()).scene_meta.guide;
      globalThis.detailId = guide.match(/"id":"([^"]+)"/)[1];
      const sceneCommand = createSceneCapability(sessions, new MutationQueue().run, () => activeEndpoint, (...change) => sceneChanges.push(change),
        (endpoint,scene,id)=>proxy.sceneContext(endpoint,scene,id));
      const consent = new ToolApproval(()=>'supervised',async value=>{
        (globalThis.reviewed ??= []).push(value.tool);
        return true;
      });
      const driver = ${testComputer} && computerDriver(${JSON.stringify(path.resolve('resources'))});
      const preview = driver && new ComputerPreview(frame => {
        globalThis.previewFrame = frame;
        if (frame && !frame.live && process.platform === 'darwin') preview.control(frame.id, 'watch');
      }, driver.watchWindow.bind(driver));
      const computer = driver && new PortalComputer(driver, consent,
        ({endpoint,sceneId}) => endpoint === activeEndpoint && sessions.current(endpoint).scene_id === sceneId, () => true, preview);
      if (computer) app.once('will-quit', () => computer.close());
      const server = new ClientCommandServer(${JSON.stringify(path.join(directory, 'client.json'))}, () => activeEndpoint, {'security-approve':(request, signal) => consent.request(request,signal)},new ClientCapabilityRuntime([
        workCapability((command,signal,sceneId,input)=>work.context(command,signal,sceneId,input)),
        sceneCommand,
        contextCapability(request=>reader.execute({...request,scenes:[{scene_id:"desktop-empty",scene_meta:{client:"test",scene_label:"新会话"}}]})),
        pluginCapability({agentCommand:async()=>JSON.stringify({plugins:[]})}),
        defineCapability({name:'bookmarks',description:'Test-only bookmarks',operations:{
          'links.create':{
            description:'Save a bookmark',effect:'write',
            inputSchema:{type:'object',properties:{title:{type:'string'}},required:['title'],additionalProperties:false},
            example:{title:'A'},
            execute:async(input,context)=>JSON.stringify({title:input.title,source:context.sceneId})
          }
        }}),
        ...(computer ? [computer.capability()] : []),
      ],async(context,plan)=>{
        (globalThis.plans ??= []).push(plan);
        return authorizeCapability(context,plan,consent,{allowExec:true});
      }));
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
    const response = await fetch(`http://127.0.0.1:${registration.port}/command`, { method: 'POST', headers: { authorization: `Bearer ${registration.token}` }, body: JSON.stringify({ endpoint, verb:'capability',call:{capability:'context',operation:verb==='scenes'?'context.scenes':'context.read',input:args?{scene_id:args}:{},allowExec:false,supervised:true},sceneId }) });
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
  portal = spawn(process.env.PORTAL_CLIENT_CONTEXT_BINARY || path.resolve('resources', process.platform === 'win32' ? 'heart-portal.exe' : 'heart-portal'), ['--config', path.join(directory, 'portal.toml'),'--permission-mode','supervised'], {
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
  const structured = await rpc('portal_client',{capability:'context',operation:'context.read'},'scene-b');
  assert.match(structured.result.content[0].text,/跨场景 Electron 历史/);
  assert.deepEqual(resultValue(await rpc('portal_client',{capability:'plugins',operation:'plugins.available'})),{plugins:[]});
  await application.evaluate(()=>{globalThis.plans=[]});
  assert.deepEqual(resultValue(await rpc('portal_client', {}, 'scene-b')).capabilities, ['work','scene','context','plugins','bookmarks',...(testComputer ? ['computer'] : [])]);
  const serviceHelp = resultValue(await rpc('portal_client', {operation:'/help'}, 'desktop-main'));
  assert.match(serviceHelp.services.scene, /scene.create.help/);
  assert.match(serviceHelp.services.context, /context.read/);
  assert.match(serviceHelp.services.plugins, /plugins.describe/);
  assert.match(serviceHelp.portal_services.connector, /kit_search_tools/);
  assert.match(serviceHelp.portal_services.connector, /confirmation_required.*user confirmation/);
  assert.match(serviceHelp.portal_services.connector, /Do not request enablement again.*installation, account and tool/);
  assert.match(serviceHelp.portal_services.subagent, /portal_subagent_spawn.*scene_id/);
  assert.match(serviceHelp.portal_services.subagent, /fresh local session without the parent conversation/);
  assert.match(serviceHelp.portal_services.subagent, /task permissions.*app authorizations.*never pass credentials/);
  assert.match(serviceHelp.services.work, /portal_work/);
  assert.equal(resultValue(await rpc('portal_work',{operation:'task.create.help'},'desktop-main')).actions[0].operation,'task.create');
  assert.deepEqual(await application.evaluate(() => globalThis.plans ?? []), []);
  const capability = 'bookmarks';
  const index = resultValue(await rpc('portal_client', {capability}, 'scene-b'));
  const detail = resultValue(await rpc('portal_client', {capability,operation:index.actions[0].operation+'.help'}, 'scene-b'));
  const example = detail.actions[0].toolExample;
  const injected = await rpc('portal_client',{...example,input:{...example.input,sceneId:'other'}},'scene-b');
  assert.ok(injected.error || injected.result?.isError);
  assert.deepEqual(await application.evaluate(()=>globalThis.plans),[]);
  assert.deepEqual(resultValue(await rpc(serviceHelp.tools[capability],example,'scene-b')),{title:'A',source:'scene-b'});
  assert.deepEqual(await application.evaluate(()=>globalThis.plans.map(p=>[p.operation,p.effect])),[['links.create','write']]);
  await application.evaluate(()=>{globalThis.plans=[]});
  const published = (await relayRequest('tools/list', {})).result.tools;
  assert.equal(published.some(tool => tool.name === 'portal_computer'), testComputer);
  if (testComputer) {
    assert.equal(registration.computerProtocol,1);
    assert.equal(serviceHelp.tools.computer,'portal_computer');
    assert.match(serviceHelp.usage, /portal_client.*capability=computer/);
    const computer = (operation, scene = 'desktop-main') => rpc('portal_computer', {operation}, scene);
    const operations = resultValue(await computer('computer')).actions;
    assert.ok(operations.some(action => action.operation === 'computer.observe'));
    const [observe] = resultValue(await computer('computer.observe.help')).actions;
    assert.equal(observe.toolExample.operation, 'computer.observe');
    assert(!Object.hasOwn(observe.toolExample,'capability'));
    const status = resultValue(await computer('computer.status'));
    for (const args of [{capability:'computer'}, {operation:'computer'}]) {
      assert.deepEqual(resultValue(await rpc('portal_client',args,'desktop-main')).actions, operations);
    }
    for (const args of [{capability:'computer',operation:'computer.status'}, {operation:'computer.status'}]) {
      assert.deepEqual(resultValue(await rpc('portal_client',args,'desktop-main')), status);
    }
    if (process.platform === 'darwin') assert.equal(status.authorizedHost,true);
    else assert.equal(status.available,true);
    for (const rejected of [
      await computer('computer.status',null),
      await computer('computer.status','inactive'),
      await rpc('portal_client',{capability:'computer',operation:'computer.status'},null),
      await rpc('portal_client',{operation:'computer.status'},'inactive'),
      await rpc('portal_client',{operation:'computer.status',taskId:'sub_untrusted'},'desktop-main'),
      await rpc('portal_computer',{operation:'computer.status',taskId:'sub_untrusted'},'desktop-main'),
    ]) assert.ok(rejected.error || rejected.result?.isError);
    assert(!await application.evaluate(()=> globalThis.reviewed.includes('portal_computer')));
    if (process.platform === 'darwin' && status.accessibility) {
      await withComputerFixture(async target => {
        const selector = { app: 'pid:' + target.pid, window_id: target.window_id };
        const call = async (operation, input, mime = 'image/jpeg') => {
          const viaClient = ['computer.observe', 'computer.click', 'computer.set-value'].includes(operation);
          const reply = viaClient
            ? await rpc('portal_client', {
                ...(operation === 'computer.click' && { capability: 'computer' }),
                operation, input_json: JSON.stringify(input),
              }, 'desktop-main')
            : await rpc('portal_computer', {operation, input}, 'desktop-main');
          const result = resultValue(reply);
          assert(!('pointer' in result), 'The local pointer must stay out of the model response');
          assert(!result.screenshot && !JSON.stringify(result).includes('DO_NOT_EXPOSE_FIXTURE_PASSWORD'));
          const [text, image] = reply.result.content;
          assert.equal(text.type, 'text');
          if (!mime || !status.screenRecording) assert.equal(reply.result.content.length, 1);
          else {
            assert.equal(image?.type, 'image');
            assert.equal(image.mimeType, mime);
            assert.ok(Buffer.from(image.data, 'base64').length > 100);
          }
          return result.snapshot;
        };
        // Start with controls alone so a screenshot from a previous step cannot
        // accidentally satisfy the local stream check.
        const first = await call('computer.observe', { ...selector, screenshot: false }, null);
        let previewId;
        if (status.screenRecording) {
          for (let i = 0; i < 100 && !await application.evaluate(()=>globalThis.previewFrame?.live); i++)
            await new Promise(resolve=>setTimeout(resolve,50));
          assert.equal(await application.evaluate(()=>globalThis.previewFrame?.sceneId), 'desktop-main');
          assert(await application.evaluate(()=>globalThis.previewFrame?.live &&
            globalThis.previewFrame.image.startsWith('data:image/jpeg;base64,/9j/')));
          previewId = await application.evaluate(() => globalThis.previewFrame.id);
        }
        const checkLivePreview = async () => {
          if (status.screenRecording) assert.equal(
            await application.evaluate(() => globalThis.previewFrame?.live && globalThis.previewFrame.id),
            previewId, 'The same target should keep its local preview between actions',
          );
        };
        const expand = first.elements.find(element => element.name === 'Show large fixture');
        assert.ok(expand);
        const page = await call('computer.click',{snapshot_id:first.id,element:expand.index});
        assert.ok(page.truncated && page.nextOffset === page.elements.length);
        const found = await call('computer.wait',{ ...selector,query:'Fixture input',condition:'enabled'},null);
        await checkLivePreview();
        assert.ok(found.elements[0].index>200);
        const after = await call('computer.set-value',{ snapshot_id:found.id,element:found.elements[0].index,value:'测试草稿',screenshot:false },null);
        assert.equal(after.window.id,target.window_id);
        await checkLivePreview();
        if (status.screenRecording) {
          for (let i = 0; i < 40 && !await application.evaluate(()=>globalThis.previewFrame?.pointer?.kind === 'input'); i++)
            await new Promise(resolve=>setTimeout(resolve,25));
          const pointer = await application.evaluate(() => globalThis.previewFrame?.pointer);
          assert.equal(pointer?.kind, 'input');
          assert.equal(pointer.seq, 2);
        }
        const confirmed = await call(status.screenRecording ? 'computer.screenshot' : 'computer.observe',
          {...selector,query:'测试草稿',screenshot_format:'png'},'image/png');
        assert.equal(confirmed.elements[0].value,'测试草稿');
        assert.equal(await application.evaluate(()=> globalThis.reviewed.filter(tool=>tool==='portal_computer').length),5);
        const batch = async (steps, snapshot_id) => resultValue(await rpc('portal_computer', {
          operation:'computer.batch',input:{steps,snapshot_id},
        },'desktop-main'));
        const guard = await batch([
          { operation:'observe',input:{...selector,query:'Fixture input'} },
          { operation:'focus',input:{match:'Fixture input'} },
          { operation:'type',input:{text:'测试草稿',if_empty:true} },
          { operation:'key',input:{key:'Tab'} },
        ]);
        assert.equal(guard.completed,false);
        assert.equal(guard.steps.length,3);
        assert.equal(guard.action.skipped,'not_empty');
        assert.equal(guard.action.draftStatus,'preserved');
        assert.equal(guard.steps[2].draftStatus,'preserved');
        assert.equal(guard.steps[0].matches[0].value,'测试草稿');
        const check = await batch([
          { operation:'observe',input:{...selector,query:'Fixture input'} },
          { operation:'observe',input:{query:'测试草稿'} },
        ]);
        assert.equal(check.completed,true);
        assert.equal(check.steps[1].reusedSnapshot,true);
        assert.equal(check.snapshot.elements[0].value,'测试草稿');
        assert.equal(check.screenshot,undefined);
        assert.equal(await application.evaluate(()=> globalThis.reviewed.filter(tool=>tool==='portal_computer').length),7);
        // Only clear the disposable AppKit fixture's field, using the last filtered snapshot.
        assert.equal(check.snapshot.app.pid,target.pid);
        assert.equal(check.snapshot.window.id,target.window_id);
        const field = check.snapshot.elements.find(element => element.name === 'Fixture input');
        assert.ok(field?.index > 200);
        await call('computer.set-value',{snapshot_id:check.snapshot.id,element:field.index,value:'',screenshot:false},null);
        const empty = await call('computer.observe',{...selector,query:'Fixture input',screenshot:false},null);
        assert.equal(empty.elements[0].value ?? '','');
        const written = await batch([
          { operation:'focus',input:{match:'Fixture input'} },
          { operation:'type',input:{text:'新测试草稿',if_empty:true} },
        ],empty.id);
        assert.equal(written.completed,true);
        assert.equal(written.steps.length,2);
        assert.equal(written.action.draftStatus,'verified');
        assert.equal(written.steps[1].draftStatus,'verified');
        assert.equal(await application.evaluate(()=> globalThis.reviewed.filter(tool=>tool==='portal_computer').length),10);
        console.log('PASS: native batches reuse read snapshots, preserve drafts, verify fresh input and prompt once per batch.');
        console.log('PASS: Portal MCP + native single-window draft, one approval per call, image blocks:', status.screenRecording);
      });
    }
    await application.evaluate(()=>{globalThis.plans=[]});
  }
  assert.deepEqual(serviceHelp.built_in_tools.sort(), published.map(tool => tool.name).sort());
  assert.match(published.find(tool => tool.name === 'portal_client').description, /\/help/);
  assert.doesNotMatch(JSON.stringify(serviceHelp), /跨场景 Electron 历史|client-context-fixture/);
  assert.deepEqual(await application.evaluate(() => globalThis.fixture.sceneChanges), []);
  const sceneCall = (operation, args = {}, source = 'desktop-main') => rpc('portal_client', {capability:'scene',operation:'scene.'+operation,...args},source);
  assert.deepEqual(resultValue(await sceneCall('list')).scenes, [{scene_id:'desktop-main',name:'主对话',is_main:true}]);
  assert.deepEqual(resultValue(await sceneCall('update.help')).actions[0].inputSchema.required,['scene_id','name']);
  assert.match(resultValue(await sceneCall('create.help')).actions[0].inputSchema.properties.activate.description, /true/);
  const activeScene = () => application.evaluate((_, key) => globalThis.fixture.sessions.current(key).scene_id, endpoint);
  const createdScene = resultValue(await sceneCall('create', {input_json:JSON.stringify({name:'项目讨论'})}));
  assert.deepEqual(await application.evaluate(() => globalThis.plans.map(({operation,effect})=>[operation,effect])),[['scene.list','read'],['scene.create','write']]);
  assert.match(createdScene.scene_id, /^desktop-/);
  assert.equal(createdScene.name, '项目讨论');
  assert.equal(await activeScene(),'desktop-main');
  const sceneId = createdScene.scene_id;
  const detailId = await application.evaluate(() => globalThis.detailId);
  const first = resultValue(await sceneCall('context',{id:detailId}));
  assert.equal(first.text,'x'.repeat(8000));
  assert.deepEqual(resultValue(await sceneCall('context',{id:first.next_id})),{text:'结束',next_id:null});
  assert.deepEqual(resultValue(await sceneCall('get',{id:sceneId})), createdScene);
  const renamed = resultValue(await sceneCall('update',{input:{scene_id:sceneId,name:'交付讨论'}}));
  assert.deepEqual(renamed,{...createdScene,name:'交付讨论'});
  for (const denied of [
    await sceneCall('context',{id:detailId},sceneId),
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
  assert.deepEqual(await application.evaluate(() => Object.keys(globalThis.fixture.registration).sort()), ['capabilityProtocol',...(testComputer ? ['computerProtocol'] : []),'port', 'token']);
  assert.equal(published.find(tool => tool.name === 'portal_client').inputSchema.properties.input.properties, undefined);
  const catalogTool = published.find(tool => tool.name === 'portal_work');
  assert.match(catalogTool.description, /task\.get/);
  assert.match(catalogTool.description, /task\.attention/);
  assert.match(catalogTool.inputSchema.properties.operation.description, /group\.action\.help/);
  assert(!Object.hasOwn(catalogTool.inputSchema.properties, 'capability'));
  const workFields = catalogTool.inputSchema.properties.input.properties;
  assert.match(workFields.title.description, /goal\.create/);
  assert.match(catalogTool.description, /goal\.create input \{title,request_id\}/);
  assert.deepEqual([...workFields.scope.enum].sort(), ['all', 'scene']);
  assert.match(catalogTool.description, /task\.update input \{item_id,goal\}/);
  assert.match(workFields.scope.description, /task\.list/);
  assert.match(workFields.section.description, /task\.get/);
  assert.equal(workFields.limit.type, 'integer');
  assert.equal(workFields.limit.minimum, 1);
  assert.equal(workFields.limit.maximum, 20);
  for (const field of ['item_id', 'task_id', 'cursor', 'request_id']) {
    assert.equal(workFields[field].type, 'string', field);
  }
  await application.evaluate(() => { globalThis.reviewed=[]; });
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
  assert(help.actions.every(row => typeof row.description === 'string' && Array.isArray(row.required)));
  assert.doesNotMatch(JSON.stringify(help), /inputSchema|toolExample/);
  assert.equal(help.next.operation, 'task.list.help');
  // Fetch every detailed schema through the actual relay, including the largest
  // task.update response. Discovery must never execute the example or open approval.
  const operations = new Set();
  for (const group of catalog.groups) {
    const index = resultValue(await rpc('portal_work', { operation: group }, 'scene-b'));
    for (const { operation, required } of index.actions) {
      const detail = resultValue(await rpc('portal_work', { operation: operation + '.help' }, 'scene-b'));
      assert.equal(detail.actions.length, 1);
      const [entry] = detail.actions;
      assert.equal(entry.operation, operation);
      assert.equal(entry.toolExample.operation, operation);
      assert.deepEqual(entry.inputSchema.required, required);
      assert.equal(entry.inputSchema.additionalProperties, false);
      operations.add(operation);
    }
  }
  assert(operations.has('delivery.retry-archive'));
  assert.equal(operations.size, 52);
  await application.evaluate(() => { globalThis.plans = []; });
  const startHelp = resultValue(await rpc('portal_work', {
    operation: 'run.start.help', id: '', input_json: '', input: { scope: 'scene', item_id: '' },
  }, 'scene-b'));
  assert.equal(startHelp.actions[0].toolExample.operation, 'run.start');
  assert.deepEqual(await application.evaluate(() => globalThis.plans), []);
  assert.deepEqual(await application.evaluate(() => globalThis.reviewed), []);
  assert.ok(!await application.evaluate(() => globalThis.fixture.approvals.current()));
  const emptyList = resultValue(await rpc('portal_work', {operation:'goal.list',input:{}},'scene-b'));
  assert.deepEqual(await application.evaluate(() => globalThis.reviewed), ['portal_work']);
  assert.deepEqual(emptyList, resultValue(await rpc('portal_work', {operation:'goal.list'},'scene-b')));
  const getHelp = resultValue(await rpc('portal_work', { operation: 'task.get.help' }, 'scene-b'));
  assert.deepEqual(getHelp.actions[0].inputSchema.required, help.actions.find(row => row.operation === 'task.get').required);
  assert.equal(getHelp.actions[0].requiredId, 'item_id');
  assert.match(getHelp.actions[0].pagination, /next_cursor/);
  const listHelp = resultValue(await rpc('portal_work', { operation: 'task.list.help', input: {} }, 'scene-b'));
  assert.deepEqual(listHelp.actions[0].inputSchema.required, help.actions.find(row => row.operation === 'task.list').required);
  const listExample = listHelp.actions[0].toolExample;
  assert.equal(listExample.operation, 'task.list');
  assert.equal(listExample.input.scope, 'scene');
  const sendHelp = resultValue(await rpc('portal_work', { operation: 'run.send.help', input_json: '{}' }, 'scene-b'));
  // Keep the small discovery surface consistent with operation-specific Desktop help.
  const goalHelp = resultValue(await rpc('portal_work', { operation: 'goal.create.help' }, 'scene-b'));
  assert.deepEqual(goalHelp.actions[0].inputSchema.required, ['title']);
  const detailFields = Object.assign({}, ...[listHelp, getHelp, sendHelp, goalHelp].map(h => h.actions[0].inputSchema.properties));
  for (const [name, {description, ...shape}] of Object.entries(workFields)) {
    const {description: detail, ...expected} = detailFields[name];
    assert.deepEqual(shape, expected, name);
  }
  const sendExample = sendHelp.actions[0].toolExample;
  assert.equal(sendExample.operation, 'run.send');
  for (const field of ['task_id', 'message', 'request_id']) assert.ok(sendExample.input[field], field);
  for (const args of [{ input: { limit: 1 } }, { input_json: '{"limit":1}' }]) {
    const result = await rpc('portal_work', { operation: 'task.list.help', ...args }, 'scene-b');
    assert.deepEqual(resultValue(result), listHelp);
  }
  const projectHelp = resultValue(await rpc('portal_work', { operation: 'project.add.help' }, 'scene-b'));
  assert.match(projectHelp.actions[0].description, /目录选择窗口/);
  const pageHelp = resultValue(await rpc('portal_work', { operation: 'run.page.help' }, 'scene-b'));
  assert.match(pageHelp.actions[0].fields, /snapshot, offset/);
  const runReceiptHelp = resultValue(await rpc('portal_work', { operation: 'run.request-status.help' }, 'scene-b'));
  const lookup = runReceiptHelp.actions[0].toolExample;
  assert.equal(lookup.operation, 'run.request-status');
  assert.equal(lookup.input.operation, 'run.send');
  assert.deepEqual(resultValue(await rpc('portal_work', lookup, 'scene-b')), {...lookup.input, status:'unknown'});
  for (const args of [
    { input: { title: '不得创建', stage: 'pending' } },
    { input_json: '{"title":"不得创建","modelSelection":{},"executor":"internal"}' },
    { input: { title: '不得创建' }, id: 'work_x' },
  ]) {
    const denied = await rpc('portal_work', { operation: 'task.create', ...args }, 'scene-b');
    assert.ok(denied.error || denied.result?.isError);
    assert.match(JSON.stringify(denied), /invalid_parameter.*task\.create\.help/);
  }
  assert.deepEqual(resultValue(await rpc('portal_work', listExample, 'scene-b')).entries, []);
  const creation = { title: '原子事项测试', request_id: 'client-create-1' };
  const created = resultValue(await rpc('portal_work', { operation: 'task.create', input_json: JSON.stringify(creation) }, 'scene-b'));
  assert.equal(created.sourceSceneId, 'scene-b');
  assert.equal(created.stage, 'todo');
  const checkCreation = { operation: 'task.create-status', input: { request_id: creation.request_id } };
  const statusHelp = resultValue(await rpc('portal_work', { operation: 'task.create-status.help' }, 'scene-b'));
  assert.deepEqual(statusHelp.actions[0].inputSchema.required, help.actions.find(row => row.operation === checkCreation.operation).required);
  assert.deepEqual(resultValue(await rpc('portal_work', checkCreation, 'scene-b')), {
    ...checkCreation.input, status: 'created', item_id: created.id,
  });
  assert.deepEqual(resultValue(await rpc('portal_work', checkCreation, 'scene-a')), {
    ...checkCreation.input, status: 'unknown',
  });
  assert.equal(resultValue(await rpc('portal_work', { operation: 'task.create', input: creation }, 'scene-b')).id, created.id);
  // An act batch can stringify input. The same request still maps to one receipt.
  const batch = (operation, args) => rpc('portal_work', { operation, input: JSON.stringify(args) }, 'scene-b');
  assert.equal(resultValue(await batch('task.create', creation)).id, created.id);
  assert.deepEqual(resultValue(await batch('task.list', { scope: 'scene', limit: 2 })).entries.map(row => row.id), [created.id]);
  const invalidBatch = await batch('task.create', { title: '不应保存', scope: 'scene' });
  assert.match(JSON.stringify(invalidBatch), /invalid_parameter/);
  const workItem = resultValue(await rpc('portal_exec', { command: 'heart-portal work task get ' + created.id }, 'scene-b'));
  assert.equal(workItem.id, created.id);
  assert.equal(workItem.title, '原子事项测试');
  assert.equal(workItem.latest_run.status, 'not_started');
  assert.deepEqual(resultValue(await rpc('portal_work', { operation: 'task.get', id: created.id }, 'scene-b')), workItem);
  assert.match(JSON.stringify(await rpc('portal_client', { capability: 'work', operation: 'task.get', id: created.id }, 'scene-b')), /Use portal_work/);
  // A newly created to-do is visible in the conversation, but does not need attention.
  assert.deepEqual(resultValue(await rpc('portal_work', { operation: 'task.list' }, 'scene-b')).entries, []);
  assert.deepEqual(resultValue(await rpc('portal_work', listExample, 'scene-b')).entries.map(row => row.id), [created.id]);
  const answerWithoutId = await rpc('portal_work', {
    operation: 'task.answer', input: { item_id: created.id, prompt: 'Unexpected question' },
  }, 'scene-b');
  assert.ok(answerWithoutId.error || answerWithoutId.result?.isError);
  const question = resultValue(await rpc('portal_work', {
    operation: 'task.ask', input: { item_id: created.id, prompt: 'Which option?', options: ['A', 'B'] },
  }, 'scene-b'));
  assert.equal(question.status, 'open');
  for (const operation of ['task.list', 'task.attention']) {
    const page = resultValue(await rpc('portal_work', { operation, input: { limit: 1 } }, 'scene-b'));
    assert.deepEqual(page.entries.map(row => row.attention.id), [question.id]);
    assert.equal(page.next_cursor, null);
  }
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
  const approval = async (title, allow, scope) => {
    let pending;
    for (let i = 0; i < 40 && !pending; i++) {
      pending = await application.evaluate(() => globalThis.fixture.approvals.current());
      if (!pending) await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(pending?.title, title);
    assert.match(pending.detail, scope);
    await application.evaluate((_electron, { id, allow }) => globalThis.fixture.approvals.answer(id, allow), { id: pending.id, allow });
  };
  const manual = await application.evaluate(async (_electron, endpoint) => {
    const response = await globalThis.fixture.work.handle(new Request('beings://desktop/api/work/goals', {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint }, body: JSON.stringify({ title: '人创建的目标', outcome: '保留原始描述' }),
    }));
    return response.json();
  }, endpoint);
  assert.deepEqual(await operation('goal.get', {goal_id: manual.id}), await goalDetail(manual.id));
  await failed('goal.get',{goal_id:manual.id,extra:true},/invalid_parameter/);
  const changedGoal = await operation('goal.update', { goal_id: manual.id, title: 'Being 改标题', expectedVersion: manual.version });
  assert.equal(changedGoal.id, manual.id);
  assert.equal(changedGoal.outcome, manual.outcome);
  await failed('goal.update', { goal_id: manual.id, title: '过期版本', expectedVersion: manual.version }, /已更新/);
  assert.equal((await operation('goal.update', { goal_id: manual.id, status: 'done', expectedVersion: changedGoal.version })).status, 'done');
  assert.equal((await operation('goal.update', { goal_id: manual.id, status: 'active', expectedVersion: changedGoal.version })).status, 'active');

  const goalRequest = 'client-goal-1';
  await failed('goal.create', { request_id: goalRequest, scope: 'scene' }, /input\.title.*scope.*request_id.*goal\.create\.help/);
  const goalInput = { title: 'Being 创建的目标', request_id: goalRequest };
  const beingGoal = await operation('goal.create', goalInput);
  assert.equal(resultValue(await rpc('portal_work', {operation: 'goal.create', input_json: JSON.stringify(goalInput)}, 'scene-b')).id, beingGoal.id);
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
  assert.deepEqual(await operation('project.get', {project_id:project.id}),await projectDetail(project.id));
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
  const scenePage = input => operation('task.list', { scope: 'scene', ...input });
  const fullPage = await scenePage({ limit: 20 });
  assert.deepEqual(fullPage.entries.map(row => row.id).sort(), [created.id, parent.id, child.id].sort());
  const firstPage = await scenePage({ limit: 2 });
  assert.equal(firstPage.entries.length, 2);
  assert.ok(firstPage.next_cursor);
  const lastPage = await scenePage({ limit: 2, cursor: firstPage.next_cursor });
  assert.equal(lastPage.next_cursor, null);
  assert.deepEqual([...firstPage.entries, ...lastPage.entries], fullPage.entries);
  for (const limit of [0, 21, 1.5, '2']) await failed('task.list', { scope: 'scene', limit }, /limit/);

  // Reuse the relation fields returned by task.get. Retrying with the original camelCase spelling
  // must resolve the same receipt, even across the two supported argument formats.
  const relations = { project_id: project.id, parent_id: parent.id, goal_ids: [beingGoal.id] };
  const linkedTask = { title: '关联关系回读', request_id: 'relations_1' };
  const aliasChild = await operation('task.create', { ...linkedTask, ...relations });
  const linkedSummary = await taskDetail(aliasChild.id);
  for (const [key, value] of Object.entries(relations)) assert.deepEqual(linkedSummary[key], value, key);
  const replay = resultValue(await rpc('portal_work', {
    operation: 'task.create',
    input_json: JSON.stringify({ ...linkedTask, projectId: project.id, parentId: parent.id, goalIds: [beingGoal.id] }),
  }, 'scene-b'));
  assert.equal(replay.id, aliasChild.id);
  await failed('task.create', { title: '拒绝忽略项目', projectID: project.id }, /projectID/);
  await failed('task.create', { title: '拒绝冲突', project_id: project.id, projectId: sameName.id }, /project/);
  await failed('task.update', { item_id: aliasChild.id, title: '不可部分更新', parentID: '' }, /parentID/);
  await failed('task.update', { item_id: aliasChild.id, title: '不可部分更新', goalIds: [], goal_ids: [manual.id] }, /goal/);
  assert.deepEqual(await taskDetail(aliasChild.id), linkedSummary);
  assert.deepEqual((await scenePage({})).entries.map(row => row.id).sort(), [created.id, parent.id, child.id, aliasChild.id].sort());
  await operation('task.update', { item_id: aliasChild.id, project_id: '', parent_id: '', goal_ids: [] });
  const detached = await taskDetail(aliasChild.id);
  assert.equal(detached.project_id, '');
  assert.equal(detached.parent_id, undefined);
  assert.deepEqual(detached.goal_ids, []);
  await operation('task.link-goal', { item_id: child.id, goalId: beingGoal.id, add: true });
  assert.deepEqual((await taskDetail(child.id)).goal_ids, [beingGoal.id]);
  assert((await goalDetail(beingGoal.id)).tasks.some(task => task.id === child.id));
  const done = await operation('task.update', { item_id: child.id, stage: 'done' });
  assert.deepEqual(done.runIds, []);
  assert.equal(done.stage, 'done');
  assert.equal((await operation('task.update', { item_id: child.id, stage: 'todo' })).stage, 'todo');

  await failed('goal.delete', { goal_id: manual.id, deleteProjects: 'true' }, /布尔/);
  const cancelledDelete = operation('goal.delete', { goal_id: manual.id });
  await approval('删除目标', false, /保留/);
  assert.deepEqual(await cancelledDelete, { cancelled: true });
  assert.equal((await goalDetail(manual.id)).id, manual.id);
  const removeGoal = operation('goal.delete', { goal_id: manual.id });
  await approval('删除目标', true, /保留/);
  assert.deepEqual(await removeGoal, { id: manual.id });
  assert.equal((await projectDetail(project.id)).project.goalId, undefined);
  assert.deepEqual((await taskDetail(parent.id)).goal_ids, []);
  const removeProject = operation('project.delete', { project_id: project.id });
  await approval('删除项目', true, /保留/);
  assert.deepEqual(await removeProject, { id: project.id });
  assert.equal((await taskDetail(child.id)).project_id, '');
  assert.equal((await taskDetail(child.id)).parent_id, parent.id);
  await failed('project.rename', { project_id: project.id, name: '已删除' }, /尚未同步/);

  const { project: disposable } = await operation('project.add', { name: '测试级联项目', goal_id: beingGoal.id });
  const disposableTask = await operation('task.create', { title: '测试级联任务', projectId: disposable.id });
  const cascade = operation('goal.delete', { goal_id: beingGoal.id, deleteProjects: true });
  await approval('删除目标', true, /同时删除/);
  assert.deepEqual(await cascade, { id: beingGoal.id });
  await failed('task.get', { item_id: disposableTask.id }, /不存在/);
  assert.equal((await taskDetail(child.id)).id, child.id);
  assert.deepEqual((await taskDetail(child.id)).goal_ids, []);
  const { project: cascadeProject } = await operation('project.add', { name: '只级联项目的任务' });
  const cascadeTask = await operation('task.create', { title: '另一个级联任务', projectId: cascadeProject.id });
  const removeBoth = operation('project.delete', { project_id: cascadeProject.id, deleteTasks: true });
  await approval('删除项目', true, /同时删除/);
  assert.deepEqual(await removeBoth, { id: cascadeProject.id });
  await failed('task.get', { item_id: cascadeTask.id }, /不存在/);
  await failed('task.delete',{item_id:parent.id,deleteTasks:true},/invalid_parameter/);
  await application.evaluate(() => { globalThis.reviewed=[]; });
  const cancelParent = rpc('portal_work',{operation:'task.delete',id:parent.id},'scene-b');
  await approval('删除任务', false, /work_/);
  assert.deepEqual(resultValue(await cancelParent),{cancelled:true});
  assert.deepEqual(await application.evaluate(() => globalThis.reviewed), []);
  assert.equal((await taskDetail(parent.id)).id,parent.id);
  const removeParent = operation('task.delete', { item_id: parent.id });
  await approval('删除任务', true, /work_/);
  assert.deepEqual(await removeParent, { id: parent.id });
  assert.equal((await taskDetail(child.id)).parent_id, undefined);
  await application.evaluate(() => globalThis.fixture.switchBeing('another-being'));
  const foreign = await workCall('task.get', { item_id: child.id });
  assert.ok(foreign.error || foreign.result?.isError);
  await application.evaluate((_electron, endpoint) => globalThis.fixture.switchBeing(endpoint), endpoint);
  assert.equal((await taskDetail(child.id)).id, child.id);

  await application.evaluate(async () => { globalThis.fixture.reader.close(); await globalThis.fixture.server.close(); });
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
