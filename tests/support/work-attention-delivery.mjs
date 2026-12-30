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
  const item = await page.evaluate(projectId => window.workApp.work.workRequest('items', 'POST', { title: '展览筹备任务', projectId }), project.id);
  const at = Date.now();
  const base = { taskId: 'sub_report', sceneId: 'scene-main', executor: 'internal', status: 'done' };
  const files = await Promise.all([1, 2].map(async version => {
    const directory = path.join(root, 'work-projects', 'deliveries', 'exhibit-' + version);
    const file = path.join(directory, '展览清单.html');
    await mkdir(directory, { recursive: true });
    await writeFile(file, '<h1>展览清单</h1>');
    return { path: file, source: file, name: '展览清单.html' };
  }));
  const original = path.join(root, 'project', '展览清单.html');
  files[1].source = original;
  await mkdir(path.join(root, 'project', 'assets'), { recursive: true });
  await writeFile(original, '<h1>展览清单</h1><img src="assets/poster.png" alt="现场海报">');
  const older = { ...base, id: 'exhibit-v1', at: at - 60_000, title: '展览物料交付', workItemId: item.id,
    deliveryVersion: 1, files: [files[0]], summary: '这是第一版清单。' };
  const notesPath = path.join(path.dirname(files[1].path), '展览布置说明.md');
  const archivePath = path.join(path.dirname(files[1].path), '展览物料.zip');
  const linkedPath = path.join(root, '展览复盘.md');
  await writeFile(notesPath, '# 展览布置\n\n入口左侧预留签到台。');
  await writeFile(archivePath, '本地归档测试');
  const report = [
    '# 本地展览复盘正文',
    '本次展览共开放三天，接待 **426 人**。周六下午的访客最多，入口排队时间从 12 分钟降到了 5 分钟。',
    '## 展区反馈',
    '| 展区 | 到访人数 | 现场反馈 |\n| --- | ---: | --- |\n| 社区记忆 | 186 | 老照片最受欢迎 |\n| 城市声音 | 144 | 高峰时耳机不足 |\n| 儿童工坊 | 96 | 周末场次约满 |',
    '> 西门增设的无障碍入口缩短了入场路线。下次可以把引导牌移到路口，让访客提早看到。',
    '## 下一场的准备',
    '1. 给声音展区增配四副耳机。\n2. 在周六下午增开一场亲子手作活动。\n3. 将现场导览和报名入口合并到一张海报上。',
  ].join('\n\n');
  await writeFile(linkedPath, report);
  const newest = { ...older, id: 'exhibit-v2', at, deliveryVersion: 2, summary: '# Result',
    files: [files[1], { path: notesPath, source: notesPath, name: '展览布置说明.md' }, { path: archivePath, source: archivePath, name: '展览物料.zip' }] };
  const text = { ...base, id: 'exhibit-text', at: at + 2_000, title: '展览现场校对', summary: '入口说明已核对。\n\n西门可作为无障碍入口。' };
  const fileOnlyPath = path.join(path.dirname(files[1].path), '展览海报.png');
  const posterImage = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAGAAAABICAIAAACGBWc0AAAApklEQVR4nO3UMQ2AMABE0VpCAxsrCQsKcIMX9GCBjR0HXUjTg7zkC7i84cq8TapUui8IDxAgQIAABQcIECBAgIIDBAgQIEDBAQIECBCg4AABAgQIUHDlvk5VAgQIECBAwQECBAhQMNA6Dr8PECBAuUACBAhQT6BjX74bIED5QAIEqClQ9x9pdy6AACUACRAgQIAABQcIECBAgIIDBAgQIEDBAQL0rgcKhPL4tdwcvwAAAABJRU5ErkJggg==', 'base64');
  await writeFile(path.join(root, 'project', 'assets', 'poster.png'), posterImage);
  await writeFile(fileOnlyPath, posterImage);
  const fileOnly = { ...base, id: 'exhibit-file-only', at: at + 1_000, title: '展览海报', summary: '',
    files: [{ path: fileOnlyPath, source: fileOnlyPath, name: '展览海报.png', bytes: posterImage.length }] };
  const failed = { ...base, id: 'exhibit-failed', taskId: 'sub_failed', at: at + 3_000, title: '展览失败记录', status: 'failed', summary: '读取入口清单失败。' };
  const cancelled = { ...failed, id: 'exhibit-cancelled', at: at + 4_000, title: '展览取消记录', status: 'cancelled' };
  const linked = { ...base, id: 'linked-report', at: at + 500, title: '展览复盘报告', workItemId: item.id,
    workdir: root, summary: '复盘报告已写入指定路径。\n\n[展览复盘](./展览复盘.md)' };
  const noise = Array.from({ length: 55 }, (_, i) => ({ ...base, id: `result-${i}`, at: at - i - 1,
    title: '历史记录 ' + i, summary: '执行结束', read: true }));
  const archivedReport = path.join(path.dirname(notesPath), '报告.md');
  const archivedData = path.join(path.dirname(files[0].path), '明细.csv');
  await writeFile(archivedReport, '[查看明细](./明细.csv)');
  await writeFile(archivedData, '数据\n归档值');
  const reportSource = path.join(root, 'project', '报告.md');
  const dataSource = path.join(root, 'project', '明细.csv');
  await writeFile(dataSource, '数据\n当前值');
  // Two different source folders share the same immutable Markdown bytes.
  const secondData = path.join(path.dirname(notesPath), '另一份.csv');
  await writeFile(secondData, '数据\n第二份归档');
  const fixture = { ...newest, id: 'preview-only:turn', files: [
    { name:'明细.csv', source:dataSource, path:archivedData },
    { name:'报告.md', source:reportSource, path:archivedReport },
    { name:'报告.md', source:path.join(root,'second','报告.md'), path:archivedReport },
    { name:'明细.csv', source:path.join(root,'second','明细.csv'), path:secondData },
  ] };
  await app.evaluate((_, entries) => globalThis.seedWorkResults(entries), [fixture]);
  await page.evaluate(() => window.workApp.work.refresh());

  const navigation = page.getByRole('navigation', { name: '事项视图', exact: true });
  const entry = navigation.getByRole('button', { name: '成果', exact: true });
  if (!await entry.isVisible()) await page.getByRole('button', { name: '展开事项侧栏', exact: true }).click();
  await entry.click();
  await page.getByRole('heading', { name: '成果', exact: true }).waitFor();
  const results = page.getByRole('region', { name: '工作对话', exact: true }).getByRole('region', { name: '成果', exact: true });
  const archivedButtons = results.getByRole('button', { name: /^(?:预览文件|查看文件问题)：报告\.md$/ });
  await archivedButtons.first().waitFor();
  assert.equal(await archivedButtons.count(),2);
  for (const [index,viaMenu] of [[0,true],[0,false],[1,true],[1,false]]) {
    const archivedButton = archivedButtons.nth(index);
    if (viaMenu) {
      await archivedButton.click({ button: 'right' });
      await page.getByRole('menuitem', { name: '预览归档快照' }).click();
    } else {
      await archivedButton.click();
      await page.getByRole('button', { name: '使用快照', exact:true }).click();
    }
    const panel = page.getByRole('complementary', { name: '文件预览：报告.md', exact: true });
    await panel.getByRole('button', { name:'查看明细', exact:true }).click();
    await page.getByRole('cell', { name: index ? '第二份归档' : '归档值', exact:true }).waitFor();
    await page.getByRole('button', { name:'关闭文件预览', exact:true }).click();
  }
  assert.equal(await page.evaluate(() => window.workApp.work.snapshot.results.entries[0].read), undefined);
  console.log('PASS identical reports open their own archived CSV via menu and missing-original fallback, preserving unread status');
  await app.evaluate((_, entries) => globalThis.seedWorkResults(entries), [older, newest, text, fileOnly, failed, cancelled, linked, ...noise]);
  await page.evaluate(() => window.workApp.work.refresh());
  const sidebar = page.getByRole('complementary', { name: '事项导航', exact: true });
  const searchButton = sidebar.getByRole('button', { name: '搜索', exact: true });
  const search = sidebar.getByRole('searchbox', { name: '搜索事项', exact: true });
  const hits = sidebar.getByRole('navigation', { name: '事项搜索结果' });
  const rows = results.locator('article[data-result-id]');
  const visibleIds = () => rows.evaluateAll(elements => elements.map(element => element.dataset.resultId).filter(id => id.startsWith('exhibit-')));
  const combined = [text.id, fileOnly.id, newest.id, newest.id, newest.id, older.id];
  assert.deepEqual(await visibleIds(), combined);
  const resultTools = page.getByRole('group', { name: '当前页面工具栏', exact: true }).getByRole('group', { name: '成果工具栏', exact: true });
  assert.equal(await resultTools.getByRole('button', { name: '搜索成果', exact: true }).count(), 0);
  const layouts = resultTools.getByRole('radiogroup', { name: '文件显示布局', exact: true });
  const grid = layouts.getByRole('radio', { name: '缩略图视图', exact: true });
  const list = layouts.getByRole('radio', { name: '列表视图', exact: true });
  assert.equal(await list.getAttribute('aria-checked'), 'true');
  assert.equal(await resultTools.getByRole('tab').count(), 0);
  const row = id => rows.and(results.locator(`[data-result-id="${id}"]`));
  const detail = results.getByRole('region', { name: '成果详情', exact: true });
  const closeDetail = () => detail.getByRole('button', { name: '关闭成果详情' }).click();
  const closeFile = () => page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
  const fileButton = (id, name) => row(id).getByRole('button', { name: `预览文件：${name}`, exact: true });
  const openSource = async (id, name) => {
    await fileButton(id, name).click({ button: 'right' });
    await page.getByRole('menu', { name: '文件操作', exact: true }).getByRole('menuitem', { name: '查看所属成果', exact: true }).click();
  };
  const output = path.resolve('test-results/work-results');
  await mkdir(output, { recursive: true });
  const capture = name => page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
  const assertFullWidth = async layout => {
    const pane = await results.locator('[data-work-scroll="page"]').boundingBox();
    const content = await results.locator(`[data-layout="${layout}"]:has(> article)`).boundingBox();
    const left = content.x - pane.x;
    const right = pane.x + pane.width - content.x - content.width;
    assert(left >= 0 && left <= 24 && right >= 0 && right <= 32,
      `Results ${layout} should fill its pane, got ${left}px left and ${right}px right`);
  };
  assert.equal(await row(text.id).getByText('入口说明已核对。', { exact: true }).count(), 0);
  assert.equal(await row('result-0').getByText('执行结束', { exact: true }).count(), 0);
  await row(text.id).getByRole('button', { name: text.title, exact: true }).click();
  await detail.getByText('入口说明已核对。', { exact: true }).waitFor();
  await detail.getByText('西门可作为无障碍入口。', { exact: true }).waitFor();
  assert.equal(await row(text.id).getByText('西门可作为无障碍入口。', { exact: true }).count(), 0);
  await fileButton(newest.id, '展览清单.html').waitFor();
  await capture('delivery-preview');
  await closeDetail();
  const poster = row(fileOnly.id).getByRole('button', { name: '预览文件：展览海报.png', exact: true });
  assert.equal(await row(fileOnly.id).getByRole('button', { name: fileOnly.title, exact: true }).count(), 0);
  await poster.click();
  assert.equal(await detail.count(), 0);
  await closeFile();
  await openSource(fileOnly.id, '展览海报.png');
  await detail.getByRole('heading', { name: fileOnly.title, exact: true }).waitFor();
  await closeDetail();
  assert.equal(await row(newest.id).locator('[data-slot="file-card"]').count(), 3);
  assert.equal(await row(newest.id).getByText('Result', { exact: true }).count(), 0);
  assert.equal(await row(newest.id).getByText('交付 v2', { exact: true }).count(), 0);
  assert.equal(await row(newest.id).getByText(project.name, { exact: true }).count(), 3);
  await openSource(newest.id, '展览清单.html');
  await detail.getByText(project.name, { exact: true }).waitFor();
  assert.equal(await detail.locator('[data-slot="file-card"]').count(), 3);
  await closeDetail();
  await entry.click();
  assert.deepEqual(await visibleIds(), combined);
  const labelLeft = async label => (await label.boundingBox()).x;
  const fileLeft = await labelLeft(poster.locator('strong'));
  const titleLeft = await labelLeft(row(text.id).getByRole('button', { name: text.title, exact: true }).locator('span').last());
  assert(Math.abs(fileLeft - titleLeft) < 1, 'File names and text results should share a left edge');
  assert.equal(await row(newest.id).getByText('v2', { exact: true }).count(), 3);
  await row(older.id).getByText('v1', { exact: true }).waitFor();
  await assertFullWidth('list');
  await capture('unified-results');

  await grid.click();
  assert.equal(await grid.getAttribute('aria-checked'), 'true');
  assert.deepEqual(await visibleIds(), combined);
  await row(fileOnly.id).locator('img[src^="blob:"]').waitFor();
  const previewImage = await row(fileOnly.id).locator('img[src^="blob:"]').boundingBox();
  const previewName = await poster.locator('strong').boundingBox();
  assert(previewName.y > previewImage.y + previewImage.height, 'Thumbnail should sit above its caption');
  await assertFullWidth('grid');
  const textButton = row(text.id).getByRole('button', { name: text.title, exact: true });
  for (const [tile, open] of [[row(text.id), textButton], [row(fileOnly.id), poster]]) {
    const box = await tile.boundingBox();
    await tile.hover({ position: { x: box.width / 2, y: box.height - 10 } });
    assert(await open.evaluate(el => el.matches(':hover')), 'The whole tile including its caption opens the same result');
    assert.equal(await open.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
    assert.notEqual(await tile.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
  }
  await page.mouse.move(20, 80);
  await capture('results-thumbnails');
  await poster.click();
  await page.getByRole('complementary', { name: '文件预览：展览海报.png', exact: true }).waitFor();
  await capture('results-thumbnails-with-preview');
  await closeFile();
  await navigation.getByRole('button', { name: '全部任务', exact: true }).click();
  await entry.click();
  await grid.waitFor();
  assert.equal(await grid.getAttribute('aria-checked'), 'true');
  await list.click();
  assert.deepEqual(await visibleIds(), combined);

  const htmlFile = fileButton(newest.id, '展览清单.html');
  await htmlFile.click();
  const filePreview = page.getByRole('complementary', { name: '文件预览：展览清单.html', exact: true });
  await filePreview.waitFor();
  assert((await filePreview.boundingBox()).x >= (await results.boundingBox()).x + (await results.boundingBox()).width - 1);
  assert.equal(await detail.count(), 0);
  await page.frameLocator('iframe[title="HTML 文件预览"]').getByRole('heading', { name: '展览清单', exact: true }).waitFor();
  const html = page.frameLocator('iframe[title="HTML 文件预览"]');
  await html.getByRole('img', { name: '现场海报' }).evaluate(async image => {
    await image.decode();
    if (!image.naturalWidth) throw Error('Original HTML did not load its sibling asset');
  });
  await filePreview.getByRole('button', { name: '打开所在文件夹', exact: true }).click();
  await assertRevealed(original);
  await app.evaluate(() => { globalThis.fixtureRevealedLocalFile = null; });
  await capture('local-file-preview');
  await closeFile();
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '预览文件：展览清单.html');
  await htmlFile.click({ button: 'right', position: { x: 43, y: 14 } });
  const fileMenu = page.getByRole('menu', { name: '文件操作', exact: true });
  await fileMenu.getByRole('menuitem', { name: '预览', exact: true }).waitFor();
  await fileMenu.getByRole('menuitem', { name: '打开所在文件夹', exact: true }).click();
  await assertRevealed(original);
  async function assertRevealed(expected) {
    for (let i = 0; i < 50; i++) {
      if (await app.evaluate(() => globalThis.fixtureRevealedLocalFile) === expected) return;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    assert.equal(await app.evaluate(() => globalThis.fixtureRevealedLocalFile), expected);
  }
  await htmlFile.click({ button: 'right' });
  await fileMenu.getByRole('menuitem', { name: '预览归档快照', exact: true }).click();
  await html.getByRole('heading', { name: '展览清单' }).waitFor();
  assert.equal(await html.locator('img').count(), 0);
  await closeFile();
  await rename(original, original + '.moved');
  try {
    const target = row(newest.id).locator('[data-local-file]').first();
    const prompt = page.getByRole('dialog', { name: '找不到项目原件' });
    await target.click();
    await prompt.getByRole('button', { name: '取消' }).click();
    assert.equal(await filePreview.count(), 0);
    await target.click({ button: 'right' });
    await fileMenu.getByRole('menuitem', { name: '打开所在文件夹' }).click();
    await prompt.waitFor();
    assert.equal(await app.evaluate(() => globalThis.fixtureRevealedLocalFile), original);
    await prompt.getByRole('button', { name: '使用快照' }).click();
    await assertRevealed(files[1].path);
    await target.click();
    await prompt.getByRole('button', { name: '使用快照' }).click();
    await html.getByRole('heading', { name: '展览清单' }).waitFor();
    assert.equal(await html.locator('img').count(), 0);
    await closeFile();
  } finally {
    await rename(original + '.moved', original);
    await page.evaluate(() => dispatchEvent(new Event('focus')));
  }

  await row(newest.id).getByRole('button', { name: '成果操作：展览清单.html', exact: true }).click();
  await page.getByRole('menu', { name: '成果操作', exact: true }).getByRole('menuitem', { name: '查看执行记录', exact: true }).click();
  await page.waitForFunction(() => window.workApp.work.selectedId === 'sub_report');
  await page.getByRole('button', { name: '返回上一页', exact: true }).click();
  assert.deepEqual(await visibleIds(), combined);
  const filterPanel = await openResultsFilters(page);
  const filterFields = filterPanel.getByRole('listbox', { name: '筛选字段', exact: true });
  assert.deepEqual((await filterFields.getByRole('option').allTextContents()).map(label => label.trim()), ['任务', '项目', '会话', '文件类型', '结果时间']);
  await filterFields.getByRole('option', { name: '任务', exact: true }).hover();
  await filterPanel.getByRole('listbox', { name: '任务', exact: true }).getByRole('option', { name: '展览筹备任务', exact: true }).waitFor();
  await filterFields.getByRole('option', { name: '会话', exact: true }).hover();
  await filterPanel.getByRole('listbox', { name: '会话', exact: true }).getByRole('option').first().waitFor();
  assert.equal(await filterPanel.getByText('全部', { exact: true }).count(), 0);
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
  assert.equal(await row('result-54').getAttribute('data-selected'), 'true');
  await results.getByRole('button', { name: '加载更早的成果', exact: true }).waitFor({ state: 'hidden' });
  await search.fill('展览');
  for (const name of ['匹配项目', '匹配任务', '匹配成果', '匹配文件'])
    await hits.getByRole('region', { name, exact: true }).waitFor();
  await hits.getByRole('region', { name: '匹配文件' }).getByRole('button', { name: '展览布置说明.md', exact: true }).click();
  await page.getByRole('heading', { name: '展览布置', exact: true }).waitFor();
  await fileButton(newest.id, '展览布置说明.md').waitFor();
  assert.equal(await detail.count(), 0);
  await closeFile();
  await search.press('Escape');
  await searchButton.click();
  await openSource(older.id, '展览清单.html');
  await detail.getByText(older.summary, { exact: true }).waitFor();

  const projectList = page.getByRole('navigation', { name: '项目列表', exact: true });
  await projectList.getByRole('button', { name: project.name, exact: true }).click();
  await page.getByRole('tablist', { name: '项目视图', exact: true }).getByRole('tab', { name: '概览', exact: true }).click();
  const projectOverview = page.getByRole('region', { name: '项目概览', exact: true });
  const linkedFile = { name: '预览文件：展览复盘.md', exact: true };
  await projectOverview.getByRole('button', linkedFile).waitFor();
  await projectOverview.getByRole('button', { name: '查看成果', exact: true }).click();
  const linkedAttachment = row(linked.id).getByRole('button', linkedFile);
  await linkedAttachment.waitFor();
  await row(linked.id).getByText('展览筹备任务', { exact: true }).waitFor();
  await closeDetail();
  await assertFullWidth('list');
  await capture('project-results-list');
  await grid.click();
  await assertFullWidth('grid');
  await capture('project-results-grid');
  await list.click();
  await linkedAttachment.click();
  await page.getByRole('heading', { name: '本地展览复盘正文', exact: true }).waitFor();
  const documentPanel = page.getByRole('complementary', { name: '文件预览：展览复盘.md' });
  const documentBody = documentPanel.locator('.client-file-body');
  await documentPanel.getByRole('table').waitFor();
  await capture('project-results-linked-report');
  await documentPanel.getByRole('radio', { name: '源码' }).click();
  assert.equal(await documentBody.locator('pre').textContent(), report);
  await documentPanel.getByRole('radio', { name: '预览' }).click();
  await documentPanel.getByRole('button', { name: '展开全部' }).click();
  const measure = await documentBody.locator('.reading-text').evaluate(el => el.clientWidth);
  assert(measure > 600 && measure <= 800);
  await documentPanel.getByRole('button', { name: '恢复对话' }).click();
  await page.setViewportSize({ width: 420, height: 730 });
  await page.evaluate(() => window.workApp.setTheme('dark'));
  await page.locator('html[data-theme="dark"]').waitFor();
  await capture('report-dark-narrow');
  assert(await documentPanel.locator('header').evaluate(el => el.scrollWidth === el.clientWidth && el.querySelector('strong').clientWidth > 80));
  assert(await documentBody.evaluate(el => el.scrollWidth === el.clientWidth));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => window.workApp.setTheme('light'));
  await closeFile();
  assert.deepEqual(await visibleIds(), [newest.id, newest.id, newest.id, older.id]);
  await entry.click();
  assert.deepEqual(await visibleIds(), [newest.id, older.id]);
  await openSource(older.id, '展览清单.html');
  await page.evaluate(() => window.workApp.setTheme('dark'));
  await page.locator('html[data-theme="dark"]').waitFor({ state: 'attached' });
  await page.setViewportSize({ width: 720, height: 780 });
  assert(await results.evaluate(node => node.scrollWidth <= node.clientWidth));
  await detail.getByText(older.summary, { exact: true }).waitFor();
  await detail.getByRole('button', { name: '返回成果列表', exact: true }).click();
  await capture('results-dark-narrow');
  await page.setViewportSize({ width: 320, height: 670 });
  const fileHeader = row(newest.id).locator('header');
  const filename = await fileHeader.locator('strong').boundingBox();
  const date = await fileHeader.locator('time').boundingBox();
  assert(date.y >= filename.y + filename.height, 'Date should move below the file name on narrow screens');
  assert(await fileHeader.evaluate(node => node.scrollWidth <= node.clientWidth));
  await capture('results-compact');
  await page.setViewportSize({ width: 600, height: 780 });
  await grid.click();
  assert(await results.evaluate(node => node.scrollWidth <= node.clientWidth));
  await htmlFile.click();
  await filePreview.waitFor();
  await results.waitFor({ state: 'hidden' });
  await capture('file-preview-dark-narrow');
  await closeFile();
  await htmlFile.waitFor();
  await list.click();
  assert.deepEqual(await visibleIds(), [newest.id, older.id]);
  await page.evaluate(() => window.workApp.work.select('sub_failed'));
  await page.getByText('模型鉴权失败，请检查配置', { exact: true }).first().waitFor();
  console.log('PASS unified results, stable chronology, older-page deduplication, file filters and project scope');
}

export async function runAttentionDelivery({ app, page, callWork, exchange, tasks, details }) {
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
  assert.deepEqual(await filters.getByRole('radio').allTextContents(), ['全部', '待答复', '待验收', '已阻塞', '已暂缓']);
  const filterWidth = (await filters.boundingBox()).width;
  await filters.getByRole('radio', { name: '已暂缓', exact: true }).click();
  await inbox.getByText('当前没有已暂缓的事项').waitFor();
  assert(Math.abs((await filters.boundingBox()).width - filterWidth) < 2, 'Empty filters should retain their width');
  await inbox.getByRole('button', { name: '查看全部待处理事项' }).click();
  assert.equal(await filters.getByRole('radio', { name: '全部', exact: true }).getAttribute('aria-checked'), 'true');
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
    await filters.getByRole('radio', { name: '待验收', exact: true }).click();
    await inbox.getByText('当前离线，暂无法确认待处理事项', { exact: true }).waitFor();
    assert.equal(await inbox.getByText('当前没有待验收的事项', { exact: true }).count(), 0);
  } finally {
    await network.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await network.detach();
  }
  await inbox.getByText('当前没有待验收的事项', { exact: true }).waitFor();
  await questions.click();
  await row(second).click();
  assert.equal(await answerB.inputValue(), '周五 16:00，无障碍入口。');
  const split = page.locator('#toggle-split-chat');
  if (await split.getAttribute('aria-expanded') === 'true') await split.click();
  assert.equal(await page.locator('#view-title').evaluate(node => getComputedStyle(node.closest('header')).borderBottomWidth), '1px');
  assert(await filters.evaluate(node => node.parentElement.querySelector('[data-work-scroll="attention-list"]') !== null));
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
  const authorization = page.getByRole('dialog', { name: '允许执行器写入首页？' });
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
  const rowFor = resultId => results.locator(`article[data-result-id="${resultId}"]`).first();
  const showDelivery = async (id, version) => {
    await rowFor(id).getByRole('button', { name: /^成果操作：/ }).click();
    await page.getByRole('menu', { name: '成果操作', exact: true })
      .getByRole('menuitem', { name: `查看交付 v${version}`, exact: true }).click();
  };
  await rowFor(accepted.resultId).waitFor();
  const resultOrder = () => results.locator('article[data-result-id]').evaluateAll(rows => rows.map(row => [row.dataset.resultId, row.querySelector('time').dateTime, row.querySelector('[data-local-file]')?.getAttribute('data-local-file')]));
  const initialResults = await resultOrder();
  assert(initialResults.length >= 2);
  assert.deepEqual(initialResults, [...initialResults].sort((a, b) => Date.parse(b[1]) - Date.parse(a[1]) || a[0].localeCompare(b[0])));
  assert.equal(new Set(initialResults.map(([id, , file]) => JSON.stringify([id, file]))).size, initialResults.length);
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
  const attachments = results.locator(`article[data-result-id="${old.resultId}"]`);
  await attachments.getByRole('button', { name: '预览文件：' + file.name, exact: true }).click({ button: 'right' });
  const copied = page.waitForResponse(response => response.url().endsWith('/file-copy') && response.request().method() === 'POST');
  await page.getByRole('menu', { name: '文件操作', exact: true }).getByRole('menuitem', { name: '另存此版到原件目录', exact: true }).click();
  const copyResponse = await copied;
  assert.equal(copyResponse.status(), 201);
  assert.equal(await readFile((await copyResponse.json()).path, 'utf8'), await readFile(file.path, 'utf8'));
  const savedFile = file.path + '.hold';
  await rename(file.path, savedFile);
  try {
    await page.evaluate(() => dispatchEvent(new Event('focus')));
    await attachments.getByRole('button', { name: '查看文件问题：' + file.name, exact: true }).waitFor();
    await capture('08-missing-file');
  } finally {
    await rename(savedFile, file.path);
    await page.evaluate(() => dispatchEvent(new Event('focus')));
  }
  await showDelivery(old.resultId, 1);
  await delivery.getByText('历史版本 · 只读', { exact: true }).waitFor();
  await delivery.locator('strong').filter({ hasText: /^交付 v1$/ }).waitFor();
  assert.equal(await delivery.locator('[data-current-delivery] [data-local-file]').first().getAttribute('data-local-file'), file.path);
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

  const agenda = await callWork('create', {
    projectId: book.projectId, title: '核对本轮议程', executor: 'internal', stage: 'todo',
    acceptanceCriteria: ['必须交 agenda.html'],
  });
  const { task_id } = await callWork('run', { item_id: agenda.id });
  const worker = tasks.find(task => task.id === task_id);
  await writeFile(path.join(worker.workdir, 'attendance.csv'), 'UNRELATED');
  worker.endedAt = Date.now();
  details[task_id].steps.push({
    kind: 'message', at: worker.endedAt,
    output: '本轮交付：[议程](agenda.html)。其他任务：`attendance.csv`。',
  });
  worker.status = 'done';
  await openPanel('attention');
  await filters.getByRole('radio', { name: '待核查', exact: true }).click();
  await row(agenda).click();
  await detail.getByText(/文件不存在.*agenda\.html/).first().waitFor();
  assert.equal(await detail.getByRole('button', { name: /^验收 v/ }).count(), 0);
  const blocked = await current(agenda);
  const receipt = blocked.executions.at(-1);
  assert.equal(blocked.stage, 'delivery_failed');
  assert.equal(receipt.status, 'done');
  assert.match(receipt.deliveryError, /agenda\.html/);
  assert.equal(receipt.files, undefined);
  const status = await page.evaluate(async ({ id, resultId }) => {
    const response = await fetch('beings://desktop/api/work/items/' + id + '/acceptance', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Being-Endpoint': 'fixture-being' },
      body: JSON.stringify({ resultId, expectedVersion: 1 }),
    });
    return response.status;
  }, { id: agenda.id, resultId: receipt.resultId });
  assert.equal(status, 409);
  assert.equal((await current(agenda)).acceptedResultId, undefined);
  await capture('10-missing-delivery');
  console.log('PASS 缺失的议程显示归档失败原因，未归档旁件，强制验收返回 409');
}
