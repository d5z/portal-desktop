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
  assert.equal(await detail.getByRole('button', { name: '执行设置与编排', exact: true }).getAttribute('aria-expanded'), 'false');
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
  await detail.getByRole('img', { name: '已完成', exact: true }).waitFor();
  assert.equal((await read(simple.id)).stage, 'done');
  assert.deepEqual((await read(simple.id)).runIds, []);
  await detail.getByRole('button', { name: '任务状态', exact: true }).click();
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
  const sidebar = page.getByRole('complementary', { name: '事项导航', exact: true });
  const currentNav = sidebar.locator('[aria-current="page"]');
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
  await detail.evaluate(element => { element.scrollTop = 170; });
  await detail.getByRole('button', { name: '打开完整任务', exact: true }).click();
  assert(Math.abs(await detail.evaluate(element => element.scrollTop) - 170) <= 48);
  await detail.getByRole('button', { name: '编辑说明', exact: true }).click();
  await description.fill(handoffDescription + '\n\n补充一段尚未保存的交接说明。');
  await page.getByRole('button', { name: '返回任务预览', exact: true }).click();
  assert.match(await description.inputValue(), /尚未保存/);
  await detail.getByRole('button', { name: '取消', exact: true }).click();
  await detail.getByRole('button', { name: '收起说明', exact: true }).click();
  await page.evaluate(() => window.workApp.setTheme('dark'));
  await page.locator('html[data-theme="dark"]').waitFor({ state: 'attached' });
  await page.setViewportSize({ width: 960, height: 780 });
  await detail.evaluate(element => { element.scrollTop = 0; });
  await page.mouse.move(760, 70);
  await capture('05-task-detail-narrow-dark');
  assert(await detail.evaluate(element => element.scrollWidth <= element.clientWidth));
  await page.evaluate(() => window.workApp.setTheme('light'));
  await page.setViewportSize({ width: 1440, height: 900 });
  await detail.getByRole('button', { name: '打开完整任务', exact: true }).click();
  await detail.evaluate(element => { element.scrollTop = 0; });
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
  const newTask = page.getByRole('complementary', { name: '事项导航', exact: true }).getByRole('button', { name: '新建任务', exact: true });
  assert.equal(await children.getByRole('button', { name: '添加子任务', exact: true }).count(), 0);
  for (const title of ['打印签到标牌', '准备志愿者名单']) {
    await newTask.click();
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
  await detail.evaluate(element => { element.scrollTop = 0; });
  await capture('07-multiple-subtasks');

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
  console.log('PASS standalone lifecycle, editor concurrency, task peek, nested creation, Goal relations and delete preservation');
}
