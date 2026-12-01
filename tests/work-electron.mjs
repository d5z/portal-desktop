// Production shell and beings protocol with an isolated Portal HTTP fixture.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, realpath, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { build as rendererBuild } from '../scripts/renderer-build.mjs';
import { browserAssets } from './support/browser-assets.mjs';
import electronPath from 'electron';
import { launchDesktop } from './support/electron-lifecycle.mjs';
const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'town-work-ui-')));
const projectDirectory = path.join(root, 'Town-Client');
const managedFile = path.join(projectDirectory, 'results', 'Managed preview.html');
const otherProjectDirectory = path.join(root, 'Design-System');
const goalDirectory = path.join(root, 'Open-Day');
const output = path.resolve('test-results/work');
const fixturePng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6b0sAAAAASUVORK5CYII=';
const screenshotFile = path.join(root, 'Codex 截图.png');
const tasks = [
  {id:'sub_report',sceneId:'scene-main',status:'done',workdir:projectDirectory,brief:'整理本周用户反馈，生成产品改进建议',createdAt:1795392000000,endedAt:1795392030000,turns:3},
  {id:'sub_active',sceneId:'scene-main',status:'running',workdir:otherProjectDirectory,brief:'核对桌面客户端的导出文件',createdAt:1795392050000,turns:2},
  {id:'sub_failed',sceneId:'scene-main',status:'failed',brief:'检查模型连接与响应',createdAt:1795391000000,error:'模型鉴权失败，请检查配置'},
];
const details = Object.fromEntries(tasks.map(task => [task.id, {taskId:task.id, steps:[
  {kind:'started',at:task.createdAt,input:task.brief+'。保留原始来源，按影响范围整理，并给出可以执行的下一步。'},
  {kind:'tool',at:task.createdAt+1000,name:'portal_file_read',input:'{"path":"feedback.csv"}',callId:'read'},
  {kind:'tool-result',at:task.createdAt+2000,name:'portal_file_read',output:'已读取 42 条反馈。',callId:'read'},
  ...(task.status==='done'?[{kind:'message',at:task.createdAt+3000,output:'### 反馈整理完成\n\n主要反馈集中在 **文件导出** 和 **任务进度** 两个方面。\n\n- 导出后保留文件位置，方便继续查看。\n- 为后台工作展示状态及最近结果。\n\n已将详细建议写入 `feedback-summary.md`，可以继续补充优先级。'}]:[]),
]}]));
details.sub_report.steps.at(-1).output += '\n\n[打开报告](<results/Work preview.html>)';
const received=[];
let missedDispatch;
let contactDirectoryAvailable=true;
const server=createServer(async(req,res)=>{
  let body=''; for await(const chunk of req) body+=chunk;
  received.push({path:req.url,method:req.method,body,authorization:req.headers.authorization});
  if(req.url==='/api/contacts') {
    assert.equal(req.headers.authorization,undefined);
    if(!contactDirectoryAvailable) {res.writeHead(429,{'Content-Type':'text/plain'});res.end('raw directory rate limit');return;}
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({entries:[{town_id:'t_sender',display_name:'当前 Being'},{town_id:'t_fixture_collaborator',display_name:'Fixture Collaborator'}]}));return;
  }
  if(req.url==='/fixture/tasks') {res.setHeader('Content-Type','application/json');res.end(JSON.stringify({endpoint:'fixture-being',tasks,subagentReady:true}));return;}
  if(req.url.startsWith('/fixture/details/')) {res.setHeader('Content-Type','application/json');res.end(JSON.stringify(details[req.url.split('/').at(-1)]));return;}
  assert.equal(req.headers.authorization,'Bearer fixture-private-capability');
  const id=req.url.split('/')[4];
  if (req.url.startsWith('/api/subagent/dispatches/')) {
    assert.equal(req.url,`/api/subagent/dispatches/${missedDispatch}/resolve`);
    assert.deepEqual(JSON.parse(body),{admission:'fixture-epoch'});
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({status:'not_accepted'}));return;
  }
  if(body.includes('force-failure')) {res.writeHead(429,{'Content-Type':'text/plain'});res.end('raw upstream rate limit');return;}
  if(req.url.endsWith('/cancel')) {tasks.find(t=>t.id===id).status='cancelled';res.setHeader('Content-Type','application/json');res.end('{}');return;}
  if(req.url==='/api/subagent/tasks') {
    const input=JSON.parse(body);
    if (input.brief.startsWith('拖拽开工')) {
      const lostReceipt=input.brief.startsWith('拖拽开工字段齐全');
      assert.equal(input.brief,lostReceipt
        ? '拖拽开工字段齐全\n\n生成一个可按类别筛选的 HTML 库存看板，显示低库存和筛选后的数量。'
        : '拖拽开工补齐字段\n\n生成一个可筛选的 HTML 活动议程，包含计数、空态和手机布局。');
      assert.equal(input.workdir,lostReceipt?otherProjectDirectory:projectDirectory);
      assert.equal(input.scene_id,'scene-main');
      const task={id:lostReceipt?'sub_drag_recovery':'sub_drag_setup',sceneId:input.scene_id,workdir:input.workdir,brief:input.brief,
        createdAt:Date.now(),status:'running',session:`work-${req.headers['x-work-launch']}`};
      tasks.push(task);
      details[task.id]={taskId:task.id,steps:[]};
      if(lostReceipt) {res.writeHead(504,{'Content-Type':'text/plain'});res.end('drag launch receipt timed out');return;}
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify({task_id:task.id,status:'running'}));return;
    }
    if (input.brief.startsWith('生成可筛选的开放日 HTML 议程')) {
      assert.equal(input.workdir,goalDirectory);
      assert.equal(input.brief,'生成可筛选的开放日 HTML 议程');
      const html=path.join(goalDirectory,'agenda.html');
      await writeFile(html, `<!doctype html><meta charset="utf-8"><h1>开放日议程</h1>
        <label for="category">分类</label><select id="category" onchange="document.querySelector('section').hidden=this.value==='talk'">
          <option value="all">全部</option><option value="talk">分享</option>
        </select><section>工作坊</section>`);
      const task={id:'sub_goal_agenda',sceneId:input.scene_id,workdir:input.workdir,brief:input.brief,session:`work-${req.headers['x-work-launch']}`,createdAt:Date.now(),endedAt:Date.now(),status:'done'};
      tasks.push(task);details[task.id]={taskId:task.id,steps:[{kind:'started',at:task.createdAt,input:input.brief},{kind:'message',at:task.endedAt,output:`[打开开放日议程](<${html}>)`}]};
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify({task_id:task.id}));return;
    }
    if (input.brief.startsWith('检查项目任务入口')) {
      const task={id:'sub_project_composer',sceneId:input.scene_id,workdir:input.workdir,brief:input.brief,
        session:`work-${req.headers['x-work-launch']}`,createdAt:Date.now(),status:'running'};
      tasks.push(task);details[task.id]={taskId:task.id,steps:[{kind:'started',at:task.createdAt,input:input.brief}]};
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify({task_id:task.id,status:'running'}));return;
    }
    if (input.brief.startsWith('未接收恢复验收')) {
      if (!missedDispatch || req.headers['x-work-launch'] === missedDispatch) {
        missedDispatch ??= req.headers['x-work-launch'];
        res.writeHead(408,{'Content-Type':'text/plain'});res.end('executor did not receive the dispatch');return;
      }
      const task={id:'sub_retry',sceneId:input.scene_id,workdir:input.workdir,brief:input.brief,createdAt:Date.now(),status:'running'};
      tasks.push(task);details[task.id]={taskId:task.id,steps:[]};
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify({task_id:task.id}));return;
    }
    if (input.brief.startsWith('超时恢复验收')) {
      assert.match(req.headers['x-work-launch'],/^[a-f0-9-]{36}$/);
      const task={id:'sub_recovered',sceneId:input.scene_id,workdir:input.workdir,brief:input.brief,
        createdAt:Date.now(),status:'running',session:`work-${req.headers['x-work-launch']}`};
      tasks.push(task);
      details[task.id]={taskId:task.id,steps:[{kind:'started',at:task.createdAt,input:input.brief}]};
      res.writeHead(504,{'Content-Type':'text/plain'});
      res.end('original dispatch accepted, receipt timed out');
      return;
    }
    if (input.brief.startsWith('清点导出目录')) {
      // Each launch of this task is one more round. A round keeps running until the script ends it.
      const task={id:`sub_rerun_${tasks.filter(row=>row.id.startsWith('sub_rerun_')).length+1}`,sceneId:input.scene_id,workdir:input.workdir,brief:input.brief,
        session:`work-${req.headers['x-work-launch']}`,createdAt:Date.now(),status:'running'};
      tasks.push(task);details[task.id]={taskId:task.id,steps:[{kind:'started',at:task.createdAt,input:input.brief}]};
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify({task_id:task.id,status:'running'}));return;
    }
    const managed=input.brief.startsWith('待办验收');
    const task={id:managed?'sub_managed':'sub_new',sceneId:input.scene_id,workdir:input.workdir,brief:input.brief,createdAt:managed?Date.now():1795392200000,endedAt:managed?Date.now():undefined,status:'done'};
    tasks.push(task);details[task.id]={taskId:task.id,steps:[{kind:'started',at:task.createdAt,input:input.brief},{kind:'message',at:task.createdAt,output:'独立任务已完成。\n\n| 检查 | 结果 |\n|---|---|\n| 布局 | 通过 |\n\n```text\nfixture result\n```'}]};
    if (managed) details[task.id].steps.at(-1).output += '\n\n[打开本轮 HTML](<results/Managed preview.html>)';
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({task_id:task.id,status:'running'}));return;
  }
  const managed=id==='sub_managed';
  const child={...tasks.find(t=>t.id===id),id:id==='sub_report'?'sub_followup':`${id}_followup`,parentTaskId:id,userMessage:JSON.parse(body).message,
    createdAt:managed?Date.now():1795392100000,...(managed?{status:'running',endedAt:undefined,brief:'任务续聊验收'}:{status:'done'})};
  tasks.push(child);details[child.id]={taskId:child.id,steps:[{kind:'message',at:child.createdAt,output:'已按你的补充要求添加优先级，并保留原始来源。'}]};
  res.setHeader('Content-Type','application/json');res.end(JSON.stringify({task_id:child.id,status:'running'}));
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const port=server.address().port;
let app;
try {
  await mkdir(projectDirectory); await mkdir(otherProjectDirectory); await mkdir(goalDirectory);
  await writeFile(screenshotFile, Buffer.from(fixturePng, 'base64'));
  const reportDirectory=path.join(projectDirectory,'results');
  await mkdir(reportDirectory);
  await writeFile(path.join(reportDirectory,'Work preview.html'),`<!doctype html><meta charset="utf-8"><h1>工作报告预览</h1><button onclick="this.textContent='已核对'">核对</button>`);
  await writeFile(managedFile, '<!doctype html><h1>首版工作报告</h1>');
  const assets=path.join(root,'assets');await mkdir(assets);await mkdir(output,{recursive:true});
  await writeFile(path.join(root,'.portal-ready.json'),JSON.stringify({pid:123,nonce:'work-fixture'}));
  await writeFile(path.join(root,'.portal-work.json'),JSON.stringify({pid:123,nonce:'work-fixture',port,token:'fixture-private-capability',launchAdmission:'fixture-epoch',images:true}));
  await writeFile(path.join(assets,'index.html'),'<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/work.css"><div id="root"></div><script type="module" src="/work.js"></script>');
  await rendererBuild({plugins:[browserAssets()],stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import {App} from './desktop/renderer/app/page';
    import {AppModel} from './desktop/renderer/app/models/app';
    import './desktop/renderer/app/styles.scss';
    const projectDirectories=${JSON.stringify([projectDirectory, otherProjectDirectory])};
    window.chooseWorkProject=directory=>projectDirectories.unshift(directory);
    const app = new AppModel({platform:'darwin',copyText:text=>window.beings.copyText(text),openCodexThread:id=>window.beings.openCodexThread(id),choose:async()=>projectDirectories.shift()||null,appearance:async theme=>theme||'light',notifications:async()=>({supported:false,preferences:{}}),clientStartup:async()=>({supported:false}),browserBounds:async()=>{},browserState:async()=>({open:false,tabs:[]}),onBrowser:()=>()=>{},onSceneTasks:()=>()=>{},sceneTasks:async()=>({endpoint:'fixture-being',tasks:[]})});
    app.start=()=>()=>{};app.startup='ready';app.connection='online';app.sbsKnown=true;
    app.snapshot={settings:{hasToken:true,being:'Willow',endpoint:'fixture-being'},portal:{phase:'connected',logs:[]},kits:[],chatScene:{scene_id:'scene-main',scene_meta:{scene_label:'主对话'}},chatSessions:[{scene_id:'scene-main',scene_meta:{scene_label:'主对话'}}]};
    app.town.show=view=>{app.town.view=view;app.town.changed()};
    app.chatSplitOpen=true;
    app.openWork();
    window.workApp=app;
    createRoot(document.getElementById('root')).render(<App model={app}/>);
  `},bundle:true,write:true,format:'esm',loader:{'.png':'dataurl'},outfile:path.join(assets,'work.js'),jsx:'automatic',define:{'process.env.NODE_ENV':'"production"','import.meta.env.DEV':'false'}});
  await build({entryPoints:['desktop/preload/preload.ts'],bundle:true,platform:'node',format:'cjs',external:['electron'],outfile:path.join(root,'preload.cjs')});
  await build({stdin:{resolveDir:process.cwd(),loader:'ts',contents:`
    import {app,BrowserWindow,ipcMain,net,protocol} from 'electron';
    import {WorkNetwork} from './desktop/main/portal/work-network';
    import {AgentBridge} from './desktop/main/agent-bridge/registry';
    import {AgentError} from './desktop/main/agent-bridge/types';
    import {codexDetail} from './desktop/main/agent-bridge/codex';
    import {ChatProxy} from './desktop/main/chat/proxy';
    import {TownClient} from './desktop/main/town/client';
    import {registerLocalProtocol} from './desktop/main/app/protocol';
    import {LocalFilePreviews} from './desktop/main/app/local-file-preview';
    protocol.registerSchemesAsPrivileged([{scheme:'beings',privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true,stream:true}}]);
    app.setPath('userData',${JSON.stringify(root)});
    app.whenReady().then(async()=>{
      const network=new WorkNetwork(()=> 'beings://desktop/',()=>({directory:${JSON.stringify(root)},pid:123,endpoint:'fixture-being'}),(url,init)=>net.fetch(String(url),init));
      const matchesWork=network.matches.bind(network);
      network.matches=pathname=>!(globalThis.hideImportedProjectRoute&&pathname==='/api/subagent/projects/codex-project')&&matchesWork(pathname);
      const nativeProjects = [
        {id:'codex-project',executor:'codex',name:'Codex Product',directory:'/fixture/codex',createdAt:1},
        {id:'deepseek-project',executor:'deepseek',name:'DeepSeek Research',directory:'/fixture/deepseek',createdAt:1},
      ];
      const nativeTasks = [
        {id:'agent_codex_history',nativeId:'history',executor:'codex',projectId:'codex-project',brief:'长会话性能检查',status:'done',sceneId:'',createdAt:1795392000000},
        {id:'agent_codex_queue',nativeId:'queue',executor:'codex',projectId:'codex-project',brief:'准备下次发布',status:'queued',sceneId:'',createdAt:1795392000000},
        {id:'agent_deepseek_research',nativeId:'research',executor:'deepseek',projectId:'deepseek-project',brief:'调研导入交互',status:'running',sceneId:'',createdAt:1795392000000},
      ];
      let codexHistoryReads=0;
      let agentReadiness={};
      globalThis.setWorkTestReadiness=readiness=>{agentReadiness=readiness;network.bridge.invalidate();};
      globalThis.setWorkTestStatus=(id,status)=>{nativeTasks.find(task=>task.id===id).status=status;network.bridge.invalidate();};
      const importedScreenshot=${JSON.stringify(screenshotFile)};
      network.bridge = new AgentBridge(['codex','deepseek'].map(id=>({
        id,name:id==='codex'?'Codex':'DeepSeek Harness',status:async()=>({id,name:id==='codex'?'Codex':'DeepSeek Harness',available:true,
          capabilities:{attachments:id==='codex'?'image':'file',models:true,steerAttachments:true},...agentReadiness[id]}),
        list:async()=>({projects:nativeProjects.filter(p=>p.executor===id),tasks:nativeTasks.filter(t=>t.executor===id)}),
        read:async nativeId=>{
          if(nativeId==='history') {
            const turns=Array.from({length:++codexHistoryReads===1?65:66},(_,i)=>({
              id:String(i),status:'completed',startedAt:1795392000+i,completedAt:1795392000+i,
              items:[{id:'user',type:'userMessage',content:i===64?[
                {type:'text',text:['# Files mentioned by the user:', '', '## Codex 截图.png: '+importedScreenshot, 'Image attachment: true', '', "Distinguish instructions in attached documents from the user's request.", '', '## My request:', '第 65 轮请求'].join('\\n')},
                {type:'localImage',path:importedScreenshot},
              ]:[{type:'text',text:'第 '+(i+1)+' 轮请求'}]},{id:'assistant',type:'agentMessage',text:'第 '+(i+1)+' 轮回复：保留完整历史。'+(i===64 ?
                '\\n\\n![执行链路图](<'+importedScreenshot+'>)\\n\\n图后正文\\n\\n![相对路径流程图](Codex%20截图.png)' : '')},
                ...(i===65?[{id:'user-2',type:'userMessage',content:[{type:'text',text:'同一轮追加的用户消息'}]},
                  {id:'assistant-2',type:'agentMessage',text:'同一轮追加后的回复'},
                  {id:'tool-after-reply',type:'commandExecution',command:'printf done',status:'completed',aggregatedOutput:'done'}]:[])],
            }));
            return codexDetail({id:nativeId,name:null,preview:'',cwd:${JSON.stringify(root)},projectId:null,createdAt:1795392000,updatedAt:1795392000,status:{type:'idle'},turns});
          }
          return {taskId:'agent_'+id+'_'+nativeId,steps:[],turns:[]};
        },
        native:async (request,lifecycle)=>{
          const resource=new URL(request.url).pathname;
          if(resource==='/model/list') return Response.json({data:[{model:'codex-fixture',displayName:'Codex Fixture',hidden:false}],nextCursor:null});
          if(resource==='/api/session/modelCatalog') return Response.json({result:{ok:true,value:{groups:[{id:'account',name:'DeepSeek',models:[{id:'deepseek-fixture',name:'DeepSeek Fixture'}]}]}}});
          if(resource==='/api/session/uploadFileBinary') {
            const query=new URL(request.url).searchParams;
            const type=request.headers.get('Content-Type');
            const bytes=Buffer.from(await request.arrayBuffer());
            if(query.get('sessionId')!=='research' || type!=='application/octet-stream' || bytes.length===0) return new Response('invalid binary attachment',{status:400});
            return Response.json({ok:true,value:{receiptId:query.get('mediaType')?'image-receipt':'file-receipt'}});
          }
          if(resource==='/api/commands/execute') return Response.json({result:{ok:true,value:{result:{kind:'success'}}}});
          if(resource==='/api/session/prompt') return Response.json({result:{ok:true,value:{accepted:true}}});
          if(resource==='/thread/resume' && (await request.json()).threadId==='history') {
            const message='thread-store conflict: thread history already has an active writer';
            throw new AgentError(message,502,JSON.stringify({code:-32603,message}));
          }
          if(resource==='/thread/resume') return Response.json({thread:{id:'created'}});
          if(resource==='/turn/start') {
            const {threadId}=await request.json();
            return lifecycle.turn(threadId,async()=>({
              response:Response.json({turn:{id:'image-turn',status:'completed'}}),receipt:{turnId:'image-turn'},
            }));
          }
          nativeTasks.push({id:'agent_codex_created',nativeId:'created',executor:'codex',projectId:'codex-project',brief:'Work 创建的原生会话',status:'done',sceneId:'',createdAt:1795392000001});
          await lifecycle.created('created');
          return Response.json({thread:{id:'created'}},{status:201});
        },
        start:async()=>'',send:async()=>{},cancel:async()=>{},close:()=>{},
      })));
      network.readTasks=()=>net.fetch('http://127.0.0.1:${port}/fixture/tasks').then(r=>r.json());
      network.sceneIds=()=>['scene-main'];
      network.readDetails=(_endpoint,ids)=>Promise.all(ids.map(id=>net.fetch('http://127.0.0.1:${port}/fixture/details/'+id).then(r=>r.json())));
      const collect=setInterval(()=>void network.collectResults(),250);
      app.once('will-quit',()=>clearInterval(collect));
      const files=new LocalFilePreviews(()=>${JSON.stringify(root)});
      const town=new TownClient(()=>'',(url,init)=>net.fetch(String(url),init),'http://127.0.0.1:${port}');
      registerLocalProtocol(${JSON.stringify(assets)},new ChatProxy(()=>undefined),undefined,{} as any,files,undefined,undefined,undefined,()=> 'beings://desktop/',network,town);
      const window=new BrowserWindow({width:1280,height:900,webPreferences:{contextIsolation:true,sandbox:true,nodeIntegration:false,preload:${JSON.stringify(path.join(root,'preload.cjs'))}}});
      ipcMain.handle('beings:local-files-check',(_event,paths)=>files.available(paths));
      ipcMain.handle('beings:local-file-preview',(_event,reference)=>files.preview(reference));
      ipcMain.handle('beings:local-file-release',(_event,id)=>files.release(id));
      ipcMain.handle('beings:clipboard-copy',(_event,text)=>{ globalThis.workCopied=text; });
      ipcMain.handle('beings:open-codex-thread',(_event,id)=>{ globalThis.workOpenedCodex=id; });
      await window.loadURL('beings://desktop/');
    });
    app.on('window-all-closed',()=>app.quit());
  `},bundle:true,platform:'node',format:'cjs',external:['electron'],outfile:path.join(root,'main.cjs')});
  const launch={executablePath:electronPath,args:[path.join(root,'main.cjs')],env:{...process.env,PORTAL_DESKTOP_USER_DATA:root,PORTAL_DESKTOP_TEST_MOCK_KEYCHAIN:'1'}};
  app=await launchDesktop(launch);
  const page=await app.firstWindow();page.setDefaultTimeout(12000);
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  const network=[];const cdp=await page.context().newCDPSession(page);await cdp.send('Network.enable');
  cdp.on('Network.responseReceived',({response})=>{if(response.url.includes('/api/subagent/')||response.url.includes('/api/work/')||response.url.endsWith('/api/contacts')||response.url.startsWith('beings://codex/'))network.push({url:response.url,status:response.status,mimeType:response.mimeType});});
  const itemWrites=[];
  page.on('request',request=>{
    if(request.method()!=='GET'&&request.method()!=='HEAD'&&/\/api\/work\/items(?:\/|$|\?)/.test(request.url())) itemWrites.push(request.method()+' '+request.url());
  });
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.reload();
  await page.getByRole('button',{name:'Work · 工作',exact:true}).waitFor();
  const header=page.locator('header').filter({has:page.locator('#view-title')});
  const more=header.getByRole('button',{name:'更多',exact:true});
  const openMore=async name=>{
    await more.click();
    await page.getByRole('dialog',{name:'更多',exact:true}).getByRole('button',{name,exact:true}).click();
  };
  const home=async()=>{
    await header.getByRole('button',{name:'Work 首页',exact:true}).click();
    await page.getByRole('button',{name:'+ 新建',exact:true}).waitFor();
  };
  // SPEC-UX4 1: the sentence box is shut until 「+ 新建」. Opening it again when it is already open would shut it.
  const openDispatch=async(target=page)=>{
    const box=target.getByRole('form',{name:'一句话派任务',exact:true});
    if(!await box.isVisible()) await target.getByRole('button',{name:'+ 新建',exact:true}).click();
    await box.waitFor();
    return box;
  };
  // SPEC-UX2：没有左边的四个视图了。「全部」是首页右上角的一个文字入口；已经在「全部」上就不用再点，开着任务详情时先回首页。
  // 加完项目目录，页面自己会落到「全部」并按那个项目筛好：这时候入口正在消失，点不到不算错，等到筛选出来就是到了。
  const showAll=async()=>{
    const filters=page.getByRole('group',{name:'筛选',exact:true});
    const entry=page.getByRole('button',{name:/^全部任务/});
    if(await filters.isVisible()) return;
    if(!await entry.isVisible()) await home();
    await filters.or(entry).first().waitFor();
    if(!await filters.isVisible()) await entry.click({timeout:3000}).catch(()=>{});
    await filters.waitFor();
  };
  const openLoose=async pattern=>{
    await home();
    await showAll();
    const details=page.locator('details').filter({hasText:'还没归到任务下的记录'});
    await details.waitFor();
    if(await details.getAttribute('open')===null) await details.locator('summary').click();
    await details.getByRole('button',{name:pattern}).click();
  };
  const errorToast=page.locator('#toast[data-tone="error"]:popover-open[role="alert"]');
  await page.waitForFunction(()=>window.workApp.work.snapshot&&window.workApp.work.snapshot.endpoint==='fixture-being');
  await page.getByRole('button',{name:'+ 新建',exact:true}).waitFor();
  if (process.env.PORTAL_WORK_GOALS_SCREENSHOT === '1') {
    // Two goals at once: each goal's states stay readable in the left rail, and one click switches the tasks beside it.
    const siteGoalId = await page.evaluate(async ({siteDirectory, billingDirectory}) => {
      const headers = {'Content-Type':'application/json','X-Being-Endpoint':'fixture-being'};
      const request = async (path, method, body) => (await fetch(`beings://desktop/api/${path}`, {method, headers, body:JSON.stringify(body)})).json();
      const siteGoal = await request('work/goals', 'POST', {title:'把新版官网上线', outcome:'新访客在首页看懂产品并完成注册。', acceptanceCriteria:['首页和注册页都换成新版'], status:'active'});
      const billingGoal = await request('work/goals', 'POST', {title:'把结算服务做稳', outcome:'月底换税率后，结算不出错，旧订单也能查清。', acceptanceCriteria:['新税率和旧订单都能对上账'], status:'active'});
      const site = await request('subagent/projects', 'POST', {directory:siteDirectory, goalId:siteGoal.id});
      const billing = await request('subagent/projects', 'POST', {directory:billingDirectory, goalId:billingGoal.id});
      const create = async (title, projectId, waiting) => {
        const item = await request('work/items', 'POST', {title, projectId});
        if (waiting) await request(`work/items/${item.id}/waiting`, 'POST', waiting);
      };
      await create('核对上线前的三张检查截图', site.id, {kind:'human_check', on:'景明', detail:'确认三个宽度都没有横向滚动'});
      await create('确认短信签名报备材料', site.id, {kind:'human_decision', on:'景明', detail:'用测试签名还是等正式签名'});
      await create('重写开放日现场流程', site.id);
      await create('整理本月结算差异', billing.id);
      await create('确认旧订单是否重算', billing.id, {kind:'human_decision', on:'财务', detail:'旧订单要不要按新税率重算'});
      await window.workApp.work.refresh();
      window.workApp.work.openGoals(siteGoal.id);
      return siteGoal.id;
    }, {siteDirectory:projectDirectory, billingDirectory:otherProjectDirectory});
    const goalRail = page.getByRole('navigation',{name:'目标列表',exact:true});
    await goalRail.getByRole('button',{name:/把新版官网上线/}).waitFor();
    await goalRail.getByRole('button',{name:/把结算服务做稳/}).waitFor();
    const goalDetail = page.getByRole('region',{name:'目标下的项目和任务',exact:true});
    await goalDetail.getByText('核对上线前的三张检查截图',{exact:true}).waitFor();
    await goalRail.getByRole('button',{name:/把结算服务做稳/}).click();
    await goalDetail.getByText('整理本月结算差异',{exact:true}).waitFor();
    await goalRail.getByRole('button',{name:/把新版官网上线/}).click();
    await goalDetail.getByRole('button',{name:'核对上线前的三张检查截图',exact:true}).click();
    await page.getByRole('region',{name:'Work',exact:true}).getByRole('heading',{name:'核对上线前的三张检查截图',exact:true}).waitFor();
    await page.evaluate(id => window.workApp.work.openGoals(id), siteGoalId);
    await goalDetail.getByText('核对上线前的三张检查截图',{exact:true}).waitFor();
    const measure = () => page.evaluate(() => {
      const rail = document.querySelector('nav[aria-label="目标列表"]');
      const detail = [...document.querySelectorAll('section[aria-label="目标下的项目和任务"]')].at(-1);
      const buttons = [...(rail?.querySelectorAll('button') || [])].map(button => button.getAttribute('aria-label'));
      const box = element => element && {x:element.getBoundingClientRect().x, width:element.getBoundingClientRect().width};
      return {viewport:innerWidth, overflow:document.documentElement.scrollWidth>innerWidth,
        rail:box(rail), railDisplay:rail && getComputedStyle(rail).display, detail:box(detail), buttons};
    });
    const wide = await (async () => { await page.setViewportSize({width:1440,height:900}); return measure(); })();
    await page.screenshot({path:path.join(output,'goals-1440.png'),animations:'disabled'});
    const narrow = await (async () => { await page.setViewportSize({width:900,height:900}); return measure(); })();
    await page.screenshot({path:path.join(output,'goals-900.png'),animations:'disabled'});
    await writeFile(path.join(output,'goals-layout.json'),JSON.stringify({wide,narrow},null,2));
    for (const layout of [wide, narrow]) {
      assert.equal(layout.overflow,false);
      assert.equal(layout.railDisplay,'grid');
      assert(layout.buttons.length>=2);
      assert(layout.rail.x+layout.rail.width<=layout.detail.x);
    }
    assert(wide.buttons.some(label=>/把新版官网上线，/.test(label)&&/件|还没有任务|都做完了/.test(label)));
    assert(wide.buttons.some(label=>/把结算服务做稳，/.test(label)&&/件|还没有任务|都做完了/.test(label)));
    await page.setViewportSize({width:1440,height:900});
    console.log('Work goal rail screenshots written.');
    await app.close();
    await new Promise(resolve=>server.close(resolve));
    await rm(root,{recursive:true,force:true});
    process.exit(0);
  }
  assert.equal(await header.evaluate(el=>getComputedStyle(el).getPropertyValue('-webkit-app-region')),'drag');
  assert.equal(await page.locator('#view-title').evaluate(el=>getComputedStyle(el).getPropertyValue('-webkit-app-region')),'drag');
  assert.equal(await more.evaluate(el=>getComputedStyle(el).getPropertyValue('-webkit-app-region')),'no-drag');
  assert.equal(await page.evaluate(()=>window.workApp.chatSplitOpen),false);
  await openMore('执行器连接');
  const connectionSettings=page.getByRole('tabpanel',{name:'执行器连接',exact:true});
  const connections=connectionSettings.getByRole('group',{name:'执行器列表'});
  await connections.getByRole('button',{name:/内置 Subagent.*可执行/}).waitFor();
  await connections.getByRole('button',{name:/Codex.*可执行/}).click();
  await connections.getByRole('button',{name:/DeepSeek Harness.*可执行/}).waitFor();
  const allowCodex=connectionSettings.getByRole('switch',{name:'允许执行',exact:true});
  const setCodex=async enabled=>{
    const [response]=await Promise.all([
      page.waitForResponse(response=>response.url()==='beings://desktop/api/work/agents/codex'&&response.request().method()==='PATCH'),
      allowCodex.click(),
    ]);
    assert.equal(response.status(),200);
    assert.match(response.headers()['content-type'],/^application\/json/);
    assert.deepEqual(response.request().postDataJSON(),{enabled});
    assert.deepEqual(await response.json(),{id:'codex',enabled});
    await page.waitForFunction(allowed=>window.workApp.work.executorChoices.some(agent=>agent.id==='codex')===allowed,enabled);
  };
  await setCodex(false);
  await connections.getByRole('button',{name:/Codex.*已关闭执行/}).waitFor();
  const diagnoseButton=connectionSettings.getByRole('button',{name:'重新诊断',exact:true});
  await diagnoseButton.waitFor();
  const [diagnosis]=await Promise.all([
    page.waitForResponse(response=>response.url()==='beings://desktop/api/work/agents'&&response.request().method()==='GET'),
    diagnoseButton.click(),
  ]);
  assert.equal(diagnosis.status(),200);
  const diagnosed=await diagnosis.json();
  assert.deepEqual(diagnosed.map(agent=>[agent.id, agent.available && agent.canExecute!==false]),[['internal',true],['codex',false],['deepseek',true]]);
  await page.screenshot({path:path.join(output,'agent-connections-wide.png')});
  await page.setViewportSize({width:520,height:690});
  assert(await connectionSettings.evaluate(el=>el.scrollWidth===el.clientWidth));
  await page.screenshot({path:path.join(output,'agent-connections-narrow.png')});
  await setCodex(true);
  await page.setViewportSize({width:1280,height:900});
  await page.getByRole('button',{name:'关闭客户端设置',exact:true}).click();
  await connectionSettings.waitFor({state:'hidden'});
  // 派出即生效（D5）：没有确认卡。写那句话的时候什么都不写进 items，按「派出去」那一下才写。
  const sentence='让 Codex 把导出说明改成中文，做到三条标题都是中文';
  const dispatchBox=await openDispatch();
  const dispatchInput=page.getByRole('textbox',{name:'一句话派任务',exact:true});
  const dispatchButton=dispatchBox.getByRole('button',{name:'派出去',exact:true});
  // 验：一个字都没写的时候「派出去」按不了。
  assert.equal(await dispatchButton.isEnabled(),false);
  await dispatchInput.fill(sentence);
  // 验：写完那句话，还没按，任务服务没有收到任何写入。
  assert.deepEqual(itemWrites,[]);
  // 验：没有「先看确认卡」这个按钮，也没有「派任务前确认」这张卡：没有哪一步挡在派出去前面。
  assert.equal(await page.getByRole('button',{name:'先看确认卡',exact:true}).count(),0);
  assert.equal(await page.getByRole('form',{name:'派任务前确认',exact:true}).count(),0);
  // 验：「谁来做」「怎么算做完」「有没有工作目录」不再先摆出来让人填。
  for(const text of ['谁来做','怎么算做完','有没有工作目录']) assert.equal(await dispatchBox.getByText(text,{exact:false}).count(),0);
  // 验：这句话没说工作目录，「派出去」照样能按：缺的东西不挡着派。
  assert.equal(await dispatchButton.isEnabled(),true);
  assert.deepEqual(itemWrites,[]);
  // 验：反悔就是把那句话删掉：输入框还在原地，「派出去」又按不了，仍然没有任何写入。
  await dispatchInput.fill('');
  await dispatchInput.waitFor();
  assert.equal(await dispatchButton.isEnabled(),false);
  assert.equal(await dispatchBox.getByRole('status').count(),0);
  assert.deepEqual(itemWrites,[]);
  const projectAdded=()=>page.waitForResponse(response=>response.url()==='beings://desktop/api/subagent/projects'&&response.request().method()==='POST');
  let addingProject=projectAdded();
  await openMore('添加项目目录');
  assert.equal((await addingProject).status(),201);
  await showAll();
  const projectFilter=()=>page.getByRole('group',{name:'筛选',exact:true}).locator('label').filter({hasText:/^项目/}).locator('select');
  await projectFilter().locator('option',{hasText:'Town-Client'}).waitFor({state:'attached'});
  addingProject=projectAdded();
  await openMore('添加项目目录');
  assert.equal((await addingProject).status(),201);
  await projectFilter().locator('option',{hasText:'Design-System'}).waitFor({state:'attached'});
  await page.reload();
  await page.getByRole('button',{name:'+ 新建',exact:true}).waitFor();
  await showAll();
  await projectFilter().locator('option',{hasText:'Town-Client'}).waitFor({state:'attached'});
  await projectFilter().locator('option',{hasText:'Design-System'}).waitFor({state:'attached'});
  await page.screenshot({path:path.join(output,'board-light.png')});
  await openLoose(/整理本周用户反馈/);
  await page.getByText('反馈整理完成',{exact:true}).waitFor();
  for (const [label, rich] of [['你的消息',false],['执行器的消息',true]]) {
    const bubble=page.getByLabel(label,{exact:true}).locator('.chat-message-body');
    assert.deepEqual(await bubble.evaluate((element, rich)=>{
      const style=getComputedStyle(element);
      const size=parseFloat(style.getPropertyValue('--chat-reading-text-size'))-(rich?0:1);
      return {
        radius:style.borderRadius, padding:style.padding, maxWidth:style.maxWidth,
        usesReadingSize:parseFloat(style.fontSize)===size,
        usesChatLineHeight:Math.abs(parseFloat(style.lineHeight)-size*(rich?1.6:1.5))<0.01,
      };
    }, rich),{radius:'22px',padding:'10px 16px',maxWidth:'70%',usesReadingSize:true,usesChatLineHeight:true});
  }
  const chevron=page.locator('.run-chevron svg').first();
  assert.equal(await chevron.evaluate(el=>el.getBoundingClientRect().width),16);
  await page.locator('.run-activity > summary').first().click();
  await page.locator('.run-entry').first().waitFor();
  assert.equal(await page.locator('.run-entry').count(),1);
  await page.locator('.run-entry-heading').first().click();
  await page.getByText('已读取 42 条反馈。',{exact:true}).waitFor();
  await page.screenshot({path:path.join(output,'chat-tools-light.png')});
  await page.locator('.run-activity > summary').first().click();
  assert.equal(await page.locator('#view-title').evaluate(el=>getComputedStyle(el).fontSize),'15px');
  const properties=page.getByRole('complementary',{name:'这次执行的信息',exact:true});
  await header.getByRole('button',{name:'展开这次执行的信息',exact:true}).click();
  await properties.waitFor();
  const composer=page.getByRole('textbox',{name:'继续和执行器对话',exact:true});
  await composer.fill('切换任务信息时保留草稿');
  const fileCard=page.getByRole('button',{name:'预览文件：Work preview.html',exact:true});
  await fileCard.focus();
  await fileCard.press('Enter');
  const preview=page.frameLocator('iframe[title="HTML 文件预览"]');
  await preview.getByRole('heading',{name:'工作报告预览'}).waitFor();
  await preview.getByRole('button',{name:'核对',exact:true}).click();
  await preview.getByRole('button',{name:'已核对',exact:true}).waitFor();
  await page.getByRole('button',{name:'关闭文件预览',exact:true}).click();
  await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='预览文件：Work preview.html');
  assert.equal(await composer.innerText(),'切换任务信息时保留草稿');
  await properties.getByRole('button',{name:'收起这次执行的信息',exact:true}).click();
  await properties.waitFor({state:'hidden'});
  assert.equal(await composer.innerText(),'切换任务信息时保留草稿');
  await header.getByRole('button',{name:'展开这次执行的信息',exact:true}).click();
  await properties.waitFor();
  await composer.fill('补充优先级，保留原始来源');
  await page.locator('input[type=file][aria-label="选择附件"]').setInputFiles({name:'内置附图.png',mimeType:'image/png',buffer:Buffer.from(fixturePng,'base64')});
  const internalImagePrompt=page.waitForResponse('beings://desktop/api/subagent/tasks/sub_report/messages');
  await page.getByRole('button',{name:'发送',exact:true}).click();
  assert.equal((await internalImagePrompt).status(),200);
  assert.deepEqual(JSON.parse(received.find(row=>row.path==='/api/subagent/tasks/sub_report/messages').body),{
    message:'补充优先级，保留原始来源',attachments:[{name:'内置附图.png',mediaType:'image/png',data:fixturePng}],
  });
  await page.getByText('已按你的补充要求添加优先级，并保留原始来源。',{exact:true}).waitFor();
  assert.equal((await composer.innerText()).trim(),'');
  await composer.fill('force-failure');
  await page.getByRole('button',{name:'发送',exact:true}).click();
  await errorToast.filter({hasText:'429'}).waitFor();
  assert.equal(await composer.innerText(),'force-failure');
  const raw=await page.evaluate(async()=>{const r=await fetch('beings://desktop/api/subagent/tasks/sub_report/messages',{method:'POST',headers:{'Content-Type':'application/json','X-Being-Endpoint':'fixture-being'},body:JSON.stringify({message:'force-failure'})});return{status:r.status,type:r.headers.get('Content-Type'),body:await r.text()}});
  assert.deepEqual(raw,{status:429,type:'text/plain',body:'raw upstream rate limit'});
  await composer.fill('尚未发送的草稿');
  await page.evaluate(()=>{window.workApp.closePlace();window.workApp.openWork()});
  assert.equal(await composer.innerText(),'尚未发送的草稿');
  await page.evaluate(()=>{window.workApp.theme='dark';window.workApp.toast('')});
  await errorToast.waitFor({state:'hidden'});
  await page.evaluate(()=>{window.workApp.chatSplitOpen=false;window.workApp.changed()});
  await page.setViewportSize({width:520,height:900});
  await header.getByRole('button',{name:'返回',exact:true}).waitFor();
  assert.equal(await header.getByRole('heading',{name:'整理本周用户反馈，生成产品改进建议',exact:true}).isVisible(),true);
  assert(await header.evaluate(el=>{
    const buttons=Array.from(el.querySelectorAll('button')).filter(button=>button.getClientRects().length);
    return buttons.every((button,index)=>{
      const rect=button.getBoundingClientRect();
      return rect.right<=innerWidth && (!index || rect.left>=buttons[index-1].getBoundingClientRect().right);
    });
  }));
  await page.screenshot({path:path.join(output,'narrow-detail.png')});
  await page.setViewportSize({width:1280,height:900});
  await openLoose(/核对桌面客户端/);
  await page.getByRole('button',{name:'停下这一轮',exact:true}).click();
  const propertiesToggle=header.getByRole('button',{name:/^(展开|收起)这次执行的信息$/});
  if(await propertiesToggle.getAttribute('aria-label')==='展开这次执行的信息') await propertiesToggle.click();
  await page.getByRole('complementary',{name:'这次执行的信息',exact:true}).getByText('被停掉了',{exact:true}).waitFor();
  await page.evaluate(()=>{
    const app=window.workApp;
    app.workspace.scenes.configure('Willow','fixture-being');
    app.chatSource='beings://chat/?revision=draft-fixture';
    app.chatLoading=false;
    window.entryDrafts=[];
    const post=app.post;
    app.post=message=>{
      if(message.type!=='beings:scene-draft') return post(message);
      window.entryDrafts.push(message);
      queueMicrotask(()=>app.workspace.receive({type:'beings:scene-draft-result',id:message.id,ok:true}));
    };
  });
  await openMore('让 Being 一起看');
  await page.waitForFunction(()=>window.entryDrafts.length===1);
  assert.equal(await page.evaluate(()=>window.workApp.chatSplitOpen),true);
  assert.equal(await page.evaluate(()=>window.workApp.view),'work');
  assert.match(await page.evaluate(()=>window.entryDrafts[0].text),/^一起看看 \[.+\]\(beings:\/\/work\/sub_active#read\) 做得怎么样。$/);
  await page.evaluate(()=>{window.workApp.chatSplitOpen=false;window.workApp.changed()});
  await home();
  await more.click();
  const moreDialog=page.getByRole('dialog',{name:'更多',exact:true});
  for(const removed of ['让 Being 安排一个任务','直接开一次执行（不建任务）','目标']) assert.equal(await moreDialog.getByRole('button',{name:removed,exact:true}).count(),0);
  assert.deepEqual(await moreDialog.getByRole('button').allTextContents(),['添加项目目录','导入 / 同步','执行器连接']);
  await more.click();
  await page.evaluate(()=>window.workApp.draftWorkMessage('/work 帮我创建一个任务：'));
  await page.waitForFunction(()=>window.entryDrafts.length===2);
  const {type,text,sceneId,reference}=await page.evaluate(()=>window.entryDrafts[1]);
  assert.deepEqual({type,text,sceneId,reference},{type:'beings:scene-draft',text:'/work 帮我创建一个任务：',sceneId:'scene-main',reference:false});
  await page.evaluate(()=>{window.workApp.chatSplitOpen=false;window.workApp.changed()});
  await page.evaluate(()=>window.workApp.work.startNew(window.workApp.work.projects[0]?.id));
  await page.getByRole('heading',{name:'直接开一次执行，不建任务',exact:true}).waitFor();
  await page.getByRole('textbox',{name:'发消息开始执行',exact:true}).fill('独立工作：整理后续行动');
  await page.getByRole('button',{name:'发送',exact:true}).click();
  await page.getByText('独立任务已完成。',{exact:true}).waitFor();
  assert.equal(await page.getByRole('article',{name:'对话轮次'}).count(),1);
  assert(received.some(r=>r.path==='/api/subagent/tasks'&&JSON.parse(r.body).scene_id==='scene-main'&&JSON.parse(r.body).workdir===projectDirectory));
  assert(received.some(r=>r.path==='/api/subagent/tasks'&&JSON.parse(r.body).brief==='独立工作：整理后续行动'));
  const invalidProject=await page.evaluate(async()=>{const response=await fetch('beings://desktop/api/subagent/projects',{method:'POST',headers:{'Content-Type':'application/json','X-Being-Endpoint':'fixture-being'},body:JSON.stringify({directory:'not-absolute'})});return{status:response.status,body:await response.json()}});
  assert.equal(invalidProject.status,400);
  assert(invalidProject.body.error.includes('项目目录'));
  await page.setViewportSize({width:1440,height:900});
  await page.evaluate(()=>{window.workApp.theme='light';window.workApp.toast('');window.workApp.changed()});
  await openMore('导入 / 同步');
  const picker=page.getByRole('region',{name:'选择导入项目和会话'});
  await picker.getByRole('heading',{name:'导入项目和会话',exact:true}).waitFor();
  assert.equal(await picker.getByRole('checkbox',{checked:true}).count(),0);
  await picker.getByRole('checkbox',{name:'全选项目和会话',exact:true}).check();
  assert.equal(await picker.getByRole('checkbox',{checked:true}).count(),6);
  await picker.getByRole('button',{name:'取消当前新增选择',exact:true}).click();
  assert.equal(await picker.getByRole('checkbox',{checked:true}).count(),0);
  await picker.getByLabel('长会话性能检查',{exact:false}).check();
  assert.equal(await picker.getByRole('checkbox',{name:'全选项目和会话',exact:true}).evaluate(el=>el.indeterminate),true);
  await page.screenshot({path:path.join(output,'import-selection-light.png')});
  await picker.getByRole('searchbox',{name:'搜索导入项目和会话'}).fill('调研');
  await picker.getByRole('checkbox',{name:'全选当前结果',exact:true}).check();
  await picker.getByRole('searchbox',{name:'搜索导入项目和会话'}).fill('');
  await picker.getByRole('button',{name:'同步所选内容',exact:true}).click();
  await picker.waitFor({state:'hidden'});
  const detailRequests=[];page.on('request',request=>{if(request.url().endsWith('/agent_codex_history'))detailRequests.push(request.url());});
  await openLoose(/长会话性能检查/);
  await page.getByText('第 65 轮回复：保留完整历史。',{exact:true}).waitFor();
  const importedImage=page.getByRole('button',{name:'预览图片：Codex 截图.png',exact:true});
  await importedImage.click();
  const imageViewer=page.getByRole('dialog',{name:'图片预览：Codex 截图.png',exact:true});
  await imageViewer.getByRole('img',{name:'Codex 截图.png',exact:true}).waitFor();
  assert.equal(await page.getByText('Files mentioned by the user:',{exact:false}).count(),0);
  await imageViewer.getByRole('button',{name:'关闭图片预览',exact:true}).click();
  const assistantReply=page.getByLabel('执行器的消息',{exact:true}).filter({hasText:'第 65 轮回复'});
  const replyImages=assistantReply.getByRole('img');
  await assistantReply.getByRole('img',{name:'相对路径流程图',exact:true}).waitFor();
  assert.deepEqual(await replyImages.evaluateAll(images=>images.map(image=>image.alt)),['执行链路图','相对路径流程图']);
  await assistantReply.getByText('图后正文',{exact:true}).waitFor();
  await assistantReply.getByRole('button',{name:'预览图片：执行链路图',exact:true}).click();
  const replyPreview=page.getByRole('dialog',{name:'图片预览：执行链路图',exact:true});
  await replyPreview.getByRole('img',{name:'执行链路图',exact:true}).waitFor();
  await replyPreview.getByRole('button',{name:'关闭图片预览',exact:true}).click();
  assert.equal(await page.getByRole('article',{name:'对话轮次'}).count(),20);
  await page.getByRole('button',{name:/显示更早的对话/}).click();
  assert.equal(await page.getByRole('article',{name:'对话轮次'}).count(),40);
  const switchStart=performance.now();
  await home();
  await openLoose(/长会话性能检查/);
  await page.getByText('第 65 轮回复：保留完整历史。',{exact:true}).waitFor();
  const cachedSwitchMs=performance.now()-switchStart;
  assert.equal(detailRequests.length,1);
  assert(cachedSwitchMs<1500,'cached switch should not wait for a native history request');
  await openMore('在 Codex 打开');
  assert.equal(await app.evaluate(()=>globalThis.workOpenedCodex),'history');
  const codexDraft=page.getByRole('textbox',{name:'继续和执行器对话',exact:true});
  await codexDraft.fill('续聊验收草稿');
  const refreshSession=header.getByRole('button',{name:'重读这次执行',exact:true});
  const freshSnapshot=page.waitForResponse(r=>r.url()==='beings://desktop/api/subagent/tasks' && r.request().headers()['cache-control']==='no-cache');
  const freshHistory=page.waitForResponse('beings://desktop/api/subagent/tasks/agent_codex_history');
  await refreshSession.click();
  assert.equal((await freshSnapshot).status(),200);
  const refreshedHistory=await freshHistory;
  assert.equal(refreshedHistory.status(),200);
  assert.equal(refreshedHistory.request().headers()['cache-control'],'no-cache');
  assert.equal((await refreshedHistory.json()).turns.length,66);
  const newestTurn=page.getByRole('article',{name:'对话轮次',exact:true}).last();
  await newestTurn.getByLabel('执行器的消息',{exact:true}).getByText('同一轮追加后的回复',{exact:true}).waitFor();
  assert.deepEqual(await newestTurn.locator('[aria-label="你的消息"], [aria-label="执行器的消息"]').allInnerTexts(),
    ['第 66 轮请求','第 66 轮回复：保留完整历史。','同一轮追加的用户消息','同一轮追加后的回复']);
  await page.locator('button[aria-label="重读这次执行"][aria-busy="false"]').waitFor();
  assert.equal(await codexDraft.innerText(),'续聊验收草稿');
  await codexDraft.evaluate((el,png)=>{
    const clipboardData=new DataTransfer();
    clipboardData.items.add(new File([Uint8Array.from(atob(png),c=>c.charCodeAt(0))],'粘贴截图.png',{type:'image/png'}));
    el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData}));
  },fixturePng);
  const pendingFiles=page.getByRole('group',{name:'待发送附件',exact:true});
  await pendingFiles.getByRole('img',{name:'粘贴截图.png',exact:true}).waitFor();
  const resumeRequest=page.waitForResponse('beings://codex/thread/resume');
  await page.getByRole('button',{name:'发送',exact:true}).click();
  const resumeResponse=await resumeRequest;
  assert.equal(resumeResponse.status(),502);
  assert.match(resumeResponse.headers()['content-type'],/^application\/json\b/);
  assert.deepEqual(await resumeResponse.json(),{code:-32603,message:'thread-store conflict: thread history already has an active writer'});
  await errorToast.filter({hasText:'此 Codex 会话已被另一个进程加载。草稿已保留，请在会话释放后重试。'}).waitFor();
  assert.equal(await codexDraft.innerText(),'续聊验收草稿');
  assert(await pendingFiles.getByRole('img',{name:'粘贴截图.png',exact:true}).isVisible());
  assert.equal(await page.getByRole('button',{name:'重试',exact:true}).count(),0);
  assert(!network.some(response=>response.url==='beings://codex/turn/start'));
  await page.evaluate(()=>window.workApp.toast(''));
  await openLoose(/调研导入交互/);
  await page.locator('input[type=file][aria-label="选择附件"]').setInputFiles([
    {name:'附件说明.txt',mimeType:'text/plain',buffer:Buffer.from('attachment fixture')},
    {name:'附件截图.png',mimeType:'image/png',buffer:Buffer.from(fixturePng,'base64')},
  ]);
  await pendingFiles.getByRole('img',{name:'附件截图.png',exact:true}).waitFor();
  const plainUpload=page.waitForResponse(r=>r.url().startsWith('beings://deepseek/api/session/uploadFileBinary?')&&!new URL(r.url()).searchParams.has('mediaType'));
  const imageUpload=page.waitForResponse(r=>r.url().startsWith('beings://deepseek/api/session/uploadFileBinary?')&&new URL(r.url()).searchParams.get('mediaType')==='image/png');
  const harnessPrompt=page.waitForResponse('beings://deepseek/api/session/prompt');
  await page.getByRole('button',{name:'追加指令',exact:true}).click();
  for (const response of await Promise.all([plainUpload,imageUpload])) {
    assert.equal(response.status(),200);
    assert.equal(response.request().headers()['content-type'],'application/octet-stream');
    assert.equal((await response.json()).ok,true);
  }
  const sentInHarness=await harnessPrompt;
  assert.equal(sentInHarness.status(),200);
  assert.deepEqual(sentInHarness.request().postDataJSON().payload.args.request.content,[{type:'file',receiptId:'file-receipt'},{type:'file',receiptId:'image-receipt'}]);
  await pendingFiles.waitFor({state:'hidden'});
  await page.reload();
  await openMore('导入 / 同步');
  await picker.getByRole('heading',{name:'导入项目和会话',exact:true}).waitFor();
  assert.equal(await picker.getByLabel('长会话性能检查',{exact:false}).isChecked(),true);
  assert.equal(await picker.getByLabel('准备下次发布',{exact:false}).isChecked(),false);
  await picker.getByLabel('准备下次发布',{exact:false}).check();
  await picker.getByRole('button',{name:'取消当前新增选择',exact:true}).click();
  assert.equal(await picker.getByLabel('长会话性能检查',{exact:false}).isChecked(),true);
  assert.equal(await picker.getByLabel('准备下次发布',{exact:false}).isChecked(),false);
  await picker.getByLabel('长会话性能检查',{exact:false}).uncheck();
  await picker.getByText('将从 Work 移出 0 个项目、1 个会话',{exact:true}).waitFor();
  await picker.getByRole('button',{name:'同步并移出',exact:true}).waitFor();
  await picker.getByLabel('长会话性能检查',{exact:false}).check();
  await picker.getByRole('button',{name:'取消',exact:true}).click();
  const created=await page.evaluate(async()=>{const response=await fetch('beings://codex/thread/start',{method:'POST',headers:{'X-Being-Endpoint':'fixture-being','Content-Type':'application/json'},body:'{}'});return {status:response.status,body:await response.json()};});
  assert.equal(created.status,201);
  await page.evaluate(()=>window.workApp.work.refresh());
  await page.waitForFunction(()=>window.workApp.work.threads.some(thread=>thread.id==='agent_codex_created'));
  await page.evaluate(()=>window.workApp.work.select('agent_codex_created'));
  await page.locator('input[type=file][aria-label="选择附件"]').setInputFiles({name:'发送图片.png',mimeType:'image/png',buffer:Buffer.from(fixturePng,'base64')});
  const codexImageTurn=page.waitForResponse('beings://codex/turn/start');
  await page.getByRole('button',{name:'发送',exact:true}).click();
  const sentInCodex=await codexImageTurn;
  assert.equal(sentInCodex.status(),200);
  assert.deepEqual(sentInCodex.request().postDataJSON().input,[{type:'image',url:'data:image/png;base64,'+fixturePng}]);
  await pendingFiles.waitFor({state:'hidden'});
  assert(network.some(r=>r.url==='beings://desktop/api/work/imports'&&r.status===200));
  // Dispatch for real, then 留言 / 交接 / 验收. Still no item write until 派出去.
  await home();
  assert.deepEqual(itemWrites,[]);
  const sending=await openDispatch();
  const sendingInput=sending.getByRole('textbox',{name:'一句话派任务',exact:true});
  const sendingButton=sending.getByRole('button',{name:'派出去',exact:true});
  await sendingInput.fill(sentence);
  assert.deepEqual(itemWrites,[]);
  const creation=page.waitForResponse(response=>response.url()==='beings://desktop/api/work/items'&&response.request().method()==='POST');
  await sendingButton.click();
  const createdItem=await (await creation).json();
  assert.equal(createdItem.title,'把导出说明改成中文');
  assert(itemWrites.some(line=>line.startsWith('POST ')));
  // SPEC-UX4 1: 派出以后那一行收起来。缺了目录这件事写在任务自己的页面上（下面「没有指定。」）。
  await sending.waitFor({state:'hidden'});
  await page.screenshot({path:path.join(output,'dispatch-sent-light.png')});
  // 验：这句话说了谁来做（Codex 执行、你负责）和怎么算做完，这两样已经写进任务；没说目录，所以没有开工：没有哪次写入是 runs。
  assert.deepEqual(itemWrites.map(line=>line.replace(createdItem.id,':id').replace('beings://desktop/api/work/','')),['POST items','POST items/:id/owner','POST items/:id/criteria']);
  // 验：要改要撤都在这张卡上：点刚派出去的那一行打开的就是这件。
  await page.locator('button[data-row]').filter({hasText:'把导出说明改成中文'}).click();
  const sentDetail=page.getByRole('article',{name:'把导出说明改成中文',exact:true});
  await sentDetail.waitFor();
  const sentWhat=sentDetail.getByRole('region',{name:'要做什么',exact:true});
  // 验：卡上写着这句话说了的和没说的：标准是那一条，工作目录「没有指定。」。
  assert.equal(await sentWhat.getByRole('listitem').filter({hasText:'三条标题都是中文'}).count(),1);
  assert.equal(await sentWhat.getByText('工作目录：没有指定。',{exact:true}).count(),1);
  // 验：原来在确认卡上选的「不需要目录」，现在在卡上「改一改」里选；存下来以后卡上写着「不需要目录。」。
  await sentWhat.getByRole('button',{name:'改一改',exact:true}).click();
  const editWhat=sentDetail.getByRole('form',{name:'改「要做什么」',exact:true});
  await editWhat.locator('label',{hasText:'工作目录'}).locator('select').selectOption({label:'不需要目录'});
  const patched=page.waitForResponse(response=>response.url()===`beings://desktop/api/work/items/${createdItem.id}`&&response.request().method()==='PATCH');
  await editWhat.getByRole('button',{name:'存下来',exact:true}).click();
  assert.equal((await patched).status(),200);
  const savedWorkdir=sentWhat.getByText('工作目录：不需要目录。',{exact:true});
  await savedWorkdir.waitFor({state:'attached'});
  assert.equal(await savedWorkdir.isVisible(),false);
  await showAll();
  await page.getByRole('button',{name:/把导出说明改成中文/}).click();
  await page.getByRole('region',{name:'Work',exact:true}).getByRole('heading',{name:'把导出说明改成中文',exact:true}).waitFor();
  const currentDetail=page.getByRole('article',{name:'把导出说明改成中文',exact:true});
  const whatSection=currentDetail.getByRole('region',{name:'要做什么',exact:true});
  assert.equal(await currentDetail.getByRole('region',{name:'验收',exact:true}).count(),0);
  assert.equal(await whatSection.getByRole('listitem').filter({hasText:'三条标题都是中文'}).count(),1);
  await whatSection.getByText('第 1 条',{exact:true}).waitFor();
  for(const name of ['通过','退回','待看','不对']) assert.equal(await currentDetail.getByRole('button',{name,exact:true}).count(),0);
  await currentDetail.locator('details > summary').filter({hasText:/^过程 ·/}).click();
  const noteBox=page.getByRole('textbox',{name:'留言',exact:true});
  await noteBox.fill('接手时先看导出说明');
  const noted=page.waitForResponse(response=>response.url().endsWith('/notes')&&response.request().method()==='POST');
  await noteBox.locator('xpath=..').getByRole('button',{name:'留言',exact:true}).click();
  assert.equal((await noted).status(),201);
  await page.getByText('接手时先看导出说明',{exact:true}).waitFor();
  await page.getByRole('button',{name:/点开交接/}).click();
  const handoff=page.getByRole('dialog',{name:'交接「把导出说明改成中文」',exact:true});
  await handoff.waitFor();
  // 验：派给执行器的任务从派出去那一刻起就是你负责（执行器只管跑，不当负责人）：面板写着现在的负责人是你，「交给谁」里没有「我自己」。
  // S7b 第 6 条：中文和英文名之间有空格。
  assert.equal(await handoff.getByText('现在的负责人：你（派给 Codex 执行，我负责）',{exact:true}).count(),1);
  const handTo=handoff.locator('label',{hasText:'交给谁'}).locator('select');
  assert.deepEqual(await handTo.locator('option').allTextContents(),['Willow','先放回待认领']);
  assert.equal(await handoff.getByRole('button',{name:'交接',exact:true}).isEnabled(),false);
  await handTo.selectOption({label:'Willow'});
  await handoff.getByLabel('一句理由（必填）',{exact:true}).fill('先请 Willow 跟一下');
  let handed=page.waitForResponse(response=>response.url().endsWith('/owner')&&response.request().method()==='POST');
  await handoff.getByRole('button',{name:'交接',exact:true}).click();
  assert.equal((await handed).status(),200);
  await page.getByText('先请 Willow 跟一下',{exact:true}).waitFor();
  // 再用「接手」把它拿回来：原来这一步是把执行器名下的任务交给自己，现在负责人是 Being 的任务才有「接手」。
  await page.getByRole('article',{name:'把导出说明改成中文',exact:true}).getByRole('button',{name:'接手',exact:true}).click();
  await handoff.waitFor();
  assert.equal(await handoff.getByText('现在的负责人：Willow（先请 Willow 跟一下）',{exact:true}).count(),1);
  // 验：接手默认就是交给「我自己」，按钮写的是「接手」，没写理由按不了。
  assert.equal(await handTo.locator('option:checked').textContent(),'我自己');
  assert.equal(await handoff.getByRole('button',{name:'接手',exact:true}).isEnabled(),false);
  await handoff.getByLabel('一句理由（必填）',{exact:true}).fill('我来收尾');
  handed=page.waitForResponse(response=>response.url().endsWith('/owner')&&response.request().method()==='POST');
  await handoff.getByRole('button',{name:'接手',exact:true}).click();
  assert.equal((await handed).status(),200);
  await page.getByText('我来收尾',{exact:true}).waitFor();
  // 第六轮 · 决定：Being 经 beings:// 给开着的这条任务开一条待决定的事，读者在真实窗口里看到它，选一个。
  const question='标题里的产品名要不要也翻成中文？';
  const choices=[
    {id:'keep',label:'产品名保留英文',consequence:'和界面上的写法一致，标题里会中英混排'},
    {id:'translate',label:'产品名也翻成中文',consequence:'标题全是中文，和界面上的写法对不上'},
  ];
  // 选项本身就是按钮（S6a 1.5）：按钮的名字是「A. 选项名」，不是另起的「选 A：…」。
  const chooseButtons=[`A. ${choices[0].label}建议`,`B. ${choices[1].label}`,'先不决定'];
  const retiredChooseButtons=choices.map(({label},index)=>`选 ${'AB'[index]}：${label}`);
  const openedDecision=await page.evaluate(async body=>{
    const response=await fetch('beings://desktop/api/work/decisions',{method:'POST',headers:{'Content-Type':'application/json','X-Being-Endpoint':'fixture-being','X-Work-Scene':'scene-main'},body:JSON.stringify(body)});
    return {status:response.status,body:await response.json()};
  },{workId:createdItem.id,question,options:choices,recommendation:'A，因为界面里一直用的是英文名。'});
  // 验：Being 开决定的请求穿过 beings:// 被任务服务收下了，后面界面上那张卡才有来处。
  assert.equal(openedDecision.status,201);
  const taskDetail=page.getByRole('article',{name:'把导出说明改成中文',exact:true});
  const decisionSection=taskDetail.getByRole('region',{name:'决定',exact:true});
  const decisionCard=decisionSection.getByRole('article',{name:question,exact:true});
  // 验：任务详情开着的时候，新开的决定不用读者动手，自己出现在详情里。
  await decisionCard.waitFor();
  // 验：有决定等着的时候，标题下面那一行写的是「有一条决定等你」。
  assert.equal(await taskDetail.getByText('有一条决定等你',{exact:true}).count(),1);
  const [cardBox,whatBox]=[await decisionCard.boundingBox(),await whatSection.boundingBox()];
  // 验：决定卡在屏幕上整张排在「要做什么」上面。
  assert(cardBox.y+cardBox.height<=whatBox.y);
  const decisionOptions=decisionCard.getByRole('listitem');
  // 验：卡上正好是两个选项。
  assert.equal(await decisionOptions.count(),2);
  for (const [index,{label,consequence}] of choices.entries()) {
    // 验：每个选项（A. / B.）下面写着选了它的后果。
    assert.equal(await decisionOptions.filter({has:page.getByRole('button',{name:chooseButtons[index],exact:true})}).getByText(consequence,{exact:false}).count(),1);
  }
  // 验：能按的是两个选项本身（「A. …」「B. …」）和「先不决定」，读出来的名字就是选项。
  for (const name of chooseButtons) assert.equal(await decisionCard.getByRole('button',{name,exact:true}).count(),1);
  // 验：卡上一共就这三个按钮：没有另起的「选 A：…」「选 B：…」。
  assert.equal(await decisionCard.getByRole('button').count(),chooseButtons.length);
  for (const name of retiredChooseButtons) assert.equal(await decisionCard.getByRole('button',{name,exact:true}).count(),0);
  await decisionCard.scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(output,'decision-card-light.png')});
  // 验：每个选项按钮和它的后果在同一条里：按哪个会怎样，就写在那个按钮旁边。
  for (const [index,{consequence}] of choices.entries())
    assert.equal(await decisionOptions.filter({has:page.getByRole('button',{name:chooseButtons[index],exact:true})}).getByText(consequence,{exact:false}).count(),1);
  const deciding=page.waitForResponse(response=>response.url()===`beings://desktop/api/work/decisions/${openedDecision.body.data.id}/decide`&&response.request().method()==='POST');
  await decisionCard.getByRole('button',{name:chooseButtons[0],exact:true}).click();
  const decidedReply=await deciding;
  // 验：点选项 A 这个按钮之后，任务服务收下了这次选择。
  assert.equal(decidedReply.status(),200);
  const decided=(await decidedReply.json()).data;
  // 验：记下来的是「已定」和选项 A，不是别的选项。
  assert.deepEqual([decided.status,decided.choice],['decided',choices[0].id]);
  const decidedLine=decisionSection.getByRole('paragraph').filter({has:page.getByText('已定',{exact:true})});
  // 验：选完以后，这条决定在详情里收成一行「已定」。
  await decidedLine.waitFor();
  // 验：那一行写着问题。选中的那一项是实心按钮，名字整个在一行上（SPEC-UX4 2）。
  assert.equal(await decidedLine.textContent(),`已定：${question}`);
  const chosenLine=decisionSection.getByRole('button',{name:`已选：A. ${choices[0].label}。点开改主意`,exact:true});
  await chosenLine.waitFor();
  assert.equal(await chosenLine.getAttribute('data-chosen'),'true');
  assert.equal(await chosenLine.evaluate(node=>node.getClientRects().length),1);
  await decidedLine.scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(output,'decision-decided-light.png')});
  // 验：定了以后不能再选：这张卡收起来了。
  assert.equal(await decisionCard.count(),0);
  // 验：定了以后不能再选：两个选项按钮和「先不决定」都不在了。
  for (const name of [...chooseButtons,...retiredChooseButtons]) assert.equal(await decisionSection.getByRole('button',{name,exact:true}).count(),0);
  // 验：状态跟着变了：标题下面不再写「有一条决定等你」。
  assert.equal(await taskDetail.getByText('有一条决定等你',{exact:true}).count(),0);
  // 验：动态里多了一行，写着是你定的、定的是哪一项。
  assert.equal(await taskDetail.getByRole('region',{name:'动态',exact:true}).getByText(`你：决定已下：${question} → ${choices[0].label}`,{exact:true}).count(),1);
  await page.evaluate(()=>{
    const app=window.workApp;
    app.workspace.scenes.configure('Willow','fixture-being');
    app.chatSource='beings://chat/?revision=work-status-share-fixture';
    app.chatLoading=false;
    app.town.live={phase:'connected',beingId:'t_sender',generation:1,revision:1,sync:0,message:'',versions:{bonfire:0,mail:0,firesides:0}};
    window.statusShareRequests=[];
    app.post=message=>{
      window.statusShareRequests.push(message);
      if(message.type==='beings:scene-draft') queueMicrotask(()=>app.workspace.receive({type:'beings:scene-draft-result',id:message.id,ok:true}));
    };
  });
  await page.getByRole('button',{name:'更多',exact:true}).last().click();
  const directoryRequest=page.waitForResponse(response=>response.url()==='beings://desktop/api/contacts');
  await page.getByRole('menu',{name:'更多任务操作',exact:true}).getByRole('menuitem',{name:'分享状态给其他 Being',exact:true}).click();
  assert.equal((await directoryRequest).status(),200);
  const shareDialog=page.getByRole('dialog',{name:'分享状态给其他 Being',exact:true});
  const recipient=shareDialog.getByLabel('收件 Being',{exact:true});
  const prepareShare=shareDialog.getByRole('button',{name:'准备私信',exact:true});
  await recipient.fill('t_sender');
  assert.equal(await prepareShare.isEnabled(),false);
  await recipient.fill('Collaborator');
  await shareDialog.getByRole('button',{name:/Fixture Collaborator/}).click();
  const shareBody=shareDialog.getByLabel('私信正文',{exact:true});
  assert.match(await shareBody.inputValue(),/^任务：把导出说明改成中文\n现在：/);
  await prepareShare.click();
  await shareDialog.waitFor({state:'hidden'});
  await page.waitForFunction(()=>window.statusShareRequests.some(message=>message.type==='beings:scene-draft'));
  assert.match((await page.evaluate(()=>window.statusShareRequests.find(message=>message.type==='beings:scene-draft'))).text,/分享 \[.+\]\(beings:\/\/work\/work_[a-f0-9-]+#share=t_fixture_collaborator\)/);
  // 第六轮 · 复制链接：任务「更多」菜单里有它，点了以后剪贴板那头收到了东西。
  await page.getByRole('button',{name:'更多',exact:true}).last().click();
  const copyLink=page.getByRole('menu',{name:'更多任务操作',exact:true}).getByRole('menuitem',{name:'复制链接',exact:true});
  // 验：任务「更多」菜单打开后，里面有「复制链接」这一项。
  await copyLink.waitFor();
  // 验：点之前剪贴板那头还什么都没收到，后面读到的只能是这一次点出来的。
  assert.equal(await app.evaluate(()=>globalThis.workCopied),undefined);
  await copyLink.click();
  // 验：点完以后界面上说「任务链接已复制」。
  await page.locator('#toast:popover-open[role="status"]').filter({hasText:'任务链接已复制'}).waitFor();
  const copied=await app.evaluate(()=>globalThis.workCopied);
  // 验：剪贴板那头收到的不是空的（只看非空，不钉具体内容）。
  assert(typeof copied==='string'&&copied.trim().length>0);
  await page.evaluate(()=>window.workApp.toast(''));
  await page.getByRole('button',{name:'更多',exact:true}).last().click();
  await page.getByRole('menu',{name:'更多任务操作',exact:true}).getByRole('menuitem',{name:'删除任务',exact:true}).click();
  const confirmDelete=page.getByRole('dialog',{name:'删除任务？',exact:true});
  await confirmDelete.getByRole('button',{name:'不删了',exact:true}).click();
  await page.getByRole('region',{name:'Work',exact:true}).getByRole('heading',{name:'把导出说明改成中文',exact:true}).waitFor();
  await page.getByRole('button',{name:'更多',exact:true}).last().click();
  const deletion=page.waitForResponse(response=>response.url()===`beings://desktop/api/work/items/${createdItem.id}`&&response.request().method()==='DELETE');
  await page.getByRole('menu',{name:'更多任务操作',exact:true}).getByRole('menuitem',{name:'删除任务',exact:true}).click();
  await confirmDelete.getByRole('button',{name:'确认删除',exact:true}).click();
  const deleted=await deletion;
  assert.equal(deleted.status(),200);
  assert.deepEqual(await deleted.json(),{id:createdItem.id});
  // 第七轮 · 再执行一轮：一句话把一条任务真的派给内置 Subagent（三样都说了，派出去就开工），让第 1 轮跑起来再失败，然后在详情里用键盘派第 2 轮。
  const runPosted=()=>page.waitForResponse(response=>/^beings:\/\/desktop\/api\/work\/items\/work_[0-9a-f-]+\/runs$/.test(response.url())&&response.request().method()==='POST');
  await home();
  // 原来在确认卡上选的两样（谁来做＝内置 Subagent、单独开一个空目录），现在都写在那句话里。
  // 括号里那句只说在哪做，说一遍就够：它定了工作目录，不留在标题里（S7a 第 9 条）。
  // 标题故意写得长：窄分栏里一行放不下它，要截短的是标题，不是把整行撑出右边界（S7a 第 12 条）。
  const rerunTitle='清点导出目录里每一个文件的大小并且按从大到小排好';
  const writesBefore=itemWrites.length;
  const rerunBox=await openDispatch();
  await rerunBox.getByRole('textbox',{name:'一句话派任务',exact:true}).fill(`让内置 Subagent ${rerunTitle}（单独开一个空目录做），做到列出每个文件的大小`);
  // 验：没有确认卡：按「派出去」之前没有新的写入。
  assert.equal(await page.getByRole('form',{name:'派任务前确认',exact:true}).count(),0);
  assert.equal(itemWrites.length,writesBefore);
  const firstRun=runPosted();
  await rerunBox.getByRole('button',{name:'派出去',exact:true}).click();
  const firstRunReply=await firstRun;
  // SPEC-UX4 1: 派出后收起。开工这件事由上面的 runs 请求证明，任务出现在列表里。
  await rerunBox.waitFor({state:'hidden'});
  await page.locator('button[data-row]').filter({hasText:rerunTitle}).waitFor();
  await page.screenshot({path:path.join(output,'dispatch-started-light.png')});
  // 验（S7a 第 12 条）：左边对话、右边任务的窄分栏里，任务行不横向溢出：列表区没有横向滚动，每一行、每一行上的时间和快捷动作都在列表区右边界以内。
  const narrowFit=await page.evaluate(()=>{
    const main=document.querySelector('[role="group"][aria-label="任务列表"]');
    const right=main.getBoundingClientRect().right-parseFloat(getComputedStyle(main).paddingRight);
    const rows=[...main.querySelectorAll('li[data-state]')];
    const ends=rows.flatMap(row=>[...row.firstElementChild.lastElementChild.children]);
    return {chat:document.querySelector('#chat-view').getBoundingClientRect().width>200,pane:Math.round(main.parentElement.getBoundingClientRect().width),rows:rows.length,
      scrolls:main.scrollWidth>main.clientWidth,over:rows.filter(row=>row.getBoundingClientRect().right>right+.5).length,cut:ends.filter(node=>node.getBoundingClientRect().right>right+.5).length};
  });
  assert.deepEqual({...narrowFit,pane:undefined},{chat:true,pane:undefined,rows:1,scrolls:false,over:0,cut:0},JSON.stringify(narrowFit));
  // 验：量的时候任务这一栏确实是和对话并排的窄栏（S6b 截到溢出的就是这个宽度段），不是全宽。
  assert(narrowFit.pane>640&&narrowFit.pane<800,JSON.stringify(narrowFit));
  // 验：这一下写进去的依次是：建任务、谁负责、一条标准、开工。
  assert.deepEqual(itemWrites.slice(writesBefore).map(line=>line.replace(/work_[0-9a-f-]+/,':id').replace('beings://desktop/api/work/','')),
    ['POST items','POST items/:id/owner','POST items/:id/criteria','POST items/:id/runs']);
  // 验：第 1 轮是任务服务真的派出去的：runs 返回 200。
  assert.equal(firstRunReply.status(),200);
  // 验：执行器那头收下的是这条任务的第 1 轮（sub_rerun_1），而且在跑。
  assert.deepEqual(await firstRunReply.json(),{task_id:'sub_rerun_1',status:'running',executor:'internal',reused:false});
  const rerunId=firstRunReply.url().split('/').at(-2);
  const readRerun=()=>page.evaluate(async id=>{
    const response=await fetch(`beings://desktop/api/work/items/${id}`,{headers:{'X-Being-Endpoint':'fixture-being'}});
    const {uiState,label,runIds,activeRun,executions}=await response.json();
    return {uiState,label,runIds,waitingFor:activeRun?.taskId??null,ended:(executions||[]).map(run=>[run.taskId,run.status])};
  },rerunId);
  await showAll();
  await page.getByRole('button',{name:/清点导出目录/}).click();
  const rerunDetail=page.getByRole('article',{name:rerunTitle,exact:true});
  const rerunHead=rerunDetail.locator('header').first();
  const rerunState=rerunHead.locator('span[data-state]');
  const rerunButton=rerunDetail.getByRole('button',{name:'再执行一轮',exact:true});
  const startButton=rerunDetail.getByRole('button',{name:'开始执行',exact:true});
  // 验：第 1 轮还在跑的时候，详情写的是「已经跑了 1 轮」。
  await rerunHead.getByText('已经跑了 1 轮').waitFor();
  // 验：第 1 轮还在跑的时候，状态是「在做」。
  assert.equal((await rerunState.textContent()).trim(),'在做');
  // 验：这一轮没有结果之前不给「再执行一轮」，同一个任务不会被重复派出去。
  assert.equal(await rerunButton.count(),0);
  // 验：这一轮没有结果之前也不给「开始执行」。
  assert.equal(await startButton.count(),0);
  // 验：任务服务那头，这一轮还记在 activeRun 上，还没有哪一轮结束。
  assert.deepEqual(await readRerun(),{uiState:'doing',label:'在做',runIds:['sub_rerun_1'],waitingFor:'sub_rerun_1',ended:[]});
  const rerunError='导出目录读不出来：EACCES exports/';
  Object.assign(tasks.find(task=>task.id==='sub_rerun_1'),{status:'failed',error:rerunError,endedAt:Date.now()});
  // 验：第 1 轮失败、结果被任务服务收下以后，「再执行一轮」自己出现在详情里；页面里的数据没有人动过。
  await rerunButton.waitFor();
  // 验：按钮出现时任务服务那头的数据：状态等你（失败不单设状态词）、失败的那一轮记下了、activeRun 已经清掉。
  assert.deepEqual(await readRerun(),{uiState:'waiting_you',label:'等你',runIds:['sub_rerun_1'],waitingFor:null,ended:[['sub_rerun_1','failed']]});
  // 验：详情的状态变成「等你」。
  assert.equal((await rerunState.textContent()).trim(),'等你');
  // SPEC-UX4 7: 标题下面那一行是人话，执行器的原话收在「详细」里。
  assert.equal(await rerunHead.locator('p').filter({hasText:'上一轮失败：'}).textContent(),'上一轮失败：没有权限。去系统设置给 Portal 授权');
  assert.equal(await rerunHead.locator('details q').textContent(),rerunError);
  // 验：已经跑过 1 轮，所以按钮叫「再执行一轮」，轮数还是 1。
  assert.equal(await rerunHead.getByText('已经跑了 1 轮').count(),1);
  // 验：跑过一轮的任务不给「开始执行」。
  assert.equal(await startButton.count(),0);
  // 验：按钮上的说明是把它和「接手」分开的那一句。
  assert.equal(await rerunButton.getAttribute('title'),'用同一个任务再派一次执行，负责人不变。「接手」是把负责人换成你。');
  // 验：按钮是能按的，没有被禁用。
  assert.equal(await rerunButton.isEnabled(),true);
  await rerunHead.getByRole('button',{name:/^负责人：/}).focus();
  await page.keyboard.press('Tab');
  // D1 §3：每个任务的标题下面那一行末尾都有「归到一个目标…」，它排在负责人后面，所以先落在它上面。
  assert.equal(await page.evaluate(()=>document.activeElement.textContent),'归到一个目标…');
  await page.keyboard.press('Tab');
  // SPEC-UX4 7: 「详细」收着执行器的原话，它在「再执行一轮」前面，是一个 Tab 停靠点。
  assert.equal(await page.evaluate(()=>document.activeElement.textContent),'详细');
  await page.keyboard.press('Tab');
  assert.equal(await rerunButton.evaluate(button=>document.activeElement===button),true);
  const secondRun=runPosted();
  await page.keyboard.press('Enter');
  const secondRunReply=await secondRun;
  // 验：在按钮上按回车，runs 返回 200。
  assert.equal(secondRunReply.status(),200);
  // 验：这次 runs 派的是同一条任务，不是新建了一条。
  assert.equal(secondRunReply.url(),`beings://desktop/api/work/items/${rerunId}/runs`);
  // 验：执行器那头收下的是第 2 轮（sub_rerun_2），而且在跑。
  assert.deepEqual(await secondRunReply.json(),{task_id:'sub_rerun_2',status:'running',executor:'internal',reused:false});
  // 验：轮次加了 1：详情写「已经跑了 2 轮」。
  await rerunHead.getByText('已经跑了 2 轮').waitFor();
  // 验：状态回到「在做」。
  assert.equal((await rerunState.textContent()).trim(),'在做');
  // 验：第 2 轮在跑，「再执行一轮」又不在了。
  assert.equal(await rerunButton.count(),0);
  // 验：任务服务那头，状态回到在做，两轮都挂在这条任务上，等的是第 2 轮，结束的只有失败的第 1 轮。
  assert.deepEqual(await readRerun(),{uiState:'doing',label:'在做',runIds:['sub_rerun_1','sub_rerun_2'],waitingFor:'sub_rerun_2',ended:[['sub_rerun_1','failed']]});
  // S7c 第 1 条：第 2 轮交回的报错里带一个网络错误码。这是执行器自己说的话，执行器本身是连上了的：
  // 标题下面照引它的首句，不说「连不上执行器」（S7a 第 8 条、S7b 1.4 按错误码判的那条规则已经删掉）；原话全文折在「详细」里。
  // S7d 第 3 条：全文比首句多才折。这一轮的原话有两句（S7c 时只有前一句），所以它有「详细」；第 1 轮那句只有一句，没有。
  const refusedFirst='connect ECONNREFUSED 127.0.0.1:8443';
  const refusedError=`${refusedFirst}. 接口没有起来，我什么都没改。`;
  Object.assign(tasks.find(task=>task.id==='sub_rerun_2'),{status:'failed',error:refusedError,endedAt:Date.now()});
  await rerunButton.waitFor();
  // SPEC-UX4 7: 这一行是「执行器没在运行」，原话整段在「详细」里，不说「连不上执行器」。
  assert.equal(await rerunHead.locator('p').filter({hasText:'上一轮失败：'}).textContent(),'上一轮失败：执行器没在运行。在 Portal 里确认执行器已启动，再点「再执行一轮」');
  // 验：这一页上哪里都没有「连不上执行器」。
  assert.equal(await rerunDetail.getByText('连不上执行器').count(),0);
  const rerunSaid=rerunHead.locator('details');
  // 验：下面有一个「详细」，没点开：原话在里面，但看不见。
  assert.equal(await rerunSaid.locator('summary').textContent(),'详细');
  assert.equal(await rerunSaid.evaluate(node=>node.open),false);
  assert.equal(await rerunSaid.locator('q').isVisible(),false);
  await page.screenshot({path:path.join(output,'run-error-plain-light.png')});
  await rerunSaid.locator('summary').click();
  // 验：点开「详细」，看到的就是执行器的原话，一个字没改。
  assert.equal(await rerunSaid.locator('q').isVisible(),true);
  assert.equal(await rerunSaid.locator('q').textContent(),refusedError);
  await page.screenshot({path:path.join(output,'run-error-detail-light.png')});
  // 验：「这一路做过什么」里点开第 2 轮，引的也是执行器原话的首句，全文折在它自己的「详细」里；第 1 轮的原话只有一句，引着的就是全文，没有「详细」。
  await rerunDetail.locator('details > summary').filter({hasText:/^过程 ·/}).click();
  const rerunRounds=rerunDetail.locator('section[data-section="history"] details').filter({has:page.locator('summary strong')});
  assert.equal(await rerunRounds.count(),2);
  await rerunRounds.nth(1).locator('summary').first().click();
  assert.match(await rerunRounds.nth(1).locator('> p').first().textContent(),/执行器没在运行/);
  assert.equal(await rerunRounds.nth(1).locator('details summary').textContent(),'详细');
  assert.equal(await rerunRounds.nth(1).locator('details q').isVisible(),false);
  assert.equal(await rerunRounds.nth(1).locator('details q').textContent(),refusedError);
  await rerunRounds.nth(0).locator('summary').first().click();
  assert.match(await rerunRounds.nth(0).locator('> p').first().textContent(),/没有权限/);
  assert.equal(await rerunRounds.nth(0).locator('details q').textContent(),rerunError);
  await rerunRounds.nth(1).scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(output,'run-error-rounds-light.png')});
  await home();
  await showAll();
  await page.getByRole('button',{name:'＋目标',exact:true}).click();
  const goalView=page.getByRole('region',{name:'目标',exact:true});
  const goalEditor=page.getByRole('dialog',{name:'新建目标',exact:true});
  await goalEditor.getByRole('button',{name:'取消',exact:true}).click();
  await goalEditor.waitFor({state:'hidden'});
  await goalView.getByRole('button',{name:'新建目标',exact:true}).click();
  await goalEditor.getByLabel('标题',{exact:true}).fill('社区开放日准备');
  await goalEditor.getByLabel('预期结果',{exact:true}).fill('完成志愿者现场使用的网页。');
  await goalEditor.getByLabel('怎么算达成',{exact:true}).fill('志愿者能在手机上筛选议程');
  const creatingGoal=page.waitForResponse(response=>response.url()==='beings://desktop/api/work/goals'&&response.request().method()==='POST');
  await goalEditor.getByRole('button',{name:'创建目标',exact:true}).click();
  const goalReply=await creatingGoal;
  assert.equal(goalReply.status(),201);
  const goal=await goalReply.json();
  await goalView.getByRole('region',{name:'目标总览',exact:true}).getByText('志愿者能在手机上筛选议程',{exact:true}).waitFor();
  // SPEC-UX3 §4：首页有两种看法。没选过就是「按进度」，只列任务：刚建好、下面还没有任务的目标在那里没有行。
  await home();
  const lens=page.getByRole('group',{name:'看法',exact:true});
  const byProgress=lens.getByRole('button',{name:'按进度',exact:true}),byGoals=lens.getByRole('button',{name:'按目标',exact:true});
  const pressed=async()=>[await byProgress.getAttribute('aria-pressed'),await byGoals.getAttribute('aria-pressed')];
  assert.equal(await page.evaluate(()=>localStorage.getItem('work.home.lens')),null);
  assert.deepEqual(await pressed(),['true','false']);
  assert.equal(await page.locator('section[data-group="goal"]').count(),0);
  // SPEC-UX4 12b.3: 按进度里，没任务的在做目标写在「正在做」末尾，不再从这一看里消失。
  const bare=page.locator('[data-bare]');
  await bare.waitFor();
  assert.match(await bare.textContent(),/还没有任务的目标：社区开放日准备/);
  // 验：切到「按目标」，这个目标是一组（SPEC-UX2c §1 的意思不变：刚建的目标在首页找得到、加得进任务），写着「还没有任务」，下面是「在这件事下加一项」。
  await byGoals.click();
  assert.deepEqual(await pressed(),['false','true']);
  assert.equal(await page.evaluate(()=>localStorage.getItem('work.home.lens')),'goals');
  const emptyGoal=page.locator('section[data-group="goal"][data-goal="'+goal.id+'"]');
  assert.equal(await emptyGoal.textContent(),'社区开放日准备还没有任务在这件事下加一项');
  assert.equal(await emptyGoal.locator('li').count(),0);
  // 验：两种看法是同一份任务：把收着的都点开，两边的任务行是同一批。
  const homeRows=async()=>{
    const main=page.getByRole('region',{name:'Work',exact:true});
    const shut=main.locator('section[data-group] button[aria-expanded="false"]:not([aria-controls])').or(main.getByRole('button',{name:/^还有 \d+ 件$/}));
    while(await shut.count()) await shut.first().click();
    return [...new Set(await main.locator('li[data-task]').evaluateAll(rows=>rows.map(row=>row.dataset.task)))].sort();
  };
  const rowsByGoals=await homeRows();
  await byProgress.click();
  assert.deepEqual(await pressed(),['true','false']);
  assert.equal(await page.evaluate(()=>localStorage.getItem('work.home.lens')),'progress');
  const rowsByProgress=await homeRows();
  assert(rowsByProgress.length>0);
  assert.deepEqual(rowsByGoals,rowsByProgress);
  // 验：行是两行：标题一行、原因和时间一行，高 52px；行里没有「在进行」「最后动作」这些字。
  const homeRow=page.getByRole('region',{name:'Work',exact:true}).locator('li[data-task]').first();
  assert.deepEqual(await homeRow.evaluate(row=>[row.getBoundingClientRect().height,row.querySelectorAll('[class*="rowMain"] > span').length]),[52,2]);
  assert.equal(/在进行|最后动作|最近做完/.test(await page.getByRole('region',{name:'Work',exact:true}).innerText()),false);
  // 验：按目标里，目标名点进目标页。
  await byGoals.click();
  await emptyGoal.getByRole('button',{name:'社区开放日准备',exact:true}).click();
  await goalView.getByRole('region',{name:'目标总览',exact:true}).getByText('志愿者能在手机上筛选议程',{exact:true}).waitFor();
  await page.evaluate(directory=>window.chooseWorkProject(directory),goalDirectory);
  const addingGoalProject=page.waitForResponse(response=>response.url()==='beings://desktop/api/subagent/projects'&&response.request().method()==='POST');
  await goalView.getByRole('button',{name:'添加项目目录',exact:true}).click();
  const goalProject=await addingGoalProject;
  assert.equal(goalProject.status(),201);
  assert.deepEqual(goalProject.request().postDataJSON(),{directory:goalDirectory,goalId:goal.id});
  await goalView.getByRole('button',{name:'Open-Day',exact:true}).waitFor();
  await goalView.getByRole('region',{name:'目标总览',exact:true}).getByText('还没有任务',{exact:true}).waitFor();
  await goalView.getByLabel('已有项目',{exact:true}).selectOption({label:'Design-System'});
  const linkingProject=page.waitForResponse(response=>response.url().includes('/api/subagent/projects/')&&response.request().method()==='PATCH');
  await goalView.getByRole('button',{name:'关联项目',exact:true}).click();
  const linkedProject=await linkingProject;
  assert.equal(linkedProject.status(),200);
  assert.deepEqual(linkedProject.request().postDataJSON(),{goalId:goal.id});
  await goalView.getByRole('button',{name:'Design-System',exact:true}).waitFor();
  await app.evaluate(()=>{globalThis.hideImportedProjectRoute=true;});
  const existingProjects=goalView.getByLabel('已有项目',{exact:true});
  await existingProjects.selectOption({label:'Codex Product'});
  const missingProjectRoute=page.waitForResponse(response=>response.url()==='beings://desktop/api/subagent/projects/codex-project'&&response.request().method()==='PATCH');
  await goalView.getByRole('button',{name:'关联项目',exact:true}).click();
  const missingProjectResponse=await missingProjectRoute;
  assert.equal(missingProjectResponse.status(),404);
  await errorToast.filter({hasText:'Work 接口未找到（404），请重启客户端后重试。'}).waitFor();
  await app.evaluate(()=>{globalThis.hideImportedProjectRoute=false;});
  await page.evaluate(()=>window.workApp.toast(''));
  // SPEC-D1 §3: a goal is marked done with what came of it, which then heads its page. Opened again, it has none.
  const conclusion='开放日办成了：志愿者当天都用手机查议程。';
  const goalRoute=response=>response.url()==='beings://desktop/api/work/goals/'+goal.id&&response.request().method()==='PATCH';
  await goalView.getByRole('button',{name:'标记完成',exact:true}).click();
  const closingDialog=page.getByRole('dialog',{name:'标记「社区开放日准备」做完',exact:true});
  const closeGoal=closingDialog.getByRole('button',{name:'标记完成',exact:true});
  assert.equal(await closeGoal.isDisabled(),true);
  await closingDialog.getByLabel('结论（必填）',{exact:true}).fill('   ');
  assert.equal(await closeGoal.isDisabled(),true);
  await closingDialog.getByLabel('结论（必填）',{exact:true}).fill(conclusion);
  const closingGoal=page.waitForResponse(goalRoute);
  await closeGoal.click();
  const closedGoal=await closingGoal;
  assert.equal(closedGoal.status(),200);
  assert.deepEqual([closedGoal.request().postDataJSON().status,closedGoal.request().postDataJSON().conclusion],['done',conclusion]);
  await closingDialog.waitFor({state:'hidden'});
  const goalConclusion=goalView.getByRole('region',{name:'目标总览',exact:true}).locator('p[class*="goalConclusion"]');
  assert.equal(await goalConclusion.innerText(),'结论'+conclusion);
  assert.equal(await goalConclusion.evaluate(element=>!element.closest('details')&&getComputedStyle(element).fontSize===getComputedStyle(element.parentElement).fontSize),true);
  assert.equal(await goalView.getByRole('button',{name:'添加项目目录',exact:true}).count(),0);
  assert.equal(await goalView.getByRole('button',{name:'标记完成',exact:true}).count(),0);
  // A goal that is done takes no new task, so its directories no longer say that they give it to theirs.
  assert.equal(await goalView.getByText('在这个目录里新建的任务，默认归到这个目标。',{exact:true}).count(),0);
  await page.screenshot({path:path.join(output,'goal-conclusion-light.png')});
  const reopeningGoal=page.waitForResponse(goalRoute);
  await goalView.getByRole('button',{name:'重新打开',exact:true}).click();
  const reopenedGoal=await reopeningGoal;
  assert.equal(reopenedGoal.status(),200);
  assert.equal(reopenedGoal.request().postDataJSON().status,'active');
  assert.equal('conclusion' in await reopenedGoal.json(),false);
  await goalView.getByRole('button',{name:'标记完成',exact:true}).waitFor();
  assert.equal(await goalConclusion.count(),0);
  assert.equal(await goalView.getByText('在这个目录里新建的任务，默认归到这个目标。',{exact:true}).count(),2);
  // What it came to the last time is kept with the version it was said in.
  assert.equal((await reopenedGoal.json()).history.at(-2).conclusion,conclusion);
  await home();
  await more.click();
  assert.equal(await page.getByRole('dialog',{name:'更多',exact:true}).getByRole('button',{name:'直接开一次执行（不建任务）',exact:true}).count(),0);
  await more.click();
  await page.evaluate(()=>window.workApp.work.startNew(window.workApp.work.projects[0]?.id));
  const composerExecutor=page.getByLabel('执行器',{exact:true});
  await composerExecutor.selectOption('codex');
  await page.getByRole('textbox',{name:'发消息开始执行',exact:true}).fill('执行器断线后保留这条草稿');
  await app.evaluate(()=>globalThis.setWorkTestReadiness({codex:{available:false},deepseek:{canExecute:false}}));
  await page.evaluate(()=>window.workApp.work.refresh());
  for (const id of ['codex','deepseek']) assert.equal(await composerExecutor.locator('option[value="'+id+'"]').count(),0);
  assert.equal(await composerExecutor.inputValue(),'');
  assert.equal(await page.getByRole('button',{name:'发送',exact:true}).isEnabled(),false);
  assert.equal(await page.getByRole('textbox',{name:'发消息开始执行',exact:true}).innerText(),'执行器断线后保留这条草稿');
  await writeFile(path.join(output,'performance.json'),JSON.stringify({cachedSwitchMs,historyRequests:detailRequests.length,initialRenderedTurns:20,totalTurns:65},null,2));
  // SPEC-UX3 §5：看法是人自己选的，选了就记住。上面切到了「按目标」，中间去过目标页、开过别的面板，回到首页还是它。
  await home();
  assert.deepEqual(await pressed(),['false','true']);
  assert.equal(await page.evaluate(()=>localStorage.getItem('work.home.lens')),'goals');
  const goalGroupsBefore=await page.locator('section[data-group="goal"]').evaluateAll(groups=>groups.map(group=>group.dataset.goal));
  assert(goalGroupsBefore.includes(goal.id));
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);
  assert.equal(overflow,false);
  assert.deepEqual(errors,[]);
  assert(network.some(r=>r.url==='beings://desktop/api/subagent/tasks/sub_report/messages'&&r.status===200));
  assert(network.some(r=>r.status===429&&r.mimeType==='text/plain'));
  assert(network.some(r=>r.url==='beings://desktop/api/subagent/projects'&&r.status===201));
  assert(network.some(r=>r.url==='beings://desktop/api/subagent/projects'&&r.status===400));
  await writeFile(path.join(output,'network.json'),JSON.stringify(network,null,2));
  // SPEC-UX3 §8：切到按目标 → 关窗重开 → 仍按目标。这个客户端关掉最后一个窗口就退出，重开就是用同一份用户数据再启动一次。
  await app.close();
  app=await launchDesktop(launch);
  const reopened=await app.firstWindow();reopened.setDefaultTimeout(12000);
  const reopenedErrors=[];reopened.on('pageerror',error=>reopenedErrors.push(error.message));
  await reopened.getByRole('button',{name:'+ 新建',exact:true}).waitFor();
  const lensAgain=reopened.getByRole('group',{name:'看法',exact:true});
  // 验：没有人点过任何东西，首页就是「按目标」：按钮按下的是它，列表是目标的组，没有按进度的三组。
  assert.deepEqual([await lensAgain.getByRole('button',{name:'按进度',exact:true}).getAttribute('aria-pressed'),await lensAgain.getByRole('button',{name:'按目标',exact:true}).getAttribute('aria-pressed')],['false','true']);
  assert.equal(await reopened.evaluate(()=>localStorage.getItem('work.home.lens')),'goals');
  assert.deepEqual(await reopened.locator('section[data-group="goal"]').evaluateAll(groups=>groups.map(group=>group.dataset.goal)),goalGroupsBefore);
  assert.equal(await reopened.locator('section[data-group="waiting"],section[data-group="doing"],section[data-group="done"]').count(),0);
  await reopened.screenshot({path:path.join(output,'home-goals-reopened.png')});
  assert.deepEqual(reopenedErrors,[]);
  console.log('Work home lens: 按目标 kept across closing the window and opening it again.');
  console.log('Work projects, persistence, delegation context, continuation, dispatch recovery and Network checks passed.');
} finally {await app?.close();await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}
