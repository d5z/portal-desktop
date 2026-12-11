import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';

async function openResultsFilters(page) {
  await page.getByRole('button', { name: '筛选成果', exact: true }).click();
  const filters = page.getByRole('dialog', { name: '筛选成果', exact: true });
  await filters.getByRole('listbox', { name: '筛选字段', exact: true }).waitFor();
  return filters;
}

async function selectResultFileType(page) {
  const filters = await openResultsFilters(page);
  await filters.getByRole('option', { name: '文件类型', exact: true }).click();
  await filters.getByRole('listbox', { name: '文件类型' }).getByRole('option', { name: 'HTML', exact: true }).click();
  await filters.getByRole('option', { name: /文件类型/ }).getByText('HTML', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await filters.waitFor({ state: 'hidden' });
}

export async function runWorkResults({ app, page, root }) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const split = page.locator('#toggle-split-chat');
  if (await split.getAttribute('aria-expanded') === 'true') await split.click();
  const project = await page.evaluate(() => window.workApp.work.workRequest('projects', 'POST', { name: '社区展览' }, 'subagent'));
  const item = await page.evaluate(projectId => window.workApp.work.workRequest('items', 'POST', { title: '展览物料交付', projectId }), project.id);
  const at = Date.now();
  const base = { taskId: 'sub_report', sceneId: 'scene-main', executor: 'internal', status: 'done' };
  const files = await Promise.all([1, 2].map(async version => {
    const directory = path.join(root, 'work-projects', 'deliveries', 'exhibit-' + version);
    const file = path.join(directory, '展览清单.html');
    await mkdir(directory, { recursive: true });
    await writeFile(file, '<h1>展览清单</h1>');
    return { path: file, source: file, name: '展览清单.html' };
  }));
  const older = { ...base, id: 'exhibit-v1', at: at - 60_000, title: '展览物料交付', workItemId: item.id,
    deliveryVersion: 1, files: [files[0]], summary: '这是第一版清单。' };
  const notesPath = path.join(path.dirname(files[1].path), '展览布置说明.md');
  const archivePath = path.join(path.dirname(files[1].path), '展览物料.zip');
  await writeFile(notesPath, '# 展览布置\n\n入口左侧预留签到台。');
  await writeFile(archivePath, '本地归档测试');
  const newest = { ...older, id: 'exhibit-v2', at, deliveryVersion: 2, summary: '清单按签到、布展和撤场分组。',
    files: [files[1], { path: notesPath, source: notesPath, name: '展览布置说明.md' }, { path: archivePath, source: archivePath, name: '展览物料.zip' }] };
  const text = { ...base, id: 'exhibit-text', at: at + 2_000, title: '展览现场校对', summary: '入口说明已核对。\n\n西门可作为无障碍入口。' };
  const fileOnlyPath = path.join(path.dirname(files[1].path), '展览海报.svg');
  await writeFile(fileOnlyPath, '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"></svg>');
  const fileOnly = { ...base, id: 'exhibit-file-only', at: at + 1_000, title: '展览海报', summary: '',
    files: [{ path: fileOnlyPath, source: fileOnlyPath, name: '展览海报.svg' }] };
  const failed = { ...base, id: 'exhibit-failed', taskId: 'sub_failed', at: at + 3_000, title: '展览失败记录', status: 'failed', summary: '读取入口清单失败。' };
  const cancelled = { ...failed, id: 'exhibit-cancelled', at: at + 4_000, title: '展览取消记录', status: 'cancelled' };
  const noise = Array.from({ length: 55 }, (_, i) => ({ ...base, id: `result-${i}`, at: at - i - 1,
    title: '历史记录 ' + i, summary: '执行结束', read: true }));
  await app.evaluate((_, entries) => globalThis.seedWorkResults(entries), [older, newest, text, fileOnly, failed, cancelled, ...noise]);
  await page.evaluate(() => window.workApp.work.refresh());

  const navigation = page.getByRole('navigation', { name: '事项视图', exact: true });
  const entry = navigation.getByRole('button', { name: '成果', exact: true });
  if (!await entry.isVisible()) await page.getByRole('button', { name: '展开事项侧栏', exact: true }).click();
  await entry.click();
  await page.getByRole('heading', { name: '成果', exact: true }).waitFor();
  const results = page.getByRole('region', { name: '工作对话', exact: true }).getByRole('region', { name: '成果', exact: true });
  const sidebar = page.getByRole('complementary', { name: '事项导航', exact: true });
  const searchButton = sidebar.getByRole('button', { name: '搜索', exact: true });
  const search = sidebar.getByRole('searchbox', { name: '搜索事项', exact: true });
  const hits = sidebar.getByRole('navigation', { name: '事项搜索结果' });
  const rows = results.locator('article[data-result-id]');
  const visibleIds = () => rows.evaluateAll(elements => elements.map(element => element.dataset.resultId).filter(id => id.startsWith('exhibit-')));
  const combined = [text.id, fileOnly.id, newest.id, older.id];
  assert.deepEqual(await visibleIds(), combined);
  const resultTools = page.getByRole('group', { name: '当前页面工具栏', exact: true }).getByRole('group', { name: '成果工具栏', exact: true });
  assert.equal(await resultTools.getByRole('button', { name: '搜索成果', exact: true }).count(), 0);
  const row = id => rows.and(results.locator(`[data-result-id="${id}"]`));
  await row(text.id).getByText('入口说明已核对。', { exact: true }).waitFor();
  await row(text.id).getByRole('button', { name: text.title, exact: true }).click();
  await row(text.id).getByText('西门可作为无障碍入口。', { exact: true }).waitFor();
  await row(text.id).getByRole('button', { name: text.title, exact: true }).click();
  assert.equal(await row(fileOnly.id).getByRole('button', { name: '预览文件：展览海报.svg', exact: true }).count(), 1);
  assert.equal(await row(newest.id).locator('[data-slot="file-card"]').count(), 3);
  assert.equal(await row(newest.id).getByText('交付 v2', { exact: true }).count(), 0);
  assert.equal(await row(newest.id).getByText(project.name, { exact: true }).count(), 0);
  await row(newest.id).getByRole('button', { name: newest.title, exact: true }).click();
  await row(newest.id).getByText('项目 · ' + project.name, { exact: true }).waitFor();
  await row(newest.id).getByRole('button', { name: newest.title, exact: true }).click();
  await entry.click();
  assert.deepEqual(await visibleIds(), combined);
  const output = path.resolve('test-results/work-results');
  await mkdir(output, { recursive: true });
  const capture = name => page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
  await capture('unified-results');

  const fileButton = row(newest.id).getByRole('button', { name: '预览文件：展览清单.html', exact: true });
  await fileButton.click({ button: 'right', position: { x: 43, y: 14 } });
  const fileMenu = page.getByRole('menu', { name: '文件操作', exact: true });
  await fileMenu.getByRole('menuitem', { name: '预览', exact: true }).waitFor();
  await capture('local-file-menu');
  await fileMenu.getByRole('menuitem', { name: '预览', exact: true }).click();
  await page.frameLocator('iframe[title="HTML 文件预览"]').getByRole('heading', { name: '展览清单', exact: true }).waitFor();
  await capture('local-file-preview');
  await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '预览文件：展览清单.html');
  await fileButton.click({ button: 'right', position: { x: 43, y: 14 } });
  await fileMenu.getByRole('menuitem', { name: '打开所在文件夹', exact: true }).click();
  assert.equal(await app.evaluate(() => globalThis.fixtureRevealedLocalFile), files[1].path);

  await row(newest.id).getByRole('button', { name: `成果操作：${newest.title}`, exact: true }).click();
  await page.getByRole('menu', { name: '成果操作', exact: true }).getByRole('menuitem', { name: '查看执行记录', exact: true }).click();
  await page.waitForFunction(() => window.workApp.work.selectedId === 'sub_report');
  await page.getByRole('button', { name: '返回上一页', exact: true }).click();
  assert.deepEqual(await visibleIds(), combined);
  const filterPanel = await openResultsFilters(page);
  const filterFields = filterPanel.getByRole('listbox', { name: '筛选字段', exact: true });
  assert.deepEqual((await filterFields.getByRole('option').allTextContents()).map(label => label.trim()), ['任务', '项目', '会话', '文件类型', '结果时间']);
  await filterFields.getByRole('option', { name: '会话', exact: true }).hover();
  await filterPanel.getByRole('listbox', { name: '会话', exact: true }).getByRole('option').first().waitFor();
  assert.equal(await filterPanel.getByText('全部', { exact: true }).count(), 0);
  await page.screenshot({ path: path.join(output, 'results-filter-menu.png'), animations: 'disabled' });
  await page.keyboard.press('Escape');
  await filterPanel.getByRole('listbox', { name: '会话', exact: true }).waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await filterPanel.waitFor({ state: 'hidden' });

  await selectResultFileType(page);
  assert.deepEqual(await visibleIds(), [newest.id, older.id]);
  await results.getByRole('button', { name: '加载更早的成果', exact: true }).waitFor();
  await searchButton.click();
  await search.fill('历史记录 54');
  await hits.getByRole('region', { name: '匹配成果' }).getByRole('button', { name: '历史记录 54', exact: true }).click();
  await row('result-54').waitFor();
  assert.equal(await row('result-54').getAttribute('data-expanded'), 'true');
  await results.getByRole('button', { name: '加载更早的成果', exact: true }).waitFor({ state: 'hidden' });
  await search.fill('展览');
  for (const name of ['匹配项目', '匹配任务', '匹配成果', '匹配文件'])
    await hits.getByRole('region', { name, exact: true }).waitFor();
  await capture('sidebar-search-all');
  await hits.getByRole('region', { name: '匹配文件' }).getByRole('button', { name: '展览布置说明.md', exact: true }).click();
  await row(newest.id).getByText('展览布置说明.md', { exact: true }).waitFor();
  assert.equal(await row(newest.id).getAttribute('data-expanded'), 'true');
  await search.press('Escape');
  await searchButton.click();
  await results.locator(`[data-result-id="${older.id}"] button[aria-expanded]`).click();
  await results.getByText(older.summary, { exact: true }).waitFor();

  const projectList = page.getByRole('navigation', { name: '项目列表', exact: true });
  await projectList.getByRole('button', { name: project.name, exact: true }).click();
  await page.getByRole('tablist', { name: '项目视图', exact: true }).getByRole('tab', { name: '成果', exact: true }).click();
  assert.deepEqual(await visibleIds(), [newest.id, older.id]);
  await entry.click();
  assert.deepEqual(await visibleIds(), [newest.id, older.id]);
  await page.evaluate(() => window.workApp.setTheme('dark'));
  await page.locator('html[data-theme="dark"]').waitFor({ state: 'attached' });
  await page.setViewportSize({ width: 970, height: 780 });
  assert(await results.evaluate(node => node.scrollWidth <= node.clientWidth));
  await capture('results-dark-narrow');
  await page.evaluate(() => window.workApp.work.select('sub_failed'));
  await page.getByText('模型鉴权失败，请检查配置', { exact: true }).first().waitFor();
  console.log('PASS unified results, stable chronology, older-page deduplication, file filters and project scope');
}

export async function runAttentionDelivery({ app, page, callWork, exchange }) {
  const output = path.resolve('test-results/attention-delivery/after');
  await mkdir(output, { recursive: true });
  const capture = name => page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
  const current = task => callWork('item', { item_id: task.id });
  const create = title => callWork('create', { title, stage: 'todo' });
  const first = await create('确认报名时间与候补名单');
  const second = await create('确定周五交接地点与能否改用无障碍入口');
  const third = await create('补充社区报名页面所需的联系信息');
  const questionA = await callWork('ask', { item_id: first.id, prompt: '报名是在周四还是周五截止？', options: ['周四', '周五'] });
  const questionB = await callWork('ask', {
    item_id: second.id,
    prompt: '原入口施工期间，志愿者能否在周五下午到无障碍入口办理交接？如需调整，请填写确认后的地点和时间。',
  });
  const openPanel = panel => page.evaluate(target => window.workApp.work.openPanel(target), panel);
  await openPanel('attention');
  const inbox = page.getByRole('region', { name: '待我处理的任务', exact: true });
  const detail = inbox.getByRole('region', { name: '待处理详情' });
  const row = item => inbox.locator('[data-work-item="' + item.id + '"]');
  const order = () => inbox.locator('[data-work-item]').evaluateAll(rows => rows.map(button => button.dataset.workItem));
  const questions = inbox.getByRole('radio', { name: '待答复', exact: true });
  const filters = inbox.getByRole('radiogroup', { name: '筛选待处理事项' });
  assert.deepEqual(await filters.getByRole('radio').allTextContents(), ['全部', '待答复', '待审核', '已阻塞', '已暂缓']);
  await questions.click();
  await row(first).click();
  await detail.getByRole('region', { name: questionA.prompt }).waitFor();
  assert.equal((await current(first)).questions[0].status, 'open');
  const initial = await order();
  await row(second).click();
  await detail.getByRole('region', { name: questionB.prompt }).waitFor();
  const answerB = detail.getByRole('textbox', { name: '你的答复' });
  await answerB.fill('周五 16:00，无障碍入口。');
  await callWork('ask', { item_id: third.id, prompt: '报名页面展示哪个联系方式？' });
  await row(third).waitFor();
  assert.deepEqual(await order(), [...initial, third.id]);
  assert.equal(await answerB.inputValue(), '周五 16:00，无障碍入口。');
  assert(await answerB.evaluate(input => document.activeElement === input));
  assert.equal(await row(second).getAttribute('aria-current'), 'true');
  const network = await page.context().newCDPSession(page);
  try {
    await network.send('Network.enable');
    await network.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await inbox.getByText('当前离线，显示上次读取的事项', { exact: true }).waitFor();
    assert.equal(await answerB.inputValue(), '周五 16:00，无障碍入口。');
    assert(await answerB.evaluate(input => input.readOnly && document.activeElement === input));
    assert(await detail.getByRole('button', { name: '提交答复' }).isDisabled());
    assert.equal(await detail.getByText('任务已结束 · 未答复', { exact: true }).count(), 0);
    await capture('06-offline-draft');
    await filters.getByRole('radio', { name: '待审核', exact: true }).click();
    await inbox.getByText('当前离线，暂无法确认待处理事项', { exact: true }).waitFor();
    assert.equal(await inbox.getByText('当前没有待审核的事项', { exact: true }).count(), 0);
  } finally {
    await network.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await network.detach();
  }
  await inbox.getByText('当前没有待审核的事项', { exact: true }).waitFor();
  await questions.click();
  await row(second).click();
  assert.equal(await answerB.inputValue(), '周五 16:00，无障碍入口。');
  const split = page.locator('#toggle-split-chat');
  if (await split.getAttribute('aria-expanded') === 'true') await split.click();
  assert.equal(await page.locator('#view-title').evaluate(node => getComputedStyle(node.closest('header')).borderBottomWidth), '0px');
  assert.equal(await filters.evaluate(node => getComputedStyle(node.parentElement).borderBottomWidth), '1px');
  await capture('01-queue-light');

  await app.evaluate((_electron, id) => { globalThis.fixtureUnavailableAsk = id; }, second.id);
  await detail.getByRole('button', { name: '提交答复' }).click();
  await detail.getByRole('alert').getByText('测试连接中断，请重试。').waitFor();
  assert.equal(await answerB.inputValue(), '周五 16:00，无障碍入口。');
  assert.equal((await current(second)).questions[0].status, 'open');
  await capture('02-answer-failure');
  const previousIndex = (await order()).indexOf(second.id);
  await detail.getByRole('button', { name: '提交答复' }).click();
  await row(second).waitFor({ state: 'hidden' });
  const answered = (await current(second)).questions[0];
  assert.equal(answered.id, questionB.id);
  assert.equal(answered.answer, '周五 16:00，无障碍入口。');
  assert.equal((await current(first)).questions[0].status, 'open');
  const remaining = await order();
  const nextItem = row({ id: remaining[Math.min(previousIndex, remaining.length - 1)] });
  assert.equal(await nextItem.getAttribute('aria-current'), 'true');
  assert(await nextItem.evaluate(button => document.activeElement === button));

  await row(first).click();
  await detail.getByRole('button', { name: '暂缓', exact: true }).click();
  await row(first).waitFor({ state: 'hidden' });
  assert.equal((await current(first)).questions[0].status, 'deferred');
  await page.reload();
  await openPanel('attention');
  const deferred = inbox.getByRole('radio', { name: '已暂缓', exact: true });
  await deferred.click();
  await detail.getByRole('button', { name: '继续处理' }).waitFor();
  assert.equal((await current(first)).questions[0].id, questionA.id);
  await page.setViewportSize({ width: 900, height: 720 });
  if (await split.getAttribute('aria-expanded') !== 'true') await split.click();
  await page.evaluate(() => window.workApp.setTheme('dark'));
  await page.locator('html[data-theme="dark"]').waitFor({ state: 'attached' });
  assert.equal(await inbox.evaluate(node => node.scrollWidth <= node.clientWidth + 1), true);
  await capture('03-queue-dark-split');
  await detail.getByRole('button', { name: '继续处理' }).click();
  await questions.click();
  await row(first).click();
  await detail.getByRole('button', { name: '打开任务', exact: true }).click();
  const taskDetail = page.getByRole('region', { name: '任务详情', exact: true });
  const taskQuestion = taskDetail.getByRole('region', { name: '需要你处理', exact: true })
    .getByRole('region', { name: questionA.prompt });
  await taskQuestion.getByRole('button', { name: '周五', exact: true }).click();
  await taskQuestion.getByRole('button', { name: '提交答复' }).click();
  await taskQuestion.waitFor({ state: 'hidden' });
  const history = taskDetail.locator('[data-task-history]');
  await history.locator(':scope > summary').click();
  await history.getByRole('region', { name: questionA.prompt }).getByText('已答复 · 周五').waitFor();
  await page.getByRole('button', { name: '返回上一页', exact: true }).click();
  await row(first).waitFor({ state: 'hidden' });
  await row(third).waitFor();
  assert.equal((await current(first)).questions[0].answer, '周五');
  console.log('PASS 队列联动、后台到达、503 保留并重试、真实暂缓重启、跨入口同一 Ask');

  const decision = app.evaluate(() => globalThis.workApproval('写入报名首页'));
  const authorization = page.getByRole('dialog', { name: '此操作需要你的允许' });
  await authorization.getByText('写入报名首页', { exact: false }).waitFor();
  await capture('04-approval');
  await authorization.getByRole('button', { name: '拒绝', exact: true }).click();
  assert.equal(await decision, false);
  await authorization.waitFor({ state: 'hidden' });
  assert.equal((await current(third)).questions[0].status, 'open');

  await app.evaluate(() => { globalThis.fixtureUnavailableAttention = true; });
  await page.reload();
  await openPanel('attention');
  await inbox.getByRole('alert').getByText('暂时无法读取待处理事项', { exact: true }).waitFor();
  assert.equal(await inbox.getByText('没有需要你处理的事项', { exact: true }).count(), 0);
  await app.evaluate(() => { globalThis.fixtureUnavailableAttention = false; });
  await inbox.getByRole('button', { name: '重试', exact: true }).click();
  await filters.getByRole('radio', { name: '全部', exact: true }).click();
  await row(third).click();
  await detail.getByRole('textbox', { name: '你的答复' }).fill('请使用社区中心前台电话。');
  await detail.getByRole('button', { name: '提交答复' }).click();
  await row(third).waitFor({ state: 'hidden' });
  await row(exchange.handoff).click();
  const reopenedQuestion = detail.getByRole('region', { name: '是否还有备注？', exact: true });
  await reopenedQuestion.getByRole('textbox').fill('无需补充。');
  await reopenedQuestion.getByRole('button', { name: '提交答复' }).click();
  await row(exchange.handoff).waitFor({ state: 'hidden' });
  assert.deepEqual(await callWork('attention'), []);
  await inbox.getByText('没有需要你处理的事项', { exact: true }).waitFor();
  assert.equal(await detail.count(), 0);
  assert.equal(await filters.evaluate(node => getComputedStyle(node.parentElement).borderBottomWidth), '0px');
  assert(await filters.getByRole('radio', { name: '全部', exact: true }).evaluate(button => document.activeElement === button));
  await capture('07-empty');
  console.log('PASS 离线保留答复和焦点、列表读取失败可重试、确认清空后显示空态');

  if (await split.getAttribute('aria-expanded') === 'true') await split.click();
  await page.setViewportSize({ width: 1560, height: 920 });
  await page.locator('[data-compact="false"] > [aria-label="事项导航"]').waitFor({ state: 'attached' });
  await page.evaluate(() => window.workApp.setTheme('light'));
  await page.locator('html[data-theme="light"]').waitFor({ state: 'attached' });
  await capture('07-empty-light');
  const book = await current(exchange.book);
  const old = book.executions.find(run => run.deliveryVersion === 1);
  const accepted = book.executions.find(run => run.resultId === book.acceptedResultId);
  assert.equal(accepted.deliveryVersion, 2);
  const file = old.files[0];
  assert.match(await readFile(file.path, 'utf8'), /一楼/);
  const resultsEntry = page.getByRole('navigation', { name: '事项视图' }).getByRole('button', { name: '成果', exact: true });
  if (!await resultsEntry.isVisible()) await page.getByRole('button', { name: '展开事项侧栏', exact: true }).click();
  await resultsEntry.click();
  const results = page.getByRole('region', { name: '工作对话', exact: true }).getByRole('region', { name: '成果', exact: true });
  const rowFor = resultId => results.locator(`article[data-result-id="${resultId}"]`);
  const showDelivery = async (id, version) => {
    await rowFor(id).getByRole('button', { name: /^成果操作：/ }).click();
    await page.getByRole('menu', { name: '成果操作', exact: true })
      .getByRole('menuitem', { name: `查看交付 v${version}`, exact: true }).click();
  };
  await rowFor(accepted.resultId).waitFor();
  const resultOrder = () => results.locator('article[data-result-id]').evaluateAll(rows => rows.map(row => [row.dataset.resultId, row.querySelector('time').dateTime]));
  const initialResults = await resultOrder();
  assert(initialResults.length >= 2);
  assert.deepEqual(initialResults, [...initialResults].sort((a, b) => Date.parse(b[1]) - Date.parse(a[1]) || a[0].localeCompare(b[0])));
  assert.equal(new Set(initialResults.map(([id]) => id)).size, initialResults.length);
  assert.equal(await results.getByRole('group', { name: '成果视图' }).count(), 0);
  await resultsEntry.click();
  assert.deepEqual(await resultOrder(), initialResults);
  const delivery = page.getByRole('region', { name: '成果', exact: true });
  await showDelivery(accepted.resultId, 2);
  await delivery.locator('strong').filter({ hasText: /^交付 v2$/ }).waitFor();
  await page.getByRole('button', { name: '返回上一页', exact: true }).click();
  const sidebar = page.getByRole('complementary', { name: '事项导航', exact: true });
  const search = sidebar.getByRole('searchbox', { name: '搜索事项', exact: true });
  if (!await search.isVisible()) await sidebar.getByRole('button', { name: '搜索', exact: true }).click();
  await search.fill('找不到的测试字符串');
  await sidebar.getByText('没有搜索结果', { exact: true }).waitFor();
  const resultsFilters = page.getByRole('dialog', { name: '筛选成果', exact: true });
  await selectResultFileType(page);
  await search.fill(file.name);
  await rowFor(old.resultId).waitFor();
  await rowFor(accepted.resultId).waitFor();
  const versions = (await resultOrder()).map(([id]) => id);
  assert(versions.indexOf(accepted.resultId) < versions.indexOf(old.resultId));
  await capture('05-files-two-versions');
  await rowFor(old.resultId).getByRole('button', { name: '预览文件：' + file.name, exact: true }).click({ button: 'right' });
  const copied = page.waitForResponse(response => response.url().endsWith('/file-copy') && response.request().method() === 'POST');
  await page.getByRole('menu', { name: '文件操作', exact: true }).getByRole('menuitem', { name: '另存此版到项目', exact: true }).click();
  const copyResponse = await copied;
  assert.equal(copyResponse.status(), 201);
  assert.equal(await readFile((await copyResponse.json()).path, 'utf8'), await readFile(file.path, 'utf8'));
  const savedFile = file.path + '.hold';
  await rename(file.path, savedFile);
  try {
    await page.evaluate(() => dispatchEvent(new Event('focus')));
    await rowFor(old.resultId).getByRole('button', { name: '查看文件问题：' + file.name, exact: true }).waitFor();
    await capture('08-missing-file');
  } finally {
    await rename(savedFile, file.path);
    await page.evaluate(() => dispatchEvent(new Event('focus')));
  }
  await showDelivery(old.resultId, 1);
  await delivery.getByText('历史版本 · 只读', { exact: true }).waitFor();
  await delivery.locator('strong').filter({ hasText: /^交付 v1$/ }).waitFor();
  assert.equal(await delivery.getByRole('button', { name: /^验收 v\d/ }).count(), 0);
  await capture('06-historical-v1');
  await delivery.getByRole('button', { name: '查看最新交付', exact: true }).click();
  await delivery.locator('strong').filter({ hasText: /^交付 v2$/ }).waitFor();
  await delivery.locator('[data-current-delivery]').getByText('已验收', { exact: true }).waitFor();
  await capture('07-accepted-v2');
  await page.getByRole('button', { name: '返回上一页', exact: true }).click();
  await delivery.getByText('历史版本 · 只读', { exact: true }).waitFor();
  await page.getByRole('button', { name: '返回上一页', exact: true }).click();
  assert.equal(await search.inputValue(), file.name);
  await openResultsFilters(page);
  await resultsFilters.getByRole('option', { name: /文件类型/ }).getByText('HTML', { exact: true }).waitFor();
  await page.keyboard.press('Escape');

  await page.evaluate(id => window.workApp.work.selectProject(id), book.projectId);
  const projectTabs = page.getByRole('tablist', { name: '项目视图' });
  await projectTabs.getByRole('tab', { name: '成果', exact: true }).click();
  await search.fill(file.name);
  await capture('09-project-artifacts');
  await openResultsFilters(page);
  await resultsFilters.waitFor();
  assert.equal(await resultsFilters.getByRole('option', { name: '项目', exact: true }).count(), 0);
  await page.keyboard.press('Escape');
  await showDelivery(old.resultId, 1);
  await delivery.getByText('历史版本 · 只读', { exact: true }).waitFor();
  await page.getByRole('button', { name: '返回上一页', exact: true }).click();
  assert.equal(await search.inputValue(), file.name);
  await page.getByRole('navigation', { name: '事项视图' }).getByRole('button', { name: '成果', exact: true }).click();
  await openResultsFilters(page);
  await resultsFilters.getByRole('option', { name: /文件类型/ }).getByText('HTML', { exact: true }).waitFor();
  await page.keyboard.press('Escape');

  const handoff = await current(exchange.handoff);
  const archived = handoff.executions.at(-1).files[0];
  await callWork('update', { item_id: handoff.id, stage: 'cancelled' });
  const cancelled = await current(handoff);
  assert.equal(cancelled.stage, 'cancelled');
  assert.deepEqual(cancelled.executions, handoff.executions);
  assert.match(await readFile(archived.path, 'utf8'), /交接/);
  console.log('PASS 授权拒绝、成果筛选、从真实文件定位 v1/v2、历史只读、取消保留原件');
}
