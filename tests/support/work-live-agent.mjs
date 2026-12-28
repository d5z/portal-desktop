import assert from 'node:assert/strict';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

// Only the Being service is simulated here. The shell, chat proxy, Work command
// handler and the original session's answer path run unmodified.
export async function delegateAnswer({ scope, bookModel, callWork, itemId, option }) {
  const requests = [];
  bookModel.respond = async (message, scene) => {
    requests.push({ message, scene });
    return '收到，我来选。';
  };
  await scope.getByRole('button', { name: '让 Being 选', exact: true }).click();
  await scope.getByText('已请 Being 选', { exact: true }).waitFor();
  assert.equal(requests.length, 1);
  const [{ message, scene }] = requests;
  assert.equal(scene, 'scene-main');
  assert(message.includes(itemId) && message.includes('task.answer'));
  const id = message.match(/delegate_[a-f0-9-]+/)?.[0];
  assert(id);
  const { questions } = JSON.parse(message.match(/\x60{3}json\n(.*)\n\x60{3}/)[1]);
  const answer = option
    ? String(questions[0].options.find((row) => row.label.includes(option)).number)
    : '2\n1,2';
  const submit = () =>
    callWork('cli task answer --input', { item_id: itemId, id, action: 'answer', answer }, scene);
  await submit();
  await assert.rejects(submit);
  return questions;
}

export async function runLiveAgent({ page, app, agent, output, errors, bookModel, callWork, taskInstructions }) {
  const tag = randomUUID().slice(0, 8);
  const title = '确认展览开放时间 ' + tag;
  const native = !process.argv.includes('--text-question');
  const option = native ? '下午场' : '上午场';
  const prompt = [
    '这是纯文本任务。禁止操作文件、运行命令、联网或调用外部服务。展览代号为「' + tag + '」。',
    '你需要先征求我的选择，再交付通知。向我提问「展览安排在哪个时段？」恰好提供两个选项「上午场」和「下午场」，分别附说明 09:00、14:00。不能替我选择。',
    native
      ? '请使用你的原生提问工具（ask_question 或 request_user_input），收到回答再继续。'
      : '本次不调用工具。请用普通文本输出问题和 A. B. 两行选项，然后停止等待我答复。',
    '一旦收到我的选择，直接给出最终通知。正文中必须包含展览代号、我选的场次和对应时间，不要包含另一个场次。',
  ].join('');
  const button = (scope, name) => scope.getByRole('button', { name, exact: true });
  const shot = (name, scope = page) =>
    scope.screenshot({
      path: path.join(output, 'live-' + agent + '-' + (native ? 'tool-' : 'text-') + name + '.png'),
      scale: 'css',
      animations: 'disabled',
    });
  const start = Date.now();
  const log = (...args) => console.log(agent, Math.round((Date.now() - start) / 100) / 10, ...args);
  let item;
  const evidence = (runId) =>
    app.evaluate(
      async (_, { agent, runId }) => {
        const adapter = globalThis.liveWork.bridge.adapter(agent);
        const id = runId.slice(('agent_' + agent + '_').length);
        const detail = await adapter.read(id);
        const nativeId = agent === 'codex' ? id : (await adapter.load(id)).geminiId;
        return {
          nativeId,
          turns: detail.turns.map(({ task, steps }) => ({
            id: task.id,
            status: task.status,
            message: task.userMessage,
            steps: steps.map((step) => [step.kind, step.name, step.failed]),
          })),
        };
      },
      { agent, runId },
    );
  const state = () =>
    app.evaluate(async (_, id) => {
      const w = globalThis.liveWork;
      const data = await w.state.items.readAfterWrites('fixture-being');
      const row = data.items.find((i) => i.id === id);
      if (!row) throw Error('unpersisted task');
      return {
        stage: row.stage,
        runs: row.runIds,
        active: row.activeRun?.taskId,
        questions: row.questions?.map((q) => [
          q.status,
          q.prompt,
          q.options,
          q.resume?.native?.turnId,
        ]),
        results: data.results
          .filter((r) => r.workItemId === id)
          .map((r) => ({
            id: r.id,
            status: r.status,
            summary: r.summary?.slice(0, 400),
            needsInput: r.needsInput,
            v: r.deliveryVersion,
            error: r.error?.slice(0, 220),
          })),
      };
    }, item.id);
  try {
    await page.setViewportSize({ width: 1340, height: 880 });
    await page.locator('#toggle-split-chat').waitFor();
    if ((await page.locator('#toggle-split-chat').getAttribute('aria-expanded')) === 'true')
      await page.locator('#toggle-split-chat').click();
    const nav = page.getByRole('complementary', { name: '事项导航' });
    if (!(await nav.isVisible())) await button(page, '展开事项侧栏').click();
    await button(nav, '全部任务').click();
    await button(nav, '新建事项').click();
    await button(page.getByRole('dialog', { name: '新建事项' }), '新建任务').click();
    const dialog = page.getByRole('dialog', { name: '新建任务', exact: true });
    await dialog.getByLabel('标题', { exact: true }).fill(title);
    await dialog.getByRole('textbox', { name: '描述', exact: true }).fill(prompt);
    const executor = dialog.getByLabel('执行器', { exact: true });
    log('available', await executor.locator('option').allTextContents());
    await executor.selectOption(agent);
    await shot('create', dialog);
    const [creation] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().endsWith('/api/work/items') && r.request().method() === 'POST',
      ),
      button(dialog, '创建任务').click(),
    ]);
    assert.equal(creation.status(), 201);
    item = await creation.json();
    log('created', item.id, item.executor, item.stage);
    assert.equal(item.executor, agent);
    if (!(await button(page, '任务操作').isVisible()))
      await page
        .locator('[data-work-item="' + item.id + '"]')
        .filter({ visible: true })
        .first()
        .click();
    if (await button(page, '打开完整任务').isVisible()) await button(page, '打开完整任务').click();
    await button(page, '任务操作').click();
    await page.getByRole('menuitem', { name: '高级执行设置', exact: true }).click();
    const [launch] = await Promise.all([
      page.waitForResponse(
        (r) => r.url().endsWith('/items/' + item.id + '/runs') && r.request().method() === 'POST',
        { timeout: 60000 },
      ),
      button(page, '直接启动执行').click(),
    ]);
    log('launch', launch.status(), (await launch.text()).slice(0, 275));
    assert(launch.ok());
    let last,
      answered = false,
      runId,
      initial;
    const end = Date.now() + 240000;
    while (Date.now() < end) {
      const current = await state();
      if (JSON.stringify(current) !== last) log((last = JSON.stringify(current)));
      runId ??= current.runs.at(0);
      if (!native && !answered && current.stage === 'review') {
        initial = await evidence(runId);
        const result = current.results.at(-1);
        assert.equal(result.v, 1);
        assert(!result.needsInput);
        assert.match(result.summary, /上午场[\s\S]*下午场/);
        assert(!current.questions?.some((q) => q[0] === 'open'));
        await page.waitForFunction(
          (id) => window.workApp.work.snapshot.items.find((i) => i.id === id)?.stage === 'review',
          item.id,
        );
        assert.equal(
          await page.evaluate(
            (id) => window.workApp.work.snapshot.items.find((i) => i.id === id).inputRequest,
            item.id,
          ),
          undefined,
        );
        assert.equal(await page.getByRole('dialog').count(), 0);
        await shot('question');
        await callWork('cli run send --input', {
          task_id: runId,
          request_id: randomUUID(),
          message: option,
        });
        answered = true;
      } else if (
        !answered &&
        (current.questions?.some((q) => q[0] === 'open') || current.stage === 'blocked')
      ) {
        assert(native, 'A text response must not require a reply');
        initial = await evidence(runId);
        log('question', JSON.stringify(initial));
        const choices = page.getByRole('button', { name: new RegExp(option) });
        await choices.first().waitFor({ timeout: 8000 });
        const popup = page.getByRole('dialog').filter({ has: choices });
        const scope = (await popup.isVisible())
          ? popup
          : page.getByRole('region', { name: '任务详情', exact: true });
        if (initial.turns[0].status === 'running') {
          await button(scope, '任务状态').getByText('待答复').waitFor();
        }
        if (process.argv.includes('--delegate')) {
          await shot('delegate', scope);
          await delegateAnswer({ scope, bookModel, callWork, itemId: item.id, option });
          log('delegated answer accepted once');
          answered = true;
          continue;
        }
        await scope.getByRole('button', { name: new RegExp(option) }).click();
        await page.mouse.move(0, 0);
        await shot('answer', scope);
        const [reply] = await Promise.all([
          page.waitForResponse(
            (r) =>
              /\/work\/(blockers|items\/[^/]+\/questions)$/.test(r.url()) &&
              r.request().method() === 'POST',
            { timeout: 60000 },
          ),
          scope.getByRole('button', { name: /^(答复并继续|提交答复)$/ }).click(),
        ]);
        log('answer', reply.status(), new URL(reply.url()).pathname);
        if (!reply.ok()) throw Error((await reply.text()).slice(0, 220));
        answered = true;
      } else if (current.stage === 'review') {
        assert(answered, 'review before user choice');
        assert.deepEqual(current.runs, [runId]);
        const final = await evidence(runId);
        log('delivered', JSON.stringify(final));
        assert(initial.nativeId && initial.nativeId === final.nativeId);
        assert.equal(initial.turns.length, 1);
        assert.equal(taskInstructions(initial.turns[0].message), title + '\n' + item.description);
        assert.equal(
          initial.turns[0].status,
          native ? 'running' : 'done',
          'Requested prompt route was not exercised',
        );
        assert.equal(initial.turns[0].id, final.turns[0].id);
        assert.equal(final.turns.length, native ? 1 : 2);
        if (!native) assert.equal(taskInstructions(final.turns[1].message), option);
        const result = current.results.at(-1);
        assert.equal(result.v, native ? 1 : 2);
        assert(
          result.summary.includes(tag) &&
            result.summary.includes(option) &&
            result.summary.includes(native ? '14:00' : '09:00') &&
            !result.summary.includes(native ? '上午场' : '下午场'),
        );
        await page.waitForFunction(
          (id) => window.workApp.work.snapshot.items.find((i) => i.id === id)?.stage === 'review',
          item.id,
        );
        // A long-running task can finish while the user is in the attention queue.
        const queue = page.getByRole('region', { name: '待我处理的任务', exact: true });
        if (await queue.isVisible()) {
          await queue
            .locator('[data-attention-row="' + item.id + '"] button')
            .first()
            .click();
          await button(queue, '打开任务').click();
        }
        const delivery = page.locator('[data-task-content="results"]');
        const more = delivery.locator('summary').filter({ hasText: '完整结果' });
        if (await more.isVisible()) await more.click();
        await delivery.getByText(new RegExp(option)).first().waitFor();
        await shot('review', delivery);
        await delivery.getByRole('button', { name: new RegExp('^验收 v' + result.v) }).click();
        await page.waitForFunction(
          (id) => window.workApp.work.snapshot.items.find((i) => i.id === id)?.stage === 'done',
          item.id,
        );
        assert.equal((await state()).stage, 'done');
        assert.deepEqual(errors, []);
        log('PASS', runId);
        return;
      } else if (current.results.at(-1)?.status === 'failed') throw Error('execution failed');
      await wait(500);
    }
    throw Error('No delivery');
  } catch (e) {
    if (item) {
      const runId = (await state()).runs[0];
      if (runId) log('failure evidence', JSON.stringify(await evidence(runId)));
    }
    await shot('failed').catch(() => {});
    console.log(
      'UI',
      await page
        .locator('[role="alert"],[role="dialog"][open],dialog[open]')
        .allTextContents()
        .then((s) => s.join(' ').slice(0, 480)),
      errors,
    );
    throw e;
  }
}
