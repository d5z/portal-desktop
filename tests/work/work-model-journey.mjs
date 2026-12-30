import assert from 'node:assert/strict';

export async function runSubagentModels({ app, page, received, tasks, callWork }) {
  await page.setViewportSize({ width: 1400, height: 900 });
  const primary = { provider: 'primary', model: 'model-a' };
  const secondary = { provider: 'secondary', model: 'model-b' };
  const button = (name) => page.getByRole('button', { name, exact: true });
  const post = (path) =>
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === path && response.request().method() === 'POST',
    );
  const submit = async (action, path, expected) => {
    const pending = post(path);
    await button(action).click();
    const response = await pending;
    assert(response.ok(), await response.text());
    assert.deepEqual(response.request().postDataJSON().modelSelection, expected);
    const upstream = received.findLast((row) => row.path === path);
    assert.deepEqual(JSON.parse(upstream.body).modelSelection, expected);
    await page.waitForFunction(() => !window.workApp.work.sending);
    return response.json();
  };
  const split = page.locator('#toggle-split-chat');
  if ((await split.getAttribute('aria-expanded')) === 'true') await split.click();
  await button('更多事项操作').click();
  await page
    .getByRole('dialog', { name: '更多事项操作' })
    .getByRole('button', { name: '执行记录', exact: true })
    .click();
  await button('执行记录操作').click();
  await app.evaluate(() => { globalThis.emptyCatalog = true; });
  const catalog = page.waitForResponse('beings://desktop/api/work/agents/internal/models');
  await page.getByRole('menuitem', { name: '新建执行会话', exact: true }).click();
  assert.deepEqual(
    await (await catalog).json(),
    (await callWork('cli run models --input {"executor":"internal"}')).groups,
  );
  const picker = page.getByRole('region', { name: '工作对话' }).getByLabel('模型', { exact: true });
  const composer = page.locator('#work-message');
  assert.equal(await picker.inputValue(), '');
  await picker.selectOption({ label: 'Primary A · model-a' });
  assert.equal(await picker.locator('optgroup[label="自部署模型"]').count(), 0);
  await app.evaluate(() => { globalThis.emptyCatalog = false; });
  await composer.fill('生成提交清单');
  const run = await submit('发送', '/api/subagent/tasks', primary);
  await page.getByText('切换模型仅对下一轮生效。').waitFor();
  assert.equal(await picker.evaluate((el) => el.selectedOptions[0]?.text), 'Primary A · model-a');
  await picker.selectOption({ label: 'Secondary B · model-b' });
  await composer.fill('加入时间列');
  await submit('追加指令', '/api/subagent/tasks/' + run.task_id + '/steer', undefined);
  const finish = async (id, status) => {
    Object.assign(
      tasks.find((task) => task.id === id),
      { status, endedAt: Date.now() },
    );
    await page.evaluate(() => window.workApp.work.refresh({ session: true }));
  };
  await finish(run.task_id, 'failed');
  assert.equal(await picker.evaluate((el) => el.selectedOptions[0]?.text), 'Secondary B · model-b');
  const retried = await submit(
    '重试这次运行',
    '/api/subagent/tasks/' + run.task_id + '/retry',
    secondary,
  );
  await finish(retried.task_id, 'done');
  await picker.selectOption('');
  await composer.fill('按日期排序');
  const reset = await submit('发送', '/api/subagent/tasks/' + retried.task_id + '/messages', null);
  await finish(reset.task_id, 'done');
  await picker.selectOption({ label: 'Primary A · model-a' });
  await composer.fill('导出结果');
  await submit('发送', '/api/subagent/tasks/' + reset.task_id + '/messages', primary);

  const sidebar = page.getByRole('complementary', { name: '事项导航', exact: true });
  if (!(await sidebar.isVisible())) await button('展开事项侧栏').click();
  await sidebar.getByRole('button', { name: '新建事项', exact: true }).click();
  await page.getByRole('dialog', { name: '新建事项' }).getByRole('button', { name: '新建任务', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '新建任务', exact: true });
  await editor.getByLabel('标题', { exact: true }).fill('汇总选模结果');
  const executor = editor.getByLabel('执行器', { exact: true });
  await executor.selectOption('internal');
  await editor.locator('summary').filter({ hasText: '更多属性' }).click();
  const taskModel = editor.getByLabel('模型', { exact: true });
  for (const [id, label] of [
    ['codex', 'Codex Fixture'],
    ['deepseek', 'DeepSeek Fixture'],
    ['internal', 'Secondary B · model-b'],
  ]) {
    await executor.selectOption(id);
    assert.equal(await taskModel.inputValue(), '');
    await taskModel.selectOption({ label });
  }
  const create = post('/api/work/items');
  const launch = page.waitForResponse(
    (response) => response.url().endsWith('/runs') && response.request().method() === 'POST',
  );
  await editor.getByRole('button', { name: '创建并启动', exact: true }).click();
  const task = await (await create).json();
  assert.deepEqual(task.modelSelection, secondary);
  const dispatch = await launch;
  assert(dispatch.ok(), await dispatch.text());
  assert.deepEqual(
    JSON.parse(received.findLast((row) => row.path === '/api/subagent/tasks').body).modelSelection,
    secondary,
  );
  const first = await dispatch.json();
  await finish(first.task_id, 'failed');
  await page.waitForFunction(
    (id) => window.workApp.work.snapshot?.items?.find((row) => row.id === id)?.stage === 'blocked',
    task.id,
  );
  await button('任务操作').click();
  await page.getByRole('menuitem', { name: '高级执行设置', exact: true }).click();
  await button('配置执行器与环境').click();
  const edit = page.getByRole('dialog', { name: '配置执行器与环境', exact: true });
  const editModel = edit.getByLabel('模型', { exact: true });
  await editModel.locator('optgroup').first().waitFor({ state: 'attached' });
  assert.equal(await editModel.evaluate(el => el.selectedOptions[0]?.text), 'Secondary B · model-b');
  assert.deepEqual(
    await editModel.evaluate(el => Array.from(el.options, o => [o.parentElement.label || '', o.text])),
    [
      ['', '默认模型'],
      ['自部署模型', 'glm5.3flash'],
      ['自部署模型', 'glm5.4'],
      ['自部署模型', 'family/new'],
      ['自定义模型', 'Primary A · model-a'],
      ['自定义模型', 'Secondary B · model-b'],
    ],
  );
  const hosted = { provider: 'self-hosted', model: 'glm5.4' };
  await editModel.selectOption({ label: hosted.model });
  const patch = page.waitForResponse(
    (response) =>
      response.url().endsWith('/items/' + task.id) && response.request().method() === 'PATCH',
  );
  await edit.getByRole('button', { name: '保存修改', exact: true }).click();
  const updated = await patch;
  assert.deepEqual(updated.request().postDataJSON().modelSelection, hosted);
  assert.deepEqual((await updated.json()).modelSelection, hosted);
  await edit.waitFor({ state: 'hidden' });
  assert.deepEqual((await callWork('cli task get ' + task.id)).modelSelection, hosted);
  const rerun = post('/api/work/items/' + task.id + '/runs');
  await button('直接重新执行').click();
  const second = await (await rerun).json();
  assert.notEqual(first.task_id, second.task_id);
  assert.deepEqual(tasks.find((row) => row.id === first.task_id).modelSelection, secondary);
  assert.deepEqual(tasks.find((row) => row.id === second.task_id).modelSelection, hosted);
  console.log(
    'PASS 内置模型选择、追加指令、重试、重置、续聊、任务改模再派发，Codex 和 DeepSeek 模型切换。',
  );
}
