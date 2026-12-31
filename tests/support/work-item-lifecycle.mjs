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
  const taskScroll = detail.locator('[data-work-scroll="task-document"]');
  const task = id => page.locator('[data-work-item="' + id + '"]');
  const heading = title => detail.getByRole('heading', { name: title, exact: true });
  const more = page.getByRole('button', { name: '任务操作', exact: true });
  const remove = page.getByRole('dialog', { name: '删除任务？', exact: true });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: '事项', exact: true }).click();
  const split = page.locator('#toggle-split-chat');
  if (await split.getAttribute('aria-expanded') === 'true') await split.click();
  const goal = await request('goals', 'POST', { title: '社区开放日', outcome: '确认活动入口' });
  const otherGoal = await request('goals', 'POST', { title: goal.title, outcome: '收集现场问题' });
  const project = await request('projects', 'POST', { name: '开放日志愿者筹备', goalId: goal.id }, 'subagent');
  const simple = await request('items', 'POST', { title: '下班路上买牛奶' });
  const handoffDescription = Array.from({ length: 12 }, (_, index) =>
    `第 ${index + 1} 项。志愿者换班时核对现场入口、签到桌和楼层标识。把当天发现的问题记在交接清单，方便下一班接手。`).join('\n\n');
  const parent = await request('items', 'POST', { title: '准备志愿者交接流程', projectId: project.id, goalIds: [goal.id],
    description: handoffDescription, goal: '志愿者可以在不依赖现场负责人指引的情况下完成交接。',
    acceptanceCriteria: ['一页内列出签到位置、负责人和接班顺序。'] });
  const child = await request('items', 'POST', { title: '核对签到桌位置', projectId: project.id, parentId: parent.id });
  const leaf = await request('items', 'POST', { title: '拍照核对楼层标识', projectId: project.id, parentId: child.id });
  await refresh();
  await openItem(simple.id);
  await heading(simple.title).waitFor();
  await capture('01-standalone-task');
  if (baseline) return;
  assert.equal((await detail.getByRole('button', { name: '任务状态', exact: true }).textContent()).trim(), '待办');
  assert.equal(await detail.getByRole('region', { name: '需要你处理', exact: true }).count(), 0);
  assert.equal(await detail.getByRole('region', { name: '成果', exact: true }).count(), 0);
  assert.equal(await detail.getByRole('region', { name: '进展', exact: true }).count(), 0);
  assert.equal(await detail.getByRole('button', { name: '执行设置', exact: true }).getAttribute('aria-expanded'), 'false');
  assert.equal(await detail.locator('details[data-task-history]').getAttribute('open'), null);
  const historyToggle = detail.locator('[data-task-history] > summary');
  await historyToggle.click();
  const activity = detail.getByRole('region', { name: '任务动态', exact: true });
  await activity.getByText('创建任务', { exact: true }).waitFor();
  assert.equal(await activity.getByRole('button', { name: '任务动态', exact: true }).count(), 0);
  await capture('activity-open-once');
  await activity.getByRole('button', { name: '添加备注', exact: true }).click();
  await activity.getByRole('textbox', { name: '工作备注', exact: true }).fill('从动态直接登记备注');
  await activity.getByRole('button', { name: '保存备注', exact: true }).click();
  await activity.getByText('从动态直接登记备注', { exact: true }).waitFor();
  await historyToggle.click();
  await detail.getByRole('button', { name: '添加', exact: true }).click();
  await page.getByRole('option', { name: '添加资料', exact: true }).waitFor();
  assert.equal(await page.getByRole('option', { name: '添加子任务', exact: true }).count(), 0);
  await page.keyboard.press('Escape');

  const addProperty = detail.getByRole('button', { name: '添加属性', exact: true });
  const propertyMenu = detail.getByRole('dialog', { name: '添加属性', exact: true });
  const propertyFields = propertyMenu.getByRole('listbox', { name: '添加属性', exact: true });
  const priorityField = propertyFields.getByRole('option', { name: '优先级', exact: true });
  const priorityMenu = propertyMenu.getByRole('dialog', { name: '优先级', exact: true });
  const priorities = priorityMenu.getByRole('listbox', { name: '优先级', exact: true });
  await addProperty.click();
  await priorityField.hover();
  await priorities.waitFor();
  assert(await propertyFields.evaluate(element => element === document.activeElement));
  const priorityRow = await priorityField.boundingBox();
  const lastPriority = await priorities.getByRole('option').last().boundingBox();
  const side = await priorityMenu.getAttribute('data-side');
  assert(['left', 'right'].includes(side));
  const entryX = side === 'left' ? lastPriority.x + lastPriority.width - 16 : lastPriority.x + 16;
  await page.mouse.move(priorityRow.x + priorityRow.width / 2, priorityRow.y + priorityRow.height / 2);
  await page.mouse.move(entryX, lastPriority.y + lastPriority.height / 2, { steps: 16 });
  assert(await priorityMenu.isVisible(), 'Diagonal pointer travel keeps the original property editor open');
  await capture('add-property-menu');

  await propertyFields.getByRole('option', { name: '截止日', exact: true }).hover();
  const calendar = propertyMenu.getByRole('dialog', { name: '截止日', exact: true });
  await calendar.getByRole('button', { name: '今天', exact: true }).waitFor();
  assert(await priorityMenu.isHidden());
  await page.keyboard.press('Escape');
  await calendar.waitFor({ state: 'hidden' });
  assert(await propertyMenu.isVisible());
  await page.keyboard.press('Escape');
  await propertyMenu.waitFor({ state: 'hidden' });
  assert(await addProperty.evaluate(element => element === document.activeElement));

  await page.setViewportSize({ width: 520, height: 720 });
  await addProperty.click();
  await propertyFields.getByRole('option', { name: '所属项目', exact: true }).click();
  const projectMenu = detail.getByRole('dialog', { name: '所属项目', exact: true });
  const projectSearch = projectMenu.getByRole('combobox', { name: '搜索项目', exact: true });
  await projectSearch.waitFor();
  assert.equal(await projectMenu.getAttribute('data-side'), 'stacked');
  assert(await projectSearch.evaluate(element => element === document.activeElement));
  await capture('add-property-menu-narrow');
  await projectMenu.getByRole('button', { name: '返回上一级', exact: true }).click();
  await propertyFields.waitFor();
  await page.keyboard.press('Escape');
  await propertyMenu.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.mouse.move(20, 20);
  await addProperty.press('Enter');
  await propertyFields.waitFor();
  const activeProperty = await propertyFields.getAttribute('aria-activedescendant');
  if (activeProperty !== await priorityField.getAttribute('id')) {
    await propertyFields.press('ArrowUp');
    assert.equal(await propertyFields.getAttribute('aria-activedescendant'), await priorityField.getAttribute('id'));
  }
  await propertyFields.press('ArrowRight');
  await priorities.waitFor();
  assert(await priorities.evaluate(element => element === document.activeElement));
  await priorities.getByRole('option', { name: '高', exact: true }).click();
  await priorityMenu.getByRole('button', { name: '保存', exact: true }).click();
  await propertyMenu.waitFor({ state: 'hidden' });
  assert.equal((await read(simple.id)).priority, 'high');

  const nextTitle = '下班路上买燕麦奶';
  await detail.getByRole('button', { name: simple.title, exact: true }).click();
  await detail.getByRole('textbox', { name: '标题', exact: true }).fill(nextTitle);
  await detail.getByRole('button', { name: '保存标题', exact: true }).click();
  await heading(nextTitle).waitFor();
  await historyToggle.click();
  const versions = detail.getByRole('region', { name: '要求版本记录', exact: true });
  await versions.locator('button[data-requirement-version="1"]').click();
  const version = versions.getByRole('region', { name: '历史版本 v1', exact: true });
  await version.getByRole('heading', { name: simple.title, exact: true }).waitFor();
  await version.locator('summary').getByText('与现行版本对照', { exact: true }).click();
  await version.getByText(nextTitle, { exact: true }).waitFor();
  await historyToggle.click();
  await detail.getByRole('button', { name: '标记完成', exact: true }).click();
  await detail.getByRole('button', { name: '任务状态', exact: true }).filter({ hasText: '已完成' }).waitFor();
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
  const waitForPatch = id => page.waitForResponse(r =>
    r.url() === 'beings://desktop/api/work/items/' + id && r.request().method() === 'PATCH');
  const saveButton = detail.getByRole('button', { name: '保存说明', exact: true });
  const saveDescription = async id => {
    const [response] = await Promise.all([waitForPatch(id), saveButton.click()]);
    return response;
  };
  await description.fill('保留我正在输入的内容');
  await request('items/' + simple.id, 'PATCH', { description: '另一个入口保存了说明', expectedVersion: 2 });
  await refresh();
  const conflict = await saveDescription(simple.id);
  assert.deepEqual(conflict.request().postDataJSON(), { description: '保留我正在输入的内容', expectedVersion: 2 });
  assert.equal(conflict.status(), 409);
  await detail.getByRole('alert').waitFor();
  assert.equal(await description.inputValue(), '保留我正在输入的内容');
  await capture('02-concurrent-description');
  await detail.getByRole('button', { name: '载入最新说明', exact: true }).waitFor();
  await detail.getByRole('button', { name: '取消', exact: true }).click();
  assert.equal((await read(simple.id)).description, '另一个入口保存了说明');

  await openList();
  // The title advances the plan version without changing the description's baseline.
  const booth = await request('items', 'POST', { title: '展台布置', description: '东厅摆两桌', labels: ['展务'] });
  await refresh();
  await task(booth.id).click();
  await detail.getByRole('button', { name: '编辑说明', exact: true }).click();
  await description.fill('东厅摆三桌');
  await description.press('Escape');
  await detail.getByRole('button', { name: '打开完整任务' }).click();
  await detail.getByRole('button', { name: booth.title, exact: true }).click();
  const boothTitle = detail.getByRole('textbox', { name: '标题', exact: true });
  await boothTitle.fill('春展布置');
  await boothTitle.press('Enter');
  await heading('春展布置').waitFor();
  await page.getByRole('button', { name: '返回任务预览', exact: true }).click();
  await detail.getByRole('button', { name: '继续编辑说明', exact: true }).click();
  assert.equal(await description.inputValue(), '东厅摆三桌');
  const saved = await saveDescription(booth.id);
  assert.deepEqual(saved.request().postDataJSON(), { description: '东厅摆三桌', expectedVersion: 2 });
  assert.equal(saved.status(), 200);
  await detail.getByRole('button', { name: '编辑说明', exact: true }).waitFor();
  await detail.getByRole('button', { name: '关闭任务预览', exact: true }).click();
  await task(booth.id).click();
  await heading('春展布置').waitFor();
  await detail.getByText('东厅摆三桌', { exact: true }).waitFor();
  await detail.getByRole('button', { name: '关闭任务预览', exact: true }).click();
  const stored = await read(booth.id);
  assert.deepEqual(stored.labels, booth.labels);
  assert.deepEqual(stored.planHistory.map(({ version, title, description }) => [version, title, description]), [
    [1, '展台布置', '东厅摆两桌'],
    [2, '春展布置', '东厅摆两桌'],
    [3, '春展布置', '东厅摆三桌'],
  ]);

  // A title edit advances our draft's write condition, but a competing description
  // can still win between preparing the PATCH and sending it to the real save route.
  await task(booth.id).click();
  await detail.getByRole('button', { name: '编辑说明', exact: true }).click();
  await description.fill('东厅摆四桌');
  await request('items/' + booth.id, 'PATCH', { title: '秋展布置', expectedVersion: 3 });
  await refresh();
  await heading('秋展布置').waitFor();
  await page.evaluate(id => {
    const send = window.fetch;
    const gate = Promise.withResolvers();
    window.fetch = async (...args) => {
      if (args[0] === 'beings://desktop/api/work/items/' + id && args[1]?.method === 'PATCH') {
        window.fetch = send;
        window.releaseDescription = gate.resolve;
        await gate.promise;
      }
      return send(...args);
    };
  }, booth.id);
  await saveButton.click();
  await page.waitForFunction(() => !!window.releaseDescription);
  assert.equal(await description.isEditable(), false);
  const [winner, committed] = await Promise.all([
    waitForPatch(booth.id),
    request('items/' + booth.id, 'PATCH', { description: '东厅摆六桌', expectedVersion: 4 }),
  ]);
  assert.equal(winner.status(), 200);
  assert.equal(committed.planHistory.at(-1).version, 5);
  assert.equal(committed.description, '东厅摆六桌');
  const [stale] = await Promise.all([
    waitForPatch(booth.id),
    page.evaluate(() => window.releaseDescription()),
  ]);
  assert.deepEqual(stale.request().postDataJSON(), { description: '东厅摆四桌', expectedVersion: 4 });
  assert.equal(stale.status(), 409);
  const loadLatest = detail.getByRole('button', { name: '载入最新说明', exact: true });
  await loadLatest.waitFor();
  assert.equal(await detail.getByRole('alert').innerText(), (await stale.json()).error);
  assert.equal(await description.inputValue(), '东厅摆四桌');
  await capture('02-description-in-flight');
  await loadLatest.click();
  assert.equal(await description.inputValue(), '东厅摆六桌');
  assert.equal(await detail.getByRole('alert').isVisible(), false);
  await detail.getByRole('button', { name: '关闭任务预览', exact: true }).click();
  assert.deepEqual(await read(booth.id), committed);
  console.log('Description PATCH results', [conflict, saved, winner, stale].map(r => [r.request().postDataJSON(), r.status()]));

  const sidebar = page.getByRole('complementary', { name: '事项导航', exact: true });
  const currentNav = sidebar.locator('[aria-current="page"]');
  const createDialog = page.getByRole('dialog', { name: '新建任务', exact: true });
  const createTask = sidebar.getByRole('button', { name: '新建事项', exact: true });
  const createLabels = createDialog.getByRole('dialog', { name: '标签', exact: true });
  const labelSearch = createLabels.getByRole('combobox', { name: '搜索或创建标签', exact: true });
  await createTask.click();
  await page.getByRole('dialog', { name: '新建事项' }).getByRole('button', { name: '新建任务', exact: true }).click();
  await createDialog.getByLabel('标题', { exact: true }).fill('第一份交接清单');
  await createDialog.getByRole('button', { name: '标签', exact: true }).click();
  await labelSearch.fill('现场');
  await labelSearch.press('Enter');
  await createLabels.getByRole('option', { name: '现场', exact: true, selected: true }).waitFor();
  assert(await createDialog.isVisible());
  await labelSearch.press('Escape');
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
  await page.getByRole('dialog', { name: '新建事项' }).getByRole('button', { name: '新建任务', exact: true }).click();
  await createDialog.getByLabel('标题', { exact: true }).fill('第二份交接清单');
  await createDialog.getByRole('textbox', { name: '描述', exact: true }).fill('核对第二批交付');
  await createDialog.getByRole('button', { name: '标签', exact: true }).click();
  await createLabels.getByRole('option', { name: '现场', exact: true }).click();
  await labelSearch.fill('志愿者');
  await capture('task-create-label-picker');
  await createLabels.getByRole('option', { name: '创建「志愿者」', exact: true }).click();
  assert.equal(await labelSearch.inputValue(), '');
  await labelSearch.press('Escape');
  await createDialog.locator('summary').filter({ hasText: '更多属性' }).click();
  await createDialog.getByLabel('执行器', { exact: true }).selectOption('internal');
  assert.equal(await createDialog.getByLabel('标题', { exact: true }).inputValue(), '第二份交接清单');
  assert.equal(await createDialog.getByRole('textbox', { name: '描述', exact: true }).inputValue(), '核对第二批交付');
  await createDialog.locator('form').evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
  await createDialog.waitFor({ state: 'hidden' });
  const batch = (await request('items')).filter(item => item.title.endsWith('份交接清单'));
  assert.equal(batch.length, 2);
  const second = batch.find(item => item.title === '第二份交接清单');
  assert.equal(second.executor, 'internal');
  assert.deepEqual(second.labels, ['现场', '志愿者']);
  await openItem(second.id);
  await heading(second.title).waitFor();
  const labelProperty = detail.getByRole('button', { name: '标签', exact: true });
  const editLabels = detail.getByRole('dialog', { name: '标签', exact: true });
  await labelProperty.click();
  await editLabels.getByRole('option', { name: '现场', exact: true, selected: true }).click();
  await editLabels.getByRole('button', { name: '取消', exact: true }).click();
  assert.deepEqual((await read(second.id)).labels, ['现场', '志愿者']);
  await labelProperty.click();
  await editLabels.getByRole('option', { name: '现场', exact: true, selected: true }).click();
  await capture('task-detail-label-picker');
  await editLabels.getByRole('button', { name: '保存', exact: true }).click();
  await editLabels.waitFor({ state: 'hidden' });
  assert.deepEqual((await read(second.id)).labels, ['志愿者']);
  await openList();

  await sidebar.getByRole('button', { name: '搜索', exact: true }).click();
  const search = sidebar.getByRole('searchbox', { name: '搜索事项', exact: true });
  await search.fill('燕麦奶');
  await task(simple.id).click();
  await detail.getByRole('button', { name: '打开完整任务' }).waitFor();
  await capture('03-task-peek');
  await detail.getByRole('button', { name: '打开完整任务' }).click();
  await heading(nextTitle).waitFor();
  assert.deepEqual((await currentNav.allTextContents()).map(text => text.trim()), ['全部任务']);
  await back();
  assert.equal(await search.inputValue(), '燕麦奶');

  await search.clear();
  await task(parent.id).click();
  await heading(parent.title).waitFor();
  const expandDescription = detail.getByRole('button', { name: '展开说明', exact: true });
  assert.equal(await expandDescription.getAttribute('aria-expanded'), 'false');
  await expandDescription.click();
  await detail.getByText('活动与历史', { exact: true }).waitFor();
  // Preview and full detail use the same document scroll and editable draft.
  await taskScroll.evaluate(element => { element.scrollTop = 170; });
  const titleLocation = await taskScroll.evaluate(el => {
    const title = el.querySelector('[data-task-text="title"]').getBoundingClientRect();
    return [el.scrollTop, title.top - el.getBoundingClientRect().top];
  });
  assert(titleLocation[0] > 100 && titleLocation[1] >= 0 && titleLocation[1] < 20, 'The peek title stays readable while scrolling. ' + JSON.stringify(titleLocation));
  await detail.getByRole('button', { name: '打开完整任务', exact: true }).click();
  assert(Math.abs(await taskScroll.evaluate(element => element.scrollTop) - 170) <= 48);
  await detail.getByRole('button', { name: '编辑说明', exact: true }).click();
  await description.fill(handoffDescription + '\n\n补充一段尚未保存的交接说明。');
  await page.getByRole('button', { name: '返回任务预览', exact: true }).click();
  assert.match(await description.inputValue(), /尚未保存/);
  await detail.getByRole('button', { name: '取消', exact: true }).click();
  await detail.getByRole('button', { name: '收起说明', exact: true }).click();
  await page.evaluate(() => window.workApp.setTheme('dark'));
  await page.locator('html[data-theme="dark"]').waitFor({ state: 'attached' });
  await page.setViewportSize({ width: 960, height: 780 });
  await taskScroll.evaluate(element => { element.scrollTop = 0; });
  await page.mouse.move(760, 70);
  await capture('05-task-detail-narrow-dark');
  assert(await taskScroll.evaluate(element => element.scrollWidth <= element.clientWidth));
  await page.evaluate(() => window.workApp.setTheme('light'));
  await page.setViewportSize({ width: 1440, height: 900 });
  await detail.getByRole('button', { name: '打开完整任务', exact: true }).click();
  await taskScroll.evaluate(element => { element.scrollTop = 0; });
  assert.deepEqual(await detail.locator('[data-task-content]').evaluateAll(regions => regions.map(region => region.dataset.taskContent)), ['progress', 'requirements']);
  await capture('06-subtasks-and-requirements');
  const children = detail.getByRole('region', { name: '子任务', exact: true });
  await children.getByRole('button', { name: child.title, exact: true }).click();
  await heading(child.title).waitFor();
  await children.getByRole('button', { name: leaf.title, exact: true }).click();
  await heading(leaf.title).waitFor();
  await back();
  await heading(child.title).waitFor();
  await back();
  await heading(parent.title).waitFor();
  const childEditor = page.getByRole('dialog', { name: '新建任务', exact: true });
  const newTask = page.getByRole('complementary', { name: '事项导航', exact: true }).getByRole('button', { name: '新建事项', exact: true });
  assert.equal(await children.getByRole('button', { name: '添加子任务', exact: true }).count(), 0);
  for (const title of ['打印签到标牌', '准备志愿者名单']) {
    await newTask.click();
    await page.getByRole('dialog', { name: '新建事项' }).getByRole('button', { name: '新建任务', exact: true }).click();
    const projectField = childEditor.getByRole('button', { name: '项目', exact: true });
    if (!(await projectField.textContent()).includes(project.name)) {
      await projectField.click();
      await page.getByRole('listbox', { name: '项目', exact: true }).getByRole('option', { name: project.name, exact: true }).click();
    }
    await childEditor.locator('summary').getByText('更多属性', { exact: true }).click();
    await childEditor.getByRole('button', { name: '父任务', exact: true }).click();
    await page.getByRole('listbox', { name: '父任务', exact: true }).getByRole('option', { name: parent.title, exact: true }).click();
    await childEditor.getByText(`父任务 · ${parent.title}`, { exact: true }).waitFor();
    assert(await childEditor.getByRole('button', { name: '项目', exact: true }).isDisabled());
    const childTitle = childEditor.getByRole('textbox', { name: '标题', exact: true });
    await childTitle.fill(title);
    if (title === '打印签到标牌') await capture('04-subtask-create-form');
    await childTitle.press('Enter');
    await childEditor.waitFor({ state: 'hidden' });
    await children.getByRole('button', { name: title, exact: true }).waitFor();
  }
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
  await taskScroll.evaluate(element => { element.scrollTop = 0; });
  await capture('07-multiple-subtasks');

  await more.click();
  await page.getByRole('menu', { name: '任务操作', exact: true }).getByRole('menuitem', { name: '高级执行设置', exact: true }).click();
  await detail.locator('summary').filter({ hasText: '交付后审核' }).click();
  const review = detail.getByRole('form', { name: '交付后审核', exact: true });
  await review.getByLabel('交付后审核执行器').selectOption('internal');
  const humanAcceptance = review.getByRole('checkbox', { name: '复核后由我验收' });
  assert.equal(await humanAcceptance.isChecked(), false);
  await humanAcceptance.check();
  await review.getByLabel('本轮指令').fill('核对交接清单并报告证据');
  const [savedReview] = await Promise.all([
    page.waitForResponse(response => response.url() === 'beings://desktop/api/work/items/' + parent.id + '/automation' && response.request().method() === 'POST'),
    review.getByRole('button', { name: '保存审核设置' }).click(),
  ]);
  assert.equal(savedReview.status(), 200);
  assert.equal(savedReview.request().postDataJSON().handoff.requireHumanAcceptance, true);
  assert.equal((await savedReview.json()).handoff.requireHumanAcceptance, true);
  assert.equal((await read(parent.id)).handoff.requireHumanAcceptance, true);

  const clickDelete = async () => {
    await more.click();
    await page.getByRole('menu', { name: '任务操作', exact: true }).getByRole('menuitem', { name: '删除任务', exact: true }).click();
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
