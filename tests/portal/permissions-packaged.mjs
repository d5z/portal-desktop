// Exercise the packaged shell + embedded chat + real bundled Portal with an isolated profile.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import { mkdtemp, mkdir, readFile, writeFile, access, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { launchDesktop } from '../support/electron-lifecycle.mjs';
import { desktopExecutable, waitForChatReady, clickWhenPointerReady } from '../support/desktop.mjs';

const directory = await mkdtemp(path.join(os.tmpdir(), 'portal-permissions-package-'));
const workspace = path.join(directory, 'workspace');
await mkdir(workspace); await mkdir('output/playwright', {recursive:true});
const pending = new Map(); let relay, nextId=0, relayGeneration=0, application, page;
const server = createServer((req,res) => {
  const url = new URL(req.url,'http://localhost');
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
    if (!ready) {assert.equal(msg.loom_token,'permission-test');relay=socket;relayGeneration++;ready=true;socket.send(JSON.stringify({ok:true,relay_keepalive:'text-v1'}));return;}
    if (msg.type==='keepalive') {socket.send(JSON.stringify({type:'keepalive_ack'}));return;}
    const entry=pending.get(msg.id); if(entry){clearTimeout(entry.timer);pending.delete(msg.id);entry.resolve(msg);}
  });
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
function call(command, name = 'portal_exec', args = {command}) {
  return new Promise((resolve,reject)=>{
    const id=++nextId;
    const timer=setTimeout(()=>{pending.delete(id);reject(new Error('Tool call timed out'));},30000);
    pending.set(id,{resolve,timer});
    relay.send(JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{name,arguments:args}}));
  });
}
async function reconnectedAfter(generation) {
  const deadline=Date.now()+20000;
  while(Date.now()<deadline) {
    if(relayGeneration>generation && relay?.readyState===1) return;
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  throw new Error('New permission runtime did not reconnect');
}
try {
  const executablePath = await desktopExecutable();
  let prompts = 0;
  const launch = async () => {
    application = await launchDesktop({executablePath,env:{...process.env,PORTAL_DESKTOP_USER_DATA:path.join(directory,'profile')}});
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
    portalName: 'permission-test', workspace, backgroundEnabled: false,
    autoStart: true, allowExec: true, kitsEnabled: false, permissionMode: 'supervised',
  });
  await waitForChatReady(page);
  const changeMode = async (current, next, mode) => {
    await page.locator('#options-trigger').click();
    await clickWhenPointerReady(page, page.locator('#client-settings-button'));
    await page.getByRole('tab',{name:'Portal',exact:true}).click();
    await page.getByRole('button',{name:'本机配置',exact:true}).click();
    const picker = page.getByRole('radiogroup',{name:'电脑操作权限'});
    assert.equal(await picker.getByRole('radio',{name:current}).getAttribute('aria-checked'),'true');
    await picker.getByRole('radio',{name:next}).click();
    const before = relayGeneration;
    await page.locator('#save-settings').click();
    await page.waitForFunction(async value => (await window.beings.snapshot()).settings.permissionMode === value && !document.querySelector('#save-settings').disabled, mode);
    await page.locator('#close-client-settings').click();
    await reconnectedAfter(before);
  };
  await reconnectedAfter(0);
  const ordinaryCall=call('echo sandbox>sandbox.txt');
  await page.getByRole('button',{name:'允许这一次',exact:true}).click();
  const ordinary=await ordinaryCall;
  assert.notEqual(ordinary.result?.isError,true,JSON.stringify(ordinary));
  const denied=call('', 'portal_exec', {command:'echo denied>denied.txt',sandbox_permissions:'require_escalated',justification:'Test host approval'});
  await page.getByRole('button',{name:'拒绝',exact:true}).click();
  assert.match(JSON.stringify(await denied),/approval|denied|rejected/i);
  await assert.rejects(access(path.join(workspace,'denied.txt')));
  const approved=call('', 'portal_exec', {command:'echo approved>approved.txt',sandbox_permissions:'require_escalated',justification:'Test host approval'});
  await page.getByRole('button',{name:'允许这一次'}).waitFor();
  await page.getByText('本机工具',{exact:false}).waitFor();
  await page.screenshot({path:'output/playwright/permissions-approved-sandbox.png'});
  await page.getByRole('button',{name:'允许这一次'}).click();
  const result=await approved;
  assert.equal(result.error,undefined,JSON.stringify(result));
  assert.notEqual(result.result?.isError,true,JSON.stringify(result));
  assert.match(await readFile(path.join(workspace,'approved.txt'),'utf8'),/approved/);
  const readOutside = () => call('cat ../outside-secret');
  if(process.platform==='darwin') {
    await writeFile(path.join(directory,'outside-secret'), 'private-test-content');
    const outside=readOutside();
    await page.getByRole('button',{name:'允许这一次',exact:true}).click();
    const blocked=await outside;
    assert.equal(blocked.result?.isError,true,JSON.stringify(blocked));
    assert.doesNotMatch(JSON.stringify(blocked),/private-test-content/);
  }
  const supervisedPrompts = prompts;
  assert.equal(supervisedPrompts, process.platform === 'darwin' ? 4 : 3);
  await changeMode(/每次询问/, /完全访问/, 'full-access');
  if (process.platform === 'darwin') assert.match(JSON.stringify(await readOutside()), /private-test-content/);
  const full=await call('echo full>full.txt');
  assert.equal(full.error,undefined,JSON.stringify(full));
  assert.notEqual(full.result?.isError,true,JSON.stringify(full));
  assert.match(await readFile(path.join(workspace,'full.txt'),'utf8'),/full/);
  await application.close();
  const beforeRestart = relayGeneration;
  await launch();
  await waitForChatReady(page);
  await reconnectedAfter(beforeRestart);
  if (process.platform === 'darwin') assert.match(JSON.stringify(await readOutside()), /private-test-content/);
  for (const content of ['first','second']) {
    const write = await call('', 'portal_file_write', {path:'after-restart.txt',content});
    assert.equal(write.error,undefined,JSON.stringify(write));
    assert.equal(await readFile(path.join(workspace,'after-restart.txt'),'utf8'),content);
  }
  assert.equal(prompts - supervisedPrompts, 0, 'Full access must not open an approval before or after restart');
  console.log('Full access approval dialogs:', prompts - supervisedPrompts);
  await changeMode(/完全访问/, /每次询问/, 'supervised');
  const finalWrite=call('', 'portal_file_write', {path:'refused.txt',content:'blocked'});
  await page.getByRole('button',{name:'拒绝',exact:true}).click();
  assert.match(JSON.stringify(await finalWrite),/approval|denied|rejected/i);
  await assert.rejects(access(path.join(workspace,'refused.txt')));
  assert.equal(prompts, supervisedPrompts + 1);
  console.log('PASS packaged app: supervised approvals, full access across restart, repeated writes and return to supervised mode.');
} finally {
  if(page) await page.evaluate(()=>window.beings.stopPortal()).catch(()=>{});
  await application?.close();
  for(const entry of pending.values()) clearTimeout(entry.timer);
  for(const socket of sockets.clients) socket.terminate();sockets.close();
  server.closeAllConnections();await new Promise(resolve=>server.close(resolve));
  await rm(directory,{recursive:true,force:true});
}
