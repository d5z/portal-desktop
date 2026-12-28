// Packaged Electron, a disposable profile, and a local approval requester.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { WebSocketServer } from 'ws';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { desktopExecutable, waitForChatReady } from '../support/desktop.mjs';
import { launchDesktop } from '../support/electron-lifecycle.mjs';
import { checkComputerPreview } from './computer-preview.mjs';
import { withComputerFixture } from '../packaging/portal-computer-fixture.mjs';

const executablePath = await desktopExecutable();
const fixture = await mkdtemp(path.join(os.tmpdir(), 'portal-approval-e2e-'));
const temporary = path.join(fixture, 'workspace');
const outside = path.join(fixture, 'outside');
const profile = path.join(fixture, 'profile');
let app;
let engine;
let sockets;
let chatSends = 0;
let chatAvailable = false;
let holdComputerTurn;
let commandRequests = 0;
const server = createServer((request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost');
  if (pathname === '/approval-fixture/command-probe') {
    commandRequests++;
    response.end('loopback');
    return;
  }
  if (pathname.endsWith('/api/status') && !chatAvailable) { response.writeHead(503); response.end(); return; }
  if (pathname.endsWith('/api/chat/stream') && request.method === 'POST') {
    request.once('end', () => {
      chatSends++;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      if (holdComputerTurn) {
        response.write('event: content_block_delta\ndata: {"delta":{"text":"正在查看测试窗口。"}}\n\n');
        holdComputerTurn(response);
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
  await Promise.all([mkdir(temporary), mkdir(outside)]);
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
  // A saved profile without a permission field follows the client default.
  await writeFile(path.join(profile, 'connection.json'), JSON.stringify({
    version: 1, credential, settings: {
      workspace: temporary, portalName: 'approval-fixture', autoStart: false, backgroundEnabled: false,
      allowExec: true, kitsEnabled: false,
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
  assert.equal(await page.evaluate(async () => (await window.beings.snapshot()).settings.permissionMode), 'full-access');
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
  const requestApproval = async (tool = 'portal_file_write', sceneId) => {
    const response = await fetch('http://127.0.0.1:' + port + '/command', {
      method: 'POST', headers: { authorization: 'Bearer ' + token },
      body: JSON.stringify({ endpoint, sceneId, verb: 'security-approve', args: JSON.stringify({
        tool, taskId:'sub_report', reason:'Create report', workspace: temporary,
        arguments: tool === 'portal_exec' ? {command: 'echo task-approval'} : {path: 'approval-test-payload'},
      }) }),
      signal: AbortSignal.timeout(20000),
    });
    assert.equal(response.status, 200);
    return response.json();
  };
  const dialog = page.getByRole('dialog', { name: '此操作需要你的允许' });
  const allow = dialog.getByRole('button', { name: '允许这一次', exact: true });
  const deny = dialog.getByRole('button', { name: '拒绝', exact: true });
  const settingsButton = dialog.getByRole('button', { name: '调整权限…', exact: true });
  const close = dialog.getByRole('button', { name: '关闭', exact: true });
  const permissionMenu = page.getByRole('menu', { name: '电脑操作权限' });
  await page.locator('#options-trigger').click();
  await page.locator('#client-settings-button').click();
  assert.equal(await page.getByRole('tab',{name:'权限与审批',exact:true}).count(),0);
  await page.locator('#close-client-settings').click();
  await input.focus();
  const pendingId = () => page.evaluate(async () => (await window.beings.toolApprovalPending())?.id);
  async function duringComputerTurn(message, run) {
    const stop = page.locator('#chat-frame #send-btn.stop');
    let stream;
    holdComputerTurn = response => { stream = response; };
    try {
      await input.click();
      await input.fill(message);
      await page.locator('#chat-frame #send-btn').click();
      await waitFor(() => stream, 'The computer turn did not reach the chat fixture');
      await stop.waitFor();
      await run();
    } finally {
      holdComputerTurn = undefined;
      stream?.end('event: message_stop\ndata: {}\n\n');
    }
    await stop.waitFor({state:'hidden'});
  }
  const assertApprovalFocus = async control => {
    assert.deepEqual(await control.evaluate(button => {
      const style = getComputedStyle(button);
      return {
        focused: button === document.activeElement,
        outline: style.outlineStyle,
        decoration: style.textDecorationLine,
      };
    }), { focused: true, outline: 'none', decoration: 'underline' });
  };
  const focusByTab = async (control, key = 'Tab') => {
    for (let step = 0; step < 8; step++) {
      await page.keyboard.press(key);
      if (await control.evaluate(button => button === document.activeElement)) {
        await assertApprovalFocus(control);
        return;
      }
    }
    assert.fail('Tab did not reach approval button');
  };
  const respond = async (text, act) => {
    const response = requestApproval();
    await allow.waitFor();
    const id = await pendingId();
    assert(id);
    await assertApprovalFocus(allow);
    await act();
    assert.deepEqual(await response, { text });
    await dialog.waitFor({ state: 'hidden' });
    return id;
  };

  let opened = 0;
  const countApproval = message => {
    if (message.text().startsWith('[approval-ui] {"event":"opened"')) opened++;
  };
  page.on('console', countApproval);
  for (const tool of ['portal_file_write', 'portal_fixture_future_tool']) {
    assert.deepEqual(await requestApproval(tool), { text: 'allow-once' });
    assert.equal(await pendingId(), undefined);
    assert.equal(await dialog.isVisible(), false);
  }
  assert.equal(opened, 0, 'Full access prompted for a synthetic Portal tool');

  // Saving settings starts or restarts the bundled engine. Keep every launch
  // on this fixture's loopback relay and wait for the new socket before use.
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
  const config = path.join(fixture, 'test-portal.toml');
  await writeFile(config, `name = "approval-fixture"\nworkspace = ${JSON.stringify(temporary)}\nkits_enabled = false\n[tools]\nexec = true\n[subagent]\nenabled = false\n`);
  async function switchToSupervised() {
    assert.equal(await pendingId(), undefined);
    const previous = relay;
    const { settings } = await page.evaluate(() => window.beings.snapshot());
    assert.equal(settings.endpoint, endpoint);
    assert.equal(settings.permissionMode, 'full-access');
    const saved = await page.evaluate(input => window.beings.save(input), {
      ...settings, portalConfigPath: config, permissionMode: 'supervised', backgroundEnabled: false,
    });
    assert.equal(saved.settings.permissionMode, 'supervised');
    await waitFor(() => relay !== previous && relay.readyState === 1, 'Supervised Portal did not reconnect');
  }
  await switchToSupervised();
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
  await respond('allow-once', async () => {
    const id = await pendingId();
    await focusByTab(settingsButton, 'Shift+Tab');
    await page.keyboard.press('Enter');
    await permissionMenu.waitFor();
    await page.keyboard.press('Escape');
    await permissionMenu.waitFor({ state: 'hidden' });
    assert.equal(await pendingId(), id);
    await allow.click();
  });
  await respond('deny', async () => {
    const id = await pendingId();
    await settingsButton.click();
    await permissionMenu.getByRole('menuitemradio', { name: /每次询问/ }).click();
    await permissionMenu.waitFor({ state: 'hidden' });
    assert.equal(await pendingId(), id);
    await deny.click();
  });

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
  for (const action of ['settings', 'window-close-queued', 'window-close-then-request']) {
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
    if (action === 'settings') {
      await focusByTab(settingsButton, 'Shift+Tab');
      await page.keyboard.down('Enter');
      await permissionMenu.waitFor();
      assert(await permissionMenu.evaluate(menu => menu.contains(document.activeElement)));
      await page.keyboard.down('Enter');
      await page.keyboard.up('Enter');
      await page.keyboard.press('ArrowDown');
      assert(await permissionMenu.evaluate(menu => menu.contains(document.activeElement)));
      assert.equal(await pendingId(), firstId);
      await page.keyboard.press('Escape');
      await permissionMenu.waitFor({ state: 'hidden' });
      assert.equal(await pendingId(), firstId);
      await deny.click();
    } else {
      await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].close(); });
      assert.equal(await pendingId(),firstId);
      await page.evaluate(key=>window.beings.answerToolApproval(key,false),firstId);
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
    if (action !== 'settings') {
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
  await dialog.waitFor({state:'detached'});

  let sequence = 0;
  const { scene_id } = JSON.parse(await readFile(path.join(profile, 'chat-scene.json'), 'utf8'));
  function requestTool(name, args, sceneId) {
    const id = ++sequence;
    const params = { name, arguments: args, _meta: sceneId ? { scene_id: sceneId } : undefined };
    relay.send(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params }));
    return id;
  }
  if (['darwin', 'win32'].includes(process.platform)) {
    const inline = page.getByRole('region', {name:'此操作需要你的允许'});
    let taskApproval;
    await duringComputerTurn('子任务需要单独等待。', async () => {
      taskApproval = requestApproval('portal_exec', scene_id);
      await inline.getByText('echo task-approval', {exact:true}).waitFor();
      assert.equal(await dialog.isVisible(), false);
    });
    const taskRequest = await pendingId();
    assert(taskRequest, 'Ending a chat turn cancelled a separate task approval');
    await page.addInitScript(() => {
      window.approvalModalOpened = false;
      new MutationObserver(records => {
        if (records.some(record => record.target.matches?.('dialog#tool-approval-dialog')))
          window.approvalModalOpened = true;
      }).observe(document, {subtree:true, attributes:true, attributeFilter:['open']});
    });
    await page.reload();
    await waitForChatReady(page);
    await inline.getByText('echo task-approval', {exact:true}).waitFor();
    assert.equal(await pendingId(), taskRequest);
    assert.equal(await page.evaluate(() => window.approvalModalOpened), false,
      'Restoring a conversation approval opened a transient modal');
    assert.equal(await page.locator('#tool-approval-dialog').count(), 1);
    await inline.locator('[data-approval-action="deny"]').click();
    assert.deepEqual(await taskApproval, {text:'deny'});
    await inline.waitFor({state:'detached'});
    console.log('PASS: a task survives its chat turn and reload restores one inline approval without a modal.');
    // Run the same probe in either directory. The append records the actual
    // cwd and catches replays, even if an approval changed while it waited.
    const probe = `
      const fs = require('node:fs/promises');
      const read = fs.readFile('../outside/probe.cjs').then(() => 'outside', () => 'restricted');
      const get = fetch(${JSON.stringify(endpoint + '/command-probe')}, {signal: AbortSignal.timeout(3000)})
        .then(response => response.text(), () => 'offline');
      Promise.all([read, get, fs.appendFile('approval-count.txt', process.argv[2] + '\\n')])
        .then(([access, network]) => console.log(access, network));
    `;
    for (const dir of [temporary, outside]) await writeFile(path.join(dir, 'probe.cjs'), probe);
    const run = (label, workdir) => requestTool('portal_exec', {command: 'node probe.cjs ' + label, workdir}, scene_id);
    async function resultText(id) {
      await waitFor(() => replies.has(id), 'Portal did not settle call ' + id);
      const reply = replies.get(id);
      assert(reply.result && !reply.result.isError, JSON.stringify(reply));
      return reply.result.content[0].text.trim();
    }
    async function checkCommandMode(full) {
      const { authorization } = JSON.parse(await resultText(requestTool('portal_status', {}, scene_id)));
      assert.equal(authorization.permission_mode, full ? 'FullAccess' : 'Supervised');
      assert.equal(authorization.os_sandbox, !full);
      assert.equal(authorization.command_network, full ? 'host-policy' : 'offline');
      assert.equal(authorization.command_backend, full ? 'host' : process.platform === 'darwin' ? 'macos-seatbelt' : 'windows-lpac');
    }
    await checkCommandMode(false);
    let abandoned;
    await duringComputerTurn('结束正在等待的命令。', async () => {
      abandoned = run('abandoned');
      await inline.waitFor();
    });
    await inline.waitFor({state:'detached'});
    await waitFor(() => replies.has(abandoned), 'The finished turn left a pending command');
    assert.equal(await pendingId(), undefined);
    await duringComputerTurn('运行测试命令。', async () => {
      const denied = run('denied');
      await inline.locator('[data-approval-action="deny"]').click();
      await waitFor(() => replies.has(denied), 'Command denial did not settle');
      await inline.waitFor({state:'detached'});
      assert.equal(await page.getByText(/node probe\.cjs denied/).count(), 0);
      const once = run('once');
      await inline.locator('[data-approval-action="allow"]').click();
      assert.equal(await resultText(once), 'restricted offline');
      await inline.waitFor({state:'detached'});
      const current = run('current');
      await inline.getByRole('button', {name:'此设备始终允许…'}).click();
      await permissionMenu.getByText(/同时允许本次操作/).waitFor();
      await permissionMenu.getByRole('menuitemradio', {name:/完全访问/}).click();
      await inline.waitFor({state:'detached'});
      assert.equal(await resultText(current), 'restricted offline');
      assert.equal(await pendingId(), undefined);
      assert.equal(JSON.parse(await readFile(path.join(profile,'connection.json'),'utf8')).settings.permissionMode, 'full-access');
      const beforeFull = opened;
      await checkCommandMode(true);
      assert.equal(await resultText(run('next', outside)), 'outside loopback');
      assert.equal(opened, beforeFull);
      assert.equal(await pendingId(), undefined);
      assert.equal(await page.getByText(/node probe\.cjs (current|next)/).count(), 0);
    });
    await switchToSupervised();
    await checkCommandMode(false);
    await duringComputerTurn('确认命令恢复为每次询问。', async () => {
      const restored = run('restored');
      await inline.locator('[data-approval-action="allow"]').click();
      assert.equal(await resultText(restored), 'restricted offline');
      await inline.waitFor({state:'detached'});
    });
    assert.equal(commandRequests, 1);
    const output = await readFile(path.join(temporary, 'approval-count.txt'), 'utf8');
    assert.deepEqual(output.trim().split(/\s+/), ['once', 'current', 'restored']);
    assert.equal(await readFile(path.join(outside, 'approval-count.txt'), 'utf8'), 'next\n');
    console.log('PASS: approval keeps the current command sandboxed. Status, external workdir and loopback access follow the new mode on subsequent calls.');
  }
  await checkComputerPreview({ app, page, endpoint, sceneId: scene_id });
  const computer = (operation, input, name = 'portal_computer') => {
    const id = ++sequence;
    relay.send(JSON.stringify({ jsonrpc:'2.0',id,method:'tools/call',
      params: { name, arguments:{operation,input}, _meta:{scene_id} } }));
    return id;
  };
  const hasComputer = ['darwin','win32'].includes(process.platform);
  if (hasComputer) {
    const status = computer('computer.status');
    await waitFor(() => replies.has(status), 'Packaged computer helper failed to start');
    const result = replies.get(status);
    assert(!result.error && !result.result.isError, JSON.stringify(result));
    const support = JSON.parse(result.result.content[0].text);
    if (process.platform === 'darwin') assert.equal(support.authorizedHost,true);
    else assert.equal(support.available,true);
    const observation = computer('computer.observe',{app:'Fixture-Window-Approval'},'portal_client');
    const inline = page.getByRole('region', { name: '此操作需要你的允许' });
    const allowTurn = inline.locator('[data-approval-action="allow-turn"]');
    await inline.getByText(/computer\.observe · Fixture-Window-Approval/).first().waitFor();
    assert.equal(await allowTurn.count(), 0, 'A scene without a live turn cannot grant turn access');
    if (process.platform === 'darwin') assert.match(await inline.innerText(), /截图/);
    await inline.getByRole('button',{name:'此设备始终允许…'}).click();
    await permissionMenu.getByRole('menuitemradio',{name:/完全访问/}).waitFor();
    await page.keyboard.press('Escape');
    await permissionMenu.waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(async () => (await window.beings.toolApprovalPending()).tool), 'portal_computer');
    await inline.getByRole('button', {name:'拒绝', exact:true}).click();
    await waitFor(() => replies.has(observation), 'Computer denial did not reach Portal');
    assert.match(JSON.stringify(replies.get(observation)),/approval_denied/);
    await inline.waitFor({ state: 'detached' });
    assert.equal(await page.getByText('已拒绝本次请求', { exact: true }).count(), 0);
    console.log('PASS: packaged Portal Computer status and desktop denial without reading a window.');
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
          await inline.waitFor({state:'detached'});
          assert.equal(await page.getByText('已允许本次请求', {exact:true}).count(), 0);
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
          assert.equal(await page.locator('#chat-frame .chat-approval-slot #tool-approval-dialog').count(), 1);
          assert.equal(await page.locator('#tool-approval-dialog').count(), 1);
          assert.equal(await dialog.isVisible(), false);
          assert.match(await inline.innerText(), /实时预览/);
          assert.equal(await preview.count(), 0);
          await allowTurn.scrollIntoViewIfNeeded();
          await page.screenshot({path: 'test-results/portal-computer-turn-approval.png', scale: 'css', animations: 'disabled'});
          await allowTurn.click();
          const original = await checkedSnapshot(first);
          await inline.waitFor({state:'detached'});
          assert.equal(await page.getByText('已允许本轮操作', {exact:true}).count(), 0);
          assert.equal(await page.locator('#tool-approval-dialog').count(), 0);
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
        assert.equal(await page.evaluate(async () => (await window.beings.snapshot()).settings.permissionMode), 'supervised');
        assert.equal(JSON.parse(await readFile(path.join(profile, 'connection.json'), 'utf8')).settings.permissionMode, 'supervised');
        console.log('PASS: one turn grant covers two real reads, followed by a fresh approval on the next turn without changing Portal permissions.');
        const promoted = observe();
        await inline.locator('[data-approval-action="settings"]').click();
        await permissionMenu.getByRole('menuitemradio', { name: /完全访问/ }).click();
        await permissionMenu.waitFor({ state: 'hidden' });
        await checkedSnapshot(promoted);
        await checkedSnapshot(observe());
        assert.equal((await page.evaluate(() => window.beings.snapshot())).settings.permissionMode, 'full-access');
        await switchToSupervised();
        console.log('PASS: selecting full access on the visible computer card released that exact operation and subsequent calls.');
      });
    }
  }
  function requestWrite(content, target = content + '.txt') {
    return requestTool('portal_file_write', { path: target, content });
  }
  async function chooseMode(label) {
    await settingsButton.click();
    await permissionMenu.getByRole('menuitemradio', { name: label }).click();
    await permissionMenu.waitFor({ state: 'hidden' });
  }
  // Check the managed profile boundary through a normal, explicitly approved
  // write. The fixture configuration must survive and subsequent saves work.
  const savedFile = path.join(profile, 'connection.json');
  const originalSettings = await readFile(savedFile, 'utf8');
  for (const target of [savedFile, path.join(profile, 'connection.json.tmp', 'fixture'), path.join(profile, 'work-agent-connections.json')]) {
    const call = requestWrite('fixture', target);
    await allow.click();
    await waitFor(() => replies.has(call), 'Profile boundary check did not settle');
    assert(replies.get(call).error || replies.get(call).result?.isError);
    assert.equal(await readFile(savedFile, 'utf8'), originalSettings);
    await dialog.waitFor({ state: 'hidden' });
  }
  // Promoting the visible Portal file card releases only its own write.
  const source = path.join(outside, 'source.txt');
  const promote = requestWrite('first version', source);
  await allow.waitFor();
  const oldId = await pendingId();
  const staleWrite = requestWrite('before-switch');
  await waitFor(async () => (await readFile(logFile, 'utf8')).includes('"event":"queued","behindId":"' + oldId + '"'),
    'The file write did not queue behind the live approval');
  await chooseMode(/完全访问/);
  await waitFor(() => replies.has(promote), 'The visible file write stayed pending after promotion');
  const promoted = replies.get(promote);
  assert(promoted.result && !promoted.result.isError, JSON.stringify(promoted));
  assert.equal(await readFile(source, 'utf8'), 'first version');
  await dialog.getByText(/before-switch\.txt/).first().waitFor();
  await dialog.getByRole('alert').filter({ hasText: '权限已变更' }).waitFor();
  await settingsButton.waitFor();
  const fresh = await pendingId();
  assert(fresh && fresh !== oldId);
  await assert.rejects(page.evaluate(key => window.beings.answerToolApproval(key, true), oldId));
  assert.equal(await page.evaluate(async () => (await window.beings.snapshot()).settings.permissionMode), 'full-access');
  assert(!replies.has(staleWrite));
  await deny.click();
  await waitFor(() => replies.has(staleWrite), 'Denied queued write did not settle');
  assert(replies.get(staleWrite).error || replies.get(staleWrite).result?.isError);
  await assert.rejects(readFile(path.join(temporary, 'before-switch.txt')), { code: 'ENOENT' });
  await dialog.waitFor({ state: 'hidden' });

  // Exercise actual Portal requests against a sibling of the workspace. Count
  // opened cards as well as checking for requests still waiting after each RPC.
  const beforeFiles = opened;
  async function fullAccessFile(name, args) {
    const call = requestTool(name, args);
    await waitFor(() => replies.has(call), name + ' stayed pending under full access');
    const reply = replies.get(call);
    assert(reply.result && !reply.result.isError, JSON.stringify(reply));
    assert.equal(await pendingId(), undefined);
    assert.equal(await dialog.isVisible(), false);
    return reply.result.content[0].text;
  }
  assert.equal(await fullAccessFile('portal_file_read', { path: source }), 'first version');
  const report = path.join(outside, 'report.txt');
  await fullAccessFile('portal_file_write', { path: report, content: 'created' });
  assert.equal(await readFile(report, 'utf8'), 'created');
  await fullAccessFile('portal_file_write', { path: report, content: 'overwritten' });
  assert.equal(await fullAccessFile('portal_file_read', { path: report }), 'overwritten');
  await fullAccessFile('portal_file_edit', { path: report, old_text: 'overwritten', new_text: 'edited' });
  assert.equal(await readFile(report, 'utf8'), 'edited');
  assert.match(await fullAccessFile('portal_file_list', { path: outside }), /report\.txt/);
  assert.match(await fullAccessFile('portal_search', { path: outside, pattern: 'edited' }), /report\.txt/);
  await fullAccessFile('portal_file_copy', { path: report, destination: 'copy.txt' });
  assert.equal(await readFile(path.join(temporary, 'copy.txt'), 'utf8'), 'edited');
  const moved = path.join(outside, 'moved.txt');
  await fullAccessFile('portal_file_manage', { action: 'move', path: report, destination: moved });
  await assert.rejects(readFile(report), { code: 'ENOENT' });
  assert.equal(await readFile(moved, 'utf8'), 'edited');
  page.off('console', countApproval);
  assert.equal(opened, beforeFiles, 'Full access opened a file approval');

  await switchToSupervised();
  const refused = requestWrite('blocked', moved);
  await dialog.getByText(/moved\.txt/).first().waitFor();
  await deny.click();
  await waitFor(() => replies.has(refused), 'Outside write did not settle after downgrade');
  assert(replies.get(refused).error || replies.get(refused).result?.isError);
  assert.equal(await readFile(moved, 'utf8'), 'edited');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await pendingId(), undefined);
  console.log('PASS: file promotion releases one call, full access skips outside file prompts, and switching back restores approval.');

  // A settings transaction must not stall approval replies or grant other pending writes.
  await app.evaluate(({ dialog }) => {
    dialog.showOpenDialog = () => new Promise(resolve => {
      globalThis.finishFixturePicker = () => resolve({ canceled: true, filePaths: [] });
    });
  });
  await page.evaluate(() => { void window.beings.associateApp({ id: 'fixture', name: 'fixture' }); });
  await waitFor(() => app.evaluate(() => Boolean(globalThis.finishFixturePicker)), 'File picker did not acquire the settings queue');
  const deniedWrite = requestWrite('denied');
  await allow.waitFor();
  const id = await pendingId();
  const queuedWrite = requestWrite('queued');
  await waitFor(async () => (await readFile(logFile, 'utf8')).includes('"event":"queued","behindId":"' + id + '"'),
    'Second file write did not queue');
  assert.equal(await pendingId(), id);
  await deny.click();
  await waitFor(() => replies.has(deniedWrite), 'Denied write did not settle');
  assert(replies.get(deniedWrite).error || replies.get(deniedWrite).result?.isError);
  await assert.rejects(readFile(path.join(temporary, 'denied.txt')), { code: 'ENOENT' });
  assert(!replies.has(queuedWrite), 'Pending request bypassed the reviewer');
  const queuedFile = path.join(temporary, 'queued.txt');
  await assert.rejects(readFile(queuedFile), { code: 'ENOENT' });
  await allow.click();
  await waitFor(() => replies.has(queuedWrite), 'Queued write did not finish');
  assert.equal(await readFile(queuedFile, 'utf8'), 'queued');
  await app.evaluate(() => globalThis.finishFixturePicker());
  await dialog.waitFor({ state: 'hidden' });
  await respond('allow-once', () => allow.click());
  console.log('PASS: supervised writes receive separate decisions while a settings transaction is pending.');

  // Any Portal approval can promote the current operation, even without
  // a known isolation type or an explicit live-permission flag.
  const synthetic = await respond('allow-once', () => chooseMode(/完全访问/));
  assert.equal(await pendingId(), undefined);
  await assert.rejects(page.evaluate(key => window.beings.answerToolApproval(key, true), synthetic));
  assert.deepEqual(await requestApproval('portal_fixture_future_tool'), { text: 'allow-once' });
  if (hasComputer) {
    // A nonexistent, disposable selector must reach the driver without a prompt
    // after the live policy is promoted. No real window or controls are read.
    const lookup = computer('computer.windows', {app:'Fixture-Window-Approval'});
    await waitFor(() => replies.has(lookup), 'Computer did not follow the new Portal permission');
    assert.match(JSON.stringify(replies.get(lookup)), /app_not_found|permission_denied/);
    assert.equal(await pendingId(), undefined);
    console.log('PASS: Portal Computer follows full access without a second permission setting.');
  }
  // Only the offline checks need an engine that survives the desktop process.
  await page.evaluate(() => window.beings.stopPortal());
  relay = undefined;
  const resources = path.resolve(path.dirname(executablePath), process.platform === 'darwin' ? '../Resources' : 'resources');
  const binary = path.join(resources, process.platform === 'win32' ? 'heart-portal.exe' : 'heart-portal');
  engine = spawn(binary, ['--config', config, '--connect', endpoint + '/?token=approval-test-token', '--permission-mode', 'supervised'], {
    windowsHide: true, cwd: temporary, stdio: 'ignore', env: { ...process.env, HOME: temporary, USERPROFILE: temporary,
      HEART_PORTAL_CLIENT_MANAGED: '1', HEART_PORTAL_SUPERVISED: '1', HEART_PORTAL_CLIENT_FILE: path.join(profile, '.portal-client.json') },
  });
  await waitFor(() => relay, 'Packaged Rust engine did not connect');
  assert.equal(await fullAccessFile('portal_file_read', { path: moved }), 'edited');
  await app.close();
  app = undefined;
  const offline = requestWrite('after-desktop-quit');
  await waitFor(() => replies.has(offline), 'Background write did not finish after Desktop quit');
  assert(replies.get(offline).error || replies.get(offline).result?.isError);
  await assert.rejects(readFile(path.join(temporary, 'after-desktop-quit.txt')), { code: 'ENOENT' });
  const saved = JSON.parse(await readFile(savedFile, 'utf8'));
  assert.equal(saved.settings.permissionMode, 'full-access');
  assert(saved.fullAccessProof);
  delete saved.fullAccessProof;
  await writeFile(savedFile, JSON.stringify(saved));
  const unsigned = requestWrite('unsigned-mode');
  await waitFor(() => replies.has(unsigned), 'Unsigned permission fixture did not settle');
  assert(replies.get(unsigned).error || replies.get(unsigned).result?.isError);
  await assert.rejects(readFile(path.join(temporary, 'unsigned-mode.txt')), { code: 'ENOENT' });
  console.log('PASS: resource writes fail closed after Desktop quits, with or without a saved full-access proof.');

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
  await rm(fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
