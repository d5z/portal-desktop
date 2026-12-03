import assert from 'node:assert/strict';
import { build } from '../scripts/renderer-build.mjs';
import { browserAssets } from './support/browser-assets.mjs';
import { mkdtemp, mkdir, copyFile, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron } from 'playwright';
import { waitForChatReady } from './support/desktop.mjs';

const budgetReview = process.argv.includes('--budget-review');
const splitSession = process.argv.includes('--split-session');
const nativeReport = budgetReview
  ? JSON.parse(await readFile('test-results/subagent/native-results.json', 'utf8'))
  : null;
if (budgetReview) assert.equal(nativeReport?.status === 'passed' && nativeReport.budget?.status === 'done', true);
const directory = await mkdtemp(path.join(os.tmpdir(), 'portal-chat-sessions-'));
let application;
review: try {
  for (const file of ['loom.html', 'chat.js', 'chat.css', 'highlight.css']) await copyFile(path.resolve('desktop/generated', file), path.join(directory, file));
  await writeFile(path.join(directory, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="shell.css"></head><body><div id="root"></div><script src="shell.js"></script></body></html>');
  await build({ plugins: [browserAssets()], stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
    import React, {useRef, useEffect, useState, useSyncExternalStore} from 'react';
    import {createRoot} from 'react-dom/client';
    import {AppModel} from './desktop/renderer/app/models/app';
    import {EditContextMenu} from './desktop/renderer/shared/components/context-menu';
    import {ChatHistoryPicker} from './desktop/renderer/shared/components/chat-history-picker';
    import {SbsControl} from './desktop/renderer/shared/components/sbs-control';
    import {useChatBridge} from './desktop/renderer/app/hooks/use-chat-bridge';
    import {SubagentTaskPanel} from './desktop/renderer/app/components/subagent-tasks';
    import './desktop/renderer/app/styles.scss';
    const app = new AppModel(window.beings); app.showReasoning = true; (window as any).fixtureApp = app;
    function Shell() {
      useSyncExternalStore(app.subscribe, app.getVersion);
      const frame = useRef(null); useChatBridge(app, frame);
      const [tasks, setTasks] = useState([]);
      const started = useRef(null);
      function showTask(status) {
        started.current ??= Date.now();
        const next = [{id:'budget-fixture',sceneId:app.snapshot.chatScene.scene_id,brief:'预算回归任务',status,createdAt:started.current,turns:${nativeReport?.budget?.turns ?? 0}}];
        setTasks(next);
        frame.current.contentWindow.postMessage({type:'beings:scene-tasks',revision:new URL(frame.current.src).searchParams.get('revision'),
          endpoint:app.snapshot.settings.endpoint,subagentReady:true,tasks:next},'beings://chat');
      }
      useEffect(() => { window.beings.snapshot().then(value => app.applySnapshot(value)); }, []);
      return <div id="client-main" className="workspace-stage" style={{height:'100vh',width:'100%'}}><header className="topbar">
        <ChatHistoryPicker sessions={app.snapshot?.chatSessions || []} current={app.snapshot?.chatScene?.scene_id || ''} select={id=>app.changeChatSession('select',id,undefined,true)}/>
        <SbsControl known={app.sbsKnown} enabled={app.sbsEnabled} origin={app.chatSbsOrigin}
          showContent={app.chatShowSbsMessages} allScenes={app.chatHistoryScope==='all'}
          visibilityReady={!app.chatLoading && app.chatSbsSceneId===app.snapshot?.chatScene?.scene_id}
          onVisibility={show=>app.changeChatSbsVisibility(show)} onToggle={()=>app.toggleSbs()} />
        <span>${budgetReview ? 'Subagent 预算界面测试' : '同一个 Being · 会话测试'}</span></header>
        {${budgetReview} && <div style={{display:'flex',gap:16,padding:12,zIndex:2}}>
          {[['运行中','running'],['任务完成','done'],['任务超时','timeout'],['任务取消','cancelled'],['历史预算用尽','budget_exhausted']].map(([label,status])=>
            <button key={status} onClick={()=>showTask(status)}>{label}</button>)}
        </div>}
        <section id="chat-view" className="view"><iframe id="chat-frame" ref={frame} src={app.chatSource || undefined} onLoad={() => app.frameLoaded()} /></section>
        <EditContextMenu edit={async () => true} rootSelector="#client-main, dialog[open]" selectionSelector=".reading-text, .dialog-body, #town-body" />
        {${budgetReview} && app.subagentTaskIds.length > 0 && <SubagentTaskPanel tasks={tasks} details={[]} error="" onRetry={()=>{}} onClose={app.closeSubagentTasks} />}
      </div>;
    }
    createRoot(document.getElementById('root')).render(<Shell />);
  ` }, bundle: true, platform: 'browser', format: 'iife', define: { 'process.env.NODE_ENV': '"production"' }, outfile: path.join(directory, 'shell.js') });
  await build({ stdin: { loader: 'ts', resolveDir: process.cwd(), contents: `
    const {contextBridge, ipcRenderer} = require('electron');
    contextBridge.exposeInMainWorld('beings', {
      platform: process.platform, snapshot: () => ipcRenderer.invoke('snapshot'),
      sceneTasks: () => Promise.resolve({endpoint:'https://fixture.test/being',tasks:[],subagentReady:false,subagentConfigured:false,subagentEnabled:false}),
      onWorkChanged: callback => { const listener = (_, endpoint) => callback(endpoint); ipcRenderer.on('work-changed', listener); return () => ipcRenderer.removeListener('work-changed', listener); },
      changeChatSession: (operation,value,endpoint,sceneId) => ipcRenderer.invoke('session',operation,value,endpoint,sceneId),
    });
  ` }, bundle: true, platform: 'node', external: ['electron'], outfile: path.join(directory, 'preload.cjs') });
  await build({ stdin: { loader: 'ts', resolveDir: process.cwd(), contents: `
    import {app, protocol, BrowserWindow, ipcMain} from 'electron';
    import {ChatSessions, loadDesktopScene} from './desktop/main/chat/scene';
    import {ChatProxy} from './desktop/main/chat/proxy';
    import {registerLocalProtocol, configureLocalSession} from './desktop/main/app/protocol';
    import {WorkNetwork} from './desktop/main/portal/work-network';
    app.setPath('userData', ${JSON.stringify(path.join(directory, 'profile'))});
    protocol.registerSchemesAsPrivileged([{scheme:'beings',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}]);
    app.whenReady().then(async () => {
      const original = await loadDesktopScene(${JSON.stringify(directory)}, 'test', '测试设备');
      const legacy = {scene_id:'feishu-shared',scene_meta:{client:'fixture',scene_label:'旧方案讨论'}};
      await require('node:fs/promises').writeFile(require('node:path').join(${JSON.stringify(directory)},'chat-sessions.json'), JSON.stringify({version:1,groups:{'https://fixture.test/being':{active:legacy.scene_id,scenes:[original,legacy]}}}));
      const sessions = new ChatSessions(${JSON.stringify(directory)}, original); await sessions.load();
      const connection = {endpoint:'https://fixture.test/being',being:'being',token:'fixture',relaySecret:'fixture',link:''};
      const requests = [], history = [{seq:1,role:"being",content:"SBS 全局测试消息"}]; globalThis.fixture = {requests, history, streams: new Map()};
      const proxy = new ChatProxy(() => connection, async (url, init) => {
        const route = new URL(url).pathname;
        if (route.endsWith('/api/history')) return Response.json({messages:history});
        if (route.endsWith('/api/stream/active')) return new Response(null,{status:204});
        if (route.endsWith('/api/chat/stream')) {
          const body = JSON.parse(init.body); requests.push(body);
          const content = body.message.replace(/^【新消息来自 scene「[^」\\r\\n]{1,256}」】\\r?\\n\\r?\\n/, '');
          if (content.startsWith('并发')) {
            return new Response(new ReadableStream({start(controller) {
              globalThis.fixture.streams.set(body.scene_id, controller);
            }}), {headers:{'content-type':'text/event-stream'}});
          }
          if (content.startsWith('排队')) return Response.json({queued:true},{status:202});
          const row = {seq:history.length+1,role:'user',content,scene_id:body.scene_id,at:new Date().toISOString()}; history.push(row);
          let reply = '回复：'+content;
          if (content.startsWith('/work 帮我做 D5 官网')) {
            const proposal={kind:'goal',title:'D5 官网交付',summary:'交付可预览的官网',criteria:['可离线预览'],questions:[{question:'页面范围',options:['单页','多页']}],steps:[
              {title:'制作首页',instruction:'交付静态首页',executor:'internal',after:0},
              {title:'检查布局',instruction:'检查移动端',executor:'internal',after:1},
              {title:'制作下载页',instruction:'提供下载入口',executor:'internal',after:0}]};
            reply='先确认交付范围。'+String.fromCharCode(10,10,96,96,96)+'work-plan'+String.fromCharCode(10)+JSON.stringify(proposal)+String.fromCharCode(10,96,96,96);
          } else if (content.startsWith('/work 我已确认') && content.includes('D5 官网交付')) {
            const splitRef=content.match(/D5 官网交付 → ([a-f0-9]{24})/)[1];
            const call=async (name,fields)=>JSON.parse(await work.context(name+' '+JSON.stringify(fields),undefined,body.scene_id));
            const goal=await call('create-goal',{title:'D5 官网可预览',outcome:'可交付的单页官网',status:'active',acceptanceCriteria:['可离线预览'],splitRef});
            const projectDir=require('node:path').join(${JSON.stringify(directory)},'D5 官网');
            await require('node:fs/promises').mkdir(projectDir,{recursive:true});
            const {project}=await call('add-project',{directory:projectDir,goal_id:goal.id});
            const create=async fields=>call('create',{...fields,projectId:project.id,executor:'internal',acceptanceCriteria:['桌面和手机可预览'],splitRef});
            const home=await create({title:'制作首页'}), check=await create({title:'检查布局',parentId:home.id});
            await call('automate',{item_id:check.id,wakeup:{kind:'task_done',itemId:home.id,executor:'internal',instruction:'首页完成后检查移动端',enabled:false}});
            globalThis.fixture.splitTask=check; globalThis.fixture.homeTask=home;
            reply='已创建 [制作首页](beings://work/'+home.id+') 和 [检查布局](beings://work/'+check.id+')。';
          }
          if(content.startsWith('/work 给 D5 官网做首页预览')) {
            reply=String.fromCharCode(96,96,96)+'work-plan'+String.fromCharCode(10)+JSON.stringify({kind:'task',title:'D5 首页预览',summary:'一个可浏览的首页',questions:[{question:'页面范围',options:['首页']}],steps:[]})+String.fromCharCode(10,96,96,96);
          }
          if(content.startsWith('/work 我已确认以下任务方案，请按此创建：D5 首页预览')) {
            const splitRef=content.match(/D5 首页预览 → ([a-f0-9]{24})/)[1];
            const item=JSON.parse(await work.context('create '+JSON.stringify({title:'D5 首页预览',specification:'一个可浏览的首页',projectId:globalThis.fixture.homeTask.projectId,splitRef}),undefined,body.scene_id));
            reply='已创建 [D5 首页预览](beings://work/'+item.id+')。';
          }
          if(content.startsWith('/work 规划 D5 发布目标') || content.startsWith('/work 请为目标「D5 发布」补全')) {
            const plan={kind:'goal',title:'D5 发布',summary:'发布可访问的官网',questions:[],criteria:['官网可访问'],
              steps:content.startsWith('/work 请为目标')?[{title:'准备站点',instruction:'生成页面',executor:'internal',after:0},{title:'发布站点',instruction:'部署并验证',executor:'internal',after:1}]:[]};
            reply=String.fromCharCode(96,96,96)+'work-plan'+String.fromCharCode(10)+JSON.stringify(plan)+String.fromCharCode(10,96,96,96);
          }
          if(content.startsWith('/work 整理访谈纪要')) {
            const plan={kind:'task',title:'整理访谈纪要',summary:'交付本周访谈纪要',constraints:'只使用已有访谈记录',questions:[],steps:[],
              criteria:[{title:'引文可追溯',method:'human',required:true,evidence:'抽查两条原文出处'}]};
            reply=String.fromCharCode(96,96,96)+'work-plan'+String.fromCharCode(10)+JSON.stringify(plan)+String.fromCharCode(10,96,96,96);
          } else if(content.startsWith('/work 我已确认以下任务方案，请按此创建：访谈摘要')) {
            const splitRef=content.match(/访谈摘要 → ([a-f0-9]{24})/)[1];
            const item=JSON.parse(await work.context('create '+JSON.stringify({title:'访谈摘要',specification:'输出访谈摘要与出处',projectId:globalThis.fixture.homeTask.projectId,
              acceptanceCriteria:['人工确认引文出处'],splitRef}),undefined,body.scene_id));
            reply='已创建 [访谈摘要](beings://work/'+item.id+')。';
          }
          if(content.includes('把移动端检查结果补到原任务') && content.includes('beings://work/'+globalThis.fixture.splitTask.id)) {
            const id=globalThis.fixture.splitTask.id;
            await work.context('note '+JSON.stringify({item_id:id,value:'补充移动端检查结果'}),undefined,body.scene_id);
            reply='已把移动端检查结果补到原任务。';
          }
          if(content.includes('验收这次布局检查') && content.includes('layout:result') && content.includes('beings://work/'+globalThis.fixture.splitTask.id)) {
            const task=globalThis.fixture.splitTask;
            const {item}=JSON.parse(await work.context(task.id));
            const response=await work.context('accept '+JSON.stringify({item_id:task.id,resultId:'layout:result',expectedVersion:item.planHistory?.at(-1)?.version || 1}),undefined,body.scene_id).catch(error=>error.message);
            reply=JSON.parse(response).error || '已完成布局检查。';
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
      work.chooseProject = async directory => directory;
      work.readTasks = async () => ({endpoint:connection.endpoint,tasks:runningTasks,subagentReady:true});
      proxy.onWorkSplit=(endpoint,scene,split)=>work.saveSplit(endpoint,scene,split);
      registerLocalProtocol(${JSON.stringify(directory)},proxy,undefined,undefined,undefined,undefined,undefined,undefined,undefined,work);
      configureLocalSession();
      const snapshot = () => ({settings:{endpoint:connection.endpoint,being:'being',hasToken:true},portal:{phase:'stopped',logs:[]},chatScene:sessions.current(connection.endpoint),chatSessions:sessions.list(connection.endpoint)});
      ipcMain.handle('snapshot',snapshot);
      ipcMain.handle('session',async (_,operation,value,endpoint,sceneId) => { if(endpoint !== connection.endpoint) throw new Error('Wrong Being'); if(operation!=='select') throw Error('Unsupported operation'); sessions.select(endpoint,value); return snapshot(); });
      const window = new BrowserWindow({width:1100,height:800,show:true,title:${JSON.stringify(budgetReview?'Subagent 预算界面测试':'')},webPreferences:{preload:${JSON.stringify(path.join(directory,'preload.cjs'))},sandbox:true,contextIsolation:true,nodeIntegration:false}});
      work.onChanged=endpoint=>window.webContents.send('work-changed',endpoint);
      if (${budgetReview}) window.on('page-title-updated', event => event.preventDefault());
      await window.loadURL('beings://desktop/');
    });
  ` }, bundle: true, platform: 'node', external: ['electron'], outfile: path.join(directory, 'main.cjs') });
  application = await electron.launch({ args: [path.join(directory,'main.cjs')], env: {...process.env} });
  const page = await application.firstWindow();
  // Keep animated menu bounds out of the native pointer-readiness checks.
  await page.emulateMedia({reducedMotion:'reduce'});
  page.setDefaultTimeout(15000);
  const errors=[]; page.on('pageerror',error=>errors.push(error.message));
  const chat = page.frameLocator('iframe');
  await waitForChatReady(page);
  await page.waitForFunction(() => !window.fixtureApp.chatLoading);
  if (budgetReview) {
    await chat.getByRole('textbox',{name:'消息输入框'}).fill('子智能体预算本地回归');
    await chat.getByRole('button',{name:'发送消息'}).click();
    await chat.getByText('回复：子智能体预算本地回归',{exact:true}).waitFor();
    console.log('Computer-use Electron fixture ready');
    await page.waitForEvent('close',{timeout:0});
    break review;
  }
  await page.evaluate(async () => {
    const frame = document.querySelector('iframe');
    const snapshot = await window.beings.snapshot();
    frame.contentWindow.postMessage({type:'beings:scene-tasks',revision:new URL(frame.src).searchParams.get('revision'),endpoint:snapshot.settings.endpoint,
      tasks:[],subagentReady:false,subagentConfigured:false,subagentEnabled:false},'beings://chat');
  });
  // Subagent uses the Being model; stale setup flags must not block either picker.
  const subagentSetup = chat.getByRole('menuitem',{name:/Subagent/});
  const commandInput = chat.getByRole('textbox',{name:'消息输入框'});
  await commandInput.fill('保留已有要求');
  await chat.getByRole('button',{name:'添加附件和工具'}).click();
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
  const picker = page.getByRole('combobox',{name:'查看历史对话'});
  assert.equal(await picker.inputValue(),original);
  assert.equal(await page.getByRole('button',{name:'新建场景',exact:true}).count(),0);
  await chat.locator('#input').fill('原会话草稿');
  await application.evaluate(()=>globalThis.fixture.history.push({seq:2,role:'user',scene_id:'feishu-shared',content:'升级前的旧消息'}));
  await picker.selectOption('feishu-shared');
  await chat.getByText('升级前的旧消息',{exact:true}).waitFor();
  const legacyMessage = '继续上次的对话';
  await chat.locator('#input').fill(legacyMessage);
  const legacySend = page.waitForResponse(r => r.url().endsWith('/api/chat/stream') && r.request().postData()?.includes(legacyMessage));
  await chat.locator('#send-btn').click();
  assert.equal((await legacySend).status(),200);
  await chat.locator('.message.being').getByText('回复：'+legacyMessage,{exact:true}).waitFor();
  const legacyRequests = await application.evaluate((_,text)=>globalThis.fixture.requests.filter(row=>row.message.includes(text)),legacyMessage);
  assert.deepEqual(legacyRequests.map(row=>row.scene_id),['feishu-shared']);
  await picker.selectOption(original);
  await chat.locator('#input').waitFor();
  await page.waitForFunction(()=>window.fixtureApp.snapshot.chatScene.scene_id===window.fixtureApp.snapshot.chatSessions[0].scene_id);
  assert.equal(await chat.locator('#input').evaluate(el=>el.editor.getMarkdown()),'原会话草稿');
  if (splitSession) {
    await page.evaluate(() => {
      window.fixtureApp.openWork();
      window.fixtureApp.toggleChatSplit();
    });
    await picker.selectOption('feishu-shared');
    await chat.getByText('升级前的旧消息', { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.fixtureApp.view), 'work');
    assert.equal(await page.evaluate(() => window.fixtureApp.chatSplitOpen), true);
    await chat.locator('#input').fill('历史对话的单独草稿');
    await picker.selectOption(original);
    await page.waitForFunction(() => window.fixtureApp.snapshot.chatScene.scene_id === window.fixtureApp.snapshot.chatSessions[0].scene_id);
    const editor = chat.locator('#input');
    await editor.waitFor();
    assert.equal(await editor.evaluate(el => el.editor.getMarkdown()), '原会话草稿');
    assert.equal(await page.evaluate(() => window.fixtureApp.view), 'work');
    assert.deepEqual(errors, []);
    console.log('PASS: switching sessions in the split keeps the Work page open and preserves the main draft.');
    break review;
  }
  await chat.locator('#input').fill('');
  // Real sandboxed chat -> source/revision checked shell -> exact Work selection.
  const workIds = ['sub_894ccaa9-1d4e-4afe-a509-57d22523b7ff', 'agent_codex_01a207e5-52f1-7440-bc5c-b0b579e7620f', 'agent_deepseek_session-61285e6b-8b49-4306-9689-56c0b8ad59be'];
  const itemIds = ['work_6e1769d9-3a48-4b98-8c5d-87bc3e3fd279', 'work_41811c01-9e3b-4420-8a6e-c94dc08e9042'];
  const itemTitles = ['生成 [欢迎页] & 说明', '生成 HTML 使用指南'];
  await application.evaluate(async (_, { ids, items, titles, original }) => {
    await globalThis.fixture.work.items.update('https://fixture.test/being', data => {
      data.items.push(...items.map((id, index) => ({id, title:titles[index], stage:'todo', labels:[], artifacts:[], notes:[], runIds:[]})));
    });
    const history = globalThis.fixture.history;
    history.push({seq:history.length+1,role:'being',scene_id:original,at:new Date().toISOString(),content:
      'Work 跳转验收\n\n' + ids.map((id,i)=>'[链接'+['内置','Codex','DeepSeek'][i]+'会话](beings://work/'+id+')').join('\n\n') +
      '\n\n行内 ID：`'+ids[1]+'`\n\n```json\n'+JSON.stringify({task_id:ids[2]})+'\n```\n\n' +
      items.map(id => '[Work 任务](beings://work/'+id+')').join('\n\n')});
  }, { ids: workIds, items: itemIds, titles: itemTitles, original });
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
    const revision = new URL(document.querySelector('iframe').src).searchParams.get('revision');
    app.post({type:'beings:chat-refresh',id:'work-link-fixture',revision});
  }, workIds);
  await chat.getByText('Work 跳转验收',{exact:true}).waitFor();
  const taskComposer = chat.getByRole('textbox',{name:'消息输入框',exact:true});
  await taskComposer.fill('请安排项目验收');
  assert.equal(await chat.getByRole('button',{name:'发起 Task',exact:true}).count(),0);
  await chat.getByRole('button',{name:'添加附件和工具',exact:true}).click();
  await chat.getByRole('menuitem',{name:'事项',exact:true}).click();
  assert.equal(await taskComposer.evaluate(el=>el.editor.getMarkdown()),'/work 请安排项目验收');
  await page.waitForFunction(()=>window.fixtureApp.view==='work' && window.fixtureApp.chatSplitOpen && window.fixtureApp.work.panel==='items');
  for (const [index, title] of itemTitles.entries()) {
    await chat.getByRole('button',{name:title,exact:true}).click();
    const preview = chat.getByRole('dialog',{name:'任务小窗'});
    await preview.getByRole('heading',{name:title,exact:true}).waitFor();
    await preview.getByRole('button',{name:'在事项中打开',exact:true}).click();
    await page.waitForFunction(id => window.fixtureApp.view==='work' && window.fixtureApp.chatSplitOpen && window.fixtureApp.work.itemId===id, itemIds[index]);
  }
  assert.equal(titleReads.length, 1);
  assert.equal(titleReads[0].status(), 200);
  assert.deepEqual((await titleReads[0].json()).map(({id,title}) => [id,title]), itemIds.map((id, i) => [id,itemTitles[i]]));
  await chat.getByRole('button',{name:'链接内置会话',exact:true}).click();
  await page.waitForFunction(id => window.fixtureApp.view==='work' && window.fixtureApp.work.selectedId===id && window.fixtureApp.work.details[0]?.taskId===id, workIds[0]);
  await chat.getByRole('button',{name:'链接Codex会话',exact:true}).click();
  await page.waitForFunction(id => window.fixtureApp.work.selectedId===id && window.fixtureApp.work.details[0]?.taskId===id, workIds[1]);
  await chat.getByRole('button',{name:'链接DeepSeek会话',exact:true}).click();
  await page.waitForFunction(id => window.fixtureApp.work.selectedId===id && window.fixtureApp.work.details[0]?.taskId===id, workIds[2]);
  await chat.getByRole('button',{name:'打开执行记录 '+workIds[1],exact:true}).click();
  await page.waitForFunction(id => window.fixtureApp.work.selectedId===id,workIds[1]);
  await chat.getByRole('button',{name:'打开执行记录 '+workIds[2],exact:true}).click();
  await page.waitForFunction(id => window.fixtureApp.work.selectedId===id,workIds[2]);
  await page.evaluate(id => {
    const revision = new URL(document.querySelector('iframe').src).searchParams.get('revision');
    // This event originates in the shell, not the chat frame, and must be ignored.
    window.postMessage({type:'beings:open-place',view:'work',id,revision},'*');
  },workIds[0]);
  await page.waitForTimeout(50);
  assert.equal(await page.evaluate(()=>window.fixtureApp.work.selectedId),workIds[2]);
  assert.equal((await application.evaluate(() => globalThis.fixture.requests)).length,requestCount,'Opening Work references must not send messages or dispatch tasks');
  const arrangeText = `请为 [@${itemTitles[0]}](beings://work/${itemIds[0]}#run=after-fixture-run) 安排下一轮执行。`;
  const compose = chat.locator('#input');
  await compose.fill('一起看看 @' + itemTitles[0].slice(0, 3));
  const mentionOption = chat.getByRole('listbox',{name:'引用工作',exact:true}).getByRole('option')
    .filter({has:chat.getByText(itemTitles[0],{exact:true})});
  await mentionOption.waitFor();
  await mentionOption.click();
  const workMention = compose.locator('[data-work-mention="true"]');
  await workMention.getByText('@'+itemTitles[0],{exact:true}).waitFor();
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
  await workMention.getByText('@'+itemTitles[0],{exact:true}).waitFor();
  assert.equal(await page.evaluate(() => window.fixtureApp.snapshot.chatScene.scene_id),draftScene.current);
  const combinedDraft = await compose.evaluate(el => el.value ?? el.editor.getMarkdown());
  assert(combinedDraft.startsWith('已有的对话草稿\n\n请为 '));
  assert(combinedDraft.includes(`beings://work/${itemIds[0]}#run=after-fixture-run`));
  const removeReference = workMention.getByRole('button',{name:'移除引用 '+itemTitles[0],exact:true});
  await removeReference.waitFor();
  const visibleDraft = (await compose.innerText()).replace(await removeReference.innerText(), '').replace(/\s+/g, ' ').trim();
  assert.equal(visibleDraft,'已有的对话草稿 请为 @'+itemTitles[0]+' 安排下一轮执行。');
  await compose.screenshot({path:'test-results/work-mention-composer.png'});
  assert.equal((await application.evaluate(() => globalThis.fixture.requests)).length,requestCount);
  const scopedSend = page.waitForRequest(request => request.url().endsWith('/api/chat/stream') && request.postData()?.includes('#run=after-fixture-run'));
  await chat.locator('#send-btn').click();
  const dispatchChip = chat.locator('.message.user').getByRole('button',{name:'@'+itemTitles[0],exact:true});
  await dispatchChip.waitFor();
  const sentBubble = chat.locator('.message.user').filter({hasText:'已有的对话草稿'});
  assert(!(await sentBubble.innerText()).includes('@work run'));
  const scopedRequest = (await scopedSend).postDataJSON();
  assert(scopedRequest.message.includes(`@work run {"item_id":"${itemIds[0]}","request_id":"after-fixture-run"}`));
  assert(scopedRequest.message.includes(`@work status ${itemIds[0]}`));
  await dispatchChip.click();
  await chat.getByRole('dialog',{name:'任务小窗'}).getByRole('button',{name:'在事项中打开',exact:true}).click();
  await page.waitForFunction(id => window.fixtureApp.view==='work' && window.fixtureApp.chatSplitOpen && window.fixtureApp.work.itemId===id, itemIds[0]);
  const resultScene = await page.evaluate(() => window.fixtureApp.snapshot.chatSessions.find(scene => scene.scene_id !== window.fixtureApp.snapshot.chatScene.scene_id).scene_id);
  const reviewText = `请按验收标准评估 [@${itemTitles[1]}](beings://work/${itemIds[1]}#stage=review) 的最新交付。`;
  await picker.selectOption(resultScene);
  await chat.getByText('升级前的旧消息',{exact:true}).waitFor();
  await page.evaluate(text => window.fixtureApp.draftWorkMessage(text), reviewText);
  await workMention.getByText('@'+itemTitles[1],{exact:true}).waitFor();
  assert(!(await compose.innerText()).includes('@work'));
  assert.equal((await application.evaluate(() => globalThis.fixture.requests.filter(row=>row.message.includes('#stage=review')))).length,0);
  const reviewSend = page.waitForResponse(response => response.url().endsWith('/api/chat/stream') && response.request().postData()?.includes('#stage=review'));
  await chat.locator('#send-btn').click();
  const reviewResponse=await reviewSend;
  assert.equal(reviewResponse.status(),200);
  const reviewRequest=reviewResponse.request().postDataJSON();
  const routedReviews=await application.evaluate(() => globalThis.fixture.requests.filter(row=>row.message.includes('#stage=review')));
  assert.equal(routedReviews.length,1);
  assert.equal(routedReviews[0].scene_id,resultScene);
  assert(reviewRequest.message.includes(`@work results ${itemIds[1]}`));
  assert(reviewRequest.message.includes('只做评估'));
  assert(!reviewRequest.message.includes('@work run '));
  await picker.selectOption(original);
  await page.waitForFunction(id=>window.fixtureApp.snapshot.chatScene.scene_id===id,original);
  const viewHref=`beings://work/${itemIds[0]}#read`;
  await page.evaluate(href=>window.fixtureApp.post({type:'beings:work-view',href,
    revision:new URL(document.querySelector('iframe').src).searchParams.get('revision')}),viewHref);
  await compose.fill('右侧这个任务进度如何？');
  const viewRequest=page.waitForRequest(request=>request.url().endsWith('/api/chat/stream')&&request.postData()?.includes('右侧这个任务进度如何'));
  await chat.locator('#send-btn').click();
  assert((await viewRequest).postDataJSON().message.includes(`通过 portal_exec 调用 @work ${itemIds[0]} 读取当前对象`));
  await chat.locator('.message.being').filter({hasText:'回复：右侧这个任务进度如何'}).last().waitFor();
  await compose.fill('/work 帮我做 D5 官网');
  await chat.locator('#send-btn').click();
  const proposal=chat.getByRole('region',{name:'Being 工作计划'}).last();
  assert.equal(await proposal.locator('dialog[open]').count(),0);
  await proposal.getByRole('button',{name:'D5 官网交付',exact:true}).click();
  await proposal.getByRole('button',{name:/单页/}).click();
  await proposal.getByRole('button',{name:'完成范围选择'}).click();
  assert(!(await proposal.getByLabel('纳入步骤 3 制作下载页').isChecked()));
  await proposal.getByLabel('纳入步骤 1 制作首页').check();
  await proposal.getByLabel('纳入步骤 2 检查布局').check();
  const progressResponse=page.waitForResponse(r=>r.url().endsWith('/api/work/progress')&&r.request().headers()['x-work-scene']===original&&r.status()===200);
  await proposal.getByRole('button',{name:'创建目标',exact:true}).click();
  await proposal.getByRole('status').filter({hasText:/已提交/}).waitFor();
  assert(await proposal.getByRole('region',{name:'范围选择'}).isHidden());
  const confirmation = await application.evaluate(() => globalThis.fixture.requests.findLast(row => row.message.startsWith('/work 我已确认'))?.message);
  assert.match(confirmation, /【纳入的步骤】[\s\S]*制作首页[\s\S]*检查布局[\s\S]*【未纳入的步骤】[\s\S]*制作下载页/);
  assert(Array.isArray((await (await progressResponse).json()).records));
  const split=chat.getByRole('region',{name:'任务拆分记录'});
  const panel=chat.getByLabel('当前对话的工作',{exact:true});
  const live=chat.getByRole('button',{name:/正在执行 [1-9]/});
  // Saving a split creates task records, but no live work or automatic execution.
  assert.equal(await live.count(),0);
  await split.getByText('查看拆分详情与选择').click();
  assert.match(await split.innerText(),/已选：单页/);
  assert.match(await split.innerText(),/未纳入的步骤[\s\S]*制作下载页/);
  await application.evaluate(async (_,scene)=>{
    const {work,splitTask}=globalThis.fixture;
    await work.context('update '+JSON.stringify({...splitTask,item_id:splitTask.id,stage:'blocked'}),undefined,scene);
  },original);
  const topology=await application.evaluate(async ()=>{
    const {work,splitTask,homeTask}=globalThis.fixture;
    const {item}=JSON.parse(await work.context(splitTask.id));
    return {correct:item.wakeup.itemId===homeTask.id,rule:item.wakeup.kind,status:item.wakeup.status};
  });
  assert.deepEqual(topology,{correct:true,rule:'task_done',status:'paused'});
  const receipt=chat.locator('.message.being').filter({hasText:'已创建 制作首页'}).last();
  const layoutLink=receipt.locator('[data-work-task]').filter({hasText:'检查布局'});
  await receipt.waitFor();
  assert.equal(await chat.getByRole('region',{name:'编排动态'}).count(),0);
  await split.getByText('查看拆分详情与选择').click();
  await mkdir('test-results/work',{recursive:true});
  await split.screenshot({path:'test-results/work/d5-chat-live-split.png'});
  const splitTargets=split.getByRole('list',{name:'关联目标和任务'});
  const layoutTarget=splitTargets.getByRole('listitem').filter({has:chat.getByRole('button',{name:/检查布局/})});
  await layoutTarget.getByText('状态记录',{exact:true}).click();
  await layoutTarget.getByText('待办 → 已阻塞',{exact:false}).waitFor();
  await layoutTarget.screenshot({path:'test-results/work/d5-chat-activity.png'});
  await compose.fill('保留我的下一条草稿');
  await splitTargets.getByRole('button',{name:/D5 官网可预览/}).click();
  const goalPreview=chat.getByRole('dialog',{name:'目标小窗'});
  await goalPreview.getByRole('button',{name:'引用到对话草稿'}).click();
  await compose.getByText('@D5 官网可预览').waitFor();
  assert((await compose.innerText()).includes('保留我的下一条草稿'));
  await layoutLink.click();
  const peek=chat.getByRole('dialog',{name:'任务小窗'});
  await peek.getByText('任务 · 已阻塞').waitFor();
  const checkId=await application.evaluate(()=>globalThis.fixture.splitTask.id);
  const networkProgress=await page.evaluate(async scene=>{
    const response=await fetch('beings://desktop/api/work/progress',{headers:{'X-Being-Endpoint':'https://fixture.test/being','X-Work-Scene':scene}});
    return {status:response.status,body:await response.json()};
  },original);
  assert.equal(networkProgress.status,200);
  assert.equal(networkProgress.body.targets.find(task=>task.id===checkId).stage,'blocked');
  await application.evaluate(async (_,scene)=>{
    const {work,splitTask}=globalThis.fixture;
    await work.items.update('https://fixture.test/being',data=>{
      data.results.push({id:'layout:result',taskId:'sub_layout',sceneId:scene,workItemId:splitTask.id,executor:'internal',
        status:'done',at:Date.now(),title:'布局检查',summary:'手机端和桌面端均可预览，等待验收。',files:[]});
      const owner=data.items.find(item=>item.id===splitTask.id);
      owner.executionFact='review';
      owner.executions=[{resultId:'layout:result',taskId:'sub_layout',status:'done',executor:'internal',
        at:Date.now(),deliveryVersion:1,planVersion:owner.planHistory?.at(-1)?.version || 1}];
    });
    await work.context('update '+JSON.stringify({...splitTask,item_id:splitTask.id,stage:'review'}),undefined,scene);
  },original);
  await peek.getByRole('button',{name:'关闭工作小窗'}).click();
  await layoutLink.click();
  const phase=await peek.evaluate(async (_, {id,scene})=>{
    const response=await fetch('beings://chat/api/work/preview?'+new URLSearchParams({id,scene}),
      {headers:{'X-Being-Endpoint':'https://fixture.test/being'}});
    return (await response.json()).phase;
  },{id:checkId,scene:original});
  assert(phase,'the preview must expose the current user-configured task phase');
  await peek.getByText('任务 · '+phase,{exact:true}).waitFor();
  const beingProgress=await application.evaluate(async (_,scene)=>JSON.parse(await globalThis.fixture.work.context('progress',undefined,scene)),original);
  const result=beingProgress.targets.find(task=>task.id===checkId).result;
  assert.equal(result.id,'layout:result');
  assert.equal(result.summary,'手机端和桌面端均可预览，等待验收。');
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
  await peek.getByRole('button',{name:'D5 官网',exact:true}).waitFor();
  await peek.getByRole('button',{name:'制作首页',exact:true}).waitFor();
  await peek.screenshot({path:'test-results/work/d5-chat-task-window.png'});
  await peek.getByRole('button',{name:'引用到对话草稿'}).click();
  await compose.getByText('@检查布局').waitFor();
  assert((await compose.innerText()).includes('保留我的下一条草稿'));
  await compose.press('End');
  await compose.press('Space');
  await compose.pressSequentially('把移动端检查结果补到原任务');
  const followup=page.waitForRequest(request=>request.url().endsWith('/api/chat/stream')&&request.postData()?.includes('把移动端检查结果补到原任务'));
  await chat.locator('#send-btn').click();
  assert((await followup).postDataJSON().message.includes(checkId));
  await chat.getByText('已把移动端检查结果补到原任务。',{exact:true}).waitFor();
  const updated=await application.evaluate(async (_,id)=>JSON.parse(await globalThis.fixture.work.context(id)),checkId);
  assert(updated.item.notes.some(note=>note.text==='补充移动端检查结果'));
  await layoutLink.click();
  await peek.getByRole('button',{name:'引用到对话草稿'}).click();
  await compose.getByText('@检查布局').waitFor();
  await compose.press('End');
  await compose.press('Space');
  await compose.pressSequentially('验收这次布局检查 layout:result');
  const accept=page.waitForRequest(request=>request.url().endsWith('/api/chat/stream')&&request.postData()?.includes('验收这次布局检查'));
  await chat.locator('#send-btn').click();
  const acceptance=(await accept).postDataJSON().message;
  assert(acceptance.includes(checkId) && acceptance.includes('layout:result'));
  await chat.getByText('旧验收入口须由本人明确确认采用并完成。',{exact:true}).waitFor();
  const resultApproval=await page.evaluate(async id=>{
    const headers={'X-Being-Endpoint':'https://fixture.test/being','Content-Type':'application/json'};
    const url='beings://desktop/api/work/items/'+id;
    const item=await (await fetch(url,{headers})).json();
    const response=await fetch(url+'/acceptance',{method:'POST',headers,body:JSON.stringify({
      resultId:'layout:result',expectedVersion:item.planHistory?.at(-1)?.version || 1,
    })});
    return {before:item.stage,status:response.status,receipt:await response.json()};
  },checkId);
  assert.equal(resultApproval.before,'review');
  assert.equal(resultApproval.status,200,JSON.stringify(resultApproval.receipt));
  assert.equal(resultApproval.receipt.resultId,'layout:result');
  assert.equal(resultApproval.receipt.stage,'done');
  await layoutLink.click();
  await peek.getByText('任务 · 已完成').waitFor();
  await peek.getByRole('button',{name:'在事项中打开'}).click();
  await page.waitForFunction(id=>window.fixtureApp.work.itemId===id && window.fixtureApp.view==='work',checkId);
  await page.evaluate(()=>window.fixtureApp.closePlace());
  await receipt.scrollIntoViewIfNeeded();
  await page.emulateMedia({reducedMotion:'no-preference'});
  const homeId=await application.evaluate(async (_,scene)=>{
    const {work,homeTask}=globalThis.fixture;
    const run=JSON.parse(await work.context('run '+JSON.stringify({item_id:homeTask.id}),undefined,scene));
    if(run.task_id!=='sub_dock_0') throw Error(JSON.stringify(run));
    return homeTask.id;
  },original);
  await live.waitFor();
  assert.equal(await live.getAttribute('aria-expanded'),'false');
  await live.click();
  assert(await panel.locator('summary').filter({hasText:'制作首页'}).evaluate(el=>el.parentElement.open));
  await panel.getByRole('button',{name:'查看执行'}).waitFor();
  await panel.screenshot({path:'test-results/work/d5-chat-run-dock.png'});
  await page.screenshot({path:'test-results/work/d5-chat-run-context.png'});
  await panel.getByRole('button',{name:'查看执行'}).press('Escape');
  assert(await live.evaluate(el=>document.activeElement===el));
  await page.emulateMedia({reducedMotion:'reduce'});
  await application.evaluate(async (_,{scene,otherDirectory})=>{
    const {work}=globalThis.fixture;
    const {project}=JSON.parse(await work.context('add-project '+JSON.stringify({directory:otherDirectory}),undefined,scene));
    const extra=JSON.parse(await work.context('create '+JSON.stringify({title:'验证官网导航',executor:'internal',projectId:project.id}),undefined,scene));
    await work.context('run '+JSON.stringify({item_id:extra.id}),undefined,scene);
  },{scene:original,otherDirectory:directory});
  await chat.getByRole('button',{name:'正在执行 2'}).click();
  const homeGroup=panel.locator('li').filter({has:chat.locator('summary').filter({hasText:'制作首页'})}).first();
  await panel.locator('summary').filter({hasText:'验证官网导航'}).waitFor();
  assert.equal(await homeGroup.getByText('验证官网导航').count(),0);
  assert.equal(await panel.getByRole('button',{name:/切换任务/}).count(),0);
  const beforeAdding=await application.evaluate(async ()=>{
    const {work,homeTask}=globalThis.fixture;
    const {items}=await work.items.read('https://fixture.test/being');
    const children=items.filter(item=>item.projectId===homeTask.projectId);
    await work.context('create '+JSON.stringify({title:'补写交付说明',projectId:homeTask.projectId}));
    return {total:children.length,done:children.filter(item=>item.stage==='done').length};
  });
  assert.deepEqual(beforeAdding,{total:2,done:1});
  assert.equal(await panel.getByText('补写交付说明').count(),0,'unstarted project tasks stay out of the live dock');
  await application.evaluate(async (_,scene)=>{
    const {work,homeTask}=globalThis.fixture;
    await work.context('update '+JSON.stringify({...homeTask,item_id:homeTask.id,stage:'review'}),undefined,scene);
  },original);
  // A task phase and the executor's live state are independent.
  await homeGroup.locator('summary').filter({hasText:'正在执行'}).waitFor();
  await application.evaluate(async (_,scene)=>{
    const {work,homeTask}=globalThis.fixture;
    const fields={title:'废弃的首页方案',projectId:homeTask.projectId};
    const item=JSON.parse(await work.context('create '+JSON.stringify(fields),undefined,scene));
    await work.context('update '+JSON.stringify({...homeTask,...fields,item_id:item.id,stage:'cancelled'}),undefined,scene);
  },original);
  const projectTasks=await application.evaluate(async ()=>{
    const {work,homeTask}=globalThis.fixture;
    const {items}=await work.items.read('https://fixture.test/being');
    return items.filter(item=>item.projectId===homeTask.projectId);
  });
  assert.equal(projectTasks.length,4);
  assert.equal(projectTasks.filter(item=>item.stage==='done').length,1);
  assert.equal(projectTasks.filter(item=>item.stage==='cancelled').length,1);
  assert.equal(await panel.getByText('废弃的首页方案').count(),0);
  if (!await homeGroup.getByRole('button',{name:'查看原任务'}).isVisible()) await homeGroup.locator('summary').click();
  await homeGroup.getByRole('list',{name:'制作首页的步骤'}).getByRole('listitem').first().hover();
  await homeGroup.getByRole('button',{name:'查看原任务'}).click();
  await peek.getByRole('heading',{name:'制作首页',exact:true}).waitFor();
  await peek.getByRole('button',{name:'在事项中打开'}).click();
  await page.waitForFunction(id=>window.fixtureApp.work.itemId===id && window.fixtureApp.view==='work',homeId);
  assert(await panel.isHidden());
  await page.evaluate(()=>window.fixtureApp.closePlace());
  await application.evaluate(async (_,scene)=>{
    const {work,homeTask}=globalThis.fixture;
    await work.context('update '+JSON.stringify({...homeTask,item_id:homeTask.id,stage:'blocked'}),undefined,scene);
  },original);
  await layoutLink.click();
  await peek.getByRole('button',{name:'关闭工作小窗'}).click();
  assert(await panel.isHidden());
  await picker.selectOption(resultScene);
  await page.waitForFunction(id=>window.fixtureApp.snapshot.chatScene.scene_id===id,resultScene);
  assert.equal(await live.count(),0);
  const restored=page.waitForResponse(r=>r.url().endsWith('/api/work/progress') && r.request().headers()['x-work-scene']===original);
  await picker.selectOption(original);
  await restored;
  await split.getByText('查看拆分详情与选择').waitFor();
  await live.waitFor();
  assert(await panel.isHidden());
  await compose.fill('/work 整理访谈纪要');
  await chat.locator('#send-btn').click();
  const interview=chat.getByRole('region',{name:'Being 工作计划'}).last();
  await interview.getByRole('heading',{name:'整理访谈纪要'}).waitFor();
  assert.equal(await interview.getByRole('region',{name:'执行步骤'}).count(),0);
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
  assert(!interviewRequest.split('[客户端斜杠功能上下文]')[0].includes('【纳入的步骤】'));
  assert.match(interviewRequest,/引文可追溯（必选，人工确认）/);
  await chat.getByRole('region',{name:'任务确认记录'}).getByRole('button',{name:/访谈摘要/}).waitFor();
  assert(await interview.getByRole('status').filter({hasText:'已提交'}).isVisible());
  await compose.fill('/work 给 D5 官网做首页预览');
  await chat.locator('#send-btn').click();
  const quick=chat.getByRole('region',{name:'Being 工作计划'}).filter({hasText:'一个可浏览的首页'});
  await quick.getByRole('heading',{name:'D5 首页预览'}).waitFor();
  assert.equal(await quick.getByRole('button',{name:'编排画布'}).count(),0);
  const direct=page.waitForRequest(r=>r.url().endsWith('/api/chat/stream')&&r.postData()?.includes('请按此创建：D5 首页预览'));
  await quick.getByRole('button',{name:'创建任务',exact:true}).click();
  assert.match((await direct).postDataJSON().message,/页面范围[\s\S]*已跳过/);
  await chat.getByRole('region',{name:'任务确认记录'}).getByRole('button',{name:/D5 首页预览/}).waitFor();
  const singleTargets=await application.evaluate(async (_,scene)=>JSON.parse(await globalThis.fixture.work.context('progress',undefined,scene)).records.find(r=>r.title==='D5 首页预览').targets,original);
  assert.equal(singleTargets.length,1);
  assert.match(singleTargets[0].id,/^work_/);
  await compose.fill('/work 规划 D5 发布目标');
  await chat.locator('#send-btn').click();
  const partial=chat.getByRole('region',{name:'Being 工作计划'}).filter({hasText:'D5 发布'}).first();
  await partial.getByRole('button',{name:'让 Being 完善目标计划'}).click();
  const complete=chat.getByRole('region',{name:'Being 工作计划'}).filter({hasText:'准备站点'});
  await complete.getByTitle('查看计划详情').click();
  await complete.getByRole('button',{name:'创建目标',exact:true}).waitFor();
  assert(await panel.isHidden(),'an earlier task must not cover a new goal plan');
  await complete.getByRole('button',{name:'编排画布'}).click();
  const canvas=complete.getByLabel('步骤依赖图');
  await canvas.getByRole('button',{name:/等待步骤 1.*发布站点/}).click();
  const stepEditor=complete.getByRole('form',{name:'编辑执行步骤'});
  await stepEditor.getByLabel('步骤名称').fill('发布并检查官网');
  await stepEditor.getByRole('button',{name:'保存'}).click();
  await canvas.getByRole('button',{name:/等待步骤 1.*发布并检查官网/}).waitFor();
  await complete.screenshot({path:'test-results/work/d5-chat-plan-canvas.png'});
  assert.deepEqual(errors,[]);
  console.log('PASS: chat history, D5 plan choices, live Work activity, review results, task preview, follow-up on the original task and Work navigation');
} finally { await application?.close(); await rm(directory,{recursive:true,force:true}); }
