import { standaloneChat } from '../support/standalone-chat.mjs';
// Real renderer components with isolated approval and outbox fixtures.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';
import { build } from '../../scripts/renderer-build.mjs';
import { browserAssets } from '../support/browser-assets.mjs';

const assets = await standaloneChat();
const bundle = await build({plugins:[browserAssets()],stdin:{resolveDir:process.cwd(),loader:'tsx',contents:`
  import {useState} from 'react';
  import {createRoot} from 'react-dom/client';
  import {initializeLocale} from './desktop/shared/i18n';
  import {useLocale} from './desktop/renderer/shared/hooks/use-locale';
  window.switchLanguage = initializeLocale;
  import {PermissionSettings,ToolApprovalDialog} from './desktop/renderer/app/components/permissions';
  import {WorkBlockerDialog} from './desktop/renderer/work/components/blocker-dialog';
  import {AppModel} from './desktop/renderer/app/models/app';
  import {useModel} from './desktop/renderer/shared/hooks/use-model';
  import {ChatActivity} from './desktop/renderer/shared/components/chat-activity';
  import './desktop/renderer/app/styles.scss';
  import './desktop/renderer/chat/styles.scss';
  const request = id => ({id,focusDialog:true,title:'工具操作审批',message:'允许 portal_exec 执行这一次操作？',detail:'本机工具 · 本次命令需要访问输入文件\\n\\npython3 inputs/report.py',expiresAt:Date.now()+60000});
  let listener;
  window.answers=[];
  window.approval = (id, fields) => listener({...request(id), ...fields});
  const api = {save:async settings=>({...app.snapshot,settings}),toolApprovalPending:async()=>null,onToolApproval:fn=>{listener=fn;return()=>{};},answerToolApproval:async(id,allowed)=>{
    if(id==='unavailable' && allowed) throw Error('Error invoking remote method: private diagnostic');
    window.answers.push({id,allowed});listener(null);
    if(id==='first'){listener(request('second'));await new Promise(resolve=>window.resolveOld=resolve);}
  }};
  window.nativeSteps=[];
  api.nativeDeviceStep=async(id,step)=>{
    window.nativeSteps.push([id,step]);
    if(id==='calendarDay'){
      const label='项目账号 · 项目安排',zone='Asia/Shanghai';
      if(step.kind==='list')return {state:'ready',zone,targets:[{key:'chosen',label,rules:[
        {day:'2028-02-27',rule:'allow'},{day:'2028-02-28',rule:'deny'}
      ]}]};
      if(step.kind==='review')return {state:'review',token:'fixed-day',scope:{
        key:'scope',source:'calendar',operation:'read',label,zone,day:step.date
      }};
    }
    if (step.kind==='list' && id!=='pickPhoto') return {state:'ready',targets:[{
      key:'reviewed',label:id==='selectedMail'?'工作 · 收件箱\\n2027-04-08 14:00 · Asia/Shanghai\\n项目安排':'个人 · 计划\\n2027-04-08 09:00 · Asia/Shanghai\\n周末清单'
    }]};
    listener(null);return {state:'done'};
  };
  const app=new AppModel(api);
  app.snapshot={settings:{permissionMode:'supervised',hasToken:true,being:'Fixture',endpoint:'https://fixture.test'},portal:{phase:'stopped',logs:[]}};
  let pending=[], changed;
  api.onWorkBlockersChanged=fn=>{changed=fn;return()=>{};};
  window.decisions=[];
  window.blockExecution=()=>{pending=[
    {id:'budget',executor:'codex',title:'产品官网',reason:'Budget exceeded'},
    {id:'environment',itemId:'work_fixture',sceneId:'scene-main',executor:'deepseek',title:'检查构建产物',reason:'工作目录不存在'},
    {id:'pending',executor:'internal',title:'等待执行回执',reason:'尚未收到执行器回执。',checkOnly:true}
  ];changed();};
  app.work.workRequest=async (path,method,body)=>{
    if(method==='POST'){ window.decisions.push(body);pending=pending.filter(row=>row.id!==body.id);changed(); }
    return pending;
  };
  app.snapshot.chatScene={scene_id:'scene-main'};
  app.workspace.compose=draft=>{window.draft=draft;};
  window.connectChat=()=>{app.chatSource='beings://chat/';};
  window.reviewDeferred=()=>{app.work.blockerItemId='work_fixture';app.work.changed();};
  window.waiting=[];
  api.waitingPermissions=async()=>{if(!window.waiting)throw Error('offline');return window.waiting;};
  api.reviewPermission=async(id,revision)=>{window.reviewed=[id,revision];};
  window.permissionState=()=>[app.settingsRoute,app.snapshot.settings.permissionMode];
  function Permissions(){useLocale();useModel(app);return <><button style={{position:'absolute',top:10,left:360}} onClick={()=>app.openPermissionSettings()}>电脑操作权限</button><WorkBlockerDialog app={app}/><PermissionSettings app={app}/><ToolApprovalDialog app={app}/></>;}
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
  assert.equal(await menu.getByRole('menuitemradio').count(),0);
  await mkdir('output/playwright',{recursive:true});
  await menu.screenshot({path:'output/playwright/portal-local-permissions.png'});
  assert.equal(await menu.getByRole('menuitem',{name:/本机权限/}).count(),0);
  await menu.getByText('暂无待处理的授权申请').waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'hidden'});
  assert.deepEqual(await page.evaluate(()=>window.permissionState()),['','supervised']);
  await page.evaluate(()=>{window.waiting=null;});
  await page.getByRole('button',{name:'电脑操作权限',exact:true}).click();
  await menu.getByText(/未能读取权限/).waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({state:'hidden'});
  await page.evaluate(()=>{window.waiting=[{id:'pending',task:'待核对的文件',target:'report.txt',revision:2,approved:false}];});
  await page.getByRole('button',{name:'电脑操作权限',exact:true}).click();
  await menu.getByRole('menuitem',{name:/待核对的文件/}).click();
  await menu.waitFor({state:'hidden'});
  assert.deepEqual(await page.evaluate(()=>window.reviewed),['pending',2]);
  console.log('PASS: pending approvals only, empty, unavailable and review');
  await page.evaluate(()=>window.approval('first'));
  const approvalDialog=page.getByRole('dialog',{name:'此操作需要你的允许'});
  await approvalDialog.waitFor();
  assert.equal(await approvalDialog.evaluate(dialog=>document.activeElement===dialog),true);
  await page.keyboard.press('Enter');
  assert.deepEqual(await page.evaluate(()=>window.answers),[]);
  await page.keyboard.press('Tab');
  assert.equal(await approvalDialog.evaluate(dialog=>dialog.contains(document.activeElement) && document.activeElement.tagName==='BUTTON'),true);
  await page.getByRole('button',{name:'允许一次',exact:true}).click();
  await page.waitForFunction(()=>window.resolveOld);
  await page.evaluate(()=>window.resolveOld());
  await page.waitForFunction(()=>document.querySelector('dialog[open]'));
  assert.equal(await approvalDialog.evaluate(dialog=>document.activeElement===dialog),true);
  await page.getByRole('button',{name:'允许一次',exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector('dialog[open]'));
  assert.deepEqual(await page.evaluate(()=>window.answers),[{id:'first',allowed:true},{id:'second',allowed:true}]);
  await mkdir('output/playwright',{recursive:true});
  await page.screenshot({path:'output/playwright/portal-reliability-light.png'});
  await page.evaluate(()=>{document.documentElement.dataset.theme='dark';window.approval('third');});
  await page.setViewportSize({width:390,height:844});
  await page.getByRole('button',{name:'允许一次',exact:true}).waitFor();
  const dialog=await page.locator('dialog[open]').boundingBox();assert.ok(dialog.width<=390);
  await page.screenshot({path:'output/playwright/portal-approval-dark-narrow.png'});
  await page.keyboard.press('Escape');
  assert.equal((await page.evaluate(()=>window.answers)).at(-1).allowed,false);
  for (const [title, scope, button, allowed] of [['Codex 执行器', 'turn', '确认继续', true], ['DeepSeek Harness', undefined, '拒绝', false]]) {
    await page.evaluate(({title, scope})=>window.approval(title, {title, scope, message:'允许这次操作？', detail:'index.html'}), {title, scope});
    const approval = page.getByRole('dialog', { name:'此操作需要你的允许' });
    await approval.getByText(title, {exact:false}).waitFor();
    await approval.getByText('index.html').waitFor();
    await approval.getByRole('button', {name:button, exact:true}).click();
    await approval.waitFor({state:'hidden'});
    assert.deepEqual((await page.evaluate(()=>window.answers)).at(-1), {id:title,allowed});
  }
  for (const [id, fields] of [
    ...['captureDesktop','captureWindow','pageDown','calendarDay','remindersDay','contactEmail',
      'selectedMail','selectedNote','pickPhoto'].map(action=>[action,{native:{action,appName:'Fixture'}}]),
    ...['microphone','camera'].map(source=>[source,{media:{source,appName:'Fixture'}}]),
  ]) {
    await page.evaluate(({id,fields})=>window.approval(id,{...fields,message:id}),{id,fields});
    const footer=approvalDialog.locator('footer');
    const deny=footer.getByRole('button',{name:'拒绝',exact:true});
    await deny.waitFor();
    assert.equal(await footer.getByText('跳过',{exact:true}).count(),0);
    assert.equal(await footer.locator('[data-approval-action=deny]').innerText(),'拒绝');
    assert.equal(await footer.locator('.primary').count(),1);
    assert.equal(await footer.locator('[data-approval-action=allow-options]').count(),0);
    assert(await footer.evaluate(el=>el.scrollWidth<=el.clientWidth && el.firstElementChild.dataset.approvalAction==='deny'));
    await deny.press('Enter');
    await approvalDialog.waitFor({state:'hidden'});
    assert.deepEqual((await page.evaluate(()=>window.answers)).at(-1),{id,allowed:false});
  }
  assert.deepEqual(await page.evaluate(()=>window.nativeSteps),[]);
  console.log('PASS device cards share the deny button and reject before any native action');
  for(const [action,message] of [['selectedMail','整理这封邮件的要点'],['selectedNote','整理这条备忘录'],['pickPhoto','把选中的照片放进草稿']]){
    await page.evaluate(({action,message})=>window.approval(action,{native:{action,appName:'Fixture'},message,title:'确认本机操作'}),{action,message});
    const card=page.locator('#tool-approval-dialog[open]');
    await card.getByText(message,{exact:true}).waitFor();
    if(action!=='pickPhoto'){
      const read=card.getByRole('button',{name:'仅本次将正文加入草稿'});
      assert.equal(await read.count(),0);
      await card.getByRole('button',{name:'核对当前选择'}).click();
      await card.getByText(action==='selectedMail'?/项目安排/:/周末清单/).waitFor();
      assert.equal(await card.locator('select,input').count(),0);
      await read.waitFor();
    }
    assert(await card.evaluate(el=>el.scrollWidth<=el.clientWidth));
    await card.screenshot({path:'output/playwright/native-'+action+'.png'});
    await card.getByRole('button',{name:action==='pickPhoto'?'选择一张照片':'仅本次将正文加入草稿',exact:true}).click();
    await card.waitFor({state:'hidden'});
  }
  assert.deepEqual(await page.evaluate(()=>window.nativeSteps),[
    ['selectedMail',{kind:'list'}],['selectedMail',{kind:'apply',key:'reviewed',date:undefined}],
    ['selectedNote',{kind:'list'}],['selectedNote',{kind:'apply',key:'reviewed',date:undefined}],
    ['pickPhoto',{kind:'list'}],
  ]);
  console.log('PASS native mail, note and photo task cards with isolated selection adapters');
  await page.evaluate(()=>window.approval('calendarDay',{native:{action:'calendarDay',appName:'Fixture',grants:true,being:'Test'},message:'核对项目日程',title:'确认本机操作'}));
  const calendarCard=page.locator('#tool-approval-dialog[open]');
  await calendarCard.getByText('核对权限并选择日历').click();
  await calendarCard.getByRole('combobox').selectOption('chosen');
  const day=calendarCard.locator('input[type=date]');
  await day.fill('2028-02-27');
  const use=calendarCard.getByRole('button',{name:'加入草稿',exact:true});
  assert(await use.isEnabled());
  await day.fill('2028-02-28');
  assert(await use.isDisabled());
  await day.fill('2028-02-29');
  await calendarCard.locator('[data-approval-action=allow-options]').press('Enter');
  await calendarCard.getByRole('menuitem',{name:'始终允许'}).press('Enter');
  await calendarCard.getByText('2028-02-29',{exact:false}).waitFor();
  assert(await calendarCard.evaluate(el=>el.scrollWidth<=el.clientWidth));
  await calendarCard.screenshot({path:'output/playwright/system-grant-calendar.png'});
  assert.equal(await calendarCard.locator('[data-approval-action=deny]').innerText(),'取消');
  await calendarCard.getByRole('button',{name:'确认允许'}).press('Enter');
  await calendarCard.waitFor({state:'hidden'});
  assert.deepEqual((await page.evaluate(()=>window.nativeSteps)).slice(-2),[
    ['calendarDay',{kind:'review',key:'chosen',date:'2028-02-29'}],
    ['calendarDay',{kind:'confirm',token:'fixed-day'}],
  ]);
  console.log('PASS scoped calendar approval, saved access and denial');
  const unavailableCard=page.locator('#tool-approval-dialog[open]');
  await page.evaluate(()=>window.approval('unavailable'));
  await unavailableCard.locator('[data-approval-action=allow]').click();
  const answerError=unavailableCard.getByRole('alert');
  await unavailableCard.getByText('未能确认处理结果',{exact:false}).waitFor();
  assert.doesNotMatch(await answerError.innerText(),/private diagnostic/);
  await page.evaluate(()=>window.switchLanguage('en'));
  await unavailableCard.getByText('Could not confirm your decision',{exact:false}).waitFor();
  assert.doesNotMatch(await answerError.innerText(),/private diagnostic/);
  await unavailableCard.locator('[data-approval-action=deny]').click();
  await unavailableCard.waitFor({state:'hidden'});
  await page.evaluate(()=>window.switchLanguage('zh'));
  console.log('PASS localized approval errors after switching language');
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
  assert.deepEqual(errors,[]);
  console.log('Portal reliability UI passed: pending requests without a second settings entry, consecutive approval, visible recovery, narrow/dark dialog, restored failure/removal, repeated 429 once per turn.');
} finally {await browser?.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
