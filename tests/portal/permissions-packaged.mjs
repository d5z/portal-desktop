// Exercise the packaged shell + embedded chat + real bundled Portal with an isolated profile.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { mkdtemp, mkdir, readFile, writeFile, rename, access, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { launchDesktop } from '../support/electron-lifecycle.mjs';
import { linkTestRuntime, desktopExecutable, waitForChatReady, clickWhenPointerReady } from '../support/desktop.mjs';

import { scheduledTask, verifyBackground } from './windows-background-access.mjs';
import { verifyTaskReads } from './task-read-access.mjs';
import {verifyNative} from './native-window.mjs';
import { verifyDevices, verifyInputs, verifyRecordings } from './device-access.mjs';
import {toolProfile,verifyLocalTools} from './local-tool-access.mjs';
import { managedChat } from '../support/managed-chat.mjs';
const chat=managedChat();
const directory = await mkdtemp(path.join(os.tmpdir(), 'portal-permissions-package-'));
const workspace = path.join(directory, 'workspace');
await mkdir(workspace); await mkdir('output/playwright', {recursive:true});
const pending = new Map(); let relay, nextId=0, relayGeneration=0, application, page, uploads=0;
const sceneStops = process.argv.includes('--scene-endings') ? [] : undefined;
const deviceNotices = process.argv.includes('--device-notices');
const sceneOutbox = !!sceneStops || process.argv.includes('--scene-outbox') || deviceNotices;
const queuedChat = process.argv.includes('--queued-chat');
const historyTest = process.argv.includes('--permission-history');
const callbacks=[];
let sentMessages=0;
const lostChat = process.argv.includes('--lost-chat');
let expectedToken = 'permission-test';
const receivedChat = [], sceneReplies = [];
const server = createServer((req,res) => {
  const url = new URL(req.url,'http://localhost');
  if(historyTest && req.method==='POST' && url.pathname.endsWith('/api/callback')) {
    let data='';
    req.setEncoding('utf8');
    req.on('data',chunk=>{data+=chunk});
    req.on('end',()=>{
      callbacks.push({submission:req.headers['x-portal-submission'],body:JSON.parse(data)});
      res.writeHead(202);res.end('{}');
    });
    return;
  }
  if(historyTest && req.method==='POST' && url.pathname.endsWith('/api/chat/stream')) sentMessages++;
  if(sceneStops && req.method==='POST' && url.pathname.endsWith('/api/stop')){
    let data='';
    req.setEncoding('utf8');
    req.on('data',chunk=>{data+=chunk});
    req.on('end',()=>{
      const {stream_id}=JSON.parse(data);
      sceneStops.push(stream_id);
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify({stopped:true,stream_id}));
    });
    return;
  }
  if((lostChat || queuedChat || sceneOutbox) && req.method==='POST' && url.pathname.endsWith('/api/chat/stream')){
    // Read the complete request, then close before any HTTP response. Count
    // arrivals here, since a single renderer call can produce multiple POSTs.
    let data='';
    req.setEncoding('utf8');
    req.on('data',chunk=>{data+=chunk});
    req.on('end',()=>{
      assert.equal(req.headers['x-portal-delivery-scope'],undefined);
      assert.equal(req.headers['x-portal-device-message'],undefined);
      receivedChat.push(JSON.parse(data));
      const response=sceneReplies.shift();
      if(typeof response==='function')return response(res,receivedChat.at(-1));
      if(response==='no-content'){res.writeHead(204);res.end();return;}
      if(response){
        res.writeHead(200,{'Content-Type':'text/event-stream'});
        if(response==='empty'){res.end();return;}
        res.write(': keepalive\n\n');
        if(response==='heartbeat'){res.end();return;}
        setTimeout(()=>res.destroy(),500);
      } else if (queuedChat || sceneOutbox) {
        assert.equal(url.searchParams.get('token'),'permission-test','must only deliver under the original subject');
        res.writeHead(202);res.end('{}');
      } else res.destroy();
    });
    return;
  }
  if(chat.accepts(req)) return chat.receive(req,res);
  if(req.method==='POST' && url.pathname.endsWith('/api/attachments')) uploads++;
  res.setHeader('Content-Type','application/json');
  if (url.pathname.endsWith('/api/stream/active')) {res.writeHead(204);res.end();return;}
  const data = url.pathname.endsWith('/api/history') ? {messages:[]}
    : url.pathname.endsWith('/api/scenes') ? {scenes:[]}
    : {being_name:'Permission fixture',status:'ok',sbs_enabled:false,presets:[]};
  res.end(JSON.stringify(data));
});
const sockets = new WebSocketServer({server,path:'/_relay'});
sockets.on('connection',socket => {
  let ready=false;
  socket.on('message',data=>{
    const msg=JSON.parse(data.toString());
    if (!ready) {assert.equal(msg.loom_token,expectedToken);relay=socket;relayGeneration++;ready=true;socket.send(JSON.stringify({ok:true,relay_keepalive:'text-v1'}));return;}
    if (msg.type==='keepalive') {socket.send(JSON.stringify({type:'keepalive_ack'}));return;}
    const entry=pending.get(msg.id); if(entry){clearTimeout(entry.timer);pending.delete(msg.id);entry.resolve(msg);}
  });
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
function call(command, name = 'portal_exec', args = {command},_meta,method='tools/call') {
  return new Promise((resolve,reject)=>{
    const id=++nextId;
    const timer=setTimeout(()=>{pending.delete(id);reject(new Error('Tool call timed out'));},30000);
    pending.set(id,{resolve,timer});
    relay.send(JSON.stringify({jsonrpc:'2.0',id,method,params:method==='tools/list'?{}:{name,arguments:args,_meta}}));
  });
}
async function reconnectedAfter(generation,timeout=20000) {
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline) {
    if(relayGeneration>generation && relay?.readyState===1) return;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  throw new Error('New permission runtime did not reconnect');
}
const lockEvents=process.argv.includes('--lock-events');
const recordings=process.argv.includes('--recordings');
const background=process.argv.includes('--windows-background');
if(background) assert.equal(process.platform,'win32');
const localTools=process.argv.includes('--local-tools');
validation: try {
  const executablePath = await desktopExecutable();
  await linkTestRuntime(path.join(directory,'profile'));
  let prompts = 0;
  const launch = async () => {
    application = await launchDesktop({executablePath,args:lockEvents||recordings||process.argv.includes('--devices')?['--use-fake-device-for-media-stream']:[],env:{...process.env,PORTAL_DESKTOP_USER_DATA:path.join(directory,'profile')}});
    page = await application.firstWindow();
    page.setDefaultTimeout(20000);
    page.on('console', message => {
      if (message.text().startsWith('[approval-ui] {"event":"opened",')) prompts++;
    });
  };
  await launch();
  await page.getByRole('button',{name:'连接我的 Being'}).waitFor();
  await page.evaluate(settings => window.beings.save(settings), {
    connectionLink: `http://127.0.0.1:${server.address().port}/fixture/?token=permission-test`,
    portalConfigPath:localTools?await toolProfile(directory,workspace):undefined,
    portalName: 'permission-test', workspace:historyTest?'':workspace, backgroundEnabled: background,
    autoStart: true, allowExec: true, kitsEnabled: false, permissionMode: 'supervised',
  });
  await waitForChatReady(page);
  if (process.argv.includes('--access-mode')) {
    const { verifyAccessMode } = await import('./access-mode.mjs');
    await reconnectedAfter(0);
    await verifyAccessMode({page,workspace,directory,call,chat,promptCount:()=>prompts,app:()=>application,restart:async()=>{
      const generation=relayGeneration;
      await application.close();
      await launch();
      await waitForChatReady(page);
      await reconnectedAfter(generation);
      return page;
    }});
    break validation;
  }
  const changeLegacyMode = async (mode) => {
    await page.locator('#options-trigger').click();
    await clickWhenPointerReady(page, page.locator('#client-settings-button'));
    await page.getByRole('tab',{name:'Portal',exact:true}).click();
    await page.getByRole('button',{name:'本机配置',exact:true}).click();
    assert.equal(await page.getByRole('radiogroup',{name:'电脑操作权限'}).count(),0);
    await page.getByRole('tab',{name:'权限',exact:true}).click();
    await page.locator('#settings-panel-permissions').getByRole('heading',{name:'文件与文件夹'}).waitFor();
    await page.locator('#close-client-settings').click();
    // Compatibility for existing profiles, independent of the local permissions UI.
    const settings=await page.evaluate(async()=> (await window.beings.snapshot()).settings);
    assert.equal(settings.permissionMode,undefined);
    const generation=relayGeneration;
    const saved=await page.evaluate(async settings=>(await window.beings.save(settings)).settings.permissionMode,{...settings,permissionMode:mode});
    assert.equal(saved,undefined);
    await reconnectedAfter(generation);
  };
  await reconnectedAfter(0);
  const review = async (name,args,allow,expectError=!allow,inspect,whileActive) => chat.step(page,args.command || args.path || name,async meta=>{
    const result=call('',name,args,meta);
    const dialog=page.locator('#tool-approval-dialog:visible');
    await Promise.race([dialog.waitFor(),result.then(reply=>assert.fail(JSON.stringify(reply)))]);
    if(inspect)await inspect(dialog);
    await dialog.locator(allow?'[data-approval-action=allow]':'[data-approval-action=deny]').click();
    const reply=await result;
    assert.equal(reply.result?.isError===true, expectError, JSON.stringify(reply));
    assert.equal(reply.error,undefined);
    await dialog.waitFor({state:'hidden'});
    return whileActive ? whileActive(reply,meta) : reply;
  });
  if (process.argv.includes('--workspace-commit')) {
    const note='migration.txt';
    const contents='saved in the original workspace';
    await writeFile(path.join(workspace,note),contents);
    for (const copy of [true,false]) {
      const target=path.join(directory,copy?'copied':'empty');
      await mkdir(target);
      await application.evaluate(({dialog},path)=>{
        dialog.showOpenDialog=async()=>({canceled:false,filePaths:[path]});
      },target);
      const selectAndSave=()=>page.evaluate(async copy=>{
        const api=window.beings;
        const {settings}=await api.snapshot();
        const choice=await api.selectWorkspace();
        const result=await api.save({...settings,workspace:choice.path,workspaceSelection:choice,
          workspaceChange:{from:settings.workspace,copy}});
        return result.settings.workspace;
      },copy);
      if(copy){
        // Exercise the same failed transaction as the engine tests, in this test profile only.
        const {DatabaseSync}=await import('node:sqlite');
        const profile=path.join(directory,'profile');
        const database=new DatabaseSync(path.join(profile,'permissions','permissions.sqlite3'));
        try{
          database.exec("CREATE TRIGGER reject_copy BEFORE INSERT ON workspace_commits BEGIN SELECT RAISE(ABORT,'failure'); END;");
          await assert.rejects(selectAndSave(),/beings:save/);
          assert.equal(await page.evaluate(async()=> (await window.beings.snapshot()).settings.workspace),workspace);
          assert.equal(await readFile(path.join(target,note),'utf8'),contents);
          await access(path.join(profile,'workspace-change.json'));
          await assert.rejects(access(path.join(profile,'workspace-pending.json')),{code:'ENOENT'});
          await page.evaluate(()=>window.beings.workspacePermission());
          console.log('PASS rejected permission commit rolls back settings and retains the copy journal');
        }finally{
          database.exec('DROP TRIGGER IF EXISTS reject_copy');
          database.close();
        }
      }
      const generation=relayGeneration;
      assert.equal(await selectAndSave(),target);
      await reconnectedAfter(generation);
      if(copy)assert.equal(await readFile(path.join(target,note),'utf8'),contents);
      else await assert.rejects(access(path.join(target,note)),{code:'ENOENT'});
      assert.equal(await readFile(path.join(workspace,note),'utf8'),contents);
      await application.close();
      await launch();
      await waitForChatReady(page);
      assert.equal(await page.evaluate(async()=> (await window.beings.snapshot()).settings.workspace),target);
      await page.evaluate(()=>window.beings.workspacePermission());
      console.log('PASS workspace commit, retained original and restart, copy='+copy);
    }
    break validation;
  }
  if (process.argv.includes('--file-management')) {
    const manage = 'portal_file_manage';
    const file = path.join(workspace, 'seed.txt');
    await writeFile(file, 'source');
    const target = path.join(workspace, 'approved');
    const moved = path.join(target, 'moved.txt');
    const request = {action:'mkdir',path:target,request_id:'folder-creation'};
    await review(manage,{action:'mkdir',path:target},false);
    await assert.rejects(access(target),{code:'ENOENT'});
    await review(manage,request,true);
    await review(manage,{action:'move',path:file,destination:moved},true,false, async dialog=>{
      const text=await dialog.innerText();
      assert(text.includes(JSON.stringify(file))&&text.includes(JSON.stringify(moved)),text);
    });
    assert.equal(await readFile(moved,'utf8'),'source');
    for (const args of [{action:'status',request_id:request.request_id}, request]) {
      await chat.step(page,'Check a previous file request',async ({scene_id})=>{
        const reply=call('',manage,args,{scene_id});
        const card=page.locator('#tool-approval-dialog[open]');
        await Promise.race([card.waitFor(),reply.then(r=>assert.fail(JSON.stringify(r)))]);
        assert.match(await card.innerText(),/允许此任务按现有权限继续吗/);
        await card.locator('[data-approval-action=allow]').click();
        const result=await reply;
        assert.equal(result.result?.replayed,true,JSON.stringify(result));
        assert.equal(result.result.status,'completed');
      });
    }
    console.log('PASS file management approval, denial, move and source verification for status and replay');
    break validation;
  }
  if (deviceNotices) {
    const { verifyDeviceNotices } = await import('./device-access.mjs');
    await verifyDeviceNotices({ page, replies: sceneReplies, promptCount: () => prompts });
    break validation;
  }
  if (process.argv.includes('--permission-language')) {
    const outside = path.join(directory, 'language-check');
    await mkdir(outside);
    for (const lang of ['en', 'zh']) {
      const en = lang === 'en';
      await page.locator('#options-trigger').click();
      await clickWhenPointerReady(page, page.locator('#client-settings-button'));
      await page.locator('#settings-tab-general').click();
      await page.locator('#display-language').selectOption(lang);
      await page.locator(en ? 'html[lang=en-US]' : 'html[lang=zh-CN]').waitFor();
      const tab = page.locator('#settings-tab-permissions');
      assert.equal(await tab.innerText(), en ? 'Permissions' : '权限');
      await tab.click();
      const panel = page.locator('#settings-panel-permissions');
      const labels = en ? ['Full access', 'Screen capture', 'Files and folders'] : ['完全访问', '屏幕捕获', '文件与文件夹'];
      for (const label of labels) await panel.getByText(label).first().waitFor();
      if (en) assert.doesNotMatch(await panel.innerText(), /\p{Script=Han}/u);
      await page.locator('#close-client-settings').click();
      const perm = await page.evaluate(() => window.beings.devicePermissions());
      if (!perm.enabled.includes('screenCapture'))
        await page.evaluate(({scope, revision}) => window.beings.changeDevicePermission(
          scope, revision, {kind:'switch', capability:'screenCapture', enabled:true}
        ), perm);
      const check = async (dialog, expected) => {
        const buttons = await dialog.locator('footer button').allInnerTexts();
        assert.deepEqual([...new Set(buttons.filter(Boolean))], expected);
        if (en) assert.doesNotMatch(await dialog.innerText(), /\p{Script=Han}/u);
      };
      await review('portal_screen_capture', {action:'captureDesktop'}, false, false,
        dialog => check(dialog, en ? ['Deny','Capture once'] : ['拒绝','仅本次截屏']));
      await review('portal_file_list', {path:outside}, false, true,
        dialog => check(dialog, en ? ['Deny','Allow for this task','Always allow'] : ['拒绝','此任务内允许','始终允许']));
      console.log('Permission settings, device consent and folder approval passed', lang);
    }
    break validation;
  }
  if(historyTest){
    const {verifyHistory}=await import('./permission-history.mjs');
    await verifyHistory({page,chat,call,callbacks,directory,sendCount:()=>sentMessages,
      change:async (token,reuse=true)=>{
        expectedToken=token;
        const before=relayGeneration;
        const result=page.evaluate(async link=>window.beings.save({... (await window.beings.snapshot()).settings,connectionLink:link}),
          'http://127.0.0.1:'+server.address().port+'/fixture/?token='+token);
        if(!reuse) await page.getByRole('button',{name:'使用该身份的独立目录',exact:true}).click();
        else for (let i=0;i<2;i++) {
          await page.getByRole('button',{name:'沿用原目录',exact:true}).click();
          if(!i)await page.getByText(/确认允许新身份使用此目录/).waitFor();
        }
        const next=await result;
        await reconnectedAfter(before);
        return next;
      },
      restart:async(seed)=>{
        await application.close();
        if(seed)await seed();
        const before=relayGeneration;
        await launch();
        await reconnectedAfter(before);
        return page;
      }});
    break validation;
  }
  const switchDirect = async token => {
    const before=relayGeneration;
    expectedToken=token;
    const pendingSave=page.evaluate(async link=>{
      const {settings}=await window.beings.snapshot();
      return window.beings.save({...settings,connectionLink:link});
    },'http://127.0.0.1:'+server.address().port+'/fixture/?token='+token);
    await page.getByRole('button',{name:'使用该身份的独立目录',exact:true}).click();
    const result=await pendingSave;
    await reconnectedAfter(before);
    return result.deliveryScope;
  };
  if(sceneOutbox){
    const {verifySceneOutbox}=await import('./scene-outbox.mjs');
    await verifySceneOutbox({page,receivedChat,replies:sceneReplies,stops:sceneStops,restart:async()=>{
      await application.close();await launch();return page;
    }});
    break validation;
  }
  if(queuedChat){
    const original=await page.evaluate(async()=>(await window.beings.snapshot()).deliveryScope);
    const input=page.locator('#chat-frame #input');
    await input.click();await page.keyboard.insertText('正在核对');
    await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/api/chat/stream')&&r.status()===202),
      page.getByRole('button',{name:'发送消息',exact:true}).click(),
    ]);
    const queued='仅原主体可提交';
    await input.click();await page.keyboard.insertText(queued);await input.press('Control+Enter');
    await page.locator('.composer-queue-item').filter({hasText:queued}).waitFor();
    await page.getByRole('button',{name:'取消排队：'+queued,exact:true}).and(page.locator(':enabled')).waitFor();
    assert.equal(receivedChat.length,1);
    assert.notEqual(await switchDirect('other-direct'),original);
    await application.close();await launch();await waitForChatReady(page);
    assert.equal(await page.locator('.composer-queue-item').count(),0);
    assert.equal(receivedChat.length,1);
    await Promise.all([
      page.waitForResponse(r=>r.url().endsWith('/api/chat/stream')&&r.status()===202),
      switchDirect('permission-test').then(scope=>assert.equal(scope,original)),
    ]);
    await page.waitForFunction(()=>!document.querySelector('.composer-queue-item'));
    assert.equal(receivedChat.length,2);
    assert(receivedChat[1].message.includes(queued));
    console.log('PASS only the original direct subject drains its queued message, exactly once');
    break validation;
  }
  if(lostChat){
    const message='校对后保留原稿';
    await page.locator('#chat-frame #input').click();
    await page.keyboard.insertText(message);
    await page.getByRole('button',{name:'发送消息',exact:true}).click();
    await page.getByText(/发送结果待确认/).first().waitFor();
    assert.equal(receivedChat.length,2);
    assert(receivedChat[0].message.includes(message));
    assert(receivedChat[0].scene_id);
    // The desktop proxy returns 502 on disconnect, so ordinary text retries once.
    assert.equal(receivedChat[1].scene_id,receivedChat[0].scene_id);
    assert.equal(receivedChat[1].message,receivedChat[0].message);
    await page.getByRole('button',{name:'重试',exact:true}).click();
    await page.getByRole('alert').filter({hasText:/原消息可能已被接收/}).waitFor();
    await page.getByRole('button',{name:'确认重发',exact:true}).waitFor();
    assert.equal(receivedChat.length,2);
    await application.close();
    await launch();
    for(const reload of [false,true]){
      if(reload)await page.reload();
      await waitForChatReady(page);
      const notice=page.locator('.composer-queue-status').first();
      await notice.waitFor();
      assert((await page.locator('body').innerText()).includes(message));
      assert.match(await notice.getAttribute('aria-label'),/原对话核对历史/);
      const scene=await page.evaluate(async()=> (await window.beings.snapshot()).chatScene.scene_id);
      assert.equal(scene,receivedChat[0].scene_id);
      assert.equal(receivedChat.length,2);
    }
    const original=await page.evaluate(async()=>(await window.beings.snapshot()).deliveryScope);
    assert.notEqual(await switchDirect('other-direct'),original);
    await application.close();await launch();await waitForChatReady(page);
    assert.equal(await page.locator('.composer-queue-status').count(),0);
    assert(!(await page.locator('body').innerText()).includes(message));
    assert.equal(await switchDirect('permission-test'),original);
    await page.locator('.composer-queue-status').first().waitFor();
    assert((await page.locator('body').innerText()).includes(message));
    assert.equal(receivedChat.length,2);
    console.log('PASS packaged chat lost receipt: one automatic 502 retry, manual retry warning, original text and scene retained after restart and reload, no replay');
    break validation;
  }
  if(recordings){
    await page.evaluate(async()=>{
      for(const capability of ['microphone','camera']){
        const {scope,revision}=await window.beings.devicePermissions();
        await window.beings.changeDevicePermission(scope,revision,{kind:'switch',capability,enabled:true});
      }
    });
    await verifyRecordings({page,application,chat,call});
    assert.equal(uploads,0);
    break validation;
  }
  if(lockEvents || process.argv.includes('--real-inputs')){
    await verifyInputs({page,application,chat,call,directory,synthetic:lockEvents});
    assert.equal(uploads,0);
    break validation;
  }
  if(background){
    let previous=relayGeneration;
    await verifyBackground({page,directory,workspace,call,review,chat,reconnect:async()=>{
      await reconnectedAfter(previous,60000);
      previous=relayGeneration;
    }});
    break validation;
  }
  if(process.argv.includes('--remove-scene')){
    const label='待核对的本机对话';
    const {original,target}=await page.evaluate(async label=>{
      const {settings:{endpoint},chatScene:{scene_id:original}}=await window.beings.snapshot();
      const created=await window.beings.changeChatSession('create',label,endpoint);
      await window.beings.changeChatSession('select',original,endpoint);
      return {original,target:created.chatScene.scene_id};
    },label);
    assert.notEqual(target,original);
    await page.reload();
    await waitForChatReady(page);
    const scenes=()=>page.evaluate(async()=>{
      const {chatScene,chatSessions}=await window.beings.snapshot();
      return [chatScene.scene_id,chatSessions.map(row=>row.scene_id)];
    });
    for(const confirm of [false,true]){
      await page.getByRole('button',{name:'查看历史对话'}).click();
      const menu=page.getByRole('group',{name:'对话列表',exact:true});
      await menu.getByRole('button',{name:label,exact:true}).hover();
      await menu.getByRole('button',{name:'删除对话：'+label,exact:true}).click();
      const dialog=page.getByRole('dialog',{name:'删除对话？'});
      const review=await dialog.innerText();
      assert(review.includes(label)&&review.includes(target));
      await dialog.getByRole('button',{name:confirm?'移除 1 个对话':'取消'}).click();
      await dialog.waitFor({state:'hidden'});
      assert.deepEqual(await scenes(),[original,confirm?[original]:[original,target]]);
    }
    await application.close();
    await launch();
    await waitForChatReady(page);
    assert.deepEqual(await scenes(),[original,[original]]);
    console.log('PASS packaged conversation removal: cancel, confirm exact ID, restart and retain original');
    break validation;
  }
  if(process.argv.includes('--task-reads')){
    await verifyTaskReads({page, chat, call, promptCount:()=>prompts});
    break validation;
  }
  if(localTools || process.argv.includes('--devices')||process.argv.includes('--native-actions')){
    const list=async()=> (await call('',undefined,{},undefined,'tools/list')).result.tools.map(tool=>tool.name);
    const verify = localTools ? verifyLocalTools : process.argv.includes('--native-actions') ? verifyNative : verifyDevices;
    await verify({page,application,directory,review,chat,call,list,promptCount:()=>prompts,restart:async()=>{
      const generation=relayGeneration;
      await page.evaluate(async()=>{const {settings}=await window.beings.snapshot();await window.beings.save({...settings,kitsEnabled:true})});
      await reconnectedAfter(generation);
    }});
    if(!localTools) assert.equal(uploads,0,'Adding a local draft must not upload an attachment');
    break validation;
  }
  if(process.argv.includes('--work-review')){
    const {verifyWorkReview}=await import('./work-review.mjs');
    await verifyWorkReview({page,chat,call,workspace,prompts:()=>prompts,restart:async()=>{
      await application.close(); const before=relayGeneration; await launch();await waitForChatReady(page);await reconnectedAfter(before);return page;
    }});
    break validation;
  }
  const confirmWorkSource=async (dialog,reply)=>{
    await Promise.race([dialog.waitFor(),reply.then(value=>assert.fail(JSON.stringify(value)))]);
    assert.match(await dialog.innerText(),/允许此任务按现有权限继续吗/);
    assert.equal(await dialog.locator('[data-approval-action=allow-options]').count(),0);
    await dialog.locator('[data-approval-action=allow]').click();
    await dialog.getByText(/允许此任务按现有权限继续吗/).waitFor({state:'hidden'});
  };
  if(process.argv.includes('--project-review')){
    const dialog=page.locator('#tool-approval-dialog[open]');
    const name='Build the selected project';
    const folder=path.join(workspace,'selected project');
    await mkdir(folder);
    const goal=await page.evaluate(async title=>{
      const {settings}=await window.beings.snapshot();
      const response=await fetch('beings://desktop/api/work/goals',{
        method:'POST',headers:{'Content-Type':'application/json','X-Being-Endpoint':settings.endpoint},
        body:JSON.stringify({title,outcome:'',acceptanceCriteria:[],status:'active'}),
      });
      if(!response.ok)throw Error(await response.text());
      return response.json();
    },name);
    const reviewDirectory=async(meta,input,allow,operation='project.add')=>{
      const reply=call('', 'portal_work',{operation,input},meta);
      const count=prompts;
      if(!meta.portal_submission) await confirmWorkSource(dialog,reply);
      await Promise.race([dialog.waitFor(),reply.then(value=>assert.fail(JSON.stringify(value)))]);
      const text=await dialog.innerText();
      assert.match(text,/此任务内允许/);
      assert(await dialog.locator('[data-approval-action=allow-options]').isVisible());
      if(allow==='always'){
        await dialog.locator('[data-approval-action=allow-options]').click();
        await dialog.locator('[data-approval-action=review-always]').click();
        const confirm=dialog.locator('[data-approval-action=always]');
        await confirm.waitFor();
        assert.match(await dialog.innerText(),/不会自动重建/);
        await confirm.click();
      }else await dialog.locator(allow?'[data-approval-action=allow]':'[data-approval-action=deny]').click();
      const result=await Promise.race([reply,page.waitForFunction(before=>{
        const card=document.querySelector('#tool-approval-dialog[open]');
        return !!card?.querySelector('[data-approval-action=deny]')&&card.innerText!==before;
      },text).then(()=>null)]);
      if(!result){
        await dialog.locator('[data-approval-action=deny]').click();
        await reply;
        assert.fail('Second approval for the same project directory');
      }
      await dialog.waitFor({state:'hidden'});
      // The explicit scope review has its own view id. No other screen may open.
      assert.equal(prompts-count,(meta.portal_submission?0:1)+(allow==='always'?2:1));
      assert(text.includes(input.project_id ?? input.name)&&text.includes(input.directory)&&text.includes(goal.id),text);
      assert(!text.includes('"isolation"'),text);
      return result;
    };
    const input={name:'Example',directory:folder,goal_id:goal.id};
    let registered;
    const receipt=async meta=>{
      const reply=call('', 'portal_work',{operation:'project.add',input},meta);
      const result=await Promise.race([reply,dialog.waitFor().then(()=>null)]);
      if(!result){
        await dialog.locator('[data-approval-action=deny]').click();
        await reply;
        assert.fail('Prompt for completed registration');
      }
      const {project}=JSON.parse(result.result.content[0].text);
      assert.equal(project.id,registered);
      assert(!('registration' in project));
    };
    await chat.step(page,name,async meta=>{
      const response=await reviewDirectory({scene_id:meta.scene_id},input,true);
      const {project}=JSON.parse(response.result.content[0].text);
      assert.equal(project.goalId,goal.id);
      assert.equal(project.name,input.name);
      assert.equal(project.directory,folder);
      registered=project.id;
      await receipt(meta);
      const other={...input,name:'Another',directory:path.join(workspace,'other'),create_directory:true};
      const denied=await reviewDirectory(meta,other,false);
      assert.equal(denied.result.isError,true);
      const retry=await call('','portal_work',{operation:'project.add',input:other},meta);
      assert.equal(retry.result.isError,true);
      await assert.rejects(access(other.directory));
      assert.equal(prompts,3);
    });
    console.log('PASS one approval per project operation, linked directory registered, same submission reused receipt, refusal and equivalent retry created nothing');
    const grants=()=>page.evaluate(async()=> (await window.beings.localFilePermissions()).projectGrants);
    assert.deepEqual(await grants(),[]);
    await chat.step(page,'Register again',async meta=>{
      const result=await reviewDirectory({scene_id:meta.scene_id},input,'always');
      assert.equal(JSON.parse(result.result.content[0].text).project.id,registered);
    });
    const [saved]=await grants();
    assert.equal(saved.directory,folder);
    assert.equal(saved.goalId,goal.id);
    await chat.step(page,'Check the registration',receipt);
    await page.locator('#options-trigger').click();
    await clickWhenPointerReady(page,page.locator('#client-settings-button'));
    await page.getByRole('tab',{name:'权限',exact:true}).click();
    const panel=page.locator('#settings-panel-permissions');
    await panel.getByText(folder,{exact:true}).waitFor();
    await panel.getByRole('button',{name:'撤销',exact:true}).click();
    await panel.getByText(folder,{exact:true}).waitFor({state:'hidden'});
    await page.locator('#close-client-settings').click();
    assert.deepEqual(await grants(),[]);
    await chat.step(page,'Register after revocation',async meta=>reviewDirectory(meta,input,false));
    assert.equal(prompts,7);
    console.log('PASS always confirmation, scoped reuse in new submission, visible revocation, ask again after revocation');
    await chat.step(page,'Connect an existing project folder',async meta=>{
      const create=call('','portal_work',{operation:'project.add',input:{name:'Standalone',goal_id:goal.id}},meta);
      await dialog.locator('[data-approval-action=allow]').click();
      const {project}=JSON.parse((await create).result.content[0].text);
      assert.equal(project.directory,'');
      const directory=path.join(workspace,'linked');
      await mkdir(directory);
      const attach={project_id:project.id,directory};
      const operation='project.attach-directory';
      const result=await reviewDirectory(meta,attach,true,operation);
      const attached=JSON.parse(result.result.content[0].text).project;
      assert.equal(attached.directory,directory);
      assert.equal(attached.id,project.id);
      const repeated=await call('','portal_work',{operation,input:attach},meta);
      assert.deepEqual(JSON.parse(repeated.result.content[0].text).project,attached);
      assert.equal(prompts,9);
    });
    console.log('PASS one folder review for attachment to an existing project and no repeated dispatch');
    break validation;
  }
  if(process.argv.includes('--manual-chat')){
    const dialog=page.locator('#tool-approval-dialog[open]');
    const help=async (name,args,source,expected)=>{
      const reply=call('',name,args,source);
      const result=await Promise.race([reply,dialog.waitFor().then(()=>null)]);
      if(!result){
        await dialog.locator('[data-approval-action=deny]').click();
        await reply;
        assert.fail('Unexpected approval for Work documentation: '+JSON.stringify(args));
      }
      if(expected){
        assert(!result.error && !result.result.isError,JSON.stringify(result));
        assert.match(result.result.content[0].text,expected);
      }else assert(result.error||result.result.isError,JSON.stringify(result));
      return result.result;
    };
    const idleScene = await page.evaluate(async () => (await window.beings.snapshot()).chatScene.scene_id);
    const idle = { scene_id: idleScene };
    await help('portal_work', { operation: 'task' }, idle, /task\.get/);
    await help('portal_work', { operation: 'goal.plan' }, idle, /work-plan/);
    await help('portal_exec', { command: 'heart-portal work task --help' }, idle, /task\.get/);
    const inactive = await help('portal_work', { operation: 'task.list' }, idle);
    assert.match(JSON.stringify(inactive), /No active submission/);
    for(const message of ['Review my build plan','继续']){
      await chat.step(page,message,async meta=>{
        const manual={scene_id:meta.scene_id};
        await help('portal_work',{operation:'goal'},manual,/goal\.plan/);
        const unknown=await help('portal_work',{operation:'project.create.help'},manual);
        assert.equal(unknown.error.error,'unknown_operation');
        assert(unknown.error.allowed.includes('project.add'));
        await help('portal_client',{capability:'work',operation:'project.create.help'},meta);
        await help('portal_work',{operation:'project.add.help'},manual,/project\.add/);
        await help('portal_work',{operation:'project.create.help',input:{name:'not a write'}},manual);
        await help('portal_work',{operation:'project.create',input:{name:'unknown write'}},meta);
        await help('portal_work',{operation:'goal.plan'},manual,/work-plan/);
        await help('portal_work',{},meta,/groups/);
        await help('portal_client',{capability:'work',operation:'task.get.help'},meta);
        await help('portal_exec',{command:'heart-portal work task --help'},manual,/task\.get/);
        await help('portal_work',{operation:'task.delete.help',input:{item_id:'fake'}},manual);
        await help('portal_work',{operation:'task'}, {...manual,portal_step:'unbound'});
      });
    }
    assert.equal(prompts,0);
    console.log('PASS Work discovery, group and operation help, plan guidance and invalid help: zero prompts across two submissions');
    const denyCreate=async (meta)=>{
      const reply=call('', 'portal_work', {operation:'goal.create',input:{title:'Create a goal'}}, {scene_id:meta.scene_id});
      await confirmWorkSource(dialog,reply);
      await Promise.race([dialog.getByText(/整理目标、项目和任务/).waitFor(),reply.then(result=>assert.fail(JSON.stringify(result)))]);
      assert.doesNotMatch(await dialog.innerText(),/未收到任务关联|仅当此操作属于/);
      assert.match(await dialog.innerText(),/整理目标、项目和任务/);
      assert.equal(await dialog.locator('[data-approval-action=allow]').innerText(),'此任务内允许');
      assert.equal(await dialog.locator('[data-approval-action=deny]').innerText(),'拒绝');
      assert(await dialog.locator('[data-approval-action=allow-options]').isVisible());
      await dialog.locator('[data-approval-action=deny]').click();
      await dialog.waitFor({state:'hidden'});
      assert.equal((await reply).result.isError,true);
    };
    await chat.step(page,'Review goal operations',async meta=>{
      await denyCreate(meta);
      for(const source of [{scene_id:meta.scene_id}, {...meta,portal_step:'again'}]){
        const retry=call('', 'portal_work', {operation:'goal.create',input:{title:'Create a goal'}}, source);
        const result=await Promise.race([retry,dialog.waitFor().then(()=>null)]);
        if(!result){
          await dialog.locator('[data-approval-action=deny]').click();
          await retry;
          assert.fail('Repeated Work prompt after refusal in the same submission');
        }
        assert.equal(result.result.isError,true);
        assert.match(JSON.stringify(result),/denied by user/i);
      }
      assert.equal(prompts,2);
    });
    await chat.step(page,'Review goal operations',denyCreate);
    assert.equal(prompts,4);
    await chat.step(page,'继续',async meta=>{
      const source={scene_id:meta.scene_id};
      const name='Documentation only --help';
      await help('portal_work',{operation:'project.add.help'},source,/project\.add/);
      const args={operation:'project.add',input:{name}};
      const create=call('', 'portal_work', args,source);
      await confirmWorkSource(dialog,create);
      await Promise.race([dialog.getByText(/整理目标、项目和任务/).waitFor(),create.then(result=>assert.fail(JSON.stringify(result)))]);
      assert.match(await dialog.innerText(),/整理目标、项目和任务/);
      assert((await dialog.innerText()).includes(name));
      await dialog.locator('[data-approval-action=deny]').click();
      assert.equal((await create).result.isError,true);
      await dialog.waitFor({state:'hidden'});
      const alias=await call('', 'portal_client',{capability:'work',...args},meta);
      assert(alias.result.isError);
      assert.match(JSON.stringify(alias),/portal_work/);
      const listing=call('', 'portal_work',{operation:'project.list'},source);
      const projects=await listing;
      assert(!projects.error&&!projects.result.isError,JSON.stringify(projects));
      assert(!projects.result.content[0].text.includes(name));
      await dialog.waitFor({state:'hidden'});
    });
    assert.equal(prompts,6);
    console.log('PASS project help grants no action, legacy entry refused, denied creation leaves no project, verified listing is silent');
    const command='echo approved>confirmed.txt';
    await chat.step(page,'Create a new text file after confirmation',async meta=>{
      const malformed=await call(command,'portal_exec',{command},{scene_id:meta.scene_id,portal_step:meta.portal_step});
      assert.match(JSON.stringify(malformed),/malformed submission/i);
      const answer=call(command,'portal_exec',{command},{scene_id:meta.scene_id});
      await Promise.race([dialog.waitFor(),answer.then(reply=>assert.fail(JSON.stringify(reply)))]);
      assert.match(await dialog.innerText(),/Create a new text file after confirmation/);
      await assert.rejects(access(path.join(workspace,'confirmed.txt')));
      await dialog.locator('[data-approval-action=allow]').click();
      const reply=await answer;
      assert(!reply.result?.isError && !reply.error, JSON.stringify(reply));
      await dialog.waitFor({state:'hidden'});
      const again=await call(command,'portal_exec',{command},{scene_id:meta.scene_id});
      assert(!again.result?.isError && !again.error,JSON.stringify(again));
      assert.equal(prompts,7);
    });
    await chat.step(page,'Try another task in the same directory',async meta=>{
      const again=call(command,'portal_exec',{command},{scene_id:meta.scene_id});
      await Promise.race([dialog.waitFor(),again.then(result=>assert.fail(JSON.stringify(result)))]);
      await dialog.locator('[data-approval-action=deny]').click();
      assert.equal((await again).result.isError,true);
      await dialog.waitFor({state:'hidden'});
      const refused=await call(command,'portal_exec',{command},meta);
      assert.equal(refused.result.isError,true);
      assert.match(JSON.stringify(refused),/denied by user/i);
    });
    assert.equal(prompts,8);
    assert.match(await readFile(path.join(workspace,'confirmed.txt'),'utf8'),/approved/);
    console.log('PASS Work refusal suppresses retries only until next submission, manual association, malformed metadata rejection and explicit approval');
    break validation;
  }
  const unbound=await call('echo unbound>unbound.txt');
  assert.match(JSON.stringify(unbound),/source conversation|active submission/i);
  await assert.rejects(access(path.join(workspace,'unbound.txt')));
  await review('portal_exec',{command:'echo sandbox>sandbox.txt'},true);
  assert.match(await readFile(path.join(workspace,'sandbox.txt'),'utf8'),/sandbox/);
  await review('portal_exec',{command:'echo denied>denied.txt'},false);
  await assert.rejects(access(path.join(workspace,'denied.txt')));
  const escalated=await chat.step(page,'host request',meta=>call('', 'portal_exec', {
    command:'echo escalated>escalated.txt',sandbox_permissions:'require_escalated',justification:'Test host approval',
  },meta));
  assert.match(JSON.stringify(escalated),/default execution scope/i);
  await assert.rejects(access(path.join(workspace,'escalated.txt')));
  if(process.platform==='darwin'){
    await writeFile(path.join(directory,'outside-secret'),'private-test-content');
    const outside=await review('portal_exec',{command:'cat ../outside-secret'},true,true);
    assert.doesNotMatch(JSON.stringify(outside),/private-test-content/);
  }
  const supervisedPrompts=prompts;
  assert.equal(supervisedPrompts,process.platform==='darwin'?3:2);
  await changeLegacyMode('full-access');
  await review('portal_exec',{command:'echo full>full.txt'},true);
  assert.match(await readFile(path.join(workspace,'full.txt'),'utf8'),/full/);
  await application.close();
  const beforeRestart=relayGeneration;
  await launch();
  await waitForChatReady(page);
  await reconnectedAfter(beforeRestart);
  assert.equal(await page.evaluate(async()=>(await window.beings.snapshot()).settings.permissionMode),undefined);
  for(const content of ['first','second']){
    await review('portal_file_write',{path:'after-restart.txt',content},true);
    assert.equal(await readFile(path.join(workspace,'after-restart.txt'),'utf8'),content);
  }
  assert.equal(prompts - supervisedPrompts, 3, 'Legacy settings must never enable full access');
  await changeLegacyMode('supervised');
  const finalWrite=await review('portal_file_write', {path:'refused.txt',content:'blocked'},false);
  assert.match(JSON.stringify(finalWrite),/approval|denied|rejected/i);
  await assert.rejects(access(path.join(workspace,'refused.txt')));
  assert.equal(prompts,supervisedPrompts+4);

  // Ordinary writes above use the directory review. A protected file still
  // requires a fresh replacement decision bound to its exact contents.
  const existing = '.env.test';
  const original = path.join(workspace, existing);
  await writeFile(original,'second');
  const overwrite = (content, allow, expectError, inspect) =>
    review('portal_file_write', {path: existing, content}, allow, expectError, async dialog => {
      const text = await dialog.innerText();
      assert(text.includes(existing) && text.includes('新内容') && text.includes(content), text);
      assert.equal(await dialog.locator('[data-approval-action=allow]').innerText(), '确认覆盖');
      assert.equal(await dialog.locator('[data-approval-action=deny]').innerText(), '取消');
      assert.equal(await dialog.locator('[data-approval-action=review-always]').count(), 0);
      assert.equal(await dialog.evaluate(element => document.activeElement === element), true);
      if (inspect) await inspect(dialog);
    });
  await overwrite('discarded', false, true, async dialog => {
    await page.keyboard.press('Enter');
    assert(await dialog.isVisible());
    await dialog.screenshot({ path: 'test-results/overwrite-confirm.png' });
  });
  assert.equal(await readFile(original, 'utf8'), 'second');
  await overwrite('stale decision', true, true, () => writeFile(original, 'changed during review'));
  assert.equal(await readFile(original, 'utf8'), 'changed during review');
  const moved = path.join(workspace, 'original-moved.txt');
  await overwrite('wrong object', true, true, async () => {
    await rename(original, moved);
    await writeFile(original, 'another file, same name');
  });
  assert.equal(await readFile(moved, 'utf8'), 'changed during review');
  assert.equal(await readFile(original, 'utf8'), 'another file, same name');
  await overwrite('reviewed again', true, false);
  assert.equal(await readFile(original, 'utf8'), 'reviewed again');
  await review('portal_file_edit', {path: existing, old_text: 'again', new_text: 'once'}, true, false, async dialog => {
    assert.match(await dialog.innerText(), /原文\s*"again"\s*替换为\s*"once"/);
    assert.equal(await dialog.locator('[data-approval-action=allow]').innerText(), '确认覆盖');
  });
  assert.equal(await readFile(original, 'utf8'), 'reviewed once');
  assert.equal(prompts, supervisedPrompts + 9);
  console.log('PASS overwrite: explicit one-shot action, keyboard safety, cancel, stale target and fresh review.');
  console.log('PASS packaged app: verified chat source, approvals, host restriction, legacy settings across restart and explicit refusal.');
} catch (error) {
  // Preserve the original failure if Electron is still releasing its profile.
  console.error('Packaged permissions assertion failed', error);
  throw error;
} finally {
  if(page) await page.evaluate(()=>window.beings.stopPortal()).catch(()=>{});
  try { await application?.close(); }
  finally { if(background) await scheduledTask(directory,true); }
  for(const entry of pending.values()) clearTimeout(entry.timer);
  for(const socket of sockets.clients) socket.terminate();sockets.close();
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  await rm(directory,{recursive:true,force:true,maxRetries:10,retryDelay:250});
}
