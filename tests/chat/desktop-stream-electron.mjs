// Drive the packaged shell. Only the model and clipboard sink are local fixtures.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { clickWhenPointerReady, desktopExecutable, waitForChatReady } from '../support/desktop.mjs';
import { launchDesktop } from '../support/electron-lifecycle.mjs';
import { checkChatTooltip } from '../support/chat-tooltip.mjs';

const profile = await mkdtemp(path.join(os.tmpdir(), 'town-stream-'));
const output = 'output/playwright/desktop-stream';
await mkdir(output, { recursive: true });

const messages = [],
  requests = [],
  errors = [];
let app,
  page,
  current,
  stops = 0;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const json = (data) =>
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data));
  if (url.pathname.endsWith('/api/history'))
    return json({
      messages: messages.filter((m) => m.seq > Number(url.searchParams.get('after') || 0)),
    });
  if (url.pathname.endsWith('/api/stream/active')) {
    if (!current) return res.writeHead(204).end();
    return json({
      ...current.live,
      events: current.live.events.filter((e) => e.seq > Number(url.searchParams.get('after') || 0)),
    });
  }
  if (url.pathname.endsWith('/api/stop')) {
    stops++;
    return json({ ok: true });
  }
  if (!url.pathname.endsWith('/api/chat/stream'))
    return json({
      being_name: 'Willow',
      model: 'fixture',
      presets: [],
      sbs_enabled: false,
      status: 'ok',
    });
  let body = '';
  for await (const chunk of req) body += chunk;
  const request = JSON.parse(body);
  requests.push(request);
  const add = (role, content) =>
    messages.push({
      role,
      content,
      seq: messages.length + 1,
      scene_id: request.scene_id,
      at: new Date().toISOString(),
    });
  add('user', request.message);
  const live = {
    stream_id: 'demo-' + requests.length,
    scene_id: request.scene_id,
    origin: 'human',
    finished: false,
    next_seq: 1,
    events: [],
  };
  let answer = '';
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
  const event = (event, data) => {
    if (event !== 'meta') live.events.push({ seq: live.next_seq++, event, data });
    res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
  };
  current = {
    live,
    event,
    delta(text) {
      answer += text;
      event('content_block_delta', { delta: { text } });
    },
    finish() {
      add('being', answer);
      event('message_stop', {});
      live.finished = true;
      res.end();
    },
  };
  res.on('close', () => {
    if (current?.live === live) current = null;
  });
  event('meta', { stream_id: live.stream_id });
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
try {
  app = await launchDesktop({
    executablePath: await desktopExecutable(),
    env: {
      ...process.env,
      PORTAL_DESKTOP_USER_DATA: profile,
      PORTAL_DESKTOP_TEST_MOCK_KEYCHAIN: '1',
    },
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(6000);
  page.on('pageerror', (e) => errors.push(e.message));
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText = (text) => {
      globalThis.lastCopy = text;
    };
  });
  const docs = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'document') docs.push(request.url().split('?')[0]);
  });
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('#options-trigger').waitFor();
  const { scene_id: scene } = JSON.parse(
    await readFile(path.join(profile, 'chat-scene.json'), 'utf8'),
  );
  await page.evaluate((settings) => window.beings.save(settings), {
    connectionLink: 'http://127.0.0.1:' + server.address().port + '/willow/?token=stream-test',
    portalName: 'stream-test',
    workspace: profile,
    backgroundEnabled: false,
    autoStart: false,
    allowExec: false,
    kitsEnabled: false,
  });
  await waitForChatReady(page);
  const panel = page.locator('#chat-frame'),
    input = panel.locator('#input'),
    send = panel.locator('#send-btn');
  const capture = (name) => page.screenshot({ path: output + '/' + name + '.png', scale: 'css' });
  const stop = panel.locator('#send-btn.stop');
  const submit = async (text) => {
    const previous = requests.length;
    await input.fill(text);
    await send.click();
    await stop.waitFor();
    for (let i = 0; i < 100 && requests.length === previous; i++) await delay(30);
    assert.equal(requests.length, previous + 1);
    assert.ok(requests.at(-1).message.endsWith(text));
    assert.equal(requests.at(-1).scene_id, scene);
    return current;
  };
  const first = await submit('请介绍一下雨后的花园。');
  first.event('thinking', { text: '先整理花园里的观察记录。' });
  const bubble = panel.locator('.thinking-bubble');
  await bubble.waitFor();
  assert.equal(await bubble.locator('picture img').count(), 1);
  assert.equal(await panel.locator('.run-activity').count(), 0);
  assert.equal(await bubble.getAttribute('aria-label'), '思考中');
  for (const [language, label] of [['en', 'Thinking'], ['zh', '思考中']]) {
    await page.evaluate(value => window.beings.language(value), language);
    await panel.locator(`.thinking-bubble[aria-label="${label}"]`).waitFor();
    assert.equal(requests.length, 1);
    assert.equal(stops, 0);
  }
  assert.equal(
    await panel.evaluate((n) => n.ownerDocument === window.top.document && n.tagName === 'DIV'),
    true,
  );
  assert.equal(await page.locator('iframe[src*="legacy-storage"], iframe#chat-frame').count(), 0);
  assert.ok(!docs.some((url) => url === 'beings://chat/' || url.endsWith('/chat.html')));
  console.log('PASS direct desktop conversation, waiting and stop controls', docs);
  const waitForButterfly = (still) =>
    page.waitForFunction((still) => {
      const image = document.querySelector('#chat-frame .thinking-bubble img');
      return image?.complete && image.naturalWidth === 42 && (image.currentSrc === image.src) === still;
    }, still);
  await waitForButterfly(false);
  await capture('01-waiting');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await waitForButterfly(true);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await waitForButterfly(false);
  await delay(650);
  await bubble.waitFor();
  const text =
    '雨停了，阳光穿过云层，落在花园的小径上。🌱叶尖的水珠慢慢滑下来，藏在草丛中的小蜗牛也探出了头。';
  const ending =
    '风从树梢吹过，枝头的鸟儿抖了抖羽毛，沿着围墙飞向远处。花坛里，一朵小花正悄悄地打开。';
  await page.evaluate(() => {
    const samples = (window.samples = []);
    const tick = (time) => {
      const message = document.querySelector('#chat-frame .message.being .content p');
      const value = message?.textContent || '';
      if (samples.at(-1)?.value !== value) samples.push({ time, value });
      window.frameRequest = requestAnimationFrame(tick);
    };
    window.frameRequest = requestAnimationFrame(tick);
  });
  first.delta(text);
  await panel.getByText(text, { exact: true }).waitFor();
  await bubble.waitFor({ state: 'hidden' });
  await delay(150);
  first.delta(ending);
  first.finish();
  const reply = panel.locator('.message.being').filter({ hasText: text });
  await panel.getByText(text + ending, { exact: true }).waitFor();
  await stop.waitFor({ state: 'hidden' });
  await delay(200);
  const samples = await page.evaluate(() => {
    cancelAnimationFrame(window.frameRequest);
    return window.samples;
  });
  await writeFile(output + '/samples.json', JSON.stringify(samples, null, 2));
  const answer = text + ending;
  let previous = '';
  for (const { value } of samples) {
    assert.ok(
      answer.startsWith(value) && value.startsWith(previous) && value.isWellFormed(),
      'No rewinds, duplicate text or broken Unicode',
    );
    previous = value;
  }
  assert.equal(previous, answer);
  for (const group of [
    samples.filter((s) => s.value && s.value.length <= text.length),
    samples.filter((s) => s.value.length > text.length),
  ]) {
    const gaps = group.slice(1).map((s, i) => Math.round(s.time - group[i].time));
    console.log(
      'PAINT',
      group.length,
      'steps',
      Math.round(group.at(-1).time - group[0].time),
      'ms; max gap',
      Math.max(...gaps),
      'ms',
    );
    assert.ok(group.length >= 3, 'Both packets should be revealed gradually');
  }
  assert.equal(await reply.count(), 1);
  assert.equal(await panel.locator('.run-activity.running,.thinking-bubble').count(), 0);
  await capture('02-completed');
  const question = panel.locator('.message.user').last();
  await question.locator('.message-bubble-body').hover();
  await checkChatTooltip(page, question.getByRole('button', { name: '复制正文', exact: true }));
  const body = reply.locator('.message-bubble-body');
  await body.hover();
  const copyButton = reply.getByRole('button', { name: '复制正文', exact: true });
  await checkChatTooltip(page, copyButton);
  await copyButton.click();
  const copied = () => app.evaluate(() => globalThis.lastCopy);
  for (let i = 0; i < 50 && !(await copied()); i++) await delay(20);
  assert.equal(await copied(), answer);
  const menu = page.getByRole('menu', { name: '消息操作' });
  await body.click({ button: 'right' });
  await menu.waitFor();
  await capture('03-menu');
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await body.focus();
  await page.keyboard.press('Shift+F10');
  await menu.waitFor();
  await menu.getByRole('menuitem', { name: '复制对话流 JSON' }).click();
  await menu.waitFor({ state: 'hidden' });
  assert.ok(JSON.stringify(JSON.parse(await copied())).includes(text));
  await input.fill('保留这行草稿');
  await body.focus();
  await body.evaluate((n) => {
    const node = n.querySelector('.content p').firstChild;
    const range = document.createRange();
    range.setStart(node, 0);
    range.setEnd(node, 12);
    const s = getSelection();
    s.removeAllRanges();
    s.addRange(range);
  });
  await panel.getByRole('button', { name: '添加到聊天', exact: true }).click();
  assert.equal(
    await input.evaluate((n) => n.editor.getMarkdown()),
    '保留这行草稿\n\n' + text.slice(0, 12),
  );
  assert.equal(requests.length, 1);
  console.log(
    'PASS hover copy, right click, Escape, Shift+F10, JSON, selected text appended to unsent draft',
  );
  await page.locator('#options-trigger').click();
  await page.locator('#client-settings-button').click();
  const settings = page.locator('#client-settings-dialog');
  await settings.getByRole('tab', { name: '外观与阅读', exact: true }).click();
  await settings.getByRole('switch', { name: '显示思考链路', exact: true }).check();
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'hidden' });
  const second = await submit('核对一下观察记录。');
  second.event('thinking', { text: '正在核对观察记录的日期。' });
  const live = panel.locator('.run-activity.running');
  await live.waitFor();
  const summary = live.locator(':scope > summary');
  const butterfly = summary.locator('.run-icon img');
  assert.ok(await butterfly.evaluate(async (img) => {
    await img.decode();
    return img.currentSrc !== img.src;
  }));
  if (!(await live.evaluate((el) => el.open))) await summary.click();
  await live
    .getByText(/正在核对观察记录的日期/)
    .first()
    .waitFor();
  await summary
    .locator('.run-elapsed')
    .filter({ hasText: /[1-9]\d* 秒/ })
    .waitFor();
  await capture('04-thinking');
  second.event('tool_use', { id: 'read-1', name: 'read_file', input: { path: '观察记录.txt' } });
  await panel.locator('.run-activity[data-status="working"]').waitFor();
  second.event('tool_result', {
    toolCallId: 'read-1',
    name: 'read_file',
    summary: '读取成功',
    content: '今天上午十点，雨停了。',
    is_error: false,
  });
  second.delta('今天上午十点，雨停了。');
  second.finish();
  await stop.waitFor({ state: 'hidden' });
  const done = panel.locator('.run-activity[data-outcome="done"]').last();
  await done.waitFor();
  assert.equal(await done.locator('.run-icon img').count(), 0);
  if (!(await done.evaluate((n) => n.open))) await done.locator(':scope > summary').click();
  const tool = done.locator('.run-entry[data-tool]');
  if (!(await tool.evaluate((n) => n.open))) await tool.locator('summary').click();
  await done
    .locator('.run-tool-details')
    .getByText(/今天上午十点/)
    .first()
    .waitFor();
  await capture('05-tool');
  await done.locator(':scope > summary').click();
  await done.locator('.run-tool-details pre').first().waitFor({ state: 'detached' });
  console.log('PASS detailed thinking, tool transition and completed details expand/collapse');
  const third = await submit('再检查一次。');
  third.event('thinking', { text: '核对中' });
  await live.waitFor();
  await input.fill('补充内容');
  // Desktop queues follow-ups and keeps Stop available beside the draft.
  await panel.locator('#send-btn[data-action=queue]').waitFor();
  assert.equal(await send.getAttribute('aria-label'), '排队');
  await panel.getByRole('button', { name: '停止处理', exact: true }).waitFor();
  await input.press('ControlOrMeta+a');
  await input.press('Backspace');
  await panel.locator('#input[data-empty=true]').waitFor();
  await stop.waitFor();
  await panel.getByRole('button', { name: '停止处理', exact: true }).click();
  await stop.waitFor({ state: 'hidden' });
  await live.waitFor({ state: 'hidden' });
  assert.equal(stops, 1);
  const fourth = await submit('停止后继续。');
  fourth.delta('可以继续聊天。');
  fourth.delta(
    '\n\n' +
      JSON.stringify({
        type: 'being.files',
        version: 1,
        files: [
          {
            path: 'report.pdf',
            name: 'report.pdf',
            url: 'https://home.beings.town/v1/me/files/content?path=report.pdf',
          },
        ],
      }),
  );
  fourth.finish();
  await panel.getByText('可以继续聊天。', { exact: true }).waitFor();
  await stop.waitFor({ state: 'hidden' });
  assert.equal(stops, 1);
  assert.equal(requests.length, 4);
  console.log('PASS stop once and send again');
  const fileActions = panel.getByRole('button', { name: 'report.pdf 文件操作' });
  await fileActions.press('Enter');
  const fileMenu = panel.getByRole('menu', { name: 'report.pdf 文件操作' });
  await fileMenu.getByRole('menuitem', { name: '下载原件' }).waitFor();
  assert.equal(await fileMenu.evaluate((node) => getComputedStyle(node).display), 'grid');
  await page.keyboard.press('Escape');
  await fileMenu.waitFor({ state: 'hidden' });
  console.log('PASS Being file actions use the inline chat styles');
  await input.click();
  await input.pressSequentially('/ui');
  await page.getByRole('option', { name: '查看交互示例', exact: true }).click();
  const examples = await (await page.locator('.ui-examples-frame').elementHandle()).contentFrame();
  const picker = examples.getByLabel('选择交互示例');
  await picker.selectOption('simulation');
  const diagram = examples.locator('.iui-diagram-stage svg');
  const initial = await diagram.innerHTML();
  await examples.waitForFunction(
    (html) => document.querySelector('.iui-diagram-stage svg')?.innerHTML !== html,
    initial,
  );
  await clickWhenPointerReady(page, examples.getByRole('button', { name: '暂停', exact: true }));
  await examples.getByRole('button', { name: '播放', exact: true }).waitFor();
  await capture('06-examples');
  await picker.selectOption('meal');
  await examples.getByRole('button', { name: '换一道配菜', exact: true }).click();
  await examples.locator('.iui-task-value').filter({ hasText: '杏鲍菇 · 900 克' }).waitFor();
  await capture('06-meal');
  await clickWhenPointerReady(
    page,
    examples.getByRole('button', { name: '继续细化食谱与预算 →', exact: true }),
  );
  await page.locator('.ui-examples-frame').waitFor({ state: 'detached' });
  const draft = await input.evaluate((node) => node.editor.getMarkdown());
  assert.match(draft, /^\/ui\s+请按当前人数和食量细化食谱与采购预算。/);
  assert.match(draft, /用餐人数[:：]\s*6/);
  assert.match(draft, /蒜香杏鲍菇/);
  assert.ok(docs.includes('beings://chat/ui-examples.html'));
  assert.ok(!docs.some((url) => url === 'beings://chat/' || url.endsWith('/chat.html')));
  assert.equal(await reply.count(), 1);
  assert.equal(requests.length, 4);
  assert.deepEqual(errors, []);
  console.log('PASS independent example page, animation, return to draft without sending');
  const meal = await submit('帮我做一份今天的食谱');
  meal.event('thinking', { text: '按三餐整理。' });
  await live.waitFor();
  const recipe = JSON.stringify({
    version: 1,
    title: '今日食谱',
    state: {},
    body: [
      { id: 'hero', type: 'hero', label: '今天的减脂食谱', meta: '1 人份参考 · 米饭按熟重，燕麦和面条按干重' },
      { id: 'breakfast', type: 'text', value: '早餐搭配燕麦和牛奶' },
      { id: 'ingredients', type: 'checklist', label: '准备食材', items: [{id: 'oats', label: '燕麦'}] },
    ],
  });
  const split = recipe.indexOf('{"id":"breakfast"');
  meal.delta('```intelligent-ui\n' + recipe.slice(0, split));
  const card = panel.locator('.message.being .intelligent-ui');
  await card.locator('.iui-status-dot').waitFor();
  assert.equal(await card.locator('.iui-continue').count(), 0);
  await card.getByRole('heading', { name: '今天的减脂食谱' }).waitFor();
  const layout = await card.evaluate((el) => ({
    width: el.clientWidth,
    row: el.closest('.message-bubble-row').clientWidth,
    overflow: el.scrollWidth - el.clientWidth,
  }));
  assert.ok(layout.width >= layout.row * 0.65 && layout.overflow <= 1, JSON.stringify(layout));
  await capture('07-recipe-stream');
  meal.delta(recipe.slice(split) + '\n```');
  meal.finish();
  await card.getByText('早餐搭配燕麦和牛奶').waitFor();
  await card.locator('.iui-status-dot').waitFor({ state: 'detached' });
  assert.equal(await card.evaluate((el) => el.clientWidth), layout.width);
  const oats = card.getByRole('checkbox', { name: '燕麦' });
  await oats.check();
  assert.equal(await oats.evaluate((el) => getComputedStyle(el, '::before').content), 'none',
    'The shell switch thumb must not cover the checklist checkmark');
  await card.getByRole('button', { name: '带入草稿', exact: true }).click();
  await panel.locator('.iui-context-target').getByText('修改「今日食谱」').waitFor();
  await panel.locator('[data-ui-selection]').filter({ hasText: '燕麦 已选' }).waitFor();
  assert.equal(requests.length, 5, 'Referencing a recipe does not send another message');
  assert.deepEqual(errors, []);
  console.log('PASS packaged Intelligent UI preserves its width from the first block to completion');
} catch (error) {
  if (page && !page.isClosed()) {
    console.error((await page.locator('#chat-frame').ariaSnapshot()).slice(-1400), errors);
    await page.screenshot({ path: output + '/failure.png', scale: 'css' });
  }
  throw error;
} finally {
  await app?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await rm(profile, { recursive: true, force: true });
}
