// Run the Work page with a controlled query and write sink. No desktop or executor connection.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import { build } from '../../scripts/renderer-build.mjs';
import { browserAssets } from '../support/browser-assets.mjs';

const output = path.resolve('test-results/work-session-recheck');
await mkdir(output, { recursive: true });
const bundle = await build({
  plugins: [browserAssets()],
  stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
    import { createRoot } from 'react-dom/client';
    import { Work } from './desktop/renderer/work/page';
    import { WorkBlockerDialog } from './desktop/renderer/work/components/blocker-dialog';
    import { WorkModel } from './desktop/renderer/work/models/work';
    import { initializeLocale } from './desktop/shared/i18n';
    import './desktop/renderer/app/styles.scss';

    const zh = document.documentElement.lang === 'zh';
    initializeLocale(zh ? 'zh' : 'en');
    const endpoint = 'fixture';
    const task = { id: 'sub_fixture', status: 'running', sceneId: 'room', createdAt: Date.now() - 30000,
      brief: zh ? '核对导出记录' : 'Check export records' };
    const item = { id: 'work_fixture', title: task.brief, stage: 'in_progress', executor: 'internal',
      description: '', projectId: '', parentId: '', dueDate: '', priority: 'none', labels: [],
      notes: [], artifacts: [], runIds: [task.id], createdAt: task.createdAt, updatedAt: task.createdAt };
    const snapshot = { endpoint, tasks: [task], items: [item], projects: [], subagentReady: true };
    const native = { ...task, executor: 'codex', nativeId: 'fixture', id: 'agent_codex_fixture',
      latestTurnId: 'agent_codex_fixture:old', activeTurnId: 'agent_codex_fixture:old' };
    const work = new WorkModel();
    work.configure(endpoint);
    const fixture = window.fixture = { work, task, snapshot, native, writes: [], mode: 'ready' };
    const watch = work.watch;
    work.watch = api => {
      fixture.stopPolling = watch(api);
      return fixture.stopPolling;
    };
    window.fetch = async (url, init) => {
      const path = new URL(url).pathname;
      if (init.method !== 'GET') {
        fixture.writes.push([init.method, path, JSON.parse(init.body)]);
        if (path === '/api/work/items/' + item.id + '/criteria') {
          const { index, verdict, evidence } = JSON.parse(init.body);
          const review = { index, verdict, evidence };
          item.executions[0].reviews.push(review);
          return Response.json(review);
        }
        if (fixture.rejectRetry && path.endsWith('/retry'))
          return new Response('rate limited', { status: 429 });
        return Response.json({ task_id: path.split('/').at(-2) });
      }
      if (path === '/api/work/attention' || path === '/api/work/blockers') return Response.json([]);
      if (path === '/api/subagent/tasks') {
        if (fixture.mode === 'hold') await new Promise(resolve => fixture.release = resolve);
        if (fixture.mode === 'timeout') throw new DOMException(zh ? '查询超时' : 'Query timed out', 'TimeoutError');
        return Response.json(snapshot);
      }
      if (path === '/api/work/results/' + task.id) return Response.json({ summary: '17:00 西门入场' });
      if (path.endsWith('/' + task.id)) {
        if (fixture.mode === 'hold-detail') await new Promise(resolve => fixture.releaseDetail = resolve);
        return Response.json({ taskId: task.id, steps: [] });
      }
      if (path.endsWith('/' + native.id)) {
        const shown = fixture.staleTurn ?? native;
        return Response.json({
          taskId: native.id, steps: [], turns: [{ task: { ...shown, id: shown.activeTurnId }, steps: [] }],
        });
      }
      throw new Error(url);
    };
    const app = { work, snapshot: { settings: { endpoint }, chatScene: { scene_id: 'room' } },
      api: { platform: 'win32', onSceneTasks: () => () => {}, onWorkChanged: () => () => {} },
      toastError: error => fixture.error = error.message,
      desktopPalette: { surface: '#ffffff', ink: '#222222', accent: '#2453bf' } };
    work.openTask(item.id);
    createRoot(document.getElementById('root')).render(<><Work app={app} /><WorkBlockerDialog app={app} /></>);
  ` },
  bundle: true, outdir: 'fixture', write: false, jsx: 'automatic', format: 'iife',
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env.DEV': 'false' },
});

const browser = await chromium.launch({ channel: 'chrome' });
console.log(process.platform, process.arch, 'Chrome', browser.version(), 'Win32 keyboard simulation');
async function openPage(lang) {
  const page = await browser.newPage({ viewport: { width: 1080, height: 760 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => route.abort());
  // The rejection dialog uses crypto.randomUUID(), which needs a secure context.
  await page.route('https://fixture.invalid/', route => route.fulfill({
    contentType: 'text/html', body: `<!doctype html><html lang="${lang}"><div id="root"></div></html>`,
  }));
  await page.goto('https://fixture.invalid/');
  await page.evaluate(() => Object.defineProperty(navigator, 'platform', { value: 'Win32' }));
  await page.addStyleTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.css')).text });
  await page.addScriptTag({ content: bundle.outputFiles.find(f => f.path.endsWith('.js')).text });
  return { page, errors };
}

try {
  const results = [];
  for (const timeout of [true, false]) {
    for (const edit of ['same', 'restore', 'keep']) {
      const { page, errors } = await openPage('zh');
      const button = name => page.getByRole('button', { name, exact: true });
      const input = page.locator('#work-message');
      const send = button('发送');
      const name = (timeout ? 'recheck-' : 'normal-') + edit;
      const state = () => input.evaluate(el => ({
        visible: el.innerText, markdown: window.fixture.work.drafts.sub_fixture,
      }));
      await button('执行设置').waitFor();
      await page.evaluate(async () => {
        const { work, task, snapshot, stopPolling } = window.fixture;
        stopPolling();
        task.status = 'done';
        task.brief = '展览开场表';
        Object.assign(snapshot.items[0], {
          title: task.brief, stage: 'review',
          planHistory: [{ version: 1, title: task.brief, description: '', acceptanceCriteria: ['核对开场时间与入口'] }],
          executions: [{ taskId: task.id, resultId: task.id, executor: 'internal', status: 'done',
            at: task.createdAt, deliveryVersion: 1, planVersion: 1, reviews: [] }],
        });
        await work.refresh();
      });
      const evidence = '开场改为18:30，入口不动。';
      await page.getByText('17:00 西门入场', { exact: true }).first().waitFor();
      await button('记录结论').click();
      await page.getByLabel('核对结论').selectOption('fail');
      await page.getByLabel('核对依据').fill(evidence);
      await button('保存结论').click();
      const redraft = button('起草返工意见（1 项）');
      await redraft.click();
      const initial = await state();
      const replace = async (from, to) => {
        await input.evaluate((el, from) => {
          el.focus();
          const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
          while (walker.nextNode()) {
            const node = walker.currentNode;
            const start = node.data.indexOf(from);
            if (start < 0) continue;
            document.getSelection().setBaseAndExtent(node, start, node, start + from.length);
            return;
          }
          throw new Error('Missing time ' + from);
        }, from);
        await page.keyboard.insertText(to);
        await page.waitForFunction(time => window.fixture.work.drafts.sub_fixture.includes(time), to);
      };
      if (edit !== 'same') await replace('18:30', '19:15');
      const edited = await state();
      if (edit === 'restore') await replace('19:15', '18:30');
      await page.evaluate(async timeout => {
        const f = window.fixture;
        f.mode = timeout ? 'timeout' : 'ready';
        await f.work.refresh();
        f.mode = 'ready';
      }, timeout);
      if (timeout) {
        assert(await send.isDisabled());
        await button('重新核对').click();
        await button('重新核对').waitFor({ state: 'hidden' });
      }
      const returned = await state();
      if (edit !== 'keep') assert.equal(returned.visible, initial.visible);
      await button('返回任务详情').click();
      await redraft.click();
      const redrafted = await state();
      await page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
      assert.equal(await page.evaluate(() => window.fixture.writes.length), 1);
      await send.click();
      await page.waitForFunction(() => !window.fixture.work.sending && !window.fixture.work.drafts.sub_fixture);
      const writes = await page.evaluate(() => window.fixture.writes);
      console.log(JSON.stringify({ name, initial, edited, returned, redrafted, writes }));
      assert.deepEqual(writes[0], ['POST', '/api/work/items/work_fixture/criteria',
        { index: 0, verdict: 'fail', evidence, resultId: 'sub_fixture', planVersion: 1 }]);
      assert.deepEqual(writes.slice(1), [['POST', '/api/subagent/tasks/sub_fixture/messages',
        { message: redrafted.markdown }]]);
      if (edit === 'keep') {
        assert.match(redrafted.visible, /19:15/);
        assert.match(writes[1][2].message, /19:15/);
      }
      results.push([name, ...[redrafted.visible, writes[1][2].message].map(text => text.split(evidence).length - 1)]);
      assert.deepEqual(errors, []);
      await page.close();
    }
  }
  assert.deepEqual(results, results.map(([name]) => [name, 1, 1]), 'case, visible count, received count');
  for (const lang of ['zh', 'en']) {
    const { page, errors } = await openPage(lang);
    const zh = lang === 'zh';
    const button = name => page.getByRole('button', { name, exact: true });
    const check = button(zh ? '重新核对' : 'Check again');
    const add = button(zh ? '追加指令' : 'Add instructions');
    const send = button(zh ? '发送' : 'Send');
    const input = page.locator('#work-message');
    const status = page.getByRole('status', { name: zh ? '实际运行状态' : 'Actual run status' });
    const draft = zh ? '请保留原始文件。' : 'Keep the original files.';
    const capture = name => page.screenshot({ path: path.join(output, lang + '-' + name + '.png'), animations: 'disabled' });
    const writes = () => page.evaluate(() => window.fixture.writes);
    await button(zh ? '执行设置' : 'Run settings').click();
    const view = button(zh ? '查看会话' : 'View session');
    await view.scrollIntoViewIfNeeded();
    await capture('settings');
    await view.click();
    await input.fill(draft);
    assert(await add.isEnabled());
    // Let the real watch timer fail first. Keep later reads under explicit control.
    await page.evaluate(() => { window.fixture.mode = 'timeout'; });
    await check.waitFor({ timeout: 8000 });
    await page.evaluate(() => window.fixture.stopPolling());
    assert.match(await status.innerText(), /状态待核对|Status unconfirmed/);
    await page.getByRole('alert').getByText(zh ? '查询超时' : 'Query timed out').waitFor();

    const checkBlocked = async phase => {
      await capture(phase);
      assert(await add.isDisabled());
      assert(await input.isEditable());
      await input.fill(draft + ' 2');
      assert.equal(await page.evaluate(() => window.fixture.work.drafts.sub_fixture), draft + ' 2');
      await add.click({ force: true });
      await input.press('Control+Enter');
      await input.press('Enter');
      await page.evaluate(() => window.fixture.work.send(false, 'room'));
      assert.deepEqual(await writes(), []);
      assert.equal(await input.innerText(), draft + ' 2');
      console.log(lang, phase, 'click/Control+Enter/Enter/work.send', await input.innerText(), await writes());
      await input.fill(draft);
    };
    await checkBlocked('timeout');
    for (const retry of [button(zh ? '重试' : 'Retry'), check]) {
      await page.evaluate(() => { window.fixture.mode = 'hold'; });
      await retry.click();
      await page.waitForFunction(() => !!window.fixture.release);
      await checkBlocked(retry === check ? 'check' : 'retry');
      await page.evaluate(async () => {
        const fixture = window.fixture;
        const pending = fixture.work.refresh(); // Join the outstanding read before releasing it.
        fixture.mode = 'timeout';
        fixture.release();
        delete fixture.release;
        await pending;
      });
      await check.waitFor();
      assert(await add.isDisabled());
      assert(await check.isEnabled());
      assert.equal(await input.innerText(), draft);
    }

    await page.evaluate(() => { window.fixture.mode = 'hold-detail'; });
    await check.click();
    await page.waitForFunction(() => !!window.fixture.releaseDetail);
    await checkBlocked('detail');
    await page.evaluate(async () => {
      const fixture = window.fixture;
      const pending = fixture.work.refresh();
      fixture.mode = 'ready';
      fixture.releaseDetail();
      delete fixture.releaseDetail;
      await pending;
    });
    await check.waitFor({ state: 'hidden' });
    assert(await add.isEnabled());
    assert.equal(await input.innerText(), draft);
    assert.deepEqual(await writes(), []);
    await capture('running');
    await add.click();
    await page.waitForFunction(() => !document.querySelector('#work-message').innerText.trim());
    assert.deepEqual(await writes(), [['POST', '/api/subagent/tasks/sub_fixture/steer', { message: draft }]]);
    await input.fill(draft);
    await page.evaluate(async () => {
      window.fixture.mode = 'timeout';
      await window.fixture.work.refresh();
      window.fixture.task.status = 'done';
      window.fixture.mode = 'ready';
    });
    await check.click();
    await send.waitFor();
    await page.getByText(zh ? '本轮已结束。发送草稿将开始新一轮对话。' : 'This run has ended. Send your draft to start a new turn.').waitFor();
    assert.equal(await add.count(), 0);
    assert(await send.isEnabled());
    assert.equal(await input.innerText(), draft);
    assert.equal((await writes()).length, 1);
    await capture('done');
    await input.press('Enter');
    await page.waitForFunction(() => window.fixture.writes.length === 2);
    assert.deepEqual((await writes())[1], ['POST', '/api/subagent/tasks/sub_fixture/messages', { message: draft }]);

    // A retry selected before an outage must stay blocked until both reads complete.
    await page.waitForFunction(() => !window.fixture.work.sending);
    await page.evaluate(async () => {
      const f = window.fixture;
      f.task.status = 'failed';
      f.rejectRetry = true;
      await f.work.refresh();
    });
    await input.fill(draft);
    await button(zh ? '重试这次运行' : 'Retry this run').click();
    await page.waitForFunction(() => !window.fixture.work.sending);
    assert.match(await page.evaluate(() => window.fixture.error), /429/);
    const dialog = page.getByRole('dialog');
    const retry = dialog.getByRole('radio', { name: zh ? '重试这项任务' : 'Retry this task' });
    const ok = dialog.getByRole('button', { name: zh ? '确定' : 'OK', exact: true });
    await retry.click();
    assert.match(await dialog.innerText(), /429/);
    assert(await ok.isEnabled());
    const retryRequest = ['POST', '/api/subagent/tasks/sub_fixture/retry', {}];
    assert.deepEqual((await writes()).slice(2), [retryRequest]);
    await page.evaluate(async () => {
      const f = window.fixture;
      f.rejectRetry = false;
      f.mode = 'timeout';
      await f.work.refresh();
    });
    for (const phase of ['timeout', 'list', 'detail']) {
      if (phase === 'list') {
        await page.evaluate(() => { window.fixture.mode = 'hold'; });
        const recheck = dialog.getByRole('button', { name: zh ? '重新核对' : 'Check again' });
        await recheck.click();
        await page.waitForFunction(() => !!window.fixture.release);
        assert(await recheck.isDisabled());
      } else if (phase === 'detail') {
        await page.evaluate(() => {
          window.fixture.mode = 'hold-detail';
          window.fixture.release();
        });
        await page.waitForFunction(() => !!window.fixture.releaseDetail);
      }
      const retryDisabled = await retry.isDisabled();
      const confirmDisabled = await ok.isDisabled();
      await capture('dialog-' + phase);
      await ok.click({ force: true });
      const requests = (await writes()).slice(2);
      const retained = await input.innerText();
      console.log(lang, 'dialog', phase, { retryDisabled, confirmDisabled, requests, retained });
      assert.deepEqual(requests, [retryRequest]);
      assert(retryDisabled && confirmDisabled);
      assert.equal(retained, draft);
    }
    await page.evaluate(async () => {
      const f = window.fixture;
      f.mode = 'ready';
      const pending = f.work.refresh();
      f.releaseDetail();
      await pending;
    });
    assert(await retry.isEnabled());
    assert.deepEqual((await writes()).slice(2), [retryRequest]);
    await ok.click();
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual((await writes()).slice(2), [retryRequest, retryRequest]);
    assert.equal(await input.innerText(), draft);

    // A native thread reuses its task ID. Advancing the transcript cannot retarget this draft.
    await page.evaluate(async () => {
      const { work, snapshot, native } = window.fixture;
      snapshot.tasks.push(native);
      snapshot.importedTaskIds = [native.id];
      snapshot.agents = [
        { id: 'internal', name: 'Pi', available: true },
        { id: 'codex', name: 'Codex', available: true, capabilities: { steer: true } },
      ];
      await work.refresh();
      work.select(native.id);
    });
    await page.locator('[data-turn-id="agent_codex_fixture:old"]').waitFor();
    await input.fill(draft);
    assert(await add.isEnabled());
    await page.evaluate(async () => {
      const { work, native } = window.fixture;
      window.fixture.staleTurn = { ...native };
      native.activeTurnId = native.latestTurnId = native.id + ':new';
      native.brief = document.documentElement.lang === 'zh' ? '修订导出记录' : 'Revise export records';
      await work.refresh();
    });
    await check.waitFor();
    assert(await add.isDisabled());
    await input.press('Enter');
    assert.equal(await input.innerText(), draft);
    assert.equal((await writes()).length, 4);
    await capture('stale-turn');
    await page.evaluate(() => { delete window.fixture.staleTurn; });
    await check.click();
    await page.locator('[data-turn-id="agent_codex_fixture:new"]').waitFor();
    const confirm = button(zh ? '确认当前轮次' : 'Confirm current turn');
    await confirm.waitFor();
    assert(await add.isDisabled());
    await add.click({ force: true });
    await input.press('Control+Enter');
    await input.press('Enter');
    assert.equal(await input.innerText(), draft);
    assert.equal((await writes()).length, 4);
    await capture('turn-changed');
    console.log(lang, 'old → new, disabled, click/Control+Enter/Enter, steer POST count 0, draft', draft);
    await confirm.click();
    assert(await add.isEnabled());
    assert.equal((await writes()).length, 4);
    assert.equal(await input.innerText(), draft);
    await input.press('Enter');
    await page.waitForFunction(() => !document.querySelector('#work-message').innerText.trim());
    assert.deepEqual((await writes()).slice(4), [
      ['POST', '/api/subagent/tasks/agent_codex_fixture/steer', {
        message: draft, expected_turn_id: 'agent_codex_fixture:new',
      }],
    ]);
    assert.deepEqual(errors, []);
    console.log(lang, 'PASS', await writes());
    await page.close();
  }
} finally {
  await browser.close();
}
