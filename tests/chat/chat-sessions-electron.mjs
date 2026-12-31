import assert from 'node:assert/strict';
import { build } from '../../scripts/renderer-build.mjs';
import { browserAssets } from '../support/browser-assets.mjs';
import { mkdtemp, mkdir, copyFile, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { waitForChatReady } from '../support/desktop.mjs';

const budgetReview = process.argv.includes('--budget-review');
const composerDrafts = process.argv.includes('--composer-drafts');
const deliveryVersions = process.argv.includes('--delivery-versions');
const imagePreviews = process.argv.includes('--image-previews');
const dockSpacing = process.argv.includes('--work-dock-spacing');
const sessionVisibility = process.argv.includes('--work-session-visibility');
const historyRefresh = process.argv.includes('--history-refresh');
const nativeReport = budgetReview
  ? JSON.parse(await readFile('test-results/subagent/native-results.json', 'utf8'))
  : null;
if (budgetReview) assert.equal(nativeReport?.status === 'passed' && nativeReport.budget?.status === 'done', true);
const directory = await mkdtemp(path.join(os.tmpdir(), 'portal-chat-sessions-'));
let application;
review: try {
  for (const file of ['desktop-chat.css', 'highlight.css', 'legacy-storage.js']) await copyFile(path.resolve('desktop/generated', file), path.join(directory, file));
  await writeFile(path.join(directory, 'index.html'), '<!doctype html><html data-chat-host="desktop"><head><link rel="stylesheet" href="desktop-chat.css"><meta charset="utf-8"><link rel="stylesheet" href="shell.css"></head><body><div id="root"></div><script src="shell.js"></script></body></html>');
  await build({ plugins: [browserAssets()], stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
    import React, {useRef, useEffect, useState, useSyncExternalStore} from 'react';
    import {createRoot} from 'react-dom/client';
    import {AppModel} from './desktop/renderer/app/models/app';
    import {Toast} from './desktop/renderer/shared/components/toast';
    import {Topbar} from './desktop/renderer/app/components/topbar';
    import {ChatSearch} from './desktop/renderer/app/components/search';
    import {EditContextMenu} from './desktop/renderer/shared/components/context-menu';
    import {ChatHistoryPicker} from './desktop/renderer/shared/components/chat-history-picker';
    import topbarStyles from './desktop/renderer/app/components/topbar.module.scss';
    import {SbsControl} from './desktop/renderer/shared/components/sbs-control';
    import {DesktopConversation} from './desktop/renderer/chat/desktop-conversation';
    import {HomeFileViewer} from './desktop/renderer/home/components/home-file-viewer';
    import {createChatHost,useChatBridge} from './desktop/renderer/app/hooks/use-chat-bridge';
    import {SubagentTaskPanel} from './desktop/renderer/subagent/components/tasks';
    import './desktop/renderer/app/styles.scss';
    const app = new AppModel(window.beings); app.showReasoning = true; (window as any).fixtureApp = app;
    if (${historyRefresh}) app.startup = 'ready';
    function Shell() {
      useSyncExternalStore(app.subscribe, app.getVersion);
      const frame = useRef(null);
      const host = React.useMemo(()=>app.chatSource ? createChatHost(app,app.chatSource) : undefined,[app.chatSource]);
      useChatBridge(app, frame, host);
      const [tasks, setTasks] = useState([]);
      const started = useRef(null);
      function showTask(status) {
        started.current ??= Date.now();
        const next = [{id:'budget-fixture',sceneId:app.snapshot.chatScene.scene_id,brief:'预算回归任务',status,createdAt:started.current,turns:${nativeReport?.budget?.turns ?? 0}}];
        setTasks(next);
        app.post({type:'beings:scene-tasks',
          endpoint:app.snapshot.settings.endpoint,subagentReady:true,tasks:next});
      }
      useEffect(() => { window.beings.snapshot().then(async value => {
        if (${composerDrafts}) app.homeState = await window.beings.home.state();
        app.applySnapshot(value);
      }); }, []);
      const stage = <div id="client-main" className="workspace-stage" style={{height:'100vh',width:'100%'}}>{!${historyRefresh} && <header className="topbar">
        <div className={topbarStyles.sceneName}><ChatHistoryPicker sessions={app.snapshot?.chatSessions || []}
          current={app.snapshot?.chatScene?.scene_id || ''} activity={app.chatSceneStatuses.current}
          select={id=>app.changeChatSession('select',id)}
          remove={id=>app.changeChatSession('delete',id)}/></div>
        <SbsControl known={app.sbsKnown} enabled={app.sbsEnabled} origin={app.chatSbsOrigin}
          showContent={app.chatShowSbsMessages} allScenes={app.chatHistoryScope==='all'}
          visibilityReady={!app.chatLoading && app.chatSbsSceneId===app.snapshot?.chatScene?.scene_id}
          onVisibility={show=>app.changeChatSbsVisibility(show)} onToggle={()=>app.toggleSbs()} />
        <span>${budgetReview ? 'Subagent 预算界面测试' : '同一个 Being · 会话测试'}</span></header>}
        {${budgetReview} && <div style={{display:'flex',gap:16,padding:12,zIndex:2}}>
          {[['运行中','running'],['任务完成','done'],['任务超时','timeout'],['任务取消','cancelled'],['历史预算用尽','budget_exhausted']].map(([label,status])=>
            <button key={status} onClick={()=>showTask(status)}>{label}</button>)}
        </div>}
        <section id="chat-view" className="view">
          {${historyRefresh} && <Topbar model={app} beingStatus={{phase:'idle'}} />}
          <div id="chat-frame" data-chat-host="desktop" ref={frame}>{host && <DesktopConversation key={app.chatSource} host={host} />}</div></section>
        <ChatSearch model={app} />
        {${historyRefresh} && <Toast message={app.toastMessage} tone={app.toastTone} />}
        <EditContextMenu edit={async () => true} rootSelector="#client-main, dialog[open]" selectionSelector=".reading-text, .dialog-body, #town-body" />
        {${budgetReview} && app.subagentTaskIds.length > 0 && <SubagentTaskPanel tasks={tasks} details={[]} error="" onRetry={()=>{}} onClose={app.closeSubagentTasks} />}
      </div>;
      return ${deliveryVersions} ? <HomeFileViewer api={window.beings.home} scope={app.chatSource}>
        <div className="workspace-body">{stage}</div>
      </HomeFileViewer> : stage;
    }
    createRoot(document.getElementById('root')).render(<Shell />);
  ` }, bundle: true, platform: 'browser', format: 'iife', define: { 'process.env.NODE_ENV': '"production"' }, outfile: path.join(directory, 'shell.js') });
  await build({ stdin: { loader: 'ts', resolveDir: process.cwd(), contents: `
    const {contextBridge, ipcRenderer, webUtils} = require('electron');
    contextBridge.exposeInMainWorld('beings', {
      ...(${composerDrafts} && {
        home: {state: () => ipcRenderer.invoke('fixture-account'), subscribe: () => () => {}},
        registerAttachmentSource: file => ipcRenderer.invoke('beings:attachment-source', webUtils.getPathForFile(file)),
      }),
      ...(${deliveryVersions} && {home:{
        state:async()=>({authenticated:true, username:'fixture', binding:'matched'}),
        subscribe:()=>()=>{}, files:{preview:path=>ipcRenderer.invoke('fixture-preview',path)}
      }}),
      platform: process.platform, snapshot: () => ipcRenderer.invoke('beings:snapshot'),
      notifySceneActivity: (endpoint, activity, sends) => ipcRenderer.invoke('beings:scene-notification', endpoint, activity, sends),
      sceneTasks: () => ${sessionVisibility} ? ipcRenderer.invoke('beings:scene-tasks') : Promise.resolve({endpoint:'https://fixture.test/being',tasks:[],subagentReady:false,subagentConfigured:false,subagentEnabled:false}),
      onSceneTasks: callback => { const listener = (_, snapshot) => callback(snapshot); ipcRenderer.on('beings:scene-tasks', listener); return () => ipcRenderer.removeListener('beings:scene-tasks', listener); },
      onWorkChanged: callback => { const listener = (_, endpoint) => callback(endpoint); ipcRenderer.on('work-changed', listener); return () => ipcRenderer.removeListener('work-changed', listener); },
      changeChatSession: (operation,value,endpoint) => ipcRenderer.invoke('beings:chat-session',operation,value,endpoint),
    });
  ` }, bundle: true, platform: 'node', external: ['electron'], outfile: path.join(directory, 'preload.cjs') });
  await build({ stdin: { loader: 'ts', resolveDir: process.cwd(), contents: `
    import {app, protocol, BrowserWindow, ipcMain} from 'electron';
    import {loadDesktopScene} from './desktop/main/chat/scene';
    import {createDesktopChat} from './desktop/main/chat/desktop';
    import {AttachmentDownloads} from './desktop/main/chat/downloads';
    import {sceneKey} from './desktop/main/chat/scene-guide';
    import {MutationQueue} from './desktop/main/app/mutations';
    import {ChatProxy} from './desktop/main/chat/proxy';
    import {HomeFiles} from './desktop/main/home/files';
    import {registerLocalProtocol, configureLocalSession} from './desktop/main/app/protocol';
    import {WorkNetwork} from './desktop/main/work/network';
    import {workTaskList, workThreads} from './desktop/shared/work/view';
    app.setPath('userData', ${JSON.stringify(path.join(directory, 'profile'))});
    protocol.registerSchemesAsPrivileged([{scheme:'beings',privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true,stream:true}}]);
    app.whenReady().then(async () => {
      const main = await loadDesktopScene(${JSON.stringify(directory)}, 'test');
      const original = {...main,scene_meta:{...main.scene_meta,scene_label:'desktop-mac'}};
      const legacy = {scene_id:'feishu-shared',scene_meta:{client:'fixture',scene_label:'旧方案讨论'}};
      const temporary = {scene_id:'temporary-scene',scene_meta:{client:'fixture',scene_label:'临时场景'}};
      const sceneFile = require('node:path').join(${JSON.stringify(directory)},'chat-sessions.json');
      if (!require('node:fs').existsSync(sceneFile)) await require('node:fs/promises').writeFile(sceneFile,
        JSON.stringify({version:1,groups:{'https://fixture.test/being':{active:legacy.scene_id,scenes:[original,legacy,temporary]}}}));
      const connection = {endpoint:'https://fixture.test/being',being:'being',token:'fixture',relaySecret:'fixture',link:''};
      const desktopChat = await createDesktopChat({directory:${JSON.stringify(directory)},
        store:{connection,connectionAllowed:true,snapshotSettings:{endpoint:connection.endpoint,being:'being',hasToken:true}},
        portal:{state:{phase:'stopped',message:'',logs:[]}},background:{}});
      const sessions = desktopChat.sessions;
      const requests = [], history = [
        {seq:1,role:'being',content:'SBS 全局测试消息'},
        {seq:2,role:'user',scene_id:'feishu-shared',content:'升级前的旧消息'},
        {seq:3,role:'being',scene_id:'another-device',content:'来自另一台设备的回复'},
        {seq:4,role:'being',scene_id:'feishu-shared',from:'final',content:'升级前的旧回复'},
        {seq:5,role:'user',scene_id:'feishu-shared',content:'升级前另一条请求'},
        {seq:6,role:'system',type:'marker',scene_id:'feishu-shared',content:'[breath interrupted]'},
      ]; globalThis.fixture = {requests, history, streams: new Map()};
      if (${imagePreviews}) {
        const receipts = require('node:path').join(__dirname, 'image-receipts.json');
        history.length = 0;
        if (require('node:fs').existsSync(receipts))
          history.push(...JSON.parse(await require('node:fs/promises').readFile(receipts, 'utf8')));
      }
      // Observe the shell IPC without creating an OS notification service.
      ipcMain.handle('beings:scene-notification', (_, endpoint, activity, sends) => {
        globalThis.fixture.lastActivity = {endpoint, activity, sends};
      });
      if (${historyRefresh}) {
        history.length = 0;
        globalThis.fixture.epoch = 'initial';
      }
      if (${deliveryVersions}) {
        history.length = 0;
        globalThis.fixture.reads = [];
        const files = new HomeFiles({request:async (route,init,read)=>{
          if (route !== '/v1/me/files/content?path=north%2Fnote.txt') throw Error('Unexpected file route');
          const bytes = await require('node:fs/promises').readFile(require('node:path').join(__dirname,'north/note.txt'));
          globalThis.fixture.reads.push({route,sha256:require('node:crypto').createHash('sha256').update(bytes).digest('hex')});
          return read(new Response(bytes),()=>{});
        }},{fileAccess:async()=>()=>{}},{});
        ipcMain.handle('fixture-preview', (_,path)=>files.preview(path));
      }
      const proxy = new ChatProxy(() => connection, async (url, init) => {
        const route = new URL(url).pathname;
        if (${composerDrafts} && route === '/api/attachment-messages') return Response.json({messages:[]});
        if (route.endsWith('/api/stop') && globalThis.fixture.onStop)
          return globalThis.fixture.onStop(init);
        if (route.endsWith('/api/history')) {
          const {epoch, hold, historyError} = globalThis.fixture;
          if (historyError) return Response.json({error:'fixture unavailable'}, {status:503});
          const response = Response.json({messages:history, history_epoch:epoch});
          if (hold) await hold();
          return response;
        }
        if (route.endsWith('/api/stream/active')) return globalThis.fixture.activeStream
          ? Response.json(globalThis.fixture.activeStream) : new Response(null,{status:204});
        if (route.endsWith('/api/chat/stream')) {
          const body = JSON.parse(init.body); requests.push(body);
          const content = ${imagePreviews} ? body.content[0].text : body.message;
          if (globalThis.fixture.nextPost) {
            const respond = globalThis.fixture.nextPost;
            delete globalThis.fixture.nextPost;
            return respond(init.signal);
          }
          if (content === 'fixture-timeout') throw new DOMException('private-url', 'TimeoutError');
          if (content === 'fixture-network') throw new Error('net::ERR_CONNECTION_REFUSED private-url');
          if (content === 'fixture-tunnel') throw new Error('net::ERR_TUNNEL_CONNECTION_FAILED private-url');
          if (content === 'fixture-502') return Response.json({error:'private-upstream-body'}, {
            status:502, headers:{'X-Portal-Chat-Error':'network','X-Portal-Chat-Network-Code':'ERR_TUNNEL_CONNECTION_FAILED'},
          });
          if (/^fixture-(401|403)$/.test(content))
            return Response.json({error:'private-upstream-body'}, {status:Number(content.slice(8))});
          if (content.startsWith('并发')) {
            return new Response(new ReadableStream({start(controller) {
              globalThis.fixture.streams.set(body.scene_id, controller);
            }}), {headers:{'content-type':'text/event-stream'}});
          }
          if (content.startsWith('排队')) return Response.json({queued:true},{status:202});
          const row = {seq:history.length+1,role:'user',content,scene_id:body.scene_id,at:new Date().toISOString()}; history.push(row);
          if (${imagePreviews}) row.scene_meta = { client_ref: body.scene_meta.client_ref };
          if (content === '空回复回归') {
            const events = [['meta',{stream_id:'no-reply'}],['reasoning',{text:'检查中'}],['message_stop',{}]];
            globalThis.fixture.activeStream = {stream_id:'no-reply',finished:true,scene_id:body.scene_id,origin:'human'};
            return new Response(events.map(([type,data])=>'event: '+type+'\\ndata: '+JSON.stringify({...data,scene_id:body.scene_id})+'\\n\\n').join(''),
              {headers:{'content-type':'text/event-stream'}});
          }
          if (content === '/work 目标创建异常回归') {
            const events = [
              ['tool_use',{name:'portal_work',id:'goal',input:{operation:'goal.create',input:{scope:'scene',request_id:'g'}}}],
              ['tool_result',{tool_use_id:'goal',is_error:true,content:'工具循环已断开：portal_work 用同样参数失败了 4 次。这一轮之后不再执行工具，请直接回应。'}],
            ];
            return new Response(events.map(([type,data])=>'event: '+type+'\\ndata: '+JSON.stringify({...data,scene_id:body.scene_id})+'\\n\\n').join(''),
              {headers:{'content-type':'text/event-stream'}});
          }
          if (content === '等待其他窗口打断')
            return new Response('', {headers:{'content-type':'text/event-stream'}});
          let reply = globalThis.fixture.reply ?? '回复：'+content;
          if (content.startsWith('/work 帮我做产品官网')) {
            const proposal={kind:'goal',title:'产品官网交付',summary:'交付可预览的官网',criteria:['可离线预览'],questions:[{question:'页面范围',options:['单页','多页']}],steps:[
              {title:'制作首页',instruction:'交付静态首页',executor:'internal',after:0},
              {title:'检查布局',instruction:'检查移动端',executor:'internal',after:1},
              {title:'制作下载页',instruction:'提供下载入口',executor:'internal',after:0}]};
            reply='先确认交付范围。'+String.fromCharCode(10,10,96,96,96)+'work-plan'+String.fromCharCode(10)+JSON.stringify(proposal)+String.fromCharCode(10,96,96,96);
          } else if (content.startsWith('/work 我已确认') && content.includes('产品官网交付')) {
            const splitRef=body.scene_meta.guide.match(/产品官网交付 → ([a-f0-9]{24})/)[1];
            const call=async (name,fields)=>JSON.parse(await work.context(name+' '+JSON.stringify(fields),undefined,body.scene_id));
            const goal=await call('create-goal',{title:'产品官网可预览',outcome:'可交付的单页官网',status:'active',acceptanceCriteria:['可离线预览'],splitRef});
            const projectDir=require('node:path').join(${JSON.stringify(directory)},'产品官网');
            await require('node:fs/promises').mkdir(projectDir,{recursive:true});
            const {project}=await call('add-project',{directory:projectDir,goal_id:goal.id});
            const create=async fields=>call('create',{...fields,projectId:project.id,executor:'internal',acceptanceCriteria:['桌面和手机可预览'],splitRef});
            const home=await create({title:'制作首页'}), check=await create({title:'检查布局',parentId:home.id});
            await call('automate',{item_id:check.id,wakeup:{kind:'task_done',itemId:home.id,executor:'internal',instruction:'首页完成后检查移动端',enabled:false}});
            globalThis.fixture.splitTask=check; globalThis.fixture.homeTask=home;
            reply='已创建 [制作首页](beings://work/'+home.id+') 和 [检查布局](beings://work/'+check.id+')。';
          }
          if(content.startsWith('/work 给产品官网做首页预览')) {
            reply=String.fromCharCode(96,96,96)+'work-plan'+String.fromCharCode(10)+JSON.stringify({kind:'task',title:'产品首页预览',summary:'一个可浏览的首页',questions:[{question:'页面范围',options:['首页']}],steps:[]})+String.fromCharCode(10,96,96,96);
          }
          if(content.startsWith('/work 我已确认以下任务方案，请按此创建：产品首页预览')) {
            const splitRef=body.scene_meta.guide.match(/产品首页预览 → ([a-f0-9]{24})/)[1];
            const item=JSON.parse(await work.context('create '+JSON.stringify({title:'产品首页预览',specification:'一个可浏览的首页',projectId:globalThis.fixture.homeTask.projectId,splitRef}),undefined,body.scene_id));
            reply='已创建 [产品首页预览](beings://work/'+item.id+')。';
          }
          if(content.startsWith('/work 规划网站发布目标') || content.startsWith('/work 请为目标「网站发布」补全')) {
            const plan={kind:'goal',title:'网站发布',summary:'发布可访问的官网',questions:[],criteria:content.startsWith('/work 请为目标')?['官网可访问']:[],
              steps:content.startsWith('/work 请为目标')?[{title:'准备站点',instruction:'生成页面',executor:'internal',after:0},{title:'发布站点',instruction:'部署并验证',executor:'internal',after:1}]:[]};
            reply=String.fromCharCode(96,96,96)+'work-plan'+String.fromCharCode(10)+JSON.stringify(plan)+String.fromCharCode(10,96,96,96);
          }
          if(content.startsWith('/work 整理访谈纪要')) {
            const plan={kind:'task',title:'整理访谈纪要',summary:'交付本周访谈纪要',constraints:'只使用已有访谈记录',questions:[],steps:[],
              criteria:[{title:'引文可追溯',method:'human',required:true,evidence:'抽查两条原文出处'}]};
            reply=String.fromCharCode(96,96,96)+'work-plan'+String.fromCharCode(10)+JSON.stringify(plan)+String.fromCharCode(10,96,96,96);
          } else if(content.startsWith('/work 我已确认以下任务方案，请按此创建：访谈摘要')) {
            const splitRef=body.scene_meta.guide.match(/访谈摘要 → ([a-f0-9]{24})/)[1];
            const item=JSON.parse(await work.context('create '+JSON.stringify({title:'访谈摘要',specification:'输出访谈摘要与出处',projectId:globalThis.fixture.homeTask.projectId,
              acceptanceCriteria:['人工确认引文出处'],splitRef}),undefined,body.scene_id));
            reply='已创建 [访谈摘要](beings://work/'+item.id+')。';
          }
          if(content.includes('#continue') && content.includes('把移动端检查结果补到原任务')) {
            const id=globalThis.fixture.splitTask.id;
            await work.context('note '+JSON.stringify({item_id:id,value:'补充移动端检查结果'}),undefined,body.scene_id);
            reply='已把移动端检查结果补到原任务。';
          }
          history.push({...row,seq:history.length+1,role:'being',content:reply});
          return new Response('event: content_block_delta\\ndata: '+JSON.stringify({scene_id:body.scene_id,delta:{text:reply}})+'\\n\\nevent: message_stop\\ndata: '+JSON.stringify({scene_id:body.scene_id})+'\\n\\n', {headers:{'content-type':'text/event-stream'}});
        }
        if (route.endsWith('/health')) return new Response('OK');
        return Response.json({sbs_enabled:false,being_name:'同一个 Being'});
      }, () => sessions.current(connection.endpoint), id => sessions.list(connection.endpoint).find(scene => scene.scene_id === id));
      const runningTasks=[];
      const work = new WorkNetwork(() => 'beings://desktop/', () => ({directory:${JSON.stringify(directory)},pid:7,endpoint:connection.endpoint}),async (url,init)=>{
        if (!String(url).endsWith('/api/subagent/tasks')) throw Error('Unexpected executor request');
        const input=JSON.parse(init.body);
        const id='sub_dock_'+runningTasks.length;
        runningTasks.push({id,status:'running',sceneId:input.scene_id,workdir:input.workdir,createdAt:Date.now()});
        return Response.json({task_id:id});
      });
      for (const name of ['.portal-ready.json','.portal-work.json']) await require('node:fs/promises').writeFile(require('node:path').join(${JSON.stringify(directory)},name),JSON.stringify({pid:7,nonce:'dock',port:1,token:'fixture'}));
      work.sceneIds=()=>sessions.list(connection.endpoint).map(row=>row.scene_id);
      globalThis.fixture.work = work;
      work.confirmCommand = async (_title, _detail, _signal, followsPortal) => followsPortal;
      work.readTasks = async () => ({endpoint:connection.endpoint,tasks:runningTasks,subagentReady:true});
      globalThis.fixture.proxy = proxy;
      proxy.onWorkSplit=(endpoint,scene,split)=>work.saveSplit(endpoint,scene,split);
      let downloads;
      if (${composerDrafts}) {
        history.length = 0;
        connection.homeAccountId = process.env.FIXTURE_ACCOUNT;
        ipcMain.handle('fixture-account', () => ({authenticated:true, desktopAccess:'linked', accountId:connection.homeAccountId}));
        downloads = new AttachmentDownloads(__dirname, async () => undefined, async () => '');
        const scope = () => sceneKey(connection, sessions.current(connection.endpoint).scene_id);
        ipcMain.handle('beings:attachment-source', (event, file) => {
          if (event.senderFrame === event.sender.mainFrame) return downloads.registerSource(file, scope());
        });
        globalThis.fixture.source = async token => (await downloads.sourcePaths(
          connection.endpoint, scope(), [{localOnly:true, token}], new AbortController().signal))[1];
      }
      registerLocalProtocol(${JSON.stringify(directory)}, proxy, { work, downloads });
      configureLocalSession();
      desktopChat.registerSessions((channel,handler)=>ipcMain.handle(channel,(_, ...args)=>handler(...args)),
        new MutationQueue().run,()=>undefined,()=>{});
      const window = new BrowserWindow({width:1100,height:800,show:true,title:${JSON.stringify(budgetReview?'Subagent 预算界面测试':'')},webPreferences:{preload:${JSON.stringify(path.join(directory,'preload.cjs'))},sandbox:true,contextIsolation:true,nodeIntegration:false}});
      work.onChanged=endpoint=>window.webContents.send('work-changed',endpoint);
      if (${sessionVisibility}) {
        const file = require('node:path').join(__dirname, 'portal-tasks.json');
        const fs = require('node:fs');
        if (fs.existsSync(file)) {
          runningTasks.push(...JSON.parse(fs.readFileSync(file,'utf8')));
          // Deliver Portal history before the first local Work response on restart.
          const ready = new Promise(resolve => { globalThis.fixture.releaseProgress = resolve; });
          const handle = work.handle.bind(work);
          work.handle = async (request, source) => {
            if (new URL(request.url).pathname === '/api/work/progress') {
              await ready;
              if (!globalThis.fixture.progressRestored)
                return Response.json({ error: 'Work unavailable on restart' }, { status: 503 });
            }
            return handle(request, source);
          };
        }
        ipcMain.handle('beings:scene-tasks', () => work.readTasks());
        globalThis.fixture.publishTasks = async tasks => {
          runningTasks.splice(0, runningTasks.length, ...tasks);
          fs.writeFileSync(file, JSON.stringify(tasks));
          window.webContents.send('beings:scene-tasks', await work.readTasks());
        };
        globalThis.fixture.projectIds = snapshot => workTaskList(snapshot, workThreads(snapshot.tasks), 'project').map(row => row.id);
        history.push({seq:7, role:'user', scene_id:original.scene_id, at:'2026-01-01T00:00:00Z', content:'请核对 A 的材料'});
      }
      if (${budgetReview}) window.on('page-title-updated', event => event.preventDefault());
      await window.loadURL('beings://desktop/');
    });
  ` }, bundle: true, platform: 'node', external: ['electron'], outfile: path.join(directory, 'main.cjs') });
  if (composerDrafts) {
    const { testComposerDrafts } = await import('./composer-drafts.mjs');
    await testComposerDrafts(directory);
    break review;
  }
  if (deliveryVersions) {
    const { testDeliveryVersions } = await import('./delivery-versions.mjs');
    await testDeliveryVersions(directory);
    break review;
  }
  if (imagePreviews) {
    const { testImagePreviews } = await import('./image-previews.mjs');
    await testImagePreviews(directory);
    break review;
  }
  application = await electron.launch({ args: [path.join(directory,'main.cjs')], env: {...process.env} });
  const page = await application.firstWindow();
  // Keep animated menu bounds out of the native pointer-readiness checks.
  await page.emulateMedia({reducedMotion:'reduce'});
  page.setDefaultTimeout(15000);
  const errors=[]; page.on('pageerror',error=>errors.push(error.message));
  const chat = page.locator('#chat-frame');
  const historicBackfill = budgetReview ? undefined : page.waitForResponse(response =>
    response.url().startsWith('beings://chat/api/history?') && response.request().method() === 'GET');
  await waitForChatReady(page);
  await page.waitForFunction(() => !window.fixtureApp.chatLoading);
  if (sessionVisibility) {
    const { checkSessionVisibility } = await import('./work-session-visibility.mjs');
    await checkSessionVisibility(application, page, async () => {
      await application.close();
      application = await electron.launch({ args: [path.join(directory, 'main.cjs')], env: { ...process.env } });
      const next = await application.firstWindow();
      next.on('pageerror', error => errors.push(error.message));
      await waitForChatReady(next);
      return { application, page: next };
    });
    assert.deepEqual(errors, []);
    break review;
  }
  if (process.argv.includes('--history-stop')) {
    const { checkHistoryStop } = await import('./history-stop.mjs');
    await checkHistoryStop(application, page);
    assert.deepEqual(errors, []);
    break review;
  }
  if (historyRefresh) {
    const { checkHistoryRefresh } = await import('./history-refresh.mjs');
    await checkHistoryRefresh(application, page);
    assert.deepEqual(errors, []);
    break review;
  }
  if (process.argv.includes('--send-retry')) {
    await checkSendRetry(page, async () => {
      await application.close();
      application = await electron.launch({ args: [path.join(directory,'main.cjs')] });
      const next = await application.firstWindow();
      next.on('pageerror', error => errors.push(error.message));
      await waitForChatReady(next);
      return next;
    });
    assert.deepEqual(errors, []);
    break review;
  }
  if (process.argv.includes('--send-errors')) {
    const traces = [];
    page.on('console', entry => {
      if (entry.text().includes('[chat-network]')) traces.push(entry.text());
    });
    for (const [name, hint, failure] of [
      ['timeout', '发送请求超时', 'timeout'],
      ['network', '连接被拒绝', 'network'],
      ['tunnel', '代理连接失败', 'network'],
      ['401', '连接凭据无效', 'credentials'],
      ['403', '访问被拒绝', 'forbidden'],
      ['502', 'HTTP 502', 'http'],
    ]) {
      await page.evaluate(() => window.fixtureApp.setShowReasoning(false));
      const start = traces.length;
      const input = 'fixture-' + name;
      await chat.locator('#input').fill(input);
      await chat.locator('#send-btn').click();
      const title = chat.locator('.chat-run .chat-status-copy strong').filter({hasText:hint});
      await title.waitFor();
      assert.doesNotMatch(await title.innerText(), /执行异常|运行中断|private-|\{"error"/);
      if (name === 'tunnel') {
        await chat.evaluate(frame => { frame.style.width = '320px'; });
        const row = chat.locator('.chat-run').filter({hasText:hint});
        await row.screenshot({path:'test-results/chat/proxy-failure.png',animations:'disabled'});
        assert(await title.evaluate(el => el.scrollWidth <= el.clientWidth));
      }
      const indicator = chat.locator('.message.user').filter({hasText:input}).locator('.chat-error-indicator');
      await indicator.locator('button').first().hover();
      const tooltip = indicator.getByRole('tooltip');
      await tooltip.waitFor();
      assert.ok((await tooltip.innerText()).includes(hint));
      assert.doesNotMatch(await tooltip.innerText(), /private-|\{"error"/);
      await page.keyboard.press('Escape');
      await page.evaluate(() => window.fixtureApp.setShowReasoning(true));
      const label = chat.locator('.chat-run .run-label').filter({hasText:hint});
      await label.waitFor();
      assert.doesNotMatch(await label.innerText(), /执行异常|运行中断|private-|\{"error"/);
      if (name === 'tunnel') {
        assert(await label.evaluate(el => el.scrollWidth <= el.clientWidth));
        await chat.evaluate(frame => { frame.style.removeProperty('width'); });
      }
      assert.equal(await application.evaluate((_, input) =>
        globalThis.fixture.requests.filter(r => r.message === input).length, input), 1);
      assert.equal(traces.slice(start).filter(line => line.includes('"/api/chat/stream"') && line.includes('"failure":"' + failure + '"')).length, 1);
    }
    await chat.locator('#input').fill('恢复连接');
    await chat.locator('#send-btn').click();
    await chat.getByText('回复：恢复连接',{exact:true}).waitFor();
    assert.equal(await chat.locator('.chat-run .run-label').filter({hasText:'HTTP 502'}).count(), 0);
    assert.doesNotMatch(traces.join(''), /private-|fixture-|token=/);
    assert.deepEqual(errors, []);
    console.log('PASS Desktop send error summaries, tooltips, HTTP distinctions, one POST per action, recovery and redacted diagnostics');
    break review;
  }
  if (process.argv.includes('--no-reply')) {
    await chat.locator('#input').fill('空回复回归');
    await chat.locator('#send-btn').click();
    await chat.getByText('这一轮没有产出回复',{exact:true}).waitFor();
    await chat.getByRole('alert').filter({hasText:'已执行的工具操作不会回滚'}).waitFor();
    await page.waitForFunction(()=>Object.values(window.fixtureApp.chatSceneActivity).includes('error'));
    assert.equal(await chat.locator('.run-activity[data-reply-wait]').count(),0);
    assert.equal(await application.evaluate(()=>globalThis.fixture.requests.length),1);
    await chat.locator('#input').fill('继续核对结果');
    await chat.locator('#send-btn').click();
    await chat.getByText('回复：继续核对结果',{exact:true}).waitFor();
    assert.equal(await application.evaluate(()=>globalThis.fixture.requests.length),2);
    assert.deepEqual(errors,[]);
    console.log('PASS Empty reply releases the desktop composer without automatic resubmission');
    break review;
  }
  if (process.argv.includes('--work-cutoff')) {
    const source = await page.evaluate(()=>window.fixtureApp.chatSource);
    await chat.locator('#input').fill('/work 目标创建异常回归');
    await chat.locator('#send-btn').click();
    const alert = chat.getByRole('alert').filter({hasText:'避免重复派发'});
    await alert.waitFor();
    await page.waitForFunction(()=>Object.values(window.fixtureApp.chatSceneActivity).includes('error'));
    const refreshed = page.waitForResponse(response=>response.url().startsWith('beings://chat/api/history?'));
    await page.evaluate(()=>window.fixtureApp.refreshChat());
    await refreshed;
    await alert.waitFor();
    assert.equal(await page.evaluate(()=>window.fixtureApp.chatSource),source);
    assert.equal(await application.evaluate(()=>globalThis.fixture.requests.length),1);
    assert.equal(await chat.getByText(/最终回复待确认/).count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS Work loop cutoff stays visible after desktop history refresh without resubmission');
    break review;
  }
  if (dockSpacing) {
    const viewport = () => chat.locator('#messages').boundingBox();
    const beforeDock = await viewport();
    const scene = await page.evaluate(async () => (await window.beings.snapshot()).chatScene.scene_id);
    await application.evaluate(async (_, { scene, directory }) => {
      const { work } = globalThis.fixture;
      const call = async (name, fields, target = scene) => JSON.parse(await work.context(name + ' ' + JSON.stringify(fields), undefined, target));
      const { project } = await call('add-project', { directory });
      const running = await call('create', { title: '整理本周用户研究', projectId: project.id, executor: 'internal' });
      await call('run', { item_id: running.id });
      const attention = await call('create', {
        title: '确认移动端产品设计方案与下周发布范围并补齐各项验收要求',
        projectId: project.id,
      });
      await call('ask', { item_id: attention.id, prompt: '首版先验证哪个页面？', options: ['首页', '详情页'] });
      const other = await call('create', { title: '跟进旧方案', projectId: project.id, executor: 'internal' }, 'feishu-shared');
      await call('run', { item_id: other.id }, 'feishu-shared');
    }, { scene, directory });
    const dock = chat.getByRole('complementary', { name: '正在跟进的任务' });
    const toggle = dock.getByRole('button', { name: '任务进度，1 项等你处理' });
    const detail = dock.getByRole('dialog', { name: '任务进度详情' });
    await toggle.waitFor();
    assert.deepEqual(await viewport(), beforeDock);
    await toggle.click();
    await detail.getByText('首版先验证哪个页面？').waitFor();
    assert.deepEqual(await viewport(), beforeDock);
    const inspectRows = () => detail.evaluate(panel => {
      const bounds = element => element.getBoundingClientRect();
      const rows = Array.from(panel.querySelectorAll('article[data-phase]'), row => {
        const mark = row.querySelector('[aria-hidden]');
        const title = row.querySelector('button');
        return {
          height: bounds(row).height,
          markInset: bounds(mark).left - bounds(row).left,
          titleGap: bounds(title).left - bounds(mark).right,
        };
      });
      return { header: bounds(panel.querySelector('header')).height, trigger: bounds(panel.previousElementSibling).height, rows };
    });
    const spacing = {
      header: 36, trigger: 28, rows: [
        { height: 44, markInset: 8, titleGap: 8 },
        { height: 36, markInset: 8, titleGap: 8 },
      ],
    };
    assert.deepEqual(await inspectRows(), spacing);
    await mkdir('test-results/work', { recursive: true });
    await page.screenshot({ path: 'test-results/work/chat-progress-linear-spacing-window.png', animations: 'disabled' });
    await detail.screenshot({ path: 'test-results/work/chat-progress-linear-spacing.png', animations: 'disabled' });
    await detail.getByRole('button', { name: '关闭浮窗' }).click();
    await detail.waitFor({ state: 'hidden' });
    assert.deepEqual(await viewport(), beforeDock);
    const start = await toggle.boundingBox();
    const x = start.x + start.width / 2, y = start.y + start.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 180, y + 100, { steps: 5 });
    await page.mouse.up();
    const moved = await toggle.boundingBox();
    assert(Math.abs(moved.x - start.x + 180) < 1 && Math.abs(moved.y - start.y - 100) < 1);
    assert(await detail.isHidden(), 'Releasing a drag must not open the task panel');
    assert.deepEqual(await viewport(), beforeDock);
    const switchScene = id => page.evaluate(id => window.fixtureApp.changeChatSession('select', id), id);
    await switchScene('feishu-shared');
    const other = await dock.getByRole('button', { name: '任务进度，1 项进行中' }).boundingBox();
    assert(Math.abs(other.y - moved.y) < 1 && Math.abs(other.x - moved.x) <= Math.abs(other.width - moved.width) + 1,
      'Another conversation uses the dragged position even when the label width changes');
    await switchScene(scene);
    const restoredDock = await toggle.boundingBox();
    assert(Math.abs(restoredDock.x - moved.x) < 1 && Math.abs(restoredDock.y - moved.y) < 1);
    await toggle.press('ArrowLeft');
    assert(Math.abs((await toggle.boundingBox()).x - moved.x + 24) < 1);
    await page.locator('#chat-frame').evaluate(frame => { frame.style.width = '320px'; });
    await toggle.click();
    assert.deepEqual(await inspectRows(), spacing);
    assert(await detail.evaluate(panel => {
      const popup = panel.getBoundingClientRect();
      const frame = panel.closest('#chat-frame').getBoundingClientRect();
      const trigger = panel.previousElementSibling.getBoundingClientRect();
      const rowTitle = panel.querySelector('[data-phase="attention"] button > span');
      return trigger.left >= frame.left && trigger.right <= frame.right && popup.top >= trigger.bottom &&
        popup.left >= frame.left && popup.right <= frame.right && panel.scrollWidth <= panel.clientWidth &&
        rowTitle.scrollWidth > rowTitle.clientWidth;
    }));
    await detail.screenshot({ path: 'test-results/work/chat-progress-linear-spacing-narrow.png', animations: 'disabled' });
    const narrow = await toggle.boundingBox();
    await page.mouse.move(narrow.x + 20, narrow.y + 12);
    await page.mouse.down();
    await page.mouse.move(beforeDock.x + 1, beforeDock.y + beforeDock.height - 1, { steps: 5 });
    await page.mouse.up();
    const bottom = await toggle.boundingBox();
    const popup = await detail.boundingBox();
    assert(bottom.x >= beforeDock.x && bottom.y > narrow.y && bottom.y + bottom.height <= (await chat.locator('#input-area').boundingBox()).y);
    assert(popup && popup.y + popup.height <= bottom.y, 'The open panel follows the trigger above the lower edge');
    assert.deepEqual(errors, []);
    await application.close();
    application = await electron.launch({ args: [path.join(directory, 'main.cjs')], env: { ...process.env } });
    const restarted = await application.firstWindow();
    await restarted.emulateMedia({ reducedMotion: 'reduce' });
    await waitForChatReady(restarted);
    const restoredToggle = restarted.getByRole('button', { name: '任务进度，1 项等你处理' });
    const restored = await restoredToggle.boundingBox();
    assert(Math.abs(restored.x - bottom.x) < 1 && Math.abs(restored.y - bottom.y) < 1, 'The lower-left position survives a restart into a wider pane');
    await restoredToggle.click();
    const restoredPanel = await restarted.getByRole('dialog', { name: '任务进度详情' }).boundingBox();
    assert(restoredPanel.y + restoredPanel.height <= restored.y);
    console.log('PASS task dock drag, keyboard movement, narrow layout and position across conversations and restart');
    break review;
  }
  if (budgetReview) {
    await chat.getByRole('textbox',{name:'消息输入框'}).fill('子智能体预算本地回归');
    await chat.getByRole('button',{name:'发送消息'}).click();
    await chat.getByText('回复：子智能体预算本地回归',{exact:true}).waitFor();
    console.log('Computer-use Electron fixture ready');
    await page.waitForEvent('close',{timeout:0});
    break review;
  }
  await chat.getByText('升级前的旧回复', { exact: true }).waitFor();
  assert.equal(await chat.getByText('· · ·', { exact: true }).count(), 0);
  const archiveResponse = await historicBackfill;
  assert.equal(archiveResponse.status(),200);
  assert((await archiveResponse.json()).messages.some(row => row.scene_id === 'feishu-shared' && row.content === '升级前的旧回复'));
  await page.evaluate(async () => {
    const app = window.fixtureApp;
    const snapshot = await window.beings.snapshot();
    app.post({type:'beings:scene-tasks',endpoint:snapshot.settings.endpoint,
      tasks:[],subagentReady:false,subagentConfigured:false,subagentEnabled:false});
  });
  // Subagent uses the Being model; stale setup flags must not block either picker.
  const subagentSetup = chat.getByRole('menuitem',{name:/Subagent/});
  const commandInput = chat.getByRole('textbox',{name:'消息输入框'});
  await commandInput.fill('/sce');
  await chat.getByRole('option',{name:'对话',exact:true}).click();
  assert.equal((await commandInput.evaluate(el => el.value ?? el.editor.getMarkdown())).trim(),'/scene');
  await commandInput.fill('保留已有要求');
  await chat.getByRole('button',{name:'添加附件和工具'}).click();
  await chat.getByRole('menuitem',{name:'对话',exact:true}).waitFor();
  await subagentSetup.click();
  assert.equal(await commandInput.evaluate(el => el.value ?? el.editor.getMarkdown()),'/subagent 保留已有要求');
  assert.equal(await page.evaluate(() => window.fixtureApp.subagentSettingsOpen),false);
  await commandInput.press('ControlOrMeta+a');
  await commandInput.press('Backspace');
  await commandInput.fill('/sub');
  await commandInput.press('Tab');
  assert.equal((await commandInput.evaluate(el => el.value ?? el.editor.getMarkdown())).trim(),'/subagent');
  await commandInput.fill('');
  const original = await page.evaluate(async () => (await window.beings.snapshot()).chatScene.scene_id);
  const picker = page.getByRole('button',{name:'查看历史对话'});
  const sceneMenu = page.getByRole('group',{name:'对话列表',exact:true});
  const chooseScene = async id => {
    await picker.click();
    await sceneMenu.locator(`[data-scene-id="${id}"]`).click();
  };
  await picker.press('ArrowDown');
  const mainChoice = sceneMenu.locator(`[data-scene-id="${original}"]`);
  assert.equal((await picker.innerText()).trim(),'主对话');
  assert.equal((await mainChoice.innerText()).trim(),'主对话');
  assert.equal(await mainChoice.getAttribute('aria-current'),'true');
  await mainChoice.and(page.locator(':focus')).waitFor();
  await mainChoice.press('ArrowDown');
  const firstHistory = sceneMenu.locator('[data-scene-id="feishu-shared"]');
  await firstHistory.and(page.locator(':focus')).waitFor();
  await firstHistory.getByText('已停止',{exact:true}).waitFor();
  await firstHistory.press('Escape');
  assert.equal(await page.getByRole('button',{name:'新建对话',exact:true}).count(),0);
  const legacyHistory = chat.getByText('升级前的旧消息',{exact:true});
  const otherHistory = chat.getByText('来自另一台设备的回复',{exact:true});
  await legacyHistory.waitFor();
  await otherHistory.waitFor();
  const sbsPush = chat.locator('.message.being').filter({hasText:'SBS 全局测试消息'});
  await sbsPush.getByText('主动推送',{exact:true}).waitFor();
  await chat.locator('#input').fill('原会话草稿');
  await chooseScene('feishu-shared');
  await otherHistory.waitFor({state:'hidden'});
  await legacyHistory.waitFor();
  await page.getByRole('button',{name:'SBS 状态与显示设置',exact:true}).click();
  const sbsContent = page.getByRole('switch',{name:'显示 SBS 消息正文'});
  await sbsContent.check();
  await sbsPush.waitFor();
  await sbsContent.uncheck();
  await page.getByRole('button',{name:'关闭 SBS 设置',exact:true}).click();
  await chat.locator('#input').fill('等待其他窗口打断');
  await chat.locator('#send-btn').click();
  const waiting = chat.locator('.run-activity[data-reply-wait]');
  await waiting.waitFor();
  await application.evaluate(() => {
    const {history} = globalThis.fixture;
    history.push({seq:history.length+1,role:'system',type:'marker',scene_id:'feishu-shared',
      at:new Date().toISOString(),content:'[breath interrupted]'});
  });
  await page.waitForFunction(() => window.fixtureApp.chatSceneStatuses.live['feishu-shared'] === 'stopped');
  await waiting.waitFor({state:'detached'});
  const legacyMessage = '继续上次的对话';
  await chat.locator('#input').fill(legacyMessage);
  const legacySend = page.waitForResponse(r => r.url().endsWith('/api/chat/stream') && r.request().postData()?.includes(legacyMessage));
  await chat.locator('#send-btn').click();
  assert.equal((await legacySend).status(),200);
  await chat.locator('.message.being').getByText('回复：'+legacyMessage,{exact:true}).waitFor();
  await page.waitForFunction(() => window.fixtureApp.chatSceneStatuses.live['feishu-shared'] === 'done');
  assert.equal(await waiting.count(), 0);
  const legacyRequests = await application.evaluate((_,text)=>globalThis.fixture.requests.filter(row=>row.message.includes(text)),legacyMessage);
  assert.deepEqual(legacyRequests.map(row=>row.scene_id),['feishu-shared']);
  const mainHistory = page.waitForResponse(response => response.url().startsWith('beings://chat/api/history?') && response.request().method() === 'GET');
  await chooseScene(original);
  const historyResponse = await mainHistory;
  assert.equal(historyResponse.status(),200);
  assert((await historyResponse.json()).messages.some(row => row.scene_id === 'another-device'));
  await chat.locator('#input').waitFor();
  await page.waitForFunction(()=>window.fixtureApp.snapshot.chatScene.scene_id===window.fixtureApp.snapshot.chatSessions[0].scene_id);
  await legacyHistory.waitFor();
  await otherHistory.waitFor();
  assert.equal(await chat.locator('#input').evaluate(el=>el.editor.getMarkdown()),'原会话草稿');

  const removeScene = sceneMenu.getByRole('button',{name:'删除对话：临时场景',exact:true});
  const temporary = sceneMenu.getByRole('button',{name:'临时场景',exact:true});
  const removeDialog = page.getByRole('dialog',{name:'删除对话？'});
  const openSceneMenu = async () => {
    await picker.click();
    await sceneMenu.waitFor();
    // The popover scales as it opens. Measure and hover only at the final size.
    await sceneMenu.evaluate(menu => Promise.all(menu.getAnimations().map(animation => animation.finished)));
  };
  await picker.hover();
  await sceneMenu.waitFor({state:'hidden'});
  await openSceneMenu();
  assert.equal((await firstHistory.innerText()).trim(),'旧方案讨论');
  assert.equal(await sceneMenu.getByRole('button',{name:/^删除对话：/}).count(),2);
  assert.equal(await removeScene.evaluate(el=>getComputedStyle(el).opacity),'0');
  const rowBounds = await temporary.boundingBox();
  await temporary.hover();
  assert.equal(await removeScene.evaluate(el=>getComputedStyle(el).opacity),'1');
  assert.deepEqual(await temporary.boundingBox(),rowBounds);
  // The action only accepts pointer events while its row is hovered. Walk
  // across the row before checking which element actually received the mouse.
  const moveToRemove = async () => {
    const bounds = await removeScene.boundingBox();
    assert(bounds.x >= rowBounds.x + rowBounds.width);
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2, { steps: 8 });
    assert(await removeScene.evaluate(el => el.matches(':hover') && getComputedStyle(el).opacity === '1'));
  };
  await moveToRemove();
  await mainChoice.hover();
  assert.equal(await removeScene.evaluate(el=>getComputedStyle(el).opacity),'0');
  await temporary.press('Tab');
  assert(await removeScene.evaluate(el=>document.activeElement===el && getComputedStyle(el).opacity==='1'));
  await mkdir('test-results/work',{recursive:true});
  await sceneMenu.screenshot({path:'test-results/work/chat-scene-delete-action.png'});
  await removeScene.press('Enter');
  await removeDialog.getByText(/临时场景/).waitFor();
  await removeDialog.getByRole('button',{name:'取消'}).click();
  assert.equal(await page.evaluate(()=>window.fixtureApp.snapshot.chatScene.scene_id),original);
  await openSceneMenu();
  await temporary.hover();
  await moveToRemove();
  await removeScene.click();
  await removeDialog.getByText(/临时场景/).waitFor();
  await removeDialog.screenshot({path:'test-results/work/delete-chat-scene.png'});
  await removeDialog.getByRole('button',{name:'确认删除'}).click();
  await page.waitForFunction(id=>window.fixtureApp.snapshot.chatScene.scene_id===id,original);
  await legacyHistory.waitFor();
  await otherHistory.waitFor();
  await picker.click();
  assert.equal(await temporary.count(),0);
  await mainChoice.press('Escape');
  assert.equal(await chat.locator('#input').evaluate(el=>el.editor.getMarkdown()),'原会话草稿');
  await assert.rejects(page.evaluate(()=>window.fixtureApp.changeChatSession('create','未开启的场景')),/请先在设置中启用对话创建/);
  const createdId = await page.evaluate(async () => {
    const app = window.fixtureApp;
    app.setSceneCreationEnabled(true);
    await app.changeChatSession('create','  发布讨论  ');
    app.setSceneCreationEnabled(false);
    return app.snapshot.chatScene.scene_id;
  });
  assert.match(createdId,/^desktop-[0-9a-f-]{36}$/);
  assert.notEqual(createdId,original);
  const saved = JSON.parse(await readFile(path.join(directory,'chat-sessions.json'),'utf8'));
  assert.equal(saved.groups['https://fixture.test/being'].scenes.find(scene=>scene.scene_id===createdId)?.scene_meta.scene_label,'发布讨论');
  await legacyHistory.waitFor({state:'hidden'});
  await chat.locator('#input').fill('新场景第一条消息');
  const sceneSend = page.waitForResponse(r=>r.url()==='beings://chat/api/chat/stream' && r.request().method()==='POST');
  await chat.locator('#send-btn').click();
  const sceneResponse = await sceneSend;
  assert.equal(sceneResponse.status(),200);
  assert.match(sceneResponse.headers()['content-type'], /text\/event-stream/);
  await chat.locator('.message.being').getByText('回复：新场景第一条消息', {exact:true}).waitFor();
  assert.equal(await application.evaluate(()=>globalThis.fixture.requests.at(-1).scene_id),createdId);
  await chooseScene(original);
  await legacyHistory.waitFor();
  await chat.locator('#input').fill('');
  // Real sandboxed chat -> source/revision checked shell -> exact Work selection.
  const workIds = ['sub_894ccaa9-1d4e-4afe-a509-57d22523b7ff', 'agent_codex_01a207e5-52f1-7440-bc5c-b0b579e7620f', 'agent_deepseek_session-61285e6b-8b49-4306-9689-56c0b8ad59be'];
  const itemIds = ['work_6e1769d9-3a48-4b98-8c5d-87bc3e3fd279', 'work_41811c01-9e3b-4420-8a6e-c94dc08e9042'];
  const itemTitles = ['生成 [欢迎页] & 说明', '生成 HTML 使用指南'];
  const goalId = 'goal_894ccaa9-1d4e-4afe-a509-57d22523b7ff';
  await application.evaluate(async (_, { ids, items, titles, original, goalId }) => {
    await globalThis.fixture.work.state.items.update('https://fixture.test/being', data => {
      data.items.push(...items.map((id, index) => ({id, title:titles[index], stage:'todo', runIds:[]})));
    });
    const history = globalThis.fixture.history;
    history.push({seq:history.length+1,role:'being',scene_id:original,at:new Date().toISOString(),content:
      'Work 跳转验收\n\n' + ids.map((id,i)=>'[链接'+['内置','Codex','DeepSeek'][i]+'会话](beings://work/'+id+')').join('\n\n') +
      '\n\n行内 ID：`'+ids[1]+'`\n\n```json\n'+JSON.stringify({task_id:ids[2]})+'\n```\n\n' +
      items.map((id,i) => '['+(i ? '事项任务' : 'Work 任务')+'](beings://work/'+id+')').join('\n\n')});
    history.push({seq:history.length+1,role:'being',scene_id:original,at:new Date().toISOString(),
      content:'两项均未绑定项目，[查看目标方案](beings://work/'+goalId+')。'});
  }, { ids: workIds, items: itemIds, titles: itemTitles, original, goalId });
  const requestCount = (await application.evaluate(() => globalThis.fixture.requests)).length;
  const titleReads = [];
  page.on('response', response => {
    if (response.url() === 'beings://desktop/api/work/items' && response.request().method() === 'GET') titleReads.push(response);
  });
  await page.evaluate(ids => {
    const app = window.fixtureApp;
    app.work.configure(app.snapshot.settings.endpoint);
    const snapshot = {endpoint:app.work.endpoint,tasks:ids.map((id,i)=>({id,sceneId:'feishu-shared',createdAt:i,status:'done',brief:'会话 '+i}))};
    app.work.snapshot = snapshot;
    app.work.request = async path => path ? {taskId:path.slice(1),steps:[{kind:'message',at:1,output:'独立历史 '+path.slice(1)}]} : snapshot;
    const revision = new URL(window.fixtureApp.chatSource).searchParams.get('revision');
    app.post({type:'beings:chat-refresh',id:'work-link-fixture',revision});
  }, workIds);
  await chat.getByText('Work 跳转验收',{exact:true}).waitFor();
  const taskComposer = chat.getByRole('textbox',{name:'消息输入框',exact:true});
  await taskComposer.fill('请安排项目验收');
  assert.equal(await chat.getByRole('button',{name:'发起 Task',exact:true}).count(),0);
  await chat.getByRole('button',{name:'添加附件和工具',exact:true}).click();
  await chat.getByRole('menuitem',{name:'事项',exact:true}).click();
  assert.equal(await taskComposer.evaluate(el=>el.editor.getMarkdown()),'/work 请安排项目验收');
  assert.equal(await page.evaluate(()=>window.fixtureApp.view),'chat');
  for (const [index, title] of itemTitles.entries()) {
    await chat.getByRole('button',{name:title,exact:true}).click();
    await page.waitForFunction(id => window.fixtureApp.view==='work' && window.fixtureApp.chatSplitOpen && window.fixtureApp.work.itemId===id, itemIds[index]);
  }
  assert.equal(titleReads.length, 1);
  assert.equal(titleReads[0].status(), 200);
  assert.deepEqual((await titleReads[0].json()).map(({id,title}) => [id,title]), itemIds.map((id, i) => [id,itemTitles[i]]));
  const goalLink = chat.getByRole('button',{name:'查看目标方案',exact:true});
  const goalReply = chat.locator('.message.being').filter({ hasText: '两项均未绑定项目' });
  await goalLink.waitFor();
  assert.equal(await goalReply.locator('.content').count(), 1);
  await goalReply.locator('.content').screenshot({path:'test-results/work/chat-goal-reference.png',animations:'disabled'});
  assert.equal(await chat.getByRole('button',{name:'编辑目标编排'}).count(), 0);
  await goalLink.click();
  await page.waitForFunction(id => window.fixtureApp.view==='work' && window.fixtureApp.work.goalId===id, goalId);
  await chat.getByRole('button',{name:'链接内置会话',exact:true}).click();
  await page.waitForFunction(id => window.fixtureApp.view==='work' && window.fixtureApp.work.selectedId===id && window.fixtureApp.work.details[0]?.taskId===id, workIds[0]);
  await chat.getByRole('button',{name:'链接Codex会话',exact:true}).click();
  await page.waitForFunction(id => window.fixtureApp.work.selectedId===id && window.fixtureApp.work.details[0]?.taskId===id, workIds[1]);
  await chat.getByRole('button',{name:'链接DeepSeek会话',exact:true}).click();
  await page.waitForFunction(id => window.fixtureApp.work.selectedId===id && window.fixtureApp.work.details[0]?.taskId===id, workIds[2]);
  await chat.getByRole('button',{name:'打开事项会话 '+workIds[1],exact:true}).click();
  await page.waitForFunction(id => window.fixtureApp.work.selectedId===id,workIds[1]);
  await chat.getByRole('button',{name:'打开事项会话 '+workIds[2],exact:true}).click();
  await page.waitForFunction(id => window.fixtureApp.work.selectedId===id,workIds[2]);
  await page.evaluate(id => {
    const revision = new URL(window.fixtureApp.chatSource).searchParams.get('revision');
    // This event originates in the shell, not the chat frame, and must be ignored.
    window.postMessage({type:'beings:open-place',view:'work',id,revision},'*');
  },workIds[0]);
  await page.waitForTimeout(50);
  assert.equal(await page.evaluate(()=>window.fixtureApp.work.selectedId),workIds[2]);
  assert.equal((await application.evaluate(() => globalThis.fixture.requests)).length,requestCount,'Opening Work references must not send messages or dispatch tasks');
  const arrangeText = `请为 [@${itemTitles[0]}](beings://work/${itemIds[0]}#run=after-fixture-run) 安排下一轮执行。`;
  const compose = chat.locator('#input');
  await compose.fill('一起看看 @' + itemTitles[0].slice(0, 3));
  const mentionOption = chat.getByRole('listbox',{name:'事项任务',exact:true}).getByRole('option',{name:itemTitles[0],exact:true});
  await mentionOption.waitFor();
  await mentionOption.click();
  const workMention = compose.locator('[data-work-mention="true"]');
  await workMention.getByText(itemTitles[0],{exact:true}).waitFor();
  assert((await compose.evaluate(el => el.editor.getMarkdown())).includes(`beings://work/${itemIds[0]}#read`));
  assert.equal((await application.evaluate(() => globalThis.fixture.requests)).length,requestCount);
  await compose.press('End');
  await compose.press('Backspace');
  if (await workMention.count()) await compose.press('Backspace');
  await workMention.waitFor({state:'detached'});
  await compose.fill('已有的对话草稿');
  const draftScene = await page.evaluate(() => {
    const { chatScene, chatSessions } = window.fixtureApp.snapshot;
    return { current: chatScene.scene_id, first: chatSessions[0].scene_id };
  });
  assert.equal(draftScene.current,draftScene.first);
  await page.evaluate(text => window.fixtureApp.draftWorkMessage(text), arrangeText);
  await workMention.getByText(itemTitles[0],{exact:true}).waitFor();
  assert.equal(await page.evaluate(() => window.fixtureApp.snapshot.chatScene.scene_id),draftScene.current);
  const combinedDraft = await compose.evaluate(el => el.value ?? el.editor.getMarkdown());
  assert(combinedDraft.startsWith('已有的对话草稿\n\n请为 '));
  assert(combinedDraft.includes(`beings://work/${itemIds[0]}#run=after-fixture-run`));
  assert.equal((await compose.innerText()).replace(/\s+/g,' ').trim(),'已有的对话草稿 请为 '+itemTitles[0]+' 安排下一轮执行。');
  await compose.screenshot({path:'test-results/work-mention-composer.png'});
  assert.equal((await application.evaluate(() => globalThis.fixture.requests)).length,requestCount);
  const scopedSend = page.waitForRequest(request => request.url().endsWith('/api/chat/stream') && request.postData()?.includes('#run=after-fixture-run'));
  await chat.locator('#send-btn').click();
  const dispatchChip = chat.locator('.message.user').getByRole('button',{name:'@'+itemTitles[0],exact:true});
  await dispatchChip.waitFor();
  const sentBubble = chat.locator('.message.user').filter({hasText:'已有的对话草稿'});
  assert(!(await sentBubble.innerText()).includes('run.start'));
  const scopedRequest = (await scopedSend).postDataJSON();
  const dispatch = /run\.start input=(\{[^\n]+?\})/.exec(scopedRequest.scene_meta.guide)?.[1];
  assert(dispatch);
  assert.deepEqual(JSON.parse(dispatch), { item_id: itemIds[0], scene_id: original, request_id: 'after-fixture-run' });
  assert(scopedRequest.scene_meta.guide.includes(`run.status id=${itemIds[0]}`));
  await dispatchChip.click();
  await page.waitForFunction(id => window.fixtureApp.view==='work' && window.fixtureApp.chatSplitOpen && window.fixtureApp.work.itemId===id, itemIds[0]);
  const resultScene = await page.evaluate(() => window.fixtureApp.snapshot.chatSessions.find(scene => scene.scene_id !== window.fixtureApp.snapshot.chatScene.scene_id).scene_id);
  const reviewText = `请按验收标准评估 [@${itemTitles[1]}](beings://work/${itemIds[1]}#stage=review) 的最新交付。`;
  await chooseScene(resultScene);
  await chat.getByText('升级前的旧消息',{exact:true}).waitFor();
  await page.evaluate(text => window.fixtureApp.draftWorkMessage(text), reviewText);
  await workMention.getByText(itemTitles[1],{exact:true}).waitFor();
  assert(!(await compose.innerText()).includes('portal_work'));
  assert.equal((await application.evaluate(() => globalThis.fixture.requests.filter(row=>row.message.includes('#stage=review')))).length,0);
  const reviewSend = page.waitForResponse(response => response.url().endsWith('/api/chat/stream') && response.request().postData()?.includes('#stage=review'));
  await chat.locator('#send-btn').click();
  const reviewResponse=await reviewSend;
  assert.equal(reviewResponse.status(),200);
  const reviewRequest=reviewResponse.request().postDataJSON();
  const routedReviews=await application.evaluate(() => globalThis.fixture.requests.filter(row=>row.message.includes('#stage=review')));
  assert.equal(routedReviews.length,1);
  assert.equal(routedReviews[0].scene_id,resultScene);
  assert.equal(reviewRequest.message,reviewText);
  assert(reviewRequest.scene_meta.guide.includes(`task.get id=${itemIds[1]}`));
  assert(reviewRequest.scene_meta.guide.includes('delivery.get'));
  assert(reviewRequest.scene_meta.guide.includes('只做评估'));
  assert(!reviewRequest.scene_meta.guide.includes('run.start'));
  await chooseScene(original);
  await page.waitForFunction(id=>window.fixtureApp.snapshot.chatScene.scene_id===id,original);
  const viewHref=`beings://work/${itemIds[0]}#read`;
  await page.evaluate(href=>window.fixtureApp.post({type:'beings:work-view',href,
    revision:new URL(window.fixtureApp.chatSource).searchParams.get('revision')}),viewHref);
  await compose.fill('右侧这个任务进度如何？');
  const viewRequest=page.waitForRequest(request=>request.url().endsWith('/api/chat/stream')&&request.postData()?.includes('右侧这个任务进度如何'));
  await chat.locator('#send-btn').click();
  assert((await viewRequest).postDataJSON().scene_meta.guide.includes(`portal_work task.get id=${itemIds[0]}`));
  await chat.locator('.message.being').filter({hasText:'回复：右侧这个任务进度如何'}).last().waitFor();
  await compose.fill('/work 帮我做产品官网');
  await chat.locator('#send-btn').click();
  const proposal=chat.getByRole('region',{name:'Being 工作计划'}).last();
  assert.equal(await proposal.locator('dialog[open]').count(),0);
  await proposal.getByRole('button',{name:'编辑目标',exact:true}).click();
  await proposal.getByRole('button',{name:/单页/}).click();
  await proposal.getByRole('button',{name:'完成范围选择'}).click();
  await proposal.getByLabel('纳入任务 3 制作下载页').uncheck();
  await proposal.getByRole('button',{name:'返回简要',exact:true}).click();
  // Let the virtual list measure the collapsed card before the next click can
  // scroll it into view. The reader must still be looking at this proposal.
  assert(await proposal.evaluate(async card => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const viewport = document.querySelector('#messages').getBoundingClientRect();
    const bounds = card.getBoundingClientRect();
    return card.isConnected && bounds.bottom > viewport.top && bounds.top < viewport.bottom;
  }), 'Collapsing a goal draft must keep the proposal in view');
  const [progressResponse] = await Promise.all([
    page.waitForResponse(r=>r.url().endsWith('/api/work/progress')&&r.request().headers()['x-work-scene']===original&&r.status()===200),
    proposal.getByRole('button',{name:'创建目标',exact:true}).click(),
  ]);
  const planReceipt=chat.getByRole('region',{name:'已提交的方案'}).filter({hasText:'产品官网交付'});
  await planReceipt.getByRole('status').filter({hasText:'已发给 Being'}).waitFor();
  assert(await planReceipt.getByRole('region',{name:'范围选择'}).isHidden());
  assert.equal(await planReceipt.getByRole('button').count(),1);
  await planReceipt.getByRole('button',{name:'编辑原草案'}).click();
  assert(await proposal.getByRole('button',{name:'返回提交记录',exact:true}).isVisible());
  assert(!(await proposal.getByLabel('纳入任务 3 制作下载页').isChecked()));
  assert(Array.isArray((await progressResponse.json()).records));
  const split=chat.getByRole('region',{name:'方案确认记录'});
  const dock=chat.getByRole('complementary',{name:'正在跟进的任务'});
  const toggle=dock.getByRole('button',{name:/^任务进度，/});
  const detail=dock.getByRole('dialog',{name:'任务进度详情'});
  await dock.getByRole('button',{name:'任务进度，2 项待办'}).waitFor();
  assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  assert(await detail.isHidden());
  assert(await dock.evaluate(el=>{
    const hint=el.getBoundingClientRect();
    const messages=document.querySelector('#messages').getBoundingClientRect();
    const app=el.closest('#app').getBoundingClientRect();
    return Math.abs(messages.top-app.top)<1 && hint.top>=messages.top && hint.bottom<=messages.bottom &&
      hint.left>messages.left+messages.width/2 && messages.right-hint.right>=0 && messages.right-hint.right<24;
  }));
  await toggle.focus();
  await toggle.press('Enter');
  await detail.waitFor();
  await page.keyboard.press('Escape');
  await detail.waitFor({state:'hidden'});
  assert(await toggle.evaluate(el=>el===document.activeElement));
  const frame=page.locator('#chat-frame');
  const frameWidth=await frame.evaluate(el=>el.style.width);
  await frame.evaluate(el=>{el.style.width='320px';});
  await toggle.click();
  await detail.waitFor();
  assert(await detail.evaluate(el=>{
    const bounds=el.getBoundingClientRect();
    const trigger=el.previousElementSibling.getBoundingClientRect();
    const panel=document.querySelector('#chat-frame').getBoundingClientRect();
    return panel.width===320 && bounds.left>=panel.left && bounds.right<=panel.right && bounds.top>=trigger.bottom &&
      bounds.bottom<=innerHeight && el.scrollWidth<=el.clientWidth;
  }));
  await page.keyboard.press('Escape');
  await detail.waitFor({state:'hidden'});
  await frame.evaluate((el,width)=>{el.style.width=width;},frameWidth);
  const splitDisclosure = split.locator('summary').filter({hasText:'查看方案详情与选择'});
  await splitDisclosure.press('Enter');
  const splitRequirements = split.locator('details[open]');
  await splitRequirements.getByText('已选：单页',{exact:false}).waitFor();
  assert.match(await splitRequirements.innerText(),/未纳入的任务[\s\S]*制作下载页/);
  const linkedTargets = split.getByRole('list',{name:'关联目标和任务'});
  await split.getByRole('button',{name:'打开目标 产品官网可预览'}).waitFor();
  const projectSummary = split.locator('details:has(> ul[aria-label="关联目标和任务"]) > summary').filter({hasText:'产品官网'});
  await projectSummary.waitFor();
  if (!await projectSummary.evaluate(summary => summary.parentElement.open)) await projectSummary.press('Enter');
  for (const title of ['制作首页','检查布局'])
    await linkedTargets.getByRole('button',{name:new RegExp('^' + title)}).waitFor();
  await application.evaluate(async (_,scene)=>{
    const {work,splitTask}=globalThis.fixture;
    await work.context('update '+JSON.stringify({...splitTask,item_id:splitTask.id,stage:'blocked'}),undefined,scene);
  },original);
  await dock.getByRole('button',{name:'任务进度，1 项等你处理'}).click();
  await dock.getByRole('button',{name:'在事项中打开「检查布局」'}).waitFor();
  await dock.getByRole('status').filter({hasText:'已阻塞'}).waitFor();
  const ids=await application.evaluate(()=>({split:globalThis.fixture.splitTask.id,home:globalThis.fixture.homeTask.id}));
  const topology=await page.evaluate(async ({split,home})=>{
    const response=await fetch(`beings://desktop/api/work/items/${split}`,{headers:{'X-Being-Endpoint':'https://fixture.test/being'}});
    const item=await response.json();
    return {correct:item.wakeup.itemId===home,rule:item.wakeup.kind,status:item.wakeup.status};
  },ids);
  assert.deepEqual(topology,{correct:true,rule:'task_done',status:'paused'});
  const card = await dock.elementHandle();
  const receipt=chat.locator('.message.being').filter({hasText:'已创建 制作首页'}).last();
  await receipt.waitFor();
  await linkedTargets.getByText('状态记录',{exact:true}).first().waitFor();
  assert.equal(await chat.getByRole('region',{name:'编排动态'}).count(),0);
  await split.getByText('查看方案详情与选择').click();
  await mkdir('test-results/work',{recursive:true});
  await split.screenshot({path:'test-results/work/website-chat-live-split.png'});
  await toggle.click();
  await detail.getByRole('status').filter({hasText:'已阻塞'}).waitFor();
  await detail.screenshot({path:'test-results/work/website-chat-activity.png'});
  await compose.fill('保留我的下一条草稿');
  const layoutLink=receipt.locator('[data-work-task]').filter({hasText:'检查布局'});
  await compose.click();
  await detail.waitFor({state:'hidden'});
  const setDispatch = state => application.evaluate(async (_, state) => {
    const {work,homeTask} = globalThis.fixture;
    const endpoint = 'https://fixture.test/being';
    const key = endpoint + ':' + homeTask.id;
    // A restart loses the live owner while the persisted dispatch still says "starting".
    if (state === 'starting') work.state.startingItems.set(key, { id: 'check-launch', answersLocked: true });
    else work.state.startingItems.delete(key);
    await work.state.items.update(endpoint, data => {
      const item=data.items.find(row=>row.id===homeTask.id);
      item.launches=state ? [{id:'check-launch',sceneId:item.sourceSceneId,status:'starting'}] : [];
    });
  }, state);
  await setDispatch('starting');
  await receipt.locator('[data-work-task]').filter({hasText:'制作首页'}).first().click();
  const launching = chat.getByRole('dialog',{name:'任务小窗'});
  await launching.getByText('正在启动',{exact:true}).waitFor();
  assert.equal(await launching.getByRole('button',{name:'开始执行'}).count(),0);
  await setDispatch('restarted');
  await launching.getByText('派发待核对',{exact:true}).waitFor();
  await launching.getByRole('button',{name:'核对原派发'}).waitFor();
  assert.equal(await launching.getByRole('button',{name:'开始执行'}).count(),0);
  await launching.screenshot({path:'test-results/work/dispatch-unconfirmed.png'});
  await launching.getByRole('button',{name:'关闭任务小窗'}).click();
  await setDispatch(null);
  const question = await application.evaluate(async (_,scene) => {
    const {work,homeTask} = globalThis.fixture;
    return JSON.parse(await work.context('ask '+JSON.stringify({item_id:homeTask.id,
      prompt:'首页先展示哪个案例？',options:['滨江剧院','山谷图书馆']}),undefined,scene));
  },original);
  const questionToggle = dock.getByRole('button',{name:'任务进度，2 项等你处理'});
  await questionToggle.click();
  await detail.getByText(question.prompt,{exact:true}).waitFor();
  await detail.getByRole('button',{name:'答复问题'}).click();
  const questionPreview = chat.getByRole('dialog',{name:'任务小窗'});
  const questionCard = questionPreview.getByRole('region',{name:question.prompt});
  const homeItemId = await application.evaluate(() => globalThis.fixture.homeTask.id);
  const questionResponse = () => page.waitForResponse(response =>
    response.url() === 'beings://desktop/api/work/items/'+homeItemId+'/questions' && response.request().method() === 'POST');
  assert(await questionCard.getByRole('button',{name:'提交答复'}).isDisabled());
  const deferral = questionResponse();
  await questionCard.getByRole('button',{name:'暂缓'}).click();
  const deferred = await deferral;
  assert.equal(deferred.status(),200);
  assert.equal((await deferred.json()).status,'deferred');
  await questionCard.getByRole('button',{name:'继续处理'}).click();
  await questionCard.getByRole('button',{name:'滨江剧院'}).click();
  await questionCard.getByLabel('你的答复').focus();
  assert.equal(await questionCard.getByLabel('你的答复').inputValue(),'滨江剧院');
  await questionCard.getByLabel('你的答复').fill('滨江剧院，先放夜景图');
  await frame.evaluate(el=>{el.style.width='320px';});
  assert(await questionCard.evaluate(el => el.scrollWidth <= el.clientWidth));
  await questionPreview.screenshot({path:'test-results/work/website-chat-question-narrow.png'});
  await frame.evaluate((el,width)=>{el.style.width=width;},frameWidth);
  const answered = questionResponse();
  await questionCard.getByLabel('你的答复').press('Enter');
  const answer = await answered;
  assert.equal(answer.status(),200);
  assert.deepEqual(answer.request().postDataJSON(),{id:question.id,action:'answer',answer:'滨江剧院，先放夜景图'});
  await questionCard.getByText('已答复 · 滨江剧院，先放夜景图').waitFor();
  await questionPreview.getByRole('button',{name:'关闭任务小窗'}).click();
  assert.equal(await compose.innerText(),'保留我的下一条草稿');
  await toggle.click();
  await detail.locator('summary[aria-label="更多操作"]').click();
  await dock.getByRole('button',{name:'补充目标'}).click();
  const goalPreview=chat.getByRole('dialog',{name:'目标小窗'});
  await goalPreview.getByLabel('给 Being 的补充').waitFor();
  await goalPreview.getByRole('button',{name:'关闭目标小窗'}).click();
  await toggle.click();
  await detail.getByRole('region',{name:'需要你处理'}).getByRole('button',{name:'处理任务'}).click();
  const peek=chat.getByRole('dialog',{name:'任务小窗'});
  const checkId=await application.evaluate(()=>globalThis.fixture.splitTask.id);
  await peek.getByRole('button',{name:'查看前置任务'}).waitFor();
  assert.equal(await peek.getByRole('button',{name:'开始执行'}).count(),0);
  const diagnosis=page.waitForRequest(request=>request.url().endsWith('/api/chat/stream') && request.postData()?.includes('排查阻塞'));
  await peek.getByRole('button',{name:'让 Being 排查阻塞',exact:true}).click();
  const diagnosisMessage = (await diagnosis).postDataJSON().message;
  assert(diagnosisMessage.includes(checkId+'#continue'));
  assert(diagnosisMessage.includes('> 等待「制作首页」验收完成。'));
  await peek.waitFor({state:'hidden'});
  assert.equal(await compose.innerText(),'保留我的下一条草稿');
  await layoutLink.click();
  await peek.getByRole('button',{name:'查看前置任务'}).waitFor();
  const networkProgress=await page.evaluate(async scene=>{
    const response=await fetch('beings://desktop/api/work/progress',{headers:{'X-Being-Endpoint':'https://fixture.test/being','X-Work-Scene':scene}});
    return {status:response.status,body:await response.json()};
  },original);
  assert.equal(networkProgress.status,200);
  assert.equal(networkProgress.body.targets.find(task=>task.id===checkId).stage,'blocked');
  await application.evaluate(async (_,scene)=>{
    const {work,splitTask}=globalThis.fixture;
    await work.state.items.update('https://fixture.test/being',data=>{
      const item=data.items.find(row=>row.id===splitTask.id);
      const worker={id:'layout:result',taskId:'sub_layout',sceneId:scene,workItemId:item.id,executor:'internal',
        status:'done',at:Date.now(),title:'布局检查',summary:'手机端和桌面端均可预览，等待验收。',files:[],planVersion:1,deliveryVersion:1};
      const reviewer={...worker,id:'layout:review',taskId:'sub_review',at:worker.at+1,
        title:'自动审核',summary:'请用户核对移动端截图。',deliveryVersion:undefined};
      data.results.push(worker,reviewer);
      item.runIds = [worker.taskId, reviewer.taskId];
      item.executions=[worker,reviewer].map(({id,taskId,at,executor,status,planVersion,deliveryVersion})=>({
        resultId:id,taskId,at,executor,status,planVersion,deliveryVersion,
      }));
      item.executions[0].reviews=[{index:0,verdict:'unverified',evidence:'等待移动端截图。'}];
      item.workflow={workerTaskId:worker.taskId,reviewTaskId:reviewer.taskId,sceneId:scene,callback:{delivered:true}};
    });
    await work.context('update '+JSON.stringify({...splitTask,item_id:splitTask.id,stage:'review'}),undefined,scene);
  },original);
  await peek.getByRole('button',{name:'打开交付与验收'}).waitFor();
  assert.equal(await peek.getByRole('button',{name:'核对交付'}).count(),0);
  await peek.getByText('手机端和桌面端均可预览，等待验收。').waitFor();
  const reviewCriteria = peek.getByText('验收标准',{exact:true});
  assert.equal(await reviewCriteria.locator('..').getAttribute('open'),null);
  await reviewCriteria.click();
  await peek.getByText('桌面和手机可预览',{exact:true}).waitFor();
  await reviewCriteria.click();
  await peek.getByText('1 项退回或未核实，可在事项中复核。').waitFor();
  assert(await peek.getByRole('button',{name:'验收通过',exact:true}).isDisabled());
  const verdict = await page.evaluate(async id=>{
    const response=await fetch('beings://desktop/api/work/items/'+id+'/criteria',{
      method:'POST',headers:{'X-Being-Endpoint':'https://fixture.test/being','Content-Type':'application/json'},
      body:JSON.stringify({resultId:'layout:result',planVersion:1,index:0,verdict:'pass',evidence:'核对了手机预览。'}),
    });
    return response.status;
  },checkId);
  assert.equal(verdict,200);
  await peek.getByRole('button',{name:'验收通过',exact:true,disabled:false}).waitFor();
  const beingProgress=await application.evaluate(async (_,scene)=>JSON.parse(await globalThis.fixture.work.context('progress',undefined,scene)),original);
  assert.equal(beingProgress.targets.find(task=>task.id===checkId).result.id,'layout:result');
  const obsolete=await page.evaluate(async id=>{
    const url='beings://desktop/api/work/items/'+id;
    const headers={'X-Being-Endpoint':'https://fixture.test/being','Content-Type':'application/json'};
    const item=await (await fetch(url,{headers})).json();
    const res=await fetch(url,{method:'PATCH',headers,body:JSON.stringify({...item,stage:'done',expectedStage:'review',expectedResultId:'obsolete'})});
    return {status:res.status,body:await res.text()};
  },checkId);
  assert.equal(obsolete.status,409); assert.match(obsolete.body,/交付结果已变化/);
  const staleAcceptance=await page.evaluate(async id=>{
    const response=await fetch(`beings://desktop/api/work/items/${id}/acceptance`,{
      method:'POST',headers:{'X-Being-Endpoint':'https://fixture.test/being','Content-Type':'application/json'},
      body:JSON.stringify({resultId:'obsolete',expectedVersion:1}),
    });
    return {status:response.status,contentType:response.headers.get('Content-Type'),body:await response.json()};
  },checkId);
  assert.equal(staleAcceptance.status,409);
  assert.match(staleAcceptance.contentType,/application\/json/);
  assert.deepEqual(staleAcceptance.body,{error:'交付结果已变化，请查看最新结果再验收。'});
  await peek.getByText('产品官网 / 制作首页').waitFor();
  await peek.screenshot({path:'test-results/work/website-chat-task-window.png'});
  await peek.getByLabel('给 Being 的补充').fill('把移动端检查结果补到原任务');
  const followup=page.waitForRequest(request=>request.url().endsWith('/api/chat/stream')&&request.postData()?.includes('把移动端检查结果补到原任务'));
  await peek.getByRole('button',{name:'发给 Being'}).click();
  assert((await followup).postDataJSON().message.includes(checkId+'#continue'));
  await peek.waitFor({state:'hidden'});
  assert((await compose.innerText()).includes('保留我的下一条草稿'));
  const updated=await page.evaluate(async id=>{
    const response=await fetch(`beings://desktop/api/work/items/${id}`,{headers:{'X-Being-Endpoint':'https://fixture.test/being'}});
    return response.json();
  },checkId);
  assert(updated.notes.some(note=>note.text==='补充移动端检查结果'));
  await dock.getByRole('button',{name:'任务进度，1 项等你处理'}).click();
  await dock.getByRole('status').filter({hasText:'待验收'}).waitFor();
  assert(await dock.evaluate((el,original)=>el===original,card));
  await dock.getByRole('button',{name:'审核交付'}).click();
  // Virtualized rows and index ticks can change on reflow. Check actual sends.
  const beforeAcceptance=await application.evaluate(() => globalThis.fixture.requests.length);
  const accept=page.waitForResponse(response=>response.request().method()==='POST' && response.url()===`beings://desktop/api/work/items/${checkId}/acceptance`);
  await peek.getByRole('button',{name:'验收通过',exact:true}).click();
  const acknowledgement=await accept;
  assert.equal(acknowledgement.status(),200);
  assert.deepEqual(acknowledgement.request().postDataJSON(),{resultId:'layout:result',expectedVersion:1});
  assert.equal((await acknowledgement.json()).stage,'done');
  await peek.waitFor({state:'hidden'});
  assert.equal(await application.evaluate(() => globalThis.fixture.requests.length),beforeAcceptance);
  assert((await compose.innerText()).includes('保留我的下一条草稿'));
  await dock.getByRole('button',{name:'任务进度，1 项待办'}).click();
  await detail.getByText('1/2 已完成',{exact:true}).waitFor();
  await detail.getByRole('region',{name:'任务',exact:true}).getByRole('button',{name:'在事项中打开「检查布局」'}).waitFor();
  await toggle.click();
  await layoutLink.click();
  await peek.getByRole('button',{name:'在事项中打开'}).click();
  await page.waitForFunction(id=>window.fixtureApp.work.itemId===id && window.fixtureApp.view==='work',checkId);
  await page.evaluate(()=>window.fixtureApp.closePlace());
  await receipt.scrollIntoViewIfNeeded();
  await page.emulateMedia({reducedMotion:'no-preference'});
  // Capture the actual Web Animation coordinates from the task bubble.
  await receipt.evaluate(() => {
    const animate=Element.prototype.animate;
    Element.prototype.animate=function(frames,options){
      const transform=Array.isArray(frames) ? frames[0]?.transform : frames.transform?.[0];
      if(transform && this.getAttribute('aria-label')==='正在跟进的任务') {window.dockFlight=transform;window.dockFlights=(window.dockFlights||0)+1;}
      return animate.call(this,frames,options);
    };
  });
  const homeId=await application.evaluate(async (_,scene)=>{
    const {work,homeTask}=globalThis.fixture;
    const run=JSON.parse(await work.context('run '+JSON.stringify({item_id:homeTask.id}),undefined,scene));
    if(run.task_id!=='sub_dock_0') throw Error(JSON.stringify(run));
    return homeTask.id;
  },original);
  await dock.getByRole('button',{name:'任务进度，1 项进行中'}).waitFor();
  assert.match(await dock.evaluate(()=>window.dockFlight || ''),/translate\(.+px, .+px\) scale\(0\.7\)/);
  await dock.screenshot({path:'test-results/work/website-chat-run-dock.png'});
  await page.screenshot({path:'test-results/work/website-chat-run-context.png'});
  await toggle.click();
  await detail.getByRole('status').filter({hasText:'进行中'}).waitFor();
  await detail.getByText('1/2 已完成',{exact:true}).waitFor();
  await page.emulateMedia({reducedMotion:'reduce'});
  await application.evaluate(async (_,{scene,otherDirectory})=>{
    const {work}=globalThis.fixture;
    const {project}=JSON.parse(await work.context('add-project '+JSON.stringify({directory:otherDirectory}),undefined,scene));
    const extra=JSON.parse(await work.context('create '+JSON.stringify({title:'验证官网导航',executor:'internal',projectId:project.id}),undefined,scene));
    await work.context('run '+JSON.stringify({item_id:extra.id}),undefined,scene);
  },{scene:original,otherDirectory:directory});
  await detail.getByText('任务进展',{exact:true}).waitFor();
  await dock.getByRole('button',{name:'在事项中打开「制作首页」'}).waitFor();
  assert.equal(await dock.getByRole('button',{name:/切换任务/}).count(),0);
  assert.equal(await dock.evaluate(()=>window.dockFlights),1);
  const extraTask=await application.evaluate(async ()=>{
    const {work,homeTask}=globalThis.fixture;
    return JSON.parse(await work.context('create '+JSON.stringify({title:'补写交付说明',projectId:homeTask.projectId})));
  });
  await detail.getByText('1/3 已完成',{exact:true}).waitFor();
  await dock.getByRole('button',{name:/补写交付说明/}).waitFor();
  assert.equal(await dock.getByRole('button',{name:/验证官网导航/}).count(),0);
  await application.evaluate(async (_,item)=>{
    await globalThis.fixture.work.context('update '+JSON.stringify({...item,item_id:item.id,stage:'blocked'}));
  },extraTask);
  await dock.getByRole('button',{name:'任务进度，1 项等你处理'}).waitFor();
  await detail.getByRole('region',{name:'需要你处理'}).getByRole('button',{name:'在事项中打开「补写交付说明」'}).waitFor();
  await assert.rejects(application.evaluate(async (_,scene)=>{
    const {work,homeTask}=globalThis.fixture;
    await work.context('update '+JSON.stringify({...homeTask,item_id:homeTask.id,stage:'review'}),undefined,scene);
  },original),/请等派发或执行回执/);
  await application.evaluate(async (_,item)=>{
    await globalThis.fixture.work.context('update '+JSON.stringify({...item,item_id:item.id,stage:'review'}));
  },extraTask);
  await detail.getByText('暂无可审核交付').waitFor();
  await application.evaluate(async ()=>{
    const {work}=globalThis.fixture;
    const task=(await work.readTasks()).tasks.find(row=>row.id==='sub_dock_0');
    task.status='done';
    task.endedAt=Date.now();
    work.readDetails=async (_,ids)=>ids.includes(task.id)
      ? [{taskId:task.id,steps:[{kind:'message',at:task.endedAt,output:'已完成首页。'}]}] : [];
    await work.collectResults();
  });
  await application.evaluate(async (_,item)=>{
    await globalThis.fixture.work.context('update '+JSON.stringify({...item,item_id:item.id,stage:'todo'}));
  },extraTask);
  await dock.getByRole('button',{name:'在事项中打开「制作首页」'}).waitFor();
  await dock.getByRole('status').filter({hasText:'待验收'}).waitFor();
  await application.evaluate(async (_,scene)=>{
    const {work,homeTask}=globalThis.fixture;
    const fields={title:'废弃的首页方案',projectId:homeTask.projectId};
    const item=JSON.parse(await work.context('create '+JSON.stringify(fields),undefined,scene));
    await work.context('update '+JSON.stringify({...homeTask,...fields,item_id:item.id,stage:'cancelled'}),undefined,scene);
  },original);
  await detail.getByRole('button',{name:'在事项中打开「废弃的首页方案」'}).waitFor();
  await detail.getByText('1/3 已完成',{exact:true}).waitFor();
  await dock.getByRole('button',{name:'在事项中打开「制作首页」'}).click();
  await page.waitForFunction(id=>window.fixtureApp.work.itemId===id && window.fixtureApp.view==='work',homeId);
  await toggle.click();
  await detail.locator('summary[aria-label="更多操作"]').click();
  await detail.getByRole('button',{name:'隐藏本次进度',exact:true}).click();
  await dock.waitFor({state:'hidden'});
  await page.evaluate(()=>window.fixtureApp.closePlace());
  await Promise.all([
    page.waitForResponse(async r=>r.url().endsWith('/api/work/progress') &&
      (await r.json()).targets.some(t=>t.id===homeId && t.stage==='blocked')),
    application.evaluate(async (_,scene)=>{
      const {work,homeTask}=globalThis.fixture;
      await work.context('update '+JSON.stringify({...homeTask,item_id:homeTask.id,stage:'blocked'}),undefined,scene);
    },original),
  ]);
  await layoutLink.click();
  await peek.waitFor();
  await peek.getByRole('button',{name:'关闭任务小窗'}).click();
  assert.equal(await dock.count(),0);
  await chooseScene(resultScene);
  await page.waitForFunction(id=>window.fixtureApp.snapshot.chatScene.scene_id===id,resultScene);
  const restored=page.waitForResponse(r=>r.url().endsWith('/api/work/progress') && r.request().headers()['x-work-scene']===original);
  await chooseScene(original);
  await restored;
  await split.getByText('查看方案详情与选择').waitFor();
  assert.equal(await dock.count(),0);
  const submitted = planReceipt;
  const messageCount = await application.evaluate(() => globalThis.fixture.requests.length);
  await submitted.getByRole('button',{name:'编辑原草案'}).click();
  const reopened = chat.getByRole('region',{name:'Being 工作计划'}).filter({has:page.getByRole('button',{name:'返回提交记录'})});
  const goalName = reopened.getByLabel('目标名称');
  assert.equal(await goalName.inputValue(),'产品官网交付');
  await goalName.fill('可预览的产品官网');
  await reopened.getByRole('button',{name:'返回提交记录'}).click();
  await submitted.getByRole('heading',{name:'产品官网交付'}).waitFor();
  assert.equal(await application.evaluate(() => globalThis.fixture.requests.length),messageCount);
  await submitted.getByRole('button',{name:'编辑原草案'}).click();
  assert.equal(await goalName.inputValue(),'可预览的产品官网');
  await reopened.getByRole('button',{name:'返回提交记录'}).click();
  await compose.fill('/work 整理访谈纪要');
  await chat.locator('#send-btn').click();
  const interview=chat.getByRole('region',{name:'Being 工作计划'}).last();
  await interview.getByRole('heading',{name:'整理访谈纪要'}).waitFor();
  assert.equal(await page.evaluate(()=>window.fixtureApp.view),'chat');
  assert.equal(await interview.getByRole('region',{name:'初始任务'}).count(),0);
  await interview.getByRole('button',{name:'编辑任务'}).click();
  await interview.getByLabel('计划标题').fill('访谈摘要');
  await interview.getByLabel('预期结果').fill('输出访谈摘要与出处');
  await interview.getByRole('button',{name:'完成编辑'}).click();
  await interview.locator('summary').filter({hasText:'补充要求'}).click();
  await interview.getByLabel('执行约束与补充说明').fill('仅使用已授权的访谈原文');
  const createInterview=page.waitForRequest(request=>request.url().endsWith('/api/chat/stream')&&request.postData()?.includes('请按此创建：访谈摘要'));
  await interview.getByRole('button',{name:'创建任务',exact:true}).click();
  const interviewRequest=(await createInterview).postDataJSON().message;
  assert.match(interviewRequest,/输出访谈摘要与出处/);
  assert.match(interviewRequest,/仅使用已授权的访谈原文/);
  assert.match(interviewRequest,/【任务交付】/);
  assert(!interviewRequest.split('[客户端斜杠功能上下文]')[0].includes('【纳入的任务】'));
  assert.match(interviewRequest,/引文可追溯（必选，人工确认）/);
  await chat.getByRole('region',{name:'任务确认记录'}).getByRole('heading',{name:'访谈摘要'}).waitFor();
  await dock.getByRole('button',{name:'任务进度，1 项待办'}).waitFor();
  await chat.getByRole('region',{name:'已提交的方案'}).filter({hasText:'访谈摘要'}).getByRole('status').filter({hasText:'已发给 Being'}).waitFor();
  await compose.fill('/work 给产品官网做首页预览');
  await chat.locator('#send-btn').click();
  const quick=chat.getByRole('region',{name:'Being 工作计划'}).filter({hasText:'一个可浏览的首页'});
  await quick.getByRole('heading',{name:'产品首页预览'}).waitFor();
  assert.equal(await quick.getByRole('button',{name:'依赖关系'}).count(),0);
  const direct=page.waitForRequest(r=>r.url().endsWith('/api/chat/stream')&&r.postData()?.includes('请按此创建：产品首页预览'));
  await quick.getByRole('button',{name:'创建任务',exact:true}).click();
  assert.match((await direct).postDataJSON().message,/页面范围[\s\S]*已跳过/);
  await chat.getByRole('region',{name:'任务确认记录'}).getByRole('heading',{name:'产品首页预览'}).waitFor();
  await dock.getByRole('button',{name:'任务进度，1 项待办'}).waitFor();
  const singleTargets=await application.evaluate(async (_,scene)=>JSON.parse(await globalThis.fixture.work.context('progress',undefined,scene)).records.find(r=>r.title==='产品首页预览').targets,original);
  assert.equal(singleTargets.length,1);
  assert.match(singleTargets[0].id,/^work_/);
  await compose.fill('/work 规划网站发布目标');
  await chat.locator('#send-btn').click();
  const partial=chat.getByRole('region',{name:'Being 工作计划'}).filter({hasText:'网站发布'}).first();
  await partial.getByRole('button',{name:'编辑目标',exact:true}).waitFor();
  assert.equal(await partial.getByRole('textbox').count(),0);
  await partial.getByRole('button',{name:'让 Being 完善目标计划'}).click();
  const complete=chat.getByRole('region',{name:'Being 工作计划'}).filter({hasText:'准备站点'});
  await complete.getByRole('button',{name:'创建目标',exact:true}).waitFor();
  assert.equal(await dock.count(),0,'an earlier task must not cover a new goal plan');
  await complete.getByRole('button',{name:'编辑目标',exact:true}).click();
  await complete.getByRole('button',{name:'依赖关系'}).click();
  const canvas=complete.getByLabel('任务依赖图');
  await canvas.getByRole('button',{name:/等待任务 1.*发布站点/}).click();
  const stepEditor=complete.getByRole('form',{name:'编辑初始任务'});
  await stepEditor.getByLabel('任务名称').fill('发布并检查官网');
  await stepEditor.getByRole('button',{name:'保存'}).click();
  await canvas.getByRole('button',{name:/等待任务 1.*发布并检查官网/}).waitFor();
  await complete.screenshot({path:'test-results/work/website-chat-plan-canvas.png'});

  await chooseScene(createdId);
  await page.waitForFunction(id=>window.fixtureApp.snapshot.chatScene.scene_id===id,createdId);
  await chat.locator('#input').fill('并发重启状态测试');
  await chat.locator('#send-btn').click();
  await chat.locator('#send-btn[data-action="stop"]').waitFor();
  const queuedText = '请检查长消息在窄聊天栏中的预览效果。'.repeat(60);
  await compose.fill(queuedText);
  await compose.press('ControlOrMeta+Enter');
  await frame.evaluate(el => { el.style.width = '320px'; });
  await chat.getByRole('button', { name: /^预览第 1 条待发消息/ }).click();
  const queuedPreview = page.getByRole('dialog', { name: '待发消息预览' });
  await queuedPreview.waitFor();
  assert.equal(await queuedPreview.textContent(), queuedText);
  assert.ok(await queuedPreview.evaluate(el => {
    const panel = document.querySelector('#chat-frame').getBoundingClientRect();
    const rect = el.getBoundingClientRect();
    el.scrollTop = el.scrollHeight;
    return rect.left >= panel.left && rect.right <= panel.right &&
      rect.top >= panel.top && rect.bottom <= panel.bottom && el.scrollTop > 0;
  }), 'Long queued messages scroll inside the chat panel');
  await page.keyboard.press('Escape');
  await queuedPreview.waitFor({ state: 'detached' });
  await chat.getByRole('button', { name: /^取消排队/ }).click();
  await frame.evaluate((el, width) => { el.style.width = width; }, frameWidth);
  await picker.click();
  await sceneMenu.locator(`[data-scene-id="${createdId}"]`).getByText('思考中',{exact:true}).waitFor();
  await page.evaluate(id => {
    const scope = JSON.stringify(['', 'https://fixture.test/being', 'being']);
    localStorage.setItem('beings:chat-scene-status:' + JSON.stringify([scope,id]), 'thinking');
  },createdId);
  assert.deepEqual(errors,[]);
  await application.close();
  application = await electron.launch({ args: [path.join(directory,'main.cjs')], env: {...process.env} });
  const restarted = await application.firstWindow();
  await waitForChatReady(restarted);
  assert.equal(await restarted.locator('#chat-frame').getByText('· · ·', { exact: true }).count(), 0);
  await restarted.getByRole('button',{name:'查看历史对话'}).press('ArrowDown');
  const restoredHistory = restarted.getByRole('group',{name:'历史对话',exact:true});
  await restoredHistory.getByRole('button',{name:'旧方案讨论',exact:true}).waitFor();
  await restoredHistory.getByRole('button',{name:'发布讨论',exact:true}).waitFor();

  await application.evaluate((_, sceneId) => {
    globalThis.fixture.activeStream = { stream_id:'fixture-recovered', scene_id:sceneId, origin:'human', finished:false, events:[], next_seq:1 };
  },createdId);
  const currentExecution = restarted.waitForResponse(response => response.url() === 'beings://chat/api/stream/active' && response.status() === 200);
  await restarted.reload();
  await waitForChatReady(restarted);
  const execution = await (await currentExecution).json();
  assert.equal(execution.scene_id,createdId);
  assert.equal(execution.finished,false);
  await restarted.getByRole('button',{name:'查看历史对话'}).press('ArrowDown');
  const activeChoice = restoredHistory.locator(`[data-scene-id="${createdId}"]`);
  await activeChoice.getByText('思考中',{exact:true}).waitFor();
  assert.equal(await activeChoice.getAttribute('aria-current'),null);
  await application.evaluate(() => { globalThis.fixture.activeStream = undefined; });
  await restoredHistory.getByRole('button',{name:'发布讨论',exact:true}).waitFor();
  await restarted.getByRole('group',{name:'对话列表',exact:true}).screenshot({path:'test-results/work/chat-scene-status-restart.png'});
  // The upstream no longer returns this row. Only an explicit import from the
  // pre-account IndexedDB can make it visible to a linked desktop account.
  await restoredHistory.getByRole('button',{name:'旧方案讨论',exact:true}).click();
  const linkedChat = restarted.locator('#chat-frame');
  const legacyRow = linkedChat.getByText('升级前的旧消息', { exact: true });
  await legacyRow.waitFor();
  await application.evaluate(() => { globalThis.fixture.history.length = 0; });
  const linkAccount = async accountId => {
    const visibleSearch = await restarted.evaluate(accountId => {
      const app = window.fixtureApp;
      app.updateHome({ desktopAccess: 'linked', accountId });
      return [app.searchOpen, app.search, app.searchEntries.length];
    }, accountId);
    assert.deepEqual(visibleSearch, [false, '', 0], 'Clear the old search before the new chat loads');
    await restarted.waitForFunction(account => {
      const app=window.fixtureApp;
      return !app.chatLoading && new URL(app.chatSource).searchParams.get('chat_cache_scope')?.startsWith('loom:' + account + ':');
    },accountId);
    await waitForChatReady(restarted);
  };
  await linkAccount('alice');
  const offer = linkedChat.getByRole('button', { name: '导入旧聊天记录', exact: true });
  const confirm = linkedChat.getByRole('dialog', { name: '导入旧聊天记录' });
  await offer.click();
  await confirm.getByRole('button', { name: '取消', exact: true }).click();
  await confirm.waitFor({ state: 'hidden' });
  assert.equal(await legacyRow.count(), 0);
  await offer.click();
  await confirm.screenshot({ path: 'test-results/history-import-confirmation.png' });
  await confirm.getByRole('button', { name: '确认归属并导入' }).click();
  await legacyRow.waitFor();
  await offer.waitFor({ state: 'hidden' });
  const searchImported = async () => {
    await restarted.evaluate(() => window.fixtureApp.openSearch());
    await restarted.locator('#chat-search-input').fill('升级前的旧消息');
  };
  await searchImported();
  const match = restarted.locator('#chat-search-results').getByText('升级前的旧消息', { exact: true });
  await match.waitFor();
  assert.equal(await match.count(), 1);
  await linkAccount('bob');
  assert.equal(await legacyRow.count(), 0);
  assert.equal(await offer.count(), 0);
  await searchImported();
  await restarted.getByText('没有匹配的对话内容', { exact: true }).waitFor();
  assert.equal(await match.count(), 0);
  await linkAccount('alice');
  await legacyRow.waitFor();
  assert.equal(await legacyRow.count(), 1);
  assert.equal(await offer.count(), 0);
  console.log('PASS: cancel and confirm legacy import, isolate messages and search on account switch, and restore the owner without a second import.');
  console.log('PASS: chat history and scene statuses across restart, website plan choices, live Work activity, review results, task preview, follow-up on the original task and Work navigation');
} finally { await application?.close(); await rm(directory,{recursive:true,force:true}); }

async function checkSendRetry(page, restart) {
  for (const [mode, hint, status, outcome] of [
    ['restart', '429', 429, 'retry'],
    ['reject', '429', 429, 'retry'],
    ['refused', '连接被拒绝', 502, 'retry'],
    ['reset', '连接被重置', 502, 'delayed'],
    ['server', 'HTTP 503', 503, 'delayed'],
    ['unreceived', 'HTTP 503', 503, 'manual'],
    ['timeout', '发送请求超时', 504, 'delayed'],
    ['normal', '', 200, 'normal'],
  ]) {
    const retry = outcome === 'retry';
    const delayed = outcome === 'delayed';
    const text = '请确认明天的安排 ' + mode;
    const bubble = () => page.locator('#messages .message.user').filter({hasText:text});
    const action = () => bubble().getByRole('button', {name:retry ? '重试' : '重新核对', exact:true});
    const counts = () => application.evaluate((_, text) => {
      const {requests, history, delayed} = globalThis.fixture;
      return [
        requests.filter(r => r.message === text).length,
        history.filter(r => r.role === 'user' && r.content === text).length + Number(delayed?.content === text),
      ];
    }, text);
    const inspectFailure = async () => {
      await action().waitFor();
      assert.equal(await bubble().count(), 1);
      assert.equal(await action().isEnabled(), true);
      const status = bubble().locator('.chat-status-copy');
      await status.waitFor();
      const detail = await status.innerText();
      assert.ok(detail.includes(hint), detail);
      assert.equal(await bubble().locator('.chat-error-indicator [role="alert"]').innerText(), detail);
    };
    // A 503 can occur either side of admission. Delay publishing the receipt
    // independently of the response, counting accepted requests immediately.
    if (mode !== 'normal') await application.evaluate((_, { mode, delayed, status }) => {
      const f = globalThis.fixture;
      f.nextPost = () => {
        if (delayed) {
          const {scene_id, scene_meta, message} = f.requests.at(-1);
          f.delayed = {role:'user', scene_id, content:message, scene_meta:{client_ref:scene_meta.client_ref}};
        }
        if (mode === 'refused') throw new Error('net::ERR_CONNECTION_REFUSED');
        if (mode === 'reset') throw new Error('net::ERR_CONNECTION_RESET');
        if (mode === 'timeout') throw new DOMException('expired', 'TimeoutError');
        return new Response(null, {status});
      };
    }, { mode, delayed, status });
    const sent = page.waitForResponse(r => r.url().endsWith('/api/chat/stream'));
    await page.locator('#input').fill(text);
    await page.locator('#send-btn').click();
    assert.equal((await sent).status(), status);
    if (mode !== 'normal') {
      await inspectFailure();
      assert.deepEqual(await counts(), [1, Number(delayed)]);
      const ref = await application.evaluate(() => globalThis.fixture.requests.at(-1).scene_meta.client_ref);
      assert.match(ref, /^send_/);
      if (mode === 'restart') {
        page = await restart();
        page.setDefaultTimeout(15000);
        await inspectFailure();
        // A fresh fixture has no server-side requests from the previous process.
        assert.deepEqual(await counts(), [0, 0]);
      } else if (!retry) {
        await page.reload();
        await waitForChatReady(page);
        if (mode === 'unreceived') await page.locator('#chat-frame').evaluate(frame => { frame.style.width = '320px'; });
        await inspectFailure();
        assert.equal(await bubble().getByRole('button', {name:'重试', exact:true}).count(), 0);
      }
      await page.locator('#input').fill('保留下一条草稿');
      if (mode === 'restart' || mode === 'reset') {
        await page.locator('#file-input').setInputFiles('resources/branding/notification-black@2x.png');
        await page.locator('#pending-files .pending-file-preview').waitFor();
      }
      // Stall the history read so the pending state is observable before release.
      await application.evaluate(() => {
        const gate = Promise.withResolvers();
        globalThis.fixture.hold = () => gate.promise;
        globalThis.fixture.release = gate.resolve;
      });
      const checked = page.waitForResponse(r => r.url().includes('/api/history?'));
      await action().dblclick();
      await bubble().locator('.chat-status-copy').filter({hasText:'正在核对提交结果'}).waitFor();
      assert.equal(await action().isDisabled(), true);
      await application.evaluate(() => {
        delete globalThis.fixture.hold;
        globalThis.fixture.release();
      });
      await checked;
      if (!retry) {
        const resend = bubble().getByRole('button', {name:'重发原文', exact:true});
        await resend.waitFor();
        if (mode === 'unreceived') {
          const frame = page.locator('#chat-frame');
          await frame.screenshot({path:path.join(process.env.RETRY_EVIDENCE || 'test-results/chat', 'send-retry-narrow.png'), animations:'disabled'});
          const bounds = await frame.boundingBox();
          for (const control of [action(), resend]) {
            const rect = await control.boundingBox();
            assert(rect.x >= bounds.x && rect.x + rect.width <= bounds.x + bounds.width);
          }
        }
        assert.deepEqual(await counts(), [1, Number(delayed)]);
        const revealReceipt = () => application.evaluate(() => {
          const f = globalThis.fixture;
          f.history.push({...f.delayed, seq:f.history.length + 1, at:new Date().toISOString()});
          delete f.delayed;
        });
        if (status === 503) {
          // Even explicit confirmation must yield to a newly visible receipt.
          await resend.click();
          const dialog = page.getByRole('dialog', {name:'重发原文'});
          await dialog.getByText(text, {exact:true}).waitFor();
          await page.screenshot({path:path.join(process.env.RETRY_EVIDENCE || 'test-results/chat', 'send-retry-dialog.png'), animations:'disabled'});
          if (delayed) await revealReceipt();
          else {
            const cancel = dialog.getByRole('button', {name:'取消', exact:true});
            assert.equal(await cancel.evaluate(node => node === document.activeElement), true);
            await page.keyboard.press('Enter');
            await dialog.waitFor({state:'hidden'});
            assert.deepEqual(await counts(), [1, 0]);
            await resend.click();
          }
          await dialog.getByRole('button', {name:'已确认未送达，重发', exact:true}).click();
        } else {
          await revealReceipt();
          await action().click();
        }
        await resend.waitFor({state:'detached'});
        if (delayed) await bubble().and(page.locator('[data-history-seq]')).waitFor();
      }
    }
    if (!delayed)
      await page.getByText('回复：'+text, {exact:true}).waitFor();
    if (mode !== 'normal') assert.equal(await page.locator('#input').innerText(), '保留下一条草稿');
    assert.equal(await bubble().count(), 1);
    await page.reload();
    await waitForChatReady(page);
    await bubble().waitFor();
    assert.equal(await bubble().locator('.chat-error-indicator').count(), 0);
    assert.equal(await bubble().count(), 1);
    assert.equal(await page.locator('.composer-queue-item').count(), 0);
    if (mode === 'restart' || mode === 'reset') {
      // Neither retrying the old text nor accepting its delayed receipt owns the new draft.
      const preview = page.locator('#pending-files .pending-file-preview');
      const bytes = await preview.evaluate(async img => {
        await img.decode();
        return new Uint8Array(await (await fetch(img.currentSrc)).arrayBuffer()).toBase64();
      });
      assert.equal(bytes, await readFile('resources/branding/notification-black@2x.png', 'base64'));
      assert.equal(await page.locator('#input').innerText(), '保留下一条草稿');
      assert.equal(await application.evaluate(() =>
        globalThis.fixture.requests.some(post => post.content || post.attachments)), false);
      await preview.hover();
      await page.getByRole('button', { name: '移除 notification-black@2x.png', exact: true }).click();
      await preview.waitFor({ state: 'detached' });
      console.log('PASS', mode, 'new draft text and image retained after reload, no image POST');
    }
    const [posts, received] = await counts();
    const total = mode === 'restart' ? posts + 1 : posts;
    assert.deepEqual([total, received], [retry || outcome === 'manual' ? 2 : 1, 1]);
    console.log('PASS', mode, {posts:total, received});
  }
}
