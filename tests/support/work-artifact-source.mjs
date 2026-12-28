import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

// The loopback Portal records each launch. Work resolves the files and writes real snapshots.
export async function runWorkArtifactSource({
  page,
  root,
  workspace,
  projectDirectory,
  tasks,
  details,
}) {
  await writeFile(path.join(projectDirectory, 'project-only.txt'), 'PROJECT-ONLY');
  await writeFile(path.join(projectDirectory, 'same-name.txt'), 'PROJECT-SAME');
  await page.waitForFunction(() => window.workApp?.work.snapshot?.items);
  const { project, fresh, started } = await page.evaluate(async (directory) => {
    const work = window.workApp.work;
    const project = await work.workRequest('projects', 'POST', { directory }, 'subagent');
    const create = (title) => work.workRequest('items', 'POST', { title, executor: 'internal' });
    return { project, fresh: await create('先归入再执行'), started: await create('先执行再归入') };
  }, projectDirectory);
  const role = (type, name) => page.getByRole(type, { name, exact: true });
  const button = (name) => role('button', name);
  const add = page.locator('#work-item-details').getByRole('button', { name: '添加', exact: true });
  const field = role('textbox', '产物链接或路径');
  const current = (id) => page.evaluate((id) => window.workApp.work.workRequest('items/' + id), id);
  const post = async (id, action, name) => {
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.url().endsWith('/api/work/items/' + id + '/' + action) &&
          r.request().method() === 'POST',
      ),
      button(name).click(),
    ]);
    return response;
  };
  async function open(id) {
    await page.evaluate(async (id) => {
      const work = window.workApp.work;
      await work.refresh();
      work.openPanel('items');
      work.select(id);
    }, id);
    await button('任务操作').waitFor();
  }
  async function assign(id, previous) {
    await button('任务操作').click();
    await role('menu', '任务操作')
      .getByRole('menuitem', { name: '分配到项目', exact: true })
      .click();
    const option = page.locator('[role="option"][data-value="' + project.id + '"]');
    await option.waitFor();
    const notice = page
      .locator(':popover-open [role="status"]')
      .filter({ hasText: '续聊和重跑仍使用原执行目录' });
    if (previous) {
      await notice.locator('summary').click();
      assert.equal(await notice.locator('bdi').innerText(), previous);
    } else assert.equal(await notice.count(), 0);
    await option.click();
    await button('保存').click();
    await page.waitForFunction(
      ({ id, projectId }) =>
        window.workApp.work.snapshot.items.some(
          (item) => item.id === id && item.projectId === projectId,
        ),
      { id, projectId: project.id },
    );
    assert.equal((await current(id)).executionDirectory?.directory, previous);
  }
  async function checkFolders(expected) {
    const rows = role('region', '执行设置').locator('[data-task-folder]');
    if (!(await rows.first().isVisible())) await button('执行设置').click();
    await rows.first().waitFor();
    assert.deepEqual(await rows.locator('bdi').allTextContents(), expected);
  }
  async function complete(id, receipt) {
    const task = tasks.find((row) => row.id === receipt.task_id);
    assert.equal(task.status, 'running');
    task.endedAt = Date.now();
    details[task.id].steps.push({ kind: 'message', at: task.endedAt, output: '已核对任务资料。' });
    task.status = 'done';
    await page.waitForFunction(
      ({ id, taskId }) =>
        window.workApp.work.snapshot.items.some(
          (row) =>
            row.id === id && row.stage === 'review' && row.executions?.at(-1)?.taskId === taskId,
        ),
      { id, taskId: task.id },
    );
    assert.equal((await current(id)).executionDirectory.directory, task.workdir);
    return task;
  }
  async function launch(id, name = '直接启动执行') {
    const response = await post(id, 'runs', name);
    assert(response.ok(), await response.text());
    return complete(id, await response.json());
  }
  async function enter(value) {
    if (!(await field.isVisible())) {
      await add.and(page.locator('[aria-expanded="false"]')).click();
      await role('option', '添加资料').click();
    }
    await field.fill(value);
  }
  async function check(id, value, directory) {
    await enter(value);
    assert.equal(await field.getAttribute('placeholder'), 'HTTPS 链接或工作目录内的文件路径');
    if (directory) {
      const folders = await page
        .locator(':popover-open')
        .filter({ has: field })
        .locator('bdi')
        .allInnerTexts();
      assert.deepEqual(
        folders,
        directory === projectDirectory ? [directory] : [directory, projectDirectory],
      );
    }
    const response = await post(id, 'artifact-source', '核对来源');
    if (!directory) {
      assert.equal(response.status(), 400);
      await page.locator(':popover-open [role="alert"]').waitFor();
      assert.equal(await button('确认添加').count(), 0);
      return;
    }
    assert.equal(response.status(), 200, await response.text());
    const source = path.join(directory, value);
    await button('确认添加').waitFor();
    const panel = page.locator(':popover-open').filter({ has: button('确认添加') });
    const location = panel.getByRole('status');
    assert.equal(await location.locator('bdi').innerText(), source);
    assert(await location.evaluate((node) => document.activeElement === node));
    assert.equal(
      (await panel.innerText()).includes('工作目录与项目目录不同'),
      directory !== projectDirectory,
    );
    return source;
  }
  async function attach(id, value, directory, contents) {
    const source = await check(id, value, directory);
    const before = (await current(id)).executions.at(-1);
    const response = await post(id, 'artifacts', '确认添加');
    assert.equal(response.status(), 201, await response.text());
    assert.deepEqual(response.request().postDataJSON(), {
      value,
      confirmed: { source, directory, projectDirectory, resultId: before.resultId },
    });
    await add.and(page.locator('[aria-expanded="false"]')).waitFor();
    const after = (await current(id)).executions.at(-1);
    assert.equal(after.deliveryVersion, before.deliveryVersion + 1);
    const file = after.files.find((file) => file.source === source);
    assert.equal(await readFile(file.source, 'utf8'), contents);
    assert.notEqual(file.path, source);
    assert.equal(await readFile(file.path, 'utf8'), contents);
  }
  await open(fresh.id);
  await assign(fresh.id);
  await checkFolders([projectDirectory]);
  const first = await launch(fresh.id);
  assert.equal(first.workdir, projectDirectory);
  await attach(fresh.id, 'project-only.txt', projectDirectory, 'PROJECT-ONLY');
  await attach(fresh.id, 'same-name.txt', projectDirectory, 'PROJECT-SAME');

  await open(started.id);
  const original = await launch(started.id);
  const old = original.workdir;
  assert(old.startsWith(path.join(workspace, 'Work') + path.sep));
  await writeFile(path.join(old, 'same-name.txt'), 'OLD-SAME');
  // The project overview offers the reverse entry point. Check it before committing in task details.
  await page.evaluate((id) => window.workApp.work.openProject(id), project.id);
  await button('项目设置操作').click();
  await button('移动任务').click();
  const move = role('dialog', '移动已有任务');
  await move.getByRole('combobox').selectOption(started.id);
  const retained = move.getByRole('status').filter({ hasText: '续聊和重跑仍使用原执行目录' });
  await retained.locator('summary').click();
  assert.equal(await retained.locator('bdi').innerText(), old);
  await move.getByRole('button', { name: '取消', exact: true }).click();
  assert.equal((await current(started.id)).projectId, '');
  await open(started.id);
  await assign(started.id, old);
  const follow = await complete(
    started.id,
    await page.evaluate(
      (id) => window.workApp.work.request('/' + id + '/messages', { message: '继续核对' }),
      original.id,
    ),
  );
  assert.equal(follow.workdir, old);
  assert.equal(follow.session, original.session);
  await page.evaluate((id) => window.workApp.work.moveItems([id], 'todo'), started.id);
  await checkFolders([old, projectDirectory]);
  const rerun = await launch(started.id, '直接重新执行');
  assert.equal(rerun.workdir, old);
  assert.notEqual(rerun.session, original.session);

  const requests = [];
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      request.url().includes('/api/work/items/' + started.id + '/artifact')
    )
      requests.push(request.url().split('/').at(-1));
  });
  const before = await current(started.id);
  const archive = path.join(root, 'work-projects', 'deliveries');
  const files = await readdir(archive, { recursive: true });
  await check(started.id, 'project-only.txt');
  await check(started.id, path.join(projectDirectory, 'project-only.txt'));
  await check(started.id, 'same-name.txt', old);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  assert(await button('取消').evaluate((node) => document.activeElement === node));
  await page.keyboard.press('Enter');
  await button('核对来源').waitFor();
  assert(await field.isEditable());
  assert.deepEqual(requests, ['artifact-source', 'artifact-source', 'artifact-source']);
  const cancelled = await current(started.id);
  assert.deepEqual(cancelled.executions, before.executions);
  assert.deepEqual(cancelled.artifacts, before.artifacts);
  assert.deepEqual(await readdir(archive, { recursive: true }), files);
  await attach(started.id, 'same-name.txt', old, 'OLD-SAME');
  const link = 'https://example.org/work-report';
  const delivery = (await current(started.id)).executions.at(-1);
  await enter(link);
  const response = await post(started.id, 'artifacts', '添加产物');
  assert.deepEqual(response.request().postDataJSON(), { value: link });
  assert.equal(response.status(), 201);
  assert.deepEqual(requests.slice(3), ['artifact-source', 'artifacts', 'artifacts']);
  const saved = await current(started.id);
  assert.deepEqual(saved.artifacts, [path.join(old, 'same-name.txt'), link]);
  assert.deepEqual(saved.executions.at(-1), delivery);
  console.log('PASS 归入项目保留原执行目录，取消不归档，确认收录指定来源，HTTPS 链接直接添加');

  const late = await page.evaluate((projectId) => window.workApp.work.workRequest('items', 'POST', {
    title: '归档延迟到达的报告', projectId, executor: 'internal', notifyBeing: false,
  }), project.id);
  await open(late.id);
  const { task_id } = await (await post(late.id, 'runs', '直接启动执行')).json();
  const worker = tasks.find((task) => task.id === task_id);
  const output = (await current(late.id)).runDeliveryDirectories[task_id];
  const source = path.join(output, 'late report.md');
  assert.equal(worker.workdir, projectDirectory);
  assert.ok(worker.brief.includes(JSON.stringify(output)));
  assert.ok(output.startsWith(path.join(root, 'work-projects', 'outputs') + path.sep));
  worker.endedAt = Date.now();
  details[task_id].steps.push({
    kind: 'message', at: worker.endedAt, output: '交付物：[报告](<' + source + '>)',
  });
  worker.status = 'done';
  const failure = role('region', '执行已完成，交付归档失败');
  await failure.waitFor();
  assert.match(await failure.innerText(), /late report\.md/);
  assert.equal(await button('验收 v1').count(), 0);
  const launches = tasks.length;
  const missing = await post(late.id, 'retry-archive', '重试归档');
  assert.equal(missing.status(), 409);
  assert.deepEqual(missing.request().postDataJSON(), { resultId: task_id });
  await page.reload();
  await page.waitForFunction(() => window.workApp?.work.snapshot?.items);
  await open(late.id);
  await failure.waitFor();
  assert.equal((await current(late.id)).stage, 'delivery_failed');
  await writeFile(source, '# 归档恢复成功');
  const retry = await post(late.id, 'retry-archive', '重试归档');
  assert.equal(retry.status(), 200);
  await button('验收 v1').waitFor();
  assert.equal(await failure.count(), 0);
  const recovered = await current(late.id);
  assert.equal(recovered.stage, 'review');
  assert.equal(recovered.executions.length, 1);
  assert.equal(recovered.executions[0].resultId, task_id);
  const [file] = recovered.executions[0].files;
  assert.ok(file.path.startsWith(archive + path.sep));
  assert.equal(await readFile(file.path, 'utf8'), '# 归档恢复成功');
  assert.equal((await post(late.id, 'acceptance', '验收 v1')).status(), 200);
  assert.equal((await current(late.id)).stage, 'done');
  assert.equal(tasks.length, launches);
  console.log('PASS 独立交付目录，归档失败不阻塞，刷新后单独重试，原轮仅验收一次');
}
