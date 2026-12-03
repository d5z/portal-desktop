import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

export async function runPlanFirstTask({ app, page, output, projectDirectory, tasks, received, bookModel, restart }) {
  const screenshots = path.join(output, 'plan-first-task');
  await mkdir(screenshots, { recursive: true });
  const screenshot = name => page.screenshot({ path: path.join(screenshots, name + '.png') });
  const fixture = (key, value) => app.evaluate((_electron, { key, value }) => {
    if (value !== undefined) globalThis.planFixture[key] = value;
    return globalThis.planFixture[key];
  }, { key, value });
  const database = () => app.evaluate(() => globalThis.readPlanStore());
  const bounds = (width, height) => app.evaluate(({ BrowserWindow }, size) => {
    BrowserWindow.getAllWindows()[0].setContentSize(...size);
  }, [width, height]);
  const rail = page.getByRole('button', { name: 'Plan', exact: true });
  const header = page.locator('header').filter({ has: page.locator('#view-title') });
  const heading = name => header.getByRole('heading', { name, exact: true });
  const newTask = () => header.getByRole('button', { name: 'New Task', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'New Task', exact: true });
  const title = dialog.getByRole('textbox', { name: 'Task title', exact: true });
  const list = page.getByRole('region', { name: '任务列表', exact: true });
  const search = page.getByRole('searchbox', { name: '搜索任务', exact: true });
  const filter = page.getByLabel('筛选项目', { exact: true });
  const back = () => header.getByRole('button', { name: '返回工作列表', exact: true }).click();
  const being = page.locator('#chat-view');
  const sidebar = page.getByRole('complementary', { name: '工作导航', exact: true });
  const navigate = async name => {
    if (!await sidebar.isVisible()) await page.getByRole('button', { name: '展开工作侧栏', exact: true }).click();
    await sidebar.getByRole('button', { name, exact: true }).click();
  };
  const detail = page.getByRole('region', { name: '任务详情', exact: true });
  const request = (resource, data) => page.evaluate(({ resource, data }) =>
    window.workApp.work.workRequest(resource, data === undefined ? 'GET' : 'POST', data), { resource, data });
  const openBeing = () => header.getByRole('button', { name: '展开 Being', exact: true }).click();
  const closeBeing = () => header.getByRole('button', { name: '收起 Being', exact: true }).click();

  await rail.click();
  await heading('All Tasks').waitFor();
  await page.getByText('正在读取任务…', { exact: true }).waitFor();
  assert.equal(await page.getByText('还没有任务', { exact: true }).count(), 0);
  assert.equal(await being.isVisible(), false);
  await fixture('read', 'failed');
  const error = page.getByRole('alert').filter({ hasText: '无法读取任务' });
  await error.waitFor();
  assert.equal(await page.getByText('还没有任务', { exact: true }).count(), 0);
  await fixture('read', 'ready');
  await error.getByRole('button', { name: '重试', exact: true }).click();
  await page.getByRole('heading', { name: '还没有任务', exact: true }).waitFor();
  await screenshot('01-empty');

  const before = await database();
  const runCount = tasks.length;
  const initialWrites = received.filter(row => row.method === 'POST').length;
  await newTask();
  assert.equal(await title.evaluate(field => document.activeElement === field), true);
  assert.equal(await dialog.locator('input[required]').count(), 1);
  assert.equal(await dialog.locator('select').count(), 0);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.imeSetComposition', { text: 'zhou', selectionStart: 4, selectionEnd: 4 });
  assert.equal(await title.inputValue(), 'zhou');
  await cdp.send('Input.insertText', { text: '周' });
  assert.equal(await title.inputValue(), '周');
  await cdp.detach();
  await title.fill('周三取件');
  await screenshot('02-new-task');
  assert.equal(await title.evaluate(field => field.dispatchEvent(new KeyboardEvent('keydown', {
    key: 'Enter', isComposing: true, bubbles: true, cancelable: true,
  }))), false);
  assert.deepEqual(await fixture('posts'), []);
  await fixture('write', 'waiting');
  await title.press('Enter');
  await dialog.getByRole('button', { name: '正在保存…', exact: true }).waitFor();
  assert.equal(await dialog.getByRole('button', { name: '正在保存…', exact: true }).isDisabled(), true);
  await title.press('Enter');
  await fixture('write', 'ready');
  await dialog.waitFor({ state: 'hidden' });
  const pickupRow = list.getByRole('button', { name: '周三取件', exact: true });
  await pickupRow.waitFor();
  assert.equal(await pickupRow.count(), 1);
  const pickupId = await pickupRow.getAttribute('data-work-item');
  assert.equal((await fixture('posts')).length, 1);
  const saved = await database();
  assert.equal(saved.items.length, 1);
  const [pickup] = saved.items;
  assert.deepEqual(pickup, {
    title: '周三取件', description: '', projectId: '', executor: '', stage: 'todo', priority: 'none', labels: [], dueDate: '', parentId: '',
    id: pickupId, createdAt: pickup.createdAt, updatedAt: pickup.updatedAt, runIds: [], artifacts: [], notes: [], planHistory: pickup.planHistory,
    lifecycle: 'open', phaseId: 'todo', labelIds: [],
  });
  const { itemCreationIds, taskSettings, ...executionState } = saved;
  assert.deepEqual(itemCreationIds, [pickupId.slice('work_'.length)]);
  const { taskSettings: beforeSettings, ...beforeExecutionState } = before;
  assert.deepEqual(taskSettings, beforeSettings);
  assert.deepEqual({ ...executionState, items: [] }, beforeExecutionState);
  assert.equal(tasks.length, runCount);
  assert.equal(received.filter(row => row.method === 'POST').length, initialWrites);
  await screenshot('03-created-list');
  await pickupRow.click();
  await heading('周三取件').waitFor();
  assert.equal((await request('items/' + pickupId)).id, pickupId);
  assert.equal(await detail.getByRole('button', { name: '完成任务', exact: true }).count(), 1);
  await screenshot('04-detail');
  await openBeing();
  await being.waitFor();
  await screenshot('05-being-expanded');
  const composer = page.frameLocator('#chat-frame').locator('#input');
  await composer.fill('Being 未发送草稿');
  const frameURL = await page.locator('#chat-frame').getAttribute('src');
  await closeBeing();
  await being.waitFor({ state: 'hidden' });
  await screenshot('06-being-collapsed');
  await heading('周三取件').waitFor();
  await header.getByRole('button', { name: '关闭 Plan', exact: true }).click();
  await rail.click();
  await heading('周三取件').waitFor();
  assert.equal(await being.isVisible(), false);
  await back();

  const goal = await request('goals', { title: '已有目标', outcome: '', status: 'active', acceptanceCriteria: [] });
  const project = await page.evaluate(({ directory, goalId }) =>
    window.workApp.work.workRequest('projects', 'POST', { directory, goalId }, 'subagent'),
  { directory: projectDirectory, goalId: goal.id });
  const parent = await request('items', { title: '已有父任务', projectId: project.id });
  const child = await request('items', { title: '已有子任务', projectId: project.id, parentId: parent.id });
  await navigate('目标');
  await page.getByRole('button', { name: /已有目标/ }).click();
  await heading('已有目标').waitFor();
  await openBeing();
  await being.waitFor();
  assert.equal(await composer.textContent(), 'Being 未发送草稿');
  await navigate('All Tasks');
  await list.locator(`[data-work-item="${child.id}"]`).waitFor();
  assert.equal(await list.locator(`[data-work-item="${child.id}"]`).count(), 1);
  await filter.selectOption(project.id);
  await search.fill('已有');
  await newTask();
  await title.fill('独立任务');
  await dialog.getByRole('button', { name: 'Add description', exact: true }).click();
  await dialog.getByRole('textbox', { name: '说明（可选）' }).fill('可选说明保留');
  await title.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await newTask();
  assert.equal(await title.inputValue(), '独立任务');
  await dialog.getByRole('button', { name: '收起 Being', exact: true }).click();
  await bounds(640, 740);
  await page.waitForFunction(() => innerWidth <= 650);
  await dialog.getByRole('button', { name: '展开 Being', exact: true }).click();
  assert.equal(await title.inputValue(), '独立任务');
  assert.equal(await dialog.getByRole('textbox', { name: '说明（可选）' }).inputValue(), '可选说明保留');
  await fixture('write', 'reject');
  await title.press('Enter');
  await dialog.getByRole('alert').getByText('明确拒绝保存', { exact: true }).waitFor();
  assert.equal(await title.inputValue(), '独立任务');
  await fixture('write', 'lose-receipt');
  const preRetry = (await database()).items.length;
  await dialog.getByRole('button', { name: 'Create Task', exact: true }).click();
  await dialog.getByRole('alert').getByText('保存结果待确认。请查证原任务，避免重复创建。', { exact: true }).waitFor();
  const finalPost = (await fixture('posts')).at(-1);
  const postsBeforeLookup = (await fixture('posts')).length;
  assert.equal((await database()).items.length, preRetry + 1);
  await dialog.getByRole('button', { name: '查证原任务', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal((await fixture('posts')).length, postsBeforeLookup);
  assert.equal((await fixture('lookups')).at(-1), '/api/work/items/work_' + finalPost.creationId);
  const independent = (await database()).items.find(item => item.id === 'work_' + finalPost.creationId);
  assert.equal(independent.projectId, '');
  assert.deepEqual(independent.runIds, []);
  assert.equal(independent.sourceSceneId, undefined);
  assert.equal(independent.description, '可选说明保留');
  const { work_url, ...storedGoal } = goal;
  assert.match(work_url, /beings:\/\/work\/goal_/);
  assert.deepEqual((await database()).goals, [storedGoal]);
  assert.equal(await composer.textContent(), 'Being 未发送草稿');
  assert.equal(await page.locator('#chat-frame').getAttribute('src'), frameURL);
  assert.equal(tasks.length, runCount);
  await page.getByRole('status').getByText('已创建「独立任务」', { exact: true }).waitFor();
  await page.getByRole('button', { name: '查看任务', exact: true }).click();
  await heading('独立任务').waitFor();
  await screenshot('07-narrow');
  await back();
  assert.equal(await search.inputValue(), '已有');
  assert.equal(await filter.inputValue(), project.id);
  assert.equal(await list.evaluate(element => element.scrollWidth <= element.clientWidth), true);
  await fixture('write', 'lose-before-save');
  await newTask();
  await title.fill('查证后重试');
  await title.press('Enter');
  await dialog.getByRole('button', { name: '查证原任务', exact: true }).click();
  await dialog.getByText('尚未找到原任务。可以用同一提交标识重试。', { exact: true }).waitFor();
  assert.equal((await fixture('posts')).length, postsBeforeLookup + 1);
  await fixture('write', 'ready');
  await dialog.getByRole('button', { name: '重试原提交', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  const retryPosts = (await fixture('posts')).slice(-2);
  assert.equal(retryPosts[0].creationId, retryPosts[1].creationId);
  assert.equal((await database()).items.filter(item => item.title === '查证后重试').length, 1);
  await bounds(1280, 900);

  await page.evaluate(async projectId => {
    const work = window.workApp.work;
    for (let index = 0; index < 42; index++)
      await work.workRequest('items', 'POST', { title: '已有任务 ' + index, projectId });
    await work.refresh();
  }, project.id);
  const panel = page.getByRole('region', { name: '工作任务', exact: true });
  await page.waitForFunction(() => document.querySelectorAll('[aria-label="任务列表"] [data-work-item]').length === 44);
  const scrolled = await panel.evaluate(element => { element.scrollTop = 550; return element.scrollTop; });
  assert.ok(scrolled > 0);
  const rows = await list.locator('[data-work-item]').evaluateAll(values => values.map(value => value.dataset.workItem));
  await list.locator('[data-work-item]').nth(15).click();
  await detail.waitFor();
  await back();
  assert.equal(await panel.evaluate(element => element.scrollTop), scrolled);
  assert.deepEqual(await list.locator('[data-work-item]').evaluateAll(values => values.map(value => value.dataset.workItem)), rows);

  await closeBeing();
  await openBeing();
  const chat = page.frameLocator('#chat-frame');
  bookModel.respond = async () => `[旧任务链接](beings://work/${pickupId}#read)`;
  await composer.fill('打开已有任务的链接');
  await chat.locator('#send-btn').click();
  await chat.getByRole('button', { name: '旧任务链接', exact: true }).click();
  await heading('周三取件').waitFor();
  assert.equal(await being.isVisible(), true);
  await page.getByText('执行与结果', { exact: true }).click();
  await navigate('执行记录');
  await heading('执行记录').waitFor();
  await navigate('工作结果');
  await heading('工作结果').waitFor();
  await header.getByRole('button', { name: '更多工作操作', exact: true }).click();
  await page.getByRole('dialog', { name: '更多工作操作' }).getByRole('button', { name: '执行器连接' }).click();
  await page.getByRole('heading', { name: '执行器连接', exact: true }).waitFor();
  await page.evaluate(() => window.workApp.dismissSettingsRoute());
  await navigate('All Tasks');
  await fixture('write', 'lose-receipt');
  await newTask();
  await title.fill('重开后查证');
  await title.press('Enter');
  await dialog.getByRole('button', { name: '查证原任务', exact: true }).waitFor();
  const restartId = 'work_' + (await fixture('posts')).at(-1).creationId;
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();

  await app.evaluate(() => globalThis.setPlanEndpoint('other-being'));
  await page.evaluate(() => {
    const app = window.workApp;
    app.applySnapshot({ ...app.snapshot, settings: { ...app.snapshot.settings, endpoint: 'other-being', being: 'Other' } });
    app.openWork();
  });
  await heading('All Tasks').waitFor();
  await page.getByRole('heading', { name: '还没有任务', exact: true }).waitFor();
  assert.equal((await database()).items.length, 0);
  await newTask();
  assert.equal(await title.inputValue(), '');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  const otherRead = await page.evaluate(id => fetch('beings://desktop/api/work/items/' + id, {
    headers: { 'X-Being-Endpoint': 'other-being' },
  }).then(response => response.status), pickupId);
  assert.equal(otherRead, 404);

  const relaunched = await restart();
  await relaunched.evaluate(() => { globalThis.planFixture.read = 'ready'; });
  const freshPage = await relaunched.firstWindow();
  await freshPage.getByRole('button', { name: 'Plan', exact: true }).click();
  assert.equal(await freshPage.getByRole('searchbox', { name: '搜索任务', exact: true }).inputValue(), '已有');
  await freshPage.getByRole('button', { name: '筛选', exact: true }).click();
  await freshPage.getByRole('button', { name: '清除筛选条件' }).click();
  await freshPage.keyboard.press('Escape');
  const persisted = freshPage.getByRole('region', { name: '任务列表', exact: true }).getByRole('button', { name: '周三取件', exact: true });
  await persisted.waitFor();
  assert.equal(await persisted.getAttribute('data-work-item'), pickupId);
  assert.equal(await freshPage.locator('#chat-view').isVisible(), true);
  await freshPage.locator('header').filter({ has: freshPage.locator('#view-title') })
    .getByRole('button', { name: 'New Task', exact: true }).click();
  const restoredDraft = freshPage.getByRole('dialog', { name: 'New Task', exact: true });
  assert.equal(await restoredDraft.getByRole('textbox', { name: 'Task title' }).inputValue(), '重开后查证');
  await restoredDraft.getByRole('button', { name: '查证原任务', exact: true }).click();
  await restoredDraft.waitFor({ state: 'hidden' });
  assert.deepEqual(await relaunched.evaluate(() => globalThis.planFixture.posts), []);
  const recovered = freshPage.locator(`[aria-label="任务列表"] [data-work-item="${restartId}"]`);
  await recovered.waitFor();
  assert.equal(await recovered.count(), 1);
  console.log('Plan A01–A08: native Electron, real Work store, isolated Portal fixture.');
}
