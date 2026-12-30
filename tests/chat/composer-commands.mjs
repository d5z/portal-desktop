import { standaloneChat } from '../support/standalone-chat.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
const assets = await standaloneChat();
const desktopAssets = await standaloneChat(undefined, { inspectSession: true });
const sends = [], history = [];
const busyTask = '/subagent /computer use 查看测试窗口';
let finishBusyTurn;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const json = value => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
  if (url.pathname === '/api/history') return json({ messages: history });
  if (url.pathname === '/health') return res.end('OK fixture');
  if (url.pathname === '/api/stream/active') { res.writeHead(204); return res.end(); }
  if (url.pathname === '/api/chat/stream') {
    let body = ''; for await (const part of req) body += part;
    const request = JSON.parse(body); sends.push(request);
    history.push({ seq: history.length + 1, role: 'user', scene_id: 'commands', content: request.message });
    history.push({ seq: history.length + 1, role: 'assistant', scene_id: 'commands', content: '已收到' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const finish = () => res.end('event: content_block_delta\ndata: {"delta":{"text":"已收到"}}\n\nevent: message_stop\ndata: {}\n\n');
    if (request.message === busyTask) {
      finishBusyTurn = finish;
      return res.flushHeaders();
    }
    return finish();
  }
  if (url.pathname === '/desktop.html') {
    res.setHeader('Content-Type', 'text/html');
    return res.end(desktopAssets.get('/chat.html').toString().replaceAll('/chat.', '/desktop.'));
  }
  if (url.pathname === '/desktop.js' || url.pathname === '/desktop.css') {
    res.setHeader('Content-Type', url.pathname.endsWith('.js') ? 'text/javascript' : 'text/css');
    return res.end(desktopAssets.get(url.pathname.replace('/desktop.', '/chat.')));
  }
  if (assets.has(url.pathname)) { res.setHeader('Content-Type', url.pathname.endsWith('.js') ? 'text/javascript' : url.pathname.endsWith('.css') ? 'text/css' : 'text/html'); return res.end(assets.get(url.pathname)); }
  return json({ sbs_enabled: false, being_name: 'Fixture', presets: [] });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome' });
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/chat.html?scene_id=commands`);
  const bubbles = page.locator('.message.user .message-bubble-body > .content');
  const messages = ['交互预算', '一只猫', '生成 Markdown 报告', '生成表格'];
  const labels = ['智能 UI', '出图', 'Subagent', '生成文档', '使用云电脑'];
  const sent = async index => {
    await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/api/chat/stream')),
      input.press('Enter'),
    ]);
    await bubbles.nth(index).filter({ hasText: messages[index] }).waitFor();
  };
  const input = page.getByRole('textbox', { name: '消息输入框' });
  const picker = page.getByRole('listbox', { name: '斜杠功能' });
  const launcher = { name: '打开 beingdive' };
  assert.equal(await page.getByRole('button', launcher).count(), 0);
  await input.fill('/');
  await picker.waitFor();
  assert.deepEqual(await picker.locator('strong').allTextContents(),
    ['连接器', '对话', '出图', '智能 UI', '生成文档', '使用云电脑', 'Subagent']);
  await input.press('ArrowDown');
  assert.equal(await picker.getByRole('option', { selected: true }).locator('strong').textContent(), '对话');
  await input.press('ArrowDown');
  await input.press('ArrowDown');
  assert.equal(await picker.getByRole('option', { selected: true }).locator('strong').textContent(), '智能 UI');
  await input.press('Enter');
  assert.equal(await input.locator('[data-command=ui]').textContent(), '智能 UI');
  assert.equal(sends.length, 0, 'Selecting a command must not submit a message');
  await input.pressSequentially('交互预算');
  await sent(0);
  assert.ok(sends[0].message === '/ui 交互预算');
  assert.equal(await page.locator('.message.user [data-command=ui]').count(), 1);
  assert.ok(sends[0].scene_meta.guide.includes('智能 UI 协议'));
  await input.fill('/出图');
  assert.equal(await picker.getByRole('option').count(), 1);
  await input.press('Tab');
  assert.equal(await input.locator('[data-command=image]').textContent(), '出图');
  await input.pressSequentially('一只猫');
  await page.getByRole('button', { name: '添加附件和工具' }).click();
  await page.getByRole('menuitem', { name: /Subagent/ }).click();
  assert.equal(await input.locator('.composer-command-token').count(), 2);
  assert.ok((await input.textContent()).endsWith('一只猫'));
  await sent(1);
  assert.ok(sends[1].scene_meta.guide.includes('出图指南'));
  assert.ok(sends[1].scene_meta.guide.includes('subagent 可并行'));
  assert.equal(sends[1].scene_meta.guide.includes('智能 UI 协议'), false, 'Commands must not carry over to the next turn');
  await input.fill('生成 HTML 报告');
  await page.getByRole('button', { name: '添加附件和工具' }).click();
  await page.getByRole('menuitem', { name: /生成文档/ }).click();
  assert.equal(await input.locator('[data-command=doc]').textContent(), '生成文档');
  assert.ok((await input.textContent()).endsWith('生成 HTML 报告'));
  await input.fill('/md');
  assert.equal(await picker.getByRole('option').count(), 1);
  await input.press('Tab');
  await input.pressSequentially('生成 Markdown 报告');
  await sent(2);
  assert.ok(sends[2].scene_meta.guide.includes('https://beings.town/seeds/izFYd7gqLYeHwKFXQVSX3'));
  assert.equal(sends[2].scene_meta.guide.includes('智能 UI 协议'), false);
  await input.fill('生成表格');
  await page.getByRole('button', { name: '添加附件和工具' }).click();
  await page.getByRole('menuitem', { name: /使用云电脑/ }).click();
  assert.equal(await input.locator('[data-command=cloud]').textContent(), '使用云电脑');
  assert.ok((await input.textContent()).endsWith('生成表格'));
  await sent(3);
  assert.equal(sends[3].message, '/cloud 生成表格');
  assert.equal(await bubbles.nth(3).locator('[data-command=cloud]').getAttribute('title'), '/cloud');
  assert.doesNotMatch(sends[3].scene_meta.guide, /portal_computer/);
  assert.ok(sends[3].scene_meta.guide.includes('https://beings.town/seeds/8U2i97peLWZSSLJf-QqDg'));
  await input.fill('/云电脑');
  assert.equal(await picker.getByRole('option').count(), 1);
  await input.press('Tab');
  assert.equal(await input.locator('[data-command=cloud]').textContent(), '使用云电脑');
  assert.equal(await input.locator('[data-command=cloud]').getAttribute('title'), '/cloud');
  await input.fill('/clo');
  await picker.getByRole('option', { name: '使用云电脑' }).click();
  await input.locator('[data-command=cloud][title="/cloud"]').waitFor();
  // Labels remain part of the editable document and serialize as slash commands.
  await input.fill('/ui ');
  await input.locator('[data-command=ui]').waitFor();
  await input.pressSequentially('保留正文');
  await browser.contexts()[0].grantPermissions(['clipboard-read', 'clipboard-write']);
  await input.press('ControlOrMeta+a');
  await input.press('ControlOrMeta+c');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), '/ui 保留正文');
  await input.press('ArrowLeft');
  await input.press('Delete');
  await input.locator('.composer-command-token').waitFor({state:'detached'});
  assert.equal(await input.locator('.composer-command-token').count(), 0);
  assert.ok((await input.textContent()).includes('保留正文'));
  await input.press('ControlOrMeta+z');
  await input.locator('[data-command=ui]').waitFor();
  await input.fill('/ui ');
  await input.press('End');
  await input.press('Backspace');
  await input.press('Backspace');
  assert.equal(await input.locator('.composer-command-token').count(), 0);
  assert.equal(await input.textContent(), '');
  await input.evaluate(el => {
    const clipboardData = new DataTransfer(); clipboardData.setData('text/plain', '/image /ui 粘贴正文');
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  });
  assert.equal(await input.locator('.composer-command-token').count(), 2);
  assert.ok((await input.textContent()).endsWith('粘贴正文'));
  await input.fill('正文 /ui 不是功能');
  assert.equal(await input.locator('.composer-command-token').count(), 0);
  await input.fill('/');
  await input.press('Escape');
  assert.equal(await picker.count(), 0);
  await input.fill('/unknown');
  assert.equal(await picker.count(), 0);
  await input.fill('文档路径 /image/file.png');
  assert.equal(await picker.count(), 0);
  // An IME confirmation must not select or send a slash command.
  await input.fill('/');
  await input.dispatchEvent('compositionstart');
  await input.press('Enter');
  assert.equal(sends.length, 4);
  await input.dispatchEvent('compositionend');
  await input.fill('/computer us');
  assert.equal(await picker.count(), 0, 'Web does not suggest local Computer use');
  await input.fill('');
  await page.reload();
  await bubbles.nth(3).waitFor();
  assert.deepEqual(await bubbles.locator('.message-command-token > span:last-child').allTextContents(), labels);
  assert.deepEqual(await bubbles.evaluateAll(rows => rows.map(row => {
    const copy = row.cloneNode(true);
    copy.querySelector('.message-command-labels')?.remove();
    return copy.textContent.trim();
  })), messages);
  assert.equal((await page.locator('#messages').textContent()).includes('客户端斜杠功能上下文'), false);
  assert.equal(await page.locator('.message.user .message-command-token').count(), 5);
  await page.locator('.message.user').first().getByRole('button', {name:'复制正文', exact:true}).press('Enter');
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), '/ui 交互预算');
  for (const width of [1100, 375, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await input.fill('/ui 设计一个旅行计划');
    await input.locator('[data-command=ui]').waitFor();
    if (width !== 320) {
      await page.screenshot({ animations: 'disabled', path: `test-results/composer-token-${width}.png` });
      await page.locator('html').evaluate(el => el.dataset.theme = 'dark');
      await page.screenshot({ animations: 'disabled', path: `test-results/composer-token-dark-${width}.png` });
      await page.locator('html').evaluate(el => el.dataset.theme = 'light');
    }
    await input.fill('/');
    await picker.waitFor();
    const bounds = await picker.boundingBox(), composer = await page.locator('#input-area').boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width && bounds.y >= 0);
    if (bounds.y + bounds.height > composer.y) { console.log({width,bounds,composer}); await page.screenshot({path:'test-results/composer-slash-layout-failure.png'}); }
    assert.ok(bounds.y + bounds.height <= composer.y, 'Picker stays above the composer');
    if (width !== 320) {
      await page.screenshot({ animations: 'disabled', path: `test-results/composer-slash-${width}.png` });
      await page.locator('html').evaluate(el => el.dataset.theme = 'dark');
      await page.screenshot({ animations: 'disabled', path: `test-results/composer-slash-dark-${width}.png` });
      await page.locator('html').evaluate(el => el.dataset.theme = 'light');
    }
    await page.getByRole('button', { name: '添加附件和工具' }).click();
    assert.equal(await picker.count(), 0, 'The + menu closes the slash picker');
    const menu = page.getByRole('menu', { name: '添加附件和工具' });
    await menu.waitFor();
    const menuBounds = await menu.boundingBox();
    assert.ok(menuBounds.x >= 0 && menuBounds.x + menuBounds.width <= width && menuBounds.y >= 0);
    if (width !== 320) {
      await page.screenshot({ animations: 'disabled', path: `test-results/composer-add-${width}.png` });
      await page.locator('html').evaluate(el => el.dataset.theme = 'dark');
      await page.screenshot({ animations: 'disabled', path: `test-results/composer-add-dark-${width}.png` });
      await page.locator('html').evaluate(el => el.dataset.theme = 'light');
    }
    await page.keyboard.press('Escape');
  }
  const desktop = await browser.newPage({ viewport: { width: 860, height: 700 } });
  desktop.on('pageerror', error => errors.push(error.message));
  await desktop.addInitScript(() => {
    const request = window.fetch;
    window.fetch = (url, init) => request(String(url).replace('beings://chat/', '/'), init);
  });
  const desktopUrl = new URL('/desktop.html', page.url());
  desktopUrl.searchParams.set('desktop_probe', '1');
  desktopUrl.searchParams.set('scene_id', 'commands');
  history.push({ seq: history.length + 1, role: 'user', scene_id: 'commands', content: '/computer 旧版云端任务' });
  await desktop.goto(desktopUrl.href);
  const previous = desktop.locator('.message.user').filter({ hasText: '旧版云端任务' });
  await previous.locator('[data-command=cloud][title="/cloud"]').waitFor();
  const desktopInput = desktop.getByRole('textbox', { name: '消息输入框' });
  const desktopPicker = desktop.getByRole('listbox', { name: '斜杠功能' });
  await desktopInput.pressSequentially('/computer');
  assert.deepEqual(await desktopPicker.locator('strong').allTextContents(), ['本机操作']);
  await desktopInput.pressSequentially(' us');
  await desktopPicker.getByRole('option', { name: '本机操作' }).waitFor();
  await desktopInput.press('e');
  await desktopInput.locator('[data-command=computer-use]').waitFor();
  assert.equal(await desktopPicker.count(), 0);
  await desktopInput.press('Enter');
  const help = desktop.getByRole('dialog', { name: '本机操作' });
  await help.getByText(/启动 Portal/).waitFor();
  await help.getByText(/最多 8 步合并为一次请求/).waitFor();
  await help.getByText(/批量操作默认不发截图.*最后一步/).waitFor();
  await help.getByText(/后台操作.*操作需要焦点.*自动切到目标窗口/).waitFor();
  await help.getByText(/查看应用/).waitFor();
  await help.getByText(/\/subagent \/computer use/).waitFor();
  await help.getByText(/沿用 Portal 权限.*每次询问.*完全访问/).waitFor();
  await desktop.screenshot({ animations:'disabled',path:'test-results/portal-computer-help.png' });
  await desktop.setViewportSize({width:320,height:520});
  const bounds=await help.boundingBox();
  assert.ok(bounds.x>=0 && bounds.x+ bounds.width<=320 && bounds.y>=0 && bounds.y+bounds.height<=520);
  assert.ok(Math.abs(bounds.x + bounds.width/2 - 160) <= 1 && Math.abs(bounds.y + bounds.height/2 - 260) <= 1);
  await desktop.setViewportSize({width:860,height:700});
  assert.equal(sends.length, 4, 'Bare Computer use opens local instructions without sending');
  await help.getByRole('button', { name: '关闭' }).click();
  await desktopInput.fill('查看当前标签页');
  await desktop.getByRole('button', { name: '添加附件和工具' }).click();
  await desktop.getByRole('menuitem', { name: '本机操作' }).click();
  await desktopInput.locator('[data-command=computer-use]').waitFor();
  await Promise.all([
    desktop.waitForResponse(response => response.url().endsWith('/api/chat/stream')),
    desktopInput.press('Enter'),
  ]);
  assert.equal(sends[4].message, '/computer use 查看当前标签页');
  assert.match(sends[4].scene_meta.guide, /portal_computer/);
  assert.match(sends[4].scene_meta.guide, /portal_client capability=computer operation=computer\.batch/);
  assert.doesNotMatch(sends[4].scene_meta.guide, /云电脑指南/);
  const computerMessage = desktop.locator('.message.user').filter({ hasText: '查看当前标签页' });
  assert.equal(await computerMessage.locator('[data-command=computer-use]').textContent(), '本机操作');
  assert.doesNotMatch(await computerMessage.innerText(), /portal_computer/);
  await desktopInput.fill(busyTask);
  await desktopInput.locator('[data-command=subagent]').waitFor();
  await desktopInput.locator('[data-command=computer-use]').waitFor();
  await Promise.all([
    desktop.waitForResponse(response => response.url().endsWith('/api/chat/stream')),
    desktopInput.press('Enter'),
  ]);
  assert.equal(sends[5].message, busyTask);
  assert.match(sends[5].scene_meta.guide, /内置 Pi 子任务/);
  for (const { scene_meta } of sends.slice(4, 6)) {
    assert.match(scene_meta.guide, /operation=computer\.batch/);
    assert.match(scene_meta.guide, /if_empty:true/);
    assert.match(scene_meta.guide, /勿重跑整批/);
  }
  assert.doesNotMatch(sends[5].scene_meta.guide, /portal_client capability=computer/);
  const skydive = desktop.getByRole('button', launcher);
  assert.equal(await skydive.count(), 0, 'The button needs a native desktop host');
  await desktop.evaluate(() => {
    const { state } = window.session;
    window.launches = [];
    state.host.actions.openSkydive = async sceneId => {
      window.launches.push(sceneId);
      return window.skydiveSummary ?? null;
    };
    state.changed();
  });
  const launcherIcon = skydive.locator('svg');
  const addIcon = desktop.locator('.composer-add-trigger > svg');
  const iconStyle = icon => icon.evaluate(node => {
    const { width, height, stroke, strokeWidth } = getComputedStyle(node);
    return { width, height, stroke, strokeWidth };
  });
  assert.deepEqual(await iconStyle(launcherIcon), { ...await iconStyle(addIcon), width: '22px', height: '22px' });
  await skydive.click();
  assert.deepEqual(await desktop.evaluate(() => window.launches), ['commands']);
  assert.equal(sends.length, 6, 'Cancelling the sync sends nothing');
  await desktopInput.fill('/sky');
  assert.equal(await desktopPicker.count(), 0, 'beingdive is not a slash command');
  const draft = '任务草稿和附件要保留';
  await desktopInput.fill(draft);
  await desktop.locator('#file-input').setInputFiles('resources/branding/tray-black@2x.png');
  await desktop.locator('#pending-files.active').waitFor();
  await desktop.setViewportSize({ width: 320, height: 550 });
  const summary = 'beingdive 任务摘要，仅供记录，请勿重复执行。\n\n任务 · /computer use 整理报表\n结果 · 已生成月报';
  await desktop.evaluate(text => {
    const { state } = window.session;
    window.skydiveSummary = text;
    state.desktopThemeContext = { variant: 'light', surface: '#ffffff', foreground: '#222222', accent: '#112233' };
    state.composer.themeDraftPrompt = '任务';
    state.intelligentUIEnabled = true;
    state.intelligentUISnapshots.commands = JSON.stringify({ title: '草稿界面' });
    state.setIntelligentUIForMessage(true);
  }, summary);
  await skydive.focus();
  await skydive.press('Enter');
  await desktop.waitForFunction(() => window.session.state.queued === 1);
  assert.equal(sends.length, 6, 'The summary waits for the active turn');
  const synced = desktop.waitForResponse(response => response.url().endsWith('/api/chat/stream'));
  finishBusyTurn();
  assert.equal((await synced).request().headers()['x-portal-scene-id'], 'commands');
  assert.equal(sends.length, 7);
  const ref = sends[6].scene_meta?.client_ref;
  assert.match(ref, /^send_[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.deepEqual(sends[6], { message: summary, scene_meta: { client_ref: ref } });
  await desktop.waitForFunction(() => window.session.state.queued === 0);
  assert.deepEqual(await desktop.evaluate(() => {
    const { state } = window.session;
    return [window.launches, state.draft, state.files.length, state.intelligentUIForMessage];
  }), [['commands', 'commands'], draft, 1, true]);
  const button = await skydive.boundingBox(), send = await desktop.locator('#send-btn').boundingBox();
  assert.deepEqual([button.width, button.height], [36, 36]);
  assert.equal(send.x - button.x - button.width, 4);
  assert.ok(button.x >= 0 && send.x + send.width <= 320);
  await desktop.evaluate(() => {
    window.session.state.host.actions.openSkydive = () => new Promise(resolve => {
      window.finishSkydive = resolve;
    });
  });
  await skydive.click();
  const staleSend = await desktop.evaluate(async () => {
    const { runtime } = window.session;
    await runtime.selectScene({ sceneId: 'other' });
    let sent = false;
    runtime.send = async () => { sent = true; };
    window.finishSkydive(window.skydiveSummary);
    await Promise.resolve();
    return sent;
  });
  assert.equal(staleSend, false, 'Switching chats drops the previous chat’s result');
  assert.equal(sends.length, 7);
  assert.deepEqual(errors, []);
  console.log('PASS: slash commands, Chinese filtering, IME, + menu, transport context, responsive layout, Computer use and confirmed beingdive sync.');
} finally { await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
