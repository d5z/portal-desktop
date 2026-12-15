import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

export async function runWorkLayout({ page, root, output }) {
  const resize = async (width, height) => {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  const capture = name => page.screenshot({ path: path.join(output, 'layout-' + name + '.png'), animations: 'disabled' });
  await resize(1250, 730);
  await page.getByRole('button', { name: '事项', exact: true }).click();
  const split = page.locator('#toggle-split-chat');
  if (await split.getAttribute('aria-expanded') === 'true') await split.click();

  // More than eight destinations enables the searchable move menu.
  const directories = ['季度交付', '开放日网站', '物料设计', '直播筹备', '志愿者培训', '活动摄影', '嘉宾邀请', '场地布置', '资料归档']
    .map(name => path.join(root, 'projects', name));
  for (const directory of directories) await mkdir(directory, { recursive: true });
  const { simple, parent, child } = await page.evaluate(async directories => {
    const { work } = window.workApp;
    const projects = [];
    for (const directory of directories)
      projects.push(await work.workRequest('projects', 'POST', { directory }, 'subagent'));
    const create = fields => work.workRequest('items', 'POST', fields);
    const projectId = projects[0].id;
    const simple = await create({ title: '审核官网上线说明' });
    await create({ title: '核对报名名单', stage: 'review' });
    await create({ title: '更新交付文档', executor: 'internal' });
    const parent = await create({
      title: '准备开放日现场展示图、直播素材和介绍手册，确认海报尺寸并通知合作方',
      projectId, executor: 'internal', priority: 'high', dueDate: '2026-12-20',
      labels: ['活动海报与现场素材设计', '验收', '文档'],
    });
    const child = await create({ title: '确认签到表', projectId, parentId: parent.id });
    await work.refresh();
    work.selectProject('');
    return { simple, parent, child };
  }, directories);
  const surface = page.locator('[data-work-scroll="page"]');
  const task = item => surface.locator('[data-work-item="' + item.id + '"]');
  const menu = async name => {
    await task(simple).click({ button: 'right' });
    await page.getByRole('menuitem', { name, exact: true }).click();
  };
  const verifyChoices = async dialog => {
    const input = dialog.getByRole('combobox');
    await input.waitFor();
    const list = dialog.getByRole('listbox');
    assert(await list.evaluate(list => list.scrollHeight > list.clientHeight));
    const choices = list.locator('[role="option"]:has(small)');
    assert.equal(await choices.count(), directories.length);
    assert(await choices.evaluateAll(rows => rows.every(row => {
      const box = row.getBoundingClientRect();
      const label = row.querySelector('strong').getBoundingClientRect();
      const detail = row.querySelector('small').getBoundingClientRect();
      return box.top <= label.top && label.bottom <= detail.top && detail.bottom <= box.bottom;
    })), 'Both lines must fit inside the clickable option');
    await input.press('ArrowUp');
    const last = list.getByRole('option').last();
    assert.equal(await input.getAttribute('aria-activedescendant'), await last.getAttribute('id'),
      'ArrowUp from the first choice wraps to the last choice');
    assert(await last.evaluate(option => {
      const active = option.getBoundingClientRect();
      const box = option.closest('[role="listbox"]').getBoundingClientRect();
      return active.top >= box.top - 1 && active.bottom <= box.bottom + 1;
    }), 'The last choice scrolls into view');
    assert(await dialog.evaluate(panel => panel.scrollHeight <= panel.clientHeight + 1 && panel.scrollWidth <= panel.clientWidth + 1),
      'Only the choices scroll, keeping search and actions visible');
  };
  await menu('移动到项目…');
  await verifyChoices(page.getByRole('dialog', { name: '移动到项目', exact: true }));
  await capture('move');
  await page.keyboard.press('Escape');
  await menu('选择任务');
  const batch = page.getByRole('group', { name: '任务多选' });
  await batch.getByRole('button', { name: '选择当前结果' }).click();
  assert(await batch.evaluate(bar => [...bar.querySelectorAll('button, select')].every(control => {
    const box = control.getBoundingClientRect();
    const bounds = bar.getBoundingClientRect();
    return box.height < bounds.height && box.top > bounds.top && box.bottom < bounds.bottom;
  })));
  await capture('batch');
  await resize(320, 600);
  assert(await batch.evaluate(bar => bar.scrollWidth <= bar.clientWidth));
  await batch.getByRole('button', { name: '退出多选' }).click();

  await page.evaluate(() => window.workApp.work.views.setDisplay({
    nested: true, fields: { priority: true, labels: true, project: true, dueDate: true, execution: true },
  }));
  for (const width of [320, 460, 620, 1250]) {
    await resize(width, 800);
    const title = await task(parent).boundingBox();
    assert(title.width >= 40, 'Task actions leave room for the title at ' + width);
    assert((await task(child).boundingBox()).x > title.x, 'Nested children are indented');
    assert(await surface.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
    await capture('tasks-' + width);
  }

  await resize(500, 450);
  await page.evaluate(id => window.workApp.work.select(id), simple.id);
  const detail = page.getByRole('region', { name: '任务详情', exact: true });
  await detail.getByRole('button', { name: '添加属性', exact: true }).click();
  await detail.getByRole('option', { name: '所属项目', exact: true }).click();
  const chooser = detail.getByRole('dialog', { name: '所属项目', exact: true });
  await verifyChoices(chooser);
  const targetId = await chooser.locator('[role="option"][data-active]').getAttribute('data-value');
  assert(targetId);
  await capture('project-picker');
  await chooser.getByRole('combobox').press('Enter');
  await chooser.getByRole('button', { name: '保存', exact: true }).click();
  await chooser.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(async id => (await window.workApp.work.workRequest('items/' + id)).projectId, simple.id), targetId);
  console.log('PASS task and batch layout, nested titles, project menu scrolling and keyboard selection');
}
