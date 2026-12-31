// Isolated DEV, PRE or CN account, Home and object store. No real tickets or client logs.
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import electronPath from 'electron';
import pkg from '../../package.json' with { type: 'json' };
import { desktopDefines } from '../../scripts/home-environment.mjs';
import { build } from '../../scripts/renderer-build.mjs';
import { browserAssets } from '../support/browser-assets.mjs';
import { launchDesktop } from '../support/electron-lifecycle.mjs';

const environment = process.argv.includes('--cn') ? 'cn' : process.argv.includes('--rc') ? 'pre' : 'dev';
if (environment !== 'dev') {
  delete process.env.CI_COMMIT_TAG;
  delete process.env.PORTAL_DESKTOP_GITHUB_MIGRATION;
  process.env.PORTAL_DESKTOP_RELEASE_TAG = environment === 'cn' ? 'cn-v' + pkg.version : 'v' + pkg.version + '-rc.1';
}
const homeBase = {
  dev: 'https://dev.beings.town/being-home',
  pre: 'https://home.beings.town',
  cn: 'https://api.meetbeing.cn',
}[environment];
const define = {
  ...(environment === 'dev' ? { PORTAL_DESKTOP_ENVIRONMENT: '"dev"' } : desktopDefines(false)),
  'process.env.NODE_ENV': '"production"',
};
const dir = await mkdtemp(path.join(os.tmpdir(),'being-feedback-ui-'));
const preload = path.join(dir,'preload.cjs'), main = path.join(dir,'main.cjs');
let application;
try {
  await copyFile('desktop/generated/desktop-chat.css',path.join(dir,'desktop-chat.css'));
  await writeFile(path.join(dir,'index.html'), '<!doctype html><html lang="zh-CN" data-chat-host="desktop"><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><link rel="stylesheet" href="/desktop-chat.css"><div id="root"></div><script type="module" src="/fixture.js"></script></html>');
  await build({entryPoints:['desktop/preload/preload.ts'],platform:'node',bundle:true,external:['electron'],define,outfile:preload});
  await build({stdin:{loader:'tsx',resolveDir:process.cwd(),contents:`
    import {createRoot} from 'react-dom/client';
    import {ChatApp} from './desktop/renderer/chat/page';
    import {FeedbackProvider} from './desktop/renderer/app/components/feedback-provider';
    import {Topbar} from './desktop/renderer/app/components/topbar';
    import {AppModel} from './desktop/renderer/app/models/app';
    import {createChatHost} from './desktop/renderer/app/hooks/use-chat-bridge';
    import {useMessageMenu} from './desktop/renderer/shared/components/message-menu';
    import './desktop/renderer/app/styles.scss';
    const app=new AppModel(window.beings);
    app.startup='ready';
    app.homeState=await window.beings.home.state();
    app.chatSource='beings://chat/?revision=test&main_scene_id=main&scene_id=main';const host=createChatHost(app,app.chatSource);
    const sent=window.sent=[];
    const history=JSON.parse(sessionStorage.getItem('test-history')||'null')||[
      {seq:1,role:'user',scene_id:'main',content:'/feed 视图异常'},
      {seq:2,role:'being',scene_id:'main',content:'**问题** 窗口视图异常。'},
      {seq:3,role:'user',scene_id:'main',content:'更新后，任务栏的图标不见了。'},
      {seq:4,role:'being',scene_id:'main',content:'普通回复'},
    ];
    window.saveChat=()=>sessionStorage.setItem('test-history',JSON.stringify(history));
    const nativeFetch=window.fetch;
    window.fetch=async(url,init)=>{
      if(!String(url).startsWith('beings://chat/'))return nativeFetch(url,init);
      const route=new URL(url).pathname;
      if(route==='/api/history')return Response.json({messages:history});
      if(route==='/health')return new Response('OK fixture');
      if(route==='/api/stream/active')return new Response(null,{status:204});
      if(route==='/api/chat/stream'){
        const body=JSON.parse(init.body);
        window.sentScene=new Headers(init.headers).get('X-Portal-Scene-Id');
        sent.push(body);
        history.push({seq:history.length+1,role:'user',scene_id:'main',content:body.message});
        return new Response(new ReadableStream({start(controller){
          let prefix='';
          window.startReply=text=>{
            prefix=text;
            controller.enqueue(new TextEncoder().encode('event: content_block_delta\\ndata: '+JSON.stringify({delta:{text}})+'\\n\\n'));
          };
          window.finishReply=answer=>{
            window.finishReply=undefined;
            history.push({seq:history.length+1,role:'being',scene_id:'main',content:prefix+answer});
            controller.enqueue(new TextEncoder().encode('event: content_block_delta\\ndata: '+JSON.stringify({delta:{text:answer}})+'\\n\\nevent: message_stop\\ndata: {}\\n\\n'));
            controller.close();
          };
        }}),{headers:{'Content-Type':'text/event-stream'}});
      }
      return Response.json({sbs_enabled:false});
    };
    window.switchScene=()=>new Promise(resolve=>{
      const stop=host.subscribe(({data})=>{
        if(data.type==='beings:session-selected'&&data.sceneId==='other'){stop();resolve();}
      });
      host.send({type:'beings:session-select',scene:{scene_id:'other',scene_meta:{scene_label:'其他对话'}}});
    });
    window.showComposer=()=>createRoot(document.body.appendChild(document.createElement('div'))).render(
      <div id="chat-frame" data-chat-host="desktop" data-portal-light="" data-theme="light" style={{position:'fixed',inset:0}}>
        <FeedbackProvider app={app}><ChatApp host={host}/></FeedbackProvider>
      </div>
    );
    function TestMessage(){
      const menu=useMessageMenu(async()=>{},'room');
      return <><section style={{position:'fixed',top:'28%',left:'20%',width:'60%'}}>
        <p style={{background:'var(--text)',color:'var(--bg)',borderRadius:16,padding:14,width:'fit-content',marginLeft:'auto'}}>帮我整理一下这周的工作计划。</p>
        <p style={{background:'var(--neutral-card)',borderRadius:16,padding:16}}>本周计划已整理好。你可以在「事项」中查看各项任务和截止日期。</p>
      </section>
      <div id="capture-marker" style={{position:'fixed',left:'50%',top:'50%',width:14,height:14,background:'rgb(31, 98, 215)',borderRadius:8,transform:'translate(-50%, -50%)'}} />
      <button style={{position:'fixed',top:100,left:60}} onClick={e=>menu.showMenu(e.currentTarget,{text:'合成测试消息',feedback:host.actions.feedback,conversationJSON:()=>'{}'},{mode:'more'})}>消息操作</button>{menu.menu}</>
    }
    createRoot(document.getElementById('root')).render(<><Topbar model={app}/><TestMessage/></>);
  `},plugins:[browserAssets()],bundle:true,define,format:'esm',jsx:'automatic',outfile:path.join(dir,'fixture.js')});
  await build({stdin:{loader:'ts',resolveDir:process.cwd(),contents:`
    import {app,BrowserWindow,protocol,ipcMain} from 'electron';
    import {registerLocalProtocol} from './desktop/main/app/protocol';
    import {registerDiagnosticsIpc} from './desktop/main/app/diagnostics';
    import {homeSessionFile} from './desktop/main/app/profile';
    import {ClientErrorLog} from './desktop/main/app/error-log';
    import {unzipSync,strFromU8} from 'fflate';
    import {HomeService} from './desktop/main/home/service';
    import {ConnectorNetwork} from './desktop/main/home/network';
    import {HomeClient} from './desktop/main/home/client';
    import {mkdir,writeFile} from 'node:fs/promises';
    const dir=${JSON.stringify(dir)};
    app.setPath('userData',dir);
    protocol.registerSchemesAsPrivileged([{scheme:'beings',privileges:{standard:true,secure:true,supportFetchAPI:true,corsEnabled:true,stream:true}}]);
    app.whenReady().then(async()=>{
      const win=new BrowserWindow({width:810,height:760,webPreferences:{preload:${JSON.stringify(preload)},sandbox:true,contextIsolation:true,nodeIntegration:false}});
      const data=globalThis.testData={captures:0,lookups:0,receiptRequests:0,archives:[],tickets:[],puts:[],reservations:[],emailMode:'bound'};
      const saved={version:1,tokens:{access:'test-only',refresh:'fixture',subject:'test',scopes:['account:write','being:read'],expires:Date.now()+3600000}};
      await writeFile(dir+'/'+homeSessionFile,JSON.stringify({credential:Buffer.from(JSON.stringify(saved)).toString('base64')}));
      const client=new HomeClient(dir,{decryptString:b=>b.toString()},async()=>{},async(url,init)=>{
        if(!url.href.startsWith('${homeBase}/')||init.headers.Authorization!=='Bearer test-only')throw Error('Invalid Home request');
        const route=url.href.slice('${homeBase}'.length);
        if(route==='/v1/me')return Response.json({user:{id:'test'},being:{being_id:'demo',id:'test'}});
        if(route==='/v1/me/eligibility')return Response.json({state:'active',can_redeem:false});
        if(route==='/v1/me/onboarding')return Response.json({status:'ready',being_id:'demo'});
        if(route==='/v1/me/first-use')return Response.json({being_id:'demo',version:'1',requires_read:false});
        if(route==='/v1/me/heart')return Response.json({configured:false});
        if(route==='/v1/me/recovery-email'){
          data.lookups++;
          if(init.method!=='GET'||init.body)throw Error('Expected a read-only email lookup');
          if(data.emailMode==='failed')return Response.json({error:'unavailable'},{status:503});
          if(data.emailMode==='unbound')return Response.json({enabled:true,email:null,verified_time:null});
          if(data.emailMode==='delayed')await new Promise(resolve=>{globalThis.releaseLookup=resolve});
          return Response.json({enabled:true,email:'bound@example.com',verified_time:'2026-12-01T00:00:00Z'});
        }
        const key=init.headers['Idempotency-Key'];
        if(route==='/v1/me/feedback/uploads'){
          const metadata=JSON.parse(init.body);
          data.reservations.push({metadata,key});
          return Response.json({file_id:crypto.randomUUID(),upload_mode:'single_put',upload:{method:'PUT',
            url:'https://test.oss-cn-shanghai.aliyuncs.com/object?signature=private',headers:{'content-length':String(metadata.size_bytes),'content-type':metadata.mime,'x-oss-forbid-overwrite':'true'},expires_at:new Date(Date.now()+60000).toISOString()}});
        }
        if(route==='/v1/me/feedbacks'){
          const body=JSON.parse(init.body);
          const previous=data.tickets.find(item=>item.key===key);
          data.tickets.push({body,key});
          if(previous && JSON.stringify(previous.body)!==JSON.stringify(body))
            return Response.json({error:'idempotency_conflict'},{status:409});
          if(data.tickets.length===1)return Response.json({error:'feedback_unavailable'},{status:503});
          data.ticket={...body,ticket_no:'FB-TEST-123',feedback_id:crypto.randomUUID(),attachments:(body.attachment_ids||[]).map((file_id,i)=>({file_id,filename:data.reservations[i].metadata.filename}))};
          return Response.json(data.ticket,{status:201});
        }
        if(route.startsWith('/v1/me/feedbacks/'))data.receiptRequests++;
        throw Error(route);
      });
      await client.load();
      globalThis.fetch=async(url,init)=>{
        const headers=new Headers(init.headers);
        if(headers.has('authorization')||headers.get('x-oss-forbid-overwrite')!=='true'||init.method!=='PUT'||init.body.size!==Number(headers.get('content-length')))throw Error('Invalid object upload');
        if(data.hold) await new Promise(resolve=>{globalThis.releaseUpload=resolve});
        if(headers.get('content-type')==='application/zip'){
          const zip=unzipSync(new Uint8Array(await init.body.arrayBuffer()));
          data.archives.push(Object.fromEntries(Object.entries(zip).map(([name,bytes])=>[name,strFromU8(bytes)])));
        }
        data.puts.push(await init.body.slice(0,512).text());
        return new Response(null,{status:200});
      };
      const home=new HomeService(client,{close(){}},()=>null,()=>{});
      await home.refresh();
      const network=new ConnectorNetwork(()=>'beings://desktop/');
      network.account=req=>home.accountRequest(req);
      registerLocalProtocol(dir,{}, {connectors:network});
      const handle=(name,fn)=>ipcMain.handle(name,(_e,...args)=>fn(...args));
      handle('beings:home-state',()=>home.state);
      handle('beings:home-connector-network-key',()=>network.key);
      const errorLog=new ClientErrorLog(dir);
      errorLog.info('client-start','feedback test runtime');
      errorLog.report('portal',new Error('fixture error details'));
      await errorLog.flush();
      await mkdir(dir+'/client-updates/attempt',{recursive:true});
      await writeFile(dir+'/client-updates/attempt/install.log','installer fixture');
      await writeFile(dir+'/logs/client-runtime.log.previous','previous runtime fixture token=secret-test');
      await writeFile(dir+'/portal.log','background fixture Authorization: Bearer secret-bearer');
      await writeFile(dir+'/connection.url','excluded fixture config');
      const collect=registerDiagnosticsIpc({handle,directory:dir,window:()=>{data.captures++;return data.captureUnavailable ? null : win},
        errorLog,store:{connectionAllowed:true,connection:{token:'fixture-token',relaySecret:'fixture-relay'},settings:{workspace:dir}},
        background:{state:{}},portal:{state:{phase:'connected',logs:['foreground fixture fixture-token fixture-relay fixture-town']}},
        townCredentials:{token:'fixture-town'},upgrade:()=>({state:'idle'})});
      home.collectFeedbackLogs=async (destination,signal)=>{
        data.logFolders??=[];
        data.logFolders.push(destination);
        if(data.failCollection)throw Error('fixture collection failure');
        return collect(destination,signal);
      };
      await win.loadURL('beings://desktop/');
    });
  `},define,bundle:true,platform:'node',external:['electron'],outfile:main});
  application=await launchDesktop({executablePath:electronPath,args:[main],env:{...process.env,PORTAL_DESKTOP_USER_DATA:dir}});
  const page=await application.firstWindow();
  page.setDefaultTimeout(8000);
  page.on('pageerror',error=>console.error(error.message));
  const data=()=>application.evaluate(()=>globalThis.testData);
  await page.locator('#options-trigger').click();
  await page.locator('#open-feedback').click();
  const dialog=page.getByRole('dialog');
  const submit=dialog.getByRole('button',{name:'提交反馈'});
  const email=dialog.getByLabel('联系邮箱（必填）');
  const shot=dialog.getByRole('img',{name:'窗口截图'});
  // Compare the center mark with a small allowance for display color profiles.
  const checkCapture=async expected=>{
    const pixels=await shot.evaluate(async image=>{
    await image.decode();
    const canvas=document.createElement('canvas');
    const ctx=canvas.getContext('2d');
    ctx.drawImage(image,-Math.floor(image.naturalWidth/2),-Math.floor(image.naturalHeight/2));
    return Array.from(ctx.getImageData(0,0,1,1).data);
    });
    assert(pixels.every((channel,i)=>Math.abs(channel-expected[i])<=4), 'Modal or backdrop in screenshot: '+pixels);
  };
  await dialog.waitFor();
  await page.waitForFunction(()=>document.querySelector('#feedback-email')?.value==='bound@example.com');
  await checkCapture([31,98,215,255]);
  assert(await email.isEditable());
  assert(await email.evaluate(field=>field.required));
  await dialog.getByLabel('问题描述').fill('测试工单，无需处理');
  assert(await submit.isEnabled());
  await mkdir('test-results/feedback',{recursive:true});
  await page.screenshot({animations:'disabled',path:'test-results/feedback/prefilled.png'});
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');
  await page.screenshot({animations:'disabled',path:'test-results/feedback/dark.png'});
  await page.evaluate(()=>document.documentElement.dataset.theme='light');
  await shot.click();
  await page.locator('dialog[open]').nth(1).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').nth(1).waitFor({state:'hidden'});
  await page.locator('#capture-marker').evaluate(node=>{node.style.background='rgb(20, 148, 90)'});
  await dialog.getByRole('button',{name:'重拍'}).click();
  await dialog.waitFor();
  await checkCapture([20,148,90,255]);
  assert.equal(await dialog.getByLabel('问题描述').inputValue(),'测试工单，无需处理');
  await dialog.getByRole('button',{name:'移除截图'}).click();
  assert.equal(await shot.count(),0);
  await dialog.getByRole('button',{name:'截取当前窗口'}).click();
  await checkCapture([20,148,90,255]);
  await email.clear();
  assert(await submit.isDisabled());
  await email.fill('wrong@address');
  assert(await submit.isDisabled());
  await dialog.getByLabel('联系邮箱').fill('qa@example.com');
  await dialog.getByLabel('分类（选填）').selectOption('bug');
  const picker=dialog.locator('input[type=file]');
  const add=dialog.getByRole('button',{name:'添加图片'});
  const files=[
    'test-results/feedback/prefilled.png',
    'resources/branding/app.png',
    'test-results/feedback/dark.png',
    'desktop/renderer/app/assets/being-light.jpg',
    'desktop/renderer/app/assets/orb/idle.webp',
    'resources/branding/app-mac.png'
  ];
  await dialog.getByText('0/5',{exact:true}).waitFor();
  const selecting=page.waitForEvent('filechooser');
  await add.click();
  const chooser=await selecting;
  assert(chooser.isMultiple());
  await chooser.setFiles(files.slice(0,2));
  await dialog.getByText('2/5',{exact:true}).waitFor();
  await picker.setInputFiles(files.slice(1));
  await dialog.getByText(/最多添加 5 张图片/).waitFor();
  await dialog.getByText('5/5',{exact:true}).waitFor();
  assert(await add.isDisabled());
  await dialog.getByRole('img').nth(5).waitFor();
  assert.equal(await dialog.getByRole('img').count(),6);
  assert.equal(await dialog.getByRole('img',{name:'app-mac.png'}).count(),0);
  await dialog.getByRole('button',{name:'移除 app.png'}).click();
  assert(await add.isEnabled());
  await dialog.getByText('4/5',{exact:true}).waitFor();
  await picker.setInputFiles(files[5]);
  await dialog.getByText('5/5',{exact:true}).waitFor();
  assert(await add.isDisabled());
  await dialog.getByRole('button',{name:'放大查看 app-mac.png'}).click();
  await page.locator('dialog[open]').nth(1).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('dialog[open]').nth(1).waitFor({state:'hidden'});
  await dialog.getByLabel('附上脱敏日志').check();
  await dialog.getByText(/「收集日志」相同的脱敏 ZIP/).waitFor();
  assert.equal((await data()).logFolders,undefined);
  await application.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(940,990));
  await dialog.locator('.dialog-body').evaluate(node=>node.scrollTop=0);
  assert.equal((await data()).reservations.length,0);
  await page.screenshot({animations:'disabled',path:'test-results/feedback/dialog.png'});
  await application.evaluate(()=>{globalThis.testData.failCollection=true});
  await submit.click();
  await dialog.getByText(/未能收集日志/).waitFor();
  assert.equal((await data()).reservations.length,0);
  assert.equal((await data()).tickets.length,0);
  await application.evaluate(()=>{globalThis.testData.failCollection=false});
  await submit.click();
  await dialog.getByText(/反馈服务暂不可用/).waitFor();
  assert.equal(await dialog.getByLabel('问题描述').inputValue(),'测试工单，无需处理');
  await submit.click();
  await dialog.getByText('反馈已提交').waitFor();
  assert.equal(await dialog.getByText(/FB-TEST|查看回执/).count(),0);
  const result=await data();
  assert.deepEqual(result.tickets[0],result.tickets[1]);
  assert.equal(result.tickets[0].body.source,'client_entry');
  assert.equal(result.tickets[0].body.category,'bug');
  assert.equal(result.tickets[0].body.email,'qa@example.com');
  assert.equal(result.reservations.length,7);
  assert.equal(new Set(result.ticket.attachment_ids).size,7);
  assert.deepEqual(result.reservations.map(r=>r.metadata.filename),[
    'being-window.png','prefilled.png','dark.png','being-light.jpg','idle.webp','app-mac.png','Being-logs.zip'
  ]);
  assert.equal(result.reservations[0].metadata.filename,'being-window.png');
  assert.equal(result.reservations[0].metadata.kind,'screenshot');
  assert.equal(result.reservations[0].metadata.mime,'image/png');
  assert.equal(result.puts[0].slice(1,4),'PNG');
  assert.equal(result.puts.length,7);
  assert.equal(result.reservations[6].metadata.kind,'log');
  assert.equal(result.reservations[6].metadata.mime,'application/zip');
  assert.equal(result.archives.length,1);
  const archive=result.archives[0];
  assert.match(archive['client/client-errors.log'],/fixture error details/);
  assert.match(archive['client/client-runtime.log'],/feedback test runtime/);
  assert.match(archive['client/client-runtime.log.previous'],/previous runtime fixture/);
  assert.match(archive['portal/portal-runtime.log'],/foreground fixture/);
  assert.equal(JSON.parse(archive['portal/portal-status.json']).portal.phase,'connected');
  assert.match(archive['portal/runtime-1/portal.log'],/background fixture/);
  assert.equal(archive['installer/attempt/install.log'],'installer fixture');
  assert(JSON.parse(archive['collection.json']).entries.some(e=>e.file==='client/client-errors.log' && e.status==='included'));
  assert.doesNotMatch(JSON.stringify(archive),/fixture-token|fixture-relay|fixture-town|secret-test|secret-bearer|excluded fixture config/);
  assert.equal(result.logFolders.length,2);
  for(const folder of result.logFolders) await assert.rejects(readdir(folder),{code:'ENOENT'});
  await dialog.getByText('完成').click();
  const lookup=()=>page.waitForResponse(r=>r.url()==='beings://desktop/v1/me/recovery-email');
  await application.evaluate(()=>{globalThis.testData.emailMode='unbound'});
  const unbound=lookup();
  await page.getByText('消息操作').click();
  await page.getByRole('menuitem',{name:'问题反馈'}).click();
  assert.match(await dialog.getByLabel('问题描述').inputValue(),/合成测试消息/);
  assert.equal((await unbound).status(),200);
  assert.equal(await email.inputValue(),'');
  assert(await submit.isDisabled());
  await application.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(370,540));
  await dialog.getByLabel('联系邮箱').fill('qa@example.com');
  await dialog.getByLabel('问题描述').fill('对话测试');
  assert(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth));
  await dialog.locator('.dialog-body').evaluate(node=>node.scrollTop=0);
  await page.screenshot({animations:'disabled',path:'test-results/feedback/narrow.png'});
  await dialog.getByRole('button',{name:'移除截图'}).click();
  await picker.setInputFiles(files);
  await dialog.getByRole('img').nth(4).waitFor();
  assert.equal(await dialog.getByRole('img').count(),5);
  assert(await add.isDisabled());
  assert(await dialog.locator('.dialog-body').evaluate(d=>d.scrollWidth<=d.clientWidth));
  for(const f of files.slice(0,5)) await dialog.getByRole('button',{name:'移除 '+path.basename(f),exact:true}).click();
  assert(await add.isEnabled());
  await submit.click();
  await dialog.getByText('反馈已提交').waitFor();
  assert.equal(await dialog.getByText(/FB-TEST|查看回执/).count(),0);
  assert.equal((await data()).ticket.source,'conversation');
  assert.equal((await data()).ticket.attachment_ids,undefined);
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await application.evaluate(()=>{globalThis.testData.captureUnavailable=true});
  await page.locator('#options-trigger').click();
  await page.locator('#open-feedback').click();
  await dialog.getByText(/暂时无法截取窗口/).waitFor();
  assert.equal(await shot.count(),0);
  await dialog.getByLabel('问题描述').fill('无截图时仍然可以提交');
  await email.fill('qa@example.com');
  assert(await submit.isEnabled());
  await dialog.getByRole('button',{name:'取消',exact:true}).click();
  await dialog.waitFor({state:'hidden'});
  await application.evaluate(()=>{globalThis.testData.captureUnavailable=false});
  for (const manual of ['manual@example.com','']) {
    await application.evaluate(()=>{globalThis.testData.emailMode='delayed';globalThis.releaseLookup=undefined});
    const requested=page.waitForRequest(r=>r.url()==='beings://desktop/v1/me/recovery-email');
    const delayed=lookup();
    await page.locator('#options-trigger').click();
    await page.locator('#open-feedback').click();
    await requested;
    await dialog.getByLabel('问题描述').fill('测试预填延迟');
    await email.fill('draft@example.com');
    await email.fill(manual);
    await application.evaluate(()=>globalThis.releaseLookup());
    await (await delayed).finished();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await email.inputValue(),manual);
    assert.equal(await submit.isEnabled(),!!manual);
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
  }
  await application.evaluate(()=>{globalThis.testData.hold=true;globalThis.testData.emailMode='failed'});
  const failed=lookup();
  await page.locator('#options-trigger').click();
  await page.locator('#open-feedback').click();
  assert.equal((await failed).status(),503);
  assert.equal(await email.inputValue(),'');
  await dialog.getByLabel('问题描述').fill('取消上传后保留的草稿');
  await dialog.getByLabel('联系邮箱').fill('qa@example.com');
  await dialog.locator('input[type=file]').setInputFiles('resources/branding/logo.png');
  const count=(await data()).tickets.length;
  await submit.click();
  await dialog.getByRole('button',{name:'取消上传'}).waitFor();
  await application.evaluate(async()=>{
    const limit=Date.now()+8000;
    while(!globalThis.releaseUpload) {
      if(Date.now()>limit)throw Error('upload did not start');
      await new Promise(resolve=>setTimeout(resolve,20));
    }
  });
  await dialog.getByRole('button',{name:'取消上传'}).click();
  await application.evaluate(()=>{globalThis.testData.hold=false;globalThis.releaseUpload()});

  await dialog.getByText(/上传已取消/).waitFor();
  assert.equal(await dialog.getByLabel('问题描述').inputValue(),'取消上传后保留的草稿');
  assert.equal((await data()).tickets.length,count);
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  await application.evaluate(({BrowserWindow})=>{
    globalThis.testData.emailMode='bound';
    BrowserWindow.getAllWindows()[0].setSize(940,920);
  });
  await page.evaluate(()=>window.showComposer());
  const input=page.locator('#input');
  const card=page.locator('#messages [data-chat-feedback]');
  const description=card.getByLabel('问题描述');
  const contact=card.getByLabel('联系邮箱（必填）');
  const sendFeedback=card.getByRole('button',{name:'提交反馈'});
  const option=page.getByRole('option',{name:'问题反馈'});
  const compose=async text=>{
    await input.click();
    await page.keyboard.insertText(text);
  };
  const reply=async answer=>{
    await page.waitForFunction(()=>!!window.finishReply);
    await page.evaluate(text=>window.finishReply(text),answer);
  };
  const saved=page.locator('#messages [data-chat-feedback-history]');
  const feedBubbles=page.locator('#messages .message.user .message-bubble-body > .content').filter({
    has:page.locator('.message-command-token[data-command=feed]'),
  });
  await saved.waitFor();
  assert.match(await feedBubbles.first().innerText(),/问题反馈\s*视图异常/);
  assert.equal(await saved.count(),1);
  assert.equal(await card.count(),0);
  const originalBubble=await saved.elementHandle();
  await saved.getByRole('button',{name:'编辑反馈'}).click();
  await description.waitFor();
  assert.equal(await dialog.count(),0);
  assert(await originalBubble.evaluate(el=>el.isConnected && !!el.querySelector('[data-chat-feedback]')));
  assert.equal(await description.inputValue(),'问题 窗口视图异常。');
  await description.fill('修改历史草稿');
  await description.press('Escape');
  await card.waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>window.sent.length),0);
  assert.equal((await data()).tickets.length,count);
  await compose('/');
  await page.getByRole('option',{name:'事项',exact:true}).waitFor();
  const beforeDraft=await data();
  const assertNoEditor=async()=>{
    assert.equal(await card.count(),0);
    assert.equal(await dialog.count(),0);
    const current=await data();
    assert.equal(current.lookups,beforeDraft.lookups);
    assert.equal(current.captures,beforeDraft.captures);
  };
  await option.click();
  await input.locator('[data-command=feed]').waitFor();
  assert.equal(await page.evaluate(()=>window.sent.length),0);
  await assertNoEditor();
  await page.keyboard.press('Enter');
  const draft='更新客户端后，我在任务栏看到空白图标。希望能恢复 Being 的应用图标。';
  await page.waitForFunction(()=>!!window.startReply);
  const receipt=(description,category='bug')=>JSON.stringify({type:'being.feedback',version:1,category,description});
  await assertNoEditor();
  const prefix=receipt(draft).slice(0,25);
  await page.evaluate(async text=>{
    window.startReply(text);
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
  },prefix);
  await page.getByText('Being 正在整理反馈…').waitFor();
  const streamingBubble=await page.locator('.message.being .message-bubble-body > .content').filter({hasText:'Being 正在整理反馈…'}).elementHandle();
  await assertNoEditor();
  assert.equal(await page.locator('#messages .message').filter({hasText:prefix}).count(),0);
  await reply(receipt(draft).slice(prefix.length));
  await card.getByRole('img',{name:'窗口截图'}).waitFor();
  assert.equal(await dialog.count(),0);
  assert(await description.isEditable());
  assert(await streamingBubble.evaluate(el=>el.isConnected && !!el.querySelector('[data-chat-feedback]')));
  assert.equal(await card.locator('.dialog-heading,.dialog-body,.dialog-form,.dialog-footer,.close').count(),0);
  assert.equal(await page.locator('dialog[open]').count(),0);
  await card.getByRole('img',{name:'窗口截图'}).first().evaluate(async image=>{await image.decode();});
  await card.getByRole('img',{name:'窗口截图'}).screenshot({path:'test-results/feedback/feed-window.png'});
  await description.waitFor();
  assert.equal(await description.inputValue(),draft);
  assert(await card.evaluate(node=>!!node.closest('.chat-virtual-row .message.being')));
  assert.equal(await card.locator('select').inputValue(),'bug');
  assert.equal(await page.locator('#messages').getByText(/being\.feedback/).count(),0);
  assert.equal(await contact.inputValue(),'bound@example.com');
  assert.equal((await feedBubbles.last().innerText()).trim(),'问题反馈');
  const first=await page.evaluate(()=>window.sent[0]);
  assert.match(first.message,/^\/feed .*最近讨论的客户端问题/);
  assert.match(first.scene_meta.guide,/being\.feedback/);
  assert.match(first.message,/being\.feedback/);
  assert.equal(await page.evaluate(()=>window.sentScene),'main');
  assert.doesNotMatch(JSON.stringify(first),/bound@example|feedbackDraftId|being-window|data:image/);
  await page.screenshot({animations:'disabled',path:'test-results/feedback/feed.png'});
  const bubble=page.locator('.message.being .message-bubble-body > .content').filter({has:page.locator('[data-chat-feedback]')});
  await bubble.screenshot({animations:'disabled',path:'test-results/feedback/feed-inline.png'});
  await page.locator('#chat-frame').evaluate(frame=>frame.dataset.chatLayout='flow');
  await bubble.screenshot({animations:'disabled',path:'test-results/feedback/feed-flow.png'});
  assert(await card.evaluate(c=>c.scrollWidth<=c.clientWidth && c.scrollHeight<=c.clientHeight));
  await page.locator('#chat-frame').evaluate(frame=>delete frame.dataset.chatLayout);
  const setChatTheme=theme=>page.evaluate(theme=>{
    const frame=document.querySelector('#chat-frame');
    document.documentElement.dataset.theme=frame.dataset.theme=theme;
    frame.toggleAttribute('data-portal-dark',theme==='dark');
    frame.toggleAttribute('data-portal-light',theme==='light');
  },theme);
  await setChatTheme('dark');
  await bubble.screenshot({animations:'disabled',path:'test-results/feedback/feed-dark.png'});
  await setChatTheme('light');
  await page.emulateMedia({reducedMotion:'reduce'});
  await contact.press('Enter');
  assert.equal((await data()).tickets.length,count);
  await description.press('Escape');
  await card.waitFor({state:'detached'});
  await saved.filter({hasText:draft}).getByRole('button',{name:'编辑反馈'}).click();
  await description.waitFor();
  assert.equal(await description.inputValue(),draft);
  assert.equal(await card.locator('select').inputValue(),'bug');
  assert(await card.evaluate(node=>!!node.closest('.chat-virtual-row .message.being')));
  await description.press('Escape');
  await card.waitFor({state:'detached'});
  await compose('/feed');
  await option.waitFor();
  await page.keyboard.press('Enter');
  await input.locator('[data-command=feed]').waitFor();
  assert.equal(await page.evaluate(()=>window.sent.length),1);
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>!!window.finishReply);
  assert.equal(await card.count(),0);
  // A complete JSON object can arrive before message_stop. It is still provisional.
  const beforeStop=await data();
  await page.evaluate(text=>window.startReply(text),receipt('晚到的反馈草稿','feature_request'));
  await page.getByText('Being 正在整理反馈…').waitFor();
  assert.equal(await card.count(),0);
  assert.equal((await data()).captures,beforeStop.captures);
  assert.equal((await data()).lookups,beforeStop.lookups);
  await reply('\n');
  await description.waitFor();
  assert.equal(await card.locator('select').inputValue(),'feature_request');
  assert.equal(await card.evaluate(el=>getComputedStyle(el).transitionDuration),'0s');
  await page.emulateMedia({reducedMotion:'no-preference'});
  const initialHeight=await description.evaluate(el=>el.clientHeight);
  await description.fill('多行描述\n'.repeat(8));
  assert(await description.evaluate(el=>el.clientHeight)>initialHeight);
  await description.fill('自己写的描述');
  await card.locator('select').selectOption('other');
  assert.equal(await card.locator('select').inputValue(),'other');
  await card.getByText('使用 Being 草稿').waitFor();
  assert.equal(await description.inputValue(),'自己写的描述');
  await card.getByText('使用 Being 草稿').click();
  assert.equal(await description.inputValue(),'晚到的反馈草稿');
  await card.getByRole('button',{name:'取消',exact:true}).click();
  await card.waitFor({state:'detached'});
  await compose('窗口图标异常');
  const plusButton=page.locator('.composer-add-trigger');
  const menu=page.locator('.composer-add-menu:popover-open');
  const addFeedback=menu.getByRole('menuitem',{name:'问题反馈',exact:true});
  await plusButton.click();
  await addFeedback.waitFor();
  await menu.screenshot({animations:'disabled',path:'test-results/feedback/feed-plus.png'});
  await addFeedback.click();
  await input.locator('.composer-command-token[data-command=feed]').waitFor();
  assert((await input.textContent()).endsWith('窗口图标异常'));
  assert.equal(await page.evaluate(()=>window.sent.length),2);
  assert.equal(await card.count(),0);
  await page.locator('#send-btn').click();
  await page.waitForFunction(()=>!!window.finishReply);
  assert.equal(await card.count(),0);
  assert.equal(await input.textContent(),'');
  await reply(receipt(draft));
  await description.waitFor();
  assert.equal(await description.inputValue(),draft);
  assert.match(await feedBubbles.last().innerText(),/^问题反馈\s*窗口图标异常$/);
  await feedBubbles.last().screenshot({animations:'disabled',path:'test-results/feedback/feed-message.png'});
  await description.fill('更新后，任务栏中的窗口图标变成了空白。');
  await contact.fill('edited@example.com');
  assert.equal((await data()).tickets.length,count);
  const editorNode=await description.elementHandle();
  await card.getByRole('button',{name:'重拍'}).click();
  await card.getByRole('button',{name:'重拍',disabled:false}).waitFor();
  assert(await editorNode.evaluate(el=>el.isConnected),'Retaking must preserve the editor');
  await card.getByRole('img',{name:'窗口截图'}).waitFor();
  assert.equal(await contact.inputValue(),'edited@example.com');
  await card.getByRole('button',{name:'移除截图'}).click();
  assert.equal((await data()).logFolders.length,2,'unchecked feedback should not collect logs');
  await card.getByLabel('附上脱敏日志').check();
  await card.locator('input[type=file]').setInputFiles(files);
  await card.getByText('5/5',{exact:true}).waitFor();
  await bubble.screenshot({animations:'disabled',path:'test-results/feedback/feed-images.png'});
  assert(await card.getByRole('button',{name:'添加图片'}).isDisabled());
  await application.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(370,620));
  assert(await card.evaluate(c=>c.scrollWidth<=c.clientWidth && c.getBoundingClientRect().width<=innerWidth));
  await page.waitForFunction(()=>innerWidth<=370);
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  await page.screenshot({animations:'disabled',path:'test-results/feedback/feed-narrow.png'});
  const footer=await sendFeedback.boundingBox(), composerBox=await input.boundingBox();
  assert(footer.y+footer.height<composerBox.y,'Feedback submit overlaps the composer');
  const sentStatus=page.locator('#messages [data-feedback-submitted]');
  await sendFeedback.evaluate(button=>{button.click();button.click()});
  await sentStatus.filter({hasText:'反馈已提交'}).waitFor();
  await card.waitFor({state:'detached'});
  assert.equal((await data()).tickets.length,count+1);
  assert.equal(await sentStatus.locator('button,form').count(),0);
  assert.equal(await page.getByText(/FB-TEST|查看回执/).count(),0);
  assert.equal(await sentStatus.evaluate(el=>el.closest('.message.being').dataset.historySeq),'10');
  await sentStatus.screenshot({animations:'disabled',path:'test-results/feedback/feed-submitted.png'});
  const submitted=(await data()).ticket;
  assert.equal(submitted.description,'更新后，任务栏中的窗口图标变成了空白。');
  assert.equal(submitted.email,'edited@example.com');
  assert.equal(submitted.category,'bug');
  assert.equal(submitted.attachment_ids.length,6);
  assert.equal((await data()).archives.length,2);
  assert.equal((await data()).reservations.at(-1).metadata.kind,'log');
  assert.match((await data()).archives.at(-1)['client/client-runtime.log'],/feedback test runtime/);
  assert.equal(submitted.source,'conversation');
  assert.equal(await dialog.count(),0);
  assert.equal((await data()).receiptRequests,0);
  assert.match((await data()).tickets.at(-1).key,/^feed\.v1\.[0-9a-f]{64}$/);
  await application.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(940,920));
  await compose('/feed/path');
  await page.keyboard.press('Enter');
  await page.waitForFunction(()=>!!window.finishReply);
  await compose('/反馈 输入框异常');
  await page.locator('#send-btn[data-action=queue]').waitFor();
  await page.keyboard.press('Enter');
  assert.equal(await card.count(),0);
  await reply('其他回复不能进入反馈');
  await page.waitForFunction(()=>!!window.finishReply);
  assert.equal(await card.count(),0);
  await reply(receipt('输入框没有按预期展开。'));
  await description.waitFor();
  assert.equal(await description.inputValue(),'输入框没有按预期展开。');
  assert.deepEqual(await page.evaluate(()=>window.sent.map(b=>b.message.split('\n\n')[0])),[first.message.split('\n\n')[0],first.message.split('\n\n')[0],'/feed 窗口图标异常','/feed/path','/feed 输入框异常']);
  await description.press('Escape');
  await card.waitFor({state:'detached'});
  const afterSubmit=await data();
  for (const answer of ['普通文字回复', '{"type":"being.feedback","version":1,"category":"bug","description":"不可信","submit":true}', '{"type":"being.feedback"']) {
    const sent=await page.evaluate(()=>window.sent.length);
    await compose('/feed 测试异常回复');
    await page.locator('#send-btn').click();
    await page.waitForFunction(n=>window.sent.length>n && !!window.finishReply,sent);
    await reply(answer);
    await page.locator('#send-btn[data-action=send]:disabled').waitFor();
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await card.count(),0);
    assert.equal((await data()).lookups,afterSubmit.lookups);
    assert.equal((await data()).captures,afterSubmit.captures);
  }
  await page.evaluate(()=>window.switchScene());
  assert.equal(await saved.count(),0);
  await compose('/');
  await page.getByRole('option',{name:'事项',exact:true}).waitFor();
  assert.equal(await option.count(),0);
  await page.keyboard.press('Escape');
  await plusButton.click();
  await menu.waitFor();
  assert.equal(await addFeedback.count(),0);
  const markers=await page.evaluate(()=>Object.entries(localStorage).filter(([name])=>name.startsWith('beings:feedback:v1:')));
  assert.equal(markers.length,1);
  assert.equal(markers[0][1],'1');
  assert.doesNotMatch(markers[0][0],/edited@|FB-TEST|图标|png/);
  await page.evaluate(()=>window.saveChat());
  await page.reload();
  await page.waitForFunction(()=>!!window.showComposer);
  await page.evaluate(()=>window.showComposer());
  await sentStatus.waitFor();
  assert.equal(await sentStatus.count(),1);
  assert.equal(await sentStatus.evaluate(el=>el.closest('.message.being').dataset.historySeq),'10');
  assert.equal(await sentStatus.locator('button,form').count(),0);
  assert.equal(await card.count(),0);
  assert.equal((await data()).tickets.length,count+1);
  assert.equal((await data()).receiptRequests,0);
  assert.equal((await data()).lookups,afterSubmit.lookups);
  assert.equal((await data()).captures,afterSubmit.captures);
  console.log('PASS submitted state restored across reload, no new editor, lookup, screenshot, ticket or receipt request.');
  // A second installation without the local flag must use the same key for this reply.
  const original=(await data()).ticket.feedback_id;
  await page.evaluate(name=>localStorage.removeItem(name),markers[0][0]);
  await page.reload();
  await page.waitForFunction(()=>!!window.showComposer);
  await page.evaluate(()=>window.showComposer());
  const restored=page.locator('#messages .message.being[data-history-seq="10"]');
  await restored.getByRole('button',{name:'编辑反馈'}).click();
  await description.fill('另一台设备的修改');
  await card.getByRole('button',{name:'移除截图'}).click();
  await sendFeedback.click();
  await card.getByText(/原稿已提交/).waitFor();
  assert.equal(await restored.locator('[data-feedback-submitted]').count(),0);
  assert.equal(await description.inputValue(),'另一台设备的修改');
  const replay=await data();
  assert.equal(replay.tickets.length,count+2);
  assert.equal(replay.tickets.at(-1).key,replay.tickets.at(-2).key);
  assert.equal(replay.ticket.feedback_id,original);
  assert.equal(replay.receiptRequests,0);
  await card.getByLabel('作为新反馈另交').check();
  await sendFeedback.click();
  await restored.locator('[data-feedback-submitted]').waitFor();
  const separate=await data();
  assert.notEqual(separate.tickets.at(-1).key,replay.tickets.at(-1).key);
  assert.equal(separate.ticket.description,'另一台设备的修改');
  console.log('PASS conflict preserves edits until a separate ticket is explicitly sent.');
  console.log('PASS inline /feed with real composer and simulated Being SSE, selection only, validated JSON on completion, no premature lookup or screenshot, invalid replies, edits, cancel, narrow window, manual submit, queue isolation, literal path and secondary scene exclusion.');
  console.log('PASS both entry points upload redacted Collect logs ZIPs, including runtime, errors, Portal, rotations and installer. Failed collection, cleanup, opt-in and retry verified.');
  console.log('PASS', environment.toUpperCase(), 'feedback dialog, five additional images, multi-select, overflow, replacement, native screenshot, retake, preview, removal, fallback, verified email, manual override, unbound, delayed and unavailable lookup, message action, validated retry, image, redacted log, success state and narrow window. Home, OSS and keychain simulated.');
}finally{
  await application?.close();
  await rm(dir,{recursive:true,force:true});
}
