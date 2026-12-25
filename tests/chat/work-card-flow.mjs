import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { build } from '../../scripts/renderer-build.mjs';
import path from 'node:path';

// A bare HTTP ChatApp does not show desktop connector cards. Use the desktop host.
const assets = new Map();
const chat = await build({
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
import './desktop/renderer/chat/document.scss';
import {createRoot} from 'react-dom/client';
import {ChatApp} from './desktop/renderer/chat/page';
import {ChatHost} from './desktop/renderer/shared/services/chat-host';
const host=new ChatHost(location.href,{ready(){}});
host.subscribe(({data})=>parent.postMessage(data,location.origin));
addEventListener('message',({source,origin,data})=>{if(source===parent && origin===location.origin) host.send(data)});
createRoot(document.getElementById('root')).render(<ChatApp host={host}/>);
`,
  },
  bundle: true,
  write: false,
  outfile: 'chat.js',
  minify: true,
  jsx: 'automatic',
  platform: 'browser',
  format: 'iife',
  define: { 'process.env.NODE_ENV': '"production"', PORTAL_DESKTOP_HOME_DEV: 'false' },
});
for (const file of chat.outputFiles) assets.set('/' + path.basename(file.path), file.contents);
for (const name of ['chat-fonts.css', 'NotoSansSC.ttf'])
  assets.set('/' + name, await readFile('desktop/generated/' + name));
assets.set(
  '/chat.html',
  '<!doctype html><html lang="zh-CN" data-chat-host="desktop"><meta charset="utf-8"><link rel="stylesheet" href="/chat-fonts.css"><link rel="stylesheet" href="/chat.css"><div id="root"></div><script src="/chat.js"></script>',
);
const out = 'test-results/work-card-flow';
await mkdir(out, { recursive: true });
const sceneId = 'desktop-fixture',
  revision = 'fixture';
const long = 'ReleaseCandidateMobileNavigationAcceptance'.repeat(2);
const title = '核对' + long;
const body = long + '\n【纳入的步骤】\n' + title + '\n【执行方式】\n创建后开工';
const proposal = {
  kind: 'goal',
  title: '检查产品官网' + long,
  summary: '验收首页、导航与界面适配情况。' + long,
  criteria: ['确保窄屏可用' + long],
  questions: [{ question: '选择验收对象', detail: long, options: [long, '移动端'] }],
  steps: [
    { title, instruction: '检查', executor: 'internal', after: 0 },
    { title: '整理报告', instruction: '生成', executor: 'deepseek', after: 1 },
  ],
};
const history = [
  '问候',
  '好的。',
  '如何连接应用？',
  'https://home.beings.town/#kit-connector/12345678-1234-1234-1234-123456789abc',
  '/work 我已确认以下目标方案，请按此创建：' + title + '\n' + body,
  '已开始工作。',
  '请帮我规划。',
  '先看方案。\n\n```work-plan\n' + JSON.stringify(proposal) + '\n```\n\n确认后开始。',
].map((content, i) => ({
  seq: i + 1,
  at: new Date().toISOString(),
  role: i % 2 ? 'being' : 'user',
  scene_id: sceneId,
  content,
}));
const target = {
  id: 'work_12345678-1234-1234-1234-123456789abc',
  title,
  stage: 'blocked',
  project: '项目'.repeat(82),
  parent: '验收'.repeat(84),
  executor: 'internal',
  createdAt: Date.now(),
  questions: [{ id: 'ask', prompt: '请选择版本' + long, status: 'open', options: [long, '简版'] }],
  history: [{ from: 'in_progress', to: 'blocked', at: Date.now() }],
};
const progress = {
  records: [{ id: 'release', title, body, at: Date.now() + 1, targets: [target] }],
  targets: [target],
};
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (path === '/api/stream/active') {
    res.writeHead(204);
    return res.end();
  }
  if (path === '/health') return res.end('ok');
  if (path.startsWith('/api/')) {
    res.setHeader('Content-Type', 'application/json');
    return res.end(
      JSON.stringify(
        path === '/api/history'
          ? { messages: history }
          : path === '/api/status'
            ? { being_name: 'Willow' }
            : { model: 'test', presets: [] },
      ),
    );
  }
  res.setHeader(
    'Content-Type',
    path.endsWith('.js')
      ? 'text/javascript'
      : path.endsWith('.css')
        ? 'text/css'
        : path.endsWith('.ttf')
          ? 'font/ttf'
          : 'text/html;charset=utf-8',
  );
  if (assets.has(path)) return res.end(assets.get(path));
  res.end(
    '<!doctype html><style>body{margin:0}iframe{border:0;display:block;width:100vw;height:100vh}</style><iframe id=chat src="/chat.html?revision=fixture&scene_id=desktop-fixture&scene_label=Desktop"></iframe>',
  );
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const chrome = await chromium.launch({ channel: 'chrome' });
const results = [],
  errors = [];
try {
  for (const width of [1100, 375, 320]) {
    const page = await chrome.newPage({
      viewport: { width, height: width === 320 ? 568 : 840 },
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(7000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(
      ({ long, revision }) => {
        // Chrome has no beings:// handler. Only the fixture origin serves these requests.
        const transport = window.fetch;
        window.fetch = (input, init) =>
          transport(String(input).replace('beings://chat/', location.origin + '/'), init);
        if (parent !== window) return;
        window.operations = [];
        addEventListener('message', ({ data, source }) => {
          if (
            source !== document.querySelector('iframe')?.contentWindow ||
            data.revision !== revision
          )
            return;
          if (data.type === 'beings:work-decision') {
            window.decision = data;
            source.postMessage(
              { revision, type: 'beings:work-decision-result', id: data.id },
              location.origin,
            );
          }
          if (data.type === 'beings:chat-connector') {
            window.operations.push(data.operation);
            source.postMessage(
              {
                revision,
                type: 'beings:chat-connector-result',
                id: data.id,
                card: {
                  name: '文档' + long,
                  description: long,
                  appDescription: long,
                  accountName: long,
                  status: data.operation === 'connect' ? 'ready' : 'available',
                },
              },
              location.origin,
            );
          }
        });
      },
      { long, revision },
    );
    await page.goto('http://127.0.0.1:' + server.address().port);
    const frame = page.frameLocator('#chat');
    const plan = frame.getByRole('region', { name: 'Being 工作计划' });
    const confirmation = frame.locator('[data-work-confirmation]');
    const connector = frame.locator('.chat-connector-card');
    const ordinary = frame.locator('.message.being[data-history-seq="2"] .message-bubble-body');
    const check = async (name, locator) => {
      await locator.waitFor();
      const metrics = await locator.evaluate((el) => {
        const rect = el.getBoundingClientRect();
        const bubble = el.closest('.message-bubble-body');
        const row = el.closest('.message-bubble-row');
        const issues = [el, ...el.querySelectorAll('*')]
          .filter(
            (node) =>
              node.clientWidth &&
              node.scrollWidth - node.clientWidth > 1 &&
              getComputedStyle(node).overflowX === 'visible',
          )
          .map((node) => [node.tagName, node.className, node.clientWidth, node.scrollWidth])
          .slice(-12);
        return {
          height: rect.height,
          left: rect.left,
          right: rect.right,
          w: rect.width,
          bubble: bubble?.offsetWidth,
          row: row?.offsetWidth,
          issues,
        };
      });
      const report = { width, name, ...metrics };
      results.push(report);
      await locator.screenshot({
        path: out + '/' + width + '-' + name + '.png',
        animations: 'disabled',
      });
      return report;
    };
    await plan.waitFor();
    const publish = (progress) =>
      page.evaluate(
        ({ progress, sceneId, revision }) =>
          document
            .querySelector('iframe')
            .contentWindow.postMessage(
              { type: 'beings:work-splits', revision, sceneId, progress },
              location.origin,
            ),
        { progress, sceneId, revision },
      );
    await publish(progress);
    // Jump to each question so its virtualized answer is in the reading window.
    const questions = frame.locator('.chat-index-tick');
    await questions.first().click();
    const regular = await check('normal', ordinary);
    assert(regular.w < regular.row / 2);
    await questions.nth(1).click();
    const reply = frame.locator('.message.being[data-history-seq="4"]');
    await check('connector-message', reply.locator('.message-bubble-body'));
    const card = await check('connector', connector);
    assert(
      card.height < page.viewportSize().height,
      'Connection controls should fit this viewport',
    );
    await connector.locator('[data-primary]').click();
    await page.waitForFunction(() => window.operations.includes('connect'));
    await questions.last().click();
    const mixed = await check('mixed', plan.locator('..'));
    assert(mixed.w >= Math.min(620, mixed.row) - 1);
    assert.deepEqual(await plan.locator('..').locator(':scope > .content').allTextContents(), [
      '先看方案。',
      '确认后开始。',
    ]);
    await plan.getByRole('button', { name: '编辑目标' }).click();
    await check('edit', plan);
    const scope = plan.getByRole('region', { name: '范围选择' });
    await scope.getByRole('button', { name: '移动端' }).click();
    await check('scope', scope);
    await plan.getByRole('button', { name: /^初始任务/ }).click();
    await plan.getByRole('button', { name: /2. 整理报告/ }).click();
    await check('step', plan.locator('form'));
    await plan.locator('form').getByRole('button', { name: '取消' }).click();
    await questions.nth(2).click();
    await check('confirmation', confirmation);
    await confirmation.locator('summary').first().click();
    await confirmation.locator('time').waitFor();
    await check('event', confirmation);
    const dock = frame.locator('aside:has(> button[aria-expanded])');
    await dock.locator(':scope > button').click();
    const panel = dock.getByRole('dialog');
    await check('progress', panel);
    await panel.locator('[data-task-id] button').last().click();
    const preview = frame.locator('dialog[open]');
    const question = await check('question', preview);
    const choice = preview.getByRole('button', { name: '简版' });
    const answerHeight = await choice.evaluate(
      (el) => el.closest('section').parentElement.clientHeight,
    );
    question.answerHeight = answerHeight;
    assert(
      answerHeight >= 35,
      'The question should have room for a full button below the task header',
    );
    await choice.click();
    assert.equal(await preview.locator('input').inputValue(), '');
    await preview.locator('input').focus();
    assert.equal(await preview.locator('input').inputValue(), '简版');
    await preview.getByRole('button', { name: '提交答复' }).click();
    await page.waitForFunction(() => window.decision?.questionId === 'ask');
    const decision = await page.evaluate(() => window.decision);
    assert.equal(decision.itemId, target.id);
    assert.equal(decision.answer, '简版');
    const inputRequest = {
      id: 'run-request',
      questions: [
        {
          prompt: '导出格式？',
          options: ['文档', '表格'],
          descriptions: ['包含' + long, '便于统计'],
        },
        { prompt: '包含哪些内容？', options: ['金额', '日期'], multiSelect: true },
      ],
    };
    await publish({
      ...progress,
      targets: [{ ...target, questions: [], decision: '执行器已阻塞', inputRequest }],
    });
    const submit = preview.getByRole('button', { name: '答复并继续' });
    await submit.waitFor();
    assert.equal(await submit.isDisabled(), true);
    await preview.getByRole('button', { name: '文档', exact: true }).click();
    assert.equal(await submit.isDisabled(), true);
    await preview.getByRole('button', { name: '金额', exact: true }).click();
    await preview.getByRole('button', { name: '日期', exact: true }).click();
    await check('executor-question', preview);
    await preview.getByRole('button', { name: '让 Being 选', exact: true }).click();
    await preview.getByText('已请 Being 选', { exact: true }).waitFor();
    const delegation = await page.evaluate(() => window.decision);
    assert.equal(delegation.kind, 'delegate');
    assert.equal(delegation.requestId, inputRequest.id);
    assert.equal(delegation.itemId, target.id);
    const editMultiple = preview.getByRole('textbox').nth(1);
    await editMultiple.focus();
    assert.equal(await editMultiple.inputValue(), '金额\n日期');
    const beforeBlur = await editMultiple.boundingBox();
    await submit.focus();
    assert.equal((await editMultiple.boundingBox()).height, beforeBlur.height);
    await submit.click();
    await page.waitForFunction(() => window.decision?.kind === 'input');
    const sent = await page.evaluate(() => window.decision);
    assert.equal(sent.itemId, target.id);
    assert.equal(sent.requestId, inputRequest.id);
    assert.deepEqual(sent.answers, ['文档', '金额\n日期']);
    // A new question for the same task must not reuse the previous answer or busy state.
    const followUp = {
      ...target,
      title: '整理月度对账报告',
      project: '财务月报',
      parent: '',
      executor: 'codex',
      questions: [],
      inputRequest: {
        id: 'next-request',
        questions: [
          {
            prompt: '报告里需要保留哪些交易？',
            options: ['仅异常交易', '全部交易'],
            descriptions: ['方便快速复核差异', '便于逐笔核对'],
          },
        ],
      },
    };
    await publish({ ...progress, targets: [followUp] });
    const next = preview.getByRole('region', { name: '报告里需要保留哪些交易？' });
    await next.waitFor();
    const answer = next.getByRole('textbox');
    assert.equal(await answer.inputValue(), '');
    assert.equal(await submit.isDisabled(), true);
    assert(
      await answer.evaluate(
        (el) => parseFloat(getComputedStyle(el.closest('[role="group"]')).borderWidth) > 0,
      ),
    );
    const selection = next.getByRole('button', { name: '仅异常交易' });
    await selection.press('Enter');
    assert.equal(await selection.getAttribute('aria-pressed'), 'true');
    assert.equal(await answer.inputValue(), '');
    assert.equal(await submit.isEnabled(), true);
    assert.equal(await preview.getByRole('textbox').count(), 1);
    await check('executor-keyboard', preview);
    await selection.click();
    await page.mouse.move(0, 0);
    await check('executor-reply', preview);
    await preview.getByRole('button', { name: '给 Being 的补充' }).press('Enter');
    const note = preview.getByRole('textbox', { name: '给 Being 的补充' });
    assert(await note.evaluate((el) => document.activeElement === el));
    await note.fill('发给我之前请再核对日期。');
    await publish(null);
    await next.locator('textarea[readonly]').waitFor();
    assert.equal(await submit.isDisabled(), true);
    await publish({ ...progress, targets: [followUp] });
    await next.locator('textarea:not([readonly])').waitFor();
    await answer.focus();
    assert.equal(await answer.inputValue(), '仅异常交易');
    assert.equal(await submit.isEnabled(), true);
    assert.equal(await note.inputValue(), '发给我之前请再核对日期。');
    console.log(
      width,
      'connector',
      card.w,
      card.height,
      'ordinary',
      regular.w,
      'answer area',
      answerHeight,
    );
    await page.keyboard.press('Escape');
    await preview.waitFor({ state: 'hidden' });
    await page.close();
  }
  assert.deepEqual(errors, []);

  assert.deepEqual(
    results.filter((x) => x.issues.length || x.left < 0 || x.right > x.width + 1),
    [],
  );
  console.log(
    'PASS: Work plans, linked history, progress, question submission, and connectors in embedded chat.',
  );
} finally {
  await writeFile(out + '/results.json', JSON.stringify({ results, errors }, null, 2));
  await chrome.close();
  server.close();
}
