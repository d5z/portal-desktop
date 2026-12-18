import { standaloneChat } from '../support/standalone-chat.mjs';
// The actual chat UI must keep background SBS separate from its selected room.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

const assets = await standaloneChat();
const events = [
  {seq:1,event:'reasoning',data:{scene_id:null,text:'Background SBS work'}},
];
const history = [
  {seq:1,role:'being',content:'SBS 主动推送的历史消息'},
  {seq:2,role:'being',scene_id:'room',content:'当前场景的历史回复'},
];
let streamId = 'sbs-fixture';
let streamScene = null;
let finished = false;
const sends = [], stops = [];
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const json = (data, status = 200) => {res.writeHead(status, {'Content-Type':'application/json'}); res.end(JSON.stringify(data));};
  if (assets.has(url.pathname)) {
    res.setHeader('Content-Type', url.pathname.endsWith('.js') ? 'text/javascript' : url.pathname.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8');
    return res.end(assets.get(url.pathname));
  }
  if (url.pathname === '/health') return res.end('OK fixture');
  if (url.pathname === '/api/history') return json({messages:history.filter(row => row.seq > Number(url.searchParams.get('after') || 0))});
  if (url.pathname === '/api/stream/active') return json({stream_id:streamId,origin:'callback',scene_id:streamScene,finished,next_seq:events.length+1,
    events:events.filter(event => event.seq > Number(url.searchParams.get('after') || 0))});
  if (url.pathname === '/api/chat/stream') {
    let body = ''; for await (const chunk of req) body += chunk;
    sends.push(JSON.parse(body)); return json({queued:true}, 202);
  }
  if (url.pathname === '/api/stop') {stops.push(true); return json({ok:true});}
  return json({sbs_enabled:true,being_name:'Fixture',presets:[]});
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({headless:true,channel:process.env.PLAYWRIGHT_CHANNEL || 'chrome'});
  const page = await browser.newPage();
  await page.addInitScript(() => localStorage.setItem('beings:show-reasoning','true'));

  page.setDefaultTimeout(15000);
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/chat.html?scene_id=room&scene_label=Room&scene_strict=1`);
  await page.locator('[role="status"][aria-live="polite"]').filter({hasText:'正在思考'}).waitFor();
  assert.equal(await page.locator('#input-area .composer-background-status').count(),0);
  assert.equal(await page.locator('#send-btn').getAttribute('aria-label'), '发送消息');
  assert.equal(await page.locator('#send-btn').isDisabled(), true);
  assert.equal(stops.length, 0, 'Empty composer must never stop SBS');
  await page.getByLabel('SBS 状态与显示设置',{exact:true}).click();
  const sbs = page.getByRole('switch', {name:'显示 SBS 消息正文'});
  await mkdir('test-results',{recursive:true});
  await page.screenshot({path:'test-results/sbs-header-menu.png'});
  await sbs.check();
  const historicalPush = page.locator('.message.being').filter({hasText:'SBS 主动推送的历史消息'});
  const pushLabel = historicalPush.getByText('主动推送', {exact:true});
  await pushLabel.waitFor();
  assert.equal(await page.locator('.message.being').filter({hasText:'当前场景的历史回复'}).getByText('主动推送', {exact:true}).count(), 0);
  events.push({seq:2,event:'content_block_delta',data:{scene_id:null,delta:{text:'SBS 实时主动推送消息'}}});
  const livePush = page.locator('.message.being').filter({hasText:'SBS 实时主动推送消息'});
  await livePush.getByText('主动推送', {exact:true}).waitFor();
  assert.equal(await page.locator('.run-activity[data-autonomous-origin="callback"]').count(),0);
  assert.equal(await page.getByRole('checkbox', {name:'显示全部对话'}).isChecked(), false);
  assert.equal(await page.locator('#send-btn').getAttribute('aria-label'), '发送消息');
  await sbs.uncheck();
  await pushLabel.waitFor({state:'hidden'});
  await page.locator('.run-activity[data-autonomous-origin="callback"]').waitFor({state:'detached'});
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[role="status"][aria-live="polite"]').isVisible(),true);
  assert.notEqual(await page.locator('[aria-label="SBS 状态与显示设置"] > span').evaluate(el=>getComputedStyle(el).animationName),'none');
  await page.setViewportSize({width:375,height:640});
  await page.getByLabel('SBS 状态与显示设置',{exact:true}).click();
  const bounds = await page.locator('[role="dialog"][aria-labelledby]').boundingBox();
  assert.ok(bounds.x>=0 && bounds.x+bounds.width<=375 && bounds.y+bounds.height<=640);
  await page.screenshot({path:'test-results/sbs-header-narrow.png'});
  await page.keyboard.press('Escape');
  await page.setViewportSize({width:1280,height:720});
  await page.getByRole('checkbox', {name:'显示全部对话'}).check();
  assert.equal(await page.locator('.run-activity[data-autonomous-origin="callback"]').count(),0);
  assert.equal(await page.locator('#send-btn').getAttribute('aria-label'), '发送消息');
  events.push({seq:3,event:'message_stop',data:{scene_id:null}});
  await page.waitForFunction(() => !document.querySelector('.run-activity.running'));
  events.push({seq:4,event:'tool_use',data:{scene_id:null,name:'callback-continuation'}});
  await page.locator('[role="status"][aria-live="polite"]').filter({hasText:'正在执行工具'}).waitFor();
  assert.equal(await page.locator('.run-activity[data-autonomous-origin="callback"]').count(), 0,
    'Callback details stay out of the transcript');
  const input = page.locator('#input');
  await input.fill('当前场景问题');
  const sent = page.waitForResponse(response => response.url().endsWith('/api/chat/stream'));
  await input.press('Enter');
  assert.equal((await sent).status(), 202);
  await page.locator('.run-activity[data-status="queued"]').getByText('消息已接收', {exact:true}).waitFor();
  assert.equal(sends.length, 1);
  assert.equal(sends[0].scene_id, 'room');
  events.push({seq:5,event:'content_block_delta',data:{scene_id:'room',delta:{text:'当前场景回复'}}});
  await page.getByRole('button', {name:'停止处理',exact:true}).waitFor();
  await page.locator('[role="status"][aria-live="polite"]').waitFor({state:'detached'});
  assert.equal(await page.locator('.run-activity.running').count(), 1);
  assert.equal(await page.locator('.composer-background-status').count(), 0);
  events.push({seq:6,event:'message_stop',data:{scene_id:'room'}});
  finished = true;
  await page.getByRole('button', {name:'发送消息',exact:true}).waitFor();
  await page.waitForFunction(() => !document.querySelector('.run-activity.running'));
  const roomReply = page.locator('.message.being').filter({hasText:'当前场景回复'});
  await roomReply.waitFor();
  assert.equal(await roomReply.getByText('主动推送', {exact:true}).count(), 0);

  streamId = 'addressed-callback';
  streamScene = 'room';
  finished = false;
  const legacyReply = '已按要求缩小这一阶段的范围。';
  const legacyPush = '这一阶段已交付，下一阶段正在处理。';
  history.push(
    {seq:3,role:'user',scene_id:'room',at:'2026-12-04T07:05:41Z',content:'请缩小这一阶段的范围。'},
    {seq:4,role:'assistant',scene_id:'room',at:'2026-12-04T07:05:59Z',content:legacyReply},
    {seq:5,role:'assistant',scene_id:'room',at:'2026-12-04T07:10:01Z',content:legacyPush},
  );
  const addressedText = '这是送回主对话的后台交付。';
  events.splice(0, events.length,
    {seq:1,event:'tool_use',data:{scene_id:'room',name:'read_delivery'}},
    {seq:2,event:'content_block_delta',data:{scene_id:'room',delta:{text:addressedText}}},
  );
  await page.goto(`http://127.0.0.1:${server.address().port}/chat.html?main_scene_id=room&scene_id=room&scene_strict=1`);
  const addressedPush = page.locator('.message.being').filter({hasText:addressedText});
  const addressedLabel = addressedPush.locator('.message-push-bubble').getByText('主动推送', {exact:true});
  await addressedLabel.waitFor();
  const addressedActivityRow = page.locator('.chat-virtual-row').filter({has:addressedPush})
    .locator('xpath=preceding-sibling::*[1]');
  const addressedActivity = addressedActivityRow.locator('.run-activity');
  await addressedActivity.locator('summary').waitFor();
  const legacyMessage = page.locator('.message.being[data-history-seq="5"]');
  await legacyMessage.getByText(legacyPush, {exact:true}).waitFor();
  await legacyMessage.getByText('主动推送', {exact:true}).waitFor();
  const ordinaryMessage = page.locator('.message.being[data-history-seq="4"]');
  await ordinaryMessage.getByText(legacyReply, {exact:true}).waitFor();
  assert.equal(await ordinaryMessage.getByText('主动推送', {exact:true}).count(), 0);
  history.push({seq:6,role:'being',scene_id:'room',content:addressedText});
  events.push({seq:3,event:'meta',data:{scene_id:'room',persisted:{kind:'self',from:'final',seq:6,stream_id:streamId}}},
    {seq:4,event:'message_stop',data:{scene_id:'room'}});
  finished = true;
  await page.locator('.message.being[data-history-seq="6"] .message-push-label').waitFor();
  await addressedActivity.getByText(/^用时 /).waitFor();
  const replyBounds = await addressedPush.locator('.message-push-bubble').boundingBox();
  const activityBounds = await addressedActivity.boundingBox();
  const gap = await addressedPush.evaluate(node => parseFloat(getComputedStyle(node).getPropertyValue('--chat-run-copy-gap')));
  assert.ok(replyBounds && activityBounds);
  assert.equal(replyBounds.y - activityBounds.y - activityBounds.height, gap);
  await addressedActivityRow.locator('.message-time-divider + .chat-run').waitFor();
  await page.waitForFunction(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('loom-history-' + encodeURIComponent(location.origin), 2);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      const request = db.transaction('messages').objectStore('messages').get(6);
      return await new Promise(resolve => { request.onsuccess = () => resolve(request.result?.proactive === true); });
    } finally {
      db.close();
    }
  });
  await page.reload();
  await addressedLabel.waitFor();
  await legacyMessage.getByText('主动推送', {exact:true}).waitFor();
  for (const width of [1280, 375]) {
    await page.setViewportSize({width,height:720});
    const bubble = addressedPush.locator('.message-push-bubble');
    await bubble.scrollIntoViewIfNeeded();
    const badge = await addressedLabel.boundingBox();
    const shell = await bubble.boundingBox();
    const body = await bubble.locator('.content p').boundingBox();
    assert.ok(badge && shell && body && badge.x > shell.x && badge.y > shell.y &&
      Math.abs(badge.x - body.x) < 2 && badge.y + badge.height <= body.y);
    await bubble.screenshot({path:`test-results/sbs-push-label-${width}.png`});
  }
  assert.equal(stops.length, 0);
  assert.deepEqual(errors, []);
  console.log('PASS: SBS status, push labels, all-scenes view, composer send/stop isolation and scene handoff.');
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
