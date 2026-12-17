import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function runWorkNavigationOverview({ page, root, baseline, reopen }) {
  const output = path.resolve('test-results/uiux', baseline ? 'before' : 'sidebar-context');
  await mkdir(output, { recursive: true });
  const capture = filename => page.screenshot({ path: path.join(output, filename + '.png'), animations: 'disabled' });
  let manualProjectOrder;
  let namedProjectOrder;
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('button', { name: '事项', exact: true }).click();
  const split = page.locator('#toggle-split-chat');
  if (await split.getAttribute('aria-expanded') === 'true') await split.click();
  const { goal, emptyGoal, project, empty, linkedTask, unassignedTask, completedUnassigned, longName } = await page.evaluate(async () => {
    const work = window.workApp.work;
    const createGoal = (title, outcome = '', acceptanceCriteria = []) => work.workRequest('goals', 'POST', { title, outcome, acceptanceCriteria });
    const createProject = (name, goalId) => work.workRequest('projects', 'POST', { name, goalId }, 'subagent');
    const task = fields => work.workRequest('items', 'POST', fields);
    const goal = await createGoal('把社区开放日办成能独立参加的活动', '让第一次来的访客也能独立找到入口、了解议程并完成签到。', ['第一次到场的访客可按指引完成签到。']);
    const emptyGoal = await createGoal('下一季社区活动');
    const longName = '访客签到与现场桌面指引的准备及验证计划';
    const project = await createProject(longName, goal.id);
    const empty = await createProject('活动结束后的反馈整理', goal.id);
    const other = await createProject('社区长期运营资料');
    const parent = await task({ title: '确认一楼入口和签到安排', projectId: project.id, stage: 'done', goalIds: [goal.id] });
    await task({ title: '打印签到桌标识并在现场核对', projectId: project.id, stage: 'review' });
    await task({ title: '临时入口备选方案', projectId: project.id, stage: 'cancelled' });
    await task({ title: '整理交通说明', projectId: project.id, parentId: parent.id });
    const unassignedTask = await task({ title: '记录市区报名反馈', description: '汇总报名表上的联系方式', stage: 'blocked', goalIds: [goal.id] });
    const completedUnassigned = await task({ title: '核对公开报名链接', stage: 'done' });
    const linkedTask = await task({ title: '记录往次活动的报名渠道', stage: 'done', projectId: other.id, goalIds: [goal.id] });
    await work.workRequest('items/' + linkedTask.id + '/artifacts', 'POST', { value: 'https://example.org/entrance-note' });
    for (let index = 1; index <= 12; index++) {
      const extra = await createProject('活动筹备资料 ' + String(index).padStart(2, '0'));
      await task({ title: '校对筹备记录 ' + index, projectId: extra.id });
    }
    await work.refresh();
    return { goal, emptyGoal, project, empty, linkedTask, unassignedTask, completedUnassigned, longName };
  });
  const tree = page.getByRole('navigation', { name: '项目列表' });
  const projectRow = name => tree.getByRole('button', { name, exact: true });
  const nav = page.getByRole('navigation', { name: '事项视图' });
  const sidebar = page.getByRole('complementary', { name: '事项导航', exact: true });
  const assertSelected = async name => {
    const selected = sidebar.locator('[aria-current="page"]');
    assert.equal(await selected.count(), 1);
    assert.equal(await selected.getByText(name, { exact: true }).count(), 1);
  };
  const actions = page.getByRole('dialog', { name: '更多事项操作', exact: true });
  const projectMenu = page.getByRole('menu', { name: '项目操作', exact: true });
  const openActions = () => page.getByRole('button', { name: '更多事项操作', exact: true }).click();
  const assertGlobalActions = async () => {
    await openActions();
    await actions.waitFor();
    assert.deepEqual((await actions.getByRole('button').allTextContents()).map(text => text.trim()),
      ['执行记录', '导入 / 同步', '执行器连接']);
  };
  const searchButton = sidebar.getByRole('button', { name: '搜索', exact: true });
  const openGoal = goal => page.getByRole('region', { name: '目标列表' }).locator('[data-work-goal="' + goal.id + '"]')
    .getByRole('button', { name: goal.title, exact: true }).click();
  if (!baseline) {
    await openActions();
    await actions.getByRole('button', { name: '导入 / 同步', exact: true }).click();
    const imports = page.getByRole('region', { name: '选择导入项目和会话', exact: true });
    await imports.waitFor();
    assert.equal(await imports.getByRole('searchbox').count(), 0);
    await searchButton.click();
    const search = sidebar.getByRole('searchbox', { name: '搜索事项', exact: true });
    await search.fill('没有匹配的导入关键词');
    await imports.getByText('没有匹配的项目或会话', { exact: true }).waitFor();
    await imports.getByRole('button', { name: '清除筛选', exact: true }).click();
    assert.equal(await search.inputValue(), '');
    await imports.getByRole('button', { name: '取消', exact: true }).click();
    await searchButton.click();
  }
  await nav.getByRole('button', { name: '目标', exact: true }).click();
  if (!baseline) {
    const goalTools = page.getByRole('group', { name: '目标视图工具栏', exact: true });
    await goalTools.getByRole('button', { name: '筛选目标状态', exact: true }).waitFor();
    await goalTools.getByRole('button', { name: '目标显示选项', exact: true }).waitFor();
    assert.equal(await goalTools.getByRole('button').count(), 2);
    await sidebar.getByRole('button', { name: '新建事项', exact: true }).click();
    await page.getByRole('dialog', { name: '新建事项' }).getByRole('button', { name: '新建目标', exact: true }).click();
    const newGoal = page.getByRole('dialog', { name: '新建目标', exact: true });
    await newGoal.getByRole('button', { name: '取消', exact: true }).click();
    await newGoal.waitFor({ state: 'hidden' });
    await searchButton.click();
    const search = sidebar.getByRole('searchbox', { name: '搜索事项', exact: true });
    await search.fill('开放日');
    const matches = sidebar.getByRole('region', { name: '匹配目标' });
    await matches.getByRole('button', { name: goal.title, exact: true }).waitFor();
    await capture('sidebar-search-goal');
    await search.press('Escape');
    await searchButton.click();
    await capture('goal-compact-list');
  }
  await openGoal(goal);
  const goalOverview = page.getByRole('region', { name: '目标总览' });
  const goalWorkSection = page.getByRole('region', { name: '关联工作', exact: true });
  await goalOverview.getByRole('heading', { name: goal.title, exact: true }).waitFor();
  if (!baseline) assert.equal(await page.getByRole('button', { name: '新建目标', exact: true }).count(), 0);
  const related = page.getByRole('region', { name: '直接支持的任务' }).locator('[data-work-item="' + linkedTask.id + '"]');
  await related.waitFor();
  if (!baseline) {
    assert.equal(await goalOverview.getByRole('progressbar').count(), 0);
    assert.equal(await goalOverview.getByRole('button', { name: /添加关联工作|目标状态|直接支持的任务/ }).count(), 0);
    const total = goalWorkSection.getByRole('group', { name: '任务进度', exact: true }).getByRole('progressbar');
    assert.match(await total.getAttribute('aria-valuetext'), /1 项已取消/);
    const projects = page.getByRole('region', { name: '关联项目', exact: true });
    const projectRing = projects.getByRole('progressbar');
    assert.match(await projectRing.getAttribute('aria-valuetext'), /1 项已取消/);
    assert.equal((await projectRing.textContent()).trim(), '');
    await capture('goal-detail-related-work');
    const openDisplay = () => goalWorkSection.getByRole('button', { name: '显示目标任务', exact: true }).click();
    const display = page.getByRole('dialog', { name: '显示目标任务', exact: true });
    await openDisplay();
    await display.getByRole('radio', { name: '看板', exact: true }).click();
    await page.getByRole('region', { name: '任务看板', exact: true }).waitFor();
    assert.equal(await projects.getByRole('button', { name: `展开 ${longName} 的任务` }).count(), 0);
    await openDisplay();
    await display.getByRole('radio', { name: '列表', exact: true }).click();
    await related.waitFor();
    const edit = goalOverview.locator('header').getByRole('button', { name: '编辑目标', exact: true });
    await edit.waitFor();
    assert.equal(await page.getByRole('button', { name: '编辑目标', exact: true }).count(), 1);
    await capture('goal-detail-edit-entry');
    await edit.click();
    const editor = page.getByRole('dialog', { name: '编辑目标', exact: true });
    assert.equal(await editor.getByRole('textbox', { name: '标题', exact: true }).inputValue(), goal.title);
    await editor.getByRole('button', { name: '取消', exact: true }).click();
    await editor.waitFor({ state: 'hidden' });
    await goalOverview.getByRole('button', { name: '目标操作', exact: true }).click();
    await page.getByRole('menu', { name: '目标操作', exact: true }).getByRole('menuitem', { name: '删除目标', exact: true }).waitFor();
    await page.keyboard.press('Escape');
    const goalDetail = page.getByRole('region', { name: '事项目标', exact: true });
    const goalHistory = goalDetail.getByRole('button', { name: '历史与高级操作', exact: true });
    const goalVersions = goalDetail.getByRole('region', { name: '目标版本记录', exact: true });
    await goalHistory.click();
    assert.equal(await goalVersions.count(), 0);
    await goalHistory.click();
    const fullCriterion = '现场签到指引（必选，活动负责人）：使用入口标识完成签到。通过条件：第一次到场的访客能自行走完整个流程，无需额外询问。';
    await page.evaluate(async ({ goal, fullCriterion }) => {
      const work = window.workApp.work;
      await work.saveGoal(goal.id, { outcome: '独立找到签到点。' }, goal.version);
      await work.saveGoal(goal.id, { acceptanceCriteria: [fullCriterion] }, goal.version + 1);
    }, { goal, fullCriterion });
    const criteria = goalDetail.getByRole('region', { name: '验收条件', exact: true });
    await criteria.getByText('第一次到场的访客能自行走完整个流程，无需额外询问。', { exact: false }).waitFor();
    assert.equal(await criteria.getByRole('button').count(), 0);
    await goalHistory.click();
    await goalVersions.getByText('独立找到签到点。', { exact: true }).waitFor();
    await goalVersions.getByRole('combobox', { name: '查看目标历史版本' }).selectOption('1');
    await goalVersions.getByText(goal.outcome, { exact: true }).waitFor();
    await goalVersions.getByText(goal.acceptanceCriteria[0], { exact: true }).waitFor();
    await goalVersions.scrollIntoViewIfNeeded();
    await capture('goal-history-single-disclosure');
    await goalHistory.click();
    const expand = projects.getByRole('button', { name: `展开 ${longName} 的任务`, exact: true });
    assert.equal(await expand.getAttribute('aria-expanded'), 'false');
    assert.equal(await projects.locator('[data-work-item]').count(), 0);
    const goalResults = page.getByRole('region', { name: '相关成果', exact: true });
    assert.equal(await goalResults.locator('details[open]').count(), 0);
    assert.equal(await goalResults.getByText('entrance-note', { exact: true }).isVisible(), false);
    await goalResults.locator('summary').filter({ hasText: linkedTask.title }).click();
    await goalResults.getByText('entrance-note', { exact: true }).waitFor();
    await goalResults.locator('summary').filter({ hasText: linkedTask.title }).click();
    await capture('goal-light');
    await expand.click();
    await projects.getByRole('button', { name: '确认一楼入口和签到安排', exact: true }).waitFor();
    await capture('goal-project-expanded');
    await expand.click();
    await projects.getByRole('button', { name: longName, exact: true }).click();
    await page.getByRole('tab', { name: '任务', exact: true, selected: true }).waitFor();
    await page.getByRole('button', { name: '返回上一页', exact: true }).click();
    await goalOverview.getByRole('heading', { name: goal.title, exact: true }).waitFor();
  } else await capture('goal-light');

  if (!baseline) {
    const attention = nav.getByRole('button', { name: '待你处理', exact: true });
    await attention.locator('small').waitFor();
    assert(Number(await attention.locator('small').textContent()) > 0);
    assert.equal(await nav.getByRole('button', { name: '成果', exact: true }).locator('small').count(), 0);
    await related.click();
    await page.waitForFunction(id => window.workApp.work.itemId === id, linkedTask.id);
    await assertSelected('目标');
    await attention.click();
    const queue = page.getByRole('region', { name: '待我处理的任务', exact: true });
    const blocked = queue.getByRole('radio', { name: '已阻塞', exact: true });
    await blocked.click();
    await queue.getByRole('button', { name: '打开任务', exact: true }).click();
    await page.waitForFunction(id => window.workApp.work.itemId === id, unassignedTask.id);
    await assertSelected('待你处理');
    await capture('attention-stays-selected-in-detail');
    await nav.getByRole('button', { name: '全部任务', exact: true }).click();
    await attention.click();
    assert.equal(await blocked.getAttribute('aria-checked'), 'true');
    assert.equal(await tree.locator('[data-work-tree-item], [data-work-tree-project][aria-expanded]').count(), 0);
    assert.equal(await tree.locator('[data-work-tree-project]').first().getAttribute('data-work-tree-project'), 'unassigned');
    await projectRow('未分配项目').click();
    await assertSelected('未分配项目');
    assert.equal(await page.locator('#view-title').textContent(), '未分配项目');
    await assertGlobalActions();
    await capture('work-actions-unassigned');
    await page.keyboard.press('Escape');
    await projectRow('未分配项目').click({ button: 'right' });
    await projectMenu.getByRole('menuitem', { name: '打开项目', exact: true }).waitFor();
    assert.equal(await projectMenu.getByRole('menuitem', { name: '新建任务', exact: true }).count(), 0);
    assert.equal(await projectMenu.getByRole('menuitem', { name: /删除项目|重命名项目|关联文件夹/ }).count(), 0);
    await page.keyboard.press('Escape');
    const taskTools = page.getByRole('group', { name: '任务视图工具栏', exact: true });
    assert.equal(await taskTools.getByRole('button').count(), 2);
    await sidebar.getByRole('button', { name: '新建事项', exact: true }).click();
    await page.getByRole('dialog', { name: '新建事项' }).getByRole('button', { name: '新建任务', exact: true }).click();
    const unassignedEditor = page.getByRole('dialog', { name: '新建任务', exact: true });
    await unassignedEditor.getByRole('button', { name: '项目', exact: true }).getByText('未分配项目', { exact: true }).waitFor();
    await unassignedEditor.getByRole('button', { name: '取消', exact: true }).click();
    const list = page.getByRole('region', { name: '任务列表', exact: true });
    const taskRow = list.locator(`[data-work-item="${unassignedTask.id}"]`);
    const sessionRow = list.locator('[data-work-item="sub_failed"]');
    await taskRow.waitFor();
    await sessionRow.waitFor();
    const completedRow = list.locator(`[data-work-item="${completedUnassigned.id}"]`);
    await completedRow.waitFor();
    assert.equal(await list.locator(`[data-work-item="${linkedTask.id}"]`).count(), 0);
    assert.equal(await tree.locator('[data-work-tree-item], [data-work-tree-project][aria-expanded]').count(), 0);
    await page.mouse.move(720, 450);
    await capture('unassigned-project-flat');
    const detail = page.getByRole('region', { name: '任务详情', exact: true });
    await sessionRow.click();
    await detail.getByRole('region', { name: '阻塞原因', exact: true }).waitFor();
    assert.equal(await page.evaluate(() => window.workApp.work.selectedId), '');
    await detail.getByRole('button', { name: '查看执行', exact: true }).click();
    await page.waitForFunction(() => window.workApp.work.selectedId === 'sub_failed');
    await page.getByRole('button', { name: '返回任务详情', exact: true }).click();
    await detail.getByRole('button', { name: '关闭任务预览', exact: true }).click();
    await taskRow.click();
    await page.waitForFunction(id => window.workApp.work.itemId === id, unassignedTask.id);
    await detail.getByRole('button', { name: '关闭任务预览', exact: true }).waitFor({ timeout: 3000 });
    assert.equal(await page.evaluate(() => window.workApp.work.projectId), 'unassigned');
    await detail.getByRole('button', { name: '关闭任务预览', exact: true }).click();
    await page.locator(`[data-work-item="${unassignedTask.id}"]`).waitFor();

    await taskRow.click({ button: 'right' });
    const taskMenu = page.getByRole('menu', { name: '任务操作', exact: true });
    await taskMenu.getByRole('menuitem', { name: '复制任务 ID', exact: true }).waitFor();
    assert.equal(await taskMenu.getByRole('menuitem', {
      name: /^(预览|打开完整详情|设置负责人|上移|下移|分享状态给其他 Being|复制链接)$/,
    }).count(), 0);
    await page.keyboard.press('Escape');
    await taskRow.click();
    await detail.getByRole('button', { name: '打开完整任务', exact: true }).click();
    await page.getByRole('button', { name: '任务操作', exact: true }).click();
    await page.getByRole('menu', { name: '任务操作', exact: true }).getByRole('menuitem', { name: '高级执行设置', exact: true }).click();
    const settings = detail.getByRole('region', { name: '执行设置', exact: true });
    await settings.getByRole('button', { name: '配置执行器与环境', exact: true }).click();
    const editor = page.getByRole('dialog', { name: '配置执行器与环境', exact: true });
    const workspace = editor.getByRole('combobox', { name: '工作区', exact: true });
    assert.equal(await workspace.locator('option:checked').textContent(), '任务工作目录');
    assert.equal(await workspace.locator('option[value="isolated"]').evaluate(option => option.disabled), true);
    await editor.getByRole('button', { name: '取消', exact: true }).click();
    assert.equal(await settings.getByRole('button', { name: /^(编辑执行计划|任务编排)$/ }).count(),0);
    await page.evaluate(() => {
      const app = window.workApp;
      const draft = app.draftWorkMessage;
      app.draftWorkMessage = async message => { window.canvasDraft = message; app.draftWorkMessage = draft; };
    });
    await settings.getByRole('button', {name:'起草办理方案',exact:true}).click();
    const draft = await page.evaluate(() => window.canvasDraft);
    assert(draft.includes(unassignedTask.id + '#plan'));
    assert(!draft.includes('项目：'));
  }

  await projectRow(longName).click();
  await page.locator('#view-title').getByText(longName, { exact: true }).waitFor();
  if (!baseline) {
    const projectMaterials = page.getByRole('region', { name: '项目资料与成果', exact: true });
    assert.equal(await page.getByRole('button', { name: '添加资料到任务', exact: true }).count(), 0);
    assert.equal(await projectMaterials.count(), 0);
    await capture('project-task-list-no-material-action');
    await page.getByRole('region', { name: '任务列表', exact: true }).getByRole('button', { name: '打印签到桌标识并在现场核对', exact: true }).click();
    const preview = page.getByRole('region', { name: '任务详情', exact: true });
    await preview.getByRole('button', { name: '打开完整任务' }).click();
    await preview.getByRole('heading', { name: '打印签到桌标识并在现场核对', exact: true }).waitFor();
    await preview.getByRole('button', { name: '添加', exact: true }).click();
    await page.getByRole('option', { name: '添加资料', exact: true }).click();
    await page.getByRole('textbox', { name: '产物链接或路径', exact: true }).fill('https://example.org/check-in');
    await page.getByRole('button', { name: '添加产物', exact: true }).click();
    await preview.getByRole('region', { name: '相关资料', exact: true }).getByText('check-in', { exact: true }).waitFor();
    await assertSelected(longName);
    await page.getByRole('button', { name: '返回上一页', exact: true }).click();
    const materialsDirectory = path.join(root, 'project-materials');
    await mkdir(materialsDirectory);
    await writeFile(path.join(materialsDirectory, '签到说明.html'), '<!doctype html><meta charset="utf-8"><h1>现场签到预览</h1>');
    await page.evaluate(async ({ projectId, directory }) => {
      const work = window.workApp.work;
      const owner = work.snapshot.items.find(item => item.title === '打印签到桌标识并在现场核对');
      await work.workRequest('projects/' + projectId, 'PATCH', { directory }, 'subagent');
      await work.workRequest('items/' + owner.id + '/artifacts', 'POST', { value: '签到说明.html' });
      await work.refresh();
    }, { projectId: project.id, directory: materialsDirectory });
    await projectMaterials.locator('summary').click();
    await projectMaterials.getByText('check-in', { exact: true }).waitFor();
    const local = projectMaterials.getByRole('button', { name: '签到说明.html', exact: true });
    const localRow = local.locator('xpath=ancestor::li[1]');
    const sourceTask = localRow.getByRole('button', { name: '查看来源任务「打印签到桌标识并在现场核对」', exact: true });
    await local.hover({ position: { x: 60, y: 16 } });
    await localRow.locator('button[data-local-file]:hover').waitFor({ state: 'attached' });
    assert.equal(await local.locator('[data-work-icon="open"]').count(), 0);
    assert.equal(await local.evaluate(button => getComputedStyle(button).backgroundColor), 'rgba(0, 0, 0, 0)');
    assert.notEqual(await localRow.evaluate(row => getComputedStyle(row).backgroundColor), 'rgba(0, 0, 0, 0)');
    await capture('project-material-file-hover');
    await local.click();
    await page.frameLocator('iframe[title="HTML 文件预览"]').getByRole('heading', { name: '现场签到预览', exact: true }).waitFor();
    assert.deepEqual(await page.evaluate(() => [window.workApp.work.projectId, window.workApp.work.itemId]), [project.id, '']);
    await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
    await sourceTask.click();
    await preview.getByRole('button', { name: '关闭任务预览', exact: true }).waitFor();
    await assertSelected(longName);
    assert(await local.isVisible());
    await capture('project-material-source-preview');
    await preview.getByRole('button', { name: '关闭任务预览', exact: true }).click();
    assert(await sourceTask.evaluate(button => document.activeElement === button));
  }
  const tabs = page.getByRole(baseline ? 'navigation' : 'tablist', { name: '项目视图' });
  const overviewTab = tabs.getByRole(baseline ? 'button' : 'tab', { name: '概览', exact: true });
  if (baseline) await overviewTab.click();
  else await tabs.getByRole('tab', { name: '任务', exact: true }).press('ArrowRight');
  const overview = page.getByRole('region', { name: '项目概览' });
  await overview.getByText(baseline ? '2 项计入进度' : '1 / 2 项已完成', { exact: true }).waitFor();
  if (!baseline) {
    const settings = overview.locator('details').filter({ hasText: '项目设置' });
    assert.equal(await settings.getAttribute('open'), null);
    assert.equal(await overview.getByRole('region', { name: '当前工作', exact: true }).locator('[data-work-item]').count(), 1);
    await settings.locator('summary').click();
    await settings.getByRole('button', { name: '复制项目目录', exact: true }).waitFor();
    assert.equal(await settings.getByRole('button', { name: /移动任务|执行会话|修改目标/ }).count(), 0);
    await capture('project-settings-compact');
    await settings.locator('summary').click();
    const settingsButton = overview.getByRole('button', { name: '项目设置操作', exact: true });
    const settingsMenu = overview.getByRole('dialog', { name: '项目设置操作', exact: true });
    await settingsButton.click();
    await settingsMenu.getByRole('button', { name: '修改目标', exact: true }).waitFor();
    await capture('project-settings-menu');
    await settingsMenu.getByRole('button', { name: '项目执行设置', exact: true }).click();
    const projectSettings = page.getByRole('dialog', {name:'项目执行设置',exact:true});
    await projectSettings.getByText(longName, {exact:true}).waitFor();
    assert.equal(await projectSettings.getByLabel('项目',{exact:true}).count(),0);
    await projectSettings.getByRole('button', { name:'关闭',exact:true }).click();
    await settingsButton.click();
    await settingsMenu.getByRole('button', { name: '移动任务', exact: true }).click();
    const moveTask = page.getByRole('dialog', { name: '移动已有任务', exact: true });
    await moveTask.getByRole('button', { name: '取消', exact: true }).click();
  }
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
    assert.equal(await tree.locator('[data-work-tree-project][aria-expanded]').count(), 0);
    const title = projectRow(longName);
    const label = title.locator('span');
    const row = title.locator('..');
    const more = tree.getByRole('button', { name: longName + ' 的更多项目操作', exact: true });
    const labelWidth = (await label.boundingBox()).width;
    assert.equal((await title.boundingBox()).width, (await row.boundingBox()).width);
    const hoverColor = await row.evaluate(element => getComputedStyle(element).backgroundColor);
    await page.mouse.down();
    assert.notEqual(await row.evaluate(element => getComputedStyle(element).backgroundColor), hoverColor);
    await page.mouse.move(800, 400);
    await page.mouse.up();
    await title.evaluate(button => button.blur());
    assert.equal(await more.evaluate(button => getComputedStyle(button).opacity), '0');
    assert.equal(await label.evaluate(element => getComputedStyle(element).maskImage), 'none');
    await title.press('Tab');
    assert(await more.evaluate(button => button === document.activeElement && getComputedStyle(button).opacity === '1'));
    assert.notEqual(await label.evaluate(element => getComputedStyle(element).maskImage), 'none');
    assert.equal((await label.boundingBox()).width, labelWidth);
  }
  assert.equal(await page.locator('#view-title').textContent(), longName);
  assert.equal(await projectRow(longName).getAttribute('title'), longName);
  assert(await projectRow(longName).locator('span').evaluate(span => span.scrollWidth > span.clientWidth));
  await projectRow(longName).click({ button: 'right' });
  await projectMenu.getByRole('menuitem', { name: '重命名项目', exact: true }).waitFor();
  if (!baseline) {
    assert.equal(await projectMenu.getByRole('menuitem', { name: /展开项目|收起项目/ }).count(), 0);
    await page.mouse.move(800, 400);
    const more = tree.getByRole('button', { name: longName + ' 的更多项目操作', exact: true });
    assert.equal(await more.getAttribute('aria-expanded'), 'true');
    assert.equal(await more.evaluate(button => getComputedStyle(button).opacity), '1');
  }
  await page.keyboard.press('Escape');
  if (!baseline) {
    await projectRow(empty.name).click({ button: 'right' });
    await projectMenu.getByRole('menuitem', { name: '重命名项目', exact: true }).click();
    const renameProject = page.getByRole('dialog', { name: '重命名项目', exact: true });
    await renameProject.getByRole('textbox', { name: '项目名称' }).fill('活动反馈归档');
    await renameProject.getByRole('button', { name: '保存名称', exact: true }).click();
    await projectRow('活动反馈归档').waitFor();
    empty.name = '活动反馈归档';
    await searchButton.click();
    const searchProjects = sidebar.getByRole('searchbox', { name: '搜索事项' });
    const searchResults = sidebar.getByRole('navigation', { name: '事项搜索结果' });
    await searchProjects.fill(longName);
    await searchResults.getByRole('region', { name: '匹配项目' }).getByRole('button', { name: longName, exact: true }).waitFor();
    await searchProjects.fill('签到桌标识');
    await searchResults.getByRole('button', { name: '打印签到桌标识并在现场核对', exact: true }).waitFor();
    await searchProjects.fill(unassignedTask.title);
    await searchResults.getByRole('button', { name: unassignedTask.title, exact: true }).click();
    await page.waitForFunction(id => window.workApp.work.itemId === id, unassignedTask.id);
    assert.equal(await page.evaluate(() => window.workApp.work.projectId), project.id);
    await searchProjects.fill('检查模型连接与响应');
    await searchResults.getByRole('region', { name: '匹配执行会话' }).locator('[data-work-tree-item="sub_failed"]').waitFor();
    await searchProjects.fill('这个词没有任何匹配');
    await searchResults.getByText('没有搜索结果', { exact: true }).waitFor();
    const clear = sidebar.getByRole('button', { name: '清除搜索', exact: true });
    assert.equal(await clear.count(), 1);
    await clear.click();
    await projectRow(longName).click();
    await projectRow('未分配项目').waitFor();
    await assertSelected(longName);
    assert.equal(await tree.locator('[data-work-tree-item]').count(), 0);
    await assertGlobalActions();
    await capture('work-actions-project');
    await page.keyboard.press('Escape');
    await projectRow(longName).click({ button: 'right' });
    await projectMenu.getByRole('menuitem', { name: '重命名项目', exact: true }).waitFor();
    await projectMenu.getByRole('menuitem', { name: '删除项目', exact: true }).waitFor();
    await capture('project-row-actions');
    await page.keyboard.press('Escape');
  }
  if (baseline) {
    await tabs.getByRole('button', { name: '任务', exact: true }).click();
    await page.getByRole('button', { name: '手动新建任务' }).click();
  } else {
    await sidebar.getByRole('button', { name: '新建事项', exact: true }).click();
    await page.getByRole('dialog', { name: '新建事项' }).getByRole('button', { name: '新建任务', exact: true }).click();
  }
  const editor = page.getByRole('dialog', { name: '新建任务', exact: true });
  if (!baseline) await editor.getByRole('button', { name: '项目', exact: true }).getByText(longName, { exact: true }).waitFor();
  await editor.getByRole('button', { name: '取消', exact: true }).click();
  await editor.waitFor({ state: 'hidden' });

  const search = (baseline ? page : sidebar).getByRole('searchbox', { name: baseline ? '搜索任务' : '搜索事项', exact: true });
  await search.fill('打印');
  if (!baseline) {
    await sidebar.getByRole('button', { name: '在当前任务列表中筛选', exact: true }).click();
    await search.press('Escape');
  }
  const savedView = page.getByRole('navigation', { name: baseline ? '我的视图' : '视图', exact: true }).getByRole('button', { name: '现场复核', exact: true });
  if (baseline) {
    await page.getByRole('button', { name: '显示', exact: true }).click();
    const views = page.getByRole('dialog', { name: '显示设置' });
    await views.getByRole('button', { name: '保存当前视图', exact: true }).click();
    await views.getByRole('textbox', { name: '视图名称' }).fill('现场复核');
    await views.getByRole('button', { name: '保存视图', exact: true }).click();
    await views.getByRole('button', { name: '固定视图', exact: true }).click();
    await page.keyboard.press('Escape');
  } else {
    await page.getByRole('button', { name: '视图', exact: true }).click();
    await page.getByRole('dialog', { name: '视图', exact: true }).getByRole('button', { name: '保存当前视图' }).click();
    const saveView = page.getByRole('form', { name: '新建视图', exact: true });
    await saveView.getByRole('textbox', { name: '视图名称' }).fill('现场复核');
    await saveView.getByRole('button', { name: '创建视图', exact: true }).click();
    assert.equal(await savedView.getAttribute('aria-current'), 'page');
    // Simulate a profile with an older saved view and an explicitly unpinned view.
    await page.evaluate(() => {
      const work = window.workApp.work;
      const key = 'beings:work-task-view-settings:' + work.endpoint;
      const stored = JSON.parse(localStorage.getItem(key));
      const { projectId, settings } = stored.views.find(view => view.name === '现场复核');
      localStorage.setItem(key, JSON.stringify([...stored.views,
        { name: '旧版视图', projectId, settings: { ...settings, search: '打印' } },
        { name: '仅存于菜单', projectId, settings, pinned: false },
      ]));
    });
  }
  await savedView.waitFor();

  if (!baseline) {
    await projectRow(longName).click();
    await tabs.getByRole('tab', { name: '执行', exact: true }).click();
    await page.getByRole('group', { name: '执行记录工具栏' }).waitFor();
    assert.equal(await page.locator('#view-title').textContent(), longName);
    await tabs.getByRole('tab', { name: '成果', exact: true }).click();
    const projectResults = page.getByRole('region', { name: '成果', exact: true });
    const materials = projectResults.getByRole('region', { name: '任务资料', exact: true });
    await materials.getByRole('button', { name: '预览文件：签到说明.html', exact: true }).click();
    await page.frameLocator('iframe[title="HTML 文件预览"]').getByRole('heading', { name: '现场签到预览', exact: true }).waitFor();
    await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
    await materials.getByText('check-in', { exact: true }).waitFor();
    assert.equal(await materials.getByText('entrance-note', { exact: true }).count(), 0);
    await capture('project-results-linked-materials');
    assert.equal(await page.locator('#view-title').textContent(), longName);
    await page.getByRole('button', { name: '返回上一页', exact: true }).click();
    assert.equal(await tabs.getByRole('tab', { name: '执行', exact: true }).getAttribute('aria-selected'), 'true');
    await openActions();
    await actions.getByRole('button', { name: '执行记录', exact: true }).click();
    await page.waitForFunction(() => window.workApp.work.panel === 'sessions' && !window.workApp.work.projectId);
    await page.getByRole('button', { name: '执行记录操作', exact: true }).click();
    await page.getByRole('menu', { name: '执行记录操作', exact: true }).getByRole('menuitem', { name: '固定执行记录', exact: true }).click();
    await sidebar.getByRole('navigation', { name: '视图', exact: true }).getByRole('button', { name: '执行记录', exact: true }).waitFor();
    await nav.getByRole('button', { name: '成果', exact: true }).click();
    await page.getByRole('region', { name: '工作对话', exact: true }).getByRole('region', { name: '成果', exact: true }).waitFor();
  }

  await projectRow(empty.name).click();
  await overviewTab.click();
  if (baseline) await overview.getByText('暂无直属任务。').waitFor();
  else {
    await overview.getByText('项目设置', { exact: true }).waitFor();
    assert.equal(await overview.getByRole('region', { name: '当前工作', exact: true }).count(), 0);
    assert.equal(await overview.getByRole('progressbar').count(), 0);
  }
  if (!baseline) {
    await searchButton.click();
    await page.setViewportSize({ width: 1050, height: 590 });
    const resize = sidebar.getByRole('separator', { name: '调整事项侧栏宽度' });
    const width = Number(await resize.getAttribute('aria-valuenow'));
    await resize.press('ArrowRight');
    assert(Number(await resize.getAttribute('aria-valuenow')) > width);
    const lastProject = projectRow('活动筹备资料 12');
    await lastProject.scrollIntoViewIfNeeded();
    const scroll = await tree.evaluate(element => element.scrollTop);
    const projectOrder = () => tree.locator('[data-work-tree-project]').evaluateAll(rows => rows.map(row => row.dataset.workTreeProject));
    const order = await projectOrder();
    assert(scroll > 0);
    await page.evaluate(async id => {
      const work = window.workApp.work;
      await work.workRequest('items/' + id, 'PATCH', { stage: 'todo' });
      await work.refresh();
    }, unassignedTask.id);
    await assertSelected(empty.name);
    assert.equal(await tree.evaluate(element => element.scrollTop), scroll);
    assert.deepEqual(await projectOrder(), order);
    await capture('many-projects-resized');

    const projectHeading = sidebar.getByRole('heading', { name: '项目', exact: true });
    const displayButton = sidebar.getByRole('button', { name: '项目显示设置', exact: true });
    const displayPopup = page.getByRole('dialog', { name: '项目显示设置', exact: true });
    const sort = displayPopup.getByRole('button', { name: '项目排序', exact: true });
    const sortChoices = page.getByRole('listbox', { name: '项目排序', exact: true });
    const chooseSort = async value => {
      await projectHeading.hover();
      await displayButton.click();
      await sort.click();
      await sortChoices.locator(`[data-value="${value}"]`).click();
      await sortChoices.waitFor({ state: 'hidden' });
      await page.keyboard.press('Escape');
      await displayPopup.waitFor({ state: 'hidden' });
    };
    await page.mouse.move(850, 400);
    assert.equal(await displayButton.evaluate(button => getComputedStyle(button).opacity), '0');
    await projectHeading.hover();
    assert.equal(await displayButton.evaluate(button => getComputedStyle(button).opacity), '1');
    await displayButton.click();
    await sort.click();
    await sortChoices.getByRole('option', { name: '手动排序', exact: true, selected: true }).waitFor();
    await capture('project-sort-menu');
    await page.keyboard.press('Escape');
    await sortChoices.waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape');
    await displayPopup.waitFor({ state: 'hidden' });

    await tree.evaluate(element => { element.scrollTop = 0; });
    const rows = tree.locator('[data-work-tree-project]');
    assert.equal(await rows.first().getAttribute('aria-describedby'), null);
    const dragProject = async (from, toY) => {
      await sidebar.locator('[inert] [data-work-tree-project]').waitFor({ state: 'detached' });
      await tree.evaluate(list => Promise.allSettled(list.getAnimations({ subtree: true }).filter(animation => animation.transitionProperty === 'transform').map(animation => animation.finished)));
      const start = await rows.nth(from).boundingBox();
      const x = start.x + 28;
      await page.mouse.move(x, start.y + 16);
      await page.mouse.down();
      await page.mouse.move(x, toY, { steps: 14 });
      await tree.locator('[data-reordering]').waitFor();
      assert.equal(await tree.locator('[data-reordering] [data-work-tree-project]').getAttribute('data-work-tree-project'), await rows.nth(from).getAttribute('data-work-tree-project'));
    };
    const firstProject = await rows.nth(1).boundingBox();
    const secondProject = await rows.nth(2).boundingBox();
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await dragProject(2, firstProject.y + 8);
    const displaced = rows.nth(1).locator('../..');
    await page.waitForFunction(el => el.getBoundingClientRect().top > el.parentElement.getBoundingClientRect().top + 54, await displaced.elementHandle());
    assert.notEqual(await displaced.evaluate(el => getComputedStyle(el).transitionDuration), '0s');
    assert.deepEqual(await projectOrder(), order);
    await capture('project-reordering');
    await page.mouse.up();
    manualProjectOrder = [order[0], order[2], order[1], ...order.slice(3)];
    assert.deepEqual(await projectOrder(), manualProjectOrder);
    await sidebar.locator('[inert] [data-work-tree-project]').waitFor({ state: 'detached' });
    await assertSelected(empty.name);
    await page.mouse.move(850, 400);
    await capture('project-order-manual');

    await dragProject(1, secondProject.y + 24);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await tree.locator('[data-reordering]').waitFor({ state: 'detached' });
    assert.deepEqual(await projectOrder(), manualProjectOrder);
    await dragProject(1, secondProject.y + 24);
    await page.waitForFunction(el => el.getBoundingClientRect().top < el.parentElement.getBoundingClientRect().top + 54, await rows.nth(2).locator('../..').elementHandle());
    await capture('project-reorder-down');
    await page.mouse.up();
    assert.deepEqual(await projectOrder(), order);
    await sidebar.locator('[inert] [data-work-tree-project]').waitFor({ state: 'detached' });
    await rows.nth(2).press('Space');
    await tree.locator('[data-reordering]').waitFor();
    await page.keyboard.press('ArrowUp');
    await page.waitForFunction(el => el.getBoundingClientRect().top > el.parentElement.getBoundingClientRect().top + 54, await displaced.elementHandle());
    await page.keyboard.press('Space');
    assert.deepEqual(await projectOrder(), manualProjectOrder);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    const bounds = await tree.boundingBox();
    await dragProject(2, bounds.y + bounds.height - 3);
    assert.equal(await displaced.evaluate(el => getComputedStyle(el).transitionDuration), '0s');
    await page.waitForFunction(el => el.scrollTop > 35, await tree.elementHandle());
    await page.keyboard.press('Escape');
    await page.mouse.up();
    assert.deepEqual(await projectOrder(), manualProjectOrder);

    await chooseSort('created');
    assert.equal(await rows.nth(1).getAttribute('aria-describedby'), null);
    const dateOrder = await projectOrder();
    const dates = await page.evaluate(() => Object.fromEntries(window.workApp.work.projects.map(project => [project.id, project.createdAt])));
    assert.equal(dateOrder[0], 'unassigned');
    assert.deepEqual(dateOrder.slice(1).map(id => dates[id]), dateOrder.slice(1).map(id => dates[id]).sort((a, b) => b - a));
    await chooseSort('name');
    namedProjectOrder = await projectOrder();
    assert.equal(namedProjectOrder[0], 'unassigned');
    const names = (await rows.allTextContents()).slice(1);
    const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
    assert.deepEqual(names, [...names].sort(collator.compare));
    const toggle = projectHeading.getByRole('button');
    await toggle.click();
    await tree.waitFor({ state: 'hidden' });
    await searchButton.click();
    await sidebar.getByRole('searchbox', { name: '搜索事项' }).fill(empty.name);
    await sidebar.getByRole('navigation', { name: '事项搜索结果' }).getByRole('button', { name: empty.name, exact: true }).waitFor();
    await searchButton.click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.equal(await tree.isVisible(), false);
  }
  await page.evaluate(() => window.workApp.setTheme('dark'));
  await page.locator('html[data-theme="dark"]').waitFor({ state: 'attached' });
  await page.setViewportSize({ width: 820, height: 720 });
  await capture('empty-project-dark');
  assert(await overview.evaluate(node => node.scrollWidth <= node.clientWidth + 1));

  if (!baseline) {
    await nav.getByRole('button', { name: '目标', exact: true }).click();
    await openGoal(goal);
    await goalOverview.getByRole('heading', { name: goal.title, exact: true }).waitFor();
    assert(await goalOverview.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
    await capture('goal-dark');
    const restarted = await reopen();
    await restarted.setViewportSize({ width: 1440, height: 900 });
    await restarted.waitForFunction(() => !!window.workApp);
    const workButton = restarted.getByRole('button', { name: '事项', exact: true });
    if (!await restarted.getByRole('region', { name: '工作对话', exact: true }).isVisible()) await workButton.click();
    await restarted.waitForFunction(() => !!window.workApp.work.endpoint);
    const restartedSplit = restarted.locator('#toggle-split-chat');
    if (await restartedSplit.getAttribute('aria-expanded') === 'true') await restartedSplit.click();
    const saved = await restarted.evaluate(() => window.workApp.work.views.saved.find(view => view.name === '现场复核'));
    assert.equal(saved?.settings.search, '');
    assert.equal(saved?.pinned, true);
    assert.equal(await restarted.evaluate(() => window.workApp.work.views.saved.find(view => view.name === '旧版视图')?.settings.search), '打印');
    const restartedSidebar = restarted.getByRole('complementary', { name: '事项导航', exact: true });
    const restartedProjects = restartedSidebar.getByRole('navigation', { name: '项目列表', exact: true }).locator('[data-work-tree-project]');
    const restartedToggle = restartedSidebar.getByRole('heading', { name: '项目', exact: true }).getByRole('button');
    assert.equal(await restartedToggle.getAttribute('aria-expanded'), 'false');
    await restartedToggle.press('Enter');
    await restartedProjects.nth(2).waitFor();
    const reloadedOrder = () => restartedProjects.evaluateAll(rows => rows.map(row => row.dataset.workTreeProject));
    assert.deepEqual(await reloadedOrder(), namedProjectOrder);
    await restartedSidebar.getByRole('button', { name: '项目显示设置', exact: true }).press('Enter');
    const restartedSort = restarted.getByRole('dialog', { name: '项目显示设置', exact: true }).getByRole('button', { name: '项目排序', exact: true });
    await restartedSort.focus();
    await restartedSort.press('Enter');
    await restarted.getByRole('listbox', { name: '项目排序', exact: true }).getByRole('option', { name: /手动排序/ }).click();
    await restarted.keyboard.press('Escape');
    assert.deepEqual(await reloadedOrder(), manualProjectOrder);
    const favorites = restartedSidebar.getByRole('navigation', { name: '视图', exact: true });
    await favorites.getByRole('button', { name: '旧版视图', exact: true }).waitFor();
    await favorites.getByRole('button', { name: '执行记录', exact: true }).waitFor();
    assert.equal(await favorites.getByRole('button', { name: '仅存于菜单', exact: true }).count(), 0);
    await favorites.getByRole('button', { name: '现场复核', exact: true }).click();
    await restartedSidebar.getByRole('button', { name: '搜索', exact: true }).click();
    assert.equal(await restartedSidebar.getByRole('searchbox', { name: '搜索事项' }).inputValue(), '');
    await restarted.getByRole('button', { name: '视图', exact: true }).click();
    await restarted.getByRole('dialog', { name: '视图', exact: true }).getByRole('button', { name: '仅存于菜单', exact: true }).waitFor();
    await restarted.keyboard.press('Escape');
    await restarted.getByRole('region', { name: '任务列表', exact: true }).getByRole('button', { name: '打印签到桌标识并在现场核对', exact: true }).waitFor();
    await restartedSidebar.getByRole('button', { name: '搜索', exact: true }).click();
    await restarted.mouse.move(700, 450);
    await restartedSidebar.screenshot({ path: path.join(output, 'sidebar-with-pinned-views.png'), animations: 'disabled' });
  }
  assert.equal(project.name, longName);
  assert.equal(emptyGoal.title, '下一季社区活动');
  console.log('PASS native Goal navigation, Project overview and progress filter, flat project navigation with search, dark layout and persisted view');
}
