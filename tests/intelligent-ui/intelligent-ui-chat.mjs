import { standaloneChat } from '../support/standalone-chat.mjs';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { compileAsync } from 'sass';
const assets = await standaloneChat();
const protocol = await readFile('desktop/main/app/protocol.ts', 'utf8');
const declaration = protocol.match(/\bconst\s+CHAT_CONTENT_SECURITY_POLICY\s*=\s*"([^"]+)"\s*;/);
assert(declaration, 'Expected the chat content security policy in the desktop protocol');
const policy = declaration[1];
const source = JSON.stringify({ version: 1, title: '实时预算', state: { count: 8 }, body: [
  { id: 'intro', type: 'hero', label: '今天的出行预算', meta: '按人数调整' },
  { id: 'count', type: 'slider', label: '人数', bind: 'count', min: 1, max: 50 },
  { id: 'total', type: 'metric', label: '费用', value: { op: 'mul', args: [{ state: 'count' }, 29] } },
  { id: 'specs', type: 'table', label: '车型规格', columns: ['车型', '参考价格'], rows: Array.from({ length: 28 }, (_, i) => ['车型 ' + (i + 1), 1000 + i * 200]) },
  { id: 'end', type: 'text', value: '界面底部：全部车型已展示' },
] });
const split = source.indexOf(',{"id":"total"');
const sends = [];
let pending;
const event = (name, data) => pending.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const json = value => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(value)); };
  if (url.pathname === '/api/history') return json({ messages: [] });
  if (url.pathname === '/health') return res.end('OK fixture');
  if (url.pathname === '/api/stream/active') { res.writeHead(204); return res.end(); }
  if (url.pathname === '/api/chat/stream') {
    let body = ''; for await (const part of req) body += part;
    sends.push(JSON.parse(body)); pending = res;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    event('content_block_delta', { delta: { text: '```intelligent-ui\n' + source.slice(0, split) + ',' } });
    return;
  }
  if (url.pathname === '/chat.html') res.setHeader('Content-Security-Policy', policy.replace('beings://chat/', `http://127.0.0.1:${server.address().port}/`));
  if (assets.has(url.pathname)) { res.setHeader('Content-Type', url.pathname.endsWith('.js') ? 'text/javascript' : url.pathname.endsWith('.css') ? 'text/css' : 'text/html'); return res.end(assets.get(url.pathname)); }
  return json({ sbs_enabled: false, being_name: 'Fixture', presets: [] });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ headless: true, channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome' });
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/chat.html?scene_id=desktop-fixture`);
  const input = page.getByRole('textbox', { name: '消息输入框', exact: true });
  await input.fill('保留我的草稿');
  await page.getByRole('button', { name: '添加附件和工具' }).click();
  await page.waitForFunction(() => {
    const menu=document.querySelector('.composer-add-menu'), r=menu?.getBoundingClientRect();
    return menu?.style.top && r.top>=0 && r.bottom<=innerHeight && r.left>=0 && r.right<=innerWidth;
  }).catch(async error=>{console.error(await page.locator('.composer-add-menu').evaluate(el=>({html:el.outerHTML,bounds:el.getBoundingClientRect().toJSON()})));throw error;});
  assert.equal(await page.getByRole('menuitem', {name:'查看交互示例',exact:true}).count(), 0);
  await page.keyboard.press('Escape');
  await input.fill('/智能');
  await page.getByRole('option', {name:'查看交互示例',exact:true}).click();
  await page.getByRole('complementary', {name:'智能 UI 交互示例'}).waitFor();
  const chatBounds = await page.locator('#app').boundingBox(), panelBounds = await page.locator('[data-slot="ui-examples-panel"]').boundingBox();
  assert.ok(panelBounds.x >= chatBounds.x + chatBounds.width - 1, 'Examples occupy a separate panel to the right');
  assert.equal(await page.locator('#input-area [data-slot="ui-examples-panel"], #input-area .iui-playground').count(), 0);
  assert.equal(await input.textContent(), '/智能');
  assert.equal(sends.length, 0);

  await page.getByLabel('选择交互示例').selectOption('simulation');
  await page.locator('.iui-diagram-stage svg').waitFor();
  assert.equal(await page.getByText('正在准备交互体验…', {exact:true}).count(), 0);
  await page.getByRole('button', {name:'暂停',exact:true}).click();
  await page.getByRole('button', {name:'播放',exact:true}).click();
  await page.getByRole('button', {name:'重新启动',exact:true}).click();
  await page.locator('.iui-diagram-stage svg').waitFor();

  await page.getByRole('button', { name: '关闭交互示例' }).click();
  // Returning focus moves the caret. Wait for it before replacing the selected draft.
  await page.waitForFunction(() => document.activeElement === document.querySelector('#input'));
  await input.fill('/ui');
  const picker = page.getByRole('listbox', {name:'斜杠功能'});
  await picker.getByRole('option', {name:'查看交互示例',exact:true}).waitFor();
  assert.equal(await picker.getByRole('option', {name:'查看交互示例',exact:true}).count(), 1);
  await input.press('ArrowDown');
  assert.equal(await picker.getByRole('option', {selected:true}).getAttribute('aria-label'), '查看交互示例');
  await input.press('Enter');
  await page.getByRole('complementary', {name:'智能 UI 交互示例'}).waitFor();
  assert.equal(await input.textContent(), '/ui');
  assert.equal(sends.length, 0, 'Previewing must not submit');
  await page.screenshot({path:'test-results/intelligent-ui-examples-desktop.png'});
  await page.setViewportSize({width:375,height:800});
  await page.getByRole('dialog', {name:'智能 UI 交互示例'}).waitFor();
  assert.equal(await page.locator('#app').evaluate(el=>el.inert), true);
  const narrowPanel = await page.locator('[data-slot="ui-examples-panel"]').boundingBox();
  assert.equal(narrowPanel.x, 0); assert.equal(narrowPanel.width, 375);
  await page.getByRole('button', {name:'关闭交互示例'}).focus();
  await page.keyboard.press('Shift+Tab');
  assert.ok(await page.locator('[data-slot="ui-examples-panel"]').evaluate(el=>el.contains(document.activeElement)), 'Focus stays inside the mobile preview');
  await page.screenshot({path:'test-results/intelligent-ui-examples-mobile.png'});
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('[data-slot="ui-examples-panel"]').count(), 0);
  assert.equal(await page.locator('#app').evaluate(el=>el.inert), false);
  await input.waitFor();
  assert.equal(await input.textContent(), '/ui');
  // Filled drafts used to activate an older :has() rule that moved send onto the textarea.
  const webCSS = (await compileAsync('web/chat.scss')).css;
  for (const web of [false, true]) {
    const webStyle = web ? await page.addStyleTag({ content: webCSS }) : null;
    for (const width of [1280, 375, 320]) {
      await page.setViewportSize({ width, height: 800 });
      for (const draft of ['', '给我一个实时预算', '第一行\n第二行\n较长的多行输入内容']) {
        await input.fill(draft);
        const boxes = await page.evaluate(() => ['button[aria-label="添加附件和工具"]', '#input', '#send-btn'].map(selector => {
          const r = document.querySelector(selector).getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width };
        }));
        // RichComposer places text above the action row; assert actual rectangle separation.
        for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i], b = boxes[j];
          assert.ok(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top, `composer overlap: web=${web}, width=${width}, draft=${draft}`);
        }
        assert.ok(boxes[1].width > 50);
        assert.ok(boxes.at(-1).right <= width);
      }
    }
    await webStyle?.evaluate(el => el.remove());
  }
  await page.setViewportSize({ width: 375, height: 800 });
  await input.fill('给我一个实时预算');
  await page.screenshot({ path: 'test-results/intelligent-ui-composer-fixed.png' });
  await page.getByRole('button', {name:'添加附件和工具'}).click();
  await page.getByRole('menuitem', {name:/智能 UI/}).click();
  await page.getByRole('button', { name: '发送消息', exact: true }).click();
  await page.getByRole('slider', { name: '人数' }).waitFor();
  const card = page.locator('#messages .intelligent-ui');
  await card.locator('.iui-status-dot').waitFor();
  assert.equal(await card.locator('.iui-continue').count(), 0, 'No disabled draft button during generation');
  let streamingWidth;
  for (const width of [1100, 320, 375]) {
    await page.setViewportSize({ width, height: 800 });
    const layout = await card.evaluate(el => {
      const lines = selector => {
        const range = document.createRange();
        range.selectNodeContents(el.querySelector(selector).lastChild);
        return range.getClientRects().length;
      };
      return {
        width: el.clientWidth, row: el.closest('.message-bubble-row').clientWidth,
        overflow: el.scrollWidth - el.clientWidth,
        lines: lines('.iui-hero h3'),
        clearance: el.querySelector('.iui-toolbar').getBoundingClientRect().left -
          el.querySelector('.iui-hero h3').getBoundingClientRect().right,
      };
    });
    assert.ok(layout.width >= layout.row * (width <= 375 ? 0.95 : 0.65), JSON.stringify(layout));
    assert.equal(layout.lines, 1, 'Short heading fits beside the toolbar');
    assert.ok(layout.clearance >= 0, 'The toolbar must not cover the heading');
    assert.ok(layout.overflow <= 1);
    streamingWidth = layout.width;
  }
  assert.ok(sends[0].scene_meta.guide.includes('智能 UI 协议'));
  const sent = page.locator('.message.user .content').last();
  const command = sent.locator('[data-command="ui"]');
  assert.equal((await command.innerText()).trim(), '智能 UI');
  assert.ok(await command.evaluate(node => parseFloat(getComputedStyle(node).marginInlineEnd) > 0));
  assert.match((await sent.innerText()).trim(), /^智能 UI\s*给我一个实时预算$/);
  assert.ok(sends[0].message === '/ui 给我一个实时预算');
  await page.getByRole('slider', { name: '人数' }).fill('10');
  event('content_block_delta', { delta: { text: source.slice(split + 1) + '\n```' } });
  event('message_stop', {}); pending.end();
  await page.waitForFunction(() => document.querySelector('.iui-metric output')?.textContent === '290');
  await card.getByRole('button', { name: '带入草稿', exact: true }).waitFor();
  assert.equal(await card.evaluate(el => el.clientWidth), streamingWidth, 'Completing the reply keeps the same width');
  await page.locator('#messages').hover();
  await page.mouse.wheel(0, -1500);
  await page.locator('#chat-jump-latest').click();
  await page.waitForFunction(() => { const el = document.querySelector('#messages'); return el.scrollHeight - el.scrollTop - el.clientHeight < 2; });
  assert.equal(await page.getByText('界面底部：全部车型已展示', { exact: true }).isVisible(), true);
  const bottom = await page.getByText('界面底部：全部车型已展示', { exact: true }).boundingBox();
  const composer = await page.locator('#input-area').boundingBox();
  assert.ok(bottom.y + bottom.height <= composer.y, 'The last UI element must be above the composer');
  await page.setViewportSize({ width: 375, height: 800 });
  await page.getByRole('button', { name: '添加附件和工具' }).click();
  await page.screenshot({ path: 'test-results/intelligent-ui-beta.png' });
  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('slider').count(), 1); // Existing artifacts stay readable after this one-shot command.
  assert.deepEqual(errors, []);
  console.log('Chat Beta: slash selection, automatic context, clean user bubble, progressive stream, preserved input, disabled fallback passed.');
} finally { pending?.end(); await browser?.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
