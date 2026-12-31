import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export async function runReviewDrafts({ page, root, projectDirectory, tasks, details, received, taskInstructions, output }) {
  await page.waitForFunction(() => window.workApp?.work.snapshot?.items);
  const request = (resource, body, api = 'work') => page.evaluate(
    ([resource, body, api]) => window.workApp.work.workRequest(resource, body ? 'POST' : 'GET', body, api),
    [resource, body, api],
  );
  const project = await request('projects', { directory: projectDirectory }, 'subagent');
  const create = title => request('items', {
    title, projectId: project.id, executor: 'internal', acceptanceCriteria: ['核对地点', '核对时间'],
  });
  const item = await create('集合通知');
  const base = 'items/' + item.id;
  const deliver = async (id, receipt, version) => {
    const task = tasks.find(row => row.id === receipt.task_id);
    Object.assign(task, { status: 'done', endedAt: Date.now() });
    details[task.id].steps.push({ kind: 'message', at: task.endedAt, output: '明早九点在南厅集合。' });
    await page.waitForFunction(([id, version]) => window.workApp.work.snapshot.items.some(row =>
      row.id === id && row.stage === 'review' && row.executions.at(-1)?.deliveryVersion === version),
    [id, version]);
  };
  const launch = id => request('items/' + id + '/runs', { scene_id: 'scene-main' });
  const first = await launch(item.id);
  await deliver(item.id, first, 1);
  const other = await create('另一场活动');
  const second = await launch(other.id);
  await deliver(other.id, second, 1);
  const select = id => page.evaluate(id => window.workApp.work.openTask(id), id);
  await select(item.id);

  const hash = createHash('sha256').update('fixture-being').digest('hex');
  const ledger = async () => {
    const data = JSON.parse(await readFile(path.join(root, 'work-projects/items', hash + '.json'), 'utf8'));
    return data.items.find(row => row.id === item.id).executions.at(-1).reviews ?? [];
  };
  const posts = [];
  page.on('request', req => {
    if (req.method() === 'POST' && req.url().endsWith('/criteria')) posts.push(req.postDataJSON());
  });
  const checks = page.getByRole('region', { name: '分项验收', exact: true });
  const row = name => checks.getByRole('listitem').filter({ hasText: name });
  const place = row('核对地点');
  const time = row('核对时间');
  const toggle = row => row.locator('button[aria-expanded]').click();
  const verdict = checks.getByLabel('核对结论');
  const evidence = checks.getByLabel('核对依据');
  const save = checks.getByRole('button', { name: '保存结论' });
  const inspect = async (step, target, choice, text) => {
    await target.locator('form').waitFor();
    const fields = [await verdict.inputValue(), await evidence.inputValue(), await save.isEnabled()];
    console.log(step, JSON.stringify({ fields, posts: posts.length, reviews: await ledger() }));
    await checks.screenshot({ path: path.join(output, 'review-draft-' + step + '.png'), animations: 'disabled' });
    assert.deepEqual(fields, [choice, text, !!text.trim()]);
  };

  await place.waitFor();
  assert.equal(await checks.getByRole('button', { name: '记录结论' }).count(), 2);
  const feedback = '更新 product_list.csv，集合改到北厅';
  await toggle(place);
  await verdict.selectOption('fail');
  await evidence.fill(feedback);
  await inspect('01-place', place, 'fail', feedback);
  await toggle(time);
  await inspect('02-time', time, 'unverified', '');
  await toggle(place);
  assert.deepEqual(posts, []);
  assert.deepEqual(await ledger(), []);
  await inspect('03-return', place, 'fail', feedback);

  await select(other.id);
  await page.locator('[data-delivery-result="' + second.task_id + '"]').waitFor();
  assert.equal(await checks.locator('form').count(), 0);
  await toggle(place);
  assert.equal(await evidence.inputValue(), '');
  assert.equal(await verdict.inputValue(), 'unverified');
  await select(item.id);
  await inspect('04-task-return', place, 'fail', feedback);

  const timing = '  九点集合\n提前十分钟入场。  ';
  await toggle(time);
  await verdict.selectOption('pass');
  await evidence.fill(timing);
  assert.equal(await evidence.inputValue(), timing, 'Multiline input before collapsing the criterion');
  await toggle(time);
  assert.equal(await checks.locator('form').count(), 0);
  await toggle(time);
  await inspect('05-reopen', time, 'pass', timing);
  await toggle(place);
  assert.deepEqual(posts, []);
  assert.deepEqual(await ledger(), []);

  // Send one stale plan version to exercise the actual rejection and retry path.
  await page.evaluate(() => {
    const work = window.workApp.work;
    const request = work.workRequest;
    work.workRequest = (path, method, body, ...rest) => {
      if (path.endsWith('/criteria')) {
        work.workRequest = request;
        body = { ...body, planVersion: 0 };
      }
      return request(path, method, body, ...rest);
    };
  });
  const submit = async status => {
    const response = page.waitForResponse(r => r.url().endsWith('/' + base + '/criteria') && r.request().method() === 'POST');
    await save.click();
    const reply = await response;
    console.log('POST /criteria', reply.status(), reply.request().postDataJSON());
    assert.equal(reply.status(), status);
  };
  await submit(409);
  await checks.getByRole('alert').waitFor();
  await inspect('06-rejected', place, 'fail', feedback);
  assert.deepEqual(await ledger(), []);
  await toggle(time);
  await inspect('07-other-draft', time, 'pass', timing);
  assert.equal(await checks.getByRole('alert').count(), 0);
  await toggle(place);
  assert.equal(await evidence.inputValue(), feedback);

  // The server trims only on save. Reopening must read that record, not the padded draft.
  const padded = '  ' + feedback + '  ';
  await evidence.fill(padded);
  await submit(200);
  await checks.locator('form').waitFor({ state: 'detached' });
  const saved = { index: 0, verdict: 'fail', evidence: feedback };
  assert.equal(posts.length, 2);
  assert.deepEqual(posts[1], { ...saved, evidence: padded, resultId: first.task_id, planVersion: 1 });
  assert.deepEqual(await ledger(), [saved]);
  assert.deepEqual((await request(base)).executions.at(-1).reviews, [saved]);
  await time.getByRole('button', { name: '记录结论' }).waitFor();
  await toggle(time);
  await inspect('08-after-save', time, 'pass', timing);
  await toggle(place);
  await inspect('09-readback', place, 'fail', feedback);
  await verdict.selectOption('pass');
  await evidence.fill('临时修改');
  await checks.getByRole('button', { name: '取消', exact: true }).click();
  await toggle(place);
  await inspect('10-cancel', place, 'fail', feedback);
  await toggle(time);
  await inspect('11-after-cancel', time, 'pass', timing);
  assert.deepEqual(await ledger(), [saved]);
  assert.equal(posts.length, 2);

  // Leave an unsaved rejection on the other criterion while requesting changes.
  await verdict.selectOption('fail');
  await toggle(time);
  const rework = checks.getByRole('button', { name: '起草返工意见（1 项）', exact: true });
  const back = page.getByRole('button', { name: '返回任务详情', exact: true });
  const composer = page.locator('#work-message');
  const messages = () => received.filter(row => row.method === 'POST' && row.path.endsWith('/messages'));
  const edit = async (from, to) => {
    await composer.focus();
    await composer.locator('li').evaluate((el, from) => {
      const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).lastChild();
      if (!node.data.endsWith(from)) throw new Error('Missing location ' + from);
      document.getSelection().setBaseAndExtent(node, node.length - from.length, node, node.length);
    }, from);
    await page.keyboard.insertText(to);
    await page.waitForFunction(([id, text]) => window.workApp.work.drafts[id].includes(text), [first.task_id, to]);
  };
  const count = text => [feedback, '集合改到东厅', '核对时间', '提前十分钟入场'].map(value => text.split(value).length - 1);
  await rework.click();
  const initial = await composer.innerText();
  assert.deepEqual(count(initial), [1, 0, 0, 0]);
  await edit('北厅', '东厅');
  await edit('东厅', '北厅');
  await back.click();
  await toggle(time);
  await inspect('11b-rework-return', time, 'fail', timing);
  await toggle(time);
  await rework.click();
  const restored = await composer.innerText();
  assert.equal(restored, initial);
  await edit('北厅', '东厅');
  await back.click();
  await rework.click();
  const visible = await composer.innerText();
  assert.deepEqual(count(visible), [1, 1, 0, 0]);
  await composer.screenshot({ path: path.join(output, 'review-draft-11c-rework.png'), animations: 'disabled' });
  assert.deepEqual(await ledger(), [saved]);
  assert.equal(posts.length, 2);
  assert.equal(messages().length, 0);
  const route = '/api/subagent/tasks/' + first.task_id + '/messages';
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith(route) && r.request().method() === 'POST'),
    page.getByRole('button', { name: '发送', exact: true }).click(),
  ]);
  assert.equal(response.status(), 200);
  const next = await response.json();
  assert.deepEqual(messages().map(row => row.path), [route]);
  const sent = response.request().postDataJSON().message;
  const fullMessage = JSON.parse(messages()[0].body).message;
  const delivered = taskInstructions(fullMessage);
  console.log('review-rework', JSON.stringify({
    initial, restored, visible, sent, delivered, route,
    status: response.status(), messages: messages().length, receivedCounts: count(delivered),
  }));
  assert.equal(delivered, sent);
  assert.deepEqual(count(delivered), [1, 1, 0, 0]);
  assert.equal(tasks.find(row => row.id === next.task_id).brief, fullMessage);

  // A new delivery can still use the original plan and criterion indices.
  await deliver(item.id, next, 2);
  await select(item.id);
  await page.locator('[data-delivery-result="' + next.task_id + '"]').waitFor();
  assert.equal(await checks.locator('form').count(), 0);
  await toggle(time);
  await inspect('12-v2', time, 'unverified', '');
  const versions = (await request(base)).executions;
  assert.deepEqual(versions.map(run => run.planVersion), [1, 1]);
  assert.deepEqual(versions.map(run => run.reviews ?? []), [[saved], []]);
  assert.equal(posts.length, 2);

  // Pause the save after its real refresh. Reopen the task and edit before cleanup runs.
  await page.evaluate(() => {
    const work = window.workApp.work;
    const refresh = work.refresh;
    work.refresh = async options => {
      if (!options?.changed) return refresh(options);
      work.refresh = refresh;
      await refresh(options);
      await new Promise(resolve => { window.finishReview = resolve; });
    };
  });
  await verdict.selectOption('pass');
  await evidence.fill('九点');
  await submit(200);
  await page.waitForFunction(() => window.finishReview !== undefined);
  await select(other.id);
  await page.locator('[data-delivery-result="' + second.task_id + '"]').waitFor();
  await select(item.id);
  await time.locator('form').waitFor();
  await evidence.fill('改成十点');
  await toggle(place);
  await page.evaluate(() => window.finishReview());
  await inspect('13-late-save', place, 'unverified', '');
  await toggle(time);
  await inspect('14-new-edit', time, 'pass', '改成十点');
  assert.deepEqual(await ledger(), [{ index: 1, verdict: 'pass', evidence: '九点' }]);

  await page.evaluate(async () => {
    const work = window.workApp.work;
    const endpoint = work.endpoint;
    work.configure('other-being');
    work.configure(endpoint);
    await work.refresh();
  });
  await select(item.id);
  await time.waitFor();
  assert.equal(await checks.locator('form').count(), 0);
  await toggle(time);
  await inspect('15-reset', time, 'pass', '九点');
  assert.equal(posts.length, 3);
  assert.deepEqual(messages().map(row => row.path), [route]);
  console.log('PASS 分项验收草稿切换、跨任务恢复、失败重试、保存回读、取消、交付隔离、迟到清理与 Being 切换');
}
