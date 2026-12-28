import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { waitForPluginResult } from './plugin-fixture.mjs';

export async function runWorkPluginTakeover({ page, bookModel, callWork, tasks, details, network, output, projectDirectory }) {
  const chat = page.locator('#chat-frame');
  const plugin = page.frameLocator('iframe.plugin-frame');
  const rail = page.locator('#rail-work-trigger');
  const frame = plugin.locator('input');
  const waitForLocation = async (page, id = '') => {
    await frame.evaluate(input => {
      if (!input.dataset.page) {
        grove.onUnload(grove.work.onLocationChange(location => {
          input.dataset.page = location.page;
          input.dataset.id = location.id || '';
        }));
      }
    });
    await plugin.locator(`input[data-page="${page}"][data-id="${id}"]`).waitFor();
  };
  const enable = enabled => page.evaluate(async value => {
    const model = window.workApp.plugins;
    await model.act(() => model.api.setEnabled('test.board', value));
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
  await waitForLocation('goals');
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
  const link = chat.locator('.message.being').getByText('接管验收任务', { exact: true });
  await link.waitFor();
  assert.equal(await page.evaluate(() => window.workApp.view), 'chat');
  await link.click();
  await waitForLocation('items', item.id);
  assert.deepEqual((await callWork('item', { item_id: item.id })).chatSource, { sceneId: 'scene-main', seq: 1 });

  let contextText;
  bookModel.respond = async request => {
    contextText = request;
    return '已读取右侧任务。';
  };
  await send('这个任务现在做到哪里？');
  await chat.getByText('已读取右侧任务。', { exact: true }).waitFor();
  assert(contextText.includes('task.get id=' + item.id));
  await page.evaluate(() => {
    window.workContexts = [];
    const send = window.workApp.post;
    window.workApp.post = message => {
      if (message.type === 'beings:work-view') window.workContexts.push(message.href);
      send(message);
    };
  });
  const splitToggle = page.locator('#toggle-split-chat');
  await splitToggle.click();
  const chatFrame = page.mainFrame();
  await chatFrame.waitForFunction(() => window.workContexts.at(-1) === '');
  await splitToggle.click();
  // The chat frame loses the Work reference when hidden. Wait for the current
  // item to be restored before navigating back through the resized plugin.
  await chatFrame.waitForFunction(id => window.workContexts.at(-1) === `beings://work/${id}#read`, item.id);
  const sourceResponse = page.waitForResponse(row => row.url() === `beings://desktop/api/work/items/${item.id}?view=source`);
  await frame.evaluate((_, id) => grove.work.openSource({ kind: 'item', id }), item.id);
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
  await waitForLocation('results', runId);
  const archived = await waitForPluginResult(page, runId);
  assert.equal(archived.files[0].name, 'takeover.html');
  await writeFile(file, '<!doctype html><h1>工作区文件已改动</h1>');
  const fileResponse = page.waitForResponse(row => row.url().includes(`/api/work/results/${runId}/files/0`));
  await frame.evaluate((_, result) => grove.work.previewFile(result.id, result.files[0].id), archived);
  assert.equal((await fileResponse).status(), 200);
  await page.frameLocator('iframe[title="HTML 文件预览"]').getByRole('heading', { name: '事项归档预览' }).waitFor();
  await page.screenshot({ path: path.join(output, 'work-plugin-takeover.png'), animations: 'disabled' });
  await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
  await page.locator('iframe[title="HTML 文件预览"]').waitFor({ state: 'detached' });

  await frame.evaluate(() => grove.work.focus({ page: 'imports' }));
  await waitForLocation('imports');
  const [catalog] = await Promise.all([
    page.waitForResponse(row => row.url().endsWith('/api/work/imports?view=overview') && row.request().method() === 'GET'),
    frame.evaluate(() => grove.work.imports.list()),
  ]);
  assert.equal(catalog.status(), 200);
  assert((await catalog.json()).sessions.some(session => session.id === 'agent_codex_history'));
  const importResponse = page.waitForResponse(row => row.url().includes('/api/work/imports?view=overview') && row.request().method() === 'PATCH');
  await frame.evaluate(() => grove.work.imports.change({ add: { projectIds: [], taskIds: ['agent_codex_history'] } }));
  const imported = await importResponse;
  assert.equal(imported.status(), 200);
  assert.deepEqual(imported.request().postDataJSON().add.taskIds, ['agent_codex_history']);
  const session = await frame.evaluate(() => grove.work.sessions.get('agent_codex_history'));
  assert(session.entries.some(row => row.text.includes('第 65 轮回复')));

  await link.click();
  await waitForLocation('items', item.id);
  await enable(false);
  await page.locator('iframe.plugin-frame').waitFor({ state: 'detached' });
  await page.getByRole('heading', { name: '接管验收任务', exact: true }).first().waitFor();
  await page.waitForFunction(() => window.workApp.work.snapshot?.importedTaskIds?.includes('agent_codex_history'));
  await page.evaluate(() => window.workApp.closePlace());
  await rail.click();
  await page.getByRole('heading', { name: item.title, exact: true }).first().waitFor();
  await page.evaluate(() => window.workApp.closePlace());
  bookModel.respond = async () => '接管验收任务已交付。';
  await send('/work 查看任务进度');
  await chat.getByText('接管验收任务已交付。', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.workApp.view), 'chat');
  await link.click();
  await chat.getByRole('dialog', { name: '任务小窗' }).getByRole('button', { name: '打开交付与验收' }).click();
  await page.waitForFunction(id => window.workApp.work.deliveryResultId === id, runId);
  await page.getByRole('heading', { name: item.title, exact: true }).first().waitFor();
  await enable(true);
  await waitForLocation('items', item.id);
  const observed = network.filter(row => /[?&]view=(overview|source)(?:&|$)/.test(row.url));
  assert(observed.some(row => row.url.includes('/api/work/imports?view=overview') && row.status === 200 && row.mimeType === 'application/json'));
  await writeFile(path.join(output, 'work-plugin-takeover-network.json'), JSON.stringify(observed, null, 2) + '\n');
  console.log('PASS: Work rail, slash command and chat links, split context, source history, delivery preview, session import and activation fallback.');
}
