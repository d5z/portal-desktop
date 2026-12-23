// Packaged Electron, a disposable profile, and a local approval requester.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { desktopExecutable, waitForChatReady } from '../support/desktop.mjs';
import { launchDesktop } from '../support/electron-lifecycle.mjs';

const executablePath = await desktopExecutable();
const temporary = await mkdtemp(path.join(os.tmpdir(), 'portal-approval-e2e-'));
const profile = path.join(temporary, 'profile');
let app;
let engine;
let sockets;
let chatSends = 0;
let chatAvailable = false;
const server = createServer((request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost');
  if (pathname.endsWith('/api/status') && !chatAvailable) { response.writeHead(503); response.end(); return; }
  if (pathname.endsWith('/api/chat/stream') && request.method === 'POST') {
    request.once('end', () => {
      chatSends++;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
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
      allowExec: false, kitsEnabled: false, permissionMode: 'supervised',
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
  const dialog = page.getByRole('dialog', { name: '此操作需要你的允许' });
  const allow = dialog.getByRole('button', { name: '允许一次', exact: true });
  const deny = dialog.getByRole('button', { name: '拒绝', exact: true });
  const settingsButton = dialog.getByRole('button', { name: '调整权限…', exact: true });
  const close = dialog.getByRole('button', { name: '关闭', exact: true });
  const pendingId = () => page.evaluate(async () => (await window.beings.toolApprovalPending())?.id);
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
  await respond('deny', () => deny.click());
  await respond('deny', () => page.keyboard.press('Escape'));
  await respond('deny', () => close.click());
  for (const [button, text] of [[deny, 'deny'], [allow, 'allow-once']]) {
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
  const once = durable();
  await dialog.getByRole('button',{name:'此任务内允许',exact:true}).click();
  assert.deepEqual(await once,{text:'allow-once'});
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
  const controls=dialog.getByRole('combobox');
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
  assert((await sameFolder).error);
  await dialog.waitFor({state:'hidden'});
  const declined=batch();
  await button('不允许').click();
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
    assert.deepEqual(await firstQueued, { text: key === 'Enter' ? 'allow-once' : 'deny' });
    await secondOpened;
    const secondId = await pendingId();
    assert(secondId && secondId !== firstQueuedId);
    await page.keyboard.down(key);
    await page.keyboard.up(key);
    assert.equal(await pendingId(), secondId, `Holding or releasing ${key} answered the next approval`);
    assert(await dialog.isVisible());
    await page.keyboard.press(key);
    assert.deepEqual(await secondQueued, { text: key === 'Escape' ? 'deny' : 'allow-once' });
    await dialog.waitFor({ state: 'hidden' });
    queuedRepeatIds.push(secondId);
  }

  const logFile = path.join(profile, 'logs', 'client-runtime.log');
  let nativeCloseId;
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
      nativeCloseId = firstId;
      // A queued approval can reopen the window before macOS emits a hide event.
      await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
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
    await page.keyboard.press('Escape');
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
  await page.keyboard.press('Escape');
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
  await writeFile(config, `name = "approval-fixture"\nworkspace = ${JSON.stringify(temporary)}\nkits_enabled = false\n[subagent]\nenabled = false\n`);
  const resources = path.resolve(path.dirname(executablePath), process.platform === 'darwin' ? '../Resources' : 'resources');
  const binary = path.join(resources, process.platform === 'win32' ? 'heart-portal.exe' : 'heart-portal');
  engine = spawn(binary, ['--config', config, '--connect', endpoint + '/?token=approval-test-token', '--permission-mode', 'supervised'], {
    windowsHide: true, cwd: temporary, stdio: 'ignore', env: { ...process.env, HOME: temporary, USERPROFILE: temporary,
      HEART_PORTAL_CLIENT_MANAGED: '1', HEART_PORTAL_SUPERVISED: '1', HEART_PORTAL_CLIENT_FILE: path.join(profile, '.portal-client.json') },
  });
  await waitFor(() => relay, 'Packaged Rust engine did not connect');
  let sequence = 0;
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
  for (const target of [savedFile, path.join(profile, 'connection.json.tmp', 'fixture')]) {
    const call = requestWrite('fixture', target);
    const review = target === savedFile ? page.getByRole('dialog', { name: '确认覆盖已有内容' }) : dialog;
    await review.getByRole('button', { name: target === savedFile ? '确认覆盖' : '允许一次', exact: true }).click();
    await waitFor(() => replies.has(call), 'Profile boundary check did not settle');
    assert(replies.get(call).error || replies.get(call).result?.isError);
    assert.equal(await readFile(savedFile, 'utf8'), originalSettings);
    await review.waitFor({ state: 'hidden' });
  }
  for (const decision of ['deny', 'allow']) {
    const current = 'current-' + decision;
    const currentCall = requestWrite(current);
    await allow.waitFor();
    const id = await pendingId();
    assert(id);
    const queuedWrite = decision === 'allow' ? requestWrite('queued') : undefined;
    assert.equal(await settingsButton.count(),0);
    assert.equal(await pendingId(), id);
    assert(!replies.has(currentCall));
    const currentFile = path.join(temporary, current + '.txt');
    await assert.rejects(readFile(currentFile), { code: 'ENOENT' });
    await (decision === 'deny' ? deny : allow).click();
    await waitFor(() => replies.has(currentCall), 'Original Rust call did not settle');
    if (decision === 'deny') {
      const reply = replies.get(currentCall);
      assert(reply.error || reply.result?.isError, JSON.stringify(reply));
      await assert.rejects(readFile(currentFile), { code: 'ENOENT' });
    } else {
      assert.equal(await readFile(currentFile, 'utf8'), current);
      await waitFor(async()=>{const next=await pendingId();return next && next!==id}, 'Queued write requires its own approval');
      assert(!replies.has(queuedWrite));
      await assert.rejects(readFile(path.join(temporary,'queued.txt')),{code:'ENOENT'});
      await allow.click();
      await waitFor(() => replies.has(queuedWrite), 'Queued write did not settle');
      assert.equal(await readFile(path.join(temporary, 'queued.txt'), 'utf8'), 'queued');
    }
    await dialog.waitFor({ state: 'hidden' });
  }
  console.log('PASS: explicit decisions do not carry over to queued writes.');
  await app.close();
  app = undefined;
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
      && log.includes(fields('settled', nativeCloseId) + ',"source":"window-close","outcome":"denied"')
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
