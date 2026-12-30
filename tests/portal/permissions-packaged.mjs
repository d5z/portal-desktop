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
function call(name, args = {}) {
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
    const before = relayGeneration;
    await page.locator('#options-trigger').click();
    await clickWhenPointerReady(page, page.locator('#client-settings-button'));
    await page.locator('#settings-tab-permissions').click();
    const panel = page.locator('#settings-panel-permissions');
    await panel.getByRole('radio', { name: current, checked: true }).waitFor();
    await panel.getByRole('radio', { name: next }).click();
    if (mode === 'full-access')
      await page.getByRole('button', { name: '开启完全访问', exact: true }).click();
    await panel.getByRole('radio', { name: next, checked: true }).waitFor();
    await page.waitForFunction(async value => (await window.beings.snapshot()).settings.permissionMode === value, mode);
    await page.locator('#close-client-settings').click();
    assert.equal(relayGeneration, before, 'Changing permissions must not reconnect Portal');
  };
  const status = async () => {
    const reply = await call('portal_status');
    assert.ok(reply.result && !reply.result.isError, JSON.stringify(reply));
    return JSON.parse(reply.result.content[0].text).authorization;
  };
  const outside = path.join(directory, 'outside');
  await mkdir(outside);
  // Use the same portable command in both directories, including on Windows.
  for (const folder of [workspace, outside])
    await writeFile(path.join(folder, 'probe.cjs'), "const name = process.argv[2]; require('node:fs').writeFileSync(name + '.txt', name);");
  const run = (name, workdir) => call('portal_exec', { command: 'node probe.cjs ' + name, workdir });
  const checkWrite = async (reply, folder, name) => {
    assert.ok(reply.result && !reply.result.isError, JSON.stringify(reply));
    assert.equal(await readFile(path.join(folder, name + '.txt'), 'utf8'), name);
  };
  const deny = async (request) => {
    await page.locator('dialog#tool-approval-dialog [data-approval-action="deny"]').click();
    const reply = await request;
    assert.ok(reply.error || reply.result?.isError, JSON.stringify(reply));
    assert.match(reply.error?.message ?? reply.result.content[0].text, /denied by user/i);
  };
  await reconnectedAfter(0);
  assert.equal((await status()).os_sandbox, true);
  await checkWrite(await run('sandbox'), workspace, 'sandbox');
  // A command cannot request host escalation. Outside workdirs require a separate decision.
  const escalated = await call('portal_exec', {
    command: 'node probe.cjs escalated', sandbox_permissions: 'require_escalated', justification: 'Test host approval',
  });
  assert.ok(escalated.error || escalated.result?.isError, JSON.stringify(escalated));
  await assert.rejects(access(path.join(workspace, 'escalated.txt')), { code: 'ENOENT' });
  assert.equal(prompts, 0);
  await deny(run('denied', outside));
  await assert.rejects(access(path.join(outside, 'denied.txt')), { code: 'ENOENT' });
  const approved = run('approved', outside);
  const dialog = page.locator('dialog#tool-approval-dialog');
  await dialog.getByRole('heading').filter({ hasText: path.basename(outside) }).waitFor();
  await dialog.getByRole('combobox').selectOption('request');
  await page.screenshot({ path: 'output/playwright/permissions-approved-sandbox.png' });
  await dialog.locator('[data-approval-action="allow"]').click();
  await checkWrite(await approved, outside, 'approved');
  const readOutside = () => call('portal_exec', { command: 'cat ../outside-secret' });
  if (process.platform === 'darwin') {
    await writeFile(path.join(directory, 'outside-secret'), 'private-test-content');
    const blocked = await readOutside();
    assert.equal(blocked.result?.isError, true, JSON.stringify(blocked));
    assert.doesNotMatch(JSON.stringify(blocked), /private-test-content/);
  }
  const supervisedPrompts = prompts;
  assert.equal(supervisedPrompts, 2);
  await changeMode(/标准访问/, /完全访问/, 'full-access');
  assert.equal((await status()).os_sandbox, false);
  if (process.platform === 'darwin') assert.match(JSON.stringify(await readOutside()), /private-test-content/);
  await checkWrite(await run('full', outside), outside, 'full');
  await application.close();
  const beforeRestart = relayGeneration;
  await launch();
  await waitForChatReady(page);
  await reconnectedAfter(beforeRestart);
  assert.equal((await status()).permission_mode, 'FullAccess');
  if (process.platform === 'darwin') assert.match(JSON.stringify(await readOutside()), /private-test-content/);
  const target = path.join(outside, 'after-restart.txt');
  const write = (file, content) => call('portal_file_write', { path: file, content });
  for (const content of ['first', 'second']) {
    const reply = await write(target, content);
    assert.ok(reply.result && !reply.result.isError, JSON.stringify(reply));
    assert.equal(await readFile(target, 'utf8'), content);
  }
  assert.equal(prompts, supervisedPrompts, 'Full access must not open an approval before or after restart');
  await changeMode(/完全访问/, /标准访问/, 'supervised');
  assert.equal((await status()).os_sandbox, true);
  await checkWrite(await write('local.txt', 'local'), workspace, 'local');
  assert.equal(prompts, supervisedPrompts, 'Standard access must allow ordinary workspace writes');
  await deny(write(target, 'blocked'));
  assert.equal(await readFile(target, 'utf8'), 'second');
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
