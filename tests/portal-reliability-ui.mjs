// Real renderer components with isolated approval and outbox fixtures.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { build } from '../scripts/renderer-build.mjs';
import { browserAssets } from './support/browser-assets.mjs';

const assets = new Map(await Promise.all(['loom.html','chat.js','chat.css','highlight.css'].map(async name => ['/'+name,await readFile('desktop/generated/'+name)])));
const bundle = await build({plugins:[browserAssets()],stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import {createRoot} from 'react-dom/client';
  import {PermissionSettings,ToolApprovalDialog} from './desktop/renderer/app/components/permissions';
  import {WorkBlockerDialog} from './desktop/renderer/app/components/work-blocker-dialog';
  import {AppModel} from './desktop/renderer/app/models/app';
  import {useModel} from './desktop/renderer/shared/hooks/use-model';
  import {ChatActivity} from './desktop/renderer/chat/components/messages';
  import './desktop/renderer/app/styles.scss';
  import './desktop/renderer/chat/styles.scss';
  const request = id => ({id,focusDialog:true,title:'工具操作审批',message:'允许 portal_exec 执行这一次操作？',detail:'本机工具 · 本次命令需要访问输入文件\\n\\npython3 inputs/report.py',expiresAt:Date.now()+60000});
  let listener;
  window.answers=[];
  window.approval = (id, fields) => listener({...request(id), ...fields});
  const api = {save:async settings=>({...app.snapshot,settings}),toolApprovalPending:async()=>null,onToolApproval:fn=>{listener=fn;return()=>{};},answerToolApproval:async(id,allowed)=>{
    window.answers.push({id,allowed});listener(null);
    if(id==='first'){listener(request('second'));await new Promise(resolve=>window.resolveOld=resolve);}
  }};
  const app=new AppModel(api);
  app.work.panel='sessions';
  app.snapshot={settings:{permissionMode:'supervised',hasToken:true,being:'Fixture',endpoint:'https://fixture.test'},portal:{phase:'stopped',logs:[]}};
  let pending=[], changed;
  api.onWorkBlockersChanged=fn=>{changed=fn;return()=>{};};
  window.decisions=[];
  window.blockExecution=()=>{pending=[
    {id:'budget',executor:'codex',title:'D5 渲染器官网',reason:'Budget exceeded'},
    {id:'environment',executor:'deepseek',title:'检查构建产物',reason:'工作目录不存在'},
    {id:'pending',executor:'internal',title:'等待执行回执',reason:'尚未收到执行器回执。',checkOnly:true}
  ];changed();};
  app.work.workRequest=async (path,method,body)=>{
    if(method==='POST'){ window.decisions.push(body);pending=pending.filter(row=>row.id!==body.id);changed(); }
    return pending;
  };
  window.permissionMode=()=>app.snapshot.settings.permissionMode;
  function Permissions(){useModel(app);return <><button style={{position:'absolute',top:10,left:360}} onClick={()=>app.openPermissionSettings()}>电脑操作权限</button><WorkBlockerDialog app={app}/><PermissionSettings app={app}/><ToolApprovalDialog app={app}/></>;}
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
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(url);
  await page.evaluate(()=>window.blockExecution());
  const blocked=page.getByRole('dialog',{name:'D5 渲染器官网'});
  assert.equal(await page.getByRole('dialog').count(),0);
  await page.getByText('执行异常 · 3',{exact:true}).click();
  const reopen=page.getByRole('button',{name:'处理执行异常：D5 渲染器官网',exact:true});
  await reopen.click();
  await page.keyboard.press('Escape');
  await blocked.waitFor({state:'hidden'});
  assert.deepEqual(await page.evaluate(()=>window.decisions),[]);
  await reopen.click();
  await blocked.getByText('Budget exceeded',{exact:true}).waitFor();
  assert.equal(await blocked.getByRole('button',{name:'确定'}).isDisabled(),true);
  assert.equal(await blocked.evaluate(dialog=>document.activeElement===dialog.querySelector('h2')),true);
  await mkdir('output/playwright',{recursive:true});
  for (const width of [1200,390]) {
    await page.setViewportSize({width,height:740});
    const geometry=await blocked.getByRole('radio',{name:'重试这项任务'}).evaluate(input=>{
      const radio=input.firstElementChild.getBoundingClientRect(), label=input.lastElementChild.getBoundingClientRect();
      return {width:radio.width,gap:label.left-radio.right,line:label.height};
    });
    assert(geometry.width<=20 && geometry.gap>=6 && geometry.gap<=16 && geometry.line<30,JSON.stringify(geometry));
    await blocked.screenshot({path:`output/playwright/work-blocker-${width}.png`});
  }
  await blocked.getByRole('radio',{name:'重试这项任务'}).check();
  await blocked.getByRole('button',{name:'添加备注'}).click();
  await blocked.getByRole('textbox',{name:'补充说明'}).fill('恢复额度后重试');
  await blocked.screenshot({path:'output/playwright/work-blocker-note.png'});
  await blocked.getByRole('button',{name:'重试',exact:true}).click();
  const nextBlocker=page.getByRole('dialog',{name:'检查构建产物'});
  await page.getByRole('button',{name:'处理执行异常：检查构建产物',exact:true}).click();
  await nextBlocker.getByText('工作目录不存在').waitFor();
  assert.equal(await nextBlocker.getByRole('button',{name:'确定'}).isDisabled(),true);
  await nextBlocker.getByRole('button',{name:'忽略'}).click();
  await nextBlocker.waitFor({state:'hidden'});
  const pending=page.getByRole('dialog',{name:'等待执行回执'});
  await page.getByRole('button',{name:'处理执行异常：等待执行回执',exact:true}).click();
  await pending.getByRole('button',{name:'查看任务'}).waitFor();
  assert.equal(await pending.getByRole('radio').count(),0);
  await pending.screenshot({path:'output/playwright/work-blocker-check-only.png'});
  await pending.getByRole('button',{name:'忽略'}).click();
  assert.deepEqual(await page.evaluate(()=>window.decisions),[{id:'budget',action:'retry',note:'恢复额度后重试'},{id:'environment',action:'ignore',note:''},{id:'pending',action:'ignore',note:''}]);
  await page.setViewportSize({width:1200,height:800});
  await page.locator('.run-activity > summary').click();
  await page.locator('.run-entry > summary').click();
  await page.getByText('查看已保留的输出；长任务使用 background=true。',{exact:true}).waitFor();
  const menu=page.getByRole('menu',{name:'电脑操作权限',exact:true});
  await page.getByRole('button',{name:'电脑操作权限',exact:true}).click();
  await menu.waitFor();
  assert.equal(await menu.getByRole('menuitemradio').count(),2);
  assert.equal(await menu.getByRole('menuitemradio',{name:/每次询问/}).getAttribute('aria-checked'),'true');
  await mkdir('output/playwright',{recursive:true});
  await menu.screenshot({path:'output/playwright/portal-permissions-two-options.png'});
  await menu.getByRole('menuitemradio',{name:/始终允许/}).click();
  await page.waitForFunction(()=>window.permissionMode()==='full-access');
  await page.getByRole('button',{name:'电脑操作权限',exact:true}).click();
  await menu.getByRole('menuitemradio',{name:/每次询问/}).click();
  await page.waitForFunction(()=>window.permissionMode()==='supervised');
  await page.evaluate(()=>window.approval('first'));
  const approvalDialog=page.getByRole('dialog',{name:'此操作需要你的允许'});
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
  assert.equal((await page.evaluate(()=>window.answers)).at(-1).allowed,false);
  for (const [title, scope, button, allowed] of [['Codex 执行器', 'turn', '允许本轮', true], ['DeepSeek Harness', undefined, '拒绝', false]]) {
    await page.evaluate(({title, scope})=>window.approval(title, {title, scope, message:'允许这次操作？', detail:'index.html'}), {title, scope});
    const approval = page.getByRole('dialog', { name:'此操作需要你的允许' });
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
  await page.goto(url+'/loom.html?scene_id=building&scene_strict=1');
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
  assert.deepEqual(errors,[]);
  console.log('Portal reliability UI passed: two permission options and saving, consecutive approval, visible recovery, narrow/dark dialog, restored failure/removal, repeated 429 once per turn.');
} finally {await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
