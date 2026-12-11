import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

export async function runWorkItemLifecycle({ page, baseline }) {
  const output = path.resolve('test-results/item-lifecycle', baseline ? 'before' : 'after');
  await mkdir(output, { recursive: true });
  const capture = name => page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
  const request = (resource, method, body, base) => page.evaluate(
    args => window.workApp.work.workRequest(...args), [resource, method, body, base],
  );
  const read = id => request('items/' + id);
  const refresh = () => page.evaluate(() => window.workApp.work.refresh());
  const openItem = id => page.evaluate(target => window.workApp.work.select(target), id);
  const openList = () => page.evaluate(() => window.workApp.work.selectProject(''));
  const back = () => page.getByRole('button', { name: '返回上一页', exact: true }).click();
  const detail = page.getByRole('region', { name: '任务详情', exact: true });
  const task = id => page.locator('[data-work-item="' + id + '"]');
  const heading = title => detail.getByRole('heading', { name: title, exact: true });
  const more = page.getByRole('button', { name: '更多事项操作', exact: true });
  const remove = page.getByRole('dialog', { name: '删除任务？', exact: true });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: '事项', exact: true }).click();
  const split = page.locator('#toggle-split-chat');
  if (await split.getAttribute('aria-expanded') === 'true') await split.click();
  const goal = await request('goals', 'POST', { title: '社区开放日', outcome: '确认活动入口' });
  const otherGoal = await request('goals', 'POST', { title: goal.title, outcome: '收集现场问题' });
  const project = await request('projects', 'POST', { name: '开放日志愿者筹备', goalId: goal.id }, 'subagent');
  const simple = await request('items', 'POST', { title: '下班路上买牛奶' });
  const parent = await request('items', 'POST', { title: '准备志愿者交接流程', projectId: project.id, goalIds: [goal.id] });
  const child = await request('items', 'POST', { title: '核对签到桌位置', projectId: project.id, parentId: parent.id });
  const leaf = await request('items', 'POST', { title: '拍照核对楼层标识', projectId: project.id, parentId: child.id });
  await refresh();
  await openItem(simple.id);
  await heading(simple.title).waitFor();
  await capture('01-standalone-task');
  if (baseline) return;

  const nextTitle = '下班路上买燕麦奶';
  await detail.getByRole('button', { name: simple.title, exact: true }).click();
  await detail.getByRole('textbox', { name: '标题', exact: true }).fill(nextTitle);
  await detail.getByRole('button', { name: '保存标题', exact: true }).click();
  await heading(nextTitle).waitFor();
  await detail.getByRole('button', { name: '标记完成', exact: true }).click();
  await detail.getByRole('img', { name: '已完成', exact: true }).waitFor();
  assert.equal((await read(simple.id)).stage, 'done');
  assert.deepEqual((await read(simple.id)).runIds, []);
  const holdTaskListRefresh = () => page.evaluate(() => {
    window.taskListRefreshPending = false;
    const fetchSnapshot = window.fetch;
    const gate = Promise.withResolvers();
    window.releaseTaskListRefresh = () => { window.fetch = fetchSnapshot; gate.resolve(); };
    window.fetch = async (...args) => {
      const response = await fetchSnapshot(...args);
      if (response.url === 'beings://desktop/api/subagent/tasks') {
        window.taskListRefreshPending = true;
        await gate.promise;
      }
      return response;
    };
  });
  const stage = detail.getByRole('button', { name: '任务状态', exact: true });
  await stage.click();
  await holdTaskListRefresh();
  try {
    await page.getByRole('option', { name: '已阻塞', exact: true }).click();
    await page.waitForFunction(() => window.taskListRefreshPending);
    assert(await stage.isDisabled(), 'Do not reopen the picker during a pending stage change');
  } finally {
    await page.evaluate(() => window.releaseTaskListRefresh());
  }
  await stage.click();
  await page.getByRole('option', { name: '待办', exact: true }).click();
  await detail.getByRole('button', { name: '标记完成', exact: true }).waitFor();
  assert.equal((await read(simple.id)).stage, 'todo');

  await detail.getByRole('button', { name: '添加说明', exact: true }).click();
  const description = detail.getByRole('textbox', { name: '说明', exact: true });
  await description.fill('保留我正在输入的内容');
  await request('items/' + simple.id, 'PATCH', { description: '另一个入口保存了说明' });
  await refresh();
  await detail.getByRole('button', { name: '保存说明', exact: true }).click();
  await detail.getByRole('alert').waitFor();
  assert.equal(await description.inputValue(), '保留我正在输入的内容');
  await capture('02-concurrent-description');
  await detail.getByRole('button', { name: '取消', exact: true }).click();
  assert.equal((await read(simple.id)).description, '另一个入口保存了说明');

  await openList();
  const createDialog = page.getByRole('dialog', { name: '新建任务', exact: true });
  const createTask = page.getByRole('button', { name: '手动新建任务', exact: true });
  await createTask.click();
  await createDialog.getByLabel('标题', { exact: true }).fill('第一份交接清单');
  await holdTaskListRefresh();
  try {
    const [created] = await Promise.all([
      page.waitForResponse(response => response.url().endsWith('/api/work/items') && response.request().method() === 'POST'),
      createDialog.getByRole('button', { name: '创建任务' }).click(),
    ]);
    assert.equal(created.status(), 201);
    await page.waitForFunction(() => window.taskListRefreshPending);
    assert(await createDialog.isVisible(), 'Keep the submitted form until the list refresh finishes');
    assert(await createDialog.getByRole('button', { name: '创建任务' }).isDisabled());
  } finally {
    await page.evaluate(() => window.releaseTaskListRefresh());
  }
  await createDialog.waitFor({ state: 'hidden' });
  await createTask.click();
  await createDialog.getByLabel('标题', { exact: true }).fill('第二份交接清单');
  await createDialog.getByLabel('描述', { exact: true }).fill('核对第二批交付');
  await createDialog.locator('summary').filter({ hasText: '更多属性' }).click();
  await createDialog.getByLabel('执行器', { exact: true }).selectOption('internal');
  assert.equal(await createDialog.getByLabel('标题', { exact: true }).inputValue(), '第二份交接清单');
  assert.equal(await createDialog.getByLabel('描述', { exact: true }).inputValue(), '核对第二批交付');
  await createDialog.locator('form').evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
  await createDialog.waitFor({ state: 'hidden' });
  const batch = (await request('items')).filter(item => item.title.endsWith('份交接清单'));
  assert.equal(batch.length, 2);
  assert.equal(batch.find(item => item.title === '第二份交接清单').executor, 'internal');

  const searchToggle = page.getByRole('button', { name: '展开任务搜索' });
  if (await searchToggle.isVisible()) await searchToggle.click();
  const search = page.getByRole('searchbox', { name: '搜索任务', exact: true });
  await search.fill('燕麦奶');
  await task(simple.id).click();
  await detail.getByRole('button', { name: '打开完整任务' }).waitFor();
  await capture('03-task-peek');
  await detail.getByRole('button', { name: '打开完整任务' }).click();
  await heading(nextTitle).waitFor();
  await back();
  assert.equal(await search.inputValue(), '燕麦奶');

  await openItem(parent.id);
  const children = detail.getByRole('region', { name: '子任务', exact: true });
  await children.getByRole('button', { name: child.title, exact: true }).click();
  await heading(child.title).waitFor();
  await children.getByRole('button', { name: leaf.title, exact: true }).click();
  await heading(leaf.title).waitFor();
  await back();
  await heading(child.title).waitFor();
  await back();
  await heading(parent.title).waitFor();
  await children.getByRole('button', { name: '添加子任务', exact: true }).click();
  const childTitle = children.getByRole('textbox', { name: '子任务标题' });
  for (const title of ['打印签到标牌', '准备志愿者名单']) {
    await childTitle.fill(title);
    await childTitle.press('Enter');
    await children.getByRole('button', { name: title, exact: true }).waitFor();
  }
  await children.getByRole('button', { name: '退出', exact: true }).click();
  const created = (await request('items')).filter(row => row.parentId === parent.id && row.id !== child.id);
  assert.equal(created.length, 2);
  assert(created.every(row => row.projectId === project.id && !row.runIds.length));
  await assert.rejects(request('items/' + parent.id, 'PATCH', { parentId: leaf.id }), /父任务不能/);
  await children.getByRole('button', { name: '子任务', exact: true }).click();
  await children.getByRole('button', { name: child.title, exact: true }).waitFor({ state: 'hidden' });
  await children.getByRole('button', { name: '子任务', exact: true }).click();
  await children.getByRole('button', { name: child.title, exact: true }).waitFor();

  await detail.getByRole('button', { name: '支持目标', exact: true }).click();
  const choices = page.getByRole('listbox', { name: '支持目标', exact: true });
  const other = choices.locator('[data-value="' + otherGoal.id + '"]');
  await other.click();
  await page.waitForFunction(id => window.workApp.work.item?.goalIds?.includes(id), otherGoal.id);
  assert.deepEqual(new Set((await read(parent.id)).goalIds), new Set([goal.id, otherGoal.id]));
  await other.click();
  await page.waitForFunction(id => !window.workApp.work.item?.goalIds?.includes(id), otherGoal.id);
  await page.keyboard.press('Escape');
  assert.equal((await read(parent.id)).projectId, project.id);

  await more.click();
  await page.getByRole('dialog', { name: '更多事项操作' }).getByRole('button', { name: '高级执行设置', exact: true }).click();
  await detail.locator('summary').filter({ hasText: '自动审核' }).click();
  const review = detail.getByRole('form', { name: '自动审核', exact: true });
  await review.getByLabel('自动审核执行器').selectOption('internal');
  const humanAcceptance = review.getByRole('checkbox', { name: '复核后由我验收' });
  assert.equal(await humanAcceptance.isChecked(), false);
  await humanAcceptance.check();
  await review.getByLabel('本轮指令').fill('核对交接清单并报告证据');
  const [savedReview] = await Promise.all([
    page.waitForResponse(response => response.url() === 'beings://desktop/api/work/items/' + parent.id + '/automation' && response.request().method() === 'POST'),
    review.getByRole('button', { name: '保存自动审核' }).click(),
  ]);
  assert.equal(savedReview.status(), 200);
  assert.equal(savedReview.request().postDataJSON().handoff.requireHumanAcceptance, true);
  assert.equal((await savedReview.json()).handoff.requireHumanAcceptance, true);
  assert.equal((await read(parent.id)).handoff.requireHumanAcceptance, true);

  const clickDelete = async () => {
    await more.click();
    await page.getByRole('dialog', { name: '更多事项操作', exact: true }).getByRole('button', { name: '删除任务', exact: true }).click();
  };
  await clickDelete();
  await remove.getByText('子任务将移到上一级。').waitFor();
  await remove.getByRole('button', { name: '取消', exact: true }).click();
  assert.equal((await read(child.id)).parentId, parent.id);
  await clickDelete();
  await remove.getByRole('button', { name: '确认删除' }).click();
  await remove.waitFor({ state: 'hidden' });
  await assert.rejects(read(parent.id));
  assert.equal((await read(child.id)).parentId, '');
  assert.equal((await read(child.id)).projectId, project.id);
  assert.equal((await read(leaf.id)).parentId, child.id);
  await page.setViewportSize({ width: 720, height: 640 });
  const standalone = await request('items', 'POST', { title: '核对未归档的活动物料',
    description: Array.from({ length: 24 }, (_, i) => '活动物料交接记录 ' + (i + 1)).join('\n\n') });
  const nested = await request('items', 'POST', { title: '记录剩余物料', parentId: standalone.id });
  await refresh();
  await page.evaluate(() => window.workApp.work.selectProject('unassigned'));
  if (await search.isVisible()) await search.fill('');
  await task(standalone.id).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '分配到项目', exact: true }).click();
  const picker = page.getByRole('dialog', { name: '所属项目', exact: true });
  await picker.getByRole('combobox', { name: '搜索项目' }).fill(project.name);
  assert(await detail.getByRole('button', { name: '添加属性', exact: true }).evaluate(el => el.getBoundingClientRect().top >= innerHeight),
    'Long task details put the project picker trigger below the viewport');
  assert(await picker.evaluate(el => {
    const rect = el.getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= innerHeight;
  }), 'The project picker must stay on screen when opened from the task menu');
  await picker.getByRole('option').filter({ hasText: project.name }).click();
  const [assigned] = await Promise.all([
    page.waitForResponse(response => response.url().endsWith('/api/work/items/' + standalone.id) && response.request().method() === 'PATCH'),
    picker.getByRole('button', { name: '保存', exact: true }).click(),
  ]);
  assert.equal(assigned.status(), 200);
  assert.deepEqual(assigned.request().postDataJSON(), { projectId: project.id, expectedProjectId: '', expectedVersion: 1 });
  assert.equal((await assigned.json()).projectId, project.id);
  assert.equal((await read(nested.id)).projectId, project.id);
  await picker.waitFor({ state: 'hidden' });
  await page.evaluate(id => window.workApp.work.selectProject(id), project.id);
  await task(standalone.id).waitFor();
  await page.evaluate(() => window.workApp.work.selectProject('unassigned'));
  assert.equal(await task(standalone.id).count(), 0);
  console.log('PASS standalone lifecycle, editor concurrency, task peek, nested creation, Goal relations and delete preservation');
}
