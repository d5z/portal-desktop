import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

export async function runWorkNavigationOverview({ page, baseline, reopen }) {
  const output = path.resolve('test-results/uiux', baseline ? 'before' : 'after');
  await mkdir(output, { recursive: true });
  const capture = filename => page.screenshot({ path: path.join(output, filename + '.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: '事项', exact: true }).click();
  const split = page.locator('#toggle-split-chat');
  if (await split.getAttribute('aria-expanded') === 'true') await split.click();
  const { goal, emptyGoal, project, empty, linkedTask, longName } = await page.evaluate(async () => {
    const work = window.workApp.work;
    const createGoal = (title, outcome = '') => work.workRequest('goals', 'POST', { title, outcome });
    const createProject = (name, goalId) => work.workRequest('projects', 'POST', { name, goalId }, 'subagent');
    const task = fields => work.workRequest('items', 'POST', fields);
    const goal = await createGoal('把社区开放日办成能独立参加的活动', '让第一次来的访客也能独立找到入口、了解议程并完成签到。');
    const emptyGoal = await createGoal('下一季社区活动');
    const longName = '访客签到与现场桌面指引的准备及验证计划';
    const project = await createProject(longName, goal.id);
    const empty = await createProject('活动结束后的反馈整理', goal.id);
    const other = await createProject('社区长期运营资料');
    const parent = await task({ title: '确认一楼入口和签到安排', projectId: project.id, stage: 'done', goalIds: [goal.id] });
    await task({ title: '打印签到桌标识并在现场核对', projectId: project.id, stage: 'review' });
    await task({ title: '临时入口备选方案', projectId: project.id, stage: 'cancelled' });
    await task({ title: '整理交通说明', projectId: project.id, parentId: parent.id });
    await task({ title: '记录市区报名反馈', stage: 'blocked', goalIds: [goal.id] });
    const linkedTask = await task({ title: '记录往次活动的报名渠道', projectId: other.id, goalIds: [goal.id] });
    for (let index = 1; index <= 12; index++) {
      const extra = await createProject('活动筹备资料 ' + String(index).padStart(2, '0'));
      await task({ title: '校对筹备记录 ' + index, projectId: extra.id });
    }
    await work.refresh();
    return { goal, emptyGoal, project, empty, linkedTask, longName };
  });
  const tree = page.getByRole('navigation', { name: '项目列表' });
  const projectRow = name => tree.getByRole('button', { name, exact: true });
  const nav = page.getByRole('navigation', { name: '事项视图' });
  const openGoal = goal => page.getByRole('region', { name: '目标列表' }).locator('[data-work-goal="' + goal.id + '"]')
    .getByRole('button', { name: goal.title, exact: true }).click();
  await nav.getByRole('button', { name: '目标', exact: true }).click();
  await openGoal(goal);
  const goalOverview = page.getByRole('region', { name: '目标总览' });
  await goalOverview.getByRole('heading', { name: goal.title, exact: true }).waitFor();
  const related = page.getByRole('region', { name: '直接支持的任务' }).locator('[data-work-item="' + linkedTask.id + '"]');
  await related.waitFor();
  assert.match(await goalOverview.getByRole('progressbar').getAttribute('aria-valuetext'), /1 项已取消/);
  await capture('goal-light');

  await projectRow(longName).click();
  await page.locator('#view-title').getByText(longName, { exact: true }).waitFor();
  const tabs = page.getByRole('navigation', { name: '项目视图' });
  await tabs.getByRole('button', { name: '概览', exact: true }).click();
  const overview = page.getByRole('region', { name: '项目概览' });
  await overview.getByText('2 项计入进度').waitFor();
  await overview.getByRole('button', { name: '查看已取消任务，1 项', exact: true }).click();
  const cancelled = overview.getByRole('region', { name: '已取消任务', exact: true });
  await cancelled.getByRole('button', { name: '临时入口备选方案', exact: true }).waitFor();
  assert.equal(await cancelled.locator('[data-work-item]').count(), 1);
  await overview.getByRole('button', { name: '清除进度筛选', exact: true }).click();
  await capture('project-overview-light');

  await projectRow(longName).hover();
  if (baseline) {
    await tree.getByRole('button', { name: '展开 ' + longName + ' 的任务' }).click();
    await tree.getByRole('button', { name: '确认一楼入口和签到安排', exact: true }).waitFor();
  } else {
    assert.equal(await tree.locator('[aria-expanded], [data-work-tree-item]').count(), 0);
  }
  assert.equal(await page.locator('#view-title').textContent(), longName);
  await projectRow(longName).click({ button: 'right' });
  const projectMenu = page.getByRole('menu', { name: '项目操作' });
  await projectMenu.getByRole('menuitem', { name: '重命名项目', exact: true }).waitFor();
  if (!baseline) assert.equal(await projectMenu.getByRole('menuitem', { name: /展开项目|收起项目/ }).count(), 0);
  await page.keyboard.press('Escape');
  if (!baseline) {
    const sidebar = page.getByRole('complementary', { name: '事项导航', exact: true });
    await sidebar.getByRole('button', { name: '事项侧栏操作', exact: true }).click();
    await page.getByRole('button', { name: '查找项目或任务', exact: true }).click();
    const searchProjects = sidebar.getByRole('searchbox', { name: '查找项目、任务或分支' });
    await searchProjects.fill('签到桌标识');
    await sidebar.getByRole('navigation', { name: '项目与任务搜索结果' })
      .getByRole('button', { name: '打印签到桌标识并在现场核对', exact: true }).waitFor();
    await searchProjects.press('Escape');
    await projectRow(longName).waitFor();
    assert.equal(await tree.locator('[data-work-tree-item]').count(), 0);
  }
  await tabs.getByRole('button', { name: '任务', exact: true }).click();
  await page.getByRole('button', { name: '手动新建任务' }).click();
  const editor = page.getByRole('dialog', { name: '新建任务', exact: true });
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await editor.waitFor({ state: 'hidden' });

  const searchToggle = page.getByRole('button', { name: '展开任务搜索' });
  if (await searchToggle.isVisible()) await searchToggle.click();
  const search = page.getByRole('searchbox', { name: '搜索任务', exact: true });
  await search.fill('打印');
  await page.getByRole('button', { name: baseline ? '显示' : '保存的视图', exact: true }).click();
  const views = page.getByRole('dialog', { name: baseline ? '显示设置' : '保存的视图' });
  await views.getByRole('button', { name: '保存当前视图', exact: true }).click();
  await views.getByRole('textbox', { name: '视图名称' }).fill('现场复核');
  await views.getByRole('button', { name: '保存视图', exact: true }).click();
  await views.getByRole('button', { name: '固定视图', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('navigation', { name: '我的视图' }).getByRole('button', { name: '现场复核', exact: true }).waitFor();

  if (!baseline) {
    await tabs.getByRole('button', { name: '执行', exact: true }).click();
    await page.getByRole('group', { name: '执行记录工具栏' }).waitFor();
    assert.equal(await page.locator('#view-title').textContent(), longName);
    await tabs.getByRole('button', { name: '成果', exact: true }).click();
    await page.getByRole('region', { name: '产物列表' }).getByRole('heading', { name: '暂无产物' }).waitFor();
    assert.equal(await page.locator('#view-title').textContent(), longName);
    await page.getByRole('button', { name: '返回上一页', exact: true }).click();
    assert.equal(await tabs.getByRole('button', { name: '执行', exact: true }).getAttribute('aria-current'), 'page');
  }

  await projectRow(empty.name).click();
  await tabs.getByRole('button', { name: '概览', exact: true }).click();
  await overview.getByText('暂无直属任务。').waitFor();
  await page.evaluate(() => window.workApp.setTheme('dark'));
  await page.locator('html[data-theme="dark"]').waitFor({ state: 'attached' });
  await page.setViewportSize({ width: 820, height: 720 });
  await capture('empty-project-dark');
  assert(await overview.evaluate(node => node.scrollWidth <= node.clientWidth + 1));

  if (!baseline) {
    const restarted = await reopen();
    await restarted.setViewportSize({ width: 1440, height: 900 });
    await restarted.waitForFunction(() => !!window.workApp);
    const workButton = restarted.getByRole('button', { name: '事项', exact: true });
    if (!await restarted.getByRole('region', { name: '工作对话', exact: true }).isVisible()) await workButton.click();
    await restarted.waitForFunction(() => !!window.workApp.work.endpoint);
    const restartedSplit = restarted.locator('#toggle-split-chat');
    if (await restartedSplit.getAttribute('aria-expanded') === 'true') await restartedSplit.click();
    const saved = await restarted.evaluate(() => window.workApp.work.savedTaskViews.find(view => view.name === '现场复核'));
    assert.equal(saved?.settings.search, '打印');
    assert.equal(saved?.pinned, true);
    const favorites = restarted.getByRole('navigation', { name: '我的视图' });
    await favorites.getByRole('button', { name: '现场复核', exact: true }).click();
    assert.equal(await restarted.getByRole('searchbox', { name: '搜索任务' }).inputValue(), '打印');
    await restarted.getByRole('button', { name: '打印签到桌标识并在现场核对', exact: true }).waitFor();
  }
  assert.equal(project.name, longName);
  assert.equal(emptyGoal.title, '下一季社区活动');
  console.log('PASS native Goal navigation, Project overview and progress filter, flat project navigation with search, dark layout and persisted view');
}
