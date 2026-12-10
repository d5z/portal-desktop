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
  console.log('PASS standalone lifecycle, editor concurrency, task peek, nested creation, Goal relations and delete preservation');
}
