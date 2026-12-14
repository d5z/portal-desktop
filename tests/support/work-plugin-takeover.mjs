import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function runWorkPluginTakeover({ page, bookModel, callWork, tasks, details, network, output, projectDirectory }) {
  const chat = page.frameLocator('#chat-frame');
  const plugin = page.frameLocator('iframe.plugin-frame');
  const rail = page.locator('#rail-work-trigger');
  const entry = id => plugin.locator(`[data-entry="${id}"]`);
  const nav = plugin.getByRole('navigation', { name: '事项页面' });
  const enable = enabled => page.evaluate(async value => {
    const model = window.workApp.plugins;
    await model.act(() => model.api.setEnabled('beings.work-example', value));
  }, enabled);
  const send = async text => {
    await chat.locator('#input').fill(text);
    const response = page.waitForResponse(row => row.url().endsWith('/api/chat/stream') && row.request().method() === 'POST');
    await chat.locator('#send-btn').click();
    assert.equal((await response).status(), 200);
  };

  await page.setViewportSize({ width: 1700, height: 900 });
  await chat.locator('#input').waitFor();
  await page.evaluate(async () => {
    await window.workApp.plugins.refresh();
    window.workApp.closePlace();
  });
  await rail.click();
  await plugin.getByRole('heading', { name: '目标', exact: true }).waitFor();
  await page.evaluate(() => window.workApp.closePlace());
  await page.locator('iframe.plugin-frame').waitFor({ state: 'detached' });

  const source = '/work /doc 准备事项接管验收';
  let item;
  bookModel.respond = async request => {
    const sourceRef = /事项消息标识 ([0-9a-f-]{36})/.exec(request)?.[1];
    assert(sourceRef);
    const { project } = await callWork('add-project', { directory: projectDirectory });
    item = await callWork('create', { title: '接管验收任务', projectId: project.id, executor: 'internal', sourceRef });
    return `请查看[接管验收任务](beings://work/${item.id})。`;
  };
  await send(source);
  await plugin.getByRole('heading', { name: '全部任务', exact: true }).waitFor();
  const link = chat.locator('.message.being').getByText('接管验收任务', { exact: true });
  await link.click();
  await entry(item.id).getByRole('button', { name: '返回来源消息' }).waitFor();
  assert.deepEqual((await callWork('item', { item_id: item.id })).chatSource, { sceneId: 'scene-main', seq: 1 });

  let contextText;
  bookModel.respond = async request => {
    contextText = request;
    return '已读取右侧任务。';
  };
  await send('这个任务现在做到哪里？');
  await chat.getByText('已读取右侧任务。', { exact: true }).waitFor();
  assert(contextText.includes('task.get id=' + item.id));
  await chat.locator('body').evaluate(() => {
    window.workContexts = [];
    window.addEventListener('message', event => {
      if (event.data?.type === 'beings:work-view') window.workContexts.push(event.data.href);
    });
  });
  const splitToggle = page.locator('#toggle-split-chat');
  await splitToggle.click();
  const chatFrame = page.frames().find(frame => frame.url().startsWith('beings://chat/'));
  await chatFrame.waitForFunction(() => window.workContexts.at(-1) === '');
  await splitToggle.click();
  // The chat frame loses the Work reference when hidden. Wait for the current
  // item to be restored before navigating back through the resized plugin.
  await chatFrame.waitForFunction(id => window.workContexts.at(-1) === `beings://work/${id}#read`, item.id);
  const sourceResponse = page.waitForResponse(row => row.url() === `beings://desktop/api/work/items/${item.id}?view=source`);
  await entry(item.id).getByRole('button', { name: '返回来源消息' }).click();
  assert.deepEqual(await (await sourceResponse).json(), { sceneId: 'scene-main', seq: 1 });
  const sourceMessage = chat.locator('.message.index-target[data-history-seq="1"]');
  await sourceMessage.waitFor();
  assert.match(await sourceMessage.innerText(), /准备事项接管验收/);

  const runId = (await callWork('run', { item_id: item.id, request_id: 'takeover-run' })).task_id;
  const file = path.join(projectDirectory, 'takeover.html');
  await writeFile(file, '<!doctype html><h1>事项归档预览</h1>');
  const task = tasks.find(row => row.id === runId);
  Object.assign(task, { status: 'done', endedAt: Date.now() });
  details[runId].steps.push({ kind: 'message', at: task.endedAt, output: `已交付 [接管验收](<${file}>)` });
  bookModel.respond = async () => `[打开这次交付](beings://work/${runId}#result=${runId})`;
  await send('打开归档结果。');
  await chat.locator('.message.being').getByText('打开这次交付', { exact: true }).click();
  await plugin.getByRole('heading', { name: '工作结果', exact: true }).waitFor();
  const preview = entry(runId).getByRole('button', { name: '预览 takeover.html' });
  await preview.waitFor();
  await writeFile(file, '<!doctype html><h1>工作区文件已改动</h1>');
  const fileResponse = page.waitForResponse(row => row.url().includes(`/api/work/results/${runId}/files/0`));
  await preview.click();
  assert.equal((await fileResponse).status(), 200);
  await page.frameLocator('iframe[title="HTML 文件预览"]').getByRole('heading', { name: '事项归档预览' }).waitFor();
  await page.screenshot({ path: path.join(output, 'work-plugin-takeover.png'), animations: 'disabled' });
  await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
  await page.locator('iframe[title="HTML 文件预览"]').waitFor({ state: 'detached' });

  // Closing the preview resizes the plugin frame. Use keyboard navigation
  // while its pointer coordinates are changing and verify the actual read.
  const [catalog] = await Promise.all([
    page.waitForResponse(row => row.url().endsWith('/api/work/imports?view=overview') && row.request().method() === 'GET'),
    nav.getByRole('button', { name: '导入 / 同步', exact: true }).press('Enter'),
  ]);
  assert.equal(catalog.status(), 200);
  assert((await catalog.json()).sessions.some(session => session.id === 'agent_codex_history'));
  await plugin.getByRole('checkbox', { name: /长会话性能检查/ }).check();
  const importResponse = page.waitForResponse(row => row.url().includes('/api/work/imports?view=overview') && row.request().method() === 'PATCH');
  await plugin.getByRole('button', { name: '同步所选内容', exact: true }).click();
  const imported = await importResponse;
  assert.equal(imported.status(), 200);
  assert.deepEqual(imported.request().postDataJSON().add.taskIds, ['agent_codex_history']);
  await nav.getByRole('button', { name: '执行记录', exact: true }).click();
  await entry('agent_codex_history').locator('summary').click();
  await entry('agent_codex_history').getByText(/第 65 轮回复/).waitFor();

  await link.click();
  await entry(item.id).getByRole('button', { name: '返回来源消息' }).waitFor();
  await enable(false);
  await page.locator('iframe.plugin-frame').waitFor({ state: 'detached' });
  await page.getByRole('heading', { name: '接管验收任务', exact: true }).first().waitFor();
  await page.waitForFunction(() => window.workApp.work.snapshot?.importedTaskIds?.includes('agent_codex_history'));
  await page.evaluate(() => window.workApp.closePlace());
  await rail.click();
  await page.getByRole('heading', { name: item.title, exact: true }).first().waitFor();
  await page.evaluate(() => window.workApp.closePlace());
  bookModel.respond = async () => '已打开内置事项。';
  await send('/work 查看内置事项');
  await page.getByRole('region', { name: '任务列表', exact: true }).waitFor();
  await link.click();
  await chat.getByRole('dialog', { name: '任务小窗' }).getByRole('button', { name: '打开交付与验收' }).click();
  await page.waitForFunction(id => window.workApp.work.deliveryResultId === id, runId);
  await page.getByRole('heading', { name: item.title, exact: true }).first().waitFor();
  await enable(true);
  await entry(item.id).getByRole('button', { name: '返回来源消息' }).waitFor();
  const observed = network.filter(row => /[?&]view=(overview|source)(?:&|$)/.test(row.url));
  assert(observed.some(row => row.url.includes('/api/work/imports?view=overview') && row.status === 200 && row.mimeType === 'application/json'));
  await writeFile(path.join(output, 'work-plugin-takeover-network.json'), JSON.stringify(observed, null, 2) + '\n');
  console.log('PASS: Work rail, slash command and chat links, split context, source history, delivery preview, session import and activation fallback.');
}
