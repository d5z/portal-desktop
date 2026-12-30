import { standaloneChat } from '../support/standalone-chat.mjs';
// Real renderer components with isolated approval and outbox fixtures.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { build } from '../../scripts/renderer-build.mjs';
import { browserAssets } from '../support/browser-assets.mjs';

const feedbackOnly = process.argv.includes('--permission-feedback');
const assets = feedbackOnly ? new Map() : await standaloneChat();
const bundle = await build({plugins:[browserAssets()],stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {PermissionSettings,ToolApprovalDialog} from './desktop/renderer/app/components/permissions';
  import {Toast} from './desktop/renderer/shared/components/toast';
  import {WorkBlockerDialog} from './desktop/renderer/work/components/blocker-dialog';
  import {AppModel} from './desktop/renderer/app/models/app';
  import {useModel} from './desktop/renderer/shared/hooks/use-model';
  import {ChatActivity} from './desktop/renderer/shared/components/chat-activity';
  import './desktop/renderer/app/styles.scss';
  import './desktop/renderer/chat/styles.scss';
  const request = id => ({id,focusDialog:true,title:'工具操作审批',message:'允许 portal_exec 执行这一次操作？',detail:'本机工具 · 本次命令需要访问输入文件\\n\\npython3 inputs/report.py',expiresAt:Date.now()+60000});
  let listener;
  window.answers=[];
  window.modeWrites=[];
  window.approval = (id, fields) => listener({...request(id), ...fields});
  const api = {snapshot:async()=>{
    if(window.offline)throw new Error('Snapshot unavailable');
    return app.snapshot;
  },setToolApprovalMode:async(id,mode)=>{
    window.modeWrites.push({id,mode});
    if(window.holdPermission)await new Promise((resolve,reject)=>{
      window.finishPermission=ok=>{window.holdPermission=false;window.finishPermission=null;ok?resolve():reject(new Error('Permission save failed'))};
    });
    return mode;
  },toolApprovalPending:async()=>null,onToolApproval:fn=>{listener=fn;return()=>{};},answerToolApproval:async(id,allowed)=>{
    window.answers.push({id,allowed});listener(null);
    if(id==='first'){listener(request('second'));await new Promise(resolve=>window.resolveOld=resolve);}
  }};
  const app=new AppModel(api);
  app.snapshot={settings:{permissionMode:'supervised',hasToken:true,being:'Fixture',endpoint:'https://fixture.test'},portal:{phase:'stopped',logs:[]}};
  let pending=[], changed;
  api.onWorkBlockersChanged=fn=>{changed=fn;return()=>{};};
  window.decisions=[];
  window.sameTitleFailures=()=>{
    pending=[
      {id:'a',itemId:'work_a',sceneId:'scene-a',taskId:'sub_a',executor:'internal',title:'检查清单',reason:'找不到输入文件'},
      {id:'b',itemId:'work_b',sceneId:'scene-b',taskId:'agent_codex_b',inputTurnId:'agent_codex_b:2',executor:'codex',title:'检查清单',reason:'文件格式无效'}
    ];
    changed();
  };
  window.openDeferredAlert=async()=>{
    api.takeNotificationTarget=async()=>({channel:'scenes',endpoint:app.snapshot.settings.endpoint,
      sceneId:'scene-a',failedRun:{taskId:'sub_a',resultId:'sub_a'}});
    await app.openNotification();
    return [app.view,app.work.selectedId,app.work.resultTurnId];
  };
  window.openDispatchAlert=async blockerId=>{
    const itemId='work_backup',launchId='fallback-1';
    pending=[
      {id:'peer',itemId:'work_peer',executor:'internal',title:'检查清单',reason:'另一项任务'},
      {id:'current',itemId,launchId,executor:'internal',title:'检查清单',reason:'备用执行器拒绝派发'}
    ];
    changed();
    api.takeNotificationTarget=async()=>({channel:'scenes',endpoint:app.snapshot.settings.endpoint,
      sceneId:'scene-a',failedRun:{itemId,launchId,blockerId}});
    await app.openNotification();
    return app.work.itemId;
  };
  window.selectSecondFailure=()=>app.openWork('agent_codex_b',false,'agent_codex_b:2');
  window.selectOldFailure=()=>app.openWork('agent_codex_b',false,'agent_codex_b:1');
  window.leaveResult=()=>app.openWork('agent_codex_b');
  window.rejectNewerSubmission=()=>{
    app.work.configure(app.snapshot.settings.endpoint);
    app.work.submissionIssue={id:'rejected',taskId:'agent_codex_b',inputTurnId:'agent_codex_b:2',
      executor:'codex',title:'检查清单',reason:'新一轮提交被拒绝'};
    app.work.changed();
  };
  window.blockExecution=()=>{pending=[
    {id:'budget',executor:'codex',title:'产品官网',reason:'Budget exceeded'},
    {id:'environment',itemId:'work_fixture',sceneId:'scene-main',executor:'deepseek',title:'检查构建产物',reason:'工作目录不存在'},
    {id:'pending',executor:'internal',title:'等待执行回执',reason:'尚未收到执行器回执。',checkOnly:true}
  ];changed();};
  app.work.workRequest=async (path,method,body)=>{
    if(method==='POST'){ window.decisions.push(body);pending=pending.filter(row=>row.id!==body.id);changed(); }
    return pending;
  };
  app.snapshot.chatScene={scene_id:'scene-main',scene_meta:{client:'portal-desktop',scene_label:'Main'}};
  app.workspace.compose=draft=>{window.draft=draft;};
  window.connectChat=()=>{app.chatSource='beings://chat/';};
  window.reviewDeferred=()=>{app.work.blockerItemId='work_fixture';app.work.changed();};
  window.permissionMode=()=>app.snapshot.settings.permissionMode;
  window.failWhileMinimizing=close=>{
    // Queue the real close click in the same React commit as the failure notification.
    const unsubscribe=app.subscribe(()=>{
      if(!app.hasPermissionToast)return;
      unsubscribe();
      close.click();
    });
    window.finishPermission(false);
  };
  window.showApproval=id=>{
    app.startup='ready';
    app.chatLoading=false;
    window.holdPermission=true;
    window.approval(id,{livePermissionMode:true,conversation:{endpoint:app.snapshot.settings.endpoint,sceneId:app.snapshot.chatScene.scene_id}});
  };
  window.verifyMode=()=>{window.offline=false;app.applySnapshot({...app.snapshot,portal:{...app.snapshot.portal,phase:'starting'}});};
  function Permissions(){
    useModel(app);
    const [request,setRequest]=useState(null);
    const [slot,setSlot]=useState(null);
    return <>
      <button style={{position:'absolute',top:10,left:360}} onClick={()=>app.openPermissionSettings()}>电脑操作权限</button>
      <div ref={setSlot} data-scene={app.snapshot.chatScene.scene_id} style={{position:'absolute',top:70,left:0}}/>
      <WorkBlockerDialog app={app}/>
      <PermissionSettings app={app}/>
      <ToolApprovalDialog app={app} request={request} setRequest={setRequest} slot={slot}
        toast={<Toast message={app.toastMessage} tone={app.toastTone} action={app.toastAction}/>}/>
    </>;
  }
  const run={kind:'run',id:'failure',start:1,end:1000,status:'done',outcome:'done',label:'执行记录',entries:[{type:'tool',id:'timeout',name:'portal_exec',done:true,error:true,result:'命令运行超过 30 秒，进程已终止。',nextAction:'查看已保留的输出；长任务使用 background=true。',resultDetail:'started\\nCommand timed out after 30s',durationMs:30000}]};
  createRoot(document.getElementById('root')).render(<><div className="workspace-stage" style={{height:'100vh'}}><main style={{marginLeft:340,padding:24,width:'min(660px, 100%)'}}><ChatActivity run={run}/></main></div><Permissions/></>);
`},bundle:true,write:false,outdir:'/fixture',jsx:'automatic',loader:{'.png':'dataurl'},define:{'process.env.NODE_ENV':'"production"','import.meta.env.DEV':'false'}});
let modelRequests=0;
const server=createServer(async(req,res)=>{
  const pathname=new URL(req.url,'http://localhost').pathname;
  const json=value=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(value));};
  if(assets.has(pathname)){res.setHeader('Content-Type',pathname.endsWith('.js')?'text/javascript':pathname.endsWith('.css')?'text/css':'text/html; charset=utf-8');res.end(assets.get(pathname));return;}
  const output=bundle.outputFiles.find(file=>file.path.replaceAll('\\','/').endsWith(pathname));
  if(output){res.setHeader('Content-Type',pathname.endsWith('.css')?'text/css':'text/javascript');res.end(output.contents);return;}
  if(pathname==='/api/history')return json({messages:[]});
  if(pathname==='/api/chat/stream'&&req.method==='POST'){
    let body='';for await(const bytes of req)body+=bytes;
    const scene_id=JSON.parse(body).scene_id;
    res.setHeader('Content-Type','text/event-stream');
    const error={scene_id,message:'LLM API error 429 Too Many Requests: Rate exceeded.'};
    res.end(`event: meta\ndata: ${JSON.stringify({scene_id,stream_id:'rate-limit-'+(++modelRequests)})}\n\nevent: error\ndata: ${JSON.stringify(error)}\n\nevent: error\ndata: ${JSON.stringify(error)}\n\n`);return;
  }
  if(pathname==='/api/stream/active'){res.writeHead(204);res.end();return;}
  if(pathname==='/health')return res.end('OK fixture');
  if(pathname.startsWith('/api/'))return json({being_name:'Fixture',sbs_enabled:false,presets:[]});
  res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><html data-theme="light"><meta charset="utf-8"><link rel="stylesheet" href="/stdin.css"><div id="root"></div><script src="/stdin.js"></script></html>');
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const url=`http://127.0.0.1:${server.address().port}`;
if(process.env.PORTAL_RELIABILITY_PREVIEW==='1'){console.log(url);await new Promise(()=>{});}
let browser;
try {
  browser=await chromium.launch({channel:'chrome',headless:true});
  const page=await browser.newPage({viewport:{width:1200,height:800},reducedMotion:'reduce'});
  const errors=[];page.on('pageerror',error=>{console.error(error);errors.push(error.message);});
  await page.goto(url);
  await verifyPermissionFeedback(page);
  if(!feedbackOnly){
    await page.goto(url);
    await verifyReliability(page);
  }
  assert.deepEqual(errors,[]);
} finally {await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}

async function verifyPermissionFeedback(page){
  const menu=page.getByRole('menu',{name:'电脑操作权限',exact:true});
  const toast=page.locator('#toast');
  const shortcut=page.getByRole('button',{name:'电脑操作权限',exact:true});
  const modal=page.locator('dialog#tool-approval-dialog:modal');
  async function failApproval(id,offline){
    await page.evaluate(id=>window.showApproval(id),id);
    await page.locator('section [data-approval-action="settings"]').click();
    await menu.locator('[data-mode="full-access"]').click();
    await page.waitForFunction(()=>!!window.finishPermission);
    await page.keyboard.press('Escape');
    await menu.waitFor({state:'hidden'});
    await page.evaluate(offline=>{window.offline=offline;window.finishPermission(false);},offline);
    await toast.getByRole('button',{name:offline?'刷新':'重试'}).waitFor();
  }
  async function replaceWithModal(id){
    await page.evaluate(id=>window.approval(id,{livePermissionMode:true}),id);
    await modal.waitFor();
    await modal.evaluate(async el=>{await Promise.all(el.getAnimations().map(a=>a.finished));});
    assert.equal(await toast.evaluate(el=>!!el.closest('dialog:modal')),true,'permission feedback must be in the active modal');
    assert.equal(await page.locator('#toast:popover-open').count(),1);
    assert.equal(await modal.evaluate(el=>el===document.activeElement),true);
  }
  // An approval replacing the original card must not bury the current result beneath its backdrop.
  await failApproval('previous',false);
  await replaceWithModal('replacement');
  assert.match(await toast.innerText(),/标准访问.*未启动/);
  assert.equal(await toast.locator('button').count(),0);
  await modal.locator('[data-approval-action="close"]').click();
  await modal.waitFor({state:'hidden'});
  await toast.getByText(/标准访问.*未启动/).waitFor();
  await shortcut.click();
  await menu.waitFor();
  assert.equal(await menu.getByRole('button',{name:'重试'}).count(),0);
  await page.keyboard.press('Escape');

  await failApproval('unverified',true);
  await replaceWithModal('next');
  // Hit testing distinguishes a usable popover from a visible DOM node behind the backdrop.
  await toast.getByRole('button',{name:'刷新'}).click({trial:true});
  await page.evaluate(()=>window.verifyMode());
  await toast.getByText(/标准访问.*启动中/).waitFor();
  assert.equal(await toast.locator('button').count(),0);
  assert.equal(await page.locator('#toast:popover-open').count(),1);
  await modal.locator('[data-approval-action="close"]').click();
  await modal.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>window.modeWrites.length),2);

  // The ordinary shortcut recovers a still-live inline request even after its toast expires.
  await failApproval('live',false);
  await toast.waitFor({state:'hidden'});
  await shortcut.click();
  await menu.waitFor();
  assert.match(await menu.innerText(),/Permission save failed/);
  await page.keyboard.press('End');
  assert.equal(await menu.getByRole('button',{name:'重试'}).evaluate(el=>el===document.activeElement),true);
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>window.permissionMode()==='full-access');
  assert.deepEqual(await page.evaluate(()=>window.modeWrites),[
    {id:'previous',mode:'full-access'},{id:'unverified',mode:'full-access'},
    {id:'live',mode:'full-access'},{id:'live',mode:'full-access'},
  ]);
  assert.equal(await menu.getByRole('button',{name:'重试'}).count(),0);
  assert.deepEqual(await page.evaluate(()=>window.answers),[]);

  // Start with a fresh approval. Its first error popover must survive concurrent minimization.
  await page.reload();
  await shortcut.waitFor();
  await page.evaluate(()=>{
    window.holdPermission=true;
    window.approval('minimizing',{livePermissionMode:true});
  });
  await modal.locator('[data-approval-action="settings"]').click();
  await menu.locator('[data-mode="full-access"]').click();
  await page.waitForFunction(()=>!!window.finishPermission);
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'hidden'});
  await modal.locator('[data-approval-action="close"]').evaluate(close=>window.failWhileMinimizing(close));
  await modal.waitFor({state:'detached'});
  assert.equal(await page.getByRole('button',{name:'等待审批'}).count(),1);
  assert.equal(await page.locator('#toast:popover-open').count(),1);
  assert.match(await toast.innerText(),/标准访问.*未启动/);
  await toast.getByRole('button',{name:'重试'}).click();
  await page.waitForFunction(()=>window.permissionMode()==='full-access');
  await toast.waitFor({state:'hidden'});
  assert.deepEqual(await page.evaluate(()=>window.modeWrites),[
    {id:'minimizing',mode:'full-access'},{id:'minimizing',mode:'full-access'},
  ]);
  assert.deepEqual(await page.evaluate(()=>window.answers),[]);
  console.log('Permission feedback passed: modal replacement, background verification, concurrent minimization and failure, toast and shortcut retries.');
}

async function verifyReliability(page){
  await page.evaluate(()=>window.sameTitleFailures());
  const failure=page.getByRole('dialog',{name:'检查清单'});
  await failure.getByText('找不到输入文件').waitFor();
  await page.evaluate(()=>window.selectSecondFailure());
  await failure.getByText('文件格式无效').waitFor({timeout:3000});
  await page.evaluate(()=>window.selectOldFailure());
  await failure.waitFor({state:'hidden',timeout:3000});
  await page.evaluate(()=>window.leaveResult());
  await failure.getByText('找不到输入文件').waitFor({timeout:3000});
  // A deferred decision stays in the ledger. Reopening its notification must not present scene B.
  await failure.getByRole('button',{name:'稍后处理'}).click();
  await failure.getByText('文件格式无效').waitFor({timeout:3000});
  assert.deepEqual(await page.evaluate(()=>window.openDeferredAlert()),['work','sub_a','sub_a']);
  await failure.waitFor({state:'hidden',timeout:3000});
  await page.evaluate(()=>window.leaveResult());
  await failure.getByText('文件格式无效').waitFor({timeout:3000});
  assert.deepEqual(await page.evaluate(()=>window.decisions),[]);
  // The same launch ID can be retried. An expired alert must never offer the new decision.
  assert.equal(await page.evaluate(()=>window.openDispatchAlert('current')),'work_backup');
  await failure.getByText('备用执行器拒绝派发').waitFor({timeout:3000});
  assert.equal(await page.evaluate(()=>window.openDispatchAlert('previous')),'work_backup');
  await failure.waitFor({state:'hidden',timeout:3000});
  assert.deepEqual(await page.evaluate(()=>window.decisions),[]);
  await page.reload();
  await page.evaluate(()=>window.rejectNewerSubmission());
  await failure.getByText('新一轮提交被拒绝').waitFor();
  await page.evaluate(()=>window.selectOldFailure());
  await failure.waitFor({state:'hidden',timeout:3000});
  await page.evaluate(()=>window.selectSecondFailure());
  await failure.getByText('新一轮提交被拒绝').waitFor({timeout:3000});
  assert.deepEqual(await page.evaluate(()=>window.decisions),[]);
  await page.reload();
  await page.evaluate(()=>window.blockExecution());
  const blocked=page.getByRole('dialog',{name:'产品官网'});
  await blocked.getByText('Budget exceeded',{exact:true}).waitFor();
  assert.equal(await blocked.getByRole('button',{name:'确定'}).isDisabled(),true);
  assert.equal(await blocked.evaluate(dialog=>document.activeElement===dialog.querySelector('h2')),true);
  await mkdir('output/playwright',{recursive:true});
  for (const width of [1200,390]) {
    await page.setViewportSize({width,height:740});
    const geometry=await blocked.getByRole('radio',{name:'重试这项任务'}).evaluate(option=>{
      const radio=option.firstElementChild.getBoundingClientRect();
      const text=document.createRange();text.selectNodeContents(option.lastChild);
      const label=text.getBoundingClientRect();
      return {width:radio.width,gap:label.left-radio.right,line:label.height};
    });
    assert(geometry.width<=20 && geometry.gap>=6 && geometry.gap<=16 && geometry.line<30,JSON.stringify(geometry));
    await blocked.screenshot({path:`output/playwright/work-blocker-${width}.png`});
  }
  const retryChoice=blocked.getByRole('radio',{name:'重试这项任务'});
  await retryChoice.click();
  assert.equal(await retryChoice.getAttribute('aria-checked'),'true');
  await blocked.getByRole('button',{name:'添加备注'}).click();
  const note=blocked.getByRole('textbox',{name:'补充说明'});
  assert(await note.evaluate(field=>field===document.activeElement));
  await page.keyboard.type('恢复额度后重试');
  await blocked.screenshot({path:'output/playwright/work-blocker-note.png'});
  await blocked.getByRole('button',{name:'确定'}).click();
  const nextBlocker=page.getByRole('dialog',{name:'检查构建产物'});
  await nextBlocker.getByText('工作目录不存在').waitFor();
  assert.equal(await nextBlocker.getByRole('button',{name:'确定'}).isDisabled(),true);
  await nextBlocker.getByRole('button',{name:'稍后处理'}).click();
  await nextBlocker.waitFor({state:'hidden'});
  const pending=page.getByRole('dialog',{name:'等待执行回执'});
  await pending.getByRole('button',{name:'查看任务'}).waitFor();
  assert.equal(await pending.getByRole('radio').count(),0);
  await pending.screenshot({path:'output/playwright/work-blocker-check-only.png'});
  await pending.getByRole('button',{name:'忽略'}).click();
  await page.evaluate(()=>window.reviewDeferred());
  await nextBlocker.getByText('工作目录不存在').waitFor();
  const discuss=nextBlocker.getByRole('button',{name:'让 Being 排查阻塞'});
  await discuss.click();
  await nextBlocker.getByRole('alert').filter({hasText:'正在连接'}).waitFor();
  await page.evaluate(()=>window.connectChat());
  await nextBlocker.getByRole('button',{name:'添加备注'}).click();
  await nextBlocker.getByRole('textbox',{name:'补充说明'}).fill('先确认目录');
  await discuss.click();
  await nextBlocker.waitFor({state:'hidden'});
  assert.deepEqual(await page.evaluate(()=>window.draft),{
    text:'帮我看看 [@检查构建产物](beings://work/work_fixture#read) 卡在哪儿了，接下来怎么办？\n工作目录不存在\n先确认目录',
    sceneId:'scene-main',append:true
  });
  await page.evaluate(()=>window.reviewDeferred());
  await nextBlocker.getByRole('button',{name:'忽略'}).click();
  assert.deepEqual(await page.evaluate(()=>window.decisions),[{id:'budget',action:'retry',note:'恢复额度后重试'},{id:'pending',action:'ignore',note:''},{id:'environment',action:'ignore',note:''}]);
  await page.setViewportSize({width:1200,height:800});
  await page.locator('.run-activity > summary').click();
  await page.locator('.run-entry > summary').click();
  await page.getByText('查看已保留的输出；长任务使用 background=true。',{exact:true}).waitFor();
  const menu=page.getByRole('menu',{name:'电脑操作权限',exact:true});
  await page.getByRole('button',{name:'电脑操作权限',exact:true}).click();
  await menu.waitFor();
  assert.equal(await menu.getByRole('menuitemradio').count(),2);
  assert.equal(await menu.getByRole('menuitemradio',{name:/标准访问/}).getAttribute('aria-checked'),'true');
  await mkdir('output/playwright',{recursive:true});
  await menu.screenshot({path:'output/playwright/portal-permissions-two-options.png'});
  await menu.getByRole('menuitemradio',{name:/完全访问/}).click();
  await page.waitForFunction(()=>window.permissionMode()==='full-access');
  const openPermissions = page.getByRole('button',{name:'电脑操作权限',exact:true});
  const toast = page.locator('#toast');
  await openPermissions.click();
  await page.evaluate(()=>window.holdPermission=true);
  await menu.getByRole('menuitemradio',{name:/标准访问/}).click();
  await menu.getByText('正在切换…').waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'hidden'});
  await page.evaluate(()=>window.finishPermission(false));
  await toast.getByRole('button',{name:'重试'}).waitFor();
  assert.match(await toast.innerText(),/完全访问.*未启动/);
  await openPermissions.click();
  await menu.getByText(/Permission save failed/).waitFor();
  assert.equal(await menu.getByRole('menuitemradio',{name:/完全访问/}).getAttribute('aria-checked'),'true');
  await menu.getByRole('button',{name:'重试'}).click();
  await page.waitForFunction(()=>window.permissionMode()==='supervised');
  await toast.waitFor({state:'hidden'});
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'hidden'});
  await page.evaluate(()=>window.approval('first'));
  const approvalDialog=page.getByRole('dialog',{name:'允许 portal_exec 执行这一次操作？'});
  await approvalDialog.waitFor();
  assert.equal(await approvalDialog.evaluate(dialog=>document.activeElement===dialog),true);
  await page.keyboard.press('Enter');
  assert.deepEqual(await page.evaluate(()=>window.answers),[]);
  await page.keyboard.press('Tab');
  assert.equal(await approvalDialog.evaluate(dialog=>dialog.contains(document.activeElement) && document.activeElement.tagName==='BUTTON'),true);
  await page.getByRole('button',{name:'允许这一次',exact:true}).click();
  await page.waitForFunction(()=>window.resolveOld);
  await page.evaluate(()=>window.resolveOld());
  await page.waitForFunction(()=>document.querySelector('dialog[open]'));
  assert.equal(await approvalDialog.evaluate(dialog=>document.activeElement===dialog),true);
  await page.getByRole('button',{name:'允许这一次',exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector('dialog[open]'));
  assert.deepEqual(await page.evaluate(()=>window.answers),[{id:'first',allowed:true},{id:'second',allowed:true}]);
  await mkdir('output/playwright',{recursive:true});
  await page.screenshot({path:'output/playwright/portal-reliability-light.png'});
  await page.evaluate(()=>{document.documentElement.dataset.theme='dark';window.approval('third');});
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('button',{name:'允许这一次',exact:true}).waitFor();
  const dialog=await page.locator('dialog[open]').boundingBox();assert.ok(dialog.width<=390);
  await page.screenshot({path:'output/playwright/portal-approval-dark-narrow.png'});
  await page.keyboard.press('Escape');
  await approvalDialog.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>window.answers.length),2,'Escape defers the decision');
  await page.getByRole('button',{name:'等待审批'}).click();
  await approvalDialog.getByRole('button',{name:'拒绝',exact:true}).click();
  await approvalDialog.waitFor({state:'hidden'});
  assert.deepEqual((await page.evaluate(()=>window.answers)).at(-1),{id:'third',allowed:false});
  for (const [title, scope, button, allowed] of [['Codex 执行器', 'turn', '允许本轮', true], ['DeepSeek Harness', undefined, '拒绝', false]]) {
    await page.evaluate(({title, scope})=>window.approval(title, {title, scope, message:'允许这次操作？', detail:'index.html'}), {title, scope});
    const approval = page.getByRole('dialog', { name:'允许这次操作？' });
    await approval.getByText(title, {exact:false}).waitFor();
    await approval.getByText('index.html').waitFor();
    await approval.getByRole('button', {name:button, exact:true}).click();
    await approval.waitFor({state:'hidden'});
    assert.deepEqual((await page.evaluate(()=>window.answers)).at(-1), {id:title,allowed});
  }
  // Seed a failed outbox row, then let the real chat restore and remove it.
  await page.evaluate(async()=>{
    const db=await new Promise((resolve,reject)=>{const request=indexedDB.open('portal-scene-outbox',1);request.onupgradeneeded=()=>request.result.createObjectStore('sends',{keyPath:'id'});request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
    await new Promise((resolve,reject)=>{const tx=db.transaction('sends','readwrite');tx.objectStore('sends').put({id:'failed-input',endpoint:location.origin,scene:{sceneId:'building'},text:'处理报告附件',files:[],createdAt:Date.now(),phase:'failed',error:'附件解析失败：report.pdf，请重试或删除这条排队消息'});tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});db.close();
  });
  await page.goto(url+'/chat.html?scene_id=building&scene_strict=1');
  const row=page.locator('.composer-queue-item');await row.waitFor();
  await row.getByRole('alert').waitFor();
  assert.equal(await row.getByRole('alert').textContent(),'附件解析失败：report.pdf，请重试或删除这条排队消息');
  await page.screenshot({path:'output/playwright/portal-failed-queue-narrow.png'});
  await row.getByRole('button',{name:'取消排队：处理报告附件',exact:true}).click();
  await row.waitFor({state:'detached'});
  const input=page.getByRole('textbox',{name:'消息输入框'});
  const rateLimit=page.getByRole('alert').filter({hasText:'LLM API error 429 Too Many Requests: Rate exceeded.'});
  await input.fill('test duplicate model error');await input.press('Enter');
  await rateLimit.waitFor();assert.equal(await rateLimit.count(),1);
  await page.getByRole('button',{name:'发送消息',exact:true}).waitFor();
  await page.screenshot({path:'output/playwright/model-error-once.png'});
  await input.fill('new turn, same rate limit');await input.press('Enter');
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('[role="alert"]')).filter(item=>item.textContent.includes('LLM API error 429 Too Many Requests: Rate exceeded.')).length===2);
  assert.equal(await rateLimit.count(),2,'A new request must retain its own failure');
  console.log('Portal reliability UI passed: two permission options and saving, consecutive approval, visible recovery, narrow/dark dialog, restored failure/removal, repeated 429 once per turn.');
}
