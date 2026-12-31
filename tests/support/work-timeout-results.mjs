import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function runTimeoutResults({ page, projectDirectory, tasks, details, output }) {
  const folder = process.env.PB_DIR;
  const directory = folder ? path.join(folder, 'electron', 'after') : output;
  await mkdir(directory, { recursive: true });
  const sample = (name, body) => folder
    ? readFile(path.join(folder, 'samples', name + '.pptx'))
    : Buffer.from('# ' + body + '\n\n---\n\n结束');
  const original = await sample('original', '读书会\n\n---\n\n活动安排');
  const partial = await sample('cover-only', '春季读书会活动安排\n\n---\n\n活动安排');
  const complete = await sample('complete', '春季读书会活动安排\n\n---\n\n当天流程');
  const ext = folder ? '.pptx' : '.md';
  const source = path.join(projectDirectory, '原件' + ext);
  await writeFile(source, original);
  await page.setViewportSize({ width: 1380, height: 940 });
  const capture = key => page.screenshot({ path: path.join(directory, 'timeout-' + key + '.png'), animations: 'disabled' });
  const request = (resource, body, api = 'work') => page.evaluate(
    ([resource, body, api]) => window.workApp.work.workRequest(resource, body ? 'POST' : 'GET', body, api),
    [resource, body, api],
  );
  const project = await request('projects', { directory: projectDirectory }, 'subagent');
  const detail = page.locator('#work-item-details');
  // The pending decision can appear on window focus when a slide viewer opens.
  await page.addLocatorHandler(page.getByRole('dialog').filter({ hasText: '修改演示文稿' }), async dialog => {
    await dialog.getByRole('button', { name: '稍后处理' }).click();
  }, { noWaitAfter: true });
  const rows = [];
  for (const [key, label, bytes] of [
    ['empty', '写出前超时', null], ['partial', '仅封面完成后超时', partial], ['complete', '正常完成', complete],
  ]) {
    const item = await request('items', {
      title: '修改演示文稿 · ' + label, description: '保留原件，修改封面并整理第二页。',
      projectId: project.id, executor: 'internal', notifyBeing: false,
    });
    const base = 'items/' + item.id;
    const { task_id: id } = await request(base + '/runs', { scene_id: 'scene-main' });
    const task = tasks.find(row => row.id === id);
    const file = path.join((await request(base)).runDeliveryDirectories[id], label + ext);
    const steps = details[id].steps;
    if (bytes) await writeFile(file, bytes);
    const done = key === 'complete';
    const at = task.createdAt + 1000;
    if (done) {
      steps.push({ kind: 'message', at, output: '封面已修改，第二页已整理。\n\n交付物：[文稿](<' + file + '>)' });
    } else {
      if (bytes) steps.push(
        { kind: 'tool', at, name: 'write', callId: 'cover', input: JSON.stringify({ path: file }) },
        { kind: 'tool-result', at, name: 'write', callId: 'cover', output: '封面已修改' },
        { kind: 'message', at, output: '封面已修改，第二页尚未整理。' },
      );
      for (let i = 0; i < 4; i++) steps.push(
        { kind: 'tool', at, name: 'edit', callId: String(i), input: bytes ? '整理第二页' : '修改封面' },
        { kind: 'tool-result', at, name: 'edit', callId: String(i), failed: true, output: '修改失败' },
      );
      task.error = '任务已达到执行时限。';
    }
    task.status = done ? 'done' : 'timeout';
    task.endedAt = done ? at : task.createdAt + 1800000;
    await page.waitForFunction(id => window.workApp.work.snapshot.items.some(item =>
      item.executions?.some(run => run.resultId === id)), id);
    const saved = await request(base);
    assert.equal(saved.stage, done ? 'review' : 'blocked');
    assert.equal(saved.executions.at(-1).deliveryVersion, done ? 1 : undefined);
    await page.evaluate(id => window.workApp.work.openTask(id), item.id);
    await detail.getByText(item.title, { exact: true }).first().waitFor();
    await capture(key + '-detail');
    const taskText = await detail.innerText();
    await page.evaluate(id => window.workApp.work.select(id), id);
    const turn = page.locator('article[data-turn-id="' + id + '"]');
    await turn.locator('.run-activity').first().waitFor();
    await page.waitForFunction(() => !window.workApp.work.detailLoading);
    await capture(key + '-turn');
    const turnText = await turn.innerText();
    if (!done) {
      await turn.locator('.run-activity > summary').click();
      await turn.locator('.run-entry[data-warning]').last().waitFor();
      assert.equal(await turn.locator('.run-entry[data-warning]').count(), 4);
      if (bytes) await capture('partial-steps');
    }
    console.log(JSON.stringify({ key, taskText, turnText }));
    rows.push({ key, id, item, file, taskText, turnText });
  }
  await page.evaluate(() => window.workApp.work.openPanel('results'));
  await page.locator('article[data-result-id="' + rows[2].id + '"]').waitFor();
  await capture('results');
  const list = page.locator('article[data-result-id]');
  console.log(await list.allInnerTexts());
  const [empty, draft, finished] = rows;
  for (const { key, taskText, turnText } of [empty, draft]) {
    assert.match(turnText, /已超时[\s\S]*30 分钟 0 秒/);
    assert.doesNotMatch(taskText, /验收通过|交付 v1/);
    for (const text of [taskText, turnText]) {
      if (key === 'empty') assert.match(text, /未找到可续用文件/);
      else {
        assert.match(text, /未完成/);
        assert.match(text, /封面已修改，第二页尚未整理/);
        assert.ok(text.includes(path.basename(draft.file)));
      }
    }
  }
  assert.match(finished.taskText, /交付 v1/);
  assert.equal(await list.count(), 2);
  assert.equal(await page.locator('article[data-result-id="' + empty.id + '"]').count(), 0);
  for (const row of [draft, finished]) {
    const entry = page.locator('article[data-result-id="' + row.id + '"]');
    assert.equal((await entry.innerText()).includes('未完成'), row === draft);
    await entry.locator('[data-local-file]').first().click();
    const panel = page.getByRole('complementary', { name: '文件预览：' + path.basename(row.file) });
    if (folder) {
      const slides = panel.frameLocator('iframe');
      await slides.locator('#stage').getByText('春季读书会活动安排').waitFor();
      await slides.locator('#next').hover();
      await capture(row.key + '-cover');
      await slides.locator('#next').click();
      await slides.locator('#status').filter({ hasText: '2 / 3' }).waitFor();
      await slides.locator('#stage').getByText(row === draft ? '活动安排' : '当天流程', { exact: true }).waitFor();
      await capture(row.key + '-second');
    } else await panel.getByText('春季读书会活动安排').first().waitFor();
    await panel.getByRole('button', { name: '关闭文件预览' }).click();
    await panel.waitFor({ state: 'hidden' });
  }
  const { path: snapshot } = await request('results/' + draft.id + '/files/0');
  assert.deepEqual(await readFile(snapshot), partial);
  await page.evaluate(id => window.workApp.work.openTask(id), draft.item.id);
  await detail.getByRole('button', { name: '在原会话继续' }).click();
  const composer = page.getByRole('textbox', { name: '继续与子智能体对话' });
  await composer.fill('保留封面，继续整理第二页');
  await capture('continue');
  assert.equal(tasks.length, 3);
  const sent = page.waitForResponse(response =>
    response.url().endsWith('/api/subagent/tasks/' + draft.id + '/messages') &&
    response.request().method() === 'POST');
  await composer.press('Enter');
  assert.ok((await sent).ok());
  assert.equal(tasks.length, 4);
  assert.equal(tasks[3].parentTaskId, draft.id);
  assert.ok(tasks[3].brief.includes(snapshot));
  assert.deepEqual(await readFile(source), original);
  console.log('PASS timeout before writing, partial preview, completed delivery, explicit continuation with snapshot and original preserved');
}
