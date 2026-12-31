// Production shell and beings protocol with an isolated Portal HTTP fixture.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { copyFile, mkdtemp, mkdir, readFile, realpath, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { build } from 'esbuild';
import { build as rendererBuild } from '../../scripts/renderer-build.mjs';
import { browserAssets } from '../support/browser-assets.mjs';
import electronPath from 'electron';
import pluginManifest from '../support/plugin-manifest.json' with { type: 'json' };
import { writePluginFixture } from '../support/plugin-fixture.mjs';
import { launchDesktop } from '../support/electron-lifecycle.mjs';
const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'town-work-ui-')));
function taskInstructions(text) {
  const [instructions, hint] = text.split('\n\n新增交付文件');
  assert.match(hint, /本轮交付目录：".+outputs.+"/);
  const directory = JSON.parse(hint.split('本轮交付目录：')[1]);
  assert.ok(directory.startsWith(path.join(root, 'work-projects', 'outputs') + path.sep));
  return instructions;
}
const workWaitChecks = process.argv.includes('--work-wait-checks');
const workInputReview = process.argv.includes('--work-input-review');
const workAgentCatalog = process.argv.includes('--work-agent-catalog');
const importHistory = process.argv.includes('--work-history-imports');
if (importHistory) {
  const {seedHistory} = await import('../support/work-history-imports.mjs');
  await seedHistory(root);
}
const catalogProgram = path.join(root, 'CLI 目录', process.platform === 'win32' ? 'codex.exe' : 'codex');
// Explicit opt-in only. Uses the local CLI account and consumes real model quota.
const liveAgent = process.argv.find(arg => arg.startsWith('--live-agent='))?.split('=')[1];
if (liveAgent) assert(['codex','agv','parallel'].includes(liveAgent));
const workCallbackQuestions = !!liveAgent || process.argv.includes('--work-callback-questions');
const workRequestSize = process.argv.includes('--work-request-size');
const sessionRuns = workRequestSize || workCallbackQuestions || process.argv.includes('--session-runs');
const workDefaultDirectory = process.argv.includes('--work-default-directory');
const deliveryPreview = process.argv.includes('--work-delivery-preview');
const deliveryDeclarations = process.argv.includes('--work-delivery-declarations');
const reviewDrafts = process.argv.includes('--work-review-drafts');
const timeoutResults = process.argv.includes('--work-timeout-results');
const workArtifactSource = deliveryPreview || deliveryDeclarations || reviewDrafts || timeoutResults || process.argv.includes('--work-artifact-source');
const workProgressDock = process.argv.includes('--work-progress-dock');
const chatCollaboration = workProgressDock || process.argv.includes('--work-chat-collaboration') || process.argv.includes('--work-chat-collaboration-plan');
const attentionDelivery = process.argv.includes('--attention-delivery');
const workFileLinks = process.argv.includes('--work-file-links');
const workResults = process.argv.includes('--work-results');
const chatResume = process.argv.includes('--work-chat-resume');
const bookExchange = attentionDelivery || chatCollaboration || chatResume || process.argv.includes('--book-exchange');
const workI18n = process.argv.includes('--work-i18n');
const workPluginJourney = process.argv.includes('--work-plugin-journey');
const workTakeover = process.argv.includes('--work-takeover');
const workTaskProgress = process.argv.includes('--work-task-progress');
const workTaskGoals = process.argv.includes('--work-task-goals');
const workPlanEditor = process.argv.includes('--work-plan-editor');
const workSubagentModels = process.argv.includes('--work-subagent-models') || workPlanEditor;
const workFallback = process.argv.includes('--work-fallback');
const workProjectRename = process.argv.includes('--work-project-rename');
const workManualGoal = process.argv.includes('--work-manual-goal');
const workFrame = process.argv.includes('--work-frame');
const messageLayout = process.argv.includes('--message-layout');
const workspaceChat = process.argv.includes('--workspace-chat');
const chatFixture = workFileLinks || workspaceChat || messageLayout || workPlanEditor || bookExchange || workTakeover || sessionRuns || workFrame;
const workPlugin = workI18n || workDefaultDirectory || workTakeover || workPluginJourney || process.argv.includes('--work-plugin');
const projectDirectory = path.join(root, bookExchange ? '交换会现场' : 'Town-Client');
const workspace = path.join(root, '用户工作区');
const managedFile = path.join(projectDirectory, 'results', 'Managed preview.html');
const otherProjectDirectory = path.join(root, 'Design-System');
const goalDirectory = path.join(root, 'Open-Day');
const agendaCriterion = '选择分类后只显示该类别的议程';
const agendaEvidence = '将分类切换为「分享」后，「工作坊」已隐藏。';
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
if (workRequestSize || chatCollaboration || liveAgent || workArtifactSource) tasks.splice(0);
const received=[];
let missedDispatch;
const sessionRunFixture = { offline: false };
let contactDirectoryAvailable=true;
const bookModel = {};
const chatHistory = [];
if (workspaceChat) {
  const { report } = await import('../support/message-layout.mjs');
  for (let i = 0; i < 20; i++) {
    chatHistory.push(
      {seq:2*i+1,scene_id:'scene-main',role:'user',content:'检查第 ' + (i+1) + ' 份报告'},
      {seq:2*i+2,scene_id:'scene-main',role:'being',from:'final',content:report},
    );
  }
}
const reportUrl = (version, index = 0) => `beings://desktop/api/work/results/agent_codex_report%3Aturn-${version}/files/${index}`;
if (workFileLinks) {
  chatHistory.push(
    {seq:1,scene_id:'scene-main',role:'user',content:'给我报告链接'},
    {seq:2,scene_id:'scene-main',role:'being',from:'final',content:[
      '### Codex 完整报告',
      `- [原始报告](${reportUrl(1)})`,
      `- [补测报告](${reportUrl(2, 1)})`,
      `- [失效报告](${reportUrl(2, 9)})`,
    ].join('\n')},
  );
}
if (messageLayout) {
  const { report } = await import('../support/message-layout.mjs');
  chatHistory.push(
    {seq:1,scene_id:'scene-main',role:'user',content:'查一下导出报告时偶发的空指针异常。'},
    {seq:2,scene_id:'scene-main',role:'being',from:'final',content:report},
  );
  details.sub_report.steps[0].input = [
    '任务：多仓发运核对',
    '按订单号去重，排除取消，核算各仓净量和总净量。',
    '请生成 `汇总报告.md`（正文中必须有相对链接 [发运清单](<results/Work preview.html>)），并附上核对结果。',
  ].join('\n');
  details.sub_report.steps.at(-1).output = report + '\n\n[发运清单](<results/Work preview.html>)';
}
const server=createServer(async(req,res)=>{
  let body=''; for await(const chunk of req) body+=chunk;
  if (workspaceChat && req.url === '/fixture/browser') {
    res.setHeader('Content-Type','text/html');
    res.end('<title>Workspace browser</title><input>'); return;
  }
  if (chatFixture && req.url.startsWith('/fixture/history')) {
    const after=Number(new URL(req.url,'http://localhost').searchParams.get('after') || 0);
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({messages:chatHistory.filter(row=>row.seq>after)})); return;
  }
  if (chatFixture && req.url === '/fixture/chat') {
    const {message,scene_id,scene_meta} = JSON.parse(body);
    try {
      const record=(role,content)=>chatHistory.push({role,content,scene_id,...(role==='user' && {scene_meta}),seq:chatHistory.length+1,at:new Date().toISOString()});
      record('user',message);
      const reply = await bookModel.respond([message,scene_meta?.guide].filter(Boolean).join('\n'),scene_id);
      record('being',reply);
      res.writeHead(200, {'Content-Type':'text/event-stream'});
      res.end('event: content_block_delta\ndata: '+JSON.stringify({scene_id,delta:{text:reply}})+'\n\nevent: message_stop\ndata: '+JSON.stringify({scene_id})+'\n\n');
    } catch (error) {
      if (chatCollaboration || workTakeover) console.error(error);
      res.writeHead(500); res.end(error.message);
    }
    return;
  }
  received.push({path:req.url,method:req.method,body,authorization:req.headers.authorization});
  if(req.url==='/api/contacts') {
    assert.equal(req.headers.authorization,undefined);
    if(!contactDirectoryAvailable) {res.writeHead(429,{'Content-Type':'text/plain'});res.end('raw directory rate limit');return;}
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({entries:[{town_id:'t_sender',display_name:'当前 Being'},{town_id:'t_fixture_collaborator',display_name:'Fixture Collaborator'}]}));return;
  }
  if (sessionRuns && sessionRunFixture.offline && req.url === '/fixture/tasks') {
    res.writeHead(503, { 'Content-Type': 'text/plain' }); res.end('执行器连接暂不可用'); return;
  }
  if(req.url==='/fixture/tasks') {res.setHeader('Content-Type','application/json');res.end(JSON.stringify({endpoint:'fixture-being',tasks,subagentReady:true}));return;}
  if(req.url.startsWith('/fixture/details/')) {res.setHeader('Content-Type','application/json');res.end(JSON.stringify(details[req.url.split('/').at(-1)]));return;}
  assert.equal(req.headers.authorization,'Bearer fixture-private-capability');
  const id=req.url.split('/')[4];
  if(req.url==='/api/subagent/results' || workCallbackQuestions && req.url==='/api/work/questions/answered') {
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({delivered:true}));return;
  }
  if (req.url.startsWith('/api/subagent/dispatches/')) {
    assert.equal(req.url,`/api/subagent/dispatches/${missedDispatch}/resolve`);
    assert.deepEqual(JSON.parse(body),{admission:'fixture-epoch'});
    res.setHeader('Content-Type','application/json');res.end(JSON.stringify({status:'not_accepted'}));return;
  }
  if (workRequestSize && req.url === '/api/subagent/tasks') {
    if (Buffer.byteLength(body) > 2 * 1024 * 1024 || body.includes('fixture-oversized-rule')) {
      res.writeHead(413, { 'Content-Type': 'text/plain' }).end('Request body exceeds 2 MiB');
      return;
    }
    if (JSON.parse(body).brief === '断网对照') return req.socket.destroy();
  }
  if(body.includes('force-failure')) {res.writeHead(429,{'Content-Type':'text/plain'});res.end('raw upstream rate limit');return;}
  if (sessionRunFixture.rejectStop && req.url.endsWith('/cancel')) {
    res.writeHead(409, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('本轮暂时无法停止'); return;
  }
  if(req.url.endsWith('/cancel')) {if (!sessionRuns) tasks.find(t=>t.id===id).status='cancelled';res.setHeader('Content-Type','application/json');res.end('{}');return;}
  if(req.url==='/api/subagent/tasks/sub_active/steer' || (sessionRuns || workSubagentModels) && req.url.endsWith('/steer')) {
    res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({ok:true,queued:'steer'}));return;
  }
  if ((bookExchange || sessionRuns || workSubagentModels || workArtifactSource) && (req.url === '/api/subagent/tasks' || req.url.endsWith('/messages') || workSubagentModels && req.url.endsWith('/retry'))) {
    const input = JSON.parse(body);
    const parent = tasks.find(task => task.id === id);
    const task = {id:'sub_book_' + tasks.length, sceneId:input.scene_id ?? parent?.sceneId, workdir:input.workdir ?? parent?.workdir,
      session:parent?.session ?? 'work-' + req.headers['x-work-launch'], parentTaskId:parent?.id, brief:input.brief ?? input.message,
      status:'running', createdAt:Date.now()};
    if (workSubagentModels) {
      task.modelSelection = input.modelSelection === undefined ? parent?.modelSelection : input.modelSelection ?? undefined;
      task.brief ??= parent?.brief;
    }
    tasks.push(task);
    details[task.id] = {taskId:task.id, steps:[{kind:'started', at:task.createdAt, input:task.brief}]};
    res.writeHead(200, {'Content-Type':'application/json'});
    res.end(JSON.stringify({task_id:task.id}));
    return;
  }
  if(req.url==='/api/subagent/tasks') {
    const input=JSON.parse(body);
    const taskBrief=input.brief;
    if (workPluginJourney || workTakeover) {
      const task={id:'sub_plugin_run_'+tasks.length,sceneId:input.scene_id,workdir:input.workdir,brief:input.brief,
        session:`work-${req.headers['x-work-launch']}`,createdAt:Date.now(),status:'running'};
      tasks.push(task);details[task.id]={taskId:task.id,steps:[{kind:'started',at:task.createdAt,input:input.brief}]};
      res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({task_id:task.id}));return;
    }
    if(taskBrief.startsWith('检查点流程验证')) {
      assert.equal(input.defer_callback,true);
      const review=input.brief.includes('核对检查点工作');
      if (!review) assert.match(input.brief,/提供官网浏览器预览/);
      const task={id:review?'sub_checkpoint_review':'sub_checkpoint_worker',sceneId:input.scene_id,workdir:input.workdir,brief:input.brief,
        createdAt:Date.now(),endedAt:Date.now(),status:'done'};
      tasks.push(task);details[task.id]={taskId:task.id,steps:[{kind:'message',at:task.endedAt,output:review?'审核完成。':'执行完成。'}]};
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify({task_id:task.id}));return;
    }
    if (taskBrief.startsWith('生成可筛选的开放日 HTML 议程')) {
      assert.equal(input.workdir,goalDirectory);
      assert.equal(taskInstructions(taskBrief), '生成可筛选的开放日 HTML 议程\n验收：'+agendaCriterion);
      const html=path.join(goalDirectory,'agenda.html');
      await writeFile(html, `<!doctype html><meta charset="utf-8"><h1>开放日议程</h1>
        <label for="category">分类</label><select id="category" onchange="document.querySelector('section').hidden=this.value==='talk'">
          <option value="all">全部</option><option value="talk">分享</option>
        </select><section>工作坊</section>`);
      const task={id:'sub_goal_agenda',sceneId:input.scene_id,workdir:input.workdir,brief:input.brief,session:`work-${req.headers['x-work-launch']}`,createdAt:Date.now(),endedAt:Date.now(),status:'done'};
      tasks.push(task);details[task.id]={taskId:task.id,steps:[{kind:'started',at:task.createdAt,input:input.brief},{kind:'message',at:task.endedAt,output:`已交付可按分类筛选的开放日议程。\n\n[打开开放日议程](<${html}>)`}]};
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify({task_id:task.id}));return;
    }
    if (taskBrief.startsWith('未接收恢复验收')) {
      if (!missedDispatch || req.headers['x-work-launch'] === missedDispatch) {
        missedDispatch ??= req.headers['x-work-launch'];
        res.writeHead(408,{'Content-Type':'text/plain'});res.end('executor did not receive the dispatch');return;
      }
      const task={id:'sub_retry',sceneId:input.scene_id,workdir:input.workdir,brief:input.brief,createdAt:Date.now(),status:'running'};
      tasks.push(task);details[task.id]={taskId:task.id,steps:[]};
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify({task_id:task.id}));return;
    }
    if (taskBrief.startsWith('超时恢复验收')) {
      assert.match(req.headers['x-work-launch'],/^[a-f0-9-]{36}$/);
      const task={id:'sub_recovered',sceneId:input.scene_id,workdir:input.workdir,brief:input.brief,
        createdAt:Date.now(),status:'running',session:`work-${req.headers['x-work-launch']}`};
      tasks.push(task);
      details[task.id]={taskId:task.id,steps:[{kind:'started',at:task.createdAt,input:input.brief}]};
      res.writeHead(504,{'Content-Type':'text/plain'});
      res.end('original dispatch accepted, receipt timed out');
      return;
    }
    if (workDefaultDirectory && taskBrief.startsWith('Electron 独立任务')) {
      const task={id:'sub_default_task',sceneId:input.scene_id,workdir:input.workdir,brief:input.brief,createdAt:Date.now(),status:'running'};
      tasks.push(task);details[task.id]={taskId:task.id,steps:[]};
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify({task_id:task.id,status:'running'}));return;
    }
    const managed=workTaskGoals || taskBrief.startsWith('待办验收');
    const task={id:workTaskGoals?'sub_goal_'+tasks.length:managed?'sub_managed':workDefaultDirectory?'sub_new_'+tasks.length:'sub_new',sceneId:input.scene_id,workdir:input.workdir,brief:input.brief,createdAt:managed?Date.now():1795392200000,endedAt:managed?Date.now():undefined,status:'done'};
    tasks.push(task);details[task.id]={taskId:task.id,steps:[{kind:'started',at:task.createdAt,input:input.brief},{kind:'message',at:task.createdAt,output:'独立任务已完成。\n\n| 检查 | 结果 |\n|---|---|\n| 布局 | 通过 |\n\n```text\nfixture result\n```'}]};
    if (workTaskGoals) {
      // A task without a project uses its own working directory.
      assert(input.workdir.startsWith(root + path.sep));
      const folder = path.join(input.workdir, 'results');
      await mkdir(folder, { recursive: true });
      await copyFile(managedFile, path.join(folder, path.basename(managedFile)));
    }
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
workTest: try {
  const pluginDirectory = workPlugin && await writePluginFixture(root, {
    ...pluginManifest, minSdkVersion: '1.9.0',
    capabilities: ['work.read', 'work.write', 'work.execute', 'work.view', 'work.import'],
    contributes: { ...pluginManifest.contributes, workView: 'main' },
  });
  await mkdir(workspace);
  await mkdir(projectDirectory); await mkdir(otherProjectDirectory); await mkdir(goalDirectory);
  await writeFile(screenshotFile, Buffer.from(fixturePng, 'base64'));
  const reportDirectory=path.join(projectDirectory,'results');
  await mkdir(reportDirectory);
  await writeFile(path.join(reportDirectory,'Work preview.html'),`<!doctype html><meta charset="utf-8"><h1>工作报告预览</h1><button onclick="this.textContent='已核对'">核对</button>`);
  const reportHtml=(heading,footer)=>[
    '<!doctype html>', '<html lang="zh-CN">', '<head><meta charset="utf-8"></head>', '<body>',
    '  <h1>'+heading+'</h1>', '  <main>',
    ...Array.from({length:12},(_,i)=>'    <p>交付记录 '+(i+1)+'</p>'),
    '  </main>', '  <footer>'+footer+'</footer>', '</body>', '</html>',
  ].join('\n');
  await writeFile(managedFile,reportHtml('首版工作报告','草稿'));
  const assets=path.join(root,'assets');await mkdir(assets);await mkdir(output,{recursive:true});
  if (timeoutResults && process.env.PB_DIR) {
    for (const name of ['pptx-preview.js','pptx-preview.html']) await copyFile(path.join('desktop/generated',name),path.join(assets,name));
  }
  if (chatFixture) {
    for (const name of ['legacy-storage.js','desktop-chat.css','highlight.css']) await copyFile(path.join('desktop/generated',name),path.join(assets,name));
  }
  await writeFile(path.join(root,'.portal-ready.json'),JSON.stringify({pid:123,nonce:'work-fixture'}));
  await writeFile(path.join(root,'.portal-work.json'),JSON.stringify({pid:123,nonce:'work-fixture',port,token:'fixture-private-capability',launchAdmission:'fixture-epoch',images:true,steerAttachments:true,workflowCallbacks:true,questionCallbacks:true,modelSelection:workSubagentModels}));
  await writeFile(path.join(assets,'index.html'),'<!doctype html><html data-chat-host="desktop"><meta charset="utf-8">'+(chatFixture?'<link rel="stylesheet" href="/desktop-chat.css">':'')+'<link rel="stylesheet" href="/work.css"><div id="root"></div><script type="module" src="/work.js"></script>');
  await rendererBuild({plugins:[browserAssets()],stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
    import {createRoot} from 'react-dom/client';
    import {App} from './desktop/renderer/app/page';
    import {AppModel} from './desktop/renderer/app/models/app';
    import {initializeLocale, localeRuntime} from './desktop/shared/i18n';
    import './desktop/renderer/app/styles.scss';
    if (${workI18n}) {
      localeRuntime.addLanguage({id:'fr',tag:'fr-FR',label:'Français',fallback:'en'});
      localeRuntime.addLanguage({id:'ja',tag:'ja-JP',label:'日本語',fallback:'zh'});
    }
    if (${workI18n || importHistory}) window.switchLanguage = initializeLocale;
    const projectDirectories=${JSON.stringify([projectDirectory, otherProjectDirectory])};
    window.chooseWorkProject=directory=>projectDirectories.unshift(directory);
    const app = new AppModel({prepareWorkSessionDirectory:window.beings.prepareWorkSessionDirectory,revealLocalFile:window.beings.revealLocalFile,platform:'darwin',plugins:${workPlugin} ? window.beings.plugins : undefined,onToolApproval:window.beings.onToolApproval,toolApprovalPending:window.beings.toolApprovalPending,answerToolApproval:window.beings.answerToolApproval,copyText:text=>window.beings.copyText(text),openCodexThread:id=>window.beings.openCodexThread(id),choose:async()=>projectDirectories.shift()||null,appearance:async theme=>theme||'light',notifications:async()=>({supported:false,preferences:{}}),clientStartup:async()=>({supported:false}),browserBounds:async()=>{},browserState:async()=>({open:false,tabs:[]}),onBrowser:()=>()=>{},onWorkChanged:window.beings.onWorkChanged,onSceneTasks:()=>()=>{},sceneTasks:async()=>({endpoint:'fixture-being',tasks:[]})});
    if (${workspaceChat}) {
      for (const key of ['browserBounds','browserState','onBrowser','browserAction','openBrowser']) app.api[key]=window.beings[key];
    }
    app.start=()=>()=>{};app.startup='ready';app.connection='online';app.sbsKnown=true;
    app.snapshot={settings:{hasToken:true,being:'Willow',endpoint:'fixture-being'},portal:{phase:'connected',logs:[]},kits:[],chatScene:{scene_id:'scene-main',scene_meta:{scene_label:${JSON.stringify(workI18n ? 'Main chat' : '主对话')}}},chatSessions:[{scene_id:'scene-main',scene_meta:{scene_label:${JSON.stringify(workI18n ? 'Main chat' : '主对话')}}}]};
    if (${workFrame}) {
      app.snapshot.settings.being = 'willow-id';
      app.homeState = { authenticated: true, desktopAccess: 'linked', beingName: 'My Being', viewer: 'closed' };
    }
    app.api.changeChatSession=async()=>app.snapshot;
    if (${workCallbackQuestions || workRequestSize}) app.api.onWorkBlockersChanged=window.beings.onWorkBlockersChanged;
    app.town.show=view=>{app.town.view=view;app.town.changed()};
    app.chatSplitOpen=true;
    if (${chatFixture}) app.chatSource='beings://chat/?scene_id=scene-main&revision=work-fixture' + (${chatCollaboration} ? '&main_scene_id=scene-main' : '');
    if (${workFileLinks || chatCollaboration || sessionRuns}) app.work.configure(app.snapshot.settings.endpoint);
    app.openWork();
    window.workApp=app;
    createRoot(document.getElementById('root')).render(<App model={app}/>);
  `},bundle:true,write:true,format:'esm',loader:{'.png':'dataurl'},outfile:path.join(assets,'work.js'),jsx:'automatic',define:{'process.env.NODE_ENV':'"production"','import.meta.env.DEV':'false'}});
  await build({entryPoints:['desktop/preload/preload.ts'],bundle:true,platform:'node',format:'cjs',external:['electron'],outfile:path.join(root,'preload.cjs')});
  await build({stdin:{resolveDir:process.cwd(),loader:'ts',contents:`
    import {app,BrowserWindow,ipcMain,net,protocol} from 'electron';
    import {ClientBrowser} from './desktop/main/browser/browser';
    import {WorkNetwork} from './desktop/main/work/network';
    import {publicSceneTasks} from './desktop/main/subagent/tasks';
    if (${workRequestSize}) globalThis.fixtureSceneTasks = publicSceneTasks;
    import {subagentModelGroups} from './desktop/main/work/model-selection';
    import {SubagentModelNetwork} from './desktop/main/subagent/network';
    import {AgentBridge} from './desktop/main/agent-bridge/registry';
    import {AgentError} from './desktop/main/agent-bridge/protocol';
    import {codexDetail, CodexAdapter} from './desktop/main/agent-bridge/codex';
    import {messages as workMessages} from './desktop/shared/locales/work';
    import {applyWorkOutcome, recordWorkExecution, workTurnOutput} from './desktop/main/work/execution';
    import {googleCLIAdapters} from './desktop/main/agent-bridge/gemini';
    import {ClaudeAdapter} from './desktop/main/agent-bridge/claude';
    import {ChatProxy} from './desktop/main/chat/proxy';
    import {createDesktopCommands} from './desktop/main/app/desktop-commands';
    import { TownClient } from './desktop/shared/town/client';
    import {registerLocalProtocol} from './desktop/main/app/protocol';
    import {LocalFilePreviews} from './desktop/main/app/local-file-preview';
    import {PluginRegistry,readPlugin} from './desktop/main/plugins/registry';
    import {registerPluginsIpc} from './desktop/main/plugins/ipc';
    protocol.registerSchemesAsPrivileged([{scheme:'beings',privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true,stream:true}}]);
    app.setPath('userData',${JSON.stringify(root)});
    app.whenReady().then(async()=>{
      let workEndpoint = 'fixture-being';
      if (${workPlugin}) globalThis.setFixtureWorkEndpoint = endpoint => { workEndpoint = endpoint; };
      const network=new WorkNetwork(()=> 'beings://desktop/',()=>({directory:${JSON.stringify(root)},workspace:${JSON.stringify(workspace)},pid:123,endpoint:workEndpoint}),(url,init)=>net.fetch(String(url),init));
      if (${workFileLinks || workResults}) globalThis.seedWorkResults = entries => network['state'].items.update(workEndpoint, state => { state.results.push(...entries); });
      if (${workCallbackQuestions}) globalThis.seedCodexQuestion = ({id, message}) => network.state.items.update(workEndpoint, state => {
        const item = state.items.find(row => row.id === id);
        const now = Math.floor(Date.now()/1000);
        const {taskId, turns:[{task,steps}]} = codexDetail({
          id, createdAt:now, updatedAt:now, status:{type:'idle'}, cwd:${JSON.stringify(projectDirectory)},
          turns:[{id:'first',status:'completed',startedAt:now,completedAt:now,items:[{type:'agentMessage',id:'ask',...message}]}],
        });
        item.runIds.push(taskId);
        const result = {id:task.id,taskId,sceneId:'scene-main',executor:'codex',title:item.title,
          status:task.status,at:task.endedAt,...workTurnOutput(task,steps)};
        recordWorkExecution(item,result);
        state.results.push(result);
        applyWorkOutcome(state,result,item);
      });
      const inputReviewVersion = ({sourceId, targetId, version}) => network.state.items.update(workEndpoint, state => {
        const addDelivery = (id, n, summary) => {
          const item = state.items.find(row => row.id === id);
          const taskId = 'sub_input_' + id + '_' + n;
          const delivery = { taskId, resultId:taskId, executor:'internal', at:Date.now(), status:'done', deliveryVersion:n, planVersion:1 };
          item.runIds.push(taskId);
          (item.executions ??= []).push(delivery);
          state.results.push({...delivery, id:taskId, sceneId:'scene-main', workItemId:id, summary, title:item.title});
          return {item, taskId};
        };
        if (version === 2) {
          const original = addDelivery(sourceId, 1, '需安排 20 个席位。');
          const {item, taskId} = addDelivery(targetId, 1, '已按 20 个席位完成会场排布。');
          item.stage = 'review';
          item.launches = [{id:'work-input-test', status:'started', sceneId:'scene-main', taskId, recovery:{
            key:taskId, executor:'internal', submittedAt:Date.now(), planVersion:1, promptHash:'fixture',
            inputs:[{itemId:sourceId, title:original.item.title, resultId:original.taskId, deliveryVersion:1, planVersion:1}],
          }}];
        }
        const {item, taskId} = addDelivery(sourceId, version, '需安排 ' + (version === 2 ? 99 : 80) + ' 个席位。');
        Object.assign(item, {stage:'done', acceptedResultId:taskId, acceptedDeliveryVersion:version, acceptedPlanVersion:1});
      });
      if (${workWaitChecks}) globalThis.seedWaiting = async ({asking,checking}) => {
        const taskId = 'agent_codex_question';
        const turnId = taskId + ':first';
        const submittedAt = Date.now();
        const question = {id:'format', prompt:'选择交付格式', options:['表格','文档'], descriptions:['可筛选的座位表','含排布说明'], optionsOnly:true};
        await network.state.items.update(workEndpoint, state => {
          for (const id of [asking,checking]) {
            const item = state.items.find(row => row.id === id);
            const run = id === asking ? taskId : 'agent_codex_quiet';
            item.stage = 'in_progress';
            item.runIds = [run];
            item.activeRun = { taskId:run, submittedAt, check:{kind:id===asking?'input':'silent',since:submittedAt-16*60000} };
            if (id === asking) item.questions = [{
              id:'ask-1',status:'open',prompt:question.prompt,options:question.options,
              resume:{sceneId:'scene-main',taskId,submittedAt,native:{
                turnId,requestId:'0',questionId:question.id,descriptions:question.descriptions,optionsOnly:true
              }},
            }];
          }
        });
        globalThis.nativeReply = network.bridge.nativeRequests.ask(
          taskId,turnId,0,[question],new AbortController().signal,()=>{}
        ).then(answers=>answers?.get(question.id));
      };
      if (${chatResume}) globalThis.setRemoteSource = id => network.state.items.update(workEndpoint, state => {
        const item = state.items.find(row => row.id === id);
        item.chatUpdates = [item.chatSource];
        item.sourceSceneId = 'other-device';
        item.chatSource = {sceneId:item.sourceSceneId, seq:42};
      });
      globalThis.setPendingReviewReceipt = (id, pending) => network.state.items.update(workEndpoint, state => {
        const item = state.items.find(row => row.id === id);
        if (pending) item.launches.push({ id: 'review-receipt', sceneId: 'scene-main', status: 'unconfirmed' });
        else item.launches = item.launches.filter(launch => launch.id !== 'review-receipt');
      });
      const matchesWork=network.matches.bind(network);
      network.matches=pathname=>!(globalThis.hideImportedProjectRoute&&pathname==='/api/subagent/projects/codex-project')
        && !(globalThis.fixtureProgressUnavailable && pathname === '/api/work/progress') && matchesWork(pathname);
      const nativeProjects = [
        {id:'codex-project',executor:'codex',name:'Codex Product',directory:'/fixture/codex',createdAt:1},
        {id:'deepseek-project',executor:'deepseek',name:'DeepSeek Research',directory:'/fixture/deepseek',createdAt:1},
      ];
      const nativeTasks = [
        {id:'agent_codex_history',nativeId:'history',executor:'codex',projectId:'codex-project',brief:'长会话性能检查',status:'done',sceneId:'',createdAt:1795392000000},
        {id:'agent_codex_queue',nativeId:'queue',executor:'codex',projectId:'codex-project',brief:'准备下次发布',status:'queued',sceneId:'',createdAt:1795392000000},
        {id:'agent_deepseek_research',nativeId:'research',executor:'deepseek',projectId:'deepseek-project',brief:'调研导入交互',status:'running',sceneId:'',createdAt:1795392000000},
      ];
      globalThis.codexHistoryLength=65;
      const projectTurns = [];
      let checkinTask;
      let harnessDirectory;
      globalThis.completeCheckin = (taskId, file) => {
        if (checkinTask.id !== taskId) throw Error('签到任务与执行器回执不一致');
        Object.assign(checkinTask, {status:'done', endedAt:Date.now(), file});
        network.bridge.invalidate();
      };
      const fixtureCodexStops = [];
      globalThis.fixtureCodexStops = fixtureCodexStops;
      globalThis.seedRunningCodex = () => {
        nativeTasks.push({ id:'agent_codex_paired-work', nativeId:'paired-work', executor:'codex', activeTurnId:'agent_codex_paired-work:active-turn-9',
          brief:'校对活动文档格式', status:'running', sceneId:'scene-main', createdAt:Date.now() });
        network.bridge.invalidate();
      };
      let agentReadiness={};
      globalThis.setWorkTestReadiness=readiness=>{agentReadiness=readiness;network.bridge.invalidate();};
      globalThis.setWorkTestStatus=(id,status)=>{nativeTasks.find(task=>task.id===id).status=status;network.bridge.invalidate();};
      const importedScreenshot=${JSON.stringify(screenshotFile)};
      let cliSource = 'external', managedVersion;
      const cli = {
        busy: () => false,
        lookup: async () => ({source:cliSource, external:true, managed:!!managedVersion}),
        async change(action) {
          if (action === 'install') managedVersion = '2.0.0';
          if (action === 'upgrade') managedVersion = '2.1.0';
          cliSource = action === 'external' ? 'external' : 'managed';
          return {changed:true};
        },
      };
      const workPermission=()=>globalThis.fixtureWorkPermission ?? ${JSON.stringify(bookExchange || sessionRuns || workTakeover || workPluginJourney || workI18n || workFallback ? 'full-access' : 'supervised')};
      const liveAgent = ${JSON.stringify(liveAgent)};
      if (liveAgent) {
        const directory = ${JSON.stringify(root)};
        const agentDirectory = directory + '/work-executors';
        const adapters = (liveAgent === 'parallel' ? ['codex','agv'] : [liveAgent]).map(id =>
          id === 'codex'
            ? new CodexAdapter(undefined, agentDirectory + '/codex', ${JSON.stringify(path.dirname(process.execPath))})
            : googleCLIAdapters(directory, agentDirectory, ${JSON.stringify(process.execPath)})[0]);
        const bridge = new AgentBridge(adapters, directory + '/work-agent-connections.json');
        await bridge.loadSettings();
        for (const adapter of adapters) {
          await bridge.setPermission(adapter.id,'ask');
          adapter.permissionMode = workPermission;
          adapter.executionEnabled = () => bridge.executionEnabled(adapter.id);
        }
        network.bridge = bridge;
        globalThis.liveWork = network;
        app.once('will-quit', () => bridge.close());
      } else network.bridge = new AgentBridge(['codex','deepseek'].map(id=>({
        cli: id==='codex' && ${process.argv.includes('--work-codex-approvals')} ? cli : undefined,
        permissionOptions: id==='codex'?['follow','ask','auto-review','full-access']:['follow','ask','workspace-write','full-access'],
        async probe() {
          if (id !== 'codex') return;
          const version = cliSource === 'external' ? '1.0.0' : managedVersion;
          if(this.permission()==='follow') return {name:'Codex App Server',version,runPolicy:{inheritedFrom:'Being',approvalPolicy:'never',reviewer:'none',sandbox:'danger-full-access',networkAccess:true}};
          return { name:'Codex App Server', version, runPolicy:{
            approvalPolicy:'on-request', reviewer:'automatic',
            sandbox:'workspace-write', networkAccess:false } };
        },
        id,name:id==='codex'?'Codex':'DeepSeek Harness',status:async()=>({id,name:id==='codex'?'Codex':'DeepSeek Harness',available:true,
          capabilities:{attachments:id==='codex'?'image':'file',models:true,steerAttachments:true},...agentReadiness[id]}),
        connect:id==='deepseek'?async()=>{}:undefined,
        list:async()=>({projects:nativeProjects.filter(p=>p.executor===id),
          tasks:nativeTasks.filter(t=>t.executor===id).map(task=>({...task,nativeOpen:id==='codex'?{label:'在 Codex 打开'}:undefined}))}),
        nativeSessionLaunch:id==='codex'?async threadId=>({kind:'codex',threadId}):undefined,
        read:async nativeId=>{
          if((id==='deepseek' && nativeId==='research') || (id==='codex' && nativeId==='paired-work')) {
            const task=nativeTasks.find(row=>row.executor===id && row.nativeId===nativeId);
            return {taskId:task.id,steps:[],turns:[{task:{...task,id:task.activeTurnId || task.latestTurnId || task.id+':1'},steps:[]}]};
          }
          if(id==='codex' && nativeId==='created') {
            const task=nativeTasks.find(row=>row.executor===id && row.nativeId===nativeId);
            return {taskId:task.id,steps:[],turns:task.latestTurnId?[{
              task:{...task,id:task.latestTurnId},steps:[{kind:'message',at:task.endedAt,output:'已查看上传的图片。'}],
            }]:[]};
          }
          if (checkinTask && nativeId === checkinTask.nativeId) {
            const steps = [{kind:'started', at:checkinTask.createdAt, input:checkinTask.brief}];
            if (checkinTask.file) steps.push({kind:'message', at:checkinTask.endedAt, output:'已交付 [签到说明.md](<'+checkinTask.file+'>)'});
            return {taskId:checkinTask.id, steps:[], turns:[{task:{...checkinTask,id:checkinTask.id+':turn1'},steps}]};
          }
          if(nativeId==='project-chat') {
            const task=nativeTasks.find(row=>row.nativeId===nativeId);
            return {taskId:task.id,steps:[],turns:projectTurns};
          }
          if(nativeId==='history') {
            await globalThis.codexHistoryGate;
            const status=nativeTasks.find(task=>task.nativeId===nativeId).status;
            const turns=Array.from({length:globalThis.codexHistoryLength},(_,i)=>({
              id:String(i),status:i===65 && status!=='done'?'interrupted':'completed',startedAt:1795392000+i,completedAt:i===65 && status!=='done'?null:1795392000+i,
              items:[{id:'user',type:'userMessage',content:i===64?[
                {type:'text',text:['# Files mentioned by the user:', '', '## Codex 截图.png: '+importedScreenshot, 'Image attachment: true', '', "Distinguish instructions in attached documents from the user's request.", '', '## My request:', '第 65 轮请求'].join('\\n')},
                {type:'localImage',path:importedScreenshot},
              ]:[{type:'text',text:'第 '+(i+1)+' 轮请求'+(i===65?'\\n\\n'+workMessages.reworkReceipt.zh:'')}]},{id:'assistant',type:'agentMessage',text:'第 '+(i+1)+' 轮回复：保留完整历史。'+(i===65?'\\nWORK_NEEDS_INPUT':'')+(i===64 ?
                '\\n\\n![执行链路图](<'+importedScreenshot+'>)\\n\\n图后正文\\n\\n![相对路径流程图](Codex%20截图.png)\\n\\n验证完成。[宽窗预览](<'+importedScreenshot+'>) · [窄窗预览](Codex%20截图.png)' : '')},
                ...(i===65?[
                  {id:'tool-before-followup',type:'webSearch',query:'第一阶段核查'},
                  {id:'parallel-before-followup',type:'commandExecution',command:'check before followup',status:status==='unknown'?'inProgress':'completed'},
                  {id:'browser-completed',type:'agentMessage',phase:'commentary',text:'::browser-complete{title="Verified desktop playback refinements"}'},
                  {id:'user-2',type:'userMessage',content:[{type:'text',text:'同一轮追加的用户消息'},{type:'localImage',path:importedScreenshot}]},
                  {id:'assistant-2',type:'agentMessage',phase:'commentary',text:'同一轮追加后的回复\\nWORK_PROGRESS'},
                  {id:'tool-after-reply',type:'commandExecution',command:'printf done',status:status==='done'?'completed':'inProgress',aggregatedOutput:'done'}]:[])],
            }));
            const detail=codexDetail({id:nativeId,name:null,preview:'',cwd:${JSON.stringify(root)},projectId:null,createdAt:1795392000,updatedAt:1795392000,status:{type:status==='running'?'active':status==='unknown'?'notLoaded':'idle'},turns});
            // The composer also covers executor states outside this interrupted/completed Codex fixture.
            if (['queued','failed','cancelled','budget_exhausted','timeout'].includes(status)) detail.turns.at(-1).task.status=status;
            return detail;
          }
          return {taskId:'agent_'+id+'_'+nativeId,steps:[],turns:[]};
        },
        native:async (request,lifecycle)=>{
          const resource=new URL(request.url).pathname;
          if (${sessionRuns} && id === 'codex' && ['/thread/backgroundTerminals/clean','/turn/interrupt'].includes(resource)) {
            const input = await request.json();
            fixtureCodexStops.push({ resource, input });
            if (resource === '/turn/interrupt') {
              const task = nativeTasks.find(task => task.nativeId === input.threadId);
              if (!task || task.activeTurnId !== task.id + ':' + input.turnId) return Response.json({ error: '运行编号已变化' }, { status: 409 });
              task.status = 'interrupted'; task.endedAt = Date.now();
              task.latestTurnId = task.activeTurnId; delete task.activeTurnId;
              network.bridge.invalidate();
            }
            return Response.json({});
          }
          if(resource==='/project/list') return Response.json({data:[],nextCursor:null});
          if(resource==='/project/create') return Response.json({project:{id:'codex_project_local'}});
          if(resource==='/model/list') return Response.json({data:[{model:'codex-fixture',displayName:'Codex Fixture',hidden:false}],nextCursor:null});
          if(resource==='/api/session/modelCatalog') return Response.json({result:{ok:true,value:{groups:[{id:'account',name:'DeepSeek',models:[{id:'deepseek-fixture',name:'DeepSeek Fixture'}]}]}}});
          if(resource==='/api/session/uploadFileBinary') {
            const query=new URL(request.url).searchParams;
            const type=request.headers.get('Content-Type');
            const bytes=Buffer.from(await request.arrayBuffer());
            if(query.get('sessionId')!=='research' || type!=='application/octet-stream' || bytes.length===0) return new Response('invalid binary attachment',{status:400});
            return Response.json({ok:true,value:{receiptId:query.get('mediaType')?'image-receipt':'file-receipt'}});
          }
          if(resource==='/api/workspace/create') {
            harnessDirectory=(await request.json()).payload.args.request.path;
            nativeProjects.push({id:'deepseek_project_fixture-default',nativeId:'fixture-default',directory:harnessDirectory,executor:id,name:'Fixture native workspace',createdAt:Date.now()});
            return Response.json({result:{ok:true,value:{workspace:{workspaceId:'fixture-default'}}}});
          }
          if(resource==='/api/session/create') {
            nativeTasks.push({id:'agent_deepseek_created',nativeId:'created',executor:id,workdir:harnessDirectory,projectId:'deepseek_project_fixture-default',sceneId:'',status:'done',createdAt:Date.now()});
            await lifecycle.created('created');
            return Response.json({result:{ok:true,value:{sessionId:'created'}}});
          }
          if(resource==='/api/commands/execute') return Response.json({result:{ok:true,value:{result:{kind:'success'}}}});
          if(resource==='/api/session/prompt') return Response.json({result:{ok:true,value:{accepted:true}}});
          if(resource==='/thread/resume') {
            const {threadId}=await request.json();
            if(threadId!=='history') return Response.json({thread:{id:threadId}});
            const message='thread-store conflict: thread history already has an active writer';
            throw new AgentError(message,502,JSON.stringify({code:-32603,message}));
          }
          if(resource==='/turn/start') {
            const {threadId,input}=await request.json();
            let turnId='image-turn';
            if(threadId==='project-chat') {
              // Work collects the exact turn named by the receipt, including follow-ups.
              const task=nativeTasks.find(row=>row.executor===id && row.nativeId===threadId);
              turnId='project-'+(projectTurns.length+1);
              const at=Date.now();
              Object.assign(task,{latestTurnId:task.id+':'+turnId,endedAt:at});
              projectTurns.push({task:{...task,id:task.latestTurnId,createdAt:at},steps:[
                {kind:'started',at,input:input.find(part=>part.type==='text').text},
                {kind:'message',at,output:projectTurns.length?'已继续核对。':'已核对项目中的待处理反馈。'},
              ]});
            }
            if(threadId==='created') {
              const task=nativeTasks.find(row=>row.executor===id && row.nativeId===threadId);
              Object.assign(task,{latestTurnId:task.id+':image-turn',endedAt:Date.now()});
            }
            return lifecycle.turn(threadId,input,async()=>({
              response:Response.json({turn:{id:turnId,status:'completed'}}),receipt:{turnId},
            }));
          }
          const {cwd,projectId}=await request.json();
          const nativeId=projectId==='codex_project_local'?'project-chat':'created';
          nativeTasks.push({id:'agent_codex_'+nativeId,nativeId,executor:'codex',workdir:cwd,projectId:projectId||'codex-project',brief:nativeId==='project-chat'?'检查项目中的待处理反馈':'Work 创建的原生会话',status:'done',sceneId:'',createdAt:1795392000001});
          await lifecycle.created(nativeId);
          return Response.json({thread:{id:nativeId}},{status:201});
        },
        start:async(directory, message, _model, onCreated)=>{
          if (${workFallback}) {
            if (id === 'codex') throw new AgentError('备用执行器额度不足',429,'备用执行器额度不足','text/plain');
            const nativeId = 'fallback-success';
            nativeTasks.push({id:'agent_'+id+'_'+nativeId,nativeId,executor:id,workdir:directory,brief:message,status:'running',createdAt:Date.now()});
            await onCreated?.(nativeId);
            return nativeId;
          }
          if (!${bookExchange} || id !== 'codex') return '';
          checkinTask = {id:'agent_codex_checkin',nativeId:'checkin',executor:id,workdir:directory,brief:message,status:'running',createdAt:Date.now()};
          nativeTasks.push(checkinTask);
          await onCreated?.(checkinTask.nativeId);
          return checkinTask.nativeId;
        },send:async()=>{},cancel:async()=>{},close:()=>{},
      })), undefined, {codex: async () => {}});
      if (${importHistory}) {
        const home = ${JSON.stringify(root)};
        process.env.CLAUDE_CONFIG_DIR = home + '/.claude';
        network.bridge.register(new ClaudeAdapter(home + '/work-claude-sessions', { lookup:async()=>({}) }));
        for (const adapter of googleCLIAdapters(home, home+'/work-executors',process.execPath,[], '',home))
          network.bridge.register(adapter);
      }
      if (${workAgentCatalog}) {
        const versions = new Map([['codex','1.0.0'],['agv','1.1.0'],['gemini','0.40.0']]);
        const custom = new Map();
        network.chooseAgentExecutable = async name => {
          if (name !== 'Codex') throw Error('Unexpected executable selection for ' + name);
          return ${JSON.stringify(catalogProgram)};
        };
        const fixtureCLI = id => ({
          busy:()=>false,
          lookup:async()=>{
            if(!versions.has(id)) return {};
            const exit = id==='claude' && !globalThis.catalogSignedIn ? 1 : 0;
            const command = {
              program:${JSON.stringify(process.execPath)},
              args:['-e','console.log("'+versions.get(id)+'"); if (!process.argv.includes("--version")) process.exit('+exit+')','--'],
              env:{},
            };
            const executable = custom.get(id);
            return {source:executable?'external':'managed',managed:command,command,executable};
          },
          async setExecutable(file, allowCommit) {
            if (!allowCommit()) return {changed:false};
            if (file === null) custom.delete(id);
            else custom.set(id,file);
            return {changed:true};
          },
          async change(action){versions.set(id,action==='upgrade'?'2.1.1':'2.1.0');return {changed:true}},
        });
        const extra = [['claude','Claude Code'],['agv','Antigravity'],['gemini','Gemini CLI']].map(([id,name])=>({
          id,name,cli:fixtureCLI(id),status:async()=>({id,name,available:versions.has(id),capabilities:{historyImport:false}}),
          probe:async()=>({name,version:versions.get(id)}), list:async()=>({projects:[],tasks:[]}),close:()=>{},
        }));
        const installers = Object.fromEntries(extra.map(row=>[row.id,async()=>{}]));
        const codex = network.bridge.adapter('codex');
        codex.cli = fixtureCLI('codex');
        const adapters = [codex, ...extra, network.bridge.adapter('deepseek')];
        globalThis.reloadCatalog = async () => {
          const bridge = new AgentBridge(adapters, ${JSON.stringify(path.join(root,'work-agent-connections.json'))},
            installers, async id=>id==='claude'?'2.1.1':undefined);
          await bridge.loadSettings();
          bridge.login = async id=>{globalThis.catalogAction={id,action:'login'}};
          network.bridge = bridge;
        };
        await globalThis.reloadCatalog();
      }
      network.readTasks=()=>net.fetch('http://127.0.0.1:${port}/fixture/tasks').then(async response => {
        if (!response.ok) throw new Error(await response.text());
        return response.json();
      });
      network.sceneIds=()=>['scene-main'];
      if (${workSubagentModels}) {
        const connection = {being:'fixture',endpoint:workEndpoint,token:'fixture-token'};
        const profiles = [
          {id:'default',name:'glm5.3flash',model:'glm5.3flash',selfHosted:true,isDefault:true},
          {id:'primary',name:'Primary A',model:'model-a',selfHosted:false},
          {id:'secondary',name:'Secondary B',model:'model-b',selfHosted:false},
        ];
        const gateway = new SubagentModelNetwork(()=> 'beings://desktop/', String,
          async () => Response.json({object:'list',data:[{id:'glm5.3flash'},{id:'glm5.4'},{id:'family/new'}]}),
          () => connection);
        network.subagentModels = async purpose => subagentModelGroups({profiles},globalThis.emptyCatalog ? [] : await gateway.workModelIds(),purpose);
      }
      network.readDetails=(_endpoint,ids)=>Promise.all(ids.map(id=>net.fetch('http://127.0.0.1:${port}/fixture/details/'+id).then(r=>r.json())));
      let collecting = true;
      globalThis.setWorkCollection = enabled => { collecting = enabled; };
      const collect=setInterval(()=>{ if (collecting) void network.collectResults(); },250);
      app.once('will-quit',()=>clearInterval(collect));
      const files=new LocalFilePreviews(()=>${JSON.stringify(root)});
      if (${deliveryPreview}) globalThis.deliveryPreviews = files;
      const town=new TownClient(()=>'',(url,init)=>net.fetch(String(url),init),'http://127.0.0.1:${port}');
      network.contactDirectory=signal=>town.contactDirectory(signal);
      network.openNativeSession=async launch=>{globalThis.workOpenedCodex=launch.threadId};
      network.revealFile=file=>files.reveal(file,()=>{});
      const proxy = ${chatFixture} ? new ChatProxy(()=>({endpoint:'https://fixture.test',token:'fixture'}),async(url,init)=>{
        const route=new URL(url).pathname;
        if (route==='/api/status') return Response.json(globalThis.testIdentity || {being_name:'Willow'});
        if (route==='/api/chat/stream') return net.fetch('http://127.0.0.1:${port}/fixture/chat',init);
        if (route==='/api/stream/active') return new Response(null,{status:204});
        if (route==='/api/history') return net.fetch('http://127.0.0.1:${port}/fixture/history'+new URL(url).search);
        return Response.json({being_name:'Willow',sbs_enabled:false});
      },{scene_id:'scene-main',scene_meta:{scene_label:${JSON.stringify(workI18n ? 'Main chat' : '主对话')}}}) : new ChatProxy(()=>undefined);
      network.resolveChatSource=(_endpoint,scene,ref,signal)=>proxy.workChatSource('https://fixture.test',scene,ref,signal);
      if (${chatCollaboration}) proxy.onWorkSplit=(_endpoint,scene,split)=>network.saveSplit('fixture-being',scene,split);
      const window=new BrowserWindow({width:1280,height:900,webPreferences:{additionalArguments:${JSON.stringify(workI18n ? ['--town-locale=en'] : [])},contextIsolation:true,sandbox:true,nodeIntegration:false,preload:${JSON.stringify(path.join(root,'preload.cjs'))}}});
      if (${workspaceChat}) {
        globalThis.testIdentity={being_name:'Willow',model:'willow-test',status:'running'};
        const browser=new ClientBrowser(window,state=>window.webContents.send('beings:browser-state',state));
        ipcMain.handle('beings:browser-state',()=>browser.state);
        ipcMain.handle('beings:browser-open',(_event,url)=>browser.open(url));
        ipcMain.handle('beings:browser-action',(_event,action)=>browser.action(action));
        ipcMain.handle('beings:browser-bounds',(_event,bounds)=>browser.setBounds(bounds));
      }
      let plugins;
      if (${workPlugin}) {
        plugins = new PluginRegistry(${JSON.stringify(path.join(root, 'plugins'))}, {
          endpoint: () => 'fixture-being', contextKey: () => 'fixture-being', sceneId: () => 'scene-main',
          call: async () => { throw new Error('Unexpected plugin service'); },
        }, event => window.webContents.send('beings:plugin-event',event));
        if (!(await plugins.list()).plugins.some(plugin=>plugin.manifest.id==='test.board'))
          await plugins.install(await readPlugin(${JSON.stringify(pluginDirectory)}), {kind:'local'});
        const handle = (channel,callback) => ipcMain.handle(channel,(_event,...args)=>callback(...args));
        registerPluginsIpc({handle,exclusive:operation=>operation(),window:()=>window,registry:plugins,fetcher:globalThis.fetch});
        handle('beings:plugins-context',()=>{});
      }
      registerLocalProtocol(${JSON.stringify(assets)}, proxy, { plugins, localFiles: files, work: network, town });
      if (${workInputReview}) globalThis.prepareInputReview = async ids => {
        await inputReviewVersion({...ids,version:2});
        // Advance the input after the renderer submits v2, before the real acceptance transaction.
        const handle=network.handle.bind(network);
        network.handle=async (request,source)=>{
          if (request.method==='POST' && new URL(request.url).pathname==='/api/work/items/'+ids.targetId+'/acceptance') {
            network.handle=handle;
            await inputReviewVersion({...ids,version:3});
          }
          return handle(request,source);
        };
      };
      if (${attentionDelivery}) {
        const handle=network.handle.bind(network);
        network.handle=request=>{
          if (globalThis.fixtureUnavailableAttention && request.method === 'GET' && new URL(request.url).pathname === '/api/work/attention') {
            return Promise.resolve(Response.json({error:'测试队列暂时不可用'}, {status:503, headers:{'Access-Control-Allow-Origin':'beings://desktop'}}));
          }
          const itemId=globalThis.fixtureUnavailableAsk;
          if(itemId && request.method==='POST' && new URL(request.url).pathname.endsWith('/items/'+itemId+'/questions')) {
            globalThis.fixtureUnavailableAsk=undefined;
            return Promise.resolve(Response.json({error:'测试连接中断，请重试。'}, {status:503, headers:{'Access-Control-Allow-Origin':'beings://desktop'}}));
          }
          return handle(request);
        };
      }
      network.onChanged=endpoint=>{
        window.webContents.send('beings:work-changed',endpoint);
        plugins?.publish('work.changed');
      };
      if (${workCallbackQuestions || workRequestSize}) network.onBlockersChanged=()=>window.webContents.send('beings:work-blockers-changed');
      globalThis.fixtureSplit=split=>network.saveSplit('fixture-being','scene-main',split);
      const commands=await createDesktopCommands({directory:${JSON.stringify(root)},store:{effectivePermissions:{allowExec:true,get permissionMode(){return workPermission();}},connection:{endpoint:'fixture-being'}},
        exclusive:operation=>operation(), closePluginSessions:()=>{},
        approvalContext:(endpoint,taskId)=>network.approvalContext(endpoint,taskId),
        checkWorkdir:(endpoint,args)=>network.checkWorkdir(endpoint,args),
        workContext:(args,signal,sceneId,input)=>network.context(args,signal,sceneId,input),
        shellURL:()=> 'beings://desktop/',window:()=>window,homeWeb:async()=>'',errorLog:{info:()=>{},report:(_source,e)=>{throw e}}} as any);
      network.chooseProject=async()=>globalThis.cancelWorkProjectPicker ? null : ${JSON.stringify(projectDirectory)};
      network.chooseFiles=async()=>globalThis.cancelWorkFilePicker?[]:[new File([Uint8Array.of(1,2,3)],'fixture.png',{type:'image/png'})];
      if (liveAgent) {
        for (const id of network.bridge.executorIds())
          network.bridge.adapter(id).confirmApproval = commands.confirmOperation;
        globalThis.liveApproval = () => commands.approvalDialogs.current();
      }
      network.confirmCommand=(title,detail,signal,followsPortal,sceneId)=>commands.confirmOperation({title,message:'允许 Being 执行此事项操作？',detail,signal,sceneId},followsPortal);
      const registration=JSON.parse(await (await import('node:fs/promises')).readFile(${JSON.stringify(path.join(root,'.portal-client.json'))},'utf8'));
      globalThis.beingWorkCommand=async (args, sceneId='scene-main')=>{
        const response=await fetch('http://127.0.0.1:'+registration.port+'/command',{
          method:'POST',headers:{Authorization:'Bearer '+registration.token,'Content-Type':'application/json'},
          body:JSON.stringify({endpoint:'fixture-being',verb:'capability',call:{capability:'work',command:args,supervised:false,allowExec:true},sceneId:sceneId ?? undefined}),
        });
        const result=await response.json();
        if(!response.ok || result.error) throw Error(result.error || String(response.status));
        return JSON.parse(result.text);
      };
      ipcMain.handle('beings:work-session-directory',(_event,endpoint,sceneId,executor,projectId)=>network.prepareSessionDirectory(endpoint,sceneId,executor,projectId));
      ipcMain.handle('beings:tool-approval-pending',()=>commands.approvalDialogs.current());
      ipcMain.handle('beings:tool-approval-answer',(_event,id,allowed)=>commands.approvalDialogs.answer(id,allowed));
      globalThis.seedRunningTasks=(ids)=>network.state.items.update(workEndpoint,state=>{
        ids.forEach((id,i)=>{
          const item=state.items.find(row=>row.id===id);
          item.stage='in_progress';
          item.sourceSceneId=i?'scene-other':'scene-main';
          item.runIds=[i?'agent_sample_design':'sub_layout'];
          item.activeRun={taskId:item.runIds[0]};
        });
      });
      globalThis.workApproval=title=>commands.confirmOperation({title,message:'允许执行器写入首页？',detail:'index.html',signal:new AbortController().signal});
      ipcMain.handle('beings:local-files-check',(_event,paths)=>files.available(paths));
      if (${workResults || attentionDelivery || deliveryPreview}) ipcMain.handle('beings:local-file-reveal',(_event,reference)=>files.reveal(reference,file=>{globalThis.fixtureRevealedLocalFile=file}));
      ipcMain.handle('beings:local-file-preview',(event,reference,withHash)=>files.preview(reference,withHash,event.sender));
      ipcMain.handle('beings:local-file-hash',(event,id)=>files.digest(id,event.sender));
      ipcMain.handle('beings:local-file-chunk',(event,id,offset,length)=>files.chunk(id,offset,length,event.sender));
      ipcMain.handle('beings:local-file-release',(event,id)=>files.release(id,event.sender));
      ipcMain.handle('beings:clipboard-copy',(_event,text)=>{ globalThis.workCopied=text; });
      await window.loadURL('beings://desktop/');
    });
    app.on('window-all-closed',()=>app.quit());
  `},bundle:true,platform:'node',format:'cjs',external:['electron'],outfile:path.join(root,'main.cjs')});
  const launchOptions={executablePath:electronPath,args:[path.join(root,'main.cjs')],env:{...process.env,TOWN_LOCALE:workI18n ? 'en' : 'zh',PORTAL_DESKTOP_USER_DATA:root,PORTAL_DESKTOP_TEST_MOCK_KEYCHAIN:'1'}};
  app=await launchDesktop(launchOptions);
  const page=await app.firstWindow();page.setDefaultTimeout(12000);
  const callWork=(verb,fields,sceneId)=>app.evaluate((_electron,{raw,sceneId})=>globalThis.beingWorkCommand(raw,sceneId),
    {raw:fields===undefined?verb:verb+' '+JSON.stringify(fields),sceneId});
  // Exercise the supervised approval path for Being reads and changes.
  const confirmedWork = async (verb, input, allow = true) => {
    const currentWindow = await app.firstWindow();
    const approval = currentWindow.locator('dialog#tool-approval-dialog');
    const [result] = await Promise.all([
      callWork(verb, input),
      approval.getByRole('button', { name: allow ? '允许这一次' : '拒绝', exact: true }).click(),
    ]);
    // The IPC result can arrive before the renderer closes the previous dialog.
    await approval.waitFor({ state: 'hidden' });
    return result;
  };
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  const network=[];const cdp=await page.context().newCDPSession(page);await cdp.send('Network.enable');
  cdp.on('Network.responseReceived',({response})=>{if(response.url.includes('/api/subagent/')||response.url.includes('/api/work/')||response.url.endsWith('/api/contacts')||response.url.startsWith('beings://codex/')||response.url.startsWith('beings://deepseek/'))network.push({url:response.url,status:response.status,mimeType:response.mimeType});});
  await page.emulateMedia({reducedMotion:'reduce'});
  // The shell can render before the lazy Work page configures its endpoint and loads the first snapshot.
  const waitForWork = target => target.waitForFunction(() => !!window.workApp?.work.snapshot);
  const reloadWork = async () => {
    await page.reload();
    await waitForWork(page);
  };
  await reloadWork();
  if (workRequestSize) {
    const { runRequestSize } = await import('../support/work-request-size.mjs');
    await runRequestSize({ app, page, tasks, details, received, output, fixturePng });
    assert.deepEqual(errors, []);
    break workTest;
  }
  if (reviewDrafts) {
    const { runReviewDrafts } = await import('../support/work-review-drafts.mjs');
    await runReviewDrafts({ page, root, projectDirectory, tasks, details, received, taskInstructions, output });
    assert.deepEqual(errors, []);
    break workTest;
  }
  if (deliveryDeclarations) {
    const { runDeliveryDeclarations } = await import('../support/work-delivery-declarations.mjs');
    await runDeliveryDeclarations({ page, root, projectDirectory, tasks, details });
    assert.deepEqual(errors, []);
    break workTest;
  }
  if (deliveryPreview) {
    const { runDeliveryPreview } = await import('../support/work-delivery-preview.mjs');
    await runDeliveryPreview({ app, page, projectDirectory, tasks, details, output });
    assert.deepEqual(errors, []);
    break workTest;
  }
  if (timeoutResults) {
    const { runTimeoutResults } = await import('../support/work-timeout-results.mjs');
    await runTimeoutResults({ page, projectDirectory, tasks, details, output });
    assert.deepEqual(errors, []);
    break workTest;
  }
  if (workArtifactSource) {
    const { runWorkArtifactSource } = await import('../support/work-artifact-source.mjs');
    await runWorkArtifactSource({ page, root, workspace, projectDirectory, tasks, details });
    assert.deepEqual(errors, []);
    break workTest;
  }
  if (importHistory) {
    const {runHistoryImports} = await import('../support/work-history-imports.mjs');
    await runHistoryImports(page, output);
    assert.deepEqual(errors, []);
    break workTest;
  }
  if (liveAgent === 'parallel') {
    const {runLiveParallel} = await import('../support/work-live-parallel.mjs');
    await runLiveParallel({page,app,output,errors,callWork});
    break workTest;
  }
  if (liveAgent) {
    const {runLiveAgent} = await import('../support/work-live-agent.mjs');
    await runLiveAgent({page,app,agent:liveAgent,output,errors,bookModel,callWork,taskInstructions});
    break workTest;
  }
  if (workFileLinks) {
    const reports = [];
    for (const version of [1, 2]) {
      const directory = path.join(root, 'work-projects', 'deliveries', 'version-' + version);
      await mkdir(directory, { recursive: true });
      const file = path.join(directory, 'report.md');
      const oldRoot = path.join(root,'before migration');
      const reference = version === 1 ? './out/../清单%20详情.csv' : pathToFileURL(path.join(oldRoot,'清单 详情.csv')).href;
      await writeFile(file, '# 报告版本 ' + version + '\n\n[查看明细](' + reference + ')');
      const detail = path.join(root, 'work-projects', 'deliveries', 'data-' + version, '清单 详情.csv');
      await mkdir(path.dirname(detail), { recursive: true });
      await writeFile(detail, '内容\n明细版本 ' + version);
      const files = [
        { name: 'report.md', path: file, source: path.join(root, 'deleted.md') },
        { name: '清单 详情.csv', path: detail, source: path.join(root, '清单 详情.csv') },
      ];
      if (version === 2) files.reverse();
      reports.push({ id: 'agent_codex_report:turn-' + version, taskId: 'sub_report', sceneId: 'scene-main',
        workdir:root, archivedWorkdir:oldRoot,
        at: Date.now(), status: 'done', executor: 'internal', title: '报告', summary: '已完成', files });
    }
    await app.evaluate((_, entries) => globalThis.seedWorkResults(entries), reports);
    await page.evaluate(() => window.workApp.closePlace());
    const link = name => page.locator('#chat-frame').getByRole('button', { name, exact: true });
    await link('原始报告').waitFor();
    assert.ok(!network.some(row => row.url.includes('/files/')));
    for (const [label, version, index] of [['原始报告', 1, 0], ['补测报告', 2, 1], ['失效报告', 2, 9]]) {
      const response = page.waitForResponse(reportUrl(version, index));
      if (version === 1) await link(label).press('Enter');
      else await link(label).click();
      const reply = await response;
      assert.equal(reply.request().method(), 'GET');
      assert.equal(reply.request().headers()['x-being-endpoint'], 'fixture-being');
      assert.equal(reply.status(), index === 9 ? 404 : 200);
      if (index === 9) {
        await page.getByRole('alert').filter({ hasText: '找不到指定的归档文件' }).waitFor();
      } else {
        const panel = page.getByRole('complementary', { name: '文件预览：report.md', exact: true });
        await panel.getByRole('heading', { name: '报告版本 ' + version, exact: true }).waitFor();
        await panel.getByRole('button', { name: '查看明细', exact: true }).click();
        await page.getByRole('cell', { name: '明细版本 ' + version, exact: true }).waitFor();
      }
      await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
    }
    assert.ok(!network.some(row => row.url.endsWith('/results/read')));
    assert.deepEqual(errors, []);
    console.log('PASS chat Work links and linked CSV open matching snapshots, preserve read state and report missing files');
    break workTest;
  }
  if (workspaceChat) {
    const { runWorkspaceChat } = await import('../support/workspace-chat.mjs');
    await runWorkspaceChat(app, page, output, 'http://127.0.0.1:' + port + '/fixture/browser');
    assert.deepEqual(errors, []);
    break workTest;
  }
  if (messageLayout) {
    const { runMessageLayout } = await import('../support/message-layout.mjs');
    await runMessageLayout(page, output);
    assert.deepEqual(errors, []);
    break workTest;
  }
  if (workPlanEditor) {
    await page.setViewportSize({width:1380,height:850});
    const button=(area,name)=>area.getByRole('button',{name,exact:true});
    const editor=page.getByRole('dialog',{name:'任务编排',exact:true});
    const form=page.getByRole('dialog',{name:/^(新建|编辑)目标$/});
    const node=title=>editor.locator('button[draggable=true]').filter({hasText:title});
    const edit=async()=>{
      await button(page,'编辑目标').first().waitFor();
      await button(page,'任务编排').waitFor();
      await button(page,'编辑目标').first().click();
      await button(form,'任务编排').click();
      await editor.waitFor();
    };
    const save=async()=>{
      await button(editor,'完成编排').click();
      await button(form,'保存修改').click();
      await form.waitFor({state:'hidden'});
    };
    const create=async()=>{
      await page.evaluate(async()=>{
        const work=window.workApp.work;
        await work.refresh({changed:true});
        work.openGoals();
        work.createGoal();
      });
      await form.getByLabel('目标名称').fill('上线活动页面');
      await button(form,'任务编排').click();
      for(const title of ['设计活动页面','整理活动文案']){
        await button(editor,'添加步骤').click();
        await editor.getByLabel('任务标题').fill(title);
      }
      await button(editor,'完成编排').click();
      await form.getByText('已修改 2 个步骤').waitFor();
    };
    await create();
    await button(form,'取消').click();
    await create();
    assert.equal(await page.evaluate(()=>window.workApp.work.goals.length),0);
    assert.equal(await page.evaluate(()=>window.workApp.work.snapshot.items.length),0);
    await button(form,'任务编排').click();
    await node('整理活动文案').waitFor();
    await page.keyboard.press('Escape');
    await button(form,'创建目标').click();
    await form.waitFor({state:'hidden'});
    const [goal,design,copy]=await page.evaluate(()=>{
      const work=window.workApp.work;
      return [work.goal,...['设计活动页面','整理活动文案'].map(title=>work.snapshot.items.find(item=>item.title===title))];
    });
    assert.deepEqual(design.goalIds,[goal.id]);
    assert.deepEqual(copy.goalIds,[goal.id]);
    await edit();
    await button(editor,'添加步骤').click();
    const title='核验并交付';
    await editor.getByLabel('任务标题').fill(title);
    const notify = editor.getByRole('checkbox',{name:'执行完成后通知 Being'});
    assert.equal(await notify.count(),0);
    await editor.locator('summary').filter({hasText:'任务要求'}).click();
    await editor.getByLabel('执行角色').fill('发布负责人');
    await editor.getByLabel('验收条件').fill('页面无缺图\n链接均可用');
    await node(design.title).dragTo(node(title));
    await editor.getByRole('checkbox',{name:copy.title}).check();
    await editor.getByLabel('选择执行器').selectOption('internal');
    await editor.getByLabel('启动条件').selectOption('dependencies');
    await editor.getByLabel('交付后审核').selectOption('internal');
    await node(title).dragTo(node(design.title));
    await editor.getByRole('alert').filter({hasText:'循环依赖'}).waitFor();
    await editor.getByLabel('执行角色').fill('交付负责人');
    await button(editor,'编排模板').click();
    await editor.getByLabel('模板名称').fill('上线流程');
    await button(editor,'存为模板').click();
    await button(editor,'编排模板').click();
    await page.screenshot({path:path.join(output,'plan-editor.png')});
    await save();
    await page.waitForFunction(title=>window.workApp.work.snapshot.items.some(item=>item.title===title),title);
    const read=()=>page.evaluate(title=>window.workApp.work.snapshot.items.find(item=>item.title===title),title);
    const item=await read();
    assert.notEqual(item.notifyBeing,false);
    assert.deepEqual(item.dependsOn,[design.id,copy.id]);
    assert.equal(item.handoff.requireHumanAcceptance,true);
    assert.equal(item.wakeup.status,'armed');
    await edit();
    await node(copy.title).click();
    await editor.getByLabel('执行角色').fill('文案编辑');
    await node(design.title).click();
    await editor.getByLabel('执行角色').fill('过期修改');
    await app.evaluate((_electron,id)=>globalThis.seedRunningTasks([id]),design.id);
    await page.evaluate(()=>window.workApp.work.refresh({changed:true}));
    assert.ok(await button(editor,'完成编排').isDisabled());
    await button(editor,'放弃冲突修改').click();
    await node(copy.title).click();
    assert.equal(await editor.getByLabel('执行角色').inputValue(),'文案编辑');
    await save();
    await page.waitForFunction(id=>window.workApp.work.snapshot.items.find(row=>row.id===id)?.role==='文案编辑',copy.id);
    assert.equal(await page.evaluate(id=>window.workApp.work.snapshot.items.find(row=>row.id===id).role,design.id),design.role);

    await reloadWork();
    await page.evaluate(async id=>{const work=window.workApp.work;await work.refresh({changed:true});work.openTask(id)},design.id);
    await page.getByRole('region',{name:'任务详情',exact:true}).waitFor();
    await button(page,'任务编排').click();
    assert.ok(await editor.getByLabel('任务标题').isDisabled());
    assert.ok(await editor.getByLabel('项目', {exact:true}).isDisabled());
    await button(editor,'关闭').click();
    await page.evaluate(id=>window.workApp.work.openGoals(id),goal.id);
    await edit();
    await node(design.title).click();
    assert.ok(await editor.getByLabel('任务标题').isDisabled());
    await node(title).click();
    assert.equal(await notify.count(),0);
    await editor.getByLabel('启动条件').selectOption('ready');
    await editor.getByRole('checkbox',{name:'自动启动',exact:true}).uncheck();
    await editor.getByLabel('执行角色').fill('复核负责人');
    await page.setViewportSize({width:620,height:760});
    await page.screenshot({path:path.join(output,'plan-narrow.png')});
    assert.ok(await editor.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await save();
    await page.waitForFunction(title=>window.workApp.work.snapshot.items.find(row=>row.title===title)?.wakeup?.status==='paused',title);
    assert.equal((await read()).role,'复核负责人');
    await page.setViewportSize({width:1380,height:850});
    await page.evaluate(id => window.workApp.work.openTask(id), item.id);
    const task = page.getByRole('region', {name:'任务详情', exact:true});
    const settings = button(task,'执行设置');
    if (await settings.getAttribute('aria-expanded') !== 'true') await settings.click();
    const wakeup = task.getByRole('form', {name:'自动启动',exact:true});
    if (!await wakeup.isVisible()) await task.locator('summary').filter({hasText:'自动启动'}).click();
    assert.equal(await wakeup.getByLabel('触发条件').inputValue(), 'ready');
    for (const [label,status] of [['启用一次','armed'],['保存为待启用','paused']]) {
      await button(wakeup,label).click();
      await page.waitForFunction(({id,status})=>window.workApp.work.snapshot.items.find(row=>row.id===id)?.wakeup?.status===status,{id:item.id,status});
      assert.deepEqual((await read()).dependsOn,[design.id,copy.id]);
    }
    await page.evaluate(()=>window.workApp.closePlace());
    await page.locator('#chat-frame #input').waitFor();
    await page.evaluate(row=>{
      const app=window.workApp;
      app.post({type:'beings:work-splits',revision:new URL(app.chatSource).searchParams.get('revision'),sceneId:'scene-main',progress:{records:[],targets:[{id:row.id,title:row.title,stage:'in_progress',createdAt:row.createdAt}]}});
    },design);
    const chat=page.locator('#chat-frame');
    await chat.getByRole('button',{name:/^任务进度，/}).click();
    assert.equal(await button(chat,'任务编排').count(),0);
    await page.evaluate(id=>window.workApp.openWork(id),goal.id);
    await edit();
    await node(title).waitFor();
    await button(editor,'编排模板').click();
    await button(editor,'追加步骤').click();
    assert.equal(await node(title).count(),2);
    await node(title).last().click();
    assert.equal(await editor.getByLabel('启动条件').inputValue(),'');
    assert.equal(await editor.getByLabel('交付后审核').inputValue(),'');
    assert.equal(await editor.getByLabel('执行角色').inputValue(),'交付负责人');
    assert.equal(await notify.count(),0);
    assert.equal(await editor.locator('section input[type=checkbox]:checked').count(),2);
    await button(editor,'关闭').click();
    await button(editor,'放弃修改').click();
    await editor.waitFor({state:'hidden'});
    assert.equal(await page.evaluate(()=>window.workApp.work.snapshot.items.length),3);
    await button(form,'取消').click();
    await edit();
    await button(editor,'关闭').click();
    await button(form,'取消').click();
    const openPlan=async(screenshot)=>{
      if (screenshot) await page.screenshot({path:path.join(output,screenshot)});
      await button(page,'任务编排').click();
      await editor.waitFor();
      assert.equal(await form.count(),0);
    };
    const commit=async()=>{
      await button(editor,'保存编排').click();
      await editor.waitFor({state:'hidden',timeout:5000});
    };
    await openPlan('plan-goal-entry.png');
    await node(copy.title).click();
    await editor.getByLabel('执行角色').fill('首席编辑');
    await commit();
    const openTaskPlan=async(screenshot)=>{
      await page.evaluate(async id=>{
        const work=window.workApp.work;
        await work.refresh({changed:true});
        work.openTask(id);
      },copy.id);
      await page.getByRole('region',{name:'任务详情',exact:true}).waitFor();
      await openPlan(screenshot);
    };
    await openTaskPlan('plan-task-entry.png');
    assert.equal(await editor.getByLabel('执行角色').inputValue(),'首席编辑');
    assert.equal(await button(editor,'取消任务').count(),0);
    await node(title).click();
    assert.ok(await editor.getByLabel('任务标题').isDisabled());
    await node(copy.title).click();
    await button(editor,'编排模板').click();
    await button(editor,'并行调研与汇总').click();
    await node('汇总调研结论').click();
    assert.equal(await editor.getByLabel('父任务',{exact:true}).inputValue(),copy.id);
    assert.equal(await editor.locator('section input[type=checkbox]:checked').count(),2);
    await button(editor,'添加并行').click();
    await editor.getByLabel('任务标题').fill('交叉核对');
    assert.equal(await editor.locator('section input[type=checkbox]:checked').count(),2);
    await button(editor,'添加后续').click();
    await editor.getByLabel('任务标题').fill('完成审校');
    assert.ok(await editor.getByRole('checkbox',{name:'交叉核对'}).isChecked());
    await button(editor,'添加子任务').click();
    await editor.getByLabel('任务标题').fill('校对标点');
    const parent=editor.getByLabel('父任务',{exact:true});
    assert.equal(await parent.locator('option:checked').innerText(),'完成审校');
    assert.equal(await editor.locator('section input[type=checkbox]:checked').count(),0);
    await editor.getByRole('radio',{name:'任务层级'}).click();
    assert.equal(await editor.locator('path[data-relation=parent]').count(),6);
    await page.screenshot({path:path.join(output,'plan-hierarchy.png')});
    await editor.getByRole('radio',{name:'执行顺序'}).click();
    await node('完成审校').click();
    await editor.getByLabel('启动条件').selectOption('children_done');
    await editor.getByRole('checkbox',{name:'自动启动',exact:true}).uncheck();
    await button(editor,'添加并行').click();
    assert.ok(await editor.getByRole('checkbox',{name:'交叉核对'}).isChecked());
    assert.ok(await editor.getByRole('checkbox',{name:'校对标点'}).isChecked());
    await button(editor,'移除步骤').click();
    await node('校对标点').click();
    await editor.getByRole('checkbox',{name:'完成审校'}).click();
    await editor.getByRole('alert').filter({hasText:'循环依赖'}).waitFor();
    await editor.getByLabel('执行角色').fill('文字编辑');
    await editor.getByLabel('选择执行器').selectOption('internal');
    const model=editor.getByLabel('模型',{exact:true});
    await model.selectOption(JSON.stringify(['primary','model-a']));
    await node('交叉核对').click();
    await page.screenshot({path:path.join(output,'plan-task.png')});
    await commit();
    await reloadWork();
    await openTaskPlan();
    const rows=await page.evaluate(()=>window.workApp.work.snapshot.items);
    const saved=title=>rows.find(row=>row.title===title);
    assert.equal(rows.length,9);
    assert.equal(saved('校对标点').parentId,saved('完成审校').id);
    assert.equal(saved('完成审校').parentId,copy.id);
    assert.deepEqual(saved('完成审校').dependsOn,[saved('交叉核对').id]);
    assert.equal(saved('完成审校').wakeup.kind,'children_done');
    assert.equal(saved('完成审校').wakeup.status,'paused');
    assert.deepEqual(saved('交叉核对').dependsOn,saved('汇总调研结论').dependsOn);
    assert.equal(saved('调研用户需求').parentId,copy.id);
    assert.equal(saved('调研用户需求').wakeup,undefined);
    await node('校对标点').click();
    assert.equal(await editor.getByLabel('执行角色').inputValue(),'文字编辑');
    assert.equal(await model.inputValue(),JSON.stringify(['primary','model-a']));
    await page.setViewportSize({width:390,height:710});
    await node('校对标点').waitFor();
    await page.screenshot({path:path.join(output,'plan-task-narrow.png')});
    assert.ok(await editor.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await page.setViewportSize({width:1380,height:850});
    await node('调研用户需求').click();
    await button(editor,'添加子任务').click();
    await editor.getByLabel('任务标题').fill('核实来源');
    await page.evaluate(id=>window.workApp.work.moveItems([id],'done'),saved('调研用户需求').id);
    await editor.getByRole('alert').filter({hasText:'原父任务已不可用'}).waitFor();
    assert.equal(await parent.locator('option:checked').innerText(),'原父任务不可用');
    assert.ok(await button(editor,'保存编排').isDisabled());
    await parent.selectOption(copy.id);
    assert.ok(await button(editor,'保存编排').isEnabled());
    await button(editor,'关闭').click();
    await button(editor,'放弃修改').click();
    assert.equal(await page.evaluate(()=>window.workApp.work.snapshot.items.length),9);
    assert.deepEqual(errors,[]);
    console.log('PASS task and goal planning, atomic saves, hierarchy, parallel branches, conflicts, pause, reload, templates and no chat shortcut');
    break workTest;
  }
  if (workWaitChecks) {
    await app.evaluate(() => globalThis.setWorkCollection(false));
    const create = async title => (await confirmedWork('create', { title, executor:'codex' })).id;
    const asking = await create('请确认座位表');
    const checking = await create('核对入场名单');
    await app.evaluate((_, ids) => globalThis.seedWaiting(ids), { asking, checking });
    await page.evaluate(async () => {
      window.workApp.openWork();
      await window.workApp.work.refresh();
      window.workApp.work.openPanel('attention');
    });
    const queue = page.getByRole('region', { name:'待我处理的任务',exact:true });
    const tab = name => queue.getByRole('radio', { name,exact:true });
    await tab('待核查').click();
    await queue.getByText(/近期未观察到新进展/).last().waitFor();
    assert.equal(await queue.getByRole('button',{name:'处理阻塞'}).count(),0);
    assert.deepEqual(await queue.locator('[data-attention-row]').evaluateAll(rows=>rows.map(row=>row.dataset.attentionRow)),[checking]);
    await page.screenshot({path:path.join(output,'wait-check.png'),animations:'disabled',scale:'css'});
    await tab('待答复').click();
    const question = queue.getByRole('region', {name:'选择交付格式'});
    const submit = question.getByRole('button', { name:'提交答复' });
    await question.getByText('可筛选的座位表').waitFor();
    assert.equal(await question.getByRole('textbox').count(),0);
    assert.equal(await submit.isDisabled(),true);
    await question.getByRole('button',{name:/表格/}).click();
    await page.screenshot({path:path.join(output,'waiting-question.png'),animations:'disabled',scale:'css'});
    await submit.click();
    await question.waitFor({state:'hidden'});
    assert.equal(await app.evaluate(() => globalThis.nativeReply),'表格');
    const item = await page.evaluate(id=>window.workApp.work.workRequest('items/'+id),asking);
    assert.equal(item.questions[0].status,'answered');
    assert.deepEqual(item.runIds,['agent_codex_question']);
    assert.deepEqual(errors,[]);
    console.log('PASS waiting run verification and constrained native answer in the original turn');
    break workTest;
  }
  if (workInputReview) {
    const create = title => confirmedWork('create', { title, executor: 'internal' });
    const sourceId = (await create('核实座位数')).id;
    const targetId = (await create('会场排布')).id;
    await app.evaluate((_, ids) => globalThis.prepareInputReview(ids), {sourceId,targetId});
    await page.evaluate(async id => {
      const app = window.workApp;
      app.openWork(id);
      await app.work.refresh();
      app.work.openPanel('items');
      app.work.select(id);
    }, targetId);
    const consent = page.getByRole('checkbox', { name: /我已核对变更/ });
    const accept = page.getByRole('button', { name: '验收 v1', exact: true });
    await consent.waitFor();
    await page.getByRole('button', { name: '核实座位数 · v1', exact: true }).waitFor();
    await page.getByRole('button', { name: /当前已验收 v2/ }).waitFor();
    assert.equal(await accept.isDisabled(), true);
    await consent.check();
    assert.equal(await accept.isEnabled(), true);
    const submit = async () => {
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url().includes('/items/' + targetId + '/acceptance') && r.request().method() === 'POST'),
        accept.click(),
      ]);
      return response.status();
    };
    assert.equal(await submit(), 409);
    await page.getByRole('button', { name: /当前已验收 v3/ }).waitFor();
    assert.equal(await consent.isChecked(), false);
    assert.equal(await accept.isDisabled(), true);
    await page.screenshot({path:path.join(output,'input-review.png'), animations:'disabled', scale:'css'});
    await consent.check();
    assert.equal(await submit(), 200);
    await page.waitForFunction(id => window.workApp.work.snapshot.items.find(row => row.id === id)?.stage === 'done', targetId);
    assert.deepEqual(errors, []);
    break workTest;
  }
  if (workAgentCatalog) {
    const open = () => page.evaluate(() => window.workApp.openWorkAgentSettings());
    const settings = page.getByRole('tabpanel',{name:'智能体',exact:true});
    const list = settings.getByRole('group',{name:'智能体列表',exact:true});
    const row = name => list.locator('button[aria-expanded]').filter({hasText:name});
    const inspector = settings.locator('#work-agent-inspector');
    const mode = settings.getByRole('radiogroup',{name:'智能体更新',exact:true});
    const defaultAgent = settings.getByRole('combobox',{name:'默认智能体',exact:true});
    const programSettings = inspector.locator('summary').filter({hasText:'程序路径'});
    const allow = list.getByRole('switch',{name:'允许 Codex 执行事项',exact:true});
    const command = inspector.getByLabel('程序路径',{exact:true});
    const fits = () => settings.evaluate(panel => [panel,...panel.querySelectorAll('select,section,button')].every(el=>el.scrollWidth<=el.clientWidth+1));
    const update = async (resource, action, body) => {
      const method = body ? 'PATCH' : 'POST';
      const [response] = await Promise.all([
        page.waitForResponse(row=>row.url()==='beings://desktop/api/work/agents'+resource && row.request().method()===method),
        action(),
      ]);
      assert.equal(response.status(),200);
      if (body) assert.deepEqual(response.request().postDataJSON(),body);
      else assert.equal(response.request().postData(),null);
    };
    const reopen = async () => {
      await page.getByRole('button',{name:'关闭客户端设置',exact:true}).click();
      await settings.waitFor({state:'hidden'});
      await app.evaluate(()=>globalThis.reloadCatalog());
      await open();
      await row(/Codex/).waitFor();
    };
    const selectMode = async (label,updateMode) => {
      await update('',()=>mode.getByRole('radio',{name:label,exact:true}).click(),{updateMode});
      await mode.getByRole('radio',{name:label,checked:true}).waitFor();
    };
    await open();
    await row(/Claude Code/).waitFor();
    assert.equal(await list.locator('button[aria-expanded]').count(),6);
    assert.doesNotMatch(await list.innerText(),/仅终端|OpenClaw|Copilot|OpenCode|Kimi|Qwen/);
    assert.equal(await defaultAgent.locator('option[value="claude"]').count(),0);
    assert.equal(await list.getByRole('button',{name:/更多操作/}).count(),0);
    await mode.getByRole('radio',{name:'关闭',exact:true,checked:true}).waitFor();
    assert.equal(await list.getByRole('radiogroup').count(),0);
    await update('/codex',()=>allow.click(),{enabled:false});
    await row(/Codex.*已关闭执行/).waitFor();
    assert.equal(await defaultAgent.locator('option[value="codex"]').count(),0);
    await update('/codex',()=>allow.click(),{enabled:true});
    await row(/Codex.*可执行/).waitFor();
    await page.screenshot({path:path.join(output,'catalog.png'),scale:'css'});

    const access = settings.getByRole('combobox',{name:'权限',exact:true});
    await page.evaluate(()=>{window.workApp.api.setToolApprovalMode=async (_id,mode)=>mode});
    for (const permissionMode of ['full-access','supervised']) {
      await access.selectOption(permissionMode);
      await page.waitForFunction(value=>window.workApp.snapshot.settings.permissionMode===value,permissionMode);
      assert.equal(await access.inputValue(),permissionMode);
    }
    await page.waitForFunction(()=>!document.querySelector('#agent-default')?.disabled);
    const detections=[];
    const detect=request=>{if(request.url().endsWith('/work/agents') && request.method()==='GET') detections.push(request.url())};
    page.on('request',detect);
    await update('',()=>defaultAgent.selectOption('codex'),{defaultAgent:'codex'});
    await page.waitForFunction(()=>document.querySelector('#agent-default')?.value==='codex');
    await update('',()=>defaultAgent.selectOption(''),{defaultAgent:null});
    await page.waitForFunction(()=>document.querySelector('#agent-default')?.value==='');
    await update('',()=>defaultAgent.selectOption('codex'),{defaultAgent:'codex'});
    page.off('request',detect);
    assert.deepEqual(detections,[],'Changing new-session preferences should not probe all installed CLIs');
    if (await row(/Codex/).getAttribute('aria-expanded')==='false') await row(/Codex/).click();
    assert.doesNotMatch(await inspector.textContent(),/在终端打开|独立终端设置|CLI 模型|登录命令|安装命令/);
    await programSettings.press('Enter');
    await update('/codex/choose-executable',()=>inspector.getByRole('button',{name:'选择文件',exact:true}).click());
    await inspector.getByRole('button',{name:'恢复默认命令',exact:true}).waitFor();
    assert.equal(await command.evaluate(el=>el.readOnly),true);
    assert.equal(await command.inputValue(),catalogProgram);
    await update('/codex/reset-executable',()=>inspector.getByRole('button',{name:'恢复默认命令',exact:true}).click());
    await page.waitForFunction(value=>{
      const field = document.querySelector('#work-agent-inspector input[aria-label="程序路径"]');
      return field && field.value!==value;
    },catalogProgram);
    await row(/Claude Code/).locator('..').getByRole('button',{name:'一键安装'}).click();
    await inspector.getByRole('button',{name:'登录',exact:true}).waitFor();
    await list.getByRole('button',{name:/Claude Code.*待登录/,expanded:true}).waitFor();
    assert.equal(await defaultAgent.locator('option[value="claude"]').count(),0);
    await update('/claude/login',()=>inspector.getByRole('button',{name:'登录',exact:true}).click());
    assert.deepEqual(await app.evaluate(()=>globalThis.catalogAction),{id:'claude',action:'login'});
    assert.equal(await inspector.getByText('已登录',{exact:true}).count(),0);
    await app.evaluate(()=>{globalThis.catalogSignedIn=true});
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
    await inspector.getByText('已登录',{exact:true}).waitFor();
    assert.equal(await defaultAgent.locator('option[value="claude"]').count(),1);
    assert.equal(await inspector.getByText(/请在终端或浏览器中完成登录/).count(),0);
    await page.screenshot({path:path.join(output,'catalog-login.png'),scale:'css'});
    await selectMode('更新提醒','remind');
    await list.getByText('可更新至 2.1.1').waitFor();
    await mode.scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(output,'catalog-updates.png'),scale:'css'});
    await inspector.getByRole('button',{name:'检查并升级'}).click();
    await row(/Claude Code/).getByText('2.1.1',{exact:true}).waitFor();
    await selectMode('自动更新','auto');
    await selectMode('更新提醒','remind');

    await reopen();
    assert.equal(await defaultAgent.inputValue(),'codex');
    assert.equal(await list.getByRole('radiogroup').count(),0);
    await mode.getByRole('radio',{name:'更新提醒',checked:true}).waitFor();
    await row(/Codex/).click();
    await page.mouse.move(20,20);
    await inspector.evaluate(el=>el.scrollIntoView({block:'center'}));
    await page.screenshot({path:path.join(output,'catalog-codex.png'),scale:'css'});
    await programSettings.click();
    assert.ok(!(await command.inputValue()).includes(catalogProgram));
    await page.setViewportSize({width:420,height:760});
    await inspector.evaluate(el=>el.scrollIntoView({block:'center'}));
    await page.screenshot({path:path.join(output,'catalog-narrow.png'),scale:'css'});
    assert.ok(await fits());
    await page.getByRole('button',{name:'关闭客户端设置',exact:true}).click();
    await settings.waitFor({state:'hidden'});
    await page.setViewportSize({width:1280,height:868});
    await page.locator('[popovertarget="work-create"]:visible').first().click();
    const choices = page.locator('#work-create [role="option"]');
    await choices.first().waitFor();
    assert.equal(await choices.first().getAttribute('data-value'),'codex');
    const values = await choices.evaluateAll(rows=>rows.map(row=>row.dataset.value));
    assert.equal(new Set(values).size,values.length);
    assert.ok(!values.some(id=>id.startsWith('cli:') || id==='openclaw'));
    await page.waitForFunction(()=>getComputedStyle(document.getElementById('work-create')).opacity==='1');
    assert.ok(await page.locator('#work-create').evaluate(panel=>panel.querySelector('footer').getBoundingClientRect().bottom<=panel.getBoundingClientRect().bottom));
    await page.screenshot({path:path.join(output,'catalog-create.png'),scale:'css',animations:'disabled'});
    await choices.first().click();
    await page.waitForFunction(()=>window.workApp.work.creating && window.workApp.work.currentExecutor==='codex');
    assert.deepEqual(await app.evaluate(()=>globalThis.catalogAction),{id:'claude',action:'login'});
    assert.deepEqual(errors,[]);
    console.log('PASS Work-only agent catalog, runnable defaults, native selection/reset, install, login, updates, persistence and narrow layout');
    break workTest;
  }
  if (process.argv.includes('--work-codex-approvals')) {
    const openSettings = () => page.evaluate(() => window.workApp.openWorkAgentSettings());
    await page.evaluate(() => { window.workApp.snapshot.settings.permissionMode = 'full-access'; });
    await openSettings();
    const settings = page.getByRole('tabpanel', { name:'智能体', exact:true });
    const connections = settings.getByRole('group', { name:'智能体列表' });
    const codex = connections.locator('button[aria-expanded]').filter({hasText:'Codex'});
    const permission = settings.getByRole('combobox',{name:'智能体权限'});
    const details = settings.locator('summary').filter({hasText:'查看详情'});
    const policy = settings.getByText(/权限详情|审批 (never|on-request)|danger-full-access|workspace-write/);
    await codex.click();
    assert.equal(await permission.inputValue(),'follow');
    const refreshed = page.waitForResponse(row=>row.url().endsWith('/work/agents') && row.request().method()==='GET');
    await permission.evaluate(select => {
      const observer = new MutationObserver(() => {select.dataset.disabledDuringFocus = 'yes'});
      observer.observe(select, {attributes:true,attributeFilter:['disabled']});
      select.stopObserving = () => observer.disconnect();
      window.dispatchEvent(new Event('focus'));
    });
    await refreshed;
    assert.equal(await permission.evaluate(select => {
      select.stopObserving();
      return select.dataset.disabledDuringFocus;
    }), undefined);
    assert.equal(await permission.locator('option:checked').innerText(),'跟随 Being（完全访问）');
    assert.doesNotMatch(await codex.innerText(),/自定义|跟随 Being|完全访问/);
    assert.equal(await policy.count(),0);
    assert.equal(await settings.getByText('Codex App Server').isVisible(),false);
    await settings.screenshot({path:path.join(output,'permissions-default.png'),scale:'css'});
    const changeCLI = async (button, action, version, source) => {
      const [response] = await Promise.all([
        page.waitForResponse(row => row.url().endsWith('/agents/codex/' + action) && row.request().method() === 'POST'),
        settings.getByRole('button',{ name:button, exact:true }).click(),
      ]);
      assert.equal(response.status(),action === 'install' ? 201 : 200);
      if (source) assert.deepEqual(response.request().postDataJSON(),{source});
      await settings.getByText(version,{exact:true}).waitFor();
      assert.equal(await permission.inputValue(),'follow');
    };
    await settings.getByText('1.0.0',{exact:true}).waitFor();
    await changeCLI('安装并使用托管版','install','2.0.0');
    await changeCLI('检查并升级','upgrade','2.1.0');
    await changeCLI('切换到本机外部版本','source','1.0.0','external');
    await changeCLI('切换到托管版','source','2.1.0','managed');
    await details.press('Enter');
    await settings.getByText('Codex App Server').waitFor();
    assert.equal(await policy.count(),0);
    await permission.selectOption('auto-review');
    await codex.getByText('帮我批准 · 自定义').waitFor();
    assert.equal(await policy.count(),0);
    await settings.screenshot({path:path.join(output,'permissions-custom.png'),scale:'css'});
    await connections.locator('button[aria-expanded]').filter({hasText:'DeepSeek'}).click();
    assert.equal(await permission.inputValue(),'follow');
    assert.equal(await permission.locator('option[value="auto-review"]').count(),0);
    assert.equal(await details.count(),0);
    await codex.click();
    assert.equal(await permission.inputValue(),'auto-review');
    assert.equal(await settings.getByText('Codex App Server').isVisible(),false);
    await page.setViewportSize({ width:480, height:760 });
    await details.click();
    await settings.getByText('Codex App Server').waitFor();
    await permission.selectOption('follow');
    await codex.getByText('帮我批准 · 自定义').waitFor({state:'detached'});
    assert.equal(await policy.count(),0);
    assert.doesNotMatch(await connections.innerText(),/自定义/);
    assert.ok(await settings.evaluate(panel => [panel,...panel.querySelectorAll('select,dl,section')].every(el=>el.scrollWidth<=el.clientWidth+1)));
    await settings.screenshot({path:path.join(output,'permissions-narrow.png'),scale:'css'});
    await connections.locator('button[aria-expanded]').filter({hasText:'内置 Subagent'}).click();
    await permission.selectOption('supervised');
    await connections.getByText('每次询问 · 自定义').waitFor();
    await page.getByRole('button',{name:'关闭客户端设置',exact:true}).click();
    await settings.waitFor({state:'hidden'});
    await page.evaluate(() => { window.workApp.snapshot.settings.permissionMode = 'supervised'; });
    await openSettings();
    await connections.getByText('每次询问 · 自定义').waitFor();
    await permission.selectOption('follow');
    await connections.getByText('每次询问 · 自定义').waitFor({state:'detached'});
    assert.equal(await permission.locator('option:checked').innerText(),'跟随 Being（标准访问）');
    await permission.selectOption('full-access');
    await connections.getByText('完全访问 · 自定义').waitFor();
    await settings.getByText('Being 当前为「每次询问」，此设置无法放宽权限。').waitFor();
    await permission.selectOption('follow');
    await connections.getByText('完全访问 · 自定义').waitFor({state:'detached'});
    assert.deepEqual(errors, []);
    console.log('PASS executor install, upgrade, source selection, overrides, inherited labels, collapsed runtime details, keyboard and narrow settings layout');
    break workTest;
  }
  if (workI18n) {
    await page.getByRole('button', { name: 'Plan a goal with Being' }).waitFor();
    const plugin = page.frameLocator('iframe.plugin-frame');
    await page.evaluate(async () => {
      await window.workApp.plugins.refresh();
      window.workApp.plugins.open('test.board', 'main');
    });
    const draft = plugin.locator('input');
    const title = '保留原文 {title}';
    await draft.fill(title);
    assert.equal(await plugin.locator('html').getAttribute('lang'), 'en-US');
    for (const [language, tag, fallback] of [
      ['zh', 'zh-CN', 'zh en'], ['fr', 'fr-FR', 'fr en'], ['ja', 'ja-JP', 'ja zh en'], ['en', 'en-US', 'en'],
    ]) {
      await page.evaluate(value => window.switchLanguage(value), language);
      await plugin.locator(`html[lang="${tag}"]`).waitFor();
      assert.equal(await plugin.locator('html').getAttribute('data-grove-locales'), fallback);
      assert.equal(await draft.inputValue(), title);
    }
    const request = page.waitForResponse(response => new URL(response.url()).pathname === '/api/work/goals' && response.request().method() === 'POST');
    await draft.evaluate(input => grove.work.goals.create({ title: input.value, outcome: 'Expected {outcome}' }));
    const response = await request;
    assert.equal(response.status(), 201);
    assert.equal(response.request().postDataJSON().title, title);
    assert.equal((await response.json()).version, 1);
    assert.deepEqual(errors, []);
    console.log('PASS: Grove syncs languages and fallback order without losing plugin input or changing the submitted goal.');
    break workTest;
  }
  await page.getByRole('button',{name:'事项',exact:true}).waitFor();
  if (workSubagentModels) {
    const { runSubagentModels } = await import('./work-model-journey.mjs');
    await runSubagentModels({ app, page, received, tasks, callWork: confirmedWork });
    assert.deepEqual(errors, []);
    break workTest;
  }
  if (workFrame) {
    await page.setViewportSize({ width: 1440, height: 900 });
    const sidebar = page.getByRole('complementary', { name: '事项导航' });
    const sidebarToggle = page.getByRole('button', { name: /^(展开|收起)事项侧栏$/ });
    const split = page.locator('#toggle-split-chat');
    const chat = page.locator('#chat-view');
    const name = chat.locator('#conversation-name');
    await name.getByText('Willow', { exact: true }).waitFor();
    await split.focus();
    const chatArea = await chat.boundingBox();
    const blankArea = () => page.screenshot({ clip: { x: chatArea.x + 10, y: chatArea.y + 150, width: 18, height: 18 } });
    const beforeSelection = await blankArea();
    await page.keyboard.press('ControlOrMeta+A');
    assert.ok(await page.evaluate(() => !getSelection().isCollapsed), 'The desktop shell has a selection');
    assert.ok(beforeSelection.equals(await blankArea()), 'Shell selection cannot paint a highlight across the conversation');
    await page.evaluate(() => getSelection().removeAllRanges());
    const frame = page.mainFrame();
    await frame.waitForFunction(() => performance.getEntriesByName('loom:ready').length > 0);
    await app.evaluate(() => { globalThis.testIdentity = { name: '  春柳  ' }; });
    const status = page.waitForResponse(response => response.url() === 'beings://chat/api/status');
    await frame.evaluate(() => {
      window.dispatchEvent(new Event('offline'));
      window.dispatchEvent(new Event('online'));
    });
    const response = await status;
    assert.equal(response.request().method(), 'GET');
    assert.equal(response.status(), 200);
    assert.deepEqual(await response.json(), { name: '  春柳  ' });
    await name.getByText('春柳', { exact: true }).waitFor();
    await page.locator('#rail-main-chat-trigger[aria-label="春柳"]:disabled').waitFor();
    await frame.evaluate(() => parent.postMessage({type: 'beings:being-name', name:'过期名称', revision:'previous'}, 'beings://desktop'));
    await name.click();
    await page.getByRole('dialog', { name: 'SBS 自主活动' }).waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await name.innerText(), '春柳');
    await page.mouse.move(18, 620);
    await page.screenshot({ path: path.join(output, 'sbs-being-name.png'), animations: 'disabled' });
    console.log('PASS real status name, rename on reconnect, stale chat revision and SBS toggle');
    if (await split.getAttribute('aria-expanded') === 'true') await split.click();
    await chat.waitFor({ state: 'hidden' });
    await page.getByRole('button', {name: '春柳 · 返回主对话'}).waitFor();
    await page.locator('[data-things-surface] > [data-compact="false"]').waitFor();
    if (await sidebarToggle.getAttribute('aria-expanded') !== 'true') {
      await page.getByRole('button', { name: '展开事项侧栏', exact: true }).click();
    }
    await sidebar.getByRole('button', { name: '全部任务', exact: true }).click();
    await page.locator('#view-title').getByText('全部任务', { exact: true }).waitFor();
    const surfaces = () => page.evaluate(() => {
      const place = document.getElementById('place-panel');
      const navigation = document.getElementById('work-session-navigation');
      const tasks = place.querySelector('#view-title').closest('header').parentElement;
      const chat = document.getElementById('chat-view');
      const shell = element => {
        const { backgroundColor, borderRadius, borderLeftWidth, borderLeftColor, outlineStyle } = getComputedStyle(element);
        return { backgroundColor, borderRadius, borderLeftWidth, borderLeftColor, outlineStyle };
      };
      return {
        navigation: shell(navigation), columns: shell(navigation.parentElement), place: shell(place), tasks: shell(tasks), chat: shell(chat),
        gap: tasks.getBoundingClientRect().left - chat.getBoundingClientRect().right,
      };
    });
    const captureFrame = name => page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
    const standalone = await surfaces();
    for (const surface of [standalone.place, standalone.columns, standalone.navigation]) {
      assert.equal(surface.backgroundColor, 'rgba(0, 0, 0, 0)');
      assert.equal(surface.outlineStyle, 'none');
      assert.equal(surface.borderLeftWidth, '0px');
      assert.equal(surface.borderRadius, '0px');
    }
    await captureFrame('things-transparent-sidebar-light');
    const handle = sidebar.getByRole('separator', { name: '调整事项侧栏宽度' });
    const sidebarBounds = await sidebar.boundingBox();
    const gutter = await handle.boundingBox();
    const row = await sidebar.getByRole('button', { name: '全部任务', exact: true }).boundingBox();
    const x = sidebarBounds.x + sidebarBounds.width;
    const y = gutter.y + gutter.height / 2;
    assert.ok(gutter.x >= row.x + row.width, 'the handle clears the sidebar controls');
    assert.equal(gutter.x + gutter.width, x + parseFloat(standalone.tasks.borderLeftWidth));
    await page.mouse.move(x, y);
    assert.equal(await handle.evaluate(el => getComputedStyle(el, '::before').content), 'none',
      'the task border is the only visible divider');
    const hovered = await surfaces();
    assert.notEqual(hovered.tasks.borderLeftColor, standalone.tasks.borderLeftColor);
    await page.mouse.down();
    await page.mouse.move(x + 24, y);
    assert.notEqual((await surfaces()).tasks.borderLeftColor, hovered.tasks.borderLeftColor);
    await page.mouse.up();
    assert.equal((await sidebar.boundingBox()).width, sidebarBounds.width + 24);
    await handle.press('ArrowLeft');
    assert.equal((await sidebar.boundingBox()).width, sidebarBounds.width);
    await page.mouse.move(34, 820);
    await sidebarToggle.focus();
    assert.deepEqual((await surfaces()).tasks, standalone.tasks);
    await page.getByRole('button', { name: '收起事项侧栏', exact: true }).click();
    await sidebar.waitFor({ state: 'hidden' });
    await split.click();
    await chat.waitFor();
    await page.mouse.move(34, 820);
    for (const theme of ['light', 'dark']) {
      await page.evaluate(theme => window.workApp.setTheme(theme), theme);
      await page.locator('html[data-theme="' + theme + '"]').waitFor({ state: 'attached' });
      const frame = await surfaces();
      assert.deepEqual(frame.tasks, frame.chat, 'each content pane uses the same surface and outline');
      assert.equal(frame.tasks.borderRadius, '16px');
      assert.equal(frame.tasks.borderLeftWidth, '1px');
      assert.equal(frame.tasks.outlineStyle, 'none');
      assert.equal(frame.gap, 8, 'the gap exposes the native workspace backdrop');
      await captureFrame('things-transparent-split-' + theme);
    }
    const resize = await page.getByRole('separator', { name: '调整并排对话宽度' }).boundingBox();
    const chatBounds = await chat.boundingBox();
    assert.equal(resize.x + resize.width / 2, chatBounds.x + chatBounds.width + 4);
    await page.setViewportSize({ width: 1024, height: 820 });
    await page.locator('[data-things-surface] > [data-compact="true"]').waitFor();
    await sidebarToggle.click();
    await sidebar.waitFor();
    assert.equal(await handle.count(), 0, 'a compact drawer has no resize handle');
    assert.notEqual((await surfaces()).navigation.backgroundColor, 'rgba(0, 0, 0, 0)', 'the compact overlay covers the underlying task text');
    await page.keyboard.press('Escape');
    await sidebar.waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
    console.log('PASS Things sidebar transparency, paired pane outlines, dark/light themes, and compact sidebar contrast');
    await page.setViewportSize({ width: 1244, height: 778 });
    await split.click();
    await page.locator('[data-things-surface] > [data-compact="false"]').waitFor();
    assert.equal(await sidebarToggle.getAttribute('aria-expanded'), 'false', 'The desktop sidebar preference survives compact overlay use');
    await sidebarToggle.click();
    await sidebar.waitFor();
    await page.emulateMedia({reducedMotion:'no-preference'});
    await page.waitForFunction(() => !matchMedia('(prefers-reduced-motion: reduce)').matches);
    const samples = await page.evaluate(async () => {
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const place = document.querySelector('#place-panel'), chat = document.querySelector('#chat-view');
      const left = document.querySelector('#work-session-navigation'), main = document.querySelector('#view-title').closest('header').parentElement;
      const snapshot = () => {
        const { left: x, right, width } = place.getBoundingClientRect();
        return { x, right, width, main: main.getBoundingClientRect().x, chat: chat.getBoundingClientRect().width,
          overlay: left.dataset.drawerMotion === 'overlay', translated: getComputedStyle(place).transform !== 'none' };
      };
      await frame(); await frame();
      const samples = [snapshot()];
      for (const reverse of [true, false, false]) {
        document.querySelector('#toggle-split-chat').click();
        await frame(); await frame();
        const animations = [chat, place, left].flatMap(node => node.getAnimations());
        for (const motion of animations) motion.pause();
        for (const t of reverse ? [0, 50, 90] : [0, 60, 180, 330]) {
          for (const motion of animations) motion.currentTime = t;
          samples.push(snapshot());
        }
        if (!reverse) {
          for (const motion of animations) motion.finish();
          await frame(); await frame();
          samples.push(snapshot());
        }
      }
      return samples;
    });
    const [initial, start,, interrupted, reversal] = samples;
    assert.ok(interrupted.x > start.x && interrupted.x < samples.at(-1).x);
    for (const sample of samples) {
      assert.ok(!sample.overlay && !sample.translated && Math.abs(sample.right - initial.right) < 1, JSON.stringify(sample));
      if (sample.chat) assert.equal(sample.chat, 640, 'The chat document never reflows through a zero-width frame');
    }
    for (const field of ['x', 'main', 'width']) {
      assert.ok(Math.abs(initial[field] - start[field]) < 1, JSON.stringify(samples));
      assert.ok(Math.abs(interrupted[field] - reversal[field]) < 1, JSON.stringify(samples));
    }
    await sidebar.waitFor({state:'hidden'});
    await sidebarToggle.click();
    await sidebar.waitFor();
    await page.keyboard.press('Escape');
    await sidebar.waitFor({state:'hidden'});
    assert.equal(await sidebarToggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.getByRole('tooltip').filter({hasText:'收起事项侧栏'}).count(), 0);
    assert.deepEqual(errors, []);
    console.log('PASS split resizing, reversal, compact sidebar and tooltip recovery');
    break workTest;
  }
  if (workResults) {
    const { runWorkResults } = await import('../support/work-attention-delivery.mjs');
    await runWorkResults({ app, page, root });
    assert.deepEqual(errors, []);
    break workTest;
  }
  if (workCallbackQuestions) {
    const project = await callWork('add-project', { directory: projectDirectory });
    const item = await callWork('create', { title: '准备可发布的目录', projectId: project.id, executor: 'internal' });
    const { task_id: runId } = await callWork('run', { item_id: item.id });
    const startedBrief = tasks.find(task => task.id === runId).brief;
    assert.equal(taskInstructions(startedBrief), item.title);
    const ordinary = await callWork('ask', { item_id: item.id, prompt: '记录可选建议' });
    await callWork('answer', { item_id: item.id, id: ordinary.id, action: 'answer', answer: '可保留目录' });
    const question = await callWork('ask', { item_id: item.id, prompt: '选择正式发布版式', options: ['列表', '网格'], blocking: true });
    assert.equal(question.resume.taskId, runId);
    const secondQuestion = await callWork('ask', { item_id: item.id, prompt: '确定分栏数量', blocking: true });
    await callWork('answer', { item_id: item.id, id: secondQuestion.id, action: 'answer', answer: '两栏' });
    await assert.rejects(() => callWork('send', { task_id: runId, message: '跳过决定继续' }), /阻塞问题/);

    await page.evaluate(id => window.workApp.work.select(id), item.id);
    const card = page.getByRole('region', { name: question.prompt, exact: true });
    await card.getByText('答复后通知 Being 继续原执行', { exact: true }).waitFor();
    await card.getByRole('button', { name: '网格', exact: true }).click();
    const answerUrl = `beings://desktop/api/work/items/${item.id}/questions`;
    const answered = page.waitForResponse(response => response.url() === answerUrl && response.request().method() === 'POST');
    await card.getByRole('button', { name: '提交答复', exact: true }).click();
    const reply = await answered;
    assert.equal(reply.status(), 200);
    assert.match(reply.headers()['content-type'], /application\/json/);
    assert.equal((await reply.json()).answer, '网格');
    const history = page.getByRole('region', { name: '任务详情', exact: true }).locator('details[data-task-history]');
    if (await history.getAttribute('open') === null) await history.locator(':scope > summary').click();
    await card.getByText('等待通知 Being', { exact: true }).waitFor();
    const taskDetail = page.getByRole('region', { name: '任务详情', exact: true });
    await taskDetail.getByRole('button', { name: '执行设置', exact: true }).click();
    const notify = taskDetail.getByRole('checkbox', { name: '执行完成后通知 Being' });
    assert.equal(await notify.isChecked(), true);
    await notify.click();
    await page.waitForFunction(id => window.workApp.work.snapshot.items.find(row => row.id === id).notifyBeing === false, item.id);
    assert.equal(await notify.isChecked(), false);
    const notices = () => received.filter(row => row.path === '/api/work/questions/answered');
    assert.equal(notices().length, 0);

    const run = tasks.find(task => task.id === runId);
    Object.assign(run, { status: 'done', endedAt: Date.now(), callback: 'pending' });
    details[runId].steps.push({ kind: 'message', at: run.endedAt, output: '已整理目录，等待版式决定。' });
    await card.getByText('已通知 Being', { exact: true }).waitFor();
    await taskDetail.getByText('最近一次 Being 回执 · 待送达', { exact: true }).waitFor();
    assert.equal(notices().length, 2);
    assert.deepEqual(notices().map(notice => JSON.parse(notice.body)).find(body => body.question_id === question.id),
      { item_id: item.id, question_id: question.id, scene_id: 'scene-main', task_id: runId });

    await page.evaluate(() => window.workApp.work.openPanel('results', '', true));
    await page.locator('[data-result-id="' + runId + '"]').getByRole('button', { name: item.title, exact: true }).click();
    const result = page.getByRole('region', { name: '成果详情', exact: true });
    await result.getByText('Portal 回执 · 待送达', { exact: true }).waitFor();
    run.callback = 'sent';
    await result.getByText('Portal 回执 · 已送达', { exact: true }).waitFor();
    const pageResponse = await page.evaluate(async () => {
      const response = await fetch('beings://desktop/api/work/results', { headers: { 'X-Being-Endpoint': 'fixture-being' } });
      return { status: response.status, type: response.headers.get('content-type'), body: await response.json() };
    });
    assert.equal(pageResponse.status, 200);
    assert.match(pageResponse.type, /application\/json/);
    assert.equal(pageResponse.body.entries.find(row => row.id === runId).portalCallback, 'sent');
    const pluginViews = await page.evaluate(async ({ runId, itemId }) => {
      const headers = { 'X-Being-Endpoint': 'fixture-being' };
      const read = async (path) => (await fetch('beings://desktop/api/work/' + path + '?view=overview', { headers })).json();
      const [results, result, item] = await Promise.all([read('results'), read('results/' + runId), read('items/' + itemId)]);
      return { listReceipt: results.entries.find(row => row.id === runId)?.portalCallback,
        receipt: result.portalCallback, questions: item.questions };
    }, { runId, itemId: item.id });
    assert.equal(pluginViews.listReceipt, 'sent');
    assert.equal(pluginViews.receipt, 'sent');
    assert.deepEqual(pluginViews.questions.find(row => row.id === question.id), {
      id: question.id, prompt: question.prompt, options: ['列表', '网格'], status: 'answered', answer: '网格', notification: 'sent',
    });

    // The callback tells Being to call run.send with the original session and question ID.
    const resumed = { task_id: runId, question_id: question.id, scene_id: 'scene-main', message: '应用用户选择的版式。' };
    const followUp = await callWork('send', resumed, null);
    const continued = received.find(row => row.path === `/api/subagent/tasks/${runId}/messages`);
    const payload = JSON.parse(continued.body);
    assert.deepEqual({ ...payload, message: taskInstructions(payload.message) }, { defer_callback: true, message: '选择正式发布版式\n网格\n\n确定分栏数量\n两栏\n\n应用用户选择的版式。' });
    assert.equal(tasks.find(task => task.id === followUp.task_id).parentTaskId, runId);
    await assert.rejects(() => callWork('send', resumed), /原执行会话已变化/);
    assert.equal(notices().length, 2);

    const clarification = tasks.find(task => task.id === followUp.task_id);
    Object.assign(clarification, { status: 'done', endedAt: Date.now(), callback: 'suppressed' });
    details[clarification.id].steps.push({
      kind: 'tool', name: 'AskUserQuestion', at: clarification.endedAt, callId: 'title',
      input: JSON.stringify({questions: [{
        question: '要使用哪一个目录标题？',
        options: [{label:'开放日指南', description:'适合参观者'}, {label:'活动手册', description:'适合工作人员'}],
      }]}),
    });
    const prompt = page.getByRole('dialog').filter({hasText:'要使用哪一个目录标题'});
    const choice = prompt.getByRole('button', { name: '开放日指南', exact: true });
    await choice.waitFor();
    assert.equal(await prompt.getByRole('radio').count(), 0);
    assert.equal(await prompt.getByText(/任务执行受阻/).count(), 0);
    const confirm = prompt.getByRole('button', { name: '答复并继续', exact: true });
    const replyBox = prompt.getByLabel('答复执行器', { exact: true });
    await replyBox.fill('   ');
    assert(await confirm.isDisabled());
    await choice.click();
    assert.equal(await choice.getAttribute('aria-pressed'), 'true');
    assert.equal(await replyBox.inputValue(), '');
    assert(await confirm.isEnabled());
    assert(!tasks.some(task => task.parentTaskId === clarification.id));
    await page.mouse.move(0,0);
    await page.screenshot({path:path.join(output,'executor-input.png'),animations:'disabled',scale:'css'});
    await prompt.screenshot({path:path.join(output,'executor-reply-light.png'),animations:'disabled',scale:'css'});
    await page.evaluate(() => window.workApp.setTheme('dark'));
    await page.locator('html[data-theme="dark"]').waitFor({state:'attached'});
    await prompt.screenshot({path:path.join(output,'executor-reply-dark.png'),animations:'disabled',scale:'css'});
    await page.evaluate(() => window.workApp.setTheme('light'));
    await page.locator('html[data-theme="light"]').waitFor({state:'attached'});
    assert.equal(await page.locator('[data-result-id="' + clarification.id + '"]').count(), 0);
    await prompt.getByRole('button', { name: '稍后处理' }).click();
    await page.evaluate(id => window.workApp.work.select(id), item.id);
    const detail = page.getByRole('region', { name: '任务详情', exact: true });
    await detail.getByText('最近一次 Being 回执 · 未发送', { exact: true }).waitFor();
    await detail.getByText('交付 v1', { exact: true }).waitFor();
    assert.equal(await detail.locator('[data-delivery-result="' + clarification.id + '"]').getByText('请求补充信息', { exact: true }).count(), 1);
    assert.equal(await detail.getByRole('button', { name: /^验收 v/ }).count(), 0);
    assert.equal(await detail.getByRole('button', { name: '处理阻塞', exact: true }).count(), 0);
    const detailReply = detail.getByLabel('答复执行器', { exact: true });
    await detail.getByRole('button', {name:'任务状态',exact:true}).getByText('待答复').waitFor();
    const progressHeader = detail.locator('[data-task-content="progress"] > header');
    await progressHeader.getByRole('button', { name: '查看执行', exact: true }).waitFor();
    assert.equal(await progressHeader.getByText('已完成', { exact: true }).count(), 0);
    await detailReply.focus();
    assert.equal(await detailReply.inputValue(), '开放日指南');
    const answer = '标题使用「开放日指南」。';
    await detailReply.fill(answer);
    const continuedReply = page.waitForResponse(response => response.url().endsWith('/work/blockers') && response.request().method() === 'POST');
    await detail.getByRole('button', { name: '答复并继续', exact: true }).click();
    assert.equal((await continuedReply).status(), 200);
    const replies = received.filter(row => row.path === '/api/subagent/tasks/' + clarification.id + '/messages');
    assert.equal(replies.length, 1);
    assert.equal(taskInstructions(JSON.parse(replies[0].body).message), answer);
    const revision = tasks.find(task => task.parentTaskId === clarification.id);
    Object.assign(revision, { status: 'done', endedAt: Date.now() });
    details[revision.id].steps.push({ kind: 'message', at: revision.endedAt,
      output: '开放日指南\n\n第一栏：参观路线。第二栏：活动安排。' });
    await detail.getByRole('button', { name: '验收 v2', exact: true }).click();
    await detail.getByText('已验收', { exact: true }).first().waitFor();
    const progressItem = await callWork('create', { title: '整理目录', projectId: project.id, executor: 'internal' });
    const started = await callWork('run', { item_id: progressItem.id });
    const running = tasks.find(task => task.id === started.task_id);
    assert.equal(running.status, 'running');
    details[running.id].steps.push({ kind:'message', phase:'commentary', at:Date.now(), output:'目录整理完成一半。' });
    await page.evaluate(id => window.workApp.work.select(id), progressItem.id);
    await detail.getByRole('button', {name:'任务状态', exact:true}).getByText('进行中').waitFor();
    await progressHeader.getByRole('button', { name: '查看执行', exact: true }).waitFor();
    assert.equal(await progressHeader.getByText('已完成', { exact: true }).count(), 0);
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await detail.getByRole('button', { name: /^验收 v/ }).count(), 0);
    Object.assign(running, { status:'done', endedAt:Date.now() });
    details[running.id].steps.push({ kind:'message', at:running.endedAt, output:'需要哪种目录？\nA. 列表\nB. 网格\nWORK_PROGRESS' });
    await detail.getByRole('button', { name:'验收 v1', exact:true }).waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await detail.getByRole('button', { name:'在原会话继续', exact:true }).count(), 0);
    assert.equal(tasks.some(task => task.parentTaskId === running.id), false);
    const codexQuestion = async (title, message) => {
      const {id} = await callWork('create', {title,projectId:project.id,executor:'codex'});
      await app.evaluate((_, args) => globalThis.seedCodexQuestion(args), {id,message});
      await page.evaluate(id => window.workApp.work.select(id), id);
      await page.locator('#view-title').getByText(title, {exact:true}).waitFor();
    };
    const format = '选择指南格式';
    await codexQuestion('指南格式说明', {text:format+'？\nA. PDF\nB. HTML\nWORK_NEEDS_INPUT'});
    await detail.getByRole('button', {name:'验收 v1', exact:true}).waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await detail.getByRole('button', {name:'处理阻塞',exact:true}).count(), 0);
    await codexQuestion('补充说明', {delivery:'async', text:format, questions:[
      {title:format,options:['PDF','HTML']}, {title:'备注',options:null},
    ]});
    const resolve = detail.getByRole('button', {name:'处理阻塞',exact:true});
    await resolve.waitFor();
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await detail.getByRole('button', {name:'答复并继续'}).count(), 0);
    await resolve.click();
    const manual = page.getByRole('dialog', {name:'补充说明',exact:true});
    await manual.getByLabel('答复执行器', {exact:true}).waitFor();
    await page.keyboard.press('Escape');
    await manual.waitFor({state:'hidden'});
    await codexQuestion('指南格式选择', {delivery:'async', text:format, questions:[{title:format,options:['PDF','HTML']}]});
    const native = page.getByRole('dialog').filter({hasText:format});
    await native.getByRole('button', {name:'PDF', exact:true}).click();
    assert(await native.getByRole('button', {name:'答复并继续'}).isEnabled());
    await native.getByRole('button', {name:'稍后处理'}).click();
    await native.waitFor({state:'hidden'});
    const questionItem = await callWork('create', {
      title: '发布开放日指南并核对所有场地的参观路线、交通安排和无障碍设施，供现场志愿者使用',
      projectId: project.id, executor: 'internal',
    });
    const materials = [
      '已交付 [开放日指南.md](./开放日指南.md) · [完整资料](./materials.zip)',
      '已核对[场地目录](https://example.org/locations/)和 `2026-12` 版参观路线。',
      '附上哪些资料？（可多选）',
    ].join('\n');
    const { task_id: askRun } = await callWork('run', { item_id: questionItem.id });
    const asking = tasks.find(task => task.id === askRun);
    Object.assign(asking, { status: 'done', endedAt: Date.now() });
    details[askRun].steps.push({
      kind:'tool', name:'AskUserQuestion', at:asking.endedAt, callId:'ask', input:JSON.stringify({questions:[
        {question:'发布到哪里？', options:[{label:'活动网站', description:'所有访客均可查看'}, {label:'内部文档'}]},
        {question:materials, multiSelect:true, options:['场地照片','交通路线']},
      ]}),
    });
    const questionDialog = page.getByRole('dialog').filter({hasText:'发布到哪里？'});
    await questionDialog.waitFor();
    const viewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    for (const size of [viewport, { width: 360, height: 480 }]) {
      await page.setViewportSize(size);
      await questionDialog.screenshot({path:path.join(output,`executor-questions-${size.width}.png`),animations:'disabled',scale:'css'});
      assert(await questionDialog.evaluate(dialog => {
        const bounds = dialog.getBoundingClientRect();
        return dialog.scrollWidth <= dialog.clientWidth && dialog.scrollHeight <= dialog.clientHeight &&
          [...dialog.querySelectorAll('button')].every(button => {
            const rect = button.getBoundingClientRect();
            const inWidth = rect.left >= bounds.left && rect.right <= bounds.right;
            return inWidth && (button.closest('section') || (rect.top >= bounds.top && rect.bottom <= bounds.bottom));
          });
      }), 'Long task titles must not push the close button, options or actions outside the dialog');
    }
    const routeOption = questionDialog.getByRole('button', {name:'交通路线', exact:true});
    await routeOption.press('Space');
    assert.equal(await routeOption.getAttribute('aria-pressed'), 'true');
    await routeOption.press('Space');
    await page.setViewportSize(viewport);
    assert.equal(await questionDialog.locator('code').textContent(), '2026-12');
    assert.equal(await questionDialog.getByRole('link', { name: '场地目录' }).getAttribute('href'), 'https://example.org/locations/');
    assert.doesNotMatch(await questionDialog.innerText(), /\]\(\.\//);
    assert.equal((await questionDialog.innerText()).match(/可多选/g)?.length, 1);
    await questionDialog.getByRole('button', {name:'活动网站', exact:true}).click();
    await questionDialog.getByRole('button', {name:'场地照片', exact:true}).click();
    await page.mouse.move(0,0);
    await questionDialog.screenshot({path:path.join(output,'executor-multiple.png'),animations:'disabled',scale:'css'});
    await questionDialog.getByRole('button', {name:'场地照片', exact:true}).click();
    await questionDialog.getByRole('button', {name:'稍后处理'}).click();
    await page.evaluate(() => window.workApp.work.openPanel('attention'));
    const queue = page.getByRole('region', {name:'待我处理的任务', exact:true});
    await queue.getByRole('radio', {name:'待答复', exact:true}).click();
    const row = queue.locator('[data-attention-row="' + questionItem.id + '"]');
    await row.getByText('待答复', {exact:true}).waitFor();
    assert.equal(await row.getByText(/阻塞/).count(), 0);
    await row.getByRole('button').click();
    await queue.getByText('所有访客均可查看').waitFor();
    const answerAll = queue.getByRole('button', {name:'答复并继续', exact:true});
    assert.equal(await queue.getByRole('button', {name:'活动网站', exact:true}).getAttribute('aria-pressed'), 'true');
    assert(await answerAll.isDisabled());
    await queue.getByRole('button', {name:'场地照片', exact:true}).click();
    await queue.getByRole('button', {name:'交通路线', exact:true}).click();
    assert(await answerAll.isEnabled());
    await page.mouse.move(0,0);
    await page.screenshot({path:path.join(output,'work-input-choices.png'),animations:'disabled',scale:'css'});
    await queue.screenshot({path:path.join(output,'work-input-panel.png'),animations:'disabled',scale:'css'});
    const answering = page.waitForResponse(response =>
      response.url().endsWith('/work/blockers') && response.request().method() === 'POST');
    await answerAll.click();
    assert.equal((await answering).status(), 200);
    const submissions = received.filter(row => row.path === '/api/subagent/tasks/' + askRun + '/messages');
    assert.equal(submissions.length, 1);
    assert.equal(taskInstructions(JSON.parse(submissions[0].body).message), '发布到哪里？\n活动网站\n\n' + materials + '\n场地照片\n交通路线');
    const delegated = await callWork('create', {title:'代选开放日资料', projectId:project.id, executor:'internal'});
    const {task_id:delegateRun} = await callWork('run', {item_id:delegated.id});
    Object.assign(tasks.find(task=>task.id===delegateRun), {status:'done', endedAt:Date.now()});
    details[delegateRun].steps.push(...details[askRun].steps.filter(step=>step.callId==='ask'));
    const dialog = page.getByRole('dialog').filter({hasText:delegated.title});
    await dialog.getByRole('button',{name:'让 Being 选'}).waitFor();
    await dialog.screenshot({path:path.join(output,'delegate-choice.png'),animations:'disabled',scale:'css'});
    const {delegateAnswer} = await import('../support/work-live-agent.mjs');
    const form = await delegateAnswer({scope:dialog,bookModel,callWork,itemId:delegated.id});
    assert.equal(form[0].options[0].description,'所有访客均可查看');
    assert.equal(form[1].multiSelect,true);
    const bubble = chatHistory.find(row=>row.role==='user' && row.content.includes(delegated.title));
    assert(bubble && !/delegate_|task.answer|\x60{3}/.test(bubble.content));
    await dialog.waitFor({state:'hidden'});
    const resumedOnce = received.filter(row=>row.path==='/api/subagent/tasks/'+delegateRun+'/messages');
    assert.equal(resumedOnce.length,1);
    assert.equal(taskInstructions(JSON.parse(resumedOnce[0].body).message), '发布到哪里？\n内部文档\n\n' + materials + '\n场地照片\n交通路线');
    assert.deepEqual(errors, []);
    console.log('PASS Portal 回执状态、阻塞问题答复、返工澄清、原会话续跑与新版验收');
    break workTest;
  }
  if (sessionRuns) {
    const { runSessionRuns } = await import('../support/work-session-runs.mjs');
    await runSessionRuns({ app, page, callWork, tasks, details, received, sessionRunFixture, baseline: process.argv.includes('--baseline') });
    assert.deepEqual(errors, []);
    break workTest;
  }
  if (process.argv.includes('--work-item-lifecycle')) {
    const { runWorkItemLifecycle } = await import('../support/work-item-lifecycle.mjs');
    await runWorkItemLifecycle({ page, baseline: process.argv.includes('--baseline') });
    await page.evaluate(() => window.workApp.work.select('sub_report'));
    await page.getByRole('button', {name:'当前会话操作',exact:true}).click();
    const before = received.filter(row => row.method === 'POST' && row.path.startsWith('/api/subagent/')).length;
    await page.getByRole('menuitem', { name:'纳入任务跟踪',exact:true }).click();
    await page.waitForFunction(() => window.workApp.work.snapshot.items.some(item => item.runIds.includes('sub_report')));
    const tracked = await page.evaluate(() => window.workApp.work.snapshot.items.filter(item => item.runIds.includes('sub_report')));
    assert.equal(tracked.length, 1);
    assert.deepEqual(tracked[0].runIds, ['sub_report']);
    assert.equal(tracked[0].acceptedResultId, undefined);
    assert.equal(received.filter(row => row.method === 'POST' && row.path.startsWith('/api/subagent/')).length, before);
    assert.deepEqual(errors, []);
    break workTest;
  }
  if (process.argv.includes('--work-layout')) {
    const { runWorkLayout } = await import('../support/work-layout.mjs');
    await runWorkLayout({ page, root, output });
    assert.deepEqual(errors, []);
    break workTest;
  }
  if (process.argv.includes('--work-task-views')) {
    const { runWorkTaskViews } = await import('../support/work-task-views.mjs');
    await runWorkTaskViews({ page, reopen: async () => {
      await app.evaluate(({ session }) => session.defaultSession.flushStorageData());
      await app.close();
      app = await launchDesktop(launchOptions);
      return app.firstWindow();
    } });
    assert.deepEqual(errors, []);
    break workTest;
  }
  if (process.argv.includes('--work-navigation-overview')) {
    const { runWorkNavigationOverview } = await import('../support/work-navigation-overview.mjs');
    await runWorkNavigationOverview({ page, root, baseline: process.argv.includes('--baseline'), reopen: async () => {
      await app.evaluate(({ session }) => session.defaultSession.flushStorageData());
      await app.close();
      app = await launchDesktop(launchOptions);
      return app.firstWindow();
    } });
    break workTest;
  }
  if (workTaskProgress) {
    const seeded = await page.evaluate(async () => {
      const work = window.workApp.work;
      const createGoal = title => work.workRequest('goals', 'POST', { title, outcome: '', acceptanceCriteria: [], status: 'active' });
      const goal = await createGoal('统计目标');
      const cancelledGoal = await createGoal('已取消任务的目标');
      const newGoal = await createGoal('尚未关联任务的目标');
      const project = await work.workRequest('projects', 'POST', { name: '统计项目', goalId: goal.id }, 'subagent');
      const empty = await work.workRequest('projects', 'POST', { name: '空项目' }, 'subagent');
      const task = fields => work.workRequest('items', 'POST', fields);
      const parent = await task({ title: '父任务', projectId: project.id, stage: 'done', goalIds: [goal.id] });
      await task({ title: '待办任务', projectId: project.id });
      await task({ title: '已取消任务', projectId: project.id, stage: 'cancelled' });
      const child = await task({ title: '已完成子任务', projectId: project.id, parentId: parent.id, stage: 'done' });
      await task({ title: '已取消子任务', projectId: project.id, parentId: parent.id, stage: 'cancelled' });
      await task({ title: '待办孙任务', projectId: project.id, parentId: child.id, goalIds: [goal.id] });
      await task({ title: '已取消独立任务', stage: 'cancelled', goalIds: [cancelledGoal.id] });
      await work.refresh();
      work.openGoals();
      return { goal, cancelledGoal, newGoal, project, empty, parent, child };
    });
    const { goal, cancelledGoal, newGoal, project, empty, parent, child } = seeded;
    await page.setViewportSize({ width: 1170, height: 760 });
    const split = page.locator('#toggle-split-chat');
    if (await split.getAttribute('aria-expanded') === 'true') await split.click();
    const expected = '1 / 2 项已完成 · 1 项已取消';
    const progressValues = locator => locator.evaluate(node => [node.value ?? Number(node.getAttribute('aria-valuenow')), node.max ?? Number(node.getAttribute('aria-valuemax'))]);
    const index = page.getByRole('region', { name: '目标列表', exact: true });
    await page.getByRole('button', { name: '目标显示选项', exact: true }).click();
    const goalDisplay = page.getByRole('dialog', { name: '目标显示选项', exact: true });
    const goalGrouping = goalDisplay.getByRole('button', { name: '分组依据', exact: true });
    const goalSorting = goalDisplay.getByRole('button', { name: '排序依据', exact: true });
    await goalGrouping.hover();
    const goalGroupOptions = goalDisplay.getByRole('listbox', { name: '分组依据', exact: true });
    await goalGroupOptions.waitFor();
    await page.screenshot({ path: path.join(output, 'goal-display-hover-light.png'), animations: 'disabled' });
    await goalGroupOptions.getByRole('option', { name: '按状态', exact: true }).click();
    assert.equal(await goalGrouping.getAttribute('data-value'), 'state');
    await goalGrouping.press('ArrowRight');
    await goalGroupOptions.press('ArrowUp');
    await goalGroupOptions.press('Enter');
    await goalGroupOptions.waitFor({ state: 'hidden' });
    await goalSorting.hover();
    await goalDisplay.getByRole('listbox', { name: '排序依据', exact: true }).getByRole('option', { name: '名称', exact: true }).click();
    assert.equal(await goalSorting.getAttribute('data-value'), 'name');
    await page.keyboard.press('Escape');
    const goalRow = index.getByRole('listitem').filter({ hasText: goal.title });
    const goalRing = index.getByRole('button', { name: `修改「${goal.title}」状态`, exact: true });
    const stateOptions = index.getByRole('listbox', { name: `修改「${goal.title}」状态`, exact: true });
    const arc = goalRing.locator('circle[pathLength]');
    await goalRing.waitFor();
    assert.equal(await goalRing.getAttribute('aria-description'), `未完成 · ${expected}`);
    assert.equal(await arc.getAttribute('stroke-dashoffset'), '0.5');
    assert.equal(await goalRow.getByText(expected, { exact: true }).count(), 0);
    assert.equal(await goalRow.locator('[data-work-icon="goal"]').count(), 0);
    assert.equal(await index.getByRole('button', { name: `修改「${cancelledGoal.title}」状态`, exact: true }).getAttribute('aria-description'), '未完成 · 1 项已取消');
    assert.equal(await index.getByRole('button', { name: `修改「${newGoal.title}」状态`, exact: true }).getAttribute('aria-description'), '未完成 · 暂无任务');
    assert.equal(await goalRing.getAttribute('data-warm-tooltip'), `未完成 · ${expected}`);
    await goalRow.getByRole('button', { name: goal.title, exact: true }).focus();
    await page.keyboard.press('Shift+Tab');
    assert(await goalRing.evaluate(button => document.activeElement === button));
    await page.locator('[role="tooltip"]').filter({ hasText: `未完成 · ${expected}` }).waitFor();
    await page.screenshot({ path: path.join(output, 'goal-list-ring-tooltip.png'), animations: 'disabled' });
    await page.getByRole('button', { name: '筛选目标状态', exact: true }).click();
    await page.getByRole('listbox', { name: '筛选目标状态', exact: true }).getByRole('option', { name: '全部状态', exact: true }).click();
    await goalRing.press('Enter');
    await stateOptions.getByRole('option', { name: '已完成', exact: true }).click();
    await goalRing.locator('svg > path').waitFor();
    await stateOptions.waitFor({ state: 'hidden' });
    assert.equal(await goalRing.getAttribute('aria-description'), `已完成 · ${expected}`);
    assert.equal(await arc.getAttribute('stroke-dashoffset'), '0.5');
    await page.mouse.move(790, 570);
    await page.screenshot({ path: path.join(output, 'goal-list-status-rings-light.png'), animations: 'disabled' });
    await page.evaluate(() => window.workApp.setTheme('dark'));
    await page.locator('html[data-theme="dark"]').waitFor({ state: 'attached' });
    await page.setViewportSize({ width: 740, height: 620 });
    assert(await index.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
    await page.screenshot({ path: path.join(output, 'goal-list-status-rings-dark.png'), animations: 'disabled' });
    await page.evaluate(() => window.workApp.setTheme('light'));
    await page.setViewportSize({ width: 1170, height: 760 });
    await goalRing.press('Enter');
    await stateOptions.getByRole('option', { name: '未完成', exact: true }).click();
    await goalRing.locator('svg > path').waitFor({ state: 'detached' });
    await goalRow.getByRole('button', { name: goal.title, exact: true }).click();
    const goalStatus = page.getByRole('button', { name: `修改「${goal.title}」状态`, exact: true });
    const statusButton = await goalStatus.boundingBox();
    const statusIcon = await goalStatus.locator('svg').boundingBox();
    assert.equal(statusIcon.x + statusIcon.width / 2, statusButton.x + statusButton.width / 2);
    assert.equal(statusIcon.y + statusIcon.height / 2, statusButton.y + statusButton.height / 2);
    const detail = page.getByRole('group', { name: '任务进度', exact: true });
    assert.deepEqual(await progressValues(detail.getByRole('progressbar')), [1, 2]);
    assert.equal((await confirmedWork('goal ' + goal.id)).tasks.length, 6);
    assert.equal((await confirmedWork('goal ' + goal.id)).progress.label, expected);

    await page.evaluate(id => window.workApp.work.selectProject(id), project.id);
    const taskCollection = page.locator('[data-task-collection] [data-work-scroll="page"]');
    await taskCollection.getByRole('button', { name: '待办任务', exact: true }).waitFor();
    const projectTabs = page.getByRole('tablist', { name: '项目视图' });
    const projectProgress = page.getByRole('group', { name: '直属任务进度', exact: true });
    await projectTabs.getByRole('tab', { name: '概览', exact: true }).click();
    assert.deepEqual(await progressValues(projectProgress.getByRole('progressbar')), [1, 2]);
    assert.equal((await confirmedWork('project ' + project.id)).progress.label, expected);
    await projectTabs.getByRole('tab', { name: '任务', exact: true }).click();
    await page.evaluate(() => window.workApp.work.views.update({ filters: { stage: ['todo'] } }));
    const visibleTaskRows = taskCollection.locator('[data-work-item^="work_"]');
    await visibleTaskRows.nth(1).waitFor();
    assert.equal(await visibleTaskRows.count(), 2);
    await projectTabs.getByRole('tab', { name: '概览', exact: true }).click();
    assert.deepEqual(await progressValues(projectProgress.getByRole('progressbar')), [1, 2]);

    await page.evaluate(id => window.workApp.work.select(id), parent.id);
    const task = page.getByRole('region', { name: '任务详情', exact: true });
    const subtaskLabel = '子任务进度 · 1 / 1 项已完成 · 1 项已取消';
    await task.locator('[data-work-progress="subtasks"]').getByText(subtaskLabel.split(' · ').slice(1).join(' · '), { exact: true }).waitFor();
    assert.equal('子任务进度 · ' + (await confirmedWork('cli task get ' + parent.id)).subtask_progress.label, subtaskLabel);
    await page.evaluate(id => window.workApp.work.select(id), child.id);
    await task.locator('[data-work-progress="subtasks"]').getByText('0 / 1 项已完成', { exact: true }).waitFor();
    await page.evaluate(id => window.workApp.work.openProject(id), empty.id);
    const emptyOverview = page.getByRole('region', { name: '项目概览', exact: true });
    await emptyOverview.getByText('项目设置', { exact: true }).waitFor();
    assert.equal(await projectProgress.count(), 0);

    await app.close();
    app = await launchDesktop(launchOptions);
    const reopened = await app.firstWindow();
    await waitForWork(reopened);
    await reopened.evaluate(async id => {
      await window.workApp.work.refresh();
      window.workApp.work.openGoals(id);
    }, cancelledGoal.id);
    const cancelled = reopened.getByRole('group', { name: '任务进度', exact: true });
    await cancelled.getByText('1 项已取消', { exact: true }).waitFor();
    assert.equal(await cancelled.getByRole('progressbar').count(), 0);
    assert.deepEqual(errors, []);
    console.log('Electron Goal, Project and subtask progress matches Being reads and preserves totals after filtering.');
    break workTest;
  }
  if (workTaskGoals) {
    const goals = await page.evaluate(async () => {
      const work = window.workApp.work;
      const create = title => work.workRequest('goals', 'POST', { title, outcome: '', acceptanceCriteria: [], status: 'active' });
      const first = await create('独立任务目标');
      const second = await create('额外支持目标');
      const project = await work.workRequest('projects', 'POST', { name: '已有任务的项目', goalId: second.id }, 'subagent');
      const existing = await work.workRequest('items', 'POST', { title: '已有的项目任务', projectId: project.id });
      await work.refresh({ changed: true });
      work.openGoals(first.id);
      return { first, second, project, existing };
    });
    const { first, second, project, existing } = goals;
    const goalPanel = page.getByRole('region', { name: '事项目标', exact: true });
    const expandProject = view => view.getByRole('button', { name: `展开 ${project.name} 的任务`, exact: true }).click();
    await goalPanel.getByRole('heading', { name: first.title, exact: true }).waitFor();
    // A narrow split hides the header shortcut. Use the same sidebar action at every width.
    const sidebarToggle = page.getByRole('button', { name: /^(展开|收起)事项侧栏$/ });
    if (await sidebarToggle.getAttribute('aria-expanded') === 'false') await sidebarToggle.click();
    const sidebar = page.getByRole('complementary', { name: '事项导航' });
    await sidebar.getByRole('button', { name: '新建事项', exact: true }).click();
    await page.getByRole('dialog', { name: '新建事项' }).getByRole('button', { name: '新建任务', exact: true }).click();
    const taskEditor = page.getByRole('dialog', { name: '新建任务', exact: true });
    await taskEditor.getByRole('button', { name: '项目', exact: true }).getByText('未分配项目', { exact: true }).waitFor();
    await taskEditor.getByText('直接关联目标 · ' + first.title).waitFor();
    await taskEditor.getByLabel('标题', { exact: true }).fill('从目标创建的独立任务');
    const created = page.waitForResponse(r => r.url() === 'beings://desktop/api/work/items' && r.request().method() === 'POST');
    await taskEditor.getByRole('button', { name: '创建任务', exact: true }).click();
    const receipt = await created;
    assert.equal(receipt.status(), 201);
    assert.deepEqual(receipt.request().postDataJSON().goalIds, [first.id]);
    const independent = await receipt.json();
    assert.equal(independent.projectId, '');
    const itemRow = (view, id) => view.locator('[data-work-item="' + id + '"]');
    await itemRow(goalPanel, independent.id).waitFor();

    await goalPanel.getByRole('button', { name: '添加关联工作', exact: true }).click();
    await page.getByRole('option', { name: '关联任务', exact: true }).click();
    const attach = page.getByRole('dialog', { name: '直接支持的任务', exact: true });
    const editGoalLink = (id, choice, add) => Promise.all([
      page.waitForResponse(response => response.url().endsWith('/items/' + id + '/goals') &&
        response.request().method() === 'PATCH' && response.request().postDataJSON().add === add),
      choice.click(),
    ]).then(([response]) => assert.equal(response.status(), 200));
    await editGoalLink(existing.id, attach.getByRole('option', { name: new RegExp(existing.title) }), true);
    await attach.getByRole('button', { name: '完成', exact: true }).click();
    await goalPanel.getByRole('button', { name: '历史与高级操作', exact: true }).click();
    assert.equal(await goalPanel.getByRole('region', { name: '目标编排' }).count(), 0);
    const task = page.getByRole('region', { name: '任务详情', exact: true });
    const settings = task.getByRole('region', { name: '执行设置', exact: true });
    const ruleSummary = settings.locator('summary').filter({ hasText: '自动启动' });
    const wakeup = settings.getByRole('form', { name: '自动启动', exact: true });
    const openAutomation = async id => {
      await page.evaluate(id => window.workApp.work.openTask(id), id);
      const trigger = task.getByRole('button', { name: '执行设置', exact: true });
      if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
      if (!await wakeup.isVisible()) await ruleSummary.click();
      await wakeup.waitFor();
    };
    await openAutomation(independent.id);
    const inputs = await page.evaluate(async () => {
      const work = window.workApp.work;
      const rows = [];
      for (const title of ['调研材料', '数据清单']) rows.push(await work.workRequest('items', 'POST', { title }));
      await work.refresh();
      return rows;
    });
    await wakeup.locator('summary').filter({ hasText: '前置任务' }).click();
    for (const row of inputs) await wakeup.getByRole('checkbox', { name: row.title }).check();
    const instruction = '汇总所有前置任务的已验收交付';
    await wakeup.getByLabel('本轮指令').fill(instruction);
    const [dependencyResponse] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/items/' + independent.id + '/automation') && r.request().method() === 'POST'),
      wakeup.getByRole('button', { name: '保存前置任务' }).click(),
    ]);
    assert.equal(dependencyResponse.status(), 200);
    const selected = await dependencyResponse.json();
    assert.deepEqual(selected.dependsOn, inputs.map(row => row.id));
    assert.equal(selected.wakeup, undefined);
    assert.equal(selected.parentId, '');
    assert.equal(await wakeup.getByLabel('触发条件').inputValue(), 'dependencies');
    await wakeup.getByRole('button', { name: '前置任务已保存' }).waitFor();
    assert.equal(await wakeup.getByLabel('本轮指令').inputValue(), instruction);
    await wakeup.screenshot({ path: path.join(output, 'work-dependencies.png') });
    // Another client changes the saved prerequisites while the instruction is still a draft.
    await page.evaluate(async ({ id, body }) => {
      const work = window.workApp.work;
      await work.workRequest('items/' + id + '/automation', 'POST', { ...body, dependsOn: body.dependsOn.slice(0, 1) });
      await work.refresh();
    }, { id: independent.id, body: dependencyResponse.request().postDataJSON() });
    const secondDependency = wakeup.getByRole('checkbox', { name: inputs[1].title });
    assert.equal(await secondDependency.isChecked(), false);
    assert.equal(await wakeup.getByLabel('本轮指令').inputValue(), instruction);
    const trigger = wakeup.getByLabel('触发条件');
    await trigger.selectOption('at');
    await secondDependency.check();
    assert.equal(await trigger.inputValue(), 'at');
    await trigger.selectOption('children_done');
    await secondDependency.uncheck();
    assert.equal(await trigger.inputValue(), 'children_done');
    await secondDependency.check();
    assert.equal(await trigger.inputValue(), 'children_done');
    await trigger.selectOption('dependencies');
    await wakeup.getByLabel('自动启动执行器').selectOption('internal');
    const saveWakeup = async (button, status) => {
      const [response] = await Promise.all([
        page.waitForResponse(r => r.url().endsWith('/items/' + independent.id + '/automation') && r.request().method() === 'POST'),
        wakeup.getByRole('button', { name: button, exact: true }).click(),
      ]);
      assert.equal(response.status(), 200);
      assert.equal(response.request().postDataJSON().wakeup.enabled, status === 'paused' ? false : undefined);
      const saved = await response.json();
      assert.equal(saved.wakeup.status, status);
      assert.equal(saved.wakeup.kind, 'dependencies');
      assert.deepEqual(saved.dependsOn, inputs.map(row => row.id));
      assert.equal(saved.wakeup.instruction, instruction);
      assert.deepEqual(saved.runIds, []);
      await ruleSummary.getByText(status === 'paused' ? '待启用' : '等待触发', { exact: true }).waitFor();
    };
    await saveWakeup('保存为待启用', 'paused');
    await openAutomation(existing.id);
    assert.equal(await wakeup.getByLabel('本轮指令').inputValue(), '');
    await openAutomation(independent.id);
    assert.equal(await wakeup.getByLabel('本轮指令').inputValue(), instruction);
    await saveWakeup('启用一次', 'armed');
    await saveWakeup('保存为待启用', 'paused');
    await page.evaluate(id => window.workApp.work.openTask(id), existing.id);
    await task.getByRole('button', { name: '支持目标', exact: true }).click();
    const links = page.getByRole('dialog', { name: '支持目标', exact: true });
    await editGoalLink(existing.id, links.getByRole('option', { name: new RegExp(second.title) }), true);
    await editGoalLink(existing.id, links.getByRole('option', { name: new RegExp(first.title) }), false);
    await links.getByRole('button', { name: '完成', exact: true }).click();
    await page.evaluate(id => window.workApp.work.openGoals(id), second.id);
    await expandProject(goalPanel);
    await itemRow(goalPanel, existing.id).waitFor();
    assert.equal(await itemRow(goalPanel, existing.id).count(), 1);

    const read = await confirmedWork('cli task get ' + existing.id);
    assert.deepEqual(read.goal_ids, [second.id]);
    assert.equal(read.project_id, project.id);
    assert.deepEqual((await confirmedWork('goal ' + second.id)).tasks.map(row => row.id), [existing.id]);
    const cliLink = add => confirmedWork('cli task link-goal --input', { item_id: independent.id, goalId: second.id, add });
    assert.deepEqual((await cliLink(true)).goalIds,[first.id,second.id]);
    assert.deepEqual((await cliLink(false)).goalIds,[first.id]);

    await page.evaluate(() => { window.workApp.work.openGoals(); window.workApp.work.createGoal(); });
    const goalEditor = page.getByRole('dialog', { name: '新建目标' });
    await goalEditor.getByLabel('目标名称').fill('交付活动说明');
    const goalCreated = page.waitForResponse(r => r.url().endsWith('/work/goals') && r.request().method() === 'POST');
    await goalEditor.getByRole('button', { name: '创建目标' }).click();
    const target = await (await goalCreated).json();
    for (const direct of [false, true]) {
      const title = direct ? '核对活动时间' : '整理活动须知';
      await goalPanel.getByRole('button', { name: '添加任务', exact: true }).click();
      await taskEditor.getByLabel('标题', { exact: true }).fill(title);
      const creation = page.waitForResponse(r => r.url().endsWith('/work/items') && r.request().method() === 'POST');
      const start = page.waitForResponse(r => r.url().endsWith('/runs') && r.request().method() === 'POST');
      if (direct) {
        await taskEditor.getByLabel('执行器', { exact: true }).selectOption('internal');
        await taskEditor.screenshot({ path: path.join(output, 'goal-task-launch.png') });
        await taskEditor.getByRole('button', { name: '创建并启动' }).click();
      } else {
        await taskEditor.getByRole('button', { name: '创建任务', exact: true }).click();
      }
      const item = await (await creation).json();
      assert.deepEqual(item.goalIds, [target.id]);
      if (!direct) {
        const row = goalPanel.locator('li').filter({has: itemRow(page, item.id)}).last();
        await row.getByRole('button', { name: '分配执行器' }).click();
        const assignment = page.waitForResponse(r => r.url().endsWith('/items/' + item.id) && r.request().method() === 'PATCH');
        await page.getByRole('option', { name: '内置 Subagent', exact: true }).click();
        assert.equal((await (await assignment).json()).executor, 'internal');
        await row.getByRole('button', { name: '启动「' + title + '」' }).waitFor();
        await goalPanel.screenshot({ path: path.join(output, 'goal-task-assigned.png') });
        await row.getByRole('button', { name: '启动「' + title + '」' }).click();
      }
      const response = await start;
      assert(response.url().endsWith('/items/' + item.id + '/runs'));
      assert(response.ok(), await response.text());
      if (!direct) await itemRow(goalPanel, item.id).first().click();
      await task.getByRole('button', { name: '验收 v1', exact: true }).click();
      await page.waitForFunction(id => window.workApp.work.snapshot.items.find(row => row.id === id)?.stage === 'done', item.id);
      const accepted = await page.evaluate(id => window.workApp.work.workRequest('items/' + id), item.id);
      assert.equal(accepted.acceptedDeliveryVersion, 1);
      assert.equal(accepted.runIds.length, 1);
      const parents = page.getByRole('navigation', { name: '上级位置' });
      await parents.waitFor();
      const overflow = parents.getByRole('button', { name: '查看上级位置' });
      const compact = await overflow.isVisible();
      if (compact) await overflow.click();
      const locations = compact ? page.getByRole('dialog', { name: '上级位置' }) : parents;
      await locations.getByRole('button', { name: target.title, exact: true }).click();
    }
    const closeGoal = goalPanel.getByRole('button', { name: '确认结项' });
    await closeGoal.waitFor();
    await goalPanel.screenshot({ path: path.join(output, 'goal-ready-to-close.png') });
    const closed = page.waitForResponse(r => r.url().endsWith('/goals/' + target.id) && r.request().method() === 'PATCH');
    await closeGoal.click();
    assert.equal((await (await closed).json()).status, 'done');
    assert.equal(tasks.filter(t => t.id.startsWith('sub_goal_')).length, 2);

    await app.close();
    app = await launchDesktop(launchOptions);
    const reopened = await app.firstWindow();
    await waitForWork(reopened);
    await reopened.evaluate(async id => {
      const work = window.workApp.work;
      await work.refresh();
      work.openGoals(id);
    }, first.id);
    const restored = reopened.getByRole('region', { name: '事项目标', exact: true });
    await itemRow(restored, independent.id).waitFor();
    assert.equal(await reopened.evaluate(id => window.workApp.work.goals.find(row => row.id === id)?.status, target.id), 'done');
    const stored = await reopened.evaluate(id => window.workApp.work.workRequest('items/' + id), independent.id);
    assert.deepEqual(stored.dependsOn, inputs.map(row => row.id));
    assert.equal(stored.wakeup.status, 'paused');
    assert.equal(await itemRow(restored, existing.id).count(), 0);
    await reopened.evaluate(id => window.workApp.work.openGoals(id), second.id);
    await expandProject(restored);
    await itemRow(restored, existing.id).waitFor();
    assert.equal(await itemRow(restored, existing.id).count(), 1);
    assert.deepEqual(errors, []);
    console.log('Electron Task Goal creation, link/unlink, Being query, deduplication and restart verified.');
    break workTest;
  }
  if (workProjectRename) {
    await page.setViewportSize({width:1440,height:900});
    const showProjectNavigation=async target=>{
      await waitForWork(target);
      await target.evaluate(()=>{
        const app=window.workApp;
        app.chatSplitOpen=false;
        app.changed();
      });
    };
    await showProjectNavigation(page);
    const initial='待重命名项目', updated='新的项目名称';
    const project=await page.evaluate(async ({name,directory})=>{
      const work=window.workApp.work;
      const saved=await work.workRequest('projects','POST',{name,directory},'subagent');
      await work.saveItem('',{title:'改名前的任务',projectId:saved.id});
      await work.refresh();
      return saved;
    },{name:initial,directory:projectDirectory});
    const inSidebar=(window,name)=>window.getByRole('navigation',{name:'项目列表'}).getByRole('button',{name,exact:true});
    const dialog=page.getByRole('dialog',{name:'重命名项目'});
    const name=dialog.getByLabel('项目名称');
    const save=dialog.getByRole('button',{name:'保存名称'});
    const open=async()=>{
      await inSidebar(page,initial).click({button:'right'});
      await page.getByRole('menu',{name:'项目操作'}).getByRole('menuitem',{name:'重命名项目'}).click();
      assert.equal(await name.inputValue(),initial);
    };
    await open();
    await name.fill('不会保存');
    await dialog.getByRole('button',{name:'取消'}).click();
    await inSidebar(page,initial).waitFor();
    await open();
    await name.fill(' ');
    assert(await save.isDisabled());
    await name.fill(updated);

    const ledger=createHash('sha256').update('fixture-being').digest('hex');
    const blocked=path.join(root,'work-projects','items',ledger+'.json.tmp');
    await mkdir(blocked);
    const submit=async()=>{
      const result=page.waitForResponse(r=>r.url()===`beings://desktop/api/subagent/projects/${project.id}`&&r.request().method()==='PATCH');
      await save.click();
      return result;
    };
    try {
      const failed=await submit();
      assert.equal(failed.status(),500);
      await dialog.getByRole('alert').getByText('项目名称未保存，请检查客户端数据目录后重试。').waitFor();
      assert.equal(await name.inputValue(),updated);
      assert.equal((await confirmedWork('project '+project.id)).project.name,initial);
    } finally { await rm(blocked,{recursive:true}); }
    const saved=await submit();
    assert.equal(saved.status(),200);
    assert.deepEqual(saved.request().postDataJSON(),{name:updated});
    assert.deepEqual(await saved.json(),{id:project.id,name:updated});
    await dialog.waitFor({state:'hidden'});
    await inSidebar(page,updated).waitFor();
    await inSidebar(page,updated).click();
    await page.getByRole('heading',{name:updated,exact:true,level:1}).waitFor();
    assert.deepEqual((await confirmedWork('project '+project.id)).project,{id:project.id,name:updated,directory:projectDirectory,createdAt:project.createdAt});
    assert.equal(await realpath(projectDirectory),projectDirectory);
    assert.deepEqual(errors,[]);

    await app.close();
    app=await launchDesktop(launchOptions);
    const reopened=await app.firstWindow();
    await reopened.setViewportSize({width:1440,height:900});
    await showProjectNavigation(reopened);
    await inSidebar(reopened,updated).waitFor();
    assert.equal(await inSidebar(reopened,initial).count(),0);
    const persisted=await reopened.evaluate(()=>window.workApp.work.projects.map(project=>({id:project.id,name:project.name})));
    assert.deepEqual(persisted,[{id:project.id,name:updated}]);
    console.log('PASS project rename, cancel, local save failure recovery, and Electron restart');
    break workTest;
  }
  if (workManualGoal) {
    const endpoint='fixture-being';
    const goalsURL='beings://desktop/api/work/goals';
    const postGoal=r=>r.url()===goalsURL && r.request().method()==='POST';
    let posts=0;
    page.on('request',r=>{if(r.url()===goalsURL && r.method()==='POST')posts++;});
    const goalView=page.getByRole('region',{name:'事项目标'});
    const dialog=page.getByRole('dialog',{name:'新建目标'});
    const title=dialog.getByLabel('目标名称',{exact:true});
    const create=dialog.getByRole('button',{name:'创建目标',exact:true});
    const open=async()=>{
      await page.getByRole('button',{name:'新建事项',exact:true}).click();
      await page.getByRole('dialog',{name:'新建事项'}).getByRole('button',{name:'新建目标',exact:true}).click();
    };
    const list=()=>page.evaluate(()=>window.workApp.work.workRequest('goals'));
    const submit=async()=>{
      const pending=page.waitForResponse(postGoal);
      await create.click();
      return pending;
    };
    await page.evaluate(() => window.workApp.work.openGoals());
    await open();
    assert(await title.evaluate(input=>input.validity.valueMissing));
    await title.fill('  ');
    assert(await create.isDisabled());
    await dialog.getByRole('button',{name:'取消',exact:true}).click();
    assert.deepEqual(await list(),[]);
    assert.equal(posts,0);

    await open();
    const firstTitle='只填标题的目标';
    await title.fill(firstTitle);
    const pending=page.waitForResponse(postGoal);
    await dialog.locator('form').evaluate(form=>{form.requestSubmit();form.requestSubmit();});
    const firstResponse=await pending;
    assert.equal(firstResponse.status(),201);
    assert.equal(firstResponse.request().headers()['x-work-scene'],undefined);
    const first=await firstResponse.json();
    assert.equal(first.outcome,'');
    assert.deepEqual(first.acceptanceCriteria,[]);
    assert.equal(first.status,'active');
    assert.equal(first.sourceSceneId,undefined);
    await dialog.waitFor({state:'hidden'});
    await page.locator('#view-title').getByText(firstTitle,{exact:true}).waitFor();
    assert.deepEqual((await list()).map(goal=>goal.id),[first.id]);
    assert.equal(posts,1);
    assert.deepEqual(await page.evaluate(()=>{
      const work=window.workApp.work;
      return {projects:work.projects,items:work.snapshot.items};
    }),{projects:[],items:[]});

    const openList=()=>page.evaluate(()=>window.workApp.work.openGoals());
    await openList();
    await open();
    const secondTitle='填写完整内容的目标';
    await title.fill(secondTitle);
    assert.equal(await dialog.getByRole('textbox', { name: '预期结果', exact: true }).count(), 0);
    await dialog.getByText('预期结果与验收条件', { exact: true }).click();
    const originalViewport = await page.evaluate(() => ({width:innerWidth, height:innerHeight}));
    for (const [width, height] of [[1244, 778], [688, 402], [360, 530]]) {
      await page.setViewportSize({width, height});
      await dialog.getByLabel('验收条件', {exact:true}).focus();
      const geometry = await dialog.evaluate(d => {
        const fields = [...d.querySelectorAll('input,textarea')].map(f => f.getBoundingClientRect());
        return { widths: fields.map(f => f.width), gaps: fields.map((f, i) => i ? f.top - fields[i-1].bottom : f.height),
          footer: d.querySelector('footer').getBoundingClientRect().top - fields.at(-1).bottom,
          overflow: d.querySelector('.dialog-body').scrollWidth - d.querySelector('.dialog-body').clientWidth };
      });
      assert.equal(new Set(geometry.widths).size, 1);
      assert.ok(geometry.gaps.every(gap => gap >= 24) && geometry.footer >= 3 && !geometry.overflow, JSON.stringify(geometry));
      await page.mouse.move(1, 1);
      await dialog.screenshot({ path: path.join(output, 'goal-form-' + width + '.png') });
    }
    await page.setViewportSize(originalViewport);
    await dialog.getByLabel('预期结果').fill('发布报告');
    await dialog.getByLabel('验收条件').fill('可以阅读\n链接可访问');
    const secondResponse=await submit();
    assert.equal(secondResponse.status(),201);
    const newGoal=await secondResponse.json();
    const editGoal=async currentPage=>{
      const edit=currentPage.getByRole('button',{name:'编辑目标',exact:true});
      if (!await edit.isVisible()) await currentPage.getByRole('button',{name:'更多事项操作',exact:true}).click();
      await edit.click();
      return currentPage.getByRole('dialog',{name:'编辑目标',exact:true});
    };
    await dialog.waitFor({state:'hidden'});
    const detailsEditor=await editGoal(page);
    await detailsEditor.getByLabel('预期结果').fill('发布报告');
    await detailsEditor.getByLabel('验收条件').fill('可以阅读\n链接可访问');
    const [detailsResponse]=await Promise.all([
      page.waitForResponse(r=>r.url()===goalsURL+'/'+newGoal.id && r.request().method()==='PATCH'),
      detailsEditor.getByRole('button',{name:'保存修改',exact:true}).click(),
    ]);
    assert.equal(detailsResponse.status(),200);
    const second=await detailsResponse.json();
    await detailsEditor.waitFor({state:'hidden'});
    assert.equal(second.outcome,'发布报告');
    assert.deepEqual(second.acceptanceCriteria,['可以阅读','链接可访问']);
    await page.locator('#view-title').getByText(secondTitle,{exact:true}).waitFor();

    await openList();
    await open();
    const thirdTitle='保存故障恢复后的目标';
    await title.fill(thirdTitle);
    const ledger=createHash('sha256').update(endpoint).digest('hex');
    const blocked=path.join(root,'work-projects','items',ledger+'.json.tmp');
    await mkdir(blocked);
    try {
      const failed=await submit();
      assert.equal(failed.status(),500);
      await dialog.getByRole('alert').getByText(/目标保存失败/).waitFor();
      assert.equal(await title.inputValue(),thirdTitle);
      assert.deepEqual((await list()).map(goal=>goal.id),[first.id,second.id]);
    } finally { await rm(blocked,{recursive:true}); }
    const retried=await submit();
    assert.equal(retried.status(),201);
    const third=await retried.json();
    await page.locator('#view-title').getByText(thirdTitle,{exact:true}).waitFor();
    assert.deepEqual((await list()).map(goal=>goal.id),[first.id,second.id,third.id]);

    const project=await page.evaluate(async ()=>{
      const work=window.workApp.work;
      const saved=await work.workRequest('projects','POST',{name:'已存在的项目'},'subagent');
      await work.refresh();
      return saved;
    });
    await goalView.getByRole('button', { name: '添加关联工作', exact: true }).click();
    await page.getByRole('option', { name: '关联已有项目', exact: true }).click();
    await goalView.getByRole('combobox',{name:'已有项目'}).selectOption(project.id);
    await goalView.getByRole('button',{name:'关联项目',exact:true}).click();
    await goalView.getByRole('button',{name:project.name,exact:true}).waitFor();
    const linked=await confirmedWork('goal '+third.id);
    assert.equal(linked.id,third.id);
    assert.equal(linked.projects[0].id,project.id);
    await confirmedWork('link-project',{project_id:project.id,goal_id:'',expectedGoalId:third.id});
    assert.deepEqual((await confirmedWork('goal '+third.id)).projects,[]);
    assert.deepEqual(errors,[]);

    await app.close();
    app=await launchDesktop(launchOptions);
    const reopened=await app.firstWindow();
    await waitForWork(reopened);
    await reopened.evaluate(async () => {
      const work = window.workApp.work;
      await work.refresh();
      work.openGoals();
    });
    const reopenedGoals=reopened.getByRole('region',{name:'事项目标'});
    await reopenedGoals.getByRole('button', { name: secondTitle, exact: true }).click();
    await reopened.getByRole('button',{name:'编辑目标',exact:true}).click();
    const edit=reopened.getByRole('dialog',{name:'编辑目标'});
    await edit.getByLabel('标题',{exact:true}).fill('重启后修改的标题');
    const patch=reopened.waitForResponse(r=>r.url()===goalsURL+'/'+second.id && r.request().method()==='PATCH');
    await edit.getByRole('button',{name:'保存修改',exact:true}).click();
    const edited=await patch;
    assert.equal(edited.status(),200);
    const record=await edited.json();
    assert.equal(record.id,second.id);
    assert.equal(record.version,second.version+1);
    assert.equal(record.history[0].title,secondTitle);
    assert.equal(record.outcome,second.outcome);
    assert.deepEqual(record.acceptanceCriteria,second.acceptanceCriteria);
    const reread=await confirmedWork('goal '+second.id);
    assert.equal(reread.title,'重启后修改的标题');
    const editedByBeing=await confirmedWork('cli goal update --input', {goal_id:second.id,title:'Being 修改同一个目标',expectedVersion:record.version});
    assert.equal(editedByBeing.id,second.id);
    assert.equal(editedByBeing.outcome,second.outcome);
    await reopened.evaluate(async id=>{
      const work=window.workApp.work;
      await work.refresh();
      work.openGoals(id);
    },second.id);
    await reopened.locator('#view-title').getByText(editedByBeing.title,{exact:true}).waitFor();
    const createdByBeing=await confirmedWork('cli goal create --input',{title:'Being 创建后在客户端打开'});
    await reopened.evaluate(async ()=>{
      const work=window.workApp.work;
      await work.refresh();
      work.openGoals();
    });
    await reopenedGoals.getByRole('button', { name: createdByBeing.title, exact: true }).click();
    await reopened.locator('#view-title').getByText(createdByBeing.title,{exact:true}).waitFor();
    assert.equal(await reopened.evaluate(()=>window.workApp.work.goal.id),createdByBeing.id);
    const pendingDelete=callWork('cli goal delete --input',{goal_id:createdByBeing.id});
    const approval=reopened.getByRole('dialog',{name:'允许 Being 执行此事项操作？'});
    await approval.getByText(/保留关联项目和任务/).waitFor();
    await approval.getByRole('button',{name:'拒绝',exact:true}).click();
    assert.deepEqual(await pendingDelete,{cancelled:true});
    assert.equal((await confirmedWork('goal '+createdByBeing.id)).id,createdByBeing.id);
    console.log('PASS manual Goal creation, duplicate submission protection, save failure recovery, existing Project link and Electron restart');
    break workTest;
  }
  if (workDefaultDirectory) {
    tasks.find(task=>task.id==='sub_report').modelSelection={model:'gpt-5.4-mini'};
    await page.evaluate(async ()=>{
      await window.workApp.plugins.refresh();
      window.workApp.plugins.open('test.board','main');
    });
    const plugin=page.frameLocator('iframe.plugin-frame');
    const requestedItem=page.waitForResponse(r=>r.url().includes('/api/work/items') && r.request().method()==='POST');
    await plugin.locator('input').evaluate(() => grove.work.items.create({
      title: 'Electron 独立任务', projectId: '', executor: 'internal',
    }));
    const created=await requestedItem;
    assert.equal(created.status(),201);
    assert.equal(created.request().postDataJSON().projectId,'');
    const item=await created.json();
    const existing = await page.evaluate(async ({directory,id})=>{
      const app=window.workApp;
      await app.plugins.act(()=>app.plugins.api.setEnabled('test.board',false));
      app.openWork(id);
      const work=app.work;
      const project=await work.workRequest('projects','POST',{directory},'subagent');
      await work.refresh();work.openPanel('items');work.select(id);
      return project;
    },{directory:projectDirectory,id:item.id});
    await page.getByRole('button', {name:'任务操作',exact:true}).click();
    await page.getByRole('menu',{name:'任务操作',exact:true}).getByRole('menuitem',{name:'高级执行设置',exact:true}).click();
    const executionSettings=page.getByRole('region',{name:'执行设置',exact:true});
    const location = executionSettings.locator('[data-task-folder]');
    assert((await location.innerText()).includes('预计工作目录'));
    assert.equal(await location.locator('bdi').isVisible(),false);
    assert.equal((await executionSettings.innerText()).includes('Portal 默认目录'),false);
    await location.locator('summary').focus();
    await page.keyboard.press('Enter');
    assert((await location.locator('bdi').innerText()).includes(item.id));
    await page.keyboard.press('Enter');
    const [runResponse] = await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/api/work/items/'+item.id+'/runs')&&r.request().method()==='POST'),
      page.getByRole('button',{name:'直接启动执行',exact:true}).click(),
    ]);
    assert(runResponse.ok(),await runResponse.text());
    const run=await runResponse.json();
    const original=tasks.find(task=>task.id===run.task_id);
    assert(original?.workdir.startsWith(path.join(workspace,'Work')+path.sep));
    await location.filter({hasText:'执行目录'}).waitFor({timeout:5000});
    assert.equal(await location.locator('bdi').isVisible(),false);
    assert.equal(await executionSettings.getByText('会话工作目录',{exact:true}).count(),0);
    await location.getByRole('button',{name:'复制路径',exact:true}).click();
    assert.equal(await app.evaluate(()=>globalThis.workCopied),original.workdir);
    await executionSettings.screenshot({path:path.join(output,'task-settings-managed.png'),scale:'css',animations:'disabled'});
    await page.setViewportSize({width:390,height:790});
    await location.locator('summary').click();
    assert.equal(await location.locator('bdi').innerText(),original.workdir);
    await executionSettings.screenshot({path:path.join(output,'task-settings-expanded.png'),scale:'css',animations:'disabled'});
    assert(await location.evaluate(el=>el.scrollWidth<=el.clientWidth));
    assert(await page.locator('#work-item-details').evaluate(el=>el.scrollWidth<=el.clientWidth));
    await location.locator('summary').click();
    await executionSettings.screenshot({path:path.join(output,'task-settings-narrow.png'),scale:'css',animations:'disabled'});
    await page.setViewportSize({width:1360,height:850});
    assert.equal((await confirmedWork('read-item',{item_id:item.id})).project_id,'');
    await page.evaluate(() => window.workApp.openWorkAgentSettings());
    const connections = page.getByRole('tabpanel', { name: '智能体', exact: true });
    await connections.getByRole('group', { name: '智能体列表', exact: true }).waitFor();
    assert.equal(await page.getByText('事项工作区', { exact: true }).count(), 0);
    await connections.screenshot({ path: path.join(output, 'work-executors.png'), scale: 'css' });
    await page.setViewportSize({width:420,height:780});
    await connections.screenshot({ path: path.join(output, 'work-executors-narrow.png'), scale: 'css' });
    assert(await connections.evaluate(el => el.scrollWidth <= el.clientWidth));
    await app.close();
    app=await launchDesktop(launchOptions);
    const reopened=await app.firstWindow();
    await waitForWork(reopened);
    const readback=await reopened.evaluate(async id=>{
      const work=window.workApp.work;await work.refresh();
      return {task:work.snapshot.tasks.find(task=>task.id===id),projects:work.projects};
    },original.id);
    assert.equal(readback.task.workdir,original.workdir);
    assert.equal(readback.task.status,'running');
    assert.deepEqual(readback.projects.map(project=>project.id),[existing.id]);

    await reopened.setViewportSize({width:1440,height:850});
    await reopened.emulateMedia({reducedMotion:'reduce'});
    await reopened.getByRole('button',{name:'事项',exact:true}).click();
    const split=reopened.locator('#toggle-split-chat');
    if (await split.getAttribute('aria-expanded')==='true') await split.click();
    const createMenu=reopened.getByRole('button',{name:'新建事项',exact:true});
    const menu=reopened.getByRole('dialog',{name:'新建事项',exact:true});
    const choice=id=>menu.locator('[role="option"][data-value="'+id+'"]');
    const composerProject=reopened.getByRole('combobox',{name:'会话项目'});
    const composerAgent=reopened.getByRole('combobox',{name:'执行器',exact:true});
    await reopened.getByRole('navigation',{name:'项目列表'}).getByRole('button',{name:existing.name,exact:true}).click();
    await createMenu.click();
    await menu.getByText(existing.name,{exact:true}).waitFor();
    await reopened.screenshot({animations:'disabled',path:path.join(output,'agent-chat-project.png')});
    await menu.getByRole('button',{name:'新建目标'}).click();
    const goalEditor=reopened.getByRole('dialog',{name:'新建目标'});
    await goalEditor.getByLabel('目标名称',{exact:true}).fill('筹备本周活动');
    await goalEditor.getByRole('button',{name:'创建目标',exact:true}).click();
    await goalEditor.waitFor({state:'hidden'});
    await reopened.locator('#view-title').filter({hasText:'筹备本周活动'}).waitFor();
    await reopened.getByRole('navigation',{name:'项目列表'}).getByRole('button',{name:existing.name,exact:true}).click();
    await reopened.getByRole('button',{name:'收起事项侧栏'}).click();
    await createMenu.click();
    await menu.locator('button:first-child:focus').waitFor();
    for (let i=0;i<3;i++) await reopened.keyboard.press('Tab');
    await menu.locator('[role="listbox"]:focus').waitFor();
    await reopened.keyboard.press('ArrowDown');
    await choice('codex').and(menu.locator('[data-active]')).waitFor();
    await reopened.keyboard.press('Enter');
    assert.equal(await composerProject.inputValue(),existing.id);
    assert.equal(await composerAgent.inputValue(),'codex');
    await reopened.getByRole('heading',{name:'与 Codex 对话'}).waitFor();
    await reopened.locator('#work-message:focus').waitFor();
    await reopened.getByRole('button',{name:'展开事项侧栏'}).click();
    await reopened.screenshot({animations:'disabled',path:path.join(output,'agent-chat-compose.png')});
    await reopened.locator('#work-message').fill('只在当前项目的 Codex 保留');
    await createMenu.click();
    await choice('deepseek').click();
    assert.equal(await reopened.locator('#work-message').textContent(),'');
    await createMenu.click();
    await choice('codex').getByText('草稿').waitFor();
    await choice('codex').click();
    assert.equal(await reopened.locator('#work-message').innerText(),'只在当前项目的 Codex 保留');
    await composerProject.selectOption('');
    assert.equal(await reopened.locator('#work-message').textContent(),'');
    await app.evaluate(()=>globalThis.setWorkTestReadiness({codex:{available:false},deepseek:{canExecute:false}}));
    await reopened.evaluate(()=>window.workApp.work.refresh());
    await reopened.setViewportSize({width:420,height:720});
    await reopened.getByRole('button',{name:'展开事项侧栏'}).click();
    await createMenu.click();
    await choice('internal').waitFor();
    assert.deepEqual(await menu.getByRole('option').evaluateAll(rows=>rows.map(row=>row.dataset.value)),['internal']);
    await reopened.screenshot({animations:'disabled',path:path.join(output,'agent-chat-narrow.png')});
    await reopened.keyboard.press('Escape');
    await menu.waitFor({state:'hidden'});
    await app.evaluate(()=>globalThis.setWorkTestReadiness({}));
    await reopened.evaluate(()=>window.workApp.work.refresh());
    const paths=[original.workdir];
    for (const [executor,resource] of [['internal','beings://desktop/api/subagent/tasks'],['codex','beings://codex/thread/start'],['deepseek','beings://deepseek/api/workspace/create']]) {
      await createMenu.click();
      await choice(executor).click();
      assert.equal(await composerProject.inputValue(),'');
      assert.equal(await composerAgent.inputValue(),executor);
      if (executor==='internal') {
        await reopened.getByRole('button',{name:'展开事项侧栏'}).waitFor();
        await reopened.setViewportSize({width:1440,height:850});
      }
      await reopened.locator('#work-message').fill('独立会话 '+executor);
      const requested=reopened.waitForResponse(r=>r.url()===resource&&r.request().method()==='POST');
      await reopened.getByRole('button',{name:'发送',exact:true}).click();
      const response=await requested;
      assert(response.ok(),await response.text());
      const body=response.request().postDataJSON();
      if (executor==='internal') {
        const upstream=received.filter(row=>row.path==='/api/subagent/tasks').map(row=>JSON.parse(row.body)).at(-1);
        assert.deepEqual(body,upstream);
        paths.push(body.workdir);
      } else paths.push(executor==='codex'?body.cwd:body.payload.args.request.path);
      await reopened.waitForFunction(()=>!window.workApp.work.creating && !window.workApp.work.sending);
    }
    assert.equal(new Set(paths).size,4);
    assert(paths.every(folder=>path.dirname(folder)===path.dirname(original.workdir)));
    console.log('PASS Work uses the Portal default across restart and all three executors');
    const projects=await reopened.evaluate(()=>window.workApp.work.projects.map(project=>project.id));
    assert.deepEqual(projects,[existing.id]);
    const projectAdd=reopened.getByRole('button',{name:'在项目中新建任务',exact:true});
    const projectMenu=reopened.getByRole('dialog',{name:'在项目中新建任务',exact:true});
    assert.equal(await projectAdd.count(),0);
    const projectChat=async(project,title)=>{
      await projectAdd.click();
      await projectMenu.getByText(project.name,{exact:true}).waitFor();
      await projectMenu.getByRole('option',{name:'内置 Subagent'}).click();
      assert.equal(await composerProject.inputValue(),project.id);
      await reopened.locator('#work-message').fill(title);
      const request=reopened.waitForResponse(r=>r.url()==='beings://desktop/api/subagent/tasks'&&r.request().method()==='POST');
      await reopened.getByRole('button',{name:'发送',exact:true}).click();
      const response=await request;
      assert(response.ok(),await response.text());
      const {task_id}=await response.json();
      await reopened.waitForFunction(id=>window.workApp.work.selectedId===id&&!window.workApp.work.sending,task_id);
      await reopened.getByRole('navigation',{name:'项目列表'}).getByRole('button',{name:project.name,exact:true}).click();
      await reopened.locator('[data-work-item="'+task_id+'"]').waitFor();
      return task_id;
    };
    await reopened.getByRole('navigation',{name:'项目列表'}).getByRole('button',{name:existing.name,exact:true}).click();
    const tabs=reopened.getByRole('tablist',{name:'项目视图'});
    for (const name of ['概览','执行','成果','任务']) {
      await tabs.getByRole('tab',{name,exact:true}).click();
      await projectAdd.waitFor();
    }
    await reopened.setViewportSize({width:420,height:720});
    await projectAdd.click();
    await projectMenu.getByText(existing.name,{exact:true}).waitFor();
    await reopened.screenshot({animations:'disabled',path:path.join(output,'project-create-narrow.png')});
    await reopened.keyboard.press('Escape');
    await projectMenu.waitFor({state:'hidden'});
    await reopened.setViewportSize({width:1440,height:850});
    await projectAdd.click();
    await projectMenu.getByRole('button',{name:'让 Being 创建任务',exact:true}).waitFor();
    assert.equal(await projectMenu.getByRole('button',{name:/新建项目|新建目标/}).count(),0);
    await projectMenu.locator('button:first-child:focus').waitFor();
    await reopened.keyboard.press('Enter');
    const taskEditor=reopened.getByRole('dialog',{name:'新建任务',exact:true});
    await taskEditor.getByRole('button',{name:'项目',exact:true}).getByText(existing.name,{exact:true}).waitFor();
    await taskEditor.getByLabel('标题',{exact:true}).fill('整理本周反馈');
    const directoryHint=taskEditor.locator('[data-task-directory]');
    assert.equal(await directoryHint.isVisible(), false);
    await taskEditor.locator('summary').first().click();
    await directoryHint.waitFor();
    assert.equal(await directoryHint.locator('bdi').isVisible(),false);
    await directoryHint.locator('summary').click();
    assert((await directoryHint.innerText()).includes(projectDirectory));
    await taskEditor.getByRole('combobox',{name:'工作区',exact:true}).selectOption('managed');
    assert.equal(await directoryHint.locator('bdi').isVisible(),false);
    await directoryHint.locator('summary').click();
    assert((await directoryHint.innerText()).includes(path.join(workspace,'Work')));
    await directoryHint.locator('summary').click();
    await directoryHint.scrollIntoViewIfNeeded();
    await taskEditor.screenshot({path:path.join(output,'managed-task-directory.png'),animations:'disabled'});
    const savingTask=reopened.waitForResponse(r=>r.url().endsWith('/api/work/items')&&r.request().method()==='POST');
    await taskEditor.getByRole('button',{name:'创建任务',exact:true}).click();
    const manual=await (await savingTask).json();
    assert.equal(manual.projectId,existing.id);
    assert.equal(manual.useWorkDirectory,true);
    await taskEditor.waitFor({state:'hidden'});
    await reopened.getByRole('navigation',{name:'项目列表'}).getByRole('button',{name:existing.name,exact:true}).click();
    await reopened.locator('[data-work-item="'+manual.id+'"]').waitFor();
    await projectAdd.click();
    await projectMenu.getByText('草稿',{exact:true}).waitFor();
    await reopened.screenshot({animations:'disabled',path:path.join(output,'project-create-menu.png')});
    await projectMenu.getByRole('option',{name:/Codex/}).click();
    assert.equal(await composerProject.inputValue(),existing.id);
    assert.equal(await composerAgent.inputValue(),'codex');
    assert.equal(await reopened.locator('#work-message').innerText(),'只在当前项目的 Codex 保留');
    await reopened.locator('#work-message').fill('检查项目中的待处理反馈');
    const creatingThread=reopened.waitForResponse('beings://codex/thread/start');
    await reopened.getByRole('button',{name:'发送',exact:true}).click();
    const thread=await creatingThread;
    assert(thread.ok(),await thread.text());
    assert.equal(thread.request().postDataJSON().cwd,projectDirectory);
    const codexId='agent_codex_'+(await thread.json()).thread.id;
    await reopened.waitForFunction(id=>window.workApp.work.selectedId===id&&!window.workApp.work.sending,codexId);
    await reopened.getByRole('navigation',{name:'项目列表'}).getByRole('button',{name:existing.name,exact:true}).click();
    await reopened.locator('[data-work-item="'+codexId+'"]').waitFor();
    const linkedChat=await projectChat(existing,'在已有目录中对话');
    assert.equal(tasks.find(task=>task.id===linkedChat).workdir,projectDirectory);
    const tree=reopened.getByRole('navigation',{name:'项目列表'});
    const disclosure=tree.getByRole('button',{name:'「'+existing.name+'」的执行会话',exact:true});
    const sessionRow=tree.locator('[data-work-tree-session="'+codexId+'"]');
    const displayButton=reopened.getByRole('button',{name:'项目显示设置',exact:true});
    const displayPopup=reopened.getByRole('dialog',{name:'项目显示设置',exact:true});
    const projectIcon=tree.getByRole('button',{name:existing.name,exact:true}).locator('[data-work-icon="project"]');
    const showSessions=displayPopup.getByRole('switch',{name:'执行会话',exact:true});
    assert.equal(await disclosure.count(),0);
    await projectIcon.waitFor();
    await reopened.mouse.click(790,550);
    await reopened.screenshot({animations:'disabled',path:path.join(output,'project-list-minimal.png')});
    await displayButton.press('Enter');
    assert.equal(await showSessions.isChecked(),false);
    assert.equal(await displayPopup.getByRole('switch').count(),1);
    await showSessions.check();
    assert.equal(await displayPopup.getByRole('switch').count(),4);
    await displayPopup.getByRole('switch',{name:'会话时间'}).uncheck();
    await reopened.screenshot({animations:'disabled',path:path.join(output,'project-display-settings.png')});
    await reopened.keyboard.press('Escape');
    await displayPopup.waitFor({state:'hidden'});
    assert.equal(await disclosure.getAttribute('aria-expanded'),'false');
    assert.equal(await sessionRow.count(),0);
    await reopened.screenshot({animations:'disabled',path:path.join(output,'sidebar-sessions-collapsed.png')});
    await disclosure.press('Enter');
    await sessionRow.waitFor();
    assert.equal(await sessionRow.locator('time').count(),0);
    const projectToggle=reopened.getByRole('heading',{name:'项目',exact:true}).getByRole('button');
    await projectToggle.hover();
    await reopened.screenshot({animations:'disabled',path:path.join(output,'project-heading-hover.png')});
    await projectToggle.click();
    await tree.waitFor({state:'hidden'});
    assert.equal(await projectToggle.getAttribute('aria-expanded'),'false');
    await reopened.mouse.move(790,450);
    await reopened.screenshot({animations:'disabled',path:path.join(output,'project-list-collapsed.png')});
    await projectToggle.press('Enter');
    await sessionRow.waitFor();
    const codexGlyph=sessionRow.getByRole('img',{name:'Codex',exact:true}).locator('svg');
    await codexGlyph.waitFor();
    const glyphColor=()=>codexGlyph.locator('path').evaluate(el=>getComputedStyle(el).fill);
    const lightColor=await glyphColor();
    assert.equal(lightColor,await codexGlyph.evaluate(el=>getComputedStyle(el).color));
    assert.equal((await codexGlyph.boundingBox()).width,14);
    await tree.screenshot({animations:'disabled',path:path.join(output,'codex-mark-light.png')});
    await reopened.evaluate(()=>window.workApp.setTheme('dark'));
    await reopened.locator('html[data-theme="dark"]').waitFor({state:'attached'});
    assert.notEqual(await glyphColor(),lightColor);
    await tree.screenshot({animations:'disabled',path:path.join(output,'codex-mark-dark.png')});
    await reopened.evaluate(()=>window.workApp.setTheme('light'));
    await reopened.locator('html[data-theme="light"]').waitFor({state:'attached'});
    await projectToggle.hover();
    await displayButton.click();
    await showSessions.uncheck();
    await disclosure.waitFor({state:'hidden'});
    assert.equal(await sessionRow.count(),0);
    await showSessions.check();
    await sessionRow.waitFor();
    assert.equal(await sessionRow.locator('time').count(),0);
    await displayPopup.getByRole('switch',{name:'会话时间'}).check();
    await sessionRow.locator('time').waitFor();
    const modelLabel=tree.getByText('gpt-5.4-mini',{exact:true});
    await modelLabel.waitFor();
    await displayPopup.getByRole('switch',{name:'模型',exact:true}).uncheck();
    assert.equal(await modelLabel.count(),0);
    await displayPopup.getByRole('switch',{name:'模型',exact:true}).check();
    await reopened.keyboard.press('Escape');
    assert.equal(await disclosure.getAttribute('aria-expanded'),'true');
    assert.deepEqual(await tree.locator('[data-work-tree-session]').evaluateAll(rows=>rows.map(row=>row.dataset.workTreeSession)),[linkedChat,codexId,'sub_report']);
    const calls=[];
    reopened.on('request',r=>{
      if (r.method()==='POST' && r.url().startsWith('beings://codex/')) calls.push(r);
    });
    await app.evaluate(()=>globalThis.setWorkTestReadiness({codex:{canExecute:false}}));
    await reopened.evaluate(()=>window.workApp.work.refresh());
    await sessionRow.press('Shift+F10');
    await reopened.getByRole('menuitem',{name:'打开执行记录',exact:true}).waitFor();
    assert.equal(await reopened.getByRole('menuitem',{name:'继续与 Codex 对话',exact:true}).count(),0);
    await reopened.keyboard.press('Escape');
    await app.evaluate(()=>globalThis.setWorkTestReadiness({}));
    await reopened.evaluate(()=>window.workApp.work.refresh());
    await sessionRow.click({button:'right'});
    const resume=reopened.getByRole('menu',{name:'会话操作'}).getByRole('menuitem',{name:'继续与 Codex 对话',exact:true});
    await resume.waitFor();
    await reopened.screenshot({animations:'disabled',path:path.join(output,'sidebar-sessions-menu.png')});
    await resume.click();
    await reopened.locator('#work-message:focus').waitFor();
    await reopened.getByText('已核对项目中的待处理反馈。',{exact:true}).waitFor();
    assert.equal(await sessionRow.getAttribute('aria-current'),'true');
    assert.equal(await reopened.evaluate(()=>window.workApp.work.selectedId),codexId);
    assert.deepEqual(calls.filter(r=>/thread\/(start|resume)|turn\/start/.test(r.url())),[]);
    await reopened.locator('#work-message').fill('在原会话继续核对');
    await tree.locator('[data-work-tree-session="'+linkedChat+'"]').click();
    await reopened.waitForFunction(id=>window.workApp.work.selectedId===id,linkedChat);
    await sessionRow.click({button:'right'});
    await resume.click();
    await reopened.locator('#work-message:focus').waitFor();
    assert.equal(await reopened.locator('#work-message').innerText(),'在原会话继续核对');
    await reopened.screenshot({animations:'disabled',path:path.join(output,'sidebar-sessions-resumed.png')});
    const followed=reopened.waitForResponse('beings://codex/turn/start');
    await reopened.getByRole('button',{name:'发送',exact:true}).click();
    const follow=await followed;
    assert(follow.ok(),await follow.text());
    await reopened.waitForFunction(()=>!window.workApp.work.sending);
    assert.equal(calls.filter(r=>r.url().endsWith('/thread/start')).length,0);
    assert.equal(calls.find(r=>r.url().endsWith('/thread/resume')).postDataJSON().threadId,'project-chat');
    assert.equal(follow.request().postDataJSON().threadId,'project-chat');
    await reopened.getByText('已继续核对。',{exact:true}).first().waitFor();
    await reopened.setViewportSize({width:420,height:720});
    await reopened.getByRole('button',{name:'展开事项侧栏'}).click();
    await sessionRow.waitFor();
    assert(await tree.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await reopened.screenshot({animations:'disabled',path:path.join(output,'sidebar-sessions-narrow.png')});
    await projectToggle.hover();
    await displayButton.click();
    await displayPopup.waitFor();
    assert(await displayPopup.evaluate(el=>el.getBoundingClientRect().right<=window.innerWidth));
    await reopened.keyboard.press('Escape');
    await displayPopup.waitFor({state:'hidden'});
    await reopened.setViewportSize({width:1440,height:850});
    await disclosure.click();
    await sessionRow.waitFor({state:'hidden'});
    await disclosure.click();
    await tree.getByRole('button',{name:existing.name,exact:true}).click();
    await createMenu.click();
    await menu.getByRole('button',{name:'新建项目'}).click();
    const newProject=reopened.getByRole('dialog',{name:'新建项目'});
    await newProject.getByLabel('项目名称').fill('活动准备');
    const saved=reopened.waitForResponse(r=>r.url().endsWith('/api/subagent/projects')&&r.request().method()==='POST');
    await newProject.getByRole('button',{name:'创建项目'}).click();
    const named=await (await saved).json();
    await newProject.waitFor({state:'hidden'});
    const namedChat=await projectChat(named,'准备本周活动');
    await app.close();
    app=await launchDesktop(launchOptions);
    const restored=await app.firstWindow();
    await waitForWork(restored);
    const owners=await restored.evaluate(async ids=>{
      const work=window.workApp.work;
      await work.refresh();
      return ids.map(id=>work.snapshot.tasks.find(task=>task.id===id)?.projectId);
    },[linkedChat,namedChat]);
    assert.deepEqual(owners,[existing.id,named.id]);
    const blockers = await restored.evaluate(()=>window.workApp.work.workRequest('blockers'));
    assert.ok(!blockers.some(row=>row.taskId===codexId));
    await restored.getByRole('button',{name:'事项',exact:true}).click();
    if (await restored.locator('#toggle-split-chat').getAttribute('aria-expanded')==='true') await restored.locator('#toggle-split-chat').click();
    await restored.locator('[data-work-tree-session="'+linkedChat+'"]').waitFor();
    await restored.locator('[data-work-tree-session="'+namedChat+'"]').waitFor();
    assert.equal(await restored.getByRole('button',{name:'「'+named.name+'」的执行会话',exact:true}).count(),0);
    await restored.setViewportSize({width:1160,height:628});
    await restored.locator('[data-work-tree-session="'+namedChat+'"]').click();
    await restored.waitForFunction(id=>window.workApp.work.selectedId===id,namedChat);
    await restored.locator('[data-work-tree-session="'+linkedChat+'"]').click();
    await restored.waitForFunction(id=>window.workApp.work.selectedId===id,linkedChat);
    const restoredProjects=restored.getByRole('complementary',{name:'事项导航'}).getByRole('region',{name:'项目',exact:true});
    await restoredProjects.getByRole('heading',{name:'项目',exact:true}).hover();
    await restoredProjects.screenshot({animations:'disabled',path:path.join(output,'project-sessions-compact.png')});
    const sortableTree=restoredProjects.getByRole('navigation',{name:'项目列表'});
    const projectIds=()=>sortableTree.locator('[data-work-tree-project]').evaluateAll(rows=>rows.map(row=>row.dataset.workTreeProject));
    const projectFrom=await sortableTree.getByRole('button',{name:existing.name,exact:true}).boundingBox();
    const projectTo=await sortableTree.getByRole('button',{name:named.name,exact:true}).boundingBox();
    await restored.mouse.move(projectFrom.x+42,projectFrom.y+15);
    await restored.mouse.down();
    await restored.mouse.move(projectTo.x+42,projectTo.y+16,{steps:20});
    await sortableTree.locator('[data-reordering]').waitFor();
    await restoredProjects.locator('[inert] [data-work-tree-session="'+linkedChat+'"]').waitFor();
    await restoredProjects.screenshot({animations:'disabled',path:path.join(output,'project-group-drag.png')});
    await restored.mouse.up();
    assert.deepEqual(await projectIds(),['unassigned',named.id,existing.id]);
    assert.equal(await sortableTree.locator('[data-work-tree-session="'+linkedChat+'"]').getAttribute('aria-current'),'true');
    console.log('PASS Project group dragging, sidebar expansion, draft retention, explicit Codex continuation and restored project state');
    console.log('PASS Electron unified create menu, project chats across restart, independent sessions and native Network paths (executor fixtures)');
    break workTest;
  }
  if (workFallback) {
    const { project } = await callWork('cli project add --input', { directory: projectDirectory });
    const { project: named } = await callWork('cli project add --input', { name: '待关联目录' });
    const newDirectory = path.join(root, '另一个项目目录');
    const { project: attached } = await callWork('cli project attach-directory --input', {
      project_id: named.id, directory: newDirectory, create_directory: true,
    });
    assert.equal(attached.directory, await realpath(newDirectory));
    await app.evaluate(() => { globalThis.cancelWorkProjectPicker = true; globalThis.fixtureWorkPermission = 'supervised'; });
    const approval = page.locator('dialog#tool-approval-dialog');
    const pickProject = callWork('cli project add');
    await approval.getByRole('heading', { name: '允许添加这个项目吗？', exact: true }).waitFor();
    await approval.getByRole('button', { name: '允许这一次', exact: true }).click();
    assert.deepEqual(await pickProject, { cancelled: true });
    const rejectedDirectory = path.join(projectDirectory, '拒绝后的目录');
    const pending = callWork('cli project add --input', { directory: rejectedDirectory, create_directory: true });
    await approval.getByText(rejectedDirectory, { exact: true }).waitFor();
    const approvedDirectory = path.join(root, '另一待审批项目');
    const queued = callWork('cli project add --input', { directory: approvedDirectory, create_directory: true });
    await approval.getByRole('button', { name: '拒绝', exact: true }).click();
    assert.deepEqual(await pending, { cancelled: true });
    await approval.getByText(approvedDirectory, { exact: true }).waitFor();
    await approval.getByRole('button', { name: '允许这一次', exact: true }).click();
    assert.equal((await queued).project.directory, await realpath(approvedDirectory));
    await assert.rejects(realpath(rejectedDirectory), { code: 'ENOENT' });
    await app.evaluate(() => { globalThis.fixtureWorkPermission = 'full-access'; });

    const { id } = await callWork('create', { title: '备用派发回执验收 force-failure', projectId: project.id, executor: 'internal' });
    const { actions } = await callWork('cli run --help');
    for (const operation of ['run.start', 'run.parallel']) {
      const help = actions.find(action => action.operation === operation);
      if (operation === 'run.start') assert.ok(help.fields.split(', ').includes('scene_id?'));
      else assert.match(help.fields, /scene_id（Portal 未传时必填）/);
      assert.match(help.scene, /在命令的 JSON 参数中填写当前客户端对话上下文里的 scene_id/);
      assert.equal(help.toolExample.input.scene_id, '<当前场景 ID>');
    }
    await assert.rejects(callWork('cli run start --input', { item_id: id }, null), /请在 scene_id 中提供当前客户端对话的场景 ID/);
    const itemURL = `beings://desktop/api/work/items/${id}`;
    const dispatch = { scene_id: 'scene-main', request_id: 'fallback-retry', fallback_executor: 'codex' };
    const statusURL = `${itemURL}/dispatch?request_id=${dispatch.request_id}`;
    const observations = [];
    const request = async (method, url, fields) => {
      const responseEvent = page.waitForResponse(r => r.url() === url && r.request().method() === method);
      const raw = await page.evaluate(async ({ method, url, fields }) => {
        const response = await fetch(url, { method, headers: { 'X-Being-Endpoint': 'fixture-being',
          ...(fields && { 'Content-Type': 'application/json' }) }, body: fields && JSON.stringify(fields) });
        return { status: response.status, contentType: response.headers.get('Content-Type'), body: await response.text() };
      }, { method, url, fields });
      const response = await responseEvent;
      assert.equal(response.status(), raw.status);
      assert.equal(response.headers()['content-type'], raw.contentType);
      assert.match(raw.contentType, /^application\/json\b/);
      assert.deepEqual(response.request().postDataJSON() ?? undefined, fields);
      observations.push({ method, url, request: fields, ...raw });
      return { status: raw.status, body: JSON.parse(raw.body) };
    };
    const goalsURL = 'beings://desktop/api/work/goals';
    const goalFields = { request_id: 'goal-replay', title: '开工回执', outcome: '核对开工', status: 'active', acceptanceCriteria: [] };
    const createdGoal = await request('POST', goalsURL, goalFields);
    const repeatedGoal = await request('POST', goalsURL, goalFields);
    assert.equal(createdGoal.status, 201);
    assert.equal(repeatedGoal.body.id, createdGoal.body.id);
    const conflict = await request('POST', goalsURL, { ...goalFields, title: '另一目标' });
    assert.equal(conflict.status, 409);
    assert.match(conflict.body.error, /不同的创建参数/);
    const pendingFallback = await request('POST', itemURL + '/runs', dispatch);
    assert.deepEqual(pendingFallback, { status: 202, body: { work_id: id, request_id: dispatch.request_id,
      status: 'starting', fallback_executor: 'codex', error: 'raw upstream rate limit' } });
    let failed = await request('GET', statusURL);
    for (let attempts = 0; failed.body.status !== 'failed' && attempts < 40; attempts++) {
      await new Promise(resolve => setTimeout(resolve, 250));
      failed = await request('GET', statusURL);
    }
    assert.equal(failed.status, 200);
    assert.equal(failed.body.status, 'failed');
    assert.equal(failed.body.executor, 'codex');
    assert.equal(failed.body.error, '备用执行器额度不足');
    const attention = await request('GET', 'beings://desktop/api/work/attention');
    assert.deepEqual(attention.body.filter(row => row.id === id).map(row => [row.stage, row.reason]), [['todo', failed.body.error]]);
    const updated = await request('PATCH', itemURL, { title: '已恢复的主执行器', expectedVersion: 1 });
    assert.equal(updated.status, 200);
    const retried = await request('POST', itemURL + '/runs', dispatch);
    assert.deepEqual(retried, { status: 200, body: { task_id: 'sub_new', status: 'running' } });
    for (const url of [statusURL, itemURL + '/dispatch']) {
      const result = await request('GET', url);
      assert.equal(result.status, 200);
      assert.equal(result.body.request_id, dispatch.request_id);
      assert.equal(result.body.status, 'started');
      assert.equal(result.body.task_id, 'sub_new');
      assert.equal(result.body.error, undefined);
    }
    const repeated = await request('POST', itemURL + '/runs', dispatch);
    assert.equal(repeated.status, 200);
    assert.equal(repeated.body.task_id, retried.body.task_id);
    const fromBeing = await callWork('cli run start --input', { item_id: id, ...dispatch }, null);
    assert.equal(fromBeing.task_id, retried.body.task_id);
    assert.equal(received.filter(row => row.path === '/api/subagent/tasks' && row.method === 'POST').length, 2);
    await app.evaluate(() => globalThis.setWorkTestReadiness({ codex: { available: false, message: '执行器连接中断' } }));
    const agents = await callWork('cli run executors');
    assert.equal(agents.find(agent => agent.id === 'codex').available, false);
    assert.equal(agents.find(agent => agent.id === 'deepseek').available, true);
    const disconnected = await callWork('create', { title: '断连后自动派发', projectId: project.id, executor: 'codex' });
    const disconnectedURL = `beings://desktop/api/work/items/${disconnected.id}`;
    const pendingSwitch = await request('POST', disconnectedURL + '/runs', { scene_id: 'scene-main', request_id: 'switch-on-disconnect', fallback_executor: 'deepseek' });
    assert.equal(pendingSwitch.status, 202);
    assert.equal(pendingSwitch.body.fallback_executor, 'deepseek');
    assert.equal(pendingSwitch.body.error, '执行器连接中断');
    const switchedURL = disconnectedURL + '/dispatch?request_id=switch-on-disconnect';
    let switched = await request('GET', switchedURL);
    for (let attempts = 0; switched.body.status === 'starting' && attempts < 40; attempts++) {
      await new Promise(resolve => setTimeout(resolve, 250));
      switched = await request('GET', switchedURL);
    }
    assert.equal(switched.status, 200);
    assert.equal(switched.body.status, 'started');
    assert.equal(switched.body.executor, 'deepseek');
    assert.equal(switched.body.task_id, 'agent_deepseek_fallback-success');
    assert.deepEqual((await request('GET', disconnectedURL)).body.runIds, [switched.body.task_id]);
    assert.deepEqual(errors, []);
    await writeFile(path.join(output, 'work-fallback-network.json'), JSON.stringify(observations, null, 2) + '\n');
    console.log('PASS: project directory creation and cancellation, fallback receipt and idempotent retry over beings protocol.');
    break workTest;
  }
  if (workTakeover) {
    const {runWorkPluginTakeover} = await import('../support/work-plugin-takeover.mjs');
    await runWorkPluginTakeover({page, bookModel, callWork, tasks, details, network, output, projectDirectory});
    assert.deepEqual(errors, []);
    break workTest;
  }
  if (workPluginJourney) {
    const { runWorkPluginJourney } = await import('../support/work-plugin-journey.mjs');
    await runWorkPluginJourney({ page, callWork, tasks, details, received, network, output, projectDirectory });
    assert.deepEqual(errors, []);
    break workTest;
  }
  if (workPlugin) {
    await page.setViewportSize({width:1024,height:656});
    const goal = await confirmedWork('create-goal', {title:'社区资料整理',outcome:'发布可浏览的资料目录',acceptanceCriteria:['目录可离线打开'],status:'active'});
    const {project} = await confirmedWork('add-project', {name:'社区资料',goal_id:goal.id});
    const pending = await confirmedWork('create', {title:'选定目录版式',projectId:project.id});
    await confirmedWork('create', {title:'整理原始材料',projectId:project.id,stage:'done'});
    await confirmedWork('create', {title:'已取消的项目任务',projectId:project.id,stage:'cancelled'});
    await confirmedWork('create', {title:'已完成的子任务',projectId:project.id,parentId:pending.id,stage:'done'});
    await confirmedWork('ask', {item_id:pending.id,prompt:'选择目录版式',options:['列表','网格']});
    const resultId = 'sub_plugin_result';
    const now = Date.now();
    tasks.push({id:resultId,sceneId:'scene-main',status:'done',brief:'生成目录提纲',createdAt:now,endedAt:now});
    details[resultId] = {taskId:resultId,steps:[{kind:'message',at:now,output:'已生成提纲。'}]};

    const nativeNav = page.getByRole('complementary',{name:'事项导航',exact:true});
    const openNativeView = async name => {
      if (!await nativeNav.isVisible()) await page.getByRole('button',{name:'展开事项侧栏',exact:true}).click();
      await nativeNav.getByRole('button',{name,exact:true}).click();
    };
    const nativeGoals = page.getByRole('region',{name:'目标列表',exact:true});
    await nativeGoals.getByRole('button',{name:'社区资料整理',exact:true}).waitFor();
    if (!await nativeNav.isVisible()) await page.getByRole('button',{name:'展开事项侧栏',exact:true}).click();
    const pendingEntry = nativeNav.getByRole('button',{name:'待你处理',exact:true});
    assert.equal(await pendingEntry.getAttribute('aria-description'),'1 项待处理');
    const goalStatus = nativeGoals.getByRole('button',{name:'修改「社区资料整理」状态',exact:true});
    const goalProgressLabel = '1 / 2 项已完成 · 1 项已取消';
    assert.equal(await goalStatus.getAttribute('aria-description'),'未完成 · ' + goalProgressLabel);
    assert.equal(await goalStatus.locator('circle[pathLength]').getAttribute('stroke-dashoffset'),'0.5');
    await openNativeView('全部任务');
    const nativeTasks = page.getByRole('region',{name:'任务列表',exact:true});
    const display = page.getByRole('dialog',{name:'显示设置',exact:true});
    await page.getByRole('button',{name:'页面工具',exact:true}).click();
    await page.getByRole('button',{name:'显示',exact:true}).click();
    await display.getByRole('switch',{name:'已完成任务',exact:true}).check();
    await display.getByRole('switch',{name:'已取消任务',exact:true}).check();
    await page.keyboard.press('Escape');
    await nativeTasks.locator(`[data-work-item="${resultId}"]`).waitFor();
    const nativeTaskIds = await nativeTasks.locator('[data-work-item]').evaluateAll(nodes=>nodes.map(node=>node.dataset.workItem));
    await openNativeView('待你处理');
    const nativeAttention = page.getByRole('region',{name:'待我处理的任务',exact:true});
    const drawerClosed = !await nativeNav.isVisible();
    if (drawerClosed) await page.getByRole('button',{name:'展开事项侧栏',exact:true}).click();
    assert.equal(await pendingEntry.getAttribute('aria-current'),'page');
    if (drawerClosed) {
      await page.keyboard.press('Escape');
      await nativeNav.waitFor({state:'hidden'});
    }
    assert.equal(await nativeAttention.getByRole('radio',{name:'全部',exact:true}).getAttribute('aria-checked'),'true');
    await nativeAttention.getByText('选择目录版式',{exact:true}).first().waitFor();
    const nativeAttentionIds = await nativeAttention.locator('[data-work-item]').evaluateAll(nodes=>nodes.map(node=>node.dataset.workItem));
    await openNativeView('成果');
    const nativeResult = page.getByRole('button',{name:'生成目录提纲',exact:true});
    await nativeResult.waitFor();

    const messages = [];
    const pendingBodies = [];
    const collectOverview = response => {
      if (!response.url().includes('?view=overview')) return;
      pendingBodies.push(response.json().then(body=>({
        path:new URL(response.url()).pathname,status:response.status(),type:response.headers()['content-type']?.split(';')[0],body,
      }), error=>({error})));
    };
    page.on('response', collectOverview);
    await page.evaluate(async()=>{
      await window.workApp.plugins.refresh();
      window.workApp.plugins.open('test.board','main');
    });
    const plugin = page.frameLocator('iframe.plugin-frame');
    const frame = plugin.locator('input');
    const overview = await frame.evaluate(async () => {
      const { work } = grove;
      const [goals, projects, items, attention, results] = await Promise.all([
        work.goals.list(), work.projects.list(), work.items.list(), work.attention.list(), work.results.list(),
      ]);
      return { goals, projects, items, attention, results };
    });
    const progress = overview.goals.find(row => row.id === goal.id).progress;
    assert.deepEqual([progress.completed, progress.denominator, progress.cancelled], [1, 2, 1]);
    assert.deepEqual(overview.projects.find(row => row.id === project.id).progress, progress);
    assert.deepEqual(overview.items.map(row => row.id).sort(), nativeTaskIds.sort());
    assert.deepEqual(overview.attention.map(row => row.id), nativeAttentionIds);
    assert.equal(overview.attention.find(row => row.id === pending.id).questions[0].prompt, '选择目录版式');
    assert.equal(overview.results.unread, 1);
    assert.equal(overview.results.entries.find(row => row.id === resultId).summary, '已生成提纲。');
    await nativeResult.waitFor({state:'hidden'});
    page.off('response', collectOverview);
    for (const entry of await Promise.all(pendingBodies)) {
      if (entry.error) throw entry.error;
      messages.push(entry);
    }
    const overviewPaths = ['/api/subagent/projects', ...['attention','goals','items','results'].map(name=>'/api/work/'+name)].sort();
    assert.deepEqual([...new Set(messages.map(row=>row.path))].sort(),overviewPaths);
    assert(messages.every(row=>row.status===200 && row.type==='application/json'));
    assert.deepEqual([...new Set(network.filter(row=>row.url.includes('?view=overview')).map(row=>new URL(row.url).pathname))].sort(),
      overviewPaths);
    assert(messages.some(row=>row.path.endsWith('/results') && row.body.entries.some(result=>result.id===resultId && result.summary==='已生成提纲。')));
    assert.equal(await plugin.locator('body').evaluate(()=>typeof window.beings),'undefined');
    await frame.evaluate(async () => {
      grove.onUnload(await grove.work.onChange(() => document.body.dataset.changed = 'true'));
    });
    await confirmedWork('update-goal',{goal_id:goal.id,title:'社区资料整理新版'});
    await plugin.locator('body[data-changed]').waitFor();
    const updated = await frame.evaluate(() => grove.work.goals.list());
    assert.equal(updated.find(row => row.id === goal.id).title, '社区资料整理新版');
    await confirmedWork('mark-read',{id:resultId});
    const results = await frame.evaluate(() => grove.work.results.list());
    assert.equal(results.entries.find(row => row.id === resultId).read, true);
    await frame.evaluate((_, goalId) => grove.work.items.create({ title: '插件目标任务', goalIds: [goalId] }), goal.id);
    const direct = (await confirmedWork('goal ' + goal.id)).tasks.find(row=>row.title==='插件目标任务');
    assert.equal(direct.projectId,'');
    assert.deepEqual(direct.goalIds,[goal.id]);
    const linked = await frame.evaluate(async (_, { id, goalId }) => {
      const { items, goals } = grove.work;
      await items.linkGoal(id, { goalId, add: true });
      const task = await items.get(id);
      const goal = (await goals.list()).find(row => row.id === goalId);
      await items.linkGoal(id, { goalId, add: false });
      return { task, goal };
    }, { id: pending.id, goalId: goal.id });
    assert.equal(linked.goal.tasks.filter(row => row.id === pending.id).length, 1);
    assert.deepEqual(linked.task.goalIds, [goal.id]);
    assert.equal(linked.task.subtaskProgress.completed, 1);
    const pluginTask = await confirmedWork('cli task get ' + pending.id);
    assert.deepEqual(pluginTask.goal_ids,[]);
    assert.equal(pluginTask.project_id,project.id);
    await app.evaluate(()=>globalThis.setFixtureWorkEndpoint('other-being'));
    const failure = await plugin.locator('body').evaluate(async()=>{
      try { await grove.work.results.list(); }
      catch ({status,contentType,body}) { return {status,contentType,body}; }
    });
    assert.deepEqual(failure,{status:409,contentType:'application/json',body:JSON.stringify({error:'Being 连接已变化，请重新打开事项。'})});
    await Promise.all(pendingBodies);
    assert(network.some(row=>row.url.endsWith('/api/work/results?view=overview') && row.status===409 && row.mimeType==='application/json'));
    await app.evaluate(()=>globalThis.setFixtureWorkEndpoint('fixture-being'));
    assert.deepEqual(errors,[]);
    await page.evaluate(()=>window.workApp.openWork());
    await page.getByRole('region',{name:'事项插件'}).waitFor();
    const approval=app.evaluate(()=>globalThis.workApproval('插件外的原生审批'));
    const dialog = page.getByRole('dialog',{name:'允许执行器写入首页？'});
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'等待审批'}).click();
    await dialog.getByRole('button',{name:'拒绝'}).click();
    assert.equal(await approval,false);
    await page.getByRole('region',{name:'事项插件'}).waitFor();
    assert.deepEqual(errors,[]);
    console.log('Grove Work API matches the four native views, refreshes on change, and reads observable Work resources.');
    break workTest;
  }
  if (chatCollaboration) {
    const { runWorkChatCollaboration, runWorkProgressDock } = await import('../support/work-chat-collaboration.mjs');
    if (workProgressDock) await runWorkProgressDock({ page });
    else await runWorkChatCollaboration({ app, page, bookModel, callWork, tasks, details, received });
    assert.deepEqual(errors, []);
    break workTest;
  }
  if (bookExchange) {
    const {runBookExchange} = await import('../support/work-book-exchange.mjs');
    const exchange = await runBookExchange({app, page, bookModel, callWork, projectDirectory, output, tasks, details, chatResume, verifyDeliveryLink: attentionDelivery});
    if (attentionDelivery) {
      const { runAttentionDelivery } = await import('../support/work-attention-delivery.mjs');
      await runAttentionDelivery({ app, page, callWork, exchange, tasks, details });
    }
    assert.deepEqual(errors, []);
    break workTest;
  }
  // Hosted desktops can clamp BrowserWindow to the compact toolbar layout.
  await page.setViewportSize({width:1280,height:900});
  for (const [executor, allow] of [['Codex 执行器',true], ['DeepSeek Harness',false]]) {
    const decision=app.evaluate(({BrowserWindow},title)=>{
      BrowserWindow.getAllWindows()[0].hide();
      return globalThis.workApproval(title);
    },executor);
    const approval=page.getByRole('dialog',{name:'允许执行器写入首页？'});
    await approval.getByText(executor,{exact:false}).waitFor();
    assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].isVisible()),true);
    assert.deepEqual(await approval.evaluate(dialog=>[document.activeElement===dialog,getComputedStyle(dialog).outlineStyle]),[true,'none']);
    await page.keyboard.press('Enter');
    assert.equal(await approval.isVisible(),true);
    if(allow) await approval.screenshot({path:path.join(output,'executor-approval.png')});
    await approval.getByRole('button',{name:allow?'允许这一次':'拒绝',exact:true}).click();
    assert.equal(await decision,allow);
    await approval.waitFor({state:'hidden'});
  }
  const header=page.locator('header').filter({has:page.locator('#view-title')});
  const sidebar=page.getByRole('complementary',{name:'事项导航',exact:true});
  const expandSidebar=page.getByRole('button',{name:'展开事项侧栏',exact:true});
  const collapseSidebar=page.getByRole('button',{name:'收起事项侧栏',exact:true});
  const openSidebar=async()=>{
    if(!await sidebar.isVisible()) await expandSidebar.click();
    await sidebar.waitFor();
  };
  const more=page.getByRole('button',{name:'更多事项操作',exact:true});
  const moreAction=async name=>{
    const menu=page.getByRole('dialog',{name:'更多事项操作',exact:true});
    if (!await menu.isVisible()) await more.click();
    await menu.getByRole('button',{name,exact:true}).click();
  };
  const selectMenuAction=async (menu, name)=>{
    await page.getByRole('button',{name:menu,exact:true}).click();
    await page.getByRole('menu',{name:menu,exact:true}).getByRole('menuitem',{name,exact:true}).click();
  };
  const displaySettings=page.getByRole('button',{name:'显示',exact:true});
  const displayMenu=page.getByRole('dialog',{name:'显示设置',exact:true});
  const viewMode=displayMenu.getByRole('radiogroup',{name:'任务展示方式'});
  const goalDisplay=page.getByRole('button',{name:'显示目标任务',exact:true});
  const chooseLayout=async name=>{
    await displaySettings.or(goalDisplay).first().waitFor();
    if (await displaySettings.isVisible()) {
      await displaySettings.click();
      await viewMode.getByRole('radio',{name,exact:true}).click();
      await page.keyboard.press('Escape');
      await displayMenu.waitFor({state:'hidden'});
    } else {
      await goalDisplay.click();
      await page.getByRole('dialog',{name:'显示目标任务',exact:true}).getByRole('radio',{name,exact:true}).click();
    }
  };
  const setTaskSearch=async query=>{
    if (!query) {
      const clear=page.getByRole('button',{name:'清除关键词',exact:true});
      if (await clear.isVisible()) await clear.click();
      return;
    }
    await openSidebar();
    const input=sidebar.getByRole('searchbox',{name:'搜索事项',exact:true});
    if (!await input.isVisible()) await sidebar.getByRole('button',{name:'搜索',exact:true}).click();
    await input.fill(query);
    await sidebar.getByRole('button',{name:'在当前任务列表中筛选',exact:true}).click();
    if (await input.isVisible()) await input.press('Escape');
  };
  const setTaskStage=async (scope,stage)=>{
    await scope.getByRole('button',{name:'任务状态',exact:true}).click();
    await scope.getByRole('listbox',{name:'任务状态',exact:true}).locator('[data-value="'+stage+'"]').click();
  };
  const setTaskFilter=async (field,value)=>{
    const remove=page.getByRole('button',{name:field==='stage' ? /^移除阶段筛选/ : /^移除项目筛选/});
    while (await remove.count()) await remove.first().click();
    if (!value) return;
    await page.getByRole('button',{name:'筛选',exact:true}).click();
    await page.getByRole('listbox',{name:'筛选字段',exact:true}).locator('[data-value="' + field + '"]').click();
    const choices=page.getByRole('dialog',{name:field==='stage' ? '阶段条件' : '项目条件',exact:true});
    await choices.locator('[role="option"][data-value="' + value + '"]').click();
    await page.keyboard.press('Escape');
    await choices.waitFor({state:'hidden'});
    await page.keyboard.press('Escape');
    await page.getByRole('dialog',{name:'筛选任务',exact:true}).waitFor({state:'hidden'});
  };
  const openWork=()=>page.getByRole('button',{name:'事项',exact:true}).click();
  const workViews=sidebar.getByRole('navigation',{name:'事项视图',exact:true});
  const runningView=workViews.getByRole('button',{name:'正在执行',exact:true});
  const tasksView=workViews.getByRole('button',{name:'全部任务',exact:true});
  const goalsView=workViews.getByRole('button',{name:'目标',exact:true});
  const checkNavigation=async current=>{
    await openSidebar();
    assert.deepEqual(await workViews.locator('button > span').allTextContents(),['待你处理','正在执行','全部任务','目标','成果']);
    assert.equal(await workViews.locator('[aria-current="page"]').count(),1);
    assert.equal(await workViews.getByRole('button',{name:current,exact:true}).getAttribute('aria-current'),'page');
  };
  const openAllTasks=async()=>{
    await openSidebar();
    await tasksView.click();
  };
  const openImports=()=>moreAction('导入 / 同步');
  const openSessions=async()=>{
    const scoped=page.getByRole('region',{name:'项目概览',exact:true}).getByRole('button',{name:/^执行会话/});
    if (await scoped.isVisible()) await scoped.click();
    else if (!await page.getByRole('group',{name:'执行记录工具栏'}).isVisible()) await moreAction('执行记录');
  };
  const openJudgments=async()=>{
    await openSidebar();
    await workViews.getByRole('button',{name:'待你处理',exact:true}).click();
  };
  const openResults=async()=>{
    if (await page.locator('#view-title').textContent() !== '成果') {
      await openSidebar();
      await workViews.getByRole('button',{name:'成果',exact:true}).click();
    }
  };
  const openExecution=()=>selectMenuAction('任务操作','打开执行对话');
  const backToTask=()=>header.getByRole('button',{name:'返回任务详情',exact:true}).click();
  const newSession=()=>selectMenuAction('执行记录操作','新建执行会话');
  const sidebarCreate=sidebar.getByRole('button',{name:'新建事项',exact:true});
  const newItem=async()=>{
    await openSidebar();
    await sidebarCreate.click();
    await page.getByRole('dialog',{name:'新建事项'}).getByRole('button',{name:'新建任务',exact:true}).click();
  };
  const createFolderProject=async button=>{
    await button.click();
    const dialog=page.getByRole('dialog',{name:'新建项目',exact:true});
    await dialog.getByRole('button',{name:'选择文件夹',exact:true}).click();
    await dialog.getByRole('button',{name:'创建项目',exact:true}).click();
    await dialog.waitFor({state:'hidden'});
  };
  assert.equal(await header.evaluate(el=>getComputedStyle(el).getPropertyValue('-webkit-app-region')),'drag');
  assert.equal(await page.locator('#view-title').evaluate(el=>getComputedStyle(el).getPropertyValue('-webkit-app-region')),'drag');
  const emptyGoals=page.getByRole('region',{name:'事项目标',exact:true});
  await emptyGoals.getByText('暂无目标',{exact:true}).waitFor();
  assert.equal(await emptyGoals.getByRole('textbox').count(),0);
  await page.screenshot({path:path.join(output,'goals-empty-wide.png')});
  await openAllTasks();
  await chooseLayout('看板');
  const allBoard=page.getByRole('region',{name:'任务看板',exact:true});
  await allBoard.locator('[data-work-item="sub_failed"]').waitFor();
  await displaySettings.click();
  await displayMenu.getByRole('switch',{name:'已完成任务',exact:true}).check();
  await displayMenu.getByRole('switch',{name:'已取消任务',exact:true}).check();
  await page.keyboard.press('Escape');
  assert.equal(await allBoard.locator('[data-board-lane]').count(),7);
  assert.equal(await allBoard.locator('[data-work-item="sub_failed"]').locator('..').getByRole('combobox').count(),0);
  await chooseLayout('列表');
  await openSidebar();
  await goalsView.click();
  await openAllTasks();
  await newItem();
  const restartEditor=page.getByRole('dialog',{name:'新建任务'});
  await restartEditor.getByLabel('标题',{exact:true}).fill('重启后的手动任务草稿');
  await page.keyboard.press('Escape');
  await restartEditor.waitFor({state:'hidden'});
  await newItem();
  assert.equal(await restartEditor.getByLabel('标题',{exact:true}).inputValue(),'重启后的手动任务草稿');
  await reloadWork();
  await openAllTasks();
  await newItem();
  assert.equal(await restartEditor.getByLabel('标题',{exact:true}).inputValue(),'重启后的手动任务草稿');
  await restartEditor.getByRole('button',{name:'取消',exact:true}).click();
  await newItem();
  assert.equal(await restartEditor.getByLabel('标题',{exact:true}).inputValue(),'');
  await restartEditor.getByRole('button',{name:'取消',exact:true}).click();
  await openSidebar();
  await goalsView.click();
  await page.setViewportSize({width:460,height:720});
  await checkNavigation('目标');
  const projectNav=sidebar.getByRole('navigation',{name:'项目列表'});
  const projectLabels=()=>projectNav.locator('button[data-work-tree-project]').evaluateAll(buttons=>buttons.map(button=>button.getAttribute('aria-label')));
  const goalProjectLabels=await projectLabels();
  assert(goalProjectLabels.includes('未分配项目'));
  assert.equal(await projectNav.locator('[data-work-tree-item]').count(),0);
  await emptyGoals.getByText('暂无目标',{exact:true}).waitFor();
  await collapseSidebar.click();
  await openJudgments();
  await page.getByText('没有需要你处理的事项',{exact:true}).waitFor();
  await checkNavigation('待你处理');
  await tasksView.click();
  await checkNavigation('全部任务');
  await sidebar.getByRole('button',{name:'搜索',exact:true}).click();
  await sidebar.getByRole('searchbox',{name:'搜索事项',exact:true}).waitFor();
  assert.deepEqual(await projectLabels(),goalProjectLabels);
  await collapseSidebar.click();
  await setTaskFilter('projectId','unassigned');
  const directRow=page.locator('[data-work-item="sub_failed"]');
  await directRow.click();
  await page.getByRole('region',{name:'任务详情',exact:true}).getByRole('button',{name:'查看执行',exact:true}).click();
  await page.waitForFunction(()=>window.workApp.work.selectedId==='sub_failed' && window.workApp.work.details.some(detail=>detail.taskId==='sub_failed'));
  await page.locator('[data-turn-id="sub_failed"] .run-activity[data-outcome="error"]').waitFor();
  await openAllTasks();
  await openSidebar();
  await goalsView.click();
  await emptyGoals.waitFor();
  await page.screenshot({path:path.join(output,'goals-empty-narrow.png')});
  assert.deepEqual(await emptyGoals.evaluate(element=>({ overflow:element.scrollWidth-element.clientWidth })),{overflow:0});
  await page.setViewportSize({width:390,height:320});
  await more.click();
  const operationsMenu=page.getByRole('dialog',{name:'更多事项操作',exact:true});
  assert(await operationsMenu.evaluate(menu=>{
    const bounds=menu.getBoundingClientRect();
    return bounds.top>=0 && bounds.bottom<=innerHeight && menu.scrollHeight>menu.clientHeight;
  }),'the stacked Work menu fits the short window and scrolls its options');
  const menuOperations=operationsMenu.locator('button:enabled');
  await operationsMenu.locator('button:focus').waitFor();
  for(let i=1, count=await menuOperations.count(); i<count; i++) await page.keyboard.press('Tab');
  await page.waitForFunction(last=>{
    const menu=last.closest('[popover]');
    const bounds=menu.getBoundingClientRect(), row=last.getBoundingClientRect();
    return document.activeElement===last && row.top>=bounds.top && row.bottom<=bounds.bottom;
  },await menuOperations.last().elementHandle());
  await page.keyboard.press('Escape');
  await operationsMenu.waitFor({state:'hidden'});
  await page.setViewportSize({width:460,height:720});
  await page.evaluate(()=>{
    const app=window.workApp;
    app.workspace.scenes.configure('Willow','fixture-being');
    app.chatSource='beings://chat/?revision=goal-fixture';
    app.chatLoading=false;
    // The host replaces app.post when chatSource changes. These draft fixtures
    // intercept the workspace sender so the new frame cannot replace the stub.
    window.goalDrafts=[];
    const post=app.workspace.post;
    app.workspace.post=message=>{
      if(message.type!=='beings:scene-draft') return post(message);
      window.goalDrafts.push(message);
      queueMicrotask(()=>app.workspace.receive({type:'beings:scene-draft-result',id:message.id,ok:true}));
    };
    window.restoreGoalBridge=()=>{app.workspace.post=post;app.chatSource='';app.changed()};
    app.changed();
  });
  await moreAction('让 Being 创建目标');
  await page.waitForFunction(()=>window.workApp.view==='work' && window.workApp.chatSplitOpen && window.goalDrafts.length===1);
  const draftRequest=await page.evaluate(()=>window.goalDrafts[0]);
  assert.equal(draftRequest.sceneId,'scene-main');
  assert.equal(draftRequest.text,'/work 我想达成的目标是：');
  assert.equal(draftRequest.append,true);
  await page.evaluate(()=>window.restoreGoalBridge());
  await page.setViewportSize({width:1280,height:900});
  await openWork();
  await openAllTasks();
  await openSidebar();
  assert.equal(await sidebarCreate.evaluate(el=>getComputedStyle(el).getPropertyValue('-webkit-app-region')),'no-drag');
  assert.equal(await page.evaluate(()=>window.workApp.chatSplitOpen),true);
  const left = await page.locator('#chat-view').boundingBox(), right = await page.locator('#place-panel').boundingBox();
  assert.ok(left.width > 0 && right.x >= left.x + left.width - 1);
  await page.screenshot({path:path.join(output,'work-beside-being.png')});
  await page.locator('#toggle-split-chat').click();
  await more.click();
  await page.getByRole('dialog',{name:'更多事项操作',exact:true}).getByRole('button',{name:'智能体',exact:true}).click();
  const connectionSettings=page.getByRole('tabpanel',{name:'智能体',exact:true});
  const connections=connectionSettings.getByRole('group',{name:'智能体列表'});
  await connections.getByRole('button',{name:/内置 Subagent.*可执行/}).waitFor();
  await connections.getByRole('button',{name:/Codex.*可执行/}).click();
  await connections.getByRole('button',{name:/DeepSeek Harness.*可执行/}).waitFor();
  const allowCodex=connections.getByRole('switch',{name:'允许 Codex 执行事项',exact:true});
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
  const diagnoseButton=connectionSettings.getByRole('button',{name:'刷新',exact:true});
  await diagnoseButton.waitFor();
  const [diagnosis]=await Promise.all([
    page.waitForResponse(response=>response.url()==='beings://desktop/api/work/agents'&&response.request().method()==='GET'),
    diagnoseButton.click(),
  ]);
  assert.equal(diagnosis.status(),200);
  const diagnosed=await diagnosis.json();
  assert.deepEqual(diagnosed.map(agent=>[agent.id, agent.available && agent.canExecute!==false]),[['internal',true],['codex',false],['deepseek',true]]);
  await page.screenshot({path:path.join(output,'agent-connections-wide.png'),scale:'css'});
  await page.setViewportSize({width:520,height:690});
  assert(await connectionSettings.evaluate(el=>el.scrollWidth===el.clientWidth));
  await page.screenshot({path:path.join(output,'agent-connections-narrow.png'),scale:'css'});
  await setCodex(true);
  await page.setViewportSize({width:1280,height:900});
  await page.getByRole('button',{name:'关闭客户端设置',exact:true}).click();
  await connectionSettings.waitFor({state:'hidden'});
  const newSidebarProject = sidebar.getByRole('button',{name:'新建项目',exact:true});
  assert(await newSidebarProject.evaluate(button=>{
    const {width,height}=button.getBoundingClientRect();
    return width>=24 && height>=24;
  }));
  await createFolderProject(newSidebarProject);
  await page.getByRole('navigation',{name:'项目列表',exact:true}).getByRole('button',{name:'Town-Client',exact:true}).waitFor();
  const openOrchestration=async()=>{
    await sidebar.getByRole('button',{name:'Town-Client',exact:true}).click({button:'right'});
    await page.getByRole('menu',{name:'项目操作',exact:true}).getByRole('menuitem',{name:'项目执行设置',exact:true}).click();
  };
  const orchestration=page.getByRole('dialog',{name:'项目执行设置',exact:true});
  await page.emulateMedia({reducedMotion:'no-preference'});
  await openOrchestration();
  const workflowProject=orchestration.getByText('Town-Client',{exact:true});
  await workflowProject.waitFor();
  const workflowExecutor=orchestration.getByLabel('默认执行器',{exact:true});
  const workflowReviewer=orchestration.getByLabel('默认审核执行器',{exact:true});
  const workflowCallback=orchestration.getByRole('checkbox',{name:'审核后合并通知 Being'});
  const flowPreview=orchestration.getByRole('group',{name:'执行顺序',exact:true});
  assert.equal(await workflowCallback.count(),0);
  await flowPreview.getByText('在事项查看结果',{exact:true}).waitFor();
  await flowPreview.getByText('人工验收',{exact:true}).waitFor();
  await workflowExecutor.selectOption('internal');
  await flowPreview.getByText(/Subagent/).waitFor();
  await orchestration.getByRole('textbox',{name:'执行指令',exact:true}).fill('交付可离线打开的产品官网原型');
  await workflowReviewer.selectOption('codex');
  await orchestration.getByLabel('审核指令',{exact:true}).fill('检查交付是否符合验收标准');
  await workflowCallback.check();
  await flowPreview.getByText('回到来源对话',{exact:true}).waitFor();
  const saveWorkflow=async()=>{
    const saved=page.waitForResponse(response=>response.url().startsWith('beings://desktop/api/subagent/projects/')&&response.request().method()==='PATCH');
    await orchestration.getByRole('button',{name:'保存设置',exact:true}).click();
    const response=await saved;
    assert.equal(response.status(),200);
    assert.match(response.headers()['content-type'],/^application\/json/);
    assert((await response.json()).rules);
    await orchestration.getByRole('button',{name:'保存设置',exact:true}).waitFor();
    return response.request().postDataJSON();
  };
  assert.deepEqual(await saveWorkflow(),{executor:'internal',instruction:'交付可离线打开的产品官网原型',handoff:{executor:'codex',instruction:'检查交付是否符合验收标准'},portalCallback:true});
  await flowPreview.getByText(/Codex 复核/).waitFor();
  assert.equal(await orchestration.getByText('自定义任务').count(), 0);
  const workerNote = orchestration.getByRole('textbox',{name:'执行指令',exact:true});
  const reviewNote = orchestration.getByRole('textbox',{name:'审核指令',exact:true});
  assert.equal((await workflowExecutor.boundingBox()).x,(await workerNote.boundingBox()).x);
  assert.equal((await workflowReviewer.boundingBox()).x,(await reviewNote.boundingBox()).x);
  assert.equal((await workerNote.boundingBox()).y,(await reviewNote.boundingBox()).y);
  await workflowProject.scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(output,'orchestration-wide.png')});
  await page.setViewportSize({width:360,height:690});
  const workerNoteBox = await workerNote.boundingBox();
  assert((await workflowReviewer.boundingBox()).y >= workerNoteBox.y + workerNoteBox.height);
  const saveWorkflowBox = await orchestration.getByRole('button',{name:'保存设置',exact:true}).boundingBox();
  assert(saveWorkflowBox.y >= 0 && saveWorkflowBox.y + saveWorkflowBox.height <= 690);
  assert(await orchestration.evaluate(el=>el.scrollWidth===el.clientWidth));
  assert(await flowPreview.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await page.screenshot({path:path.join(output,'orchestration-narrow.png')});
  await orchestration.getByRole('button',{name:'关闭',exact:true}).click();
  await page.setViewportSize({width:1280,height:1000});
  await openOrchestration();
  assert.equal(await workflowReviewer.inputValue(),'codex');
  assert(await workflowCallback.isChecked());
  assert.equal(await orchestration.getByRole('textbox',{name:'执行指令',exact:true}).inputValue(),'交付可离线打开的产品官网原型');
  await orchestration.getByRole('textbox',{name:'执行指令',exact:true}).fill('');
  await page.setViewportSize({width:1280,height:1000});
  await workflowReviewer.selectOption('');
  await workflowExecutor.selectOption('');
  assert.deepEqual(await saveWorkflow(),{executor:'',instruction:'',handoff:null,portalCallback:false});
  await orchestration.getByRole('button',{name:'关闭',exact:true}).click();
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.setViewportSize({width:1280,height:900});
  assert.equal(await page.getByLabel('工作对话',{exact:true}).getByRole('button',{name:/核对桌面客户端/}).count(),0);
  await createFolderProject(newSidebarProject);
  await page.getByRole('navigation',{name:'项目列表',exact:true}).getByRole('button',{name:'Design-System',exact:true}).waitFor();
  assert.equal(await page.getByLabel('工作对话',{exact:true}).getByRole('button',{name:/整理本周用户反馈/}).count(),0);
  await reloadWork();
  await page.locator('#toggle-split-chat').click();
  await page.locator('[data-compact="false"] > #work-session-navigation').waitFor();
  await openAllTasks();
  await page.getByRole('navigation',{name:'项目列表',exact:true}).getByRole('button',{name:'Design-System',exact:true}).waitFor();
  await runningView.click();
  await checkNavigation('正在执行');
  await header.getByRole('heading',{name:'正在执行',exact:true}).waitFor();
  const activeRow=page.locator('[data-work-item="sub_active"]');
  await activeRow.waitFor();
  assert.equal(await page.locator('[data-work-item]').count(),1);
  assert.equal(await runningView.getAttribute('aria-description'),'1 项正在执行');
  assert.equal(await runningView.locator('small').innerText(),'1');
  await page.screenshot({path:path.join(output,'running-tasks.png'),animations:'disabled'});
  await activeRow.click();
  await page.getByRole('button',{name:'停止本轮运行',exact:true}).waitFor();
  await header.getByRole('button',{name:'返回上一页',exact:true}).click();
  await activeRow.waitFor();
  await checkNavigation('正在执行');
  await openAllTasks();
  await collapseSidebar.click();
  await sidebar.waitFor({state:'hidden'});
  await expandSidebar.click();
  const resizeSidebar=sidebar.getByRole('separator',{name:'调整事项侧栏宽度',exact:true});
  const sidebarWidth=(await sidebar.boundingBox()).width;
  await resizeSidebar.press('ArrowRight');
  assert.equal((await sidebar.boundingBox()).width,sidebarWidth+24);
  assert.equal(await sidebar.getByRole('button',{name:'执行记录',exact:true}).count(),0);
  await openSessions();
  const sessionList=page.getByRole('region',{name:'工作对话',exact:true});
  const reportLink=sessionList.getByRole('button',{name:/整理本周用户反馈/});
  assert.equal(await reportLink.getByRole('img',{name:'内置 Subagent',exact:true}).getAttribute('data-executor'),'internal');
  await reportLink.click();
  await page.getByText('反馈整理完成',{exact:true}).waitFor();
  for (const [label, rich] of [['你的消息',false],['Subagent 的消息',true]]) {
    const bubble = page.getByLabel(label,{exact:true}).locator('.chat-message-body');
    assert.deepEqual(await bubble.evaluate((element, rich) => {
      const style = getComputedStyle(element);
      const size = parseFloat(style.getPropertyValue('--chat-reading-text-size')) - (rich ? 0 : 1);
      return {
        radius: style.borderRadius, padding: style.padding, maxWidth: style.maxWidth,
        usesReadingSize: parseFloat(style.fontSize) === size,
        usesChatLineHeight: Math.abs(parseFloat(style.lineHeight) - size * (rich ? 1.6 : 1.5)) < 0.01,
      };
    }, rich), {
      radius:'20px',padding:rich?'14px 18px 16px':'10px 16px',maxWidth:rich?'100%':'86%',
      usesReadingSize:true,usesChatLineHeight:true,
    });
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
  await page.screenshot({path:path.join(output,'wide-light.png')});
  assert(await page.locator('#view-title').evaluate(el=>{
    const style=getComputedStyle(el);
    return style.fontSize===style.getPropertyValue('--font-ui').trim();
  }));
  const sessionInfo=page.locator('summary').filter({hasText:/^会话信息$/});
  const sessionDirectory=sessionInfo.locator('..').getByText(projectDirectory,{exact:true});
  assert(await sessionInfo.evaluate(summary=>{
    const centers=[...summary.children].map(child=>{
      const bounds=child.getBoundingClientRect();return bounds.y+bounds.height/2;
    });
    return Math.max(...centers)-Math.min(...centers)<1;
  }));
  await sessionInfo.press('Enter');
  await sessionDirectory.waitFor();
  await sessionInfo.press('Enter');
  await sessionDirectory.waitFor({state:'hidden'});
  await page.getByLabel('继续与子智能体对话',{exact:true}).fill('切换任务信息时保留草稿');
  const fileCard=page.getByRole('button',{name:'预览文件：Work preview.html',exact:true});
  await fileCard.focus();
  await fileCard.press('Enter');
  const preview=page.frameLocator('iframe[title="HTML 文件预览"]');
  await preview.getByRole('heading',{name:'工作报告预览'}).waitFor();
  await preview.getByRole('button',{name:'核对',exact:true}).click();
  await preview.getByRole('button',{name:'已核对',exact:true}).waitFor();
  await page.getByRole('button',{name:'关闭文件预览',exact:true}).click();
  await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='预览文件：Work preview.html');
  assert.equal(await page.getByLabel('继续与子智能体对话',{exact:true}).innerText(),'切换任务信息时保留草稿');
  await sessionInfo.click();
  await sessionDirectory.waitFor();
  assert.equal(await page.getByLabel('继续与子智能体对话',{exact:true}).innerText(),'切换任务信息时保留草稿');
  await sessionInfo.click();
  await sessionDirectory.waitFor({state:'hidden'});
  await page.getByLabel('继续与子智能体对话',{exact:true}).fill('补充优先级，保留原始来源');
  await page.locator('input[type=file][aria-label="选择附件"]').setInputFiles({name:'内置附图.png',mimeType:'image/png',buffer:Buffer.from(fixturePng,'base64')});
  const internalImagePrompt=page.waitForResponse('beings://desktop/api/subagent/tasks/sub_report/messages');
  await page.getByRole('button',{name:'发送',exact:true}).click();
  assert.equal((await internalImagePrompt).status(),200);
  assert.deepEqual(JSON.parse(received.find(row=>row.path==='/api/subagent/tasks/sub_report/messages').body),{
    message:'补充优先级，保留原始来源',attachments:[{name:'内置附图.png',mediaType:'image/png',data:fixturePng}],
  });
  await page.getByText('已按你的补充要求添加优先级，并保留原始来源。',{exact:true}).waitFor();
  assert.equal((await page.getByLabel('继续与子智能体对话',{exact:true}).innerText()).trim(),'');
  await header.getByRole('heading',{name:'整理本周用户反馈，生成产品改进建议',exact:true}).waitFor();
  await page.getByLabel('继续与子智能体对话',{exact:true}).fill('force-failure');
  await page.getByRole('button',{name:'发送',exact:true}).click();
  const errorToast=page.locator('#toast[data-tone="error"]:popover-open[role="alert"]');
  await errorToast.filter({hasText:'429'}).waitFor();
  const quotaApproval=page.getByRole('dialog').filter({hasText:'raw upstream rate limit'});
  await quotaApproval.waitFor();
  assert.equal(await quotaApproval.getByRole('button',{name:'确定'}).isDisabled(),true);
  await quotaApproval.getByRole('button',{name:'忽略'}).click();
  assert.equal(await page.getByLabel('继续与子智能体对话',{exact:true}).innerText(),'force-failure');
  const raw=await page.evaluate(async()=>{const r=await fetch('beings://desktop/api/subagent/tasks/sub_report/messages',{method:'POST',headers:{'Content-Type':'application/json','X-Being-Endpoint':'fixture-being'},body:JSON.stringify({message:'force-failure'})});return{status:r.status,type:r.headers.get('Content-Type'),body:await r.text()}});
  assert.deepEqual(raw,{status:429,type:'text/plain',body:'raw upstream rate limit'});
  await page.getByLabel('继续与子智能体对话',{exact:true}).fill('尚未发送的草稿');
  await page.evaluate(()=>{window.workApp.closePlace();window.workApp.openWork()});
  await openSessions();
  await reportLink.click();
  assert.equal(await page.getByLabel('继续与子智能体对话',{exact:true}).innerText(),'尚未发送的草稿');
  await page.evaluate(()=>{window.workApp.theme='dark';window.workApp.toast('')});
  await errorToast.waitFor({state:'hidden'});
  await page.evaluate(()=>{window.workApp.chatSplitOpen=false;window.workApp.changed()});
  await page.waitForTimeout(350);
  await page.screenshot({path:path.join(output,'wide-dark.png')});
  await page.setViewportSize({width:520,height:900});
  await page.getByRole('button',{name:'返回上一页',exact:true}).waitFor({state:'visible'});
  await expandSidebar.waitFor();
  await sessionDirectory.waitFor({state:'hidden'});
  assert.equal(await header.getByRole('heading',{name:'整理本周用户反馈，生成产品改进建议',exact:true}).isVisible(),true);
  await openSidebar();
  await sidebar.getByRole('button',{name:'Town-Client',exact:true}).waitFor();
  const drawerSearch=sidebar.getByRole('searchbox',{name:'搜索事项',exact:true});
  if (!await drawerSearch.isVisible()) await sidebar.getByRole('button',{name:'搜索',exact:true}).click();
  await drawerSearch.fill('不存在的项目名称');
  await sidebar.getByRole('button',{name:'清除搜索',exact:true}).click();
  assert(await drawerSearch.evaluate(input=>document.activeElement===input));
  await page.keyboard.press('Escape');
  await sidebar.waitFor({state:'hidden'});
  await page.waitForFunction(el=>document.activeElement===el,await expandSidebar.elementHandle());
  assert.equal(await page.getByLabel('继续与子智能体对话',{exact:true}).innerText(),'尚未发送的草稿');
  await sessionInfo.click();
  await sessionDirectory.waitFor();
  await sessionInfo.click();
  await sessionDirectory.waitFor({state:'hidden'});
  await page.screenshot({path:path.join(output,'narrow-detail.png')});
  await page.getByRole('button',{name:'返回上一页',exact:true}).click();
  await openSidebar();
  await sidebar.getByRole('button',{name:'Design-System',exact:true}).click();
  await sidebar.waitFor({state:'hidden'});
  await openSessions();
  await sessionList.getByRole('button',{name:/核对桌面客户端/}).click();
  await page.locator('input[type=file][aria-label="选择附件"]').setInputFiles({name:'追加.png',mimeType:'image/png',buffer:Buffer.from(fixturePng,'base64')});
  const steerUrl='beings://desktop/api/subagent/tasks/sub_active/steer';
  const queued=page.waitForResponse(steerUrl);
  await page.getByRole('button',{name:'追加指令',exact:true}).click();
  const steerResponse=await queued;
  assert.equal(steerResponse.status(),200);
  assert.deepEqual(await steerResponse.json(),{ok:true,queued:'steer'});
  assert.deepEqual(JSON.parse(received.find(row=>row.path==='/api/subagent/tasks/sub_active/steer').body),{
    message:'追加.png',attachments:[{name:'追加.png',mediaType:'image/png',data:fixturePng}]
  });
  assert(network.some(row=>row.url===steerUrl && row.status===200));
  await page.getByRole('button',{name:'停止本轮运行',exact:true}).click();
  await page.getByRole('dialog',{name:'停止本轮运行？',exact:true}).getByRole('button',{name:'确认停止',exact:true}).click();
  await page.getByLabel('工作对话',{exact:true}).getByText(/已取消/).first().waitFor();
  await page.getByRole('button',{name:'返回上一页',exact:true}).click();
  await openWork();
  await openSidebar();
  assert.equal(await runningView.getAttribute('aria-description'),null);
  assert.equal(await runningView.locator('small').count(),0);
  await runningView.click();
  await page.getByText('暂无正在执行的任务',{exact:true}).waitFor();
  assert.equal(await page.locator('[data-work-item]').count(),0);
  await openSessions();
  await page.getByRole('button',{name:'筛选会话状态',exact:true}).click();
  await page.getByRole('listbox',{name:'筛选会话状态',exact:true}).getByRole('option',{name:'需关注',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:/整理本周用户反馈/}).count(),0);
  await page.screenshot({path:path.join(output,'narrow-list.png')});
  await page.evaluate(()=>{
    const app=window.workApp;
    app.workspace.scenes.configure('Willow','fixture-being');
    app.chatSource='beings://chat/?revision=draft-fixture';
    app.chatLoading=false;
    window.entryDrafts=[];
    const post=app.workspace.post;
    app.workspace.post=message=>{
      if(message.type!=='beings:scene-draft') return post(message);
      window.entryDrafts.push(message);
      queueMicrotask(()=>app.workspace.receive({type:'beings:scene-draft-result',id:message.id,ok:true}));
    };
  });
  await page.evaluate(()=>{window.workApp.chatSplitOpen=false;window.workApp.work.filter='all';window.workApp.work.select('sub_report');window.workApp.changed()});
  await page.getByText('已按你的补充要求添加优先级，并保留原始来源。',{exact:true}).waitFor();
  await selectMenuAction('当前会话操作','与 Being 一起看');
  await page.waitForFunction(()=>window.entryDrafts.length===1);
  assert.match(await page.evaluate(()=>window.entryDrafts[0].text),/^一起看看 .*sub_followup#read.*执行情况。$/);
  await openAllTasks();
  await openSidebar();
  await tasksView.click({button:'right'});
  await page.getByRole('menu',{name:'全部任务操作',exact:true}).getByRole('menuitem',{name:'让 Being 安排',exact:true}).click();
  await page.waitForFunction(()=>window.workApp.view==='work' && window.workApp.chatSplitOpen && window.entryDrafts.length===2);
  const {type,text,sceneId,reference}=await page.evaluate(()=>window.entryDrafts[1]);
  assert.deepEqual({type,text,sceneId,reference},{type:'beings:scene-draft',text:'/work 帮我创建一个任务：',sceneId:'scene-main',reference:false});
  await openWork();
  await openAllTasks();
  await openSidebar();
  await sidebar.getByRole('button',{name:'Town-Client',exact:true}).click({button:'right'});
  await page.getByRole('menu',{name:'项目操作',exact:true}).getByRole('menuitem',{name:'让 Being 安排',exact:true}).click();
  await page.waitForFunction(()=>window.workApp.view==='work' && window.workApp.chatSplitOpen && window.entryDrafts.length===3);
  assert.match(await page.evaluate(()=>window.entryDrafts[2].text),/^帮我在 .*Town-Client.*#project.*创建一个任务：$/);
  await openWork();
  await openAllTasks();
  await openSidebar();
  await sidebar.getByRole('button',{name:'Town-Client',exact:true}).click();
  assert.equal(await header.getByRole('button',{name:'新建执行会话',exact:true}).count(),0);
  await openSessions();
  await newSession();
  await page.getByRole('combobox',{name:'会话项目',exact:true}).selectOption({label:'Town-Client'});
  await page.getByLabel('发送消息开始工作',{exact:true}).fill('独立工作：整理后续行动');
  await page.getByRole('button',{name:'新建项目',exact:true}).filter({visible:true}).last().click();
  const executionProject = page.getByRole('dialog',{name:'新建项目',exact:true});
  await executionProject.getByLabel('项目名称').fill('待确认的无目录项目');
  assert.equal(await executionProject.getByRole('button',{name:'创建项目',exact:true}).isEnabled(),false);
  await executionProject.getByRole('button',{name:'取消',exact:true}).click();
  assert.equal(await page.getByLabel('发送消息开始工作',{exact:true}).innerText(),'独立工作：整理后续行动');
  await page.getByRole('button',{name:'发送',exact:true}).click();
  await page.getByText('独立任务已完成。',{exact:true}).waitFor();
  assert.equal(await page.getByLabel('工作对话',{exact:true}).getByRole('article',{name:'对话轮次'}).count(),1);
  const standaloneRun = received.filter(row=>row.path==='/api/subagent/tasks').map(row=>JSON.parse(row.body))
    .find(row=>row.brief==='独立工作：整理后续行动');
  assert.ok(standaloneRun);
  assert.deepEqual({scene:standaloneRun.scene_id,directory:standaloneRun.workdir}, {scene:'scene-main',directory:projectDirectory});
  const invalidProject = await page.evaluate(async()=>{const response=await fetch('beings://desktop/api/subagent/projects',{method:'POST',headers:{'Content-Type':'application/json','X-Being-Endpoint':'fixture-being'},body:JSON.stringify({directory:'not-absolute'})});return{status:response.status,body:await response.json()}});
  assert.equal(invalidProject.status,400);
  assert(invalidProject.body.error.includes('项目目录'));
  // Selective import, tri-state selection, search, persistence, and bounded history rendering.
  await page.setViewportSize({width:1440,height:900});
  await page.evaluate(()=>{window.workApp.theme='light';window.workApp.toast('');window.workApp.changed()});
  await openImports();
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
  await openSidebar();
  const importSearch=sidebar.getByRole('searchbox',{name:'搜索事项',exact:true});
  if (!await importSearch.isVisible()) await sidebar.getByRole('button',{name:'搜索',exact:true}).click();
  await importSearch.fill('调研');
  await collapseSidebar.click();
  await sidebar.waitFor({state:'hidden'});
  await picker.getByRole('checkbox',{name:'全选当前结果',exact:true}).check();
  await openSidebar();
  await importSearch.fill('');
  await collapseSidebar.click();
  await sidebar.waitFor({state:'hidden'});
  const syncResponse=page.waitForResponse(response=>response.url()==='beings://desktop/api/work/imports' && response.request().method()==='PATCH');
  await picker.getByRole('button',{name:'同步所选内容',exact:true}).click();
  const synced=await syncResponse;
  assert.equal(synced.status(),200);
  assert.deepEqual(await synced.json(),{projectIds:['deepseek-project'],taskIds:['agent_codex_history','agent_deepseek_research']});
  await picker.waitFor({state:'hidden'});
  await page.getByText('已同步 2 个会话，可在所属项目中查看。',{exact:true}).waitFor();
  await openWork();
  await openSidebar();
  const projectSearch = drawerSearch;
  if (!await projectSearch.isVisible()) await sidebar.getByRole('button',{name:'搜索',exact:true}).click();
  await projectSearch.fill('长会话性能检查');
  const importedTask = sidebar.getByRole('region', { name: '匹配执行会话' })
    .getByRole('button', { name: '长会话性能检查', exact: true });
  await importedTask.click({button:'right'});
  await page.getByRole('menu',{name:'会话操作',exact:true}).getByRole('menuitem',{name:'移除导入会话',exact:true}).click();
  const removeImported=page.getByRole('dialog',{name:'移除导入会话？',exact:true});
  await removeImported.getByText(/原始会话和文件会保留/).waitFor();
  const removeImport=page.waitForResponse(response=>response.url()==='beings://desktop/api/work/imports' && response.request().method()==='PATCH');
  await removeImported.getByRole('button',{name:'移除会话',exact:true}).click();
  const removedImport=await removeImport;
  assert.equal(removedImport.status(),200);
  assert.deepEqual(removedImport.request().postDataJSON(),{remove:{projectIds:[],taskIds:['agent_codex_history']}});
  assert.deepEqual(await removedImport.json(),{projectIds:['deepseek-project'],taskIds:['agent_deepseek_research']});
  await removeImported.waitFor({state:'hidden'});
  await page.getByText('已从本机的「事项」中移除会话。',{exact:true}).waitFor();
  await importedTask.waitFor({state:'detached'});
  await sidebar.getByRole('button',{name:'清除搜索',exact:true}).click();
  await projectNav.getByRole('button',{name:'DeepSeek Research',exact:true}).waitFor();
  await openImports();
  const reimport=picker.getByLabel('长会话性能检查',{exact:false});
  assert.equal(await reimport.isChecked(),false);
  await reimport.check();
  const [reimported]=await Promise.all([
    page.waitForResponse(response=>response.url()==='beings://desktop/api/work/imports' && response.request().method()==='PATCH'),
    picker.getByRole('button',{name:'同步所选内容',exact:true}).click(),
  ]);
  assert.equal(reimported.status(),200);
  const restoredSelection=await reimported.json();
  assert(restoredSelection.projectIds.includes('deepseek-project'));
  assert(restoredSelection.taskIds.includes('agent_codex_history'));
  await picker.waitFor({state:'hidden'});
  await openSidebar();
  assert.equal(await projectNav.getByRole('button',{name:/准备下次发布/}).count(),0);
  await projectNav.getByRole('button',{name:'DeepSeek Research',exact:true}).click();
  await openSessions();
  await sessionList.getByRole('button',{name:/调研导入交互/}).click();
  await header.getByRole('heading',{name:'调研导入交互',exact:true}).waitFor();
  await openAllTasks();
  const allTaskRows=page.getByRole('region',{name:'任务列表',exact:true});
  await allTaskRows.locator('[data-work-item="sub_report"]').waitFor();
  assert.equal(await allTaskRows.locator('[data-work-item^="agent_"]').count(),0);
  assert.equal(await sidebar.getByRole('button',{name:'执行记录',exact:true}).count(),0);
  await openSessions();
  for (const [title,executor,name] of [
    ['整理本周用户反馈','internal','内置 Subagent'],
    ['长会话性能检查','codex','Codex'],
    ['调研导入交互','deepseek','DeepSeek'],
  ]) {
    const icon=sessionList.getByRole('button',{name:new RegExp(title)}).getByRole('img',{name,exact:true});
    assert.equal(await icon.getAttribute('data-executor'),executor);
    if (executor === 'codex') {
      const glyph=icon.locator('svg');
      assert.equal(await glyph.getAttribute('viewBox'),'0 0 24 24');
      assert.equal(await glyph.locator('path').getAttribute('fill'),'currentColor');
    } else if (executor === 'deepseek') {
      const artwork=icon.locator('img:visible');
      await artwork.waitFor();
      await page.waitForFunction(el=>el.complete && el.naturalWidth>0,await artwork.elementHandle());
      assert.match(await artwork.getAttribute('src'),/^data:image\/svg\+xml/);
    }
  }
  const detailRequests=[];page.on('request',request=>{if(request.url().endsWith('/agent_codex_history'))detailRequests.push(request.url());});
  await sessionList.getByRole('button',{name:/长会话性能检查/}).click();
  await page.getByText('第 65 轮回复：保留完整历史。',{exact:true}).waitFor();
  const importedImage=page.getByRole('button',{name:'预览图片：Codex 截图.png',exact:true});
  await importedImage.click();
  const imageViewer=page.getByRole('dialog',{name:'图片预览：Codex 截图.png',exact:true});
  await imageViewer.getByRole('img',{name:'Codex 截图.png',exact:true}).waitFor();
  assert.equal(await page.getByText('Files mentioned by the user:',{exact:false}).count(),0);
  await imageViewer.getByRole('button',{name:'关闭图片预览',exact:true}).click();
  const assistantReply=page.getByLabel('Subagent 的消息',{exact:true}).filter({hasText:'第 65 轮回复'});
  const replyImages=assistantReply.getByRole('img');
  const linkedImage=assistantReply.getByRole('img',{name:'窄窗预览',exact:true});
  await linkedImage.waitFor();
  await page.waitForFunction(el=>el.complete && el.naturalWidth>0,await linkedImage.elementHandle());
  assert.deepEqual(await replyImages.evaluateAll(images=>images.map(image=>image.alt)),['执行链路图','相对路径流程图','宽窗预览','窄窗预览']);
  const linkedImages = assistantReply.getByRole('group',{name:'2 张图片',exact:true});
  const imageButtons = linkedImages.getByRole('button',{name:/^预览图片/});
  assert.equal(await assistantReply.getByText('·',{exact:true}).count(),0);
  assert.equal((await imageButtons.first().boundingBox()).y,(await imageButtons.last().boundingBox()).y);
  await assistantReply.getByText('图后正文',{exact:true}).waitFor();
  await assistantReply.getByRole('button',{name:'预览图片：宽窗预览',exact:true}).click();
  const replyPreview=page.getByRole('dialog',{name:'图片预览：宽窗预览',exact:true});
  await replyPreview.getByRole('img',{name:'宽窗预览',exact:true}).waitFor();
  await replyPreview.getByRole('button',{name:'关闭图片预览',exact:true}).click();
  assert.equal(await page.getByRole('article',{name:'对话轮次'}).count(),20);
  await page.getByRole('button',{name:/显示更早的对话/}).click();
  assert.equal(await page.getByRole('article',{name:'对话轮次'}).count(),40);
  await openWork();
  await openSessions();
  // The native transcript can grow while its list summary stays unchanged.
  await app.evaluate(()=>{
    globalThis.codexHistoryLength=66;
    globalThis.codexHistoryGate=new Promise(resolve=>{globalThis.releaseCodexHistory=resolve;});
  });
  const beforeReopen=detailRequests.length;
  const revalidating=page.waitForRequest('beings://desktop/api/subagent/tasks/agent_codex_history');
  const switchStart=performance.now();
  await sessionList.getByRole('button',{name:/长会话性能检查/}).click();
  await page.getByText('第 65 轮回复：保留完整历史。',{exact:true}).waitFor();
  const cachedSwitchMs=performance.now()-switchStart;
  assert(cachedSwitchMs<1500,'cached switch should not wait for a native history request');
  await revalidating;
  assert.equal(detailRequests.length,beforeReopen+1);
  assert.equal(await page.getByText('同一轮追加后的回复',{exact:true}).count(),0);
  await app.evaluate(()=>globalThis.releaseCodexHistory());
  await page.getByText('同一轮追加后的回复',{exact:true}).waitFor();
  await selectMenuAction('当前会话操作','移除导入会话');
  await removeImported.getByRole('button',{name:'取消',exact:true}).click();
  await selectMenuAction('当前会话操作','在 Codex 打开');
  for (let attempt=0;attempt<40 && await app.evaluate(()=>globalThis.workOpenedCodex)!=='history';attempt++)
    await new Promise(resolve=>setTimeout(resolve,50));
  assert.equal(await app.evaluate(()=>globalThis.workOpenedCodex),'history');
  const codexDraft=page.getByLabel('继续与子智能体对话',{exact:true});
  await codexDraft.fill('续聊验收草稿');
  const refreshSession=page.getByRole('button',{name:'刷新会话状态',exact:true});
  // Reopening restores the reader's position. Bring turn 65's lazy images into view
  // before comparing their nodes across refreshes, even when turn 66 has the same upload.
  const previousTurn=page.getByRole('article',{name:'对话轮次',exact:true}).filter({hasText:'第 65 轮请求'});
  await previousTurn.scrollIntoViewIfNeeded();
  const olderUpload=previousTurn.getByRole('img',{name:'Codex 截图.png',exact:true});
  const existingImage=await linkedImage.elementHandle();
  const existingUpload=await olderUpload.elementHandle();
  const freshSnapshot=page.waitForResponse(r=>r.url()==='beings://desktop/api/subagent/tasks' && r.request().headers()['cache-control']==='no-cache');
  const freshHistory=page.waitForResponse('beings://desktop/api/subagent/tasks/agent_codex_history');
  await refreshSession.click();
  assert.equal((await freshSnapshot).status(),200);
  const refreshedHistory=await freshHistory;
  assert.equal(refreshedHistory.status(),200);
  assert.equal(refreshedHistory.request().headers()['cache-control'],'no-cache');
  const recordedTurns=(await refreshedHistory.json()).turns;
  assert.equal(recordedTurns.length,66);
  assert.match(recordedTurns.at(-1).task.userMessage, /WORK_NEEDS_INPUT/);
  const newestTurn=page.getByRole('article',{name:'对话轮次',exact:true}).last();
  await newestTurn.getByLabel('Subagent 的消息',{exact:true}).getByText('同一轮追加后的回复',{exact:true}).waitFor();
  await newestTurn.getByRole('img',{name:'Codex 截图.png',exact:true}).waitFor();
  assert.equal(await newestTurn.getByText('::browser-complete',{exact:false}).count(),0);
  assert.deepEqual(await newestTurn.locator('[aria-label="你的消息"], [aria-label="Subagent 的消息"]').allInnerTexts(),
    ['第 66 轮请求','第 66 轮回复：保留完整历史。','同一轮追加的用户消息','同一轮追加后的回复']);
  assert.deepEqual(await newestTurn.locator('.run-activity, [aria-label="你的消息"], [aria-label="Subagent 的消息"]').evaluateAll(rows=>rows.map(row=>row.dataset.status||row.textContent)),
    ['第 66 轮请求','第 66 轮回复：保留完整历史。','done','同一轮追加的用户消息','同一轮追加后的回复','done']);
  await page.locator('button[aria-label="刷新会话状态"][aria-busy="false"]').waitFor();
  assert.equal(await linkedImage.evaluate((image,previous)=>image===previous,existingImage),true);
  assert.equal(await olderUpload.evaluate((image,previous)=>image===previous,existingUpload),true);
  const unchangedRefresh=page.waitForResponse('beings://desktop/api/subagent/tasks/agent_codex_history');
  await refreshSession.click();
  assert.equal((await unchangedRefresh).status(),200);
  await page.locator('button[aria-label="刷新会话状态"][aria-busy="false"]').waitFor();
  assert.equal(await olderUpload.evaluate((image,previous)=>image===previous,existingUpload),true,'identical refresh preserves the image node');
  assert.equal(await codexDraft.innerText(),'续聊验收草稿');
  await page.setViewportSize({width:390,height:650});
  assert(await header.evaluate(el=>{
    const buttons=Array.from(el.querySelectorAll('button')).filter(button=>button.getClientRects().length);
    return buttons.every((button,index)=>{
      const rect=button.getBoundingClientRect();
      return rect.right<=innerWidth && (!index || rect.left>=buttons[index-1].getBoundingClientRect().right);
    });
  }));
  await page.screenshot({path:path.join(output,'session-refresh-narrow.png')});
  await sessionInfo.click();
  await sessionInfo.locator('..').getByText('工作目录', {exact:true}).waitFor();
  const codexInputBounds=await codexDraft.boundingBox();
  assert(codexInputBounds.x + codexInputBounds.width <= 390);
  const [firstImage,lastImage] = await Promise.all([imageButtons.first().boundingBox(),imageButtons.last().boundingBox()]);
  assert(lastImage.y >= firstImage.y + firstImage.height);
  assert(firstImage.x + firstImage.width <= 391);
  assert.equal(await codexDraft.innerText(),'续聊验收草稿');
  await sessionInfo.click();
  await sessionInfo.locator('..').getByText('工作目录', {exact:true}).waitFor({state:'hidden'});
  await page.setViewportSize({width:1440,height:900});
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
  const writerApproval=page.getByRole('dialog').filter({hasText:'此 Codex 会话已被另一个进程加载'});
  await writerApproval.getByRole('radio',{name:'重试这项任务'}).waitFor();
  const retryDecision=writerApproval.getByRole('radio',{name:'重试这项任务'});
  assert.equal(await retryDecision.getAttribute('aria-checked'),'false');
  assert(await writerApproval.getByRole('button',{name:'确定',exact:true}).isDisabled());
  await retryDecision.click();
  assert.equal(await retryDecision.getAttribute('aria-checked'),'true');
  assert(await writerApproval.getByRole('button',{name:'确定',exact:true}).isEnabled());
  await writerApproval.screenshot({path:path.join(output,'work-recovery-choice.png')});
  await writerApproval.getByRole('button',{name:'忽略'}).click();
  assert.equal(await codexDraft.innerText(),'续聊验收草稿');
  assert(await pendingFiles.getByRole('img',{name:'粘贴截图.png',exact:true}).isVisible());
  assert.equal(await page.getByRole('button',{name:'重试',exact:true}).count(),0);
  assert(!network.some(response=>response.url==='beings://codex/turn/start'));
  await page.screenshot({path:path.join(output,'codex-continue-error.png')});
  await page.evaluate(()=>window.workApp.toast(''));
  await openWork();
  await openSidebar();
  await openSessions();
  await sessionList.getByRole('button',{name:/调研导入交互/}).click();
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
  await openWork();
  await reloadWork();
  await openSessions();
  await sessionList.getByRole('button',{name:/长会话性能检查/}).waitFor();
  assert.equal(await sessionList.getByRole('button',{name:/准备下次发布/}).count(),0);
  await page.screenshot({path:path.join(output,'sessions-light.png')});
  await openImports();
  await picker.getByRole('heading',{name:'导入项目和会话',exact:true}).waitFor();
  assert.equal(await picker.getByLabel('长会话性能检查',{exact:false}).isChecked(),true);
  assert.equal(await picker.getByLabel('准备下次发布',{exact:false}).isChecked(),false);
  await picker.getByLabel('准备下次发布',{exact:false}).check();
  await picker.getByRole('button',{name:'取消当前新增选择',exact:true}).click();
  assert.equal(await picker.getByLabel('长会话性能检查',{exact:false}).isChecked(),true);
  assert.equal(await picker.getByLabel('准备下次发布',{exact:false}).isChecked(),false);
  await picker.getByLabel('长会话性能检查',{exact:false}).uncheck();
  await picker.getByText('将从事项移出 0 个项目、1 个会话',{exact:true}).waitFor();
  await picker.getByRole('button',{name:'同步并移出',exact:true}).waitFor();
  await picker.getByLabel('长会话性能检查',{exact:false}).check();
  await page.evaluate(()=>{window.workApp.theme='dark';window.workApp.changed()});
  await page.screenshot({path:path.join(output,'import-selection-dark.png')});
  await picker.getByRole('button',{name:'取消',exact:true}).click();
  await openAllTasks();
  await page.setViewportSize({width:390,height:700});
  await expandSidebar.click();
  await sidebarCreate.focus();
  await page.setViewportSize({width:320,height:700});
  const narrowTitle=header.getByRole('heading',{name:'全部任务',exact:true});
  assert(await narrowTitle.evaluate(el=>el.clientWidth>0 && el.clientWidth>=el.scrollWidth));
  assert(await sidebarCreate.evaluate(el=>document.activeElement===el));
  await page.keyboard.press('Enter');
  await page.getByRole('dialog',{name:'新建事项'}).getByRole('button',{name:'新建任务',exact:true}).press('Enter');
  const narrowEditor=page.getByRole('dialog',{name:'新建任务',exact:true});
  await narrowEditor.waitFor();
  await page.keyboard.press('Escape');
  await narrowEditor.waitFor({state:'hidden'});
  await page.setViewportSize({width:390,height:420});
  await expandSidebar.waitFor();
  await openSidebar();
  await sidebar.getByRole('button',{name:'Town-Client',exact:true}).click({button:'right'});
  assert.equal(await header.getByRole('button',{name:'新建执行会话',exact:true}).count(),0);
  const compactOperations=page.getByRole('menu',{name:'项目操作',exact:true});
  await compactOperations.getByRole('menuitem',{name:'让 Being 安排',exact:true}).waitFor();
  const compactMenuBox=await compactOperations.boundingBox();
  assert(compactMenuBox.x>=0 && compactMenuBox.x+compactMenuBox.width<=390);
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:520,height:900});
  if (await page.evaluate(()=>window.workApp.chatSplitOpen)) await page.locator('#toggle-split-chat').click();
  await openImports();
  await picker.getByRole('heading',{name:'导入项目和会话',exact:true}).waitFor();
  await page.screenshot({path:path.join(output,'import-selection-narrow.png')});
  await page.setViewportSize({width:390,height:300});
  const syncBox=await picker.getByRole('button',{name:'同步所选内容',exact:true}).boundingBox();
  assert(syncBox.y+syncBox.height<300);
  const importContent=picker.locator('div[class*="importContent"]');
  assert(await importContent.evaluate(content=>content.scrollHeight>content.clientHeight));
  const lastImport=picker.getByRole('checkbox').last();
  await lastImport.scrollIntoViewIfNeeded();
  const lastImportBox=await lastImport.boundingBox();
  assert(lastImportBox.y >= 0 && lastImportBox.y+lastImportBox.height < syncBox.y);
  await page.setViewportSize({width:520,height:900});
  await picker.getByRole('button',{name:'取消',exact:true}).click();
  // Starting a native session from Work must automatically keep it in Work.
  const created=await page.evaluate(async cwd=>{const response=await fetch('beings://codex/thread/start',{method:'POST',headers:{'X-Being-Endpoint':'fixture-being','Content-Type':'application/json'},body:JSON.stringify({cwd})});return {status:response.status,body:await response.json()};},projectDirectory);
  assert.equal(created.status,201);
  await page.evaluate(()=>window.workApp.work.refresh());
  assert.equal(await page.evaluate(()=>window.workApp.work.threads.some(thread=>thread.id==='agent_codex_created')),true);
  await page.evaluate(()=>window.workApp.work.select('agent_codex_created'));
  await page.setViewportSize({width:390,height:300});
  await page.locator('input[type=file][aria-label="选择附件"]').setInputFiles({name:'发送图片.png',mimeType:'image/png',buffer:Buffer.from(fixturePng,'base64')});
  await pendingFiles.getByRole('img',{name:'发送图片.png',exact:true}).waitFor();
  const compactSend=page.getByRole('button',{name:'发送',exact:true});
  assert(await compactSend.evaluate(button=>{
    const bounds=button.getBoundingClientRect();
    const pane=button.closest('[class*="sessionChat"]').getBoundingClientRect();
    return bounds.top>=pane.top && bounds.bottom<=pane.bottom;
  }));
  await page.screenshot({path:path.join(output,'session-attachment-short.png'),animations:'disabled'});
  const codexImageTurn=page.waitForResponse('beings://codex/turn/start');
  await compactSend.click();
  const sentInCodex=await codexImageTurn;
  assert.equal(sentInCodex.status(),200);
  assert.deepEqual(sentInCodex.request().postDataJSON().input,[{type:'image',url:'data:image/png;base64,'+fixturePng}]);
  await pendingFiles.waitFor({state:'hidden'});
  await page.getByText('已查看上传的图片。',{exact:true}).waitFor();
  await header.getByRole('button',{name:'返回上一页',exact:true}).click();
  assert(network.some(r=>r.url==='beings://desktop/api/work/imports'&&r.status===200));
  if (process.argv.includes('--work-session-refresh')) {
    assert.deepEqual(errors, []);
    console.log('PASS 导入会话重开后先显示缓存再同步外部新轮次、刷新保留图片与草稿、窄屏续聊、写冲突及新会话回执');
    break workTest;
  }
  await page.setViewportSize({width:1280,height:860});
  const manager=page.getByRole('region',{name:'工作任务',exact:true});
  const taskList=manager.getByRole('region',{name:'任务列表',exact:true});
  const todo=taskList.locator('[data-task-stage="todo"]');
  const review=taskList.locator('[data-task-stage="review"]');
  const blocked=taskList.locator('[data-task-stage="blocked"]');
  await sidebar.waitFor();
  await sidebar.getByRole('button',{name:'Town-Client',exact:true}).click();
  await newItem();
  const editor=page.getByRole('dialog',{name:'新建任务',exact:true});
  await editor.waitFor();
  const taskTitle=editor.getByLabel('标题',{exact:true});
  const extraProperties=editor.locator('summary').filter({hasText:'更多属性'});
  assert(await taskTitle.evaluate(el=>document.activeElement===el));
  assert.equal(await editor.getByLabel('要求正文',{exact:true}).isVisible(),false);
  await editor.getByRole('combobox', {name:'执行器', exact:true}).waitFor();
  assert.equal(await editor.getByRole('button', {name:'创建并启动'}).count(), 0);
  await editor.screenshot({ path: path.join(output, 'new-task-editor.png') });
  assert((await editor.boundingBox()).height<340);
  for(const theme of ['dark','light']) {
    await page.evaluate(theme=>{window.workApp.theme=theme;window.workApp.changed();},theme);
    await page.locator('html[data-theme="'+theme+'"]').waitFor({state:'attached'});
    await editor.screenshot({path:path.join(output,'task-create-compact-'+theme+'.png'),animations:'disabled'});
  }
  assert.equal(await editor.getByRole('button',{name:'状态',exact:true}).getAttribute('data-value'),'todo');
  assert.equal(await editor.getByLabel('执行器',{exact:true}).inputValue(),'');
  assert.equal(await editor.getByRole('button',{name:'项目',exact:true}).innerText(),'Town-Client');
  assert.equal(await editor.getByRole('button',{name:'创建任务',exact:true}).isEnabled(),false);
  await editor.getByLabel('标题',{exact:true}).fill('待办验收');
  await editor.getByPlaceholder('添加说明…',{exact:true}).fill('保存第一步，稍后启动。');
  await editor.getByRole('button',{name:'优先级',exact:true}).click();
  await page.getByRole('dialog',{name:'选择优先级'}).locator('[role="option"][data-value="high"]').click();
  await editor.getByRole('button',{name:'暂存草稿'}).click();
  await editor.waitFor({state:'hidden'});
  await openAllTasks();
  await newItem();
  assert.equal(await taskTitle.inputValue(),'');
  assert.equal(await editor.getByRole('button',{name:'项目',exact:true}).getAttribute('data-value'),'');
  await editor.getByRole('button',{name:'取消',exact:true}).click();
  await sidebar.getByRole('button',{name:'Town-Client',exact:true}).click();
  await newItem();
  assert.equal(await taskTitle.inputValue(),'待办验收');
  assert.equal(await editor.getByPlaceholder('添加说明…',{exact:true}).inputValue(),'保存第一步，稍后启动。');
  assert.equal(await editor.getByRole('button',{name:'优先级',exact:true}).getAttribute('data-value'),'high');
  assert(await taskTitle.evaluate(el=>!el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true,cancelable:true}))));
  await extraProperties.click();
  for (const [executor,label,url] of [
    ['codex','Codex Fixture','beings://codex/model/list'],
    ['deepseek','DeepSeek Fixture','beings://deepseek/api/session/modelCatalog'],
  ]) {
    const response=page.waitForResponse(url);
    await editor.getByLabel('执行器',{exact:true}).selectOption(executor);
    const picker=editor.getByLabel('模型',{exact:true});
    assert.equal(await picker.inputValue(),'');
    await picker.selectOption({label});
    const catalog=await response;
    assert.equal(catalog.status(),200);
    assert.match(catalog.headers()['content-type'],/^application\/json/);
    assert((await catalog.text()).includes(label));
  }
  await editor.getByLabel('执行器',{exact:true}).selectOption('internal');
  assert.equal(await editor.getByLabel('模型',{exact:true}).count(),0);
  await page.screenshot({path:path.join(output,'task-create-light.png')});
  const creation=page.waitForResponse(response=>response.url()==='beings://desktop/api/work/items'&&response.request().method()==='POST');
  await taskTitle.press('Enter');
  const createReply=await creation;
  assert.equal(createReply.status(),201);
  const createdItem=await createReply.json();
  assert.equal(createdItem.stage,'todo');
  assert.equal(createdItem.priority,'high');
  assert.equal(createdItem.description,'保存第一步，稍后启动。');
  await setTaskSearch('待办验收');
  await chooseLayout('看板');
  await setTaskFilter('stage','todo');
  await manager.getByRole('region',{name:'任务看板'}).locator('[data-work-item="'+createdItem.id+'"]').waitFor();
  assert.equal(await sidebar.locator('button[data-work-tree-project][aria-current="page"]').getAttribute('data-work-tree-project'),createdItem.projectId);
  assert.equal(await manager.getByRole('region',{name:'任务看板'}).locator('[data-work-item]').count(),1);
  assert.deepEqual(await manager.locator('[data-board-lane]').evaluateAll(lanes=>lanes.map(lane=>lane.dataset.boardLane)),['todo']);
  await setTaskFilter('stage','review');
  await manager.getByText('没有匹配的任务',{exact:true}).waitFor();
  await manager.getByRole('button',{name:'清除筛选',exact:true}).click();
  await chooseLayout('列表');
  const card=todo.locator('[data-work-item]').filter({hasText:/待办验收/});
  await card.waitFor();
  await setTaskSearch('');
  const todoGroup=taskList.getByRole('region',{name:'待办',exact:true}).getByRole('heading').getByRole('button');
  await todoGroup.click();
  await card.waitFor({state:'hidden'});
  assert.equal(await todoGroup.getAttribute('aria-expanded'),'false');
  await setTaskFilter('stage','todo');
  await card.waitFor();
  await setTaskFilter('stage','');
  await card.waitFor({state:'hidden'});
  await setTaskSearch('待办验收');
  await card.waitFor();
  assert.equal(await todoGroup.getAttribute('aria-expanded'),'true');
  await card.press('Enter');
  await manager.getByRole('region',{name:'任务详情',exact:true}).waitFor();
  await manager.getByRole('button',{name:'关闭任务预览'}).click();
  await page.getByRole('button',{name:'清除关键词',exact:true}).waitFor();
  assert(await card.evaluate(row=>document.activeElement===row));
  await setTaskSearch('');
  await card.waitFor({state:'hidden'});
  await todoGroup.press('Space');
  await card.waitFor();
  await page.screenshot({path:path.join(output,'task-list-light.png')});
  await newItem();
  await extraProperties.click();
  await editor.getByRole('button',{name:'父任务',exact:true}).click();
  await page.getByRole('listbox',{name:'父任务',exact:true}).getByRole('option',{name:'待办验收',exact:true}).click();
  await editor.getByText('父任务 · 待办验收',{exact:true}).waitFor();
  assert(await editor.getByRole('button',{name:'项目',exact:true}).isDisabled());
  assert.equal(await editor.getByRole('button',{name:'父任务',exact:true}).getAttribute('data-value'),createdItem.id);
  await editor.getByRole('button',{name:'取消',exact:true}).click();
  await card.click();
  await page.getByRole('button',{name:'打开完整任务'}).click();
  assert.equal(await page.getByRole('textbox',{name:'继续与子智能体对话',exact:true}).count(),0);
  await manager.getByRole('button',{name:'任务状态',exact:true}).click();
  const stagePicker=page.getByRole('listbox',{name:'任务状态',exact:true});
  await stagePicker.getByRole('option',{name:'待办',exact:true}).waitFor();
  assert.deepEqual(await stagePicker.getByRole('option').evaluateAll(rows=>rows.map(row=>row.dataset.value)),
    ['backlog','todo','in_progress','review','blocked','done','cancelled']);
  await page.screenshot({path:path.join(output,'work-stage-picker.png'),animations:'disabled'});
  const moveResponse=page.waitForResponse(response=>response.url()==='beings://desktop/api/work/items/batch');
  await stagePicker.getByRole('option',{name:'已阻塞',exact:true}).click();
  const moved=await moveResponse;
  assert.equal(moved.status(),200);
  assert.deepEqual(moved.request().postDataJSON(),{ids:[createdItem.id],stage:'blocked'});
  await reloadWork();
  await page.locator('#toggle-split-chat').click();
  await page.locator('[data-compact="false"] > #work-session-navigation').waitFor();
  await openAllTasks();
  await blocked.locator('[data-work-item]').filter({hasText:/待办验收/}).click();
  assert.equal(await manager.getByRole('button',{name:'任务状态',exact:true}).getAttribute('data-value'),'blocked');
  assert.equal(received.filter(r=>r.path==='/api/subagent/tasks'&&r.body.includes('待办验收')).length,0);
  await manager.getByRole('button',{name:'打开完整任务'}).click();
  await selectMenuAction('任务操作','高级执行设置');
  await page.setViewportSize({width:520,height:420});
  await manager.getByRole('button',{name:'配置执行器与环境',exact:true}).click();
  const editDialog=page.getByRole('dialog',{name:'配置执行器与环境',exact:true});
  const saveEdit=editDialog.getByRole('button',{name:'保存修改',exact:true});
  await saveEdit.waitFor();
  for (const control of [editDialog,saveEdit]) {
    const box=await control.boundingBox();
    assert(box.y>=0 && box.y+box.height<=420 && box.x>=0 && box.x+box.width<=520);
  }
  await editDialog.getByRole('combobox',{name:'执行器',exact:true}).waitFor();
  await editDialog.screenshot({path:path.join(output,'task-edit-short-top.png')});
  await editDialog.getByRole('button',{name:'取消',exact:true}).click();
  const properties=manager.getByRole('group',{name:'任务属性',exact:true});
  await properties.getByRole('button',{name:'添加属性',exact:true}).click();
  await page.getByRole('option',{name:'标签',exact:true}).click();
  const labels=page.getByRole('dialog',{name:'标签',exact:true});
  await labels.getByLabel('搜索或创建标签').fill('短窗口验收');
  await labels.getByRole('option',{name:'创建「短窗口验收」'}).click();
  const [editReply]=await Promise.all([
    page.waitForResponse(response=>response.url()===`beings://desktop/api/work/items/${createdItem.id}`&&response.request().method()==='PATCH'),
    labels.getByRole('button',{name:'保存',exact:true}).click(),
  ]);
  assert.equal(editReply.status(),200);
  assert.deepEqual(editReply.request().postDataJSON(),{labels:['短窗口验收'],expectedVersion:createdItem.planHistory.at(-1).version});
  assert.deepEqual((await editReply.json()).labels,['短窗口验收']);
  await page.setViewportSize({width:1800,height:860});
  const taskStatus=manager.getByRole('button',{name:'任务状态',exact:true});
  await taskStatus.click();
  await stagePicker.getByRole('option',{name:'待办',exact:true}).click();
  await page.waitForFunction(id=>window.workApp.work.snapshot?.items?.find(item=>item.id===id)?.stage==='todo',createdItem.id);
  await manager.getByRole('button',{name:'直接启动执行',exact:true}).click();
  await page.waitForFunction(id=>window.workApp.work.snapshot?.items?.find(item=>item.id===id)?.stage==='review',createdItem.id);
  const managedComposer=page.getByRole('textbox',{name:'继续与子智能体对话',exact:true});
  assert.equal(await managedComposer.count(),0);
  await openExecution();
  const managedConversation=page.getByRole('article',{name:'对话轮次'}).getByText('独立任务已完成。',{exact:true});
  await managedConversation.waitFor();
  await managedComposer.fill('请补充 HTML 标题');
  await backToTask();
  const managedDetails=manager.getByRole('region',{name:'任务详情',exact:true});
  await managedDetails.waitFor();
  assert.equal(await managedDetails.getByRole('button',{name:'任务状态',exact:true}).getAttribute('data-value'),'review');
  const requestChanges=managedDetails.getByRole('button',{name:'要求修改',exact:true});
  const sendRevision=page.getByRole('button',{name:'发送',exact:true});
  for (let attempt=0;attempt<2;attempt++) {
    await requestChanges.click();
    await page.getByText('请填写具体的修改意见后再发送。',{exact:true}).waitFor();
    const draft=await managedComposer.innerText();
    assert.match(draft,/^请补充 HTML 标题/);
    assert(draft.includes(managedFile));
    assert.equal(draft.match(/需要调整的内容：/g)?.length,1);
    assert(await sendRevision.isDisabled());
    await managedComposer.press('Enter');
    assert.equal(await managedComposer.innerText(),draft);
    if (!attempt) {
      await managedComposer.press('Space');
      assert(await sendRevision.isDisabled());
      await backToTask();
    }
  }
  await managedComposer.press('Shift+Enter');
  await managedComposer.press('Shift+Enter');
  assert(await sendRevision.isDisabled());
  await page.keyboard.insertText('补上报告日期。');
  assert(await sendRevision.isEnabled());
  assert(!received.some(request=>request.path==='/api/subagent/tasks/sub_managed/messages'));
  await managedComposer.fill('请补充 HTML 标题');
  await backToTask();
  const [accepted]=await Promise.all([
    page.waitForResponse(res=>res.url()===`beings://desktop/api/work/items/${createdItem.id}/acceptance`),
    managedDetails.getByRole('button',{name:'验收 v1',exact:true}).click(),
  ]);
  assert.equal(accepted.status(),200);
  assert.equal(accepted.request().method(),'POST');
  assert.deepEqual(Object.keys(accepted.request().postDataJSON()).sort(),['expectedVersion','resultId']);
  assert.equal((await accepted.json()).acceptedDeliveryVersion,1);
  await manager.locator('summary').filter({hasText:/^活动与历史$/}).click();
  await manager.getByRole('button',{name:'添加备注',exact:true}).click();
  await manager.getByLabel('工作备注',{exact:true}).fill('人工已验收');
  await manager.getByRole('button',{name:'保存备注',exact:true}).click();
  await manager.getByText('人工已验收',{exact:true}).waitFor();
  await selectMenuAction('任务操作','高级执行设置');
  await manager.locator('summary').filter({hasText:'自动启动'}).click();
  const wakeup=manager.getByRole('form',{name:'自动启动',exact:true});
  await wakeup.getByLabel('本轮指令',{exact:true}).fill('汇总所有子任务的回执');
  const savedRule=page.waitForResponse(response=>response.url().endsWith('/automation')&&response.request().method()==='POST');
  await wakeup.getByRole('button',{name:'启用一次',exact:true}).click();
  const ruleResponse=await savedRule;
  assert.equal(ruleResponse.status(),200);
  const {wakeup:rule}=await ruleResponse.json();
  assert.equal(rule.kind,'children_done');
  assert.equal(rule.instruction,'汇总所有子任务的回执');
  const drawerRouting = manager.getByRole('region',{name:'执行设置',exact:true});
  await drawerRouting.getByText('等待触发',{exact:true}).waitFor();
  const valueStarts = await drawerRouting.locator('dt + dd').evaluateAll(nodes=>nodes.map(node=>node.getBoundingClientRect().left));
  assert(valueStarts.length >= 2 && valueStarts.every(x=>Math.abs(x - valueStarts[0]) <= 1));
  await drawerRouting.screenshot({path:path.join(output,'task-routing-drawer.png'),animations:'disabled'});
  await page.screenshot({path:path.join(output,'managed-detail.png')});
  await openExecution();
  assert.equal(await managedComposer.textContent(),'请补充 HTML 标题');
  await managedConversation.waitFor();
  const followupResponse = page.waitForResponse(response=>response.url()==='beings://desktop/api/subagent/tasks/sub_managed/messages');
  await page.getByRole('button',{name:'发送',exact:true}).click();
  const followup = await followupResponse;
  assert.equal(followup.status(),200);
  assert.equal(followup.request().headers()['x-work-plan-version'],'1');
  assert.deepEqual(followup.request().postDataJSON(),{message:'请补充 HTML 标题'});
  assert.equal((await followup.json()).task_id,'sub_managed_followup');
  await page.waitForFunction(id=>window.workApp.work.snapshot?.items?.find(item=>item.id===id)?.stage==='in_progress',createdItem.id);
  await runningView.locator('small').filter({hasText:/^1$/}).waitFor();
  const continuation = tasks.find(task=>task.id==='sub_managed_followup');
  await writeFile(managedFile,reportHtml('新版工作报告','已交付'));
  const implementation=['export const sections = [',...Array.from({length:120},(_,i)=>'  { id: '+i+', title: "交付记录" },'),'];'];
  implementation[1]='  { id: 0, title: "'+'首次交付的页面说明'.repeat(20)+'" },';
  await writeFile(path.join(projectDirectory,'results','implementation.TS'),implementation.join('\n')+'\n');
  await writeFile(path.join(projectDirectory,'results','package.json'), '{"version":"2.0.0"}');
  await writeFile(path.join(projectDirectory,'results','handoff.MD'), '# 交付说明\n');
  details[continuation.id].steps.at(-1).output += '\n\n[打开本轮 HTML](<results/Managed preview.html>)\n[源码](results/implementation.TS)\n[配置](results/package.json)\n[交付说明](results/handoff.MD)';
  continuation.status='done';
  continuation.endedAt=Date.now();
  await page.waitForFunction(id=>window.workApp.work.snapshot?.items?.find(item=>item.id===id)?.stage==='review',createdItem.id);
  await runningView.locator('small').waitFor({state:'detached'});
  const recentDelivery=await page.evaluate(()=>{
    const work=window.workApp.work;
    return {
      archived: work.snapshot.results.entries.find(result=>result.id==='sub_managed_followup').files.map(file=>file.name),
      recent: work.snapshot.recentArtifacts.filter(artifact=>artifact.resultId==='sub_managed_followup').map(artifact=>artifact.file.name),
    };
  });
  assert.deepEqual(recentDelivery.archived,['Managed preview.html','implementation.TS','package.json','handoff.MD']);
  assert.deepEqual(recentDelivery.recent,['Managed preview.html','handoff.MD']);
  await backToTask();
  await managedDetails.getByRole('region',{name:'成果',exact:true}).getByText('交付 v2',{exact:true}).waitFor();
  const executionVersions=managedDetails.locator('details[data-task-history]');
  if (await executionVersions.getAttribute('open') === null) await executionVersions.locator(':scope > summary').click();
  const fileHistory=managedDetails.locator('details').filter({has:page.locator('summary').filter({hasText:/^文件版本/})}).last();
  await fileHistory.locator('summary').first().click();
  const reviewFiles=fileHistory.getByRole('list',{name:'交付文件'});
  await reviewFiles.waitFor();
  assert.equal(await reviewFiles.getByRole('button',{expanded:false}).count(),4);
  await fileHistory.screenshot({path:path.join(output,'work-file-overview.png')});
  const archivedHtml=reviewFiles.getByRole('button',{name:'results/Managed preview.html，修改',exact:true});
  const readDiff=page.waitForResponse(res=>res.url().endsWith('/file-diff') && res.request().method()==='POST');
  await archivedHtml.click();
  const diffReply=await readDiff;
  assert.equal(diffReply.status(),200);
  assert.deepEqual(diffReply.request().postDataJSON(),{source:managedFile,resultId:'sub_managed_followup',from:'sub_managed'});
  const fileDiff=fileHistory.getByRole('region',{name:'文件差异'});
  await fileDiff.waitFor();
  const removedLine=fileDiff.locator('[data-change="-"]').first();
  const addedLine=fileDiff.locator('[data-change="+"]').first();
  assert.match(await removedLine.innerText(),/首版工作报告/);
  assert.match(await addedLine.innerText(),/新版工作报告/);
  assert.deepEqual(await removedLine.locator('> span').allTextContents(),['5','','-']);
  assert.deepEqual(await addedLine.locator('> span').allTextContents(),['','5','+']);
  await fileDiff.getByRole('button',{name:'下一处修改'}).click();
  await fileDiff.getByText('第 2 / 2 处修改').waitFor();
  assert.match(await addedLine.innerText(),/已交付/);
  assert.equal(await addedLine.locator('> span').nth(1).innerText(),'20');
  await fileDiff.getByRole('button',{name:'上一处修改'}).click();
  await fileHistory.screenshot({path:path.join(output,'work-file-diff.png')});
  await reviewFiles.getByRole('button',{name:'results/implementation.TS，新增',exact:true}).click();
  await fileDiff.getByRole('button',{name:'再显示 100 行'}).waitFor();
  assert.equal(await fileDiff.locator('[data-change]').count(),16);
  assert.equal(await fileHistory.getByRole('combobox').count(),0);
  assert(await fileHistory.evaluate(el=>el.scrollWidth===el.clientWidth));
  await fileDiff.getByRole('button',{name:'再显示 100 行'}).click();
  assert.equal(await fileDiff.locator('[data-change]').count(),116);
  await fileDiff.getByRole('button',{name:'收起',exact:true}).click();
  assert.equal(await fileDiff.locator('[data-change]').count(),16);
  await archivedHtml.click();
  await fileHistory.getByLabel('比较基准').selectOption('');
  await fileDiff.getByText('16 / 22 行').waitFor();
  await fileHistory.getByLabel('查看版本').selectOption({label:'v1'});
  const copyResponse=page.waitForResponse(r=>r.url().endsWith('/file-copy'));
  await fileHistory.getByRole('button',{name:'版本操作'}).click();
  await fileHistory.getByRole('button',{name:'另存此版到原件目录'}).click();
  const copied=await copyResponse;
  assert.equal(copied.status(),201);
  assert.match(await readFile((await copied.json()).path,'utf8'),/首版工作报告/);
  assert.match(await readFile(managedFile,'utf8'),/新版工作报告/);
  const archive={item_id:createdItem.id,source:managedFile,resultId:'sub_managed_followup'};
  const archiveLink=await confirmedWork('delivery-file',archive);
  assert.equal(archiveLink.url,new URL('file://'+archiveLink.path).href);
  assert.deepEqual(await confirmedWork('reveal-file',archive),{ok:true});
  assert.match(JSON.stringify(await confirmedWork('file-diff',{...archive,from:'sub_managed'})),/新版工作报告/);
  assert.match(await readFile((await confirmedWork('file-copy',archive)).path,'utf8'),/新版工作报告/);
  assert((await confirmedWork('recent-artifacts')).some(row=>row.resultId===archive.resultId));
  await fileHistory.locator('summary').first().click();
  const previousExecution=executionVersions.locator('summary').filter({hasText:'往次运行结果'});
  await executionVersions.getByText('交付 v1',{exact:true}).waitFor({state:'hidden'});
  await previousExecution.press('Enter');
  await executionVersions.getByText('交付 v1',{exact:true}).waitFor();
  await previousExecution.press('Enter');
  await executionVersions.getByText('交付 v1',{exact:true}).waitFor({state:'hidden'});
  await page.screenshot({path:path.join(output,'managed-checkpoints.png')});
  await openAllTasks();
  await review.locator('[data-work-item]').filter({hasText:/待办验收/}).click();
  const fullHistory=manager.locator('details').filter({has:page.locator('summary').filter({hasText:/^文件版本/})}).last();
  await fullHistory.locator('summary').first().click();
  await fullHistory.getByRole('button',{name:'results/Managed preview.html，修改',exact:true}).click();
  await fullHistory.getByRole('region',{name:'文件差异'}).waitFor();
  await fullHistory.screenshot({path:path.join(output,'work-file-diff-wide.png')});
  await page.evaluate(()=>{window.workApp.theme='dark';window.workApp.changed();});
  await page.locator('html[data-theme="dark"]').waitFor({state:'attached'});
  await fullHistory.screenshot({path:path.join(output,'work-file-diff-dark.png')});
  await page.evaluate(()=>{window.workApp.theme='light';window.workApp.changed();});
  await setTaskStage(manager,'blocked');
  await openAllTasks();
  await blocked.locator('[data-work-item]').filter({hasText:/待办验收/}).waitFor();
  await page.setViewportSize({width:520,height:900});
  assert(await taskList.evaluate(el=>el.scrollWidth===el.clientWidth));
  await page.screenshot({path:path.join(output,'task-list-narrow.png')});
  await openSidebar();
  if (await collapseSidebar.isVisible()) await collapseSidebar.click();
  await openResults();
  const results=page.getByRole('region',{name:'工作对话',exact:true}).getByRole('region',{name:'成果',exact:true});
  const result=results.getByRole('region',{name:'成果详情',exact:true});
  const resultAction=async (id,name)=>{
    await results.locator(`article[data-result-id="${id}"]`).first().getByRole('button',{name:/^成果操作：/}).click();
    await page.getByRole('menu',{name:'成果操作',exact:true}).getByRole('menuitem',{name,exact:true}).click();
  };
  await resultAction('sub_managed','查看成果详情');
  assert.equal(await results.getByText(/已送达 Being|等待送达 Being/).count(),0);
  await result.getByRole('button',{name:'返回成果列表',exact:true}).click();
  await resultAction('sub_managed_followup','查看成果详情');
  await result.getByRole('button',{name:'返回成果列表',exact:true}).click();
  await resultAction('sub_managed','查看成果详情');
  await result.getByRole('cell',{name:'通过',exact:true}).waitFor();
  await page.screenshot({path:path.join(output,'results-narrow.png')});
  assert.equal(await result.locator('.markdown-code-toolbar').evaluate(el=>getComputedStyle(el).display),'flex');
  await result.getByRole('button',{name:'复制代码',exact:true}).click();
  await result.getByRole('button',{name:'已复制',exact:true}).waitFor();
  assert.equal(await app.evaluate(()=>globalThis.workCopied),'fixture result');
  await result.getByRole('button',{name:'查看执行记录',exact:true}).click();
  await results.waitFor({state:'hidden'});
  await page.getByRole('article',{name:'对话轮次'}).getByText('独立任务已完成。',{exact:true}).waitFor();
  const copyInChat=page.getByRole('article',{name:'对话轮次'}).getByRole('button',{name:'复制代码',exact:true});
  await copyInChat.click();
  assert.equal(await app.evaluate(()=>globalThis.workCopied),'fixture result','copied code from the execution conversation');
  await header.getByRole('button',{name:'返回上一页',exact:true}).click();
  await results.waitFor();
  await page.evaluate(()=>{
    const app=window.workApp;
    app.workspace.scenes.configure('Willow','fixture-being');
    app.chatSource='beings://chat/?revision=result-fixture';
    app.chatLoading=false;
    app.workspace.post=message=>{
      if(message.type==='beings:scene-draft') {
        window.resultRequest=message;
        queueMicrotask(()=>app.workspace.receive({type:'beings:scene-draft-result',id:message.id,ok:true}));
      }
    };
  });
  if (await result.isVisible()) await result.getByRole('button',{name:'返回成果列表',exact:true}).click();
  await resultAction('sub_managed','与 Being 一起看');
  await page.waitForFunction(() => window.resultRequest && window.workApp.chatSplitOpen);
  const resultRequest=await page.evaluate(()=>window.resultRequest);
  assert.equal(resultRequest.type,'beings:scene-draft');
  assert.equal(resultRequest.append,true);
  assert.equal(resultRequest.sceneId,'scene-main');
  assert.match(resultRequest.text,/^一起看看 \[.+\]\(beings:\/\/work\/sub_managed#result=sub_managed\) 的第 1 版结果。$/);
  const sharedFile = await page.evaluate(()=>window.workApp.work.snapshot.results.entries.find(result=>result.id==='sub_managed').files[0].path);
  assert.notEqual(sharedFile, managedFile);
  assert.match(await readFile(sharedFile,'utf8'),/首版工作报告/);
  assert.match(await readFile(managedFile,'utf8'),/新版工作报告/);
  assert.equal(await results.isVisible(),true);
  await page.setViewportSize({width:1800,height:860});
  await header.getByRole('button',{name:'收起对话',exact:true}).click();
  await openAllTasks();
  const progress=taskList.locator('[data-task-stage="in_progress"]');
  const startedRuns=received.filter(r=>r.path==='/api/subagent/tasks').length;
  await blocked.locator('[data-work-item]').filter({hasText:/待办验收/}).click();
  await setTaskStage(manager,'in_progress');
  await page.evaluate(()=>{
    const app=window.workApp;
    app.workspace.scenes.configure('Willow','fixture-being');
    app.chatSource='beings://chat/?revision=dispatch-fixture';
    app.chatLoading=false;
    window.workDrafts=[];
    const draft=app.draftWorkMessage.bind(app);
    app.draftWorkMessage=(text,origin)=>{window.workDraftOrigin=origin;return draft(text,origin);};
    app.workspace.post=message=>{
      if(message.type==='beings:scene-draft') {
        window.workDrafts.push(message);
        queueMicrotask(()=>app.workspace.receive({type:'beings:scene-draft-result',id:message.id,ok:true}));
      }
    };
  });
  const stageActions=[
    ['in_progress','让 Being 查看进度','帮我看看 {task} 现在做到哪了。'],
    ['review','让 Being 评估结果','帮我看看 {task} 做好的结果，符合之前说的要求吗？'],
    ['done','让 Being 总结交付','帮我总结一下 {task} 的最终结果。'],
    ['blocked','让 Being 排查阻塞','帮我看看 {task} 卡在哪儿了，接下来怎么办？'],
    ['cancelled','让 Being 回顾取消','说说 {task} 取消前做了哪些事。'],
    ['backlog','让 Being 梳理任务','帮我理一理 {task} 要做什么，做到什么样就算好。'],
    ['todo','让 Being 安排执行','开始做 {task} 吧。'],
  ];
  for (const [index,[stage,label,draft]] of stageActions.entries()) {
    const taskState=manager.getByRole('button',{name:'任务状态',exact:true});
    if (stage==='done') {
      const [refused]=await Promise.all([
        page.waitForResponse(response=>response.url().endsWith('/items/batch')),
        setTaskStage(manager,stage),
      ]);
      assert.equal(refused.status(),409);
      assert.match(await refused.text(),/按当前版本验收/);
      const [response]=await Promise.all([
        page.waitForResponse(response=>response.url().endsWith(`/items/${createdItem.id}/acceptance`)),
        manager.getByRole('button',{name:'验收 v2',exact:true}).click(),
      ]);
      assert.equal(response.status(),200);
      assert.equal((await response.json()).resultId,'sub_managed_followup');
    } else if (stage!=='in_progress') await setTaskStage(manager,stage);
    const primary=manager.getByRole('button',{name:label,exact:true});
    await primary.waitFor();
    const toolbar=manager.getByRole('group',{name:'任务操作',exact:true});
    assert.equal(await taskState.getAttribute('data-value'),stage);
    assert.equal(await toolbar.getByRole('button',{name:label,exact:true}).count(),1);
    for (const [layout,width] of [['wide',1440],['narrow',390]]) {
      await page.setViewportSize({width,height:860});
      await primary.scrollIntoViewIfNeeded();
      assert(await toolbar.evaluate(el=>el.scrollWidth<=el.clientWidth+1),stage+' toolbar overflows '+layout);
      assert(await taskState.evaluate(select=>{
        const heading=select.closest('#work-item-details').querySelector('[data-task-text="title"]');
        return heading?.textContent.trim()==='待办验收' &&
          (heading.compareDocumentPosition(select) & Node.DOCUMENT_POSITION_FOLLOWING);
      }),stage+' task controls must follow the task title on '+layout);
      await toolbar.screenshot({path:path.join(output,'stage-'+stage+'-'+layout+'.png'),animations:'disabled'});
    }
    await page.setViewportSize({width:1800,height:860});
    await primary.click();
    await page.waitForFunction(count=>window.workDrafts.length===count,index+1);
    const message=await page.evaluate(i=>window.workDrafts[i],index);
    assert.equal(await page.evaluate(()=>window.workDraftOrigin),'scene-main',stage+' must pass the source conversation');
    const scope=stage==='todo'?'run=after-sub-managed':`stage=${stage}`;
    const reference=`[@待办验收](beings://work/${createdItem.id}#${scope})`;
    assert.deepEqual({type:message.type,sceneId:message.sceneId,append:message.append,text:message.text},
      {type:'beings:scene-draft',sceneId:'scene-main',append:true,text:draft.replace('{task}',reference)});
    if (stage==='review') assert.equal(await manager.getByRole('button',{name:/^(重新执行|开始执行|让 Being 安排)/}).count(),0);
  }
  await setTaskStage(manager,'in_progress');
  await manager.getByRole('button',{name:'让 Being 查看进度',exact:true}).waitFor();
  assert.equal(network.some(r=>r.url.endsWith('/dispatch')),false);
  assert.equal(received.filter(r=>r.path==='/api/subagent/tasks').length,startedRuns);
  await reloadWork();
  await page.locator('#toggle-split-chat').click();
  await page.locator('[data-compact="false"] > #work-session-navigation').waitFor();
  await openAllTasks();
  await progress.locator('[data-work-item]').filter({hasText:/待办验收/}).waitFor();
  assert(network.some(r=>r.url==='beings://desktop/api/work/items'&&r.status===201));
  assert(network.some(r=>r.url.endsWith('/automation')&&r.status===200&&r.mimeType==='application/json'));
  assert(network.some(r=>r.url==='beings://desktop/api/work/results/read'&&r.status===200));
  await writeFile(path.join(output,'performance.json'),JSON.stringify({cachedSwitchMs,historyRequests:detailRequests.length,initialRenderedTurns:20,totalTurns:65},null,2));
  const overflow=await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth);
  assert.equal(overflow,false);
  assert.deepEqual(errors,[]);
  assert(network.some(r=>r.url==='beings://desktop/api/subagent/tasks/sub_report/messages'&&r.status===200));
  assert(network.some(r=>r.status===429&&r.mimeType==='text/plain'));
  assert(network.some(r=>r.url==='beings://desktop/api/subagent/projects'&&r.status===201));
  assert(network.some(r=>r.url==='beings://desktop/api/subagent/projects'&&r.status===400));
  await sidebar.getByRole('button',{name:'Town-Client',exact:true}).click();
  await page.getByRole('tablist',{name:'项目视图'}).getByRole('tab',{name:'任务',exact:true}).click();
  const projectTask=progress.locator('[data-work-item]').filter({hasText:/待办验收/});
  const taskMenu=page.getByRole('menu',{name:'任务操作',exact:true});
  const confirmDelete=page.getByRole('dialog',{name:'删除任务？',exact:true});
  await projectTask.click({button:'right'});
  await taskMenu.getByRole('menuitem',{name:'与 Being 讨论',exact:true}).waitFor();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await confirmDelete.getByRole('button',{name:'取消',exact:true}).click();
  await projectTask.waitFor();
  await projectTask.press('Shift+F10');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  const deletion=page.waitForResponse(response=>response.url()===`beings://desktop/api/work/items/${createdItem.id}`&&response.request().method()==='DELETE');
  await confirmDelete.getByRole('button',{name:'确认删除',exact:true}).click();
  const deleted=await deletion;
  assert.equal(deleted.status(),200);
  assert.equal(deleted.request().postData(),null);
  assert.match(deleted.headers()['content-type'],/^application\/json/);
  assert.deepEqual(await deleted.json(),{id:createdItem.id});
  await projectTask.waitFor({state:'detached'});
  await progress.locator('[data-work-item]').filter({hasText:/待办验收/}).waitFor({state:'detached'});
  await reloadWork();
  await page.locator('#toggle-split-chat').click();
  await page.locator('[data-compact="false"] > #work-session-navigation').waitFor();
  await openAllTasks();
  assert.equal(await taskList.getByRole('button',{name:/待办验收/}).count(),0);
  const retained=await page.evaluate(()=>window.workApp.work.request());
  assert(retained.tasks.some(task=>task.id==='sub_managed_followup'));
  assert(retained.results.entries.some(row=>row.taskId==='sub_managed_followup'));
  const projectRow=sidebar.getByRole('button',{name:'Town-Client',exact:true});
  await page.setViewportSize({width:1500,height:900});
  await projectRow.click();
  await newItem();
  await editor.getByLabel('标题',{exact:true}).fill('超时恢复验收');
  await extraProperties.click();
  await editor.locator('summary').filter({hasText:'要求与验收条件'}).click();
  await editor.getByLabel('要求正文',{exact:true}).fill('交付可运行的 HTML 看板');
  await editor.getByLabel('执行器',{exact:true}).selectOption('internal');
  await editor.getByLabel('验收条件',{exact:true}).fill('可按类别筛选\n可导出列表');
  await editor.getByRole('button',{name:'标签',exact:true}).click();
  const createLabels=editor.getByRole('dialog',{name:'标签',exact:true});
  const labelSearch=createLabels.getByRole('combobox',{name:'搜索或创建标签',exact:true});
  for (const name of ['看板','HTML']) {
    await labelSearch.fill(name);
    await createLabels.getByRole('option',{name:`创建「${name}」`,exact:true}).click();
  }
  await labelSearch.press('Escape');
  await editor.getByLabel('截止日期',{exact:true}).fill('2027-01-15');
  await page.setViewportSize({width:520,height:420});
  assert(await editor.locator('.dialog-body').evaluate(el=>el.scrollWidth===el.clientWidth && el.scrollHeight>el.clientHeight));
  assert((await editor.getByRole('button',{name:'创建任务',exact:true}).boundingBox()).y<390);
  await editor.screenshot({path:path.join(output,'task-create-details-short.png')});
  await extraProperties.click();
  await page.setViewportSize({width:1500,height:900});
  // Keep the original receipt unresolved until the user clicks the recovery action.
  await app.evaluate(()=>globalThis.setWorkCollection(false));
  const recoveringCreation=page.waitForResponse(response=>response.url()==='beings://desktop/api/work/items'&&response.request().method()==='POST');
  await editor.getByRole('button',{name:'创建任务',exact:true}).click();
  const recovering=await (await recoveringCreation).json();
  assert.equal(recovering.specification,'交付可运行的 HTML 看板');
  assert.deepEqual(recovering.acceptanceCriteria,['可按类别筛选','可导出列表']);
  assert.deepEqual(recovering.labels,['看板','HTML']);
  assert.equal(recovering.dueDate,'2027-01-15');
  await todo.locator('[data-work-item]').filter({hasText:/超时恢复验收/}).click();
  await page.getByRole('button',{name:'打开完整任务'}).click();
  await selectMenuAction('任务操作','高级执行设置');
  const runsURL=`beings://desktop/api/work/items/${recovering.id}/runs`;
  const dispatchURL=`beings://desktop/api/work/items/${recovering.id}/dispatch`;
  const timedOut=page.waitForResponse(runsURL);
  await manager.getByRole('button',{name:'直接启动执行',exact:true}).click();
  const timeoutReply=await timedOut;
  assert.equal(timeoutReply.status(),504);
  assert.match(timeoutReply.headers()['content-type'],/^text\/plain/);
  assert.equal(await timeoutReply.text(),'original dispatch accepted, receipt timed out');
  const runBody=timeoutReply.request().postDataJSON();
  const queryButton=manager.getByRole('button',{name:'查询原派发',exact:true});
  await queryButton.waitFor();
  assert.equal(await manager.getByRole('button',{name:'直接启动执行',exact:true}).isEnabled(),false);
  const queried=page.waitForResponse(dispatchURL);
  await queryButton.click();
  const recovered=await queried;
  assert.equal(recovered.request().method(),'GET');
  assert.equal(recovered.status(),200);
  const {status,task_id}=await recovered.json();
  assert.deepEqual({status,task_id},{status:'started',task_id:'sub_recovered'});
  await manager.getByText('已找到原执行会话。',{exact:true}).waitFor();
  await manager.getByRole('region',{name:'进展',exact:true}).waitFor();
  const replay=await page.evaluate(async ({url,body})=>{
    const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json','X-Being-Endpoint':'fixture-being'},body:JSON.stringify(body)});
    return {http:response.status,...await response.json()};
  },{url:runsURL,body:runBody});
  assert.equal(replay.http,200);
  assert.equal(replay.task_id,'sub_recovered');
  assert.equal(received.filter(row=>row.path==='/api/subagent/tasks'&&row.body.includes('超时恢复验收')).length,1);
  await projectRow.click();
  await newItem();
  await editor.getByLabel('标题',{exact:true}).fill('未接收恢复验收');
  await extraProperties.click();
  await editor.locator('summary').filter({hasText:'要求与验收条件'}).click();
  await editor.getByLabel('要求正文',{exact:true}).fill('交付可运行的 HTML 看板');
  await editor.getByLabel('执行器',{exact:true}).selectOption('internal');
  await editor.getByRole('button',{name:'创建任务',exact:true}).click();
  await todo.locator('[data-work-item]').filter({hasText:/未接收恢复验收/}).click();
  await page.getByRole('button',{name:'打开完整任务'}).click();
  await selectMenuAction('任务操作','高级执行设置');
  const rejectedInitial=page.waitForResponse(response=>response.url().endsWith('/runs')&&response.status()===408);
  const launchWork=manager.getByRole('button',{name:'直接启动执行',exact:true});
  await launchWork.click();
  assert.equal(await (await rejectedInitial).text(),'executor did not receive the dispatch');
  await queryButton.click();
  await manager.getByText('已确认原派发未启动，可以重试。',{exact:true}).waitFor();
  const retryLaunch=page.waitForResponse(response=>response.url().endsWith('/runs'));
  await launchWork.click();
  const retryReply=await retryLaunch;
  assert.equal(retryReply.status(),200);
  assert.equal((await retryReply.json()).task_id,'sub_retry');
  assert.equal(tasks.filter(task=>task.brief?.startsWith('未接收恢复验收')).length,1);
  await app.evaluate(()=>globalThis.setWorkCollection(true));
  await openWork();
  const goalView=page.getByRole('region',{name:'事项目标',exact:true});
  await openSidebar();
  await goalsView.click();
  await page.getByRole('group',{name:'目标视图工具栏',exact:true}).waitFor();
  // The linked Being tool writes to the same Work API. Seed its result for the UI fixture.
  const goal = await page.evaluate(async()=>{
    const work=window.workApp.work;
    const goal=await work.workRequest('goals','POST',{
      title:'社区开放日准备', outcome:'完成志愿者现场使用的网页。',
      acceptanceCriteria:['志愿者能在手机上筛选议程'], status:'active',
    });
    await work.refresh();
    work.openGoals(goal.id);
    return goal;
  });
  const goalOverview=goalView.getByRole('region',{name:'目标总览',exact:true});
  const goalProgress=goalView.getByRole('group',{name:'任务进度',exact:true});
  const versionDisclosure=goalView.getByRole('button',{name:'历史与高级操作',exact:true});
  const goalVersions=goalView.getByRole('region',{name:'目标版本记录',exact:true});
  await goalOverview.getByText('完成志愿者现场使用的网页。',{exact:true}).waitFor();
  assert.equal(await goalProgress.count(),0);
  assert.equal(await goalView.getByRole('region',{name:'关联项目',exact:true}).count(),0);
  await goalView.getByRole('region',{name:'验收条件',exact:true}).getByText('志愿者能在手机上筛选议程',{exact:true}).waitFor();
  await versionDisclosure.click();
  assert.equal(await goalVersions.count(),0);
  await goalView.getByRole('button',{name:'与 Being 一起看',exact:true}).waitFor();
  await versionDisclosure.click();
  await header.getByRole('button',{name:'目标',exact:true}).click();
  const goalRow=goalView.getByRole('button',{name:goal.title,exact:true});
  await goalRow.waitFor();
  await goalRow.locator('xpath=ancestor::li[1]').getByRole('button',{name:`修改「${goal.title}」状态`}).waitFor();
  await page.evaluate(()=>window.workApp.toast(''));
  await page.screenshot({path:path.join(output,'goal-list-light.png')});
  await goalRow.press('Enter');
  await goalOverview.waitFor();
  await page.evaluate(directory=>window.chooseWorkProject(directory),goalDirectory);
  const addingGoalProject=page.waitForResponse(response=>response.url()==='beings://desktop/api/subagent/projects'&&response.request().method()==='POST');
  await goalView.getByRole('button',{name:'添加关联工作',exact:true}).click();
  await createFolderProject(page.getByRole('option',{name:'新建项目',exact:true}));
  const goalProject=await addingGoalProject;
  assert.equal(goalProject.status(),201);
  assert.deepEqual(goalProject.request().postDataJSON(),{name:'Open-Day',directory:goalDirectory,goalId:goal.id});
  assert.equal((await goalProject.json()).goalId,goal.id);
  const goalCreate=goalView.getByRole('button',{name:'「Open-Day」的项目操作',exact:true});
  await goalCreate.waitFor();
  await page.screenshot({path:path.join(output,'goal-detail-light.png')});
  await page.evaluate(()=>{
    const app=window.workApp;
    app.workspace.scenes.configure('Willow','fixture-being');
    app.chatSource='beings://chat/?revision=goal-project';
    app.chatLoading=false;
    const post=app.workspace.post;
    app.workspace.post=message=>{
      if (message.type!=='beings:scene-draft') return post(message);
      window.goalProjectDraft=message;
      queueMicrotask(()=>app.workspace.receive({type:'beings:scene-draft-result',id:message.id,ok:true}));
    };
    window.restoreProjectBridge=()=>{app.workspace.post=post;app.chatSource='';app.changed()};
    app.changed();
  });
  await goalCreate.click();
  await page.getByRole('menu',{name:'项目操作',exact:true}).getByRole('menuitem',{name:'让 Being 安排',exact:true}).click();
  await page.waitForFunction(()=>window.workApp.view==='work' && window.workApp.chatSplitOpen && !!window.goalProjectDraft);
  assert.match(await page.evaluate(()=>window.goalProjectDraft.text),/^帮我在 .*Open-Day.*#project.*创建一个任务：$/);
  await page.evaluate(()=>window.restoreProjectBridge());
  await openWork();
  await goalOverview.waitFor();
  await goalView.getByRole('button',{name:'Open-Day',exact:true}).click();
  await header.getByRole('heading',{name:'Open-Day',exact:true}).waitFor();
  await newItem();
  await editor.getByLabel('标题',{exact:true}).fill('生成可筛选的开放日 HTML 议程');
  await extraProperties.click();
  await editor.getByLabel('执行器',{exact:true}).selectOption('internal');
  await editor.locator('summary').filter({hasText:'要求与验收条件'}).click();
  await editor.getByLabel('验收条件',{exact:true}).fill(agendaCriterion);
  await editor.getByRole('button',{name:'创建任务',exact:true}).click();
  await todo.locator('[data-work-item]').filter({hasText:/生成可筛选的开放日 HTML 议程/}).click();
  await page.getByRole('button',{name:'打开完整任务'}).click();
  await selectMenuAction('任务操作','高级执行设置');
  const goalRun=page.waitForResponse(response=>response.url().endsWith('/runs'));
  await manager.getByRole('button',{name:'直接启动执行',exact:true}).click();
  assert.equal((await goalRun).status(),200);
  const taskDetail=manager.getByRole('region',{name:'任务详情',exact:true});
  await taskDetail.getByRole('button',{name:'agenda.html',exact:true}).waitFor();
  assert.equal(await managedComposer.count(),0);
  await taskDetail.getByRole('button',{name:'agenda.html',exact:true}).click();
  await preview.getByRole('heading',{name:'开放日议程',exact:true}).waitFor();
  await preview.getByLabel('分类',{exact:true}).selectOption('talk');
  await preview.getByText('工作坊',{exact:true}).waitFor({state:'hidden'});
  await page.getByRole('button',{name:'关闭文件预览',exact:true}).click();
  const workPath=page.getByRole('navigation',{name:'上级位置',exact:true});
  await workPath.getByRole('button',{name:'Open-Day',exact:true}).click();
  await header.getByRole('heading',{name:'Open-Day',exact:true}).waitFor();
  await page.getByRole('tablist',{name:'项目视图'}).getByRole('tab',{name:'任务',exact:true}).click();
  await page.screenshot({path:path.join(output,'goal-project-list.png')});
  await review.locator('[data-work-item]').filter({hasText:/生成可筛选的开放日 HTML 议程/}).click();
  await page.getByRole('button',{name:'打开完整任务'}).click();
  await taskDetail.waitFor();
  assert.equal(await managedComposer.count(),0);
  await workPath.getByRole('button',{name:'社区开放日准备',exact:true}).waitFor();
  const taskActions=taskDetail.getByRole('group',{name:'任务操作',exact:true});
  const deliveryArea=taskDetail.getByRole('region',{name:'成果',exact:true});
  const taskProperties=taskDetail.getByRole('region',{name:'执行设置',exact:true});
  await deliveryArea.getByRole('button',{name:'agenda.html',exact:true}).waitFor();
  await deliveryArea.getByText('已交付可按分类筛选的开放日议程。',{exact:true}).filter({visible:true}).waitFor();
  const resultSummary=deliveryArea.locator('summary').filter({hasText:'完整结果'});
  assert.equal(await resultSummary.locator('..').getAttribute('open'),null);
  await resultSummary.click();
  await deliveryArea.getByText('已交付可按分类筛选的开放日议程。',{exact:true}).filter({visible:true}).waitFor();
  assert.equal(await deliveryArea.getByText('打开开放日议程',{exact:true}).getAttribute('href'),null);
  assert.equal(await deliveryArea.getByRole('button',{name:'agenda.html',exact:true}).getAttribute('data-local-file'),path.join(goalDirectory,'agenda.html'));
  assert.equal(await managedComposer.count(),0);
  await page.screenshot({path:path.join(output,'task-result-summary.png')});
  await resultSummary.click();
  await taskDetail.getByRole('button',{name:'任务状态',exact:true}).waitFor();
  assert((await deliveryArea.boundingBox()).y < (await taskActions.boundingBox()).y);
  await page.screenshot({path:path.join(output,'goal-task-detail.png')});
  await selectMenuAction('任务操作','高级执行设置');
  const handoffToggle=taskProperties.locator('summary').filter({hasText:'交付后审核'});
  await handoffToggle.click();
  const handoffForm=taskProperties.getByRole('form',{name:'交付后审核',exact:true});
  await handoffForm.getByLabel('本轮指令',{exact:true}).waitFor();
  await taskProperties.screenshot({path:path.join(output,'task-automation-light.png')});
  await handoffToggle.click();
  await page.evaluate(()=>{window.workApp.theme='dark';window.workApp.changed();});
  await page.locator('html[data-theme="dark"]').waitFor({state:'attached'});
  await page.screenshot({path:path.join(output,'goal-task-detail-dark.png')});
  await page.evaluate(()=>{window.workApp.theme='light';window.workApp.changed();});
  await page.setViewportSize({width:520,height:650});
  await workPath.getByRole('button',{name:'查看上级位置',exact:true}).click();
  await page.getByRole('dialog',{name:'上级位置'}).getByRole('button',{name:'Open-Day',exact:true}).waitFor();
  await page.keyboard.press('Escape');
  assert((await deliveryArea.boundingBox()).y < (await taskActions.boundingBox()).y);
  assert((await deliveryArea.boundingBox()).y < (await taskProperties.boundingBox()).y);
  assert(await taskDetail.evaluate(element=>element.scrollWidth<=element.clientWidth+1));
  await page.screenshot({path:path.join(output,'goal-task-detail-narrow.png')});
  assert((await confirmedWork('contacts')).entries.some(row=>row.town_id==='t_fixture_collaborator'));
  contactDirectoryAvailable=false;
  const failedDirectory=await page.evaluate(async()=>{
    const response=await fetch('beings://desktop/api/contacts');
    return {status:response.status,type:response.headers.get('Content-Type'),body:await response.text()};
  });
  assert.deepEqual(failedDirectory,{status:429,type:'text/plain',body:'raw directory rate limit'});
  await page.setViewportSize({width:1500,height:900});
  await header.getByRole('button',{name:'社区开放日准备',exact:true}).click();
  const projectProgress=goalView.getByRole('region',{name:'关联项目',exact:true});
  const openDayProject=projectProgress.getByRole('listitem').filter({has:page.getByRole('button',{name:'Open-Day',exact:true})});
  const projectRing=openDayProject.getByRole('progressbar');
  await projectRing.waitFor();
  assert.equal(await projectRing.getAttribute('aria-valuetext'),'0 / 1 项已完成');
  const projectDisclosure=projectProgress.getByRole('button',{name:'展开 Open-Day 的任务',exact:true});
  await projectDisclosure.click();
  const agendaTasks=projectProgress.getByRole('list',{name:'Open-Day的任务',exact:true});
  const viewDeliveries=goalView.getByRole('region',{name:'相关成果',exact:true});
  const agendaDelivery=viewDeliveries.getByRole('listitem').filter({has:page.locator('summary').filter({hasText:'生成可筛选的开放日 HTML 议程'})});
  const agendaResult=agendaDelivery.locator(':scope > details > summary');
  {
    const reviewStatus=agendaTasks.locator('li[data-task-stage=review]').filter({has:page.getByRole('button',{name:'生成可筛选的开放日 HTML 议程',exact:true})});
    await reviewStatus.waitFor();
    await agendaResult.click();
    await agendaDelivery.getByRole('button',{name:'预览文件：agenda.html',exact:true}).waitFor();
    await agendaDelivery.getByText('未确认 · v1',{exact:true}).waitFor();
  }
  const chooseExistingProject=async name=>{
    const picker=goalView.getByLabel('已有项目',{exact:true});
    if (!await picker.isVisible()) {
      await goalView.getByRole('button',{name:'添加关联工作',exact:true}).click();
      await page.getByRole('option',{name:'关联已有项目',exact:true}).click();
    }
    const option=picker.getByRole('option',{name,exact:true});
    await picker.selectOption(await option.getAttribute('value'));
  };
  await chooseExistingProject('Design-System');
  const linkingProject=page.waitForResponse(response=>response.url().includes('/api/subagent/projects/')&&response.request().method()==='PATCH');
  await goalView.getByRole('button',{name:'关联项目',exact:true}).click();
  const linkedProject=await linkingProject;
  assert.equal(linkedProject.status(),200);
  assert.deepEqual(linkedProject.request().postDataJSON(),{goalId:goal.id});
  await goalView.getByRole('button',{name:'Design-System',exact:true}).waitFor();
  await app.evaluate(()=>{globalThis.hideImportedProjectRoute=true;});
  const missingProjectResponse=await page.evaluate(async goalId=>{
    const response=await fetch('beings://desktop/api/subagent/projects/codex-project',{
      method:'PATCH', headers:{'Content-Type':'application/json','X-Being-Endpoint':'fixture-being'}, body:JSON.stringify({goalId}),
    });
    return {status:response.status,body:await response.text()};
  },goal.id);
  assert.deepEqual(missingProjectResponse,{status:404,body:'Not found'});
  await app.evaluate(()=>{globalThis.hideImportedProjectRoute=false;});
  for (const id of ['codex-project','deepseek-project']) {
    const linkingImport=page.waitForResponse(response=>response.url()===`beings://desktop/api/subagent/projects/${id}`&&response.request().method()==='PATCH');
    await page.evaluate(({id,goalId})=>window.workApp.work.linkProject(id,goalId),{id,goalId:goal.id});
    const linkedImport=await linkingImport;
    assert.equal(linkedImport.status(),200);
    assert.deepEqual(linkedImport.request().postDataJSON(),{goalId:goal.id});
    assert.equal((await linkedImport.json()).id,id);
  }
  const loadedGoal=await page.evaluate(async id=>{
    const response=await fetch(`beings://desktop/api/work/goals/${id}`,{headers:{'X-Being-Endpoint':'fixture-being'}});
    return {status:response.status,projects:(await response.json()).projects};
  },goal.id);
  assert.equal(loadedGoal.status,200);
  assert(loadedGoal.projects.some(project=>project.id==='codex-project'&&project.goalId===goal.id));
  assert(loadedGoal.projects.some(project=>project.id==='deepseek-project'&&project.goalId===goal.id));
  assert((await page.evaluate(()=>window.workApp.work.projects)).some(project=>project.name==='Town-Client'&&!project.goalId));
  await page.evaluate(async evidence=>{
    const work=window.workApp.work;
    const item=work.snapshot.items.find(row=>row.title==='生成可筛选的开放日 HTML 议程');
    await work.workRequest('items','POST',{title:'补充志愿者签到说明',projectId:item.projectId,stage:'todo'});
    const {resultId,planVersion}=item.executions.at(-1);
    await work.workRequest(`items/${item.id}/criteria`,'POST',{resultId,planVersion,index:0,verdict:'pass',evidence});
    await work.acceptDelivery(item.id,resultId,planVersion);
  },agendaEvidence);
  const agendaStatus=agendaTasks.locator('[data-task-stage="done"]').getByRole('button',{name:/生成可筛选的开放日 HTML 议程/});
  await agendaStatus.waitFor();
  assert.equal(await goalView.getByRole('region',{name:'项目结果',exact:true}).count(),0);
  const goalAgendaFile=agendaDelivery.getByRole('list',{name:'交付文件',exact:true}).getByRole('button',{name:'预览文件：agenda.html',exact:true});
  assert.equal(await goalAgendaFile.getAttribute('data-local-file'),path.join(goalDirectory,'agenda.html'));
  assert.equal(await projectDisclosure.getAttribute('aria-expanded'),'true');
  const progressViewport=page.viewportSize();
  for (const width of [1500,520]) {
    await page.setViewportSize({width,height:650});
    await goalView.evaluate(el=>{el.scrollTop=0;});
    assert(await goalView.evaluate(el=>el.scrollHeight>el.clientHeight));
    const expandedHeading=await projectDisclosure.boundingBox();
    await projectDisclosure.click();
    assert.equal(await projectDisclosure.getAttribute('aria-expanded'),'false');
    await agendaTasks.waitFor({state:'hidden'});
    assert.deepEqual(await projectDisclosure.boundingBox(),expandedHeading);
    await projectDisclosure.press('Enter');
    assert.equal(await projectDisclosure.getAttribute('aria-expanded'),'true');
    await agendaTasks.waitFor();
    assert.deepEqual(await projectDisclosure.boundingBox(),expandedHeading);
  }
  await page.setViewportSize(progressViewport);
  const goalAcceptance=agendaDelivery.locator('summary').filter({hasText:'验收详情'});
  await goalAcceptance.getByText('已验收 · v1',{exact:true}).waitFor();
  assert((await goalAgendaFile.boundingBox()).y < (await goalAcceptance.boundingBox()).y);
  await goalAcceptance.press('Enter');
  const goalChecks=agendaDelivery.getByRole('list',{name:'分项验收',exact:true});
  await goalChecks.getByText(agendaCriterion,{exact:true}).waitFor();
  await goalChecks.getByText('通过',{exact:true}).waitFor();
  await goalChecks.getByText(agendaEvidence,{exact:true}).waitFor();
  const executionNote=agendaDelivery.getByText('已交付可按分类筛选的开放日议程。',{exact:true});
  assert(await executionNote.isHidden());
  await agendaDelivery.locator('summary').filter({hasText:'执行说明'}).click();
  await executionNote.waitFor();
  await agendaDelivery.locator('summary').filter({hasText:'执行说明'}).click();
  const progressFilter=goalView.getByRole('button',{name:'按任务状态筛选',exact:true});
  const chooseGoalStage=async name=>{
    await progressFilter.click();
    await page.getByRole('listbox',{name:'按任务状态筛选',exact:true}).getByRole('option',{name,exact:true}).click();
  };
  await chooseGoalStage('待办');
  await agendaTasks.locator('[data-task-stage="todo"]').getByRole('button',{name:/补充志愿者签到说明/}).waitFor();
  await goalAgendaFile.waitFor();
  {
    await chooseLayout('看板');
    const taskView=goalView.getByRole('region',{name:'任务看板',exact:true});
    await taskView.waitFor();
    assert.equal(await agendaTasks.count(),0);
    if (await agendaResult.locator('..').getAttribute('open') === null) await agendaResult.click();
    await goalAgendaFile.waitFor();
    const viewBox=await taskView.boundingBox();
    assert(viewBox.y+viewBox.height <= (await viewDeliveries.boundingBox()).y);
  }
  await chooseLayout('列表');
  if (await agendaResult.locator('..').getAttribute('open') === null) await agendaResult.click();
  await goalAgendaFile.waitFor();
  await chooseGoalStage('全部');
  await page.mouse.move(0,0);
  await page.screenshot({path:path.join(output,'goal-project-progress-light.png')});
  await page.setViewportSize({width:520,height:650});
  await page.evaluate(()=>{window.workApp.theme='dark';window.workApp.changed();});
  await page.locator('html[data-theme="dark"]').waitFor({state:'attached'});
  assert(await goalView.evaluate(element=>element.scrollWidth<=element.clientWidth));
  await page.screenshot({path:path.join(output,'goal-project-progress-narrow-dark.png')});
  await page.setViewportSize({width:320,height:650});
  assert(await goalView.evaluate(element=>element.scrollWidth<=element.clientWidth));
  await page.evaluate(()=>{window.workApp.theme='light';window.workApp.changed();});
  await page.setViewportSize({width:1500,height:900});
  await goalAgendaFile.click();
  await preview.getByRole('heading',{name:'开放日议程',exact:true}).waitFor();
  await page.getByRole('button',{name:'关闭文件预览',exact:true}).click();
  await openAllTasks();
  await page.setViewportSize({width:1500,height:900});
  await sidebar.getByRole('button',{name:'Town-Client',exact:true}).click();
  assert.equal(await header.getByRole('button',{name:'新建执行会话',exact:true}).count(),0);
  await openSessions();
  await newSession();
  assert.equal(await page.getByLabel('会话项目',{exact:true}).locator('option').filter({hasText:'Open-Day'}).count(),1);
  const composerExecutor=page.getByLabel('执行器',{exact:true});
  await composerExecutor.selectOption('codex');
  await page.getByLabel('发送消息开始工作',{exact:true}).fill('执行器断线后保留这条草稿');
  await app.evaluate(()=>globalThis.setWorkTestReadiness({codex:{available:false},deepseek:{canExecute:false}}));
  await page.evaluate(()=>window.workApp.work.refresh());
  for (const id of ['codex','deepseek']) assert.equal(await composerExecutor.locator('option[value="'+id+'"]').count(),0);
  assert.equal(await composerExecutor.inputValue(),'');
  assert.equal(await page.getByRole('button',{name:'发送',exact:true}).isEnabled(),false);
  assert.equal(await page.getByLabel('发送消息开始工作',{exact:true}).innerText(),'执行器断线后保留这条草稿');
  await sidebar.getByRole('button',{name:'Town-Client',exact:true}).click();
  await newItem();
  const taskExecutor=editor.getByLabel('执行器',{exact:true});
  assert.deepEqual(await taskExecutor.locator('option').evaluateAll(options=>options.map(option=>option.value)),['','internal']);
  await app.evaluate(()=>globalThis.setWorkTestReadiness({}));
  await page.evaluate(()=>window.workApp.work.refresh());
  await taskExecutor.locator('option[value="deepseek"]').waitFor({state:'attached'});
  assert.deepEqual(await taskExecutor.locator('option').evaluateAll(options=>options.map(option=>option.value)),['','internal','codex','deepseek']);
  await editor.getByRole('button',{name:'取消',exact:true}).click();
  await sidebar.getByRole('button',{name:'Codex Product',exact:true}).click();
  await openSessions();
  await sessionList.getByRole('button',{name:/长会话性能检查/}).waitFor();
  const recordedSession=sessionList.getByRole('button',{name:/长会话性能检查/});
  await recordedSession.getByText('已完成',{exact:true}).waitFor();
  const setHistoryStatus=async status=>{
    await app.evaluate((_,value)=>globalThis.setWorkTestStatus('agent_codex_history',value),status);
    // A poll started before this write can still hold the previous task status.
    await page.evaluate(()=>window.workApp.work.refresh({changed:true}));
  };
  await setHistoryStatus('unknown');
  await recordedSession.getByText('同步中',{exact:true}).waitFor();
  await recordedSession.click();
  await header.getByRole('heading',{name:'长会话性能检查',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.workApp.work.selected?.id),'agent_codex_history');
  const activeTurn=page.getByRole('article',{name:'对话轮次',exact:true}).last();
  await activeTurn.locator('.run-activity[data-status="waiting"]').getByText('同步中',{exact:true}).waitFor();
  assert.equal(await activeTurn.locator('[aria-label="Subagent 的消息"], .run-activity').last().getAttribute('data-status'),'waiting');
  const activeUpload=activeTurn.getByRole('img',{name:'Codex 截图.png',exact:true});
  const attachmentBeforeToolResult=await activeUpload.elementHandle();
  await setHistoryStatus('running');
  await activeTurn.locator('.run-activity[data-status="working"]').getByText('正在执行 printf done',{exact:true}).waitFor();
  assert.equal(await activeTurn.locator('[aria-label="Subagent 的消息"], .run-activity').last().getAttribute('data-status'),'working');
  assert.equal(await activeTurn.locator('.run-activity.running').count(),1);
  assert.equal(await activeUpload.evaluate((image,previous)=>image===previous,attachmentBeforeToolResult),true,'a tool result above the message preserves its attachment');
  await setHistoryStatus('done');
  await activeTurn.locator('.run-activity.running').waitFor({state:'detached'});
  const replyBox=page.getByRole('textbox',{name:'继续与子智能体对话',exact:true});
  await replyBox.fill('保留草稿直至运行状态明确');
  const runForm=replyBox.locator('xpath=ancestor::form');
  for (const [status,label] of Object.entries({queued:'排队中',running:'执行中',unknown:'状态待核对',done:'已完成',
    failed:'执行失败',cancelled:'已取消',interrupted:'已中断',budget_exhausted:'已达限额',timeout:'已超时'})) {
    await setHistoryStatus(status);
    const frame=runForm.locator('..');
    await frame.getByRole('status',{name:'运行状态'}).filter({hasText:label}).waitFor();
    const active=['queued','running'].includes(status);
    assert.equal(await runForm.getByRole('button',{name:/^(停止本轮运行|撤回排队的运行)$/}).count(),Number(active),label);
    assert.equal(await runForm.getByRole('button',{name:'重试这次运行',exact:true}).count(),Number(!active && !['done','unknown'].includes(status)),label);
    if(status==='unknown') {
      assert.equal(await page.getByRole('group',{name:'会话操作'}).getByRole('button',{name:'重新核对',exact:true}).isEnabled(),true);
      assert.equal(await runForm.getByRole('button',{name:'发送',exact:true}).isEnabled(),false);
      await replyBox.press('Enter');
      assert.equal(await replyBox.innerText(),'保留草稿直至运行状态明确');
    }
    assert.equal(await frame.getByRole('status',{name:'运行状态'}).innerText(),label);
    await frame.screenshot({path:path.join(output,'session-'+status+'.png'),animations:'disabled'});
  }
  await setHistoryStatus('done');
  await sidebar.getByRole('button',{name:'Town-Client',exact:true}).click();
  const child = await page.evaluate(async () => {
    const work=window.workApp.work;
    const create=(title,parentId='')=>work.workRequest('items','POST',{
      title,description:'',projectId:work.projectId,executor:'internal',
      stage:'todo',priority:'none',labels:[],dueDate:'',parentId,
    });
    const parent=await create('整理交付报告');
    const child=await create('核对归档报告',parent.id);
    const summary=await create('汇总验收状态');
    const rule={executor:'internal',instruction:'汇总交付并回报'};
    await work.workRequest(`items/${parent.id}/automation`,'POST',{
      scene_id:'scene-main',wakeup:{...rule,kind:'children_done'},
    });
    await work.workRequest(`items/${summary.id}/automation`,'POST',{
      scene_id:'scene-main',wakeup:{...rule,kind:'task_done',itemId:child.id},
    });
    await work.refresh();
    return child;
  });
  await page.getByRole('tablist',{name:'项目视图'}).getByRole('tab',{name:'任务',exact:true}).click();
  await setTaskSearch(child.title);
  const childRow=taskList.locator('[data-work-item="'+child.id+'"]');
  await childRow.waitFor();
  assert.equal(await taskList.locator('[data-work-item]').count(),1);
  await page.setViewportSize({width:460,height:720});
  await page.locator('[data-compact="true"]').filter({has:manager}).waitFor();
  assert(await taskList.evaluate(element=>element.scrollWidth===element.clientWidth));
  await childRow.press('Enter');
  await page.getByRole('button',{name:'打开完整任务'}).click();
  await header.getByRole('heading',{name:child.title,exact:true}).waitFor();
  await openResults();
  const artifactList=results;
  const resultPreview=artifactList.getByRole('region',{name:'成果详情',exact:true});
  await artifactList.getByRole('button',{name:'预览文件：handoff.MD',exact:true}).waitFor();
  assert(await artifactList.evaluate(element=>element.scrollWidth===element.clientWidth));
  await page.screenshot({path:path.join(output,'recent-artifacts-narrow.png')});
  await page.setViewportSize({width:320,height:680});
  assert(await artifactList.evaluate(element=>element.scrollWidth===element.clientWidth));
  await page.setViewportSize({width:460,height:720});
  const agendaFile=artifactList.locator('article[data-result-id="sub_goal_agenda"]').getByRole('button',{name:'预览文件：agenda.html',exact:true});
  assert.equal(await agendaFile.getAttribute('data-local-file'),path.join(goalDirectory,'agenda.html'));
  await agendaFile.click();
  await preview.getByRole('heading',{name:'开放日议程'}).waitFor();
  await page.getByRole('button',{name:'关闭文件预览',exact:true}).click();
  await agendaFile.click({button:'right'});
  await page.getByRole('menu',{name:'文件操作',exact:true}).getByRole('menuitem',{name:'查看所属成果',exact:true}).click();
  await resultPreview.getByRole('button',{name:'查看执行记录',exact:true}).click();
  await page.getByRole('article',{name:'对话轮次',exact:true}).getByText('已交付可按分类筛选的开放日议程。',{exact:true}).waitFor();
  await openResults();
  await artifactList.waitFor();
  await page.setViewportSize({width:1440,height:900});
  const dates=await artifactList.locator('article[data-result-id] time').evaluateAll(rows=>rows.map(row=>row.dateTime));
  assert.deepEqual(dates,[...dates].sort().reverse());
  await page.screenshot({path:path.join(output,'recent-artifacts-wide.png')});
  const workflowItemId=await page.evaluate(async()=>{
    const work=window.workApp.work;
    const project=work.projects.find(row=>row.name==='Town-Client');
    await work.workRequest(`projects/${project.id}`,'PATCH',{
      executor:'internal',instruction:'提供官网浏览器预览',handoff:{executor:'internal',instruction:'核对检查点工作'},portalCallback:true,
    },'subagent');
    const item=await work.workRequest('items','POST',{
      title:'检查点流程验证',description:'',projectId:project.id,executor:'internal',stage:'todo',priority:'none',labels:[],dueDate:'',parentId:'',
      acceptanceCriteria:['浏览器可打开交付页面'],
    });
    await work.workRequest(`items/${item.id}/runs`,'POST',{scene_id:'scene-main'});
    await work.refresh();
    work.select(item.id);
    return item.id;
  });
  const checkpoints=taskDetail.getByRole('list',{name:'执行检查点',exact:true});
  await taskDetail.getByRole('button', {name: '验收 v1', exact: true}).waitFor();
  await app.evaluate((_, id) => globalThis.setPendingReviewReceipt(id, true), workflowItemId);
  await page.evaluate(() => window.workApp.work.refresh());
  await taskDetail.getByRole('button', { name: '查询原派发' }).waitFor();
  assert.equal(await taskDetail.getByRole('button', { name: '验收 v1' }).count(), 0);
  await app.evaluate((_, id) => globalThis.setPendingReviewReceipt(id, false), workflowItemId);
  await page.evaluate(() => window.workApp.work.refresh());
  await taskDetail.getByRole('button', { name: '验收 v1' }).waitFor();
  assert(!(await checkpoints.isVisible()));
  await selectMenuAction('任务操作','高级执行设置');
  await taskDetail.locator('summary').filter({hasText:'执行检查点'}).click();
  await checkpoints.getByText('已送达',{exact:true}).waitFor();
  await checkpoints.getByText('待审阅',{exact:true}).waitFor();
  assert(received.some(request=>request.path==='/api/subagent/results'&&JSON.parse(request.body).workflow?.work_id===workflowItemId));
  await page.screenshot({path:path.join(output,'orchestrated-task-checkpoints.png')});
  const workerChecks = taskDetail.getByRole('region', {name:'分项验收', exact:true});
  const checksToggle = workerChecks.getByRole('button',{name:/^分项验收/});
  if (await checksToggle.getAttribute('aria-expanded') === 'false') await checksToggle.click();
  await workerChecks.getByRole('button', {name:'记录结论'}).click();
  await workerChecks.getByLabel('核对结论').selectOption('fail');
  await workerChecks.getByLabel('核对依据').fill('缺少可打开的交付页面。');
  await workerChecks.getByRole('button', {name:'保存结论'}).click();
  await workerChecks.getByRole('button', {name:'起草返工意见（1 项）'}).click();
  assert.equal(await page.evaluate(()=>window.workApp.work.selected.id),'sub_checkpoint_worker');
  assert.match(await page.getByRole('textbox',{name:'继续与子智能体对话'}).innerText(),/缺少可打开的交付页面/);
  // The draft appears while the selected worker's last turn is still being verified.
  await runForm.locator('..').getByRole('status',{name:'运行状态'}).filter({hasText:'已完成'}).waitFor();
  assert(await sendRevision.isEnabled());
  await backToTask();
  if (await checksToggle.getAttribute('aria-expanded') === 'false') await checksToggle.click();
  await workerChecks.getByRole('button',{name:'退回',exact:true}).click();
  await workerChecks.getByLabel('核对结论').selectOption('pass');
  await workerChecks.getByLabel('核对依据').fill('已重新核对执行器的首版交付。');
  await workerChecks.getByRole('button',{name:'保存结论'}).click();
  const workerReceipt = (await confirmedWork('item',{item_id:workflowItemId})).executions.find(run=>run.taskId==='sub_checkpoint_worker');
  const [acceptedWorker] = await Promise.all([
    page.waitForResponse(res=>res.url().endsWith('/' + workflowItemId + '/acceptance') && res.request().method()==='POST'),
    taskDetail.getByRole('button',{name:'验收 v1',exact:true}).click(),
  ]);
  assert.equal(acceptedWorker.request().postDataJSON().resultId,workerReceipt.resultId);
  assert.equal(acceptedWorker.status(),200);
  await taskDetail.getByRole('region',{name:'成果',exact:true}).getByText('已验收',{exact:true}).waitFor();
  // Use the same @work command handler as the main conversation. The open panel must
  // reflect each commit even with the fallback polling timer disabled.
  await page.evaluate(()=>window.workApp.toast(''));
  await page.evaluate(()=>{
    const app=window.workApp;
    app.workspace.scenes.configure('Willow','fixture-being');
    app.chatSource='beings://chat/?revision=website-work-fixture';
    app.chatLoading=false;
    window.statusShareRequests=[];
    const post=app.workspace.post;
    app.workspace.post=message=>{
      if(message.type!=='beings:scene-draft') return post(message);
      window.statusShareRequests.push(message);
      queueMicrotask(()=>app.workspace.receive({type:'beings:scene-draft-result',id:message.id,ok:true}));
    };
    app.changed();
  });
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now()+1000));
  const command = confirmedWork;
  const websiteDirectory=path.join(root,'产品官网');
  await mkdir(websiteDirectory);
  const website=await page.evaluate(directory=>window.workApp.work.request('',{directory},'projects'),websiteDirectory);
  const splitRef=await app.evaluate(()=>globalThis.fixtureSplit({ title:'产品官网交付',body:'【范围选择】\n页面结构\n可选：单页 ／ 多页\n已选：单页\n\n【纳入的步骤】\n首页、案例、下载\n\n【执行方式】\n先建成待办。' }));
  const websiteGoal=await command('create-goal',{splitRef,title:'搭建产品官网',outcome:'可预览的产品官网',acceptanceCriteria:['首页可打开'],status:'active'});
  await command('link-project',{project_id:website.id,goal_id:websiteGoal.id});
  const websiteFields={splitRef,description:'',projectId:website.id,executor:'internal',stage:'todo',priority:'none',labels:[],dueDate:'',parentId:''};
  const homeSpec=[
    '首页使用现有的产品素材，包含产品介绍、应用案例与下载入口，检查桌面和手机两种宽度。',
    '产品介绍需要让首次访问的用户理解产品面向的行业与使用场景，保留产品名称和入口文案。',
    '案例页给出一张建筑效果图，说明场景、渲染方式与交付效果，并提供返回首页的链接。',
    '站内页面、图片和样式均使用相对路径，将整个目录移动到另一台电脑后仍可离线预览。',
    '逐一点击导航、案例和返回入口，记录打开的页面，在交付说明中提供文件清单与复查结果。',
    '交付前重新解压压缩包，核对两页标题、案例图片与链接；交付清单应包含页面、资源和预览说明。',
  ].join('\n');
  const legacyCriterion='在一台断网的电脑上解压交付包，打开首页，点击案例入口并返回首页。再将窗口缩窄至手机宽度，确认两页的导航仍可操作，所有按钮文字都显示完整。';
  const home=await command('create',{...websiteFields,title:'制作产品首页',description:'交付可离线预览的首页与应用案例页，两页可以往返。',specification:homeSpec,acceptanceCriteria:['C1 首页与案例页可往返（必选，Being 核验）：能进入案例并返回首页。通过条件：点击两个入口。','C2（必选，人工确认）：移动端无横向溢出',legacyCriterion]});
  const cases=await command('create',{...websiteFields,title:'整理案例展示',parentId:home.id,quote:'首页、案例、下载'});
  const [invalidQuote]=await Promise.all([
    page.waitForResponse(res=>res.url()==='beings://desktop/api/work/items' && res.request().method()==='POST'),
    page.evaluate(fields=>window.workApp.work.workRequest('items','POST',fields,'work',{sceneId:'scene-main'}).catch(()=>{}),
      {...websiteFields,title:'摘录校验',quote:'没有出现在方案中的要求'}),
  ]);
  assert.equal(invalidQuote.request().headers()['x-work-scene'],'scene-main');
  assert.equal(invalidQuote.status(),400);
  assert.match(invalidQuote.headers()['content-type'],/application\/json/);
  assert.match((await invalidQuote.json()).error,/逐字引用/);
  const download=await command('create',{...websiteFields,title:'制作下载入口',executor:'codex'});
  await page.clock.runFor(100);
  await openAllTasks();
  const websiteList=taskList.getByRole('region',{name:'产品官网',exact:true});
  await websiteList.locator('[data-work-item="'+home.id+'"]').waitFor();
  await command('update',{...websiteFields,item_id:cases.id,title:cases.title,parentId:home.id,stage:'blocked',executor:'deepseek'});
  await page.clock.runFor(100);
  await websiteList.locator('[data-task-stage="blocked"] [data-work-item="'+cases.id+'"]').waitFor();
  const websiteGroupToggle=websiteList.getByRole('heading').getByRole('button');
  const townGroup=taskList.getByRole('region',{name:'Town-Client',exact:true});
  await websiteGroupToggle.press('Space');
  assert.equal(await websiteGroupToggle.getAttribute('aria-expanded'),'false');
  assert(await websiteList.getByRole('list').isHidden());
  assert(await townGroup.getByRole('list').isVisible());
  await setTaskSearch('整理案例展示');
  await websiteList.locator('[data-task-stage="blocked"] [data-work-item="'+cases.id+'"]').waitFor();
  await websiteGroupToggle.click();
  assert(await websiteList.getByRole('list').isHidden());
  await setTaskSearch('');
  assert.equal(await websiteGroupToggle.getAttribute('aria-expanded'),'false');
  await websiteList.getByRole('button',{name:'进入项目「产品官网」',exact:true}).click();
  await header.getByRole('heading',{name:'产品官网',exact:true}).waitFor();
  await openAllTasks();
  assert.equal(await websiteGroupToggle.getAttribute('aria-expanded'),'false');
  await websiteGroupToggle.press('Enter');
  await websiteList.locator('[data-task-stage="blocked"] [data-work-item="'+cases.id+'"]').waitFor();
  await openSidebar();
  const filterProjects=drawerSearch;
  if (!await filterProjects.isVisible()) await sidebar.getByRole('button',{name:'搜索',exact:true}).click();
  assert.equal(await filterProjects.evaluate(el=>getComputedStyle(el).borderTopWidth),'0px');
  await filterProjects.fill('整理案例展示');
  assert.match(await sidebar.getByRole('button',{name:'整理案例展示',exact:true}).getAttribute('aria-description'),/已阻塞/);
  assert.equal(await sidebar.getByRole('button',{name:'Town-Client',exact:true}).count(),0);
  await filterProjects.fill('不存在的项目名称');
  await sidebar.getByText('没有搜索结果',{exact:true}).waitFor();
  await sidebar.getByRole('button',{name:'清除搜索',exact:true}).click();
  assert(await filterProjects.evaluate(input=>document.activeElement===input));
  const websiteSidebar = sidebar.getByRole('navigation', { name: '项目列表' }).getByRole('button', { name: '产品官网', exact: true });
  const projectList = sidebar.getByRole('navigation', { name: '项目列表' });
  assert.equal(await projectList.locator('[data-work-tree-item="'+cases.id+'"]').count(), 0);
  await page.screenshot({path:path.join(output,'website-project-list.png')});
  await websiteSidebar.click();
  assert.equal(await taskList.locator('[data-work-item]').count(),3);
  await taskList.getByRole('region',{name:'已阻塞',exact:true}).locator('[data-work-item="'+cases.id+'"]').waitFor();
  await command('automate',{item_id:download.id,wakeup:{kind:'task_done',itemId:home.id,enabled:true,executor:'internal',instruction:'首页完成后核对下载入口'}});
  await page.clock.runFor(100);
  await setTaskSearch('离线预览');
  await chooseLayout('看板');
  const board=manager.getByRole('region',{name:'任务看板',exact:true});
  await board.locator('[data-work-item="'+home.id+'"]').waitFor();
  assert.equal(await board.locator('[data-work-item]').count(),1);
  await page.getByRole('button',{name:'清除关键词',exact:true}).waitFor();
  await header.getByRole('heading',{name:'产品官网',exact:true}).waitFor();
  await setTaskSearch('');
  const todoLane=board.getByRole('region',{name:'待办',exact:true});
  const homeCard=board.locator('[data-work-item="'+home.id+'"]');
  await homeCard.click();
  await page.getByRole('button',{name:'打开完整任务'}).click();
  await header.getByRole('heading',{name:home.title,exact:true}).waitFor();
  await header.getByRole('button',{name:'返回上一页',exact:true}).click();
  await todoLane.locator('[data-work-item="'+home.id+'"]').waitFor();
  assert.equal(await board.getByRole('button',{name:/新建任务$/}).count(),0);
  await newItem();
  const laneEditor=page.getByRole('dialog',{name:'新建任务',exact:true});
  assert.equal(await laneEditor.getByRole('button',{name:'项目',exact:true}).getAttribute('data-value'),website.id);
  await laneEditor.getByRole('button',{name:'取消',exact:true}).click();
  const boardHandle=homeCard.locator('xpath=ancestor::li[1]').locator('[data-task-drag-handle]');
  const destinationLane=board.locator('[data-board-lane="in_progress"]');
  const dropTarget=destinationLane.locator(':scope > header');
  const transfer=await page.evaluateHandle(()=>new DataTransfer());
  await boardHandle.dispatchEvent('dragstart',{dataTransfer:transfer});
  await dropTarget.dispatchEvent('dragover',{dataTransfer:transfer});
  await destinationLane.locator('xpath=self::*[@data-group-target]').waitFor();
  const [boardMove]=await Promise.all([
    page.waitForResponse(res=>res.url().endsWith('/api/work/items/batch') && res.request().method()==='POST'),
    dropTarget.dispatchEvent('drop',{dataTransfer:transfer}),
  ]);
  await transfer.dispose();
  assert.equal(boardMove.status(),200);
  assert.deepEqual(boardMove.request().postDataJSON(),{ids:[home.id],stage:'in_progress'});
  await board.locator('[data-board-lane="in_progress"] [data-work-item="'+home.id+'"]').waitFor();
  const changeBoardStage=async stage=>{
    await homeCard.click({button:'right'});
    await page.getByRole('menuitem',{name:'更改分组…',exact:true}).click();
    await page.getByRole('listbox',{name:'更改分组',exact:true}).locator('[data-value="'+stage+'"]').click();
  };
  await changeBoardStage('review');
  await board.locator('[data-board-lane="review"] [data-work-item="'+home.id+'"]').waitFor();
  await changeBoardStage('todo');
  await todoLane.locator('[data-work-item="'+home.id+'"]').waitFor();
  await page.screenshot({path:path.join(output,'work-board-project.png'),animations:'disabled'});
  await page.evaluate(()=>{window.workApp.theme='dark';window.workApp.changed();});
  await page.locator('html[data-theme="dark"]').waitFor({state:'attached'});
  await board.screenshot({path:path.join(output,'work-board-dark.png'),animations:'disabled'});
  await page.evaluate(()=>{window.workApp.theme='light';window.workApp.changed();});
  await displaySettings.click();
  await displayMenu.screenshot({path:path.join(output,'work-board-menu.png')});
  await viewMode.getByRole('radio',{name:'看板',exact:true}).focus();
  await page.keyboard.down('ArrowRight');
  await page.clock.runFor(50);
  await page.keyboard.up('ArrowRight');
  assert.equal(await viewMode.getByRole('radio',{name:'列表',exact:true}).getAttribute('aria-checked'),'true');
  await page.keyboard.press('Escape');
  await command('automate',{item_id:download.id,wakeup:{kind:'task_done',itemId:home.id,enabled:false,executor:'internal',instruction:'首页完成后核对下载入口'}});
  await page.clock.runFor(100);
  await setTaskFilter('projectId','');
  await chooseLayout('列表');
  await taskList.locator('[data-work-item="'+home.id+'"]').click();
  await page.getByRole('button',{name:'打开完整任务'}).click();
  const splitChat=page.locator('#toggle-split-chat');
  await page.emulateMedia({reducedMotion:'reduce'});
  if(await splitChat.getAttribute('aria-expanded')==='false') await splitChat.click();
  await page.clock.runFor(400);
  await page.waitForFunction(()=>{
    const chat=document.querySelector('#chat-view').getBoundingClientRect();
    const work=document.querySelector('#place-panel').getBoundingClientRect();
    return work.left>=chat.right && Math.abs(work.top-chat.top)<=1 && work.right>=innerWidth-10;
  });
  const subtasks=taskDetail.getByRole('region',{name:'子任务',exact:true});
  const taskOverview=taskDetail.getByRole('region',{name:'任务要求',exact:true});
  assert((await taskActions.boundingBox()).y < (await taskOverview.boundingBox()).y);
  await page.screenshot({path:path.join(output,'website-detail-reading-order.png'),animations:'disabled'});
  await page.emulateMedia({reducedMotion:null});
  assert((await taskOverview.innerText()).includes(homeSpec));
  await header.getByRole('heading',{name:home.title,exact:true}).scrollIntoViewIfNeeded();
  await subtasks.getByRole('button',{name:/整理案例展示/}).waitFor();
  const criteriaList=taskDetail.getByRole('list',{name:'验收条件',exact:true});
  await criteriaList.getByText('首页与案例页可往返',{exact:true}).waitFor();
  await criteriaList.getByText('Being 核验',{exact:true}).waitFor();
  await criteriaList.getByText('点击两个入口。',{exact:false}).waitFor();
  assert.equal(await criteriaList.getByText('C2',{exact:true}).count(),1);
  await criteriaList.getByText('移动端无横向溢出',{exact:true}).waitFor();
  await criteriaList.getByText(legacyCriterion,{exact:true}).waitFor();
  await page.clock.runFor(200);
  await criteriaList.screenshot({path:path.join(output,'website-acceptance-expanded.png')});
  const splitHistory=taskDetail.locator('details[data-task-history]');
  if (await splitHistory.getAttribute('open') === null) await splitHistory.locator(':scope > summary').click();
  const splitRecord=taskDetail.getByRole('region',{name:'方案确认记录'});
  await splitRecord.getByText('查看方案详情与选择').click();
  await splitRecord.getByText(/已选：单页/).waitFor();
  await splitRecord.getByRole('button',{name:/整理案例展示.*已阻塞/}).waitFor();
  await splitRecord.screenshot({path:path.join(output,'website-work-split-record.png')});
  const routing=taskDetail.getByRole('region',{name:'执行设置',exact:true});
  await selectMenuAction('任务操作','高级执行设置');
  const routingFacts = await routing.locator('dl').boundingBox();
  const routingActions = await routing.getByRole('group',{name:'执行操作'}).boundingBox();
  assert(routingActions.y >= routingFacts.y + routingFacts.height);
  assert.equal(await routing.locator('[data-task-directory]').count(),1);
  assert.equal(await routing.locator('[data-task-directory] bdi').isVisible(),false);
  assert.equal((await routing.innerText()).includes('下次启动或续跑时生效'),false);
  await routing.getByRole('button',{name:'复制项目路径'}).click();
  assert.equal(await app.evaluate(()=>globalThis.workCopied),await routing.locator('[data-task-directory] bdi').textContent());
  await routing.screenshot({path:path.join(output,'task-routing-wide.png'),animations:'disabled'});
  await routing.getByRole('button',{name:'起草办理方案',exact:true}).click();
  const lastDraft=()=>page.evaluate(()=>window.statusShareRequests.at(-1));
  assert((await lastDraft()).text.includes(home.id+'#plan'));
  assert.equal((await lastDraft()).sceneId,'scene-main');
  assert.equal(await routing.getByRole('button',{name:/^(编辑执行计划|任务编排)$/}).count(),0);
  const parentRecord=await confirmedWork(home.id);
  assert.equal(parentRecord.child_count,1);
  const children=await confirmedWork('cli task get --input',{item_id:home.id,section:'children'});
  assert.equal(children.entries[0].id,cases.id);
  const childRecord=await page.evaluate(id=>window.workApp.work.workRequest('items/'+id),cases.id);
  assert.equal(childRecord.parentId,home.id);
  const subtaskSummaries=await command('read-item',{item_id:home.id,section:'subtasks'});
  assert.deepEqual(subtaskSummaries.entries.map(row=>row.id),[cases.id]);
  await command('update',{...websiteFields,item_id:home.id,title:home.title,stage:'in_progress'});
  await command('update',{...websiteFields,item_id:cases.id,title:cases.title,parentId:home.id,stage:'review'});
  await page.clock.runFor(100);
  await taskDetail.getByRole('button',{name:'让 Being 查看进度',exact:true}).waitFor();
  assert.equal(await taskDetail.getByRole('button',{name:'任务状态',exact:true}).getAttribute('data-value'),'in_progress');
  await splitRecord.getByRole('button',{name:/整理案例展示.*待验收/}).waitFor();
  assert.equal(await splitChat.getAttribute('aria-expanded'),'true');
  const scope=await page.evaluate(()=>window.workApp.workspace.scenes.current.scope);
  assert(scope.includes(website.id) && scope.includes(home.id) && scope.includes('状态 进行中'));
  await header.getByRole('button',{name:websiteGoal.title,exact:true}).click();
  const websiteTaskDisclosure=goalView.getByRole('button',{name:'展开 产品官网 的任务',exact:true});
  if (await websiteTaskDisclosure.getAttribute('aria-expanded') === 'false') await websiteTaskDisclosure.click();
  const goalProjectTasks=goalView.getByRole('list',{name:'产品官网的任务',exact:true});
  await goalProjectTasks.locator('[data-task-stage=review] [data-work-item="'+cases.id+'"]').waitFor();
  await command('update',{...websiteFields,item_id:download.id,title:download.title,stage:'blocked'});
  await page.clock.runFor(100);
  await goalProjectTasks.locator('[data-task-stage=blocked] [data-work-item="'+download.id+'"]').click();
  await header.getByRole('heading',{name:download.title,exact:true}).waitFor();
  assert.equal(await routing.getByRole('group',{name:'执行操作'}).isVisible(),false);
  await command('update',{...websiteFields,item_id:download.id,title:download.title,stage:'todo'});
  await page.clock.runFor(100);
  await header.getByRole('button',{name:websiteGoal.title,exact:true}).click();
  const websiteGoalTasks=goalView.getByRole('list',{name:'产品官网的任务',exact:true});
  assert.equal(await websiteGoalTasks.locator('[data-work-item]').count(),3);
  if (await versionDisclosure.getAttribute('aria-expanded') === 'false') await versionDisclosure.click();
  await goalView.getByRole('button',{name:'让 Being 编排',exact:true}).click();
  assert((await lastDraft()).text.includes(websiteGoal.id+'#plan'));
  await goalView.getByRole('button',{name:'任务编排',exact:true}).waitFor();
  await chooseGoalStage('待验收');
  assert.equal(await websiteGoalTasks.locator('[data-work-item]').count(),1);
  await chooseLayout('看板');
  const goalBoard=goalView.getByRole('region',{name:'任务看板',exact:true});
  assert.equal(await goalBoard.locator('[data-board-lane]').count(),1);
  await goalBoard.getByRole('region',{name:'待验收',exact:true}).getByRole('button',{name:cases.title,exact:true}).waitFor();
  await chooseLayout('列表');
  await goalView.getByRole('button',{name:'与 Being 一起看',exact:true}).click();
  assert((await lastDraft()).text.includes('待验收'));
  assert((await lastDraft()).text.includes(websiteGoal.id+'#read'));
  await chooseGoalStage('待办');
  // Pausing auto-start keeps the prerequisite. Remove it before finishing the task manually.
  await assert.rejects(command('update',{...websiteFields,item_id:download.id,title:download.title,stage:'done'}),/等待「制作产品首页」验收完成/);
  await command('automate',{item_id:download.id,wakeup:null});
  await command('update',{...websiteFields,item_id:download.id,title:download.title,stage:'done'});
  await page.clock.runFor(100);
  await goalView.getByText('当前没有「待办」的任务。',{exact:true}).waitFor();
  await chooseGoalStage('全部');
  await websiteGoalTasks.locator('[data-task-stage=done] [data-work-item="'+download.id+'"]').waitFor();
  assert.equal(await goalProgress.getByRole('progressbar').getAttribute('aria-valuetext'),'1 / 2 项已完成');
  await page.screenshot({path:path.join(output,'website-goal-tasks.png')});
  await websiteGoalTasks.getByRole('button',{name:/整理案例展示/}).click();
  await header.getByRole('button',{name:'返回上一页',exact:true}).click();
  await websiteGoalTasks.waitFor();
  await splitChat.click();
  await page.setViewportSize({width:460,height:800});
  // Wait until the split pane finishes collapsing before measuring the narrow layout.
  await page.waitForFunction(el=>el.scrollWidth===el.clientWidth,await goalView.elementHandle());
  await chooseLayout('看板');
  assert(await goalBoard.evaluate(el=>el.scrollWidth>el.clientWidth));
  assert(await goalView.evaluate(el=>el.scrollWidth===el.clientWidth));
  assert(await goalBoard.evaluate(el=>{
    const lane=el.querySelector('section:has([data-work-item])').getBoundingClientRect();
    const bounds=el.getBoundingClientRect();
    return lane.left>=bounds.left-1 && lane.right<=bounds.right+1;
  }));
  await goalBoard.screenshot({path:path.join(output,'work-board-narrow.png')});
  await chooseLayout('列表');
  await page.clock.resume();
  await page.locator('#work-session-navigation').waitFor({state:'hidden'});
  const inlineProjectProgress = goalView.locator('[data-work-progress="project"]').first();
  assert(await inlineProjectProgress.evaluate(ring => {
    const bounds = ring.getBoundingClientRect();
    const name = ring.closest('li').querySelector('button').getBoundingClientRect();
    return Math.abs(bounds.top + bounds.height / 2 - name.top - name.height / 2) < 1;
  }), 'project progress stays next to its name');
  await page.screenshot({path:path.join(output,'website-goal-narrow.png')});
  await page.getByRole('button',{name:'目标操作',exact:true}).click();
  const goalActions=page.getByRole('menu',{name:'目标操作',exact:true});
  await goalActions.waitFor();
  await goalView.evaluate(el=>{el.scrollTop+=24;});
  await goalActions.waitFor({state:'hidden'});
  // The click scrolls the button back into view. Its queued scroll event must not dismiss the menu.
  await selectMenuAction('目标操作','编辑目标');
  const editGoal=page.getByRole('dialog',{name:'编辑目标'});
  const longOutcome=homeSpec.repeat(2);
  await editGoal.getByLabel('预期结果').fill(longOutcome);
  await editGoal.getByRole('button',{name:'保存修改'}).click();
  const outcomeRegion=goalView.getByRole('region',{name:'预期结果',exact:true});
  await outcomeRegion.getByText(longOutcome,{exact:true}).waitFor();
  assert.equal(await outcomeRegion.innerText(),longOutcome);
  if (await versionDisclosure.getAttribute('aria-expanded') === 'false') await versionDisclosure.click();
  await goalVersions.getByText(websiteGoal.outcome,{exact:true}).waitFor();
  await versionDisclosure.click();
  assert(await goalView.evaluate(el=>el.scrollWidth===el.clientWidth));
  await page.setViewportSize({width:1440,height:900});
  await header.getByRole('heading',{name:websiteGoal.title,exact:true}).waitFor();
  await goalView.screenshot({path:path.join(output,'website-goal-summary.png')});
  await header.getByRole('button',{name:'目标',exact:true}).click();
  const indexedGoal=goalView.getByRole('button',{name:websiteGoal.title,exact:true});
  const completion=indexedGoal.locator('xpath=ancestor::li[1]').getByRole('button',{name:`修改「${websiteGoal.title}」状态`,exact:true});
  assert.equal(await completion.getAttribute('aria-description'),'未完成 · 1 / 2 项已完成');
  await goalView.screenshot({path:path.join(output,'website-goal-index.png')});
  const [attentionResponse]=await Promise.all([
    page.waitForResponse(res=>res.url()==='beings://desktop/api/work/attention' && res.request().method()==='GET'),
    (async()=>{
      await openJudgments();
      await page.evaluate(()=>window.workApp.work.workRequest('attention'));
    })(),
  ]);
  assert.equal(attentionResponse.status(),200);
  const attentionItems=await confirmedWork('attention');
  assert.deepEqual(await attentionResponse.json(),attentionItems);
  const judgments=page.getByRole('region',{name:'待我处理的任务',exact:true});
  const judgmentFilter=judgments.getByRole('radiogroup',{name:'筛选待处理事项'});
  await judgments.locator('[data-work-item]').first().waitFor();
  assert.deepEqual(await judgments.locator('[data-work-item]').evaluateAll(rows=>rows.map(row=>row.dataset.workItem)),attentionItems.map(row=>row.id));
  const question=await command('ask',{item_id:cases.id,prompt:'首页案例使用哪种布局？',options:['双列','单列']});
  const decide=judgments.getByRole('region',{name:question.prompt});
  await judgmentFilter.getByRole('radio',{name:'待答复',exact:true}).click();
  assert.deepEqual(await judgments.locator('[data-work-item]').evaluateAll(rows=>rows.map(row=>row.dataset.workItem)),[cases.id]);
  await header.getByRole('button',{name:'与 Being 一起看'}).click();
  assert.match((await lastDraft()).text,/待答复的问题/);
  const caseJudgment=judgments.locator('[data-work-item="'+cases.id+'"]');
  await caseJudgment.click();
  await decide.getByRole('button',{name:'暂缓',exact:true}).click();
  await judgments.getByText('当前没有待答复的事项').waitFor();
  await judgmentFilter.getByRole('radio',{name:/已暂缓/}).click();
  await header.getByRole('button',{name:'与 Being 一起看'}).click();
  assert.match((await lastDraft()).text,/已暂缓的问题/);
  await caseJudgment.click();
  await decide.getByRole('button',{name:'继续处理'}).click();
  await judgmentFilter.getByRole('radio',{name:'待答复',exact:true}).click();
  await caseJudgment.click();
  await decide.getByRole('button',{name:'双列',exact:true}).click();
  await decide.getByLabel('你的答复').focus();
  assert.equal(await decide.getByLabel('你的答复').inputValue(),'双列');
  await decide.getByLabel('你的答复').fill('桌面双列，移动端单列。');
  await decide.screenshot({path:path.join(output,'work-attention-answer.png')});
  await decide.getByRole('button',{name:'提交答复'}).click();
  await decide.waitFor({state:'hidden'});
  await judgmentFilter.getByRole('radio',{name:'全部',exact:true}).click();
  const answered=await command('item',{item_id:cases.id});
  assert.deepEqual(answered.questions.find(q=>q.id===question.id),{...question,status:'answered',answer:'桌面双列，移动端单列。'});
  const blockedJudgment=judgments.locator('[data-work-item="'+download.id+'"]');
  await page.evaluate(id=>window.workApp.work.moveItems([id],'blocked'),download.id);
  await blockedJudgment.waitFor();
  await page.screenshot({path:path.join(output,'work-attention-wide.png'),animations:'disabled'});
  await judgmentFilter.getByRole('radio',{name:/已阻塞/}).click();
  await blockedJudgment.waitFor();
  await page.evaluate(id=>window.workApp.work.moveItems([id],'done'),download.id);
  await blockedJudgment.waitFor({state:'hidden'});
  assert.deepEqual(await judgments.locator('[data-work-item]').evaluateAll(rows=>rows.map(row=>row.dataset.workItem)),attentionItems.filter(row=>row.stage==='blocked').map(row=>row.id));
  await judgmentFilter.getByRole('radio',{name:/待验收/}).click();
  await header.getByRole('button',{name:'与 Being 一起看'}).click();
  assert.match((await lastDraft()).text,/各项目待验收的任务/);
  await judgments.locator('[data-work-item="'+cases.id+'"]').click();
  await judgments.getByRole('button',{name:'打开任务',exact:true}).click();
  await header.getByRole('heading',{name:cases.title,exact:true}).waitFor();
  await header.getByRole('button',{name:'返回上一页',exact:true}).click();
  assert.equal(await judgmentFilter.getByRole('radio',{name:/待验收/}).getAttribute('aria-checked'),'true');
  await page.waitForFunction(id=>document.activeElement?.getAttribute('data-work-item')===id,cases.id);
  await page.setViewportSize({width:390,height:740});
  await page.screenshot({path:path.join(output,'work-attention-narrow.png'),animations:'disabled'});
  assert(await judgments.evaluate(el=>el.scrollWidth===el.clientWidth));
  await checkNavigation('待你处理');
  await sidebar.screenshot({path:path.join(output,'work-attention-navigation.png'),animations:'disabled'});
  await collapseSidebar.click();
  await openResults();
  await checkNavigation('成果');
  await sidebar.getByRole('button',{name:'全部任务',exact:true}).click();
  await openSidebar();
  await collapseSidebar.click();
  await openJudgments();
  await judgments.locator('[data-work-item="'+cases.id+'"]').waitFor();
  await openSidebar();
  await sidebar.getByRole('button',{name:'目标',exact:true}).click();
  assert(await goalView.evaluate(el=>el.scrollWidth===el.clientWidth));
  await page.clock.runFor(800);
  await page.screenshot({path:path.join(output,'being-work-narrow.png'),animations:'disabled'});
  await indexedGoal.press('Enter');
  await websiteGoalTasks.getByRole('button',{name:/^制作产品首页/}).click();
  await taskDetail.getByRole('button',{name:/^(添加说明|编辑说明)$/}).click();
  await taskDetail.getByRole('textbox',{name:'说明',exact:true}).fill(longOutcome);
  const [descriptionSaved]=await Promise.all([
    page.waitForResponse(res=>res.url()==='beings://desktop/api/work/items/'+home.id && res.request().method()==='PATCH'),
    taskDetail.getByRole('button',{name:'保存说明',exact:true}).click(),
  ]);
  assert.equal(descriptionSaved.status(),200);
  assert.equal((await descriptionSaved.json()).description,longOutcome);
  await taskDetail.getByRole('textbox',{name:'说明',exact:true}).waitFor({state:'hidden'});
  const savedDescription=taskDetail.getByRole('region',{name:'任务说明',exact:true}).locator('.chat-message-body');
  assert.equal(await savedDescription.innerText(),longOutcome);
  assert(await taskDetail.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  await header.getByRole('heading',{name:home.title}).scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(output,'website-task-summary-narrow.png')});
  assert.deepEqual(errors,[]);
  const help=await callWork('help');
  assert.equal(help.commands.assign.path,'/api/work/items/:item_id/assignee');
  assert.equal(help.commands.accept.method,'POST');
  for(const executor of ['internal','codex','deepseek']) {
    const catalog=await confirmedWork('models',{executor});
    if(executor==='internal') assert.equal(catalog.usesConfiguredModel,true);
    else assert.equal(catalog.groups[0].models[0].id,executor+'-fixture');
  }
  const addedProject=(await confirmedWork('add-project',{directory:projectDirectory})).project;
  const scratch=await confirmedWork('create',{projectId:addedProject.id,title:'主对话接口验收'});
  const target={item_id:scratch.id};
  assert.equal((await confirmedWork('item',target)).sourceSceneId,'scene-main');
  assert.equal((await confirmedWork('assign',{...target,assignee:{townId:'t_fixture_collaborator'}})).assignee.townId,'t_fixture_collaborator');
  await confirmedWork('move',{ids:[scratch.id],stage:'review'});
  await confirmedWork('order',{id:scratch.id,before:'',stage:'todo'});
  assert.equal((await confirmedWork('share',target)).content,'任务：主对话接口验收\n当前状态：待办');
  await confirmedWork('project-rules',{project_id:addedProject.id,executor:'internal',instruction:'执行器默认规则'});
  let projectDetail=await confirmedWork('project '+addedProject.id);
  if(projectDetail.format==='json' && projectDetail.snapshot) {
    let content=projectDetail.content;
    while(projectDetail.next) {
      projectDetail=await confirmedWork(projectDetail.next.slice('@work '.length));
      content+=projectDetail.content;
    }
    projectDetail=JSON.parse(content);
  }
  assert.equal(projectDetail.project.rules.instruction,'执行器默认规则');
  const changedGoal=await confirmedWork('update-goal',{goal_id:websiteGoal.id,status:'done'});
  assert.equal(changedGoal.title,websiteGoal.title);
  assert.equal(changedGoal.status,'done');
  const rereadGoal=await page.evaluate(id=>window.workApp.work.workRequest('goals/'+id),websiteGoal.id);
  assert.equal(rereadGoal.status,'done');
  await page.evaluate(id=>window.workApp.work.openGoals(id),websiteGoal.id);
  const closedGoal=page.getByRole('region',{name:'事项目标',exact:true});
  await closedGoal.getByText('目标已结项，仍有未完成任务',{exact:true}).waitFor();
  await closedGoal.screenshot({path:path.join(output,'goal-closed.png'),animations:'disabled'});
  const statusLabel=`修改「${websiteGoal.title}」状态`;
  await closedGoal.getByRole('button',{name:statusLabel,exact:true}).click();
  await closedGoal.getByRole('listbox',{name:statusLabel,exact:true}).getByRole('option',{name:'未完成',exact:true}).click();
  await closedGoal.getByRole('region',{name:'目标总览',exact:true}).getByRole('img',{name:'未完成',exact:true}).waitFor();
  assert.equal((await page.evaluate(id=>window.workApp.work.workRequest('goals/'+id),websiteGoal.id)).status,'active');
  assert.deepEqual(await confirmedWork('session-visibility',{task_id:'sub_report',projectVisible:false}),{id:'sub_report',projectVisible:false});
  await confirmedWork('session-visibility',{task_id:'sub_report',projectVisible:true});
  assert((await confirmedWork('connections')).some(row=>row.id==='codex'));
  assert.deepEqual(await confirmedWork('set-agent',{agent_id:'deepseek',enabled:false}),{id:'deepseek',enabled:false});
  await confirmedWork('set-agent',{agent_id:'deepseek',enabled:true});
  assert.equal((await confirmedWork('connect-agent',{agent_id:'deepseek'})).restartRequired,true);
  assert.deepEqual(await confirmedWork('mark-read',{id:archive.resultId}),{id:archive.resultId});
  const delta={projectIds:[],taskIds:['agent_codex_history']};
  const oldSelection=await page.evaluate(()=>window.workApp.work.workRequest('imports'));
  await confirmedWork('change-imports',{remove:delta});
  const imports=await confirmedWork('imports');
  assert(!imports.taskIds.includes('agent_codex_history'));
  await confirmedWork('change-imports',{add:delta});
  await confirmedWork('set-imports',{projectIds:oldSelection.projectIds,taskIds:oldSelection.taskIds});
  assert.deepEqual(await confirmedWork('open-codex',{task_id:'agent_codex_history'}),{task_id:'agent_codex_history'});
  assert.equal(await app.evaluate(()=>globalThis.workOpenedCodex),'history');
  const blockers=await confirmedWork('blockers');
  assert(Array.isArray(blockers));
  assert.deepEqual(await confirmedWork('resolve-blocker',{id:'fixture',action:'ignore'},false),{cancelled:true});
  await app.evaluate(()=>{globalThis.cancelWorkFilePicker=true});
  assert.deepEqual(await confirmedWork('start-with-files',{executor:'codex',project_id:addedProject.id}),{cancelled:true});
  await app.evaluate(()=>{globalThis.cancelWorkFilePicker=false});
  await app.evaluate(()=>globalThis.setWorkTestStatus('agent_deepseek_research','done'));
  assert.equal((await confirmedWork('send-with-files',{task_id:'agent_deepseek_research',message:'附图复测'})).task_id,'agent_deepseek_research');
  await app.evaluate(()=>globalThis.setWorkTestStatus('agent_deepseek_research','running'));
  assert.equal((await confirmedWork('steer-with-files',{task_id:'agent_deepseek_research',expected_turn_id:'agent_deepseek_research:1',message:'附图补充'})).task_id,'agent_deepseek_research');
  await app.evaluate(()=>globalThis.setWorkTestStatus('agent_deepseek_research','done'));
  const attachedRun=await confirmedWork('start-with-files',{executor:'internal',project_id:addedProject.id,message:'附件接口复测'});
  assert(attachedRun.task_id);
  assert(received.some(row=>row.path==='/api/subagent/tasks'&&JSON.parse(row.body).attachments?.[0]?.data==='AQID'));
  assert.deepEqual(await confirmedWork('delete',target,false),{cancelled:true});
  assert.equal((await confirmedWork('item',target)).title,scratch.title);
  assert.deepEqual(await confirmedWork('delete',target),{id:scratch.id});
  await assert.rejects(confirmedWork('item',target),/工作不存在/);
  const longName='work-chain-cua-20261203-desktop-layout-verification';
  const longDirectory=path.join(root,longName);
  await mkdir(longDirectory);
  const longProject=await page.evaluate(directory=>window.workApp.work.request('',{directory},'projects'),longDirectory);
  const longTask=await confirmedWork('create',{projectId:longProject.id,title:'验收桌面布局'});
  await confirmedWork('ask',{item_id:longTask.id,prompt:'长项目名在哪个窗口尺寸需要完整展示？'});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.setViewportSize({width:1440,height:900});
  if(await splitChat.getAttribute('aria-expanded')==='true') await splitChat.click();
  await page.locator('[data-compact="false"] > #work-session-navigation').waitFor({state:'attached'});
  await openAllTasks();
  await openSidebar();
  if (await drawerSearch.isVisible()) await drawerSearch.clear();
  await resizeSidebar.press('Home');
  const longProjectRow=projectNav.getByRole('button',{name:longName,exact:true});
  await longProjectRow.waitFor();
  assert(await longProjectRow.locator('span').evaluate(el=>{
    const style=getComputedStyle(el);
    return style.whiteSpace==='nowrap' && style.textOverflow==='ellipsis' && el.scrollWidth>el.clientWidth;
  }),'A long project name is truncated on one line');
  assert.equal(await longProjectRow.getAttribute('title'),longName);
  assert.equal(await longProjectRow.getAttribute('data-warm-tooltip'),null);
  const projectMenu=page.getByRole('menu',{name:'项目操作',exact:true});
  await longProjectRow.click({button:'right'});
  await projectMenu.getByRole('menuitem',{name:'复制项目路径',exact:true}).click();
  await page.getByText('项目路径已复制',{exact:true}).waitFor();
  assert.equal(await app.evaluate(()=>globalThis.workCopied),longDirectory);
  await longProjectRow.press('Shift+F10');
  assert.equal(await projectMenu.getByRole('menuitem', { name: /展开项目|收起项目/ }).count(), 0);
  await page.keyboard.press('Escape');
  assert(await projectNav.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await townGroup.getByRole('heading').getByRole('button').click();
  await page.screenshot({path:path.join(output,'all-tasks-project-groups.png'),animations:'disabled'});
  await resizeSidebar.press('End');
  await writeFile(path.join(output,'network.json'),JSON.stringify(network,null,2));
  await openAllTasks();
  await setTaskSearch('验收桌面布局');
  await newItem();
  await editor.getByLabel('标题',{exact:true}).fill('关闭客户端后继续填写');
  await app.close();
  app=await launchDesktop(launchOptions);
  const reopened=await app.firstWindow();
  reopened.on('pageerror',error=>errors.push(error.message));
  await waitForWork(reopened);
  const restoredNav=reopened.getByRole('navigation',{name:'事项视图',exact:true});
  const newReopenedItem=async()=>{
    if(!await restoredNav.isVisible()) await reopened.getByRole('button',{name:'展开事项侧栏',exact:true}).click();
    await reopened.getByRole('complementary',{name:'事项导航',exact:true}).getByRole('button',{name:'新建事项',exact:true}).click();
    await reopened.getByRole('dialog',{name:'新建事项'}).getByRole('button',{name:'新建任务',exact:true}).click();
  };
  if(!await restoredNav.isVisible()) await reopened.getByRole('button',{name:'展开事项侧栏',exact:true}).click();
  await restoredNav.getByRole('button',{name:'全部任务',exact:true}).click();
  await newReopenedItem();
  const restoredEditor=reopened.getByRole('dialog',{name:'新建任务'});
  assert.equal(await restoredEditor.getByLabel('标题',{exact:true}).inputValue(),'关闭客户端后继续填写');
  await restoredEditor.getByRole('button',{name:'取消',exact:true}).click();
  {
    if (!await restoredNav.isVisible()) await reopened.getByRole('button',{name:'展开事项侧栏',exact:true}).click();
    const restoredSidebar=reopened.getByRole('complementary',{name:'事项导航',exact:true});
    const search=restoredSidebar.getByRole('searchbox',{name:'搜索事项',exact:true});
    if (!await search.isVisible()) await restoredSidebar.getByRole('button',{name:'搜索',exact:true}).click();
    await search.fill('验收桌面布局');
    await restoredSidebar.getByRole('button',{name:'在当前任务列表中筛选',exact:true}).click();
  }
  await reopened.getByRole('region',{name:'任务列表'}).locator('[data-work-item="'+longTask.id+'"]').waitFor();
  const temporaryGoal=await reopened.evaluate(async projectId=>{
    const work=window.workApp.work;
    const goal=await work.workRequest('goals','POST',{title:'用于测试确认框的目标',outcome:'完成删除测试',acceptanceCriteria:[],status:'active'});
    await work.linkProject(projectId,goal.id);
    work.openGoals(goal.id);
    return goal;
  },longProject.id);
  const goalDelete=reopened.getByRole('dialog',{name:'删除目标？',exact:true});
  const deleteLinked=reopened.getByRole('checkbox',{name:'同时删除关联的项目和任务',exact:true});
  const openGoalDelete=async()=>{
    await reopened.getByRole('button',{name:'目标操作',exact:true}).click();
    await reopened.getByRole('menu',{name:'目标操作',exact:true}).getByRole('menuitem',{name:'删除目标',exact:true}).click();
  };
  await openGoalDelete();
  assert.equal(await deleteLinked.isChecked(),false);
  await goalDelete.getByText(/1 个关联项目会解除关联/).waitFor();
  await deleteLinked.check();
  await goalDelete.getByRole('button',{name:'取消',exact:true}).click();
  await reopened.getByRole('heading',{name:temporaryGoal.title,exact:true}).first().waitFor();
  await openGoalDelete();
  assert.equal(await deleteLinked.isChecked(),false);
  const goalDeletion=reopened.waitForResponse(response=>response.url()===`beings://desktop/api/work/goals/${temporaryGoal.id}`&&response.request().method()==='DELETE');
  await goalDelete.getByRole('button',{name:'确认删除',exact:true}).click();
  const goalDeleted=await goalDeletion;
  assert.equal(goalDeleted.status(),200);
  assert.equal(goalDeleted.request().postData(),null);
  assert.match(goalDeleted.headers()['content-type'],/^application\/json/);
  assert.deepEqual(await goalDeleted.json(),{id:temporaryGoal.id});
  await goalDelete.waitFor({state:'hidden'});
  await reopened.setViewportSize({width:390,height:680});
  const reopenSidebar=reopened.getByRole('button',{name:'展开事项侧栏',exact:true});
  if(await reopenSidebar.isVisible()) await reopenSidebar.click();
  const reopenedSearch=reopened.getByRole('complementary',{name:'事项导航',exact:true}).getByRole('searchbox',{name:'搜索事项',exact:true});
  if(await reopenedSearch.isVisible()) await reopenedSearch.clear();
  const reopenedProject=reopened.getByRole('navigation',{name:'项目列表'}).getByRole('button',{name:longName,exact:true});
  const projectDelete=reopened.getByRole('dialog',{name:'删除项目？',exact:true});
  const deleteTasks=projectDelete.getByRole('checkbox',{name:'同时删除项目下的任务',exact:true});
  const openProjectDelete=async()=>{
    await reopenedProject.click({button:'right'});
    await reopened.getByRole('menu',{name:'项目操作',exact:true}).getByRole('menuitem',{name:'删除项目',exact:true}).click();
  };
  await openProjectDelete();
  assert.equal(await deleteTasks.isChecked(),false);
  await projectDelete.getByText(/1 项任务将移到/).waitFor();
  await deleteTasks.check();
  await projectDelete.getByRole('button',{name:'取消',exact:true}).click();
  await openProjectDelete();
  assert.equal(await deleteTasks.isChecked(),false);
  await deleteTasks.check();
  await projectDelete.getByText(/1 项任务也将删除/).waitFor();
  assert(await projectDelete.evaluate(dialog=>dialog.getBoundingClientRect().width<=innerWidth-20 && dialog.scrollWidth<=dialog.clientWidth));
  await projectDelete.screenshot({path:path.join(output,'project-delete-confirmation.png'),animations:'disabled'});
  const projectDeletion=reopened.waitForResponse(response=>response.url()===`beings://desktop/api/subagent/projects/${longProject.id}?deleteTasks=true`&&response.request().method()==='DELETE');
  await projectDelete.getByRole('button',{name:'确认删除',exact:true}).click();
  const projectDeleted=await projectDeletion;
  assert.equal(projectDeleted.status(),200);
  assert.equal(projectDeleted.request().postData(),null);
  assert.match(projectDeleted.headers()['content-type'],/^application\/json/);
  assert.deepEqual(await projectDeleted.json(),{id:longProject.id});
  await reopenedProject.waitFor({state:'detached'});
  const afterDelete=await reopened.evaluate(()=>window.workApp.work.request());
  assert(!afterDelete.projects.some(project=>project.id===longProject.id));
  assert(!afterDelete.items.some(item=>item.id===longTask.id));
  assert(!afterDelete.goals.some(goal=>goal.id===temporaryGoal.id));
  const collapseReopenedSidebar=reopened.getByRole('button',{name:'收起事项侧栏',exact:true});
  if(await collapseReopenedSidebar.isVisible()) await collapseReopenedSidebar.click();
  const cascadeGoal=await reopened.evaluate(async directory=>{
    const work=window.workApp.work;
    const goal=await work.workRequest('goals','POST',{title:'关联项目删除测试',outcome:'',acceptanceCriteria:[],status:'active'});
    const project=await work.workRequest('projects','POST',{directory,goalId:goal.id},'subagent');
    const item=await work.workRequest('items','POST',{title:'随目标删除的任务',projectId:project.id});
    await work.refresh();
    work.openGoals(goal.id);
    return {goal,project,item};
  },longDirectory);
  await openGoalDelete();
  await deleteLinked.check();
  await goalDelete.getByText(/1 个关联项目和 1 项任务也将删除/).waitFor();
  assert(await goalDelete.evaluate(dialog=>dialog.getBoundingClientRect().width<=innerWidth-20 && dialog.scrollWidth<=dialog.clientWidth));
  await goalDelete.screenshot({path:path.join(output,'goal-delete-confirmation.png'),animations:'disabled'});
  const cascadeResponse=reopened.waitForResponse(response=>response.url()===`beings://desktop/api/work/goals/${cascadeGoal.goal.id}?deleteProjects=true`&&response.request().method()==='DELETE');
  await goalDelete.getByRole('button',{name:'确认删除',exact:true}).click();
  const cascaded=await cascadeResponse;
  assert.equal(cascaded.status(),200);
  assert.equal(cascaded.request().postData(),null);
  assert.match(cascaded.headers()['content-type'],/^application\/json/);
  assert.deepEqual(await cascaded.json(),{id:cascadeGoal.goal.id});
  await goalDelete.waitFor({state:'hidden'});
  const afterCascade=await reopened.evaluate(()=>window.workApp.work.request());
  assert(!afterCascade.goals.some(goal=>goal.id===cascadeGoal.goal.id));
  assert(!afterCascade.projects.some(project=>project.id===cascadeGoal.project.id));
  assert(!afterCascade.items.some(item=>item.id===cascadeGoal.item.id));
  const fitness = await reopened.evaluate(async ()=>{
    const work=window.workApp.work;
    const goal=await work.workRequest('goals','POST',{title:'保持锻炼',outcome:'每周锻炼三次',acceptanceCriteria:[],status:'active'});
    await work.refresh();
    work.openGoals(goal.id);
    return goal;
  });
  const fitnessView=reopened.getByRole('region',{name:'事项目标',exact:true});
  const projectEditor=reopened.getByRole('dialog',{name:'新建项目',exact:true});
  await fitnessView.getByRole('button',{name:'添加关联工作',exact:true}).click();
  await reopened.getByRole('option',{name:'新建项目',exact:true}).click();
  await projectEditor.getByRole('button',{name:'选择文件夹',exact:true}).waitFor();
  assert(await projectEditor.getByRole('button',{name:'创建项目',exact:true}).isDisabled());
  await projectEditor.getByLabel('项目名称',{exact:true}).fill('健身');
  await projectEditor.screenshot({path:path.join(output,'project-editor-optional-folder.png'),animations:'disabled'});
  const fitnessCreated=reopened.waitForResponse(response=>response.url()==='beings://desktop/api/subagent/projects'&&response.request().method()==='POST');
  await projectEditor.getByRole('button',{name:'创建项目',exact:true}).click();
  const fitnessResponse=await fitnessCreated;
  assert.equal(fitnessResponse.status(),201);
  assert.match(fitnessResponse.headers()['content-type'],/^application\/json/);
  assert.deepEqual(fitnessResponse.request().postDataJSON(),{name:'健身',goalId:fitness.id});
  const fitnessProject=await fitnessResponse.json();
  assert.equal(fitnessProject.directory,'');
  await fitnessView.getByRole('button',{name:'健身',exact:true}).waitFor();
  await fitnessView.getByRole('button',{name:'健身',exact:true}).click();
  await newReopenedItem();
  const fitnessEditor=reopened.getByRole('dialog',{name:'新建任务',exact:true});
  await fitnessEditor.getByLabel('标题',{exact:true}).fill('周三力量训练');
  await fitnessEditor.getByRole('button',{name:'创建任务',exact:true}).click();
  await reopened.getByRole('button',{name:'周三力量训练',exact:true}).click();
  await reopened.getByRole('heading',{name:'周三力量训练',exact:true}).last().waitFor();
  await setTaskStage(reopened,'done');
  await reopened.waitForFunction(()=>window.workApp.work.item?.stage==='done');
  assert.deepEqual(errors,[]);
  console.log('Work projects, persistence, delegation context, continuation, dispatch recovery and Network checks passed.');
} finally {await app?.close();await new Promise(resolve=>server.close(resolve));await rm(root,{recursive:true,force:true});}
