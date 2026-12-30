import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as wait } from 'node:timers/promises';

// Explicit opt-in. Both agents use local accounts. Only the operator may allow a tool.
export async function runLiveParallel({ page, app, output, errors, callWork }) {
  const tag = randomUUID().slice(0, 8);
  const start = Date.now();
  const log = (...args) => console.log(Math.round((Date.now() - start) / 100) / 10, ...args);
  const shot = (name) =>
    page.screenshot({
      path: path.join(output, 'parallel-' + tag + '-' + name + '.png'),
      animations: 'disabled',
    });
  await page.setViewportSize({ width: 1380, height: 900 });
  await page.locator('#toggle-split-chat').waitFor();
  if ((await page.locator('#toggle-split-chat').getAttribute('aria-expanded')) === 'true')
    await page.locator('#toggle-split-chat').click();
  const parent = await callWork('create', { title: '展览通知 ' + tag });
  const jobs = [];
  for (const [executor, option, time] of [
    ['codex', '上午场', '09:00'],
    ['agv', '下午场', '14:00'],
  ]) {
    const name = executor + '-' + tag;
    const file = name + '.txt';
    const description = [
      '先用原生提问工具（ask_question 或 request_user_input）向用户提问「' +
        name +
        ' 选哪个时段？」。',
      '恰好提供两个单选项「上午场」和「下午场」，对应 09:00 和 14:00。必须等待用户回答，不要自行选择。',
      (executor === 'agv'
        ? '收到选择后，请使用原生终端工具执行一条 printf 命令（只允许 printf 和重定向）在本轮交付目录新建 '
        : '收到选择后，用内置文件编辑工具（不要使用命令行）在本轮交付目录新建 ') +
        file +
        '，写入一行「' +
        name +
        ' 场次 时间」，场次和时间用用户选择的实际值替换。',
      '只写这个文件。不要联网、不要读取其他文件。需要权限请通过原生工具请求本次授权。最后列出该文件的 Markdown 绝对路径链接。',
    ].join('');
    const item = await callWork('create', {
      title: name,
      description,
      executor,
      parentId: parent.id,
    });
    jobs.push({ item, executor, option, time, file });
  }
  const key = { item_id: parent.id, request_id: tag };
  const args = { ...key, runs: jobs.map(({ item, executor }) => ({ item_id: item.id, executor })) };
  const group = () => callWork('read-run-group', key);
  const show = async (id) => {
    await page.evaluate(async (id) => {
      const w = window.workApp.work;
      await w.refresh();
      w.select(id);
    }, id);
  };
  const read = () =>
    app.evaluate(
      async (_, ids) => {
        const w = globalThis.liveWork;
        const data = await w.state.items.readAfterWrites('fixture-being');
        return ids.map((id) => {
          const i = data.items.find((row) => row.id === id);
          const blocker = data.blockers?.find((row) => row.itemId === id);
          return {
            stage: i.stage,
            run: i.activeRun?.taskId,
            runs: i.runIds,
            check: i.activeRun?.check?.kind,
            directory: i.activeRun?.deliveryDirectory,
            question: i.questions?.find((q) => q.status === 'open'),
            reason: blocker?.reason?.slice(0, 200) || i.launches?.at(-1)?.error,
            latest: i.executions?.at(-1),
            accepted: i.acceptedResultId,
          };
        });
      },
      jobs.map((j) => j.item.id),
    );
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  let prev,
    count = 0;
  try {
    log('dispatch', tag);
    await callWork('run-parallel', args);
    await show(parent.id);
    let paired = false;
    while (Date.now() - start < 300000) {
      const state = await read();
      const summary = JSON.stringify(
        state.map((s) => [
          s.stage,
          s.run,
          s.check,
          s.question?.prompt,
          s.reason,
          s.latest?.status,
          s.latest?.deliveryError,
        ]),
      );
      if (summary !== prev) {
        log(summary);
        prev = summary;
      }
      const approval = await app.evaluate(() => globalThis.liveApproval());
      if (approval) {
        const index = state.findIndex((s) => s.run === approval.taskId);
        assert(index >= 0, 'Unrelated approval');
        const job = jobs[index];
        assert.equal(approval.taskTitle, job.item.title);
        assert(job.turn && approval.turnId === job.turn, 'Approval outside the original turn');
        const dialog = page.getByRole('dialog', { name: approval.message, exact: true });
        await dialog.getByText(job.item.title, { exact: false }).first().waitFor();
        await shot('approval-' + ++count);
        log(
          'review',
          jobs[index].file,
          state[index].directory,
          approval.taskTitle,
          approval.detail,
        );
        const answer = await prompt.question(
          'Allow only the expected test write? Enter the file name to confirm. ',
        );
        assert.equal((await app.evaluate(() => globalThis.liveApproval()))?.id, approval.id);
        const allow = answer === jobs[index].file;
        await dialog.getByRole('button', { name: allow ? /^允许这一次$/ : /^拒绝$/ }).click();
        assert(allow, 'Operator declined the tool');
        jobs[index].approved = true;
        continue;
      }
      if (!paired) {
        if (state.some((s) => s.reason || s.stage === 'review'))
          throw Error('Missing native question');
        if (!state.every((s) => s.question?.resume?.native)) {
          await wait(400);
          continue;
        }
        const waiting = await group();
        assert.equal(waiting.status, 'running');
        assert.equal(waiting.attention, true);
        assert.deepEqual(
          waiting.runs.map((r) => r.run_id),
          state.map((s) => s.run),
        );
        log('both waiting, replaying dispatch', tag);
        await show(parent.id);
        await page.locator('[data-work-subtasks] [data-signal="question"]').nth(1).waitFor();
        await shot('both-waiting');
        await callWork('run-parallel', args);
        paired = true;
      }
      const pending = state.findIndex((s, i) => !jobs[i].answered && s.question);
      if (pending >= 0) {
        const job = jobs[pending],
          s = state[pending];
        const q = s.question;
        job.turn = q.resume.native.turnId;
        job.directory = s.directory;
        assert.equal(q.resume.taskId, s.run);
        log('question', job.executor, q.options, job.turn);
        assert(q.prompt.includes(job.item.title));
        await show(job.item.id);
        const choice = page
          .getByRole('button', { name: new RegExp(job.option) })
          .filter({ visible: true });
        await choice.first().waitFor();
        const modal = page.getByRole('dialog').filter({ has: choice });
        const scope = (await modal.isVisible())
          ? modal
          : page.getByRole('region', { name: '任务详情', exact: true });
        await scope.getByRole('button', { name: new RegExp(job.option) }).click();
        await shot('question-' + job.executor);
        const [response] = await Promise.all([
          page.waitForResponse(
            (r) =>
              r.url().endsWith('/work/items/' + job.item.id + '/questions') &&
              r.request().method() === 'POST',
            { timeout: 60000 },
          ),
          scope.getByRole('button', { name: /^(答复并继续|提交答复)$/ }).click(),
        ]);
        log('answer', job.executor, response.status());
        assert(response.ok(), await response.text());
        job.answered = s.run;
        continue;
      }
      if (state.every((s) => s.stage === 'review')) break;
      if (state.some((s) => s.reason || s.stage === 'delivery_failed')) throw Error('Task stopped');
      await wait(400);
    }
    const finished = await group();
    log('group', finished.status);
    assert.equal(finished.status, 'done');
    const delivered = await read();
    for (const [i, job] of jobs.entries()) {
      const s = delivered[i];
      assert.deepEqual(s.runs, [job.answered]);
      assert.equal(s.stage, 'review');
      assert.equal(s.latest.resultId, finished.runs[i].result_id);
      assert.equal(s.latest.resultId, job.turn);
      assert.equal(s.latest.deliveryVersion, 1);
      assert.equal(s.latest.files.length, 1);
      const [file] = s.latest.files;
      assert.equal(file.source, path.join(job.directory, job.file));
      const text = await readFile(file.path, 'utf8');
      assert(text.includes(job.item.title) && text.includes(job.option) && text.includes(job.time));
      assert(!text.includes(jobs[1 - i].option));
      await show(job.item.id);
      const accept = page
        .locator('[data-task-content="results"]')
        .getByRole('button', { name: /^验收 v1/ });
      await accept.waitFor();
      await shot('review-' + job.executor);
      await accept.click();
      await page.waitForFunction(
        (id) => window.workApp.work.snapshot.items.find((i) => i.id === id)?.stage === 'done',
        job.item.id,
      );
      assert.equal((await read())[i].accepted, s.latest.resultId);
      log(
        'accepted',
        job.executor,
        s.latest.resultId,
        job.approved ? 'approved' : 'no tool request',
      );
    }
    assert(count > 0, 'No real approval');
    assert.deepEqual(errors, []);
    log('PASS', tag);
  } catch (error) {
    await shot('failed').catch(() => {});
    log('group state', JSON.stringify(await group()).slice(0, 1300));
    log(
      'UI',
      await page
        .locator('dialog[open],[role="alert"]')
        .allTextContents()
        .then((a) => a.join(' ').slice(0, 480)),
      errors,
    );
    throw error;
  } finally {
    prompt.close();
  }
}
