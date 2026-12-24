// Packaged Electron, a disposable profile, and a local approval requester.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { managedChat } from '../support/managed-chat.mjs';
import { desktopExecutable, waitForChatReady, linkTestRuntime } from '../support/desktop.mjs';
import { launchDesktop } from '../support/electron-lifecycle.mjs';
import { checkComputerPreview } from './computer-preview.mjs';
import { withComputerFixture } from '../packaging/portal-computer-fixture.mjs';

const executablePath = await desktopExecutable();
const temporary = await mkdtemp(path.join(os.tmpdir(), 'portal-approval-e2e-'));
const profile = path.join(temporary, 'profile');
let app;
let engine;
let sockets;
let chatSends = 0;
let chatAvailable = false;
const chat = managedChat();
let holdComputerTurn;
const server = createServer((request, response) => {
  if (chat.accepts(request)) return chat.receive(request, response);
  const { pathname } = new URL(request.url, 'http://localhost');
  if (pathname.endsWith('/api/status') && !chatAvailable) { response.writeHead(503); response.end(); return; }
  if (pathname.endsWith('/api/chat/stream') && request.method === 'POST') {
    request.once('end', () => {
      chatSends++;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      if (holdComputerTurn) {
        response.write('event: content_block_delta\ndata: {"delta":{"text":"正在查看测试窗口。"}}\n\n');
        holdComputerTurn(response,request.headers['x-portal-submission']);
        holdComputerTurn = undefined;
        return;
      }
      response.end('event: content_block_delta\ndata: {"delta":{"text":"审批测试"}}\n\nevent: message_stop\ndata: {}\n\n');
    });
    request.resume();
    return;
  }
  if (pathname.endsWith('/api/stream/active')) { response.writeHead(204); response.end(); return; }
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ being_name: 'approval-fixture', messages: [] }));
});
async function waitFor(predicate, message) {
  const deadline = Date.now() + 10000;
  do {
    if (await predicate()) return;
    await delay(50);
  } while (Date.now() < deadline);
  assert.fail(message);
}

try {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const launch = () => launchDesktop({ executablePath, env: { ...process.env, PORTAL_DESKTOP_USER_DATA: profile } });
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/approval-fixture';
  app = await launch();
  await (await app.firstWindow()).getByRole('button', { name: '连接我的 Being' }).waitFor();
  const credential = await app.evaluate(({ safeStorage }, link) => {
    return safeStorage.encryptString(JSON.stringify({ link })).toString('base64');
  }, endpoint + '/?token=approval-test-token');
  await app.close();
  app = undefined;
  await writeFile(path.join(profile, 'connection.json'), JSON.stringify({
    version: 1, credential, settings: {
      workspace: temporary, portalName: 'approval-fixture', autoStart: false, backgroundEnabled: false,
      allowExec: process.platform === 'darwin', kitsEnabled: false, permissionMode: 'supervised',
    },
  }));
  // A saved connection remains usable by the shell when the startup check
  // fails. Exercise the real approval IPC without starting a Rust engine.
  app = await launch();
  const page = await app.firstWindow();
  await waitFor(async () => {
    const log = await readFile(path.join(profile, 'logs/client-errors.log'), 'utf8').catch(() => '');
    return log.includes('[startup-connection]');
  }, 'The Portal startup check did not finish');
  chatAvailable = true;
  await page.reload();
  await waitForChatReady(page);
  const input = page.locator('#chat-frame').locator('#input');
  await waitFor(() => input.evaluate(element => element === document.activeElement),
    'Chat did not receive initial keyboard focus');

  if (process.platform === 'darwin') {
    await page.keyboard.press('Meta+,');
    await page.locator('#settings-tab-portal').click();
    const panel = page.locator('[aria-labelledby="portal-computer-permissions-heading"]');
    await panel.waitFor();
    assert.match(await panel.innerText(), /添加当前运行的 Being\.app/);
    assert.doesNotMatch(await panel.innerText(), /Portal Computer/);
    assert.equal(await panel.getByText('状态未知').count(), 2);
    assert.equal(await panel.getByRole('button', { name: /申请/ }).count(), 0);
    await panel.getByRole('button', { name: '检查授权', exact: true }).click();
    const recheck = panel.getByRole('button', { name: '重新检查' });
    await recheck.waitFor();
    assert.equal(await panel.getByText(/^(可用|尚不可用)$/).count(), 2);
    await recheck.click();
    await recheck.waitFor();
    // A usable operation needs both Being and its bundled driver. Probe only,
    // even when this test build has never received a system grant.
    const host = await app.evaluate(({ systemPreferences }) => ({
      accessibility: systemPreferences.isTrustedAccessibilityClient(false),
      screenRecording: systemPreferences.getMediaAccessStatus('screen') === 'granted',
    }));
    const effective = await page.evaluate(() => window.beings.computerPermissionStatus());
    assert.equal(effective.available, true);
    for (const [key, label] of [['accessibility', '辅助功能'], ['screenRecording', '屏幕录制']]) {
      if (!host[key]) assert.equal(effective[key], false, label + ' requires Being access');
      const status = panel.getByRole('status', { name: label, exact: true });
      assert.equal(await status.innerText(), effective[key] ? '可用' : '尚不可用');
      const request = panel.getByRole('button', { name: '申请' + label, exact: true });
      assert.equal(await request.count(), effective[key] ? 0 : 1);
      if (!effective[key]) assert.equal(await request.isDisabled(), effective.screenLocked);
    }
    await panel.screenshot({ path: 'test-results/portal-computer-permission-card.png', animations: 'disabled' });
    await page.keyboard.press('Escape');
    await panel.waitFor({ state: 'hidden' });
    await input.focus();
    assert.equal(chatSends, 0);
    console.log('PASS: Being and driver availability match the settings panel without requesting new grants.');
  }

  const { port, token } = JSON.parse(await readFile(path.join(profile, '.portal-client.json'), 'utf8'));
  const requestApproval = async (livePermissionMode = false, extra = {}) => {
    const response = await fetch('http://127.0.0.1:' + port + '/command', {
      method: 'POST', headers: { authorization: 'Bearer ' + token },
      body: JSON.stringify({ endpoint, verb: 'security-approve', args: JSON.stringify({
        workspace: temporary, ...(extra.items ? {} : {tool: 'portal_file_write', livePermissionMode, arguments: { path: 'approval-test-payload' }}), ...extra,
      }) }),
      signal: AbortSignal.timeout(20000),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const dialog = page.getByRole('dialog', { name: /^(此操作需要你的允许|确认保存长期授权)$/ });
  const allow = dialog.getByRole('button', { name: '允许一次', exact: true });
  const deny = dialog.getByRole('button', { name: '拒绝', exact: true });
  const settingsButton = dialog.getByRole('button', { name: '调整权限…', exact: true });
  const close = dialog.locator('[data-approval-action=close]');
  const modePicker = page.locator('#tool-approval-dialog').getByRole('combobox',{name:'访问模式'});
  async function chooseMode(full) {
    await modePicker.selectOption(full?'full':'standard');
    if(full) await page.locator('#access-mode-confirm [data-access=enable]').click();
    await page.waitForFunction(async value=>(await window.beings.accessMode()).full===value,full);
  }
  await page.locator('#options-trigger').click();
  await page.locator('#client-settings-button').click();
  assert.equal(await page.getByRole('tab',{name:'权限与审批',exact:true}).count(),0);
  await page.locator('#close-client-settings').click();
  await input.focus();
  const pendingId = () => page.evaluate(async () => (await window.beings.toolApprovalPending())?.id);
  async function duringComputerTurn(message, run) {
    const stop = page.locator('#chat-frame #send-btn.stop');
    let stream;
    holdComputerTurn = (response,submission) => { stream = response; activeTurn={scene_id,portal_submission:submission,portal_step:'tool'}; };
    try {
      await input.fill(message);
      await page.locator('#chat-frame #send-btn').click();
      await waitFor(() => stream, 'The computer turn did not reach the chat fixture');
      await stop.waitFor();
      await run();
    } finally {
      holdComputerTurn = undefined;
      activeTurn = undefined;
      stream?.end('event: message_stop\ndata: {}\n\n');
    }
    await stop.waitFor({state:'hidden'});
  }
  const focusByTab = async (control, key = 'Tab') => {
    for (let step = 0; step < 8; step++) {
      await page.keyboard.press(key);
      if (await control.evaluate(button => button === document.activeElement)) return;
    }
    assert.fail('Tab did not reach approval button');
  };
  const respond = async (text, act) => {
    const response = requestApproval();
    await allow.waitFor();
    assert.equal(await settingsButton.count(), 0);
    const id = await pendingId();
    assert(id);
    const focus = await allow.evaluate(button => ({
      action: document.activeElement?.getAttribute('data-approval-action') ?? document.activeElement?.tagName,
      outline: getComputedStyle(button).outlineStyle,
    }));
    assert.deepEqual(focus, { action: 'allow', outline: 'solid' });
    await act();
    assert.deepEqual(await response, { text });
    await dialog.waitFor({ state: 'hidden' });
    return id;
  };

  await page.evaluate(() => {
    window.approvalFocus = [];
    document.addEventListener('focusin', event => {
      if (event.target.closest('dialog[open]')?.querySelector('[data-approval-action="allow"]')) {
        window.approvalFocus.push(event.target.dataset.approvalAction ?? 'other');
      }
    });
  });
  await respond('allow-once', () => page.keyboard.press('Enter'));
  assert.equal(await page.evaluate(() => window.approvalFocus[0]), 'allow');
  await respond('deny', async () => {
    await focusByTab(deny);
    await page.keyboard.press('Enter');
  });
  await respond('allow-once', async () => {
    await focusByTab(deny, 'Shift+Tab');
    await focusByTab(allow);
    await page.keyboard.press('Enter');
  });
  await respond('allow-once', () => allow.click());
  await respond('deny', async () => {
    assert.equal(await dialog.locator('[data-approval-action="allow-turn"]').count(), 0);
    const id = await pendingId();
    await assert.rejects(page.evaluate(key => window.beings.answerToolApproval(key, 'allow-turn'), id));
    assert.equal(await pendingId(), id, 'A forged turn grant must not settle a file approval');
    await deny.click();
  });
  const resume=page.getByRole('button',{name:'等待审批',exact:true});
  for (const dismiss of [()=>page.keyboard.press('Escape'),()=>close.click()]) {
    await respond('allow-once',async()=>{
      const id=await pendingId();
      await dismiss();
      await resume.waitFor();
      assert.equal(await pendingId(),id);
      await resume.click();
      await allow.click();
    });
  }
  const denyDeferred=async id=>{
    await resume.waitFor();
    assert.equal(await pendingId(),id);
    await page.evaluate(key=>window.beings.answerToolApproval(key,false),id);
  };
  for (const [button, text] of [[dialog.locator('[data-approval-action=deny]'), 'deny'], [dialog.locator('[data-approval-action=allow]'), 'allow-once']]) {
    const response = requestApproval(false, {
      tool: 'portal_subagent_control', arguments: { action: 'retry', task_id: 'sub_original' },
      chatSource: { manual: false, summary: '重新处理原任务' }, isolation: 'host-tool',
    });
    await dialog.waitFor();
    const contents = await dialog.innerText();
    assert(contents.includes('可能重复执行') && contents.includes('sub_original'), contents);
    assert.equal(await dialog.locator('[data-approval-action="review-always"]').count(), 0);
    const current = await pendingId();
    await page.keyboard.press('Enter');
    assert.equal(await pendingId(), current);
    await button.click();
    assert.deepEqual(await response, { text });
    await dialog.waitFor({state:'hidden'});
  }
  console.log('PASS retry shows task and duplicate risk, Enter does not submit, deny and allow once');
  const target = path.join(temporary, 'approval-test-payload');
  const durable = () => requestApproval(false, {target, arguments:{path:target,create_only:true}, isolation:'file-scope',
    requestId:'file',taskId:'new-file',revision:0,rememberPath:temporary});
  const options = dialog.locator('[data-approval-action=allow-options]');
  const reviewAlways = dialog.getByRole('menuitem',{name:'始终允许',exact:true});
  const chooseAlways = async () => {
    await options.click();
    await reviewAlways.click();
  };
  const confirm = dialog.getByRole('button',{name:'确认允许',exact:true});
  const grant = durable();
  await options.waitFor();
  assert.equal(await dialog.locator('[data-approval-action=allow]').innerText(),'此任务内允许');
  await options.press('ArrowDown');
  await reviewAlways.waitFor();
  const triggerRect=await options.boundingBox();
  const menuRect=await dialog.getByRole('menu').boundingBox();
  assert(Math.abs(menuRect.x+menuRect.width-triggerRect.x-triggerRect.width)<2);
  assert(menuRect.y+menuRect.height<=triggerRect.y || menuRect.y>=triggerRect.y+triggerRect.height);
  await page.keyboard.press('Escape');
  await reviewAlways.waitFor({state:'hidden'});
  assert(await dialog.isVisible());
  await options.press('Enter');
  await reviewAlways.waitFor();
  await page.keyboard.press('End');
  assert(await reviewAlways.evaluate(button=>document.activeElement===button));
  await page.keyboard.press('Enter');
  await confirm.waitFor();
  assert.equal(await dialog.locator('bdi').textContent(),temporary);
  assert.equal(await confirm.evaluate(button=>button===document.activeElement),false);
  await dialog.locator('[data-approval-action="back"]').click();
  await chooseAlways();
  await confirm.click();
  assert.deepEqual(await grant,{text:'allow-always'});
  await dialog.waitFor({state:'hidden'});
  const onceRequest = durable();
  await dialog.getByRole('button',{name:'此任务内允许',exact:true}).click();
  assert.deepEqual(await onceRequest,{text:'allow-once'});
  await dialog.waitFor({state:'hidden'});
  console.log('PASS: durable grant review, back, explicit confirmation and task-only approval');
  const items=['one','two'].map(requestId=>{
    const target=path.join(temporary,requestId);
    return {requestId,tool:'portal_file_read',arguments:{path:target},target,rememberPath:target};
  });
  const batch = (entries=items) => requestApproval(false,{items:entries,taskId:'files',revision:1});
  const button = name=>dialog.getByRole('button',{name,exact:true});
  const answerBatch=async (response,choices)=>{
    assert.deepEqual(JSON.parse((await response).text),choices.map((choice,index)=>({id:items[index].requestId,choice})));
    await dialog.waitFor({state:'hidden'});
  };
  const size=await page.viewportSize();
  await page.setViewportSize({width:390,height:640});
  const replacement = page.getByRole('dialog', { name: '确认覆盖已有内容' });
  const editTarget = path.join(temporary, '项目讨论', '会议记录.txt');
  for (const [action, text] of [['取消', 'deny'], ['确认覆盖', 'allow-once']]) {
    const response = requestApproval(false, {
      tool: 'portal_file_edit', isolation: 'file-scope', taskId: 'minutes', requestId: 'edit', revision: 2,
      target: editTarget, confirmReplacement: true,
      arguments: {path: editTarget, old_text: '周一', new_text: '周三'},
    });
    await replacement.waitFor();
    const contents = await replacement.innerText();
    assert(contents.includes(editTarget) && contents.includes('周一') && contents.includes('周三'), contents);
    assert.equal(await replacement.locator('[data-approval-action="review-always"]').count(), 0);
    assert(await replacement.evaluate(node => node.scrollWidth <= node.clientWidth));
    if (text === 'deny') await replacement.screenshot({path: 'test-results/overwrite-resume-narrow.png'});
    await replacement.getByRole('button', {name: action, exact: true}).click();
    assert.deepEqual(await response, {text});
    await replacement.waitFor({state: 'hidden'});
  }
  console.log('PASS: narrow resumed edits require fresh one-shot confirmation');
  const partial=batch([items[0],{...items[1],rememberPath:null}]);
  const separate=button('分别设置');
  await separate.waitFor();
  assert.equal(await options.count(),0);
  await separate.click();
  const controls=dialog.getByRole('combobox').filter({has:page.locator('option[value=once]')});
  assert.equal(await controls.count(),2);
  assert.equal(await controls.first().inputValue(),'');
  assert.equal(await controls.last().locator('option[value=always]').count(),0);
  await controls.first().selectOption('always');
  assert(await button('提交选择').isDisabled());
  await button('统一选择').click();
  await separate.click();
  assert.equal(await controls.first().inputValue(),'always');
  await controls.last().selectOption('deny');
  await button('提交选择').click();
  await confirm.waitFor();
  assert.equal(await dialog.locator('bdi').count(),1);
  assert(await dialog.evaluate(node=>node.scrollWidth<=node.clientWidth));
  await button('‹ 返回').click();
  assert.equal(await controls.last().inputValue(),'deny');
  await button('提交选择').click();
  await confirm.click();
  await answerBatch(partial,['always','deny']);
  const repeated=batch();
  await chooseAlways();
  await dialog.getByText('确认保存 2 项长期授权').waitFor();
  await confirm.click();
  await answerBatch(repeated,['always','always']);
  const unified=batch();
  await separate.click();
  await controls.first().selectOption('deny');
  await button('统一选择').click();
  await options.click();
  await dialog.getByRole('menuitem',{name:'此任务内允许',exact:true}).click();
  await answerBatch(unified,['once','once']);
  const sameFolder=batch(items.map(({requestId,target})=>({
    requestId,tool:'portal_file_write',arguments:{path:target,create_only:true},target,rememberPath:temporary,
  })));
  await chooseAlways();
  await confirm.waitFor();
  assert.equal(await dialog.getByText('确认保存 2 项长期授权').count(),0);
  assert.deepEqual(await dialog.locator('bdi').allTextContents(),[temporary,temporary]);
  await page.keyboard.press('Escape');
  await confirm.waitFor({state:'hidden'});
  await deny.click();
  await answerBatch(sameFolder,['deny','deny']);
  const declined=batch();
  await deny.click();
  await answerBatch(declined,['deny','deny']);
  if(size) await page.setViewportSize(size);
  console.log('PASS: narrow batch review, restricted grants, toggle, back, mixed and unified decisions');
  assert((await requestApproval(true)).error);
  assert.equal(await pendingId(),undefined);
  assert.equal(await page.evaluate(()=>typeof window.beings.setToolApprovalMode),'undefined');

  await input.fill('发送消息后保持 Enter 按下');
  await page.keyboard.down('Enter');
  await waitFor(() => chatSends === 1, 'The initial Enter did not send the chat message');
  const repeatId = await respond('allow-once', async () => {
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter');
    assert(await dialog.isVisible(), 'Auto-repeat settled the approval');
    assert.equal(chatSends, 1);
    await page.keyboard.up('Enter');
    assert(await dialog.isVisible(), 'Releasing the send key settled the approval');
    await page.keyboard.press('Enter');
  });

  const queuedRepeatIds = [];
  for (const key of ['Enter', 'Escape', 'Space']) {
    const firstQueued = requestApproval();
    await allow.waitFor();
    const firstQueuedId = await pendingId();
    assert(firstQueuedId);
    const secondQueued = requestApproval();
    const secondOpened = page.waitForEvent('console', message => {
      const text = message.text();
      return text.startsWith('[approval-ui] {"event":"opened"') && !text.includes(firstQueuedId);
    });
    await page.keyboard.down(key);
    // Space activates on release. Dismiss the first request while it is still held.
    if (key === 'Space') await page.keyboard.press('Escape');
    if(key!=='Enter')await denyDeferred(firstQueuedId);
    assert.deepEqual(await firstQueued, { text: key === 'Enter' ? 'allow-once' : 'deny' });
    await secondOpened;
    const secondId = await pendingId();
    assert(secondId && secondId !== firstQueuedId);
    await page.keyboard.down(key);
    await page.keyboard.up(key);
    assert.equal(await pendingId(), secondId, `Holding or releasing ${key} answered the next approval`);
    assert(await dialog.isVisible());
    await page.keyboard.press(key);
    if(key==='Escape')await denyDeferred(secondId);
    assert.deepEqual(await secondQueued, { text: key === 'Escape' ? 'deny' : 'allow-once' });
    await dialog.waitFor({ state: 'hidden' });
    queuedRepeatIds.push(secondId);
  }

  const logFile = path.join(profile, 'logs', 'client-runtime.log');
  for (const action of ['keyboard', 'window-close-queued', 'window-close-then-request']) {
    const first = requestApproval();
    await allow.waitFor();
    const firstDialog = await dialog.elementHandle();
    const firstId = await pendingId();
    assert(firstId);
    let next;
    if (action !== 'window-close-then-request') {
      next = requestApproval();
      await waitFor(async () => (await readFile(logFile, 'utf8')).includes(`"event":"queued","behindId":"${firstId}"`),
        'The second request did not enter the approval queue');
    }
    if (action === 'keyboard') {
      await focusByTab(deny, 'Shift+Tab');
      assert.equal(await pendingId(), firstId);
      await page.keyboard.press('Enter');
    } else {
      await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
      await waitFor(() => app.evaluate(({ BrowserWindow }) => !BrowserWindow.getAllWindows()[0].isVisible()),
        'Closing the window did not hide it');
      assert.equal(await pendingId(), firstId);
      await page.evaluate(key => window.beings.answerToolApproval(key, false), firstId);
    }
    assert.deepEqual(await first, { text: 'deny' });
    if (!next) {
      await waitFor(() => app.evaluate(({ BrowserWindow }) => !BrowserWindow.getAllWindows()[0].isVisible()),
        'Closing the only approval did not hide the main window');
      next = requestApproval();
    }
    await waitFor(async () => {
      const id = await pendingId();
      return id && id !== firstId;
    }, 'The queued approval did not become pending');
    const nextId = await pendingId();
    if (action !== 'keyboard') {
      assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), true,
        'The next approval must show the main window again');
    }
    await page.waitForFunction(previous => !previous.isConnected, firstDialog);
    await allow.waitFor();
    assert.equal(await pendingId(), nextId);
    assert(await allow.evaluate(button => document.activeElement === button));
    await deny.click();
    assert.deepEqual(await next, { text: 'deny' });
    await dialog.waitFor({ state: 'hidden' });
  }

  const reloaded = requestApproval();
  await allow.waitFor();
  const recoveredId = await pendingId();
  assert(recoveredId);
  await page.reload();
  await allow.waitFor();
  await waitForChatReady(page);
  assert.equal(await pendingId(), recoveredId);
  assert(await allow.evaluate(button => button === document.activeElement),
    'Loading the chat frame moved keyboard focus out of the recovered approval');
  await deny.click();
  assert.deepEqual(await reloaded, { text: 'deny' });

  // Connect the bundled engine to the same disposable Desktop. Observe both
  // sides of the policy change through real file writes and the original dialog.
  sockets = new WebSocketServer({ server, path: '/_relay' });
  let relay;
  const replies = new Map();
  sockets.on('connection', socket => socket.on('message', bytes => {
    const message = JSON.parse(bytes);
    if (message.loom_token) {
      assert.equal(message.loom_token, 'approval-test-token');
      relay = socket;
      socket.send(JSON.stringify({ ok: true, relay_keepalive: 'text-v1' }));
    } else if (message.type === 'keepalive') {
      socket.send(JSON.stringify({ type: 'keepalive_ack' }));
    } else if (message.id) replies.set(message.id, message);
  }));
  const config = path.join(temporary, 'test-portal.toml');
  await writeFile(config, `name = "approval-fixture"\nworkspace = ${JSON.stringify(temporary)}\nkits_enabled = false\n[tools]\nexec = ${process.platform === 'darwin'}\n[subagent]\nenabled = false\n`);
  const resources = path.resolve(path.dirname(executablePath), process.platform === 'darwin' ? '../Resources' : 'resources');
  const binary = path.join(resources, process.platform === 'win32' ? 'heart-portal.exe' : 'heart-portal');
  const launchStandalone = () => spawn(binary, ['--config', config, '--connect', endpoint + '/?token=approval-test-token', '--permission-mode', 'supervised'], {
    windowsHide: true, cwd: temporary, stdio: 'ignore', env: { ...process.env, HOME: temporary, USERPROFILE: temporary,
      HEART_PORTAL_CLIENT_MANAGED: '1', HEART_PORTAL_SUPERVISED: '1', HEART_PORTAL_CLIENT_FILE: path.join(profile, '.portal-client.json') },
  });
  engine = launchStandalone();
  await waitFor(() => relay, 'Packaged Rust engine did not connect');
  let sequence = 0;
  const { scene_id } = JSON.parse(await readFile(path.join(profile, 'chat-scene.json'), 'utf8'));
  await checkComputerPreview({ app, page, endpoint, sceneId: scene_id });
  let activeTurn;
  const computer = (operation, input, name = 'portal_computer',meta=activeTurn??{scene_id}) => {
    const id = ++sequence;
    relay.send(JSON.stringify({ jsonrpc:'2.0',id,method:'tools/call',
      params: { name, arguments:{operation,input,...(name==='portal_client'?{capability:'computer'}:{})}, _meta:meta } }));
    return id;
  };
  const hasComputer = ['darwin','win32'].includes(process.platform);
  let support;
  if (hasComputer) {
    const status = computer('computer.status');
    await waitFor(() => replies.has(status), 'Packaged computer helper failed to start');
    const result = replies.get(status);
    assert(!result.error && !result.result.isError, JSON.stringify(result));
    support = JSON.parse(result.result.content[0].text);
    if (process.platform === 'darwin') assert.equal(support.authorizedHost,true);
    else assert.equal(support.available,true);
    const observation = computer('computer.observe',{app:'Fixture-Window-Approval'},'portal_client');
    const inline = page.getByRole('region', { name: '此操作需要你的允许' });
    const allowTurn = inline.locator('[data-approval-action="allow-turn"]');
    await inline.getByText(/computer\.observe · Fixture-Window-Approval/).first().waitFor();
    assert.equal(await allowTurn.count(), 0, 'A scene without a live turn cannot grant turn access');
    if (process.platform === 'darwin') assert.match(await inline.innerText(), /截图/);
    assert.equal(await page.evaluate(async () => (await window.beings.toolApprovalPending()).tool), 'portal_computer');
    await inline.getByRole('button', {name:'拒绝', exact:true}).click();
    await waitFor(() => replies.has(observation), 'Computer denial did not reach Portal');
    assert.match(JSON.stringify(replies.get(observation)),/approval_denied/);
    await inline.waitFor({ state: 'hidden' });
    console.log('PASS: packaged Portal Computer status and desktop denial without reading a window.');
  }
  function requestWrite(filename, target = filename + '.txt') {
    const id = ++sequence;
    relay.send(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call',
      params: { name: 'portal_file_write', arguments: { path: target, content: filename } } }));
    return id;
  }
  // Check the managed profile boundary through a normal, explicitly approved
  // write. The fixture configuration must survive and subsequent saves work.
  const savedFile = path.join(profile, 'connection.json');
  const originalSettings = await readFile(savedFile, 'utf8');
  for (const target of [savedFile, path.join(profile, 'connection.json.tmp', 'fixture'), path.join(profile, 'work-agent-connections.json')]) {
    const call = requestWrite('fixture', target);
    const review = target === savedFile ? page.getByRole('dialog', { name: '确认覆盖已有内容' }) : dialog;
    await review.getByRole('button', { name: target === savedFile ? '确认覆盖' : '允许一次', exact: true }).click();
    await waitFor(() => replies.has(call), 'Profile boundary check did not settle');
    assert(replies.get(call).error || replies.get(call).result?.isError);
    assert.equal(await readFile(savedFile, 'utf8'), originalSettings);
    await review.waitFor({ state: 'hidden' });
  }

  // The legacy fixture has no permission store. Only the Desktop-launched
  // Portal owns the mode switch, with one active engine per relay and Being.
  const stopped = once(engine,'exit');
  engine.kill();
  await stopped;
  relay = undefined;
  await linkTestRuntime(profile);
  await page.evaluate(async workspace => {
    const {settings}=await window.beings.snapshot();
    await window.beings.save({...settings,workspace,autoStart:true});
  },path.join(temporary,'managed'));
  await waitFor(() => relay, 'The desktop-managed Portal did not connect');
  await page.reload();
  await waitForChatReady(page);
  if (hasComputer) {
    const inline = page.getByRole('region', { name: '此操作需要你的允许' });
    const allowTurn = inline.locator('[data-approval-action="allow-turn"]');
    await chat.step(page,'Review the fixture window', async meta=>{
      const call = computer('computer.observe',{app:'Fixture-Window-Approval'},'portal_client',meta);
      await modePicker.waitFor();
      await modePicker.selectOption('full');
      await page.locator('#access-mode-confirm[open]').waitFor();
      await page.keyboard.press('Escape');
      await page.locator('#access-mode-confirm[open]').waitFor({state:'hidden'});
      await page.locator('#tool-approval-dialog [data-approval-action=deny]').click();
      await waitFor(()=>replies.has(call),'Computer denial after cancelling full access');
      assert.match(JSON.stringify(replies.get(call)),/approval_denied/);
    });
    if (process.platform === 'darwin' && support.accessibility && support.screenRecording) {
      await withComputerFixture(async (target, fixture) => {
        const shell = await app.browserWindow(page);
        const pinned = () => shell.evaluate(window => window.isAlwaysOnTop());
        const fixtureLines = createInterface({ input: fixture.stdout });
        const pointerState = async () => {
          const reply = once(fixtureLines, 'line', { signal: AbortSignal.timeout(3000) });
          fixture.stdin.write('pointerState\n');
          const [line] = await reply;
          return JSON.parse(line);
        };
        const targetHasFocus = async () => (await pointerState()).focused;
        // The preceding action deliberately activates another macOS app.
        // Establish native keyboard focus before starting the next test turn.
        const focusBeing = async () => {
          await shell.evaluate(win => win.focus());
          await waitFor(() => shell.evaluate(win => win.isFocused()), 'Expected the Being window to regain focus');
        };
        assert.equal(await pinned(), false, 'The idle chat must start at its normal window level');
        const preview = page.locator('[data-computer-preview]');
        const live = page.locator('[data-computer-preview][data-live="true"]');
        const checkLivePreview = async () => {
          await live.waitFor({timeout: 10000});
          assert.equal(await pinned(), false, 'Starting a live stream must leave the chat at its normal level');
          await live.locator('img').evaluate(image => image.decode());
          const bounds = await live.boundingBox();
          const chat = await page.locator('#chat-frame').boundingBox();
          const gap = chat.x + chat.width - bounds.x - bounds.width;
          assert(gap >= 0 && gap <= 24, 'Live window should align to the right');
          assert(bounds.y >= chat.y && bounds.y < chat.y + chat.height / 4, 'Live window should align to the top');
        };
        await duringComputerTurn('请截图查看测试窗口。', async () => {
          const call = computer('computer.observe', { app: 'pid:' + target.pid, window_id: target.window_id });
          await inline.getByText(/实时预览/).first().waitFor();
          assert.equal(await preview.count(), 0);
          assert.equal(await pinned(), false, 'A pending approval must not pin the main window');
          await inline.locator('[data-approval-action="allow"]').click();
          await waitFor(() => replies.has(call), 'Approved fixture read did not reach Portal');
          assert(!replies.get(call).result?.isError && !replies.get(call).error);
          assert.deepEqual(replies.get(call).result.content.map(block => block.type), ['text', 'image']);
          await checkLivePreview();
          await page.screenshot({path:'test-results/portal-computer-preview-native.png',scale:'css'});
          await live.locator('button[data-preview-close]').click();
          await live.waitFor({state:'detached'});
          assert.equal(await pinned(), false);
          console.log('PASS: packaged Portal captured only the approved native window, with live preview at top right.');
        });

        const observe = () => computer('computer.observe', {
          app: 'pid:' + target.pid, window_id: target.window_id, screenshot: false,
        });
        const checkedSnapshot = async id => {
          await waitFor(() => replies.has(id), 'Expected the approved observation without another prompt');
          const reply = replies.get(id);
          assert(!reply.error && !reply.result.isError);
          assert.deepEqual(reply.result.content.map(block => block.type), ['text']);
          const {snapshot, screenshot} = JSON.parse(reply.result.content[0].text);
          assert.equal(screenshot, undefined);
          assert.equal(snapshot.window.id, target.window_id);
          assert.equal(await pendingId(), undefined);
          return snapshot.id;
        };
        await duringComputerTurn('请连续两次查看测试窗口，然后点击测试按钮。', async () => {
          const first = observe();
          await allowTurn.waitFor();
          assert.match(await inline.innerText(), /实时预览/);
          assert.equal(await preview.count(), 0);
          await allowTurn.scrollIntoViewIfNeeded();
          await page.screenshot({path: 'test-results/portal-computer-turn-approval.png', scale: 'css', animations: 'disabled'});
          await allowTurn.click();
          const original = await checkedSnapshot(first);
          await page.getByText('已允许本轮操作', {exact:true}).waitFor();
          await checkLivePreview();
          await page.screenshot({ path: 'test-results/portal-computer-live-window.png', scale: 'css' });
          const originalPreview = await live.elementHandle();
          const second = observe();
          const id = await checkedSnapshot(second);
          assert.notEqual(id, original, 'The second read must reach the native driver');
          assert(await originalPreview.evaluate(node => node.isConnected && node.dataset.live === 'true'));
          assert.equal(await pinned(), false, 'Controls-only reads must leave the chat at its normal level');
          const { snapshot } = JSON.parse(replies.get(second).result.content[0].text);
          const button = snapshot.elements.find(item => item.name === 'Apply fixture');
          assert.ok(button);
          const click = computer('computer.click', { snapshot_id: id, element: button.index, screenshot: false }, 'portal_client');
          await checkedSnapshot(click);
          const marker = live.locator('[data-computer-pointer="click"]');
          await marker.waitFor({ timeout: 2500 });
          assert.equal(await pinned(), false);
          assert.equal(await targetHasFocus(), false, 'Background actions must not activate the target');
          await live.screenshot({ path: 'test-results/portal-computer-action-pointer-detail.png', scale: 'css' });
          await page.screenshot({ path: 'test-results/portal-computer-action-pointer.png', scale: 'css' });
          await live.locator('[data-preview-reveal]').click();
          await waitFor(targetHasFocus, 'View app did not focus the exact shared window');
          await waitFor(async () => !await shell.evaluate(win => win.isFocused()), 'Expected focus to leave Being');
          assert.equal(await pinned(), false, 'Being must not float over the app the user chose to view');
          const focusedId = await checkedSnapshot(observe());
          const directed = computer('computer.click', {
            snapshot_id: focusedId, x: 255, y: snapshot.window.height - 40, foreground: true, screenshot: false,
          });
          await checkedSnapshot(directed);
          assert.equal(await shell.evaluate(win => win.isFocused()), false, 'The marker must not take keyboard focus');
          assert.equal(await pinned(), false);
          const verify = observe();
          await checkedSnapshot(verify);
          assert.equal(JSON.parse(replies.get(verify).result.content[0].text).snapshot.window.title, 'Fixture clicked');
          await originalPreview.dispose();
        });
        await preview.waitFor({state: 'detached'});
        assert.equal(await targetHasFocus(), true, 'Ending the turn must leave the user in the selected app');
        assert.equal(await pinned(), false);
        await focusBeing();
        console.log('PASS: View app selects the shared window. Being stays unpinned through actions, blur and turn end.');
        await duringComputerTurn('请查看测试窗口，右键单击测试区域一次。', async () => {
          const first = observe();
          await allowTurn.click();
          const id = await checkedSnapshot(first);
          const { snapshot } = JSON.parse(replies.get(first).result.content[0].text);
          assert.equal(await shell.evaluate(win => win.isFocused()), true, 'Being must own focus before the right click');
          assert.deepEqual(await pointerState(), { focused: false, rightClicks: 0 });
          const menu = computer('computer.click', {
            snapshot_id: id, x: 255, y: snapshot.window.height - 40, mouse_button: 'right', screenshot: false,
          });
          await checkedSnapshot(menu);
          const { action } = JSON.parse(replies.get(menu).result.content[0].text);
          assert.equal(action.foregroundReason, 'menu');
          assert.equal(action.delivery, 'foreground');
          await waitFor(targetHasFocus, 'The menu action must activate its own window');
          assert.equal(await shell.evaluate(win => win.isFocused()), false);
          assert.equal(await pinned(), false);
          const verify = observe();
          await checkedSnapshot(verify);
          assert.equal(JSON.parse(replies.get(verify).result.content[0].text).snapshot.window.title, 'Fixture right clicked');
          assert.deepEqual(await pointerState(), { focused: true, rightClicks: 1 });
        });
        await preview.waitFor({ state: 'detached' });
        await focusBeing();
        await shell.dispose();
        console.log('PASS: one turn grant covers the automatic switch for a single right click with no extra approval.');
        await duringComputerTurn('再查看一次测试窗口。', async () => {
          const fresh = observe();
          await allowTurn.waitFor();
          await inline.locator('[data-approval-action="deny"]').click();
          await waitFor(() => replies.has(fresh), 'The new turn did not receive an independent decision');
          assert.match(JSON.stringify(replies.get(fresh)), /approval_denied/);
          await inline.waitFor({state: 'hidden'});
        });
        assert.equal(await page.evaluate(async () => (await window.beings.accessMode()).full), false);
        assert.equal(JSON.parse(await readFile(path.join(profile, 'connection.json'), 'utf8')).settings.permissionMode, undefined);
        console.log('PASS: one turn grant covers two real reads, followed by a fresh approval on the next turn without changing Portal permissions.');
        const promoted = observe();
        await chooseMode(true);
        assert(!replies.has(promoted));
        await inline.locator('[data-approval-action=allow]').click();
        await checkedSnapshot(promoted);
        await checkedSnapshot(observe());
        assert.equal((await page.evaluate(() => window.beings.accessMode())).full, true);
        const restore = requestApproval();
        await allow.waitFor();
        await chooseMode(false);
        await deny.click();
        await restore;
        await dialog.waitFor({state:'hidden'});
        console.log('PASS: the current Computer action required explicit approval before subsequent full-access calls.');
      });
    }
  }
  const managedWrites = [];
  function submitWrite(filename) {
    const id = ++sequence;
    managedWrites.push(chat.step(page, 'Write ' + filename, async meta => {
      relay.send(JSON.stringify({jsonrpc:'2.0',id,method:'tools/call',params:{
        name:'portal_file_write',arguments:{path:path.join(temporary,filename+'.txt'),content:filename},_meta:meta,
      }}));
      await waitFor(()=>replies.has(id),'Managed file write did not complete');
    }));
    return id;
  }
  const fileApproval = page.locator('#tool-approval-dialog [data-approval-action=allow]');
  for (const decision of ['deny', 'allow']) {
    if (decision === 'allow') {
      await page.locator('[data-access=restore]').click();
      await page.locator('[data-access=restore]').waitFor({state:'hidden'});
    }
    const current = 'current-' + decision;
    const currentCall = submitWrite(current);
    await fileApproval.waitFor();
    const id = await pendingId();
    assert(id);
    const queuedWrite = decision === 'allow' ? submitWrite('queued') : undefined;
    if(queuedWrite)await waitFor(async () => (await readFile(logFile,'utf8')).includes('"event":"queued","behindId":"'+id+'"'),'second write not queued');
    await chooseMode(true);
    const fresh=await pendingId();
    assert(fresh&&fresh!==id);
    await assert.rejects(page.evaluate(key=>window.beings.answerToolApproval(key,true),id));
    assert.equal(await page.evaluate(async () => (await window.beings.accessMode()).full), true);
    const next = 'next-' + decision;
    if (decision === 'allow') {
      await app.evaluate(({ dialog }) => {
        dialog.showOpenDialog = () => new Promise(resolve => {
          globalThis.finishFixturePicker = () => resolve({ canceled: true, filePaths: [] });
        });
      });
      await page.evaluate(() => { void window.beings.associateApp({ id: 'fixture', name: 'fixture' }); });
      await waitFor(() => app.evaluate(() => Boolean(globalThis.finishFixturePicker)), 'File picker did not acquire the settings queue');
    }
    const nextCall = submitWrite(next);
    await waitFor(() => replies.has(nextCall), 'Next Rust call did not use the new permission mode');
    assert.equal(await readFile(path.join(temporary, next + '.txt'), 'utf8'), next);
    if (decision === 'allow') await app.evaluate(() => globalThis.finishFixturePicker());
    assert.equal(await pendingId(), fresh);
    assert(!replies.has(currentCall));
    const currentFile = path.join(temporary, current + '.txt');
    await assert.rejects(readFile(currentFile), { code: 'ENOENT' });
    await (decision === 'deny' ? page.locator('#tool-approval-dialog [data-approval-action=deny]') : fileApproval).click();
    await waitFor(() => replies.has(currentCall), 'Original Rust call did not settle');
    if (decision === 'deny') {
      const reply = replies.get(currentCall);
      assert(reply.error || reply.result?.isError, JSON.stringify(reply));
      await assert.rejects(readFile(currentFile), { code: 'ENOENT' });
    } else {
      assert.equal(await readFile(currentFile, 'utf8'), current);
      assert(!replies.has(queuedWrite),'Pending request bypassed the reviewer');
      await waitFor(async()=>{const next=await pendingId();return next && next!==fresh}, 'Queued write did not open a separate approval');
      await assert.rejects(readFile(path.join(temporary,'queued.txt')),{code:'ENOENT'});
      await fileApproval.click();
      await waitFor(() => replies.has(queuedWrite), 'Queued write did not finish');
      assert.equal(await readFile(path.join(temporary, 'queued.txt'), 'utf8'), 'queued');
      const alreadyRequested=requestApproval();
      await allow.click();
      assert.deepEqual(await alreadyRequested,{text:'allow-once'});
      assert.equal(await pendingId(), undefined);
    }
    await dialog.waitFor({ state: 'hidden' });
  }
  await Promise.all(managedWrites);
  console.log('PASS: same packaged Rust process, explicit deny and allow after promotion, next write uses saved mode while original request is pending.');
  if (hasComputer) {
    // A nonexistent, disposable selector must reach the driver without a prompt
    // after the live policy is promoted. No real window or controls are read.
    await chat.step(page, 'Look up the fixture window', async meta => {
    const lookup = computer('computer.windows', {app:'Fixture-Window-Approval'},'portal_computer',meta);
    await waitFor(() => replies.has(lookup), 'Computer did not follow the new Portal permission');
    assert.match(JSON.stringify(replies.get(lookup)), /app_not_found|permission_denied/);
    assert.equal(await pendingId(), undefined);
    });
    console.log('PASS: Portal Computer follows full access without a second permission setting.');
  }
  await app.close();
  app = undefined;
  relay = undefined;
  engine = launchStandalone();
  await waitFor(()=>relay,'Standalone Portal did not reconnect after Desktop quit');
  const offline = requestWrite('after-desktop-quit');
  await waitFor(() => replies.has(offline), 'Background write did not finish after Desktop quit');
  assert(replies.get(offline).error || replies.get(offline).result?.isError);
  await assert.rejects(readFile(path.join(temporary,'after-desktop-quit.txt')),{code:'ENOENT'});
  console.log('PASS: background writes without Desktop approval fail closed.');

  let log;
  const fields = (event, id) => '"event":"' + event + '","id":"' + id + '"';
  await waitFor(async () => {
    log = await readFile(logFile, 'utf8');
    return log.includes(fields('closed', repeatId) + ',"suppressedRepeats":2')
      && queuedRepeatIds.every(id => log.includes(fields('closed', id) + ',"suppressedRepeats":1'))
      && log.includes(fields('received', recoveredId) + ',"source":"pending"');
  }, 'Approval diagnostics were not persisted');
  for (const event of ['requested', 'publish-sent', 'received', 'opened', 'submitting', 'answer-received', 'settled', 'answer-acknowledged']) {
    assert(log.includes(fields(event, repeatId)), event + ' missing from the approval trace');
  }
  assert(!log.includes('approval-test-payload'));
  console.log('PASS: packaged Electron approval focus, Enter/Tab, held Enter across chat and modal, held Enter/Escape/Space across approvals, mouse, settings, native close and reopen for queued or later approvals, reload recovery and persisted logs.');
} catch (error) {
  const diagnostics = await readFile(path.join(profile, 'logs/client-errors.log'), 'utf8').catch(() => '');
  if (diagnostics) console.error(diagnostics.slice(-8000));
  const runtime = await readFile(path.join(profile, 'logs/client-runtime.log'), 'utf8').catch(() => '');
  console.error(runtime.split('\n').filter(line => line.startsWith('[approval-ui]')).slice(-14).join('\n'));
  throw error;
} finally {
  if (engine?.pid && engine.exitCode === null && engine.signalCode === null) {
    const exited = once(engine, 'exit');
    engine.kill();
    await exited;
  }
  if (sockets) { for (const socket of sockets.clients) socket.terminate(); sockets.close(); }
  if (app) await app.close();
  server.close();
  await rm(temporary, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
