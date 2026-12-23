import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function runWorkPluginJourney({ page, callWork, tasks, details, received, network, output, projectDirectory }) {
  const registration = callWork('cli project add --input', { directory: projectDirectory });
  const approval = page.locator('#tool-approval-dialog[open]');
  await approval.getByText(projectDirectory, { exact: true }).waitFor();
  await approval.locator('[data-approval-action="allow"]').click();
  const { project } = await registration;
  const goalTitle = '社区活动资料';
  const primaryTitle = '生成活动清单';
  const followerTitle = '生成交接说明';
  const form = page.frameLocator('iframe.plugin-frame').getByRole('dialog');
  const plugin = page.frameLocator('iframe.plugin-frame');
  const nav = plugin.getByRole('navigation', { name: '事项页面' });
  const entry = id => plugin.locator(`[data-entry="${id}"]`);
  const currentTask = id => callWork('cli task detail ' + id);
  const resource = (id, operation) => '/api/work/items/' + id + '/' + operation;
  const observe = async (method, pathname, action) => {
    const response = page.waitForResponse(response => new URL(response.url()).pathname === pathname && response.request().method() === method);
    const [reply] = await Promise.all([response, action()]);
    return reply;
  };
  const finish = async (taskId, fileName, summary) => {
    const task = tasks.find(row => row.id === taskId);
    const file = path.join(projectDirectory, fileName);
    await writeFile(file, '<!doctype html><h1>' + summary + '</h1>');
    Object.assign(task, { status: 'done', endedAt: Date.now() });
    details[taskId].steps.push({ kind: 'message', at: task.endedAt, output: summary + '\n\n[打开交付](<' + file + '>)' });
  };

  await page.evaluate(async () => {
    await window.workApp.plugins.refresh();
    window.workApp.plugins.open('beings.work-example', 'main');
  });
  await plugin.getByRole('button', { name: '新建目标' }).click();
  await form.getByLabel('标题').fill(goalTitle);
  await form.getByLabel('预期结果').fill('发布清单与交接说明');
  await form.getByLabel('验收条件，每行一条').fill('可离线打开');
  const createGoal = await observe('POST', '/api/work/goals', () => form.getByRole('button', { name: '创建', exact: true }).click());
  assert.equal(createGoal.status(), 201);
  assert.deepEqual(createGoal.request().postDataJSON(), {
    title: goalTitle, outcome: '发布清单与交接说明', acceptanceCriteria: ['可离线打开'], status: 'active',
  });
  const goal = await createGoal.json();
  assert.equal(goal.version, 1);
  await entry(goal.id).locator('summary').click();
  await entry(goal.id).getByRole('button', { name: '关联项目' }).click();
  await form.getByLabel('已登记项目').selectOption(project.id);
  const linked = await observe('PATCH', '/api/subagent/projects/' + project.id, () => form.getByRole('button', { name: '保存', exact: true }).click());
  assert.equal(linked.status(), 200);
  assert.deepEqual(linked.request().postDataJSON(), { goalId: goal.id });
  assert.deepEqual(await linked.json(), { id: project.id, goalId: goal.id });
  assert((await callWork('goal ' + goal.id)).projects.some(row => row.id === project.id));

  await nav.getByRole('button', { name: '全部任务' }).click();
  const createTask = async (title, description, projectId) => {
    await plugin.getByRole('button', { name: '新建任务' }).click();
    await form.getByLabel('标题').fill(title);
    await form.getByLabel('任务说明').fill(description);
    if (projectId) await form.getByLabel('已登记项目').selectOption(projectId);
    const response = await observe('POST', '/api/work/items', () => form.getByRole('button', { name: '创建', exact: true }).click());
    assert.equal(response.status(), 201);
    assert.deepEqual(response.request().postDataJSON(), { title, description, projectId, executor: 'internal', acceptanceCriteria: [] });
    return response.json();
  };
  const primary = await createTask(primaryTitle, '整理活动清单', project.id);
  const follower = await createTask(followerTitle, '编写交接说明', '');
  await entry(follower.id).locator('summary').click();
  await entry(follower.id).getByRole('button', { name: '分配到项目' }).click();
  await form.getByLabel('已登记项目').selectOption(project.id);
  const assigned = await observe('PATCH', '/api/work/items/' + follower.id, () => form.getByRole('button', { name: '保存', exact: true }).click());
  assert.equal(assigned.status(), 200);
  assert.deepEqual(assigned.request().postDataJSON(), { projectId: project.id, expectedVersion: 1, expectedProjectId: '' });
  assert.equal((await currentTask(follower.id)).projectId, project.id);
  await entry(follower.id).getByRole('button', { name: '设置前置任务' }).click();
  await form.getByLabel('前置任务').selectOption(primary.id);
  const instruction = '按已验收的清单编写交接说明';
  await form.getByLabel('唤醒时的执行指令').fill(instruction);
  const automation = await observe('POST', resource(follower.id, 'automation'), () => form.getByRole('button', { name: '保存', exact: true }).click());
  assert.equal(automation.status(), 200);
  assert.deepEqual(automation.request().postDataJSON(), {
    scene_id: 'scene-main', wakeup: { kind: 'task_done', itemId: primary.id, executor: 'internal', instruction },
  });
  assert.equal((await currentTask(follower.id)).wakeup.status, 'armed');
  const cycle = await observe('POST', resource(primary.id, 'automation'), () => page.evaluate(async ({ id, before }) => {
    await window.workApp.work.workRequest('items/' + id + '/automation', 'POST', { scene_id: 'scene-main',
      wakeup: { kind: 'task_done', itemId: before, executor: 'internal', instruction: '等待交付' } }).catch(() => {});
  }, { id: primary.id, before: follower.id }));
  assert.equal(cycle.status(), 409);
  assert.match((await cycle.json()).error, /生成活动清单 → 生成交接说明 → 生成活动清单/);
  const premature = await observe('POST', resource(follower.id, 'runs'), () => entry(follower.id).getByRole('button', { name: '派发任务' }).click());
  assert.equal(premature.status(), 409);
  assert.match((await premature.json()).error, /等待.*验收完成/);

  await entry(primary.id).locator('summary').click();
  const first = await observe('POST', resource(primary.id, 'runs'), () => entry(primary.id).getByRole('button', { name: '派发任务' }).click());
  const firstRun = (await first.json()).task_id;
  assert.equal(first.status(), 200);
  const launch = first.request().postDataJSON();
  assert.match(launch.request_id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(launch, { request_id: launch.request_id, scene_id: 'scene-main' });
  assert.equal(first.request().headers().authorization, undefined);
  assert.equal((await currentTask(primary.id)).runIds[0], firstRun);
  const lookup = await observe('GET', resource(primary.id, 'dispatch'), () => entry(primary.id).getByRole('button', { name: '检查派发回执' }).click());
  assert.equal(new URL(lookup.url()).searchParams.get('request_id'), launch.request_id);
  assert.equal((await lookup.json()).task_id, firstRun);

  await finish(firstRun, 'first.html', '活动清单首版');
  await nav.getByRole('button', { name: '工作结果' }).click();
  await entry(firstRun).locator('summary').click();
  await entry(firstRun).getByRole('button', { name: '核对交付' }).click();
  await entry(firstRun).getByText('核对任务要求 v1', { exact: false }).waitFor();
  await callWork('update', { item_id: primary.id, expectedVersion: 1, specification: '增加紧急联系人' });
  const stale = await observe('POST', resource(primary.id, 'acceptance'), () => entry(firstRun).getByRole('button', { name: '验收通过' }).click());
  assert.deepEqual(stale.request().postDataJSON(), { resultId: firstRun, expectedVersion: 1 });
  assert.equal(stale.status(), 409);
  assert.equal(stale.headers()['content-type'], 'application/json');
  const staleBody = { error: '任务要求已更新，请重新核对后验收。' };
  assert.equal(await stale.text(), JSON.stringify(staleBody));
  await plugin.getByRole('alert').getByText(staleBody.error).waitFor();
  await entry(firstRun).getByRole('button', { name: '验收通过' }).waitFor({ state: 'hidden' });
  assert.deepEqual((await currentTask(follower.id)).runIds, []);

  const secondRun = (await callWork('cli run start --input', { item_id: primary.id, request_id: 'second-version' })).task_id;
  await finish(secondRun, 'second.html', '活动清单第二版');
  await entry(secondRun).locator('summary').click();
  await entry(secondRun).getByText('归档文件：second.html', { exact: true }).waitFor();
  await entry(secondRun).getByRole('button', { name: '核对交付' }).click();
  await entry(secondRun).getByText('核对任务要求 v2', { exact: false }).waitFor();
  const archived = await callWork('cli delivery get ' + secondRun);
  assert.equal(archived.next_cursor, null);
  const delivery = archived.entries.find(row => row.field === 'delivery');
  assert.equal(delivery.version, 2);
  assert.equal(delivery.plan_version, 2);
  assert.deepEqual(archived.entries.filter(row => row.field === 'file').map(file => file.name), ['second.html']);
  const staleResultBody = { error: '交付结果已变化，请查看最新结果再验收。' };
  const staleResult = await observe('POST', resource(primary.id, 'acceptance'), async () => {
    const failure = await plugin.locator('body').evaluate(async (_element, { id, resultId }) => {
      try { await grove.work.deliveries.accept(id, { resultId, expectedVersion: 2 }); }
      catch ({ status, contentType, body }) { return { status, contentType, body }; }
    }, { id: primary.id, resultId: firstRun });
    assert.deepEqual(failure, { status: 409, contentType: 'application/json', body: JSON.stringify(staleResultBody) });
  });
  assert.equal(staleResult.status(), 409);
  assert.deepEqual(await staleResult.json(), staleResultBody);
  const accepted = await observe('POST', resource(primary.id, 'acceptance'), () => entry(secondRun).getByRole('button', { name: '验收通过' }).click());
  assert.equal(accepted.status(), 200);
  assert.deepEqual(accepted.request().postDataJSON(), { resultId: secondRun, expectedVersion: 2 });
  assert.deepEqual(await accepted.json(), { id: primary.id, stage: 'done', resultId: secondRun, acceptedDeliveryVersion: 2 });
  await entry(secondRun).getByText('已验收交付 v2', { exact: true }).waitFor();
  await entry(firstRun).locator('summary').click();
  await page.screenshot({ path: path.join(output, 'work-plugin-journey.png'), animations: 'disabled' });

  const enable = enabled => page.evaluate(async value => {
    const model = window.workApp.plugins;
    await model.act(() => model.api.setEnabled('beings.work-example', value));
  }, enabled);
  await enable(false);
  await page.getByRole('button', { name: '事项', exact: true }).click();
  const nativeNav = page.getByRole('complementary', { name: '事项导航', exact: true });
  if (!await nativeNav.isVisible()) await page.getByRole('button', { name: '展开事项侧栏', exact: true }).click();
  await nativeNav.getByRole('button', { name: '全部任务', exact: true }).click();
  const nativeTasks = page.getByRole('region', { name: '任务列表', exact: true });
  const followerRow = nativeTasks.locator(`[data-work-item="${follower.id}"]`);
  await followerRow.waitFor();
  await page.waitForFunction(id => window.workApp.work.snapshot?.items.find(item => item.id === id)?.stage === 'in_progress', follower.id);
  const awakened = await currentTask(follower.id);
  assert.equal(awakened.wakeup.status, 'started');
  assert.equal(awakened.runIds.length, 1);
  const actual = received.filter(row => row.path === '/api/subagent/tasks' && row.method === 'POST').map(row => JSON.parse(row.body));
  assert.deepEqual(actual.map(row => row.brief.split('\n')[0]), [primaryTitle, primaryTitle, followerTitle].map(title => '任务：' + title));
  assert(actual.every(row => row.workdir === projectDirectory && row.scene_id === 'scene-main'));
  assert(actual[1].brief.includes('增加紧急联系人'));
  const acceptedFile = (await currentTask(primary.id)).executions.find(run => run.resultId === secondRun).files[0];
  assert(actual[2].brief.includes(acceptedFile.path) && actual[2].brief.includes(instruction));
  assert.deepEqual(Object.keys(actual[2]).sort(), ['brief', 'scene_id', 'workdir']);

  const followerRun = awakened.runIds[0];
  await finish(followerRun, 'handoff.html', '已生成交接说明');
  const runResource = `beings://desktop/api/subagent/tasks/${followerRun}`;
  await followerRow.click();
  const taskSummary = page.getByRole('region', { name: '任务详情', exact: true });
  const composer = page.getByRole('textbox', { name: '继续与子智能体对话' });
  await taskSummary.getByRole('button', { name: 'handoff.html', exact: true }).waitFor();
  assert.equal(await composer.count(), 0);
  assert(!network.some(row => row.url === runResource));
  const openConversation = async () => {
    await page.getByRole('button', { name: '任务操作', exact: true }).click();
    await page.getByRole('menuitem', { name: '打开执行对话', exact: true }).click();
  };
  await page.setViewportSize({ width: 390, height: 740 });
  await page.screenshot({ path: path.join(output, 'work-task-details-narrow.png'), animations: 'disabled' });
  const liveDetails = page.waitForResponse(runResource);
  await openConversation();
  const transcript = page.getByRole('article', { name: '对话轮次' });
  await transcript.getByText('已生成交接说明', { exact: false }).waitFor();
  assert.equal((await liveDetails).status(), 200);
  assert.equal(await taskSummary.count(), 0);
  await composer.fill('保留这条草稿');
  const bounds = await Promise.all([transcript, composer].map(locator => locator.boundingBox()));
  assert(bounds.every(bounds => bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390));
  await page.screenshot({ path: path.join(output, 'work-task-conversation-narrow.png'), animations: 'disabled' });
  const backToTask = page.getByRole('button', { name: '返回任务详情', exact: true });
  await backToTask.click();
  await taskSummary.waitFor();
  assert.equal(await composer.count(), 0);
  await openConversation();
  assert.equal(await composer.innerText(), '保留这条草稿');
  await backToTask.click();
  await page.setViewportSize({ width: 1280, height: 900 });
  await callWork('update', { item_id: follower.id, acceptanceCriteria: ['交接说明可以离线打开'], expectedVersion: 1 });
  const changedRequirements = taskSummary.getByRole('region', { name: '当前验收要求' });
  await changedRequirements.getByText('交接说明可以离线打开', { exact: true }).waitFor();
  const blindAcceptance = await observe('POST', resource(follower.id, 'acceptance'), () => page.evaluate(async ({ id, resultId }) => {
    await window.workApp.work.workRequest('items/' + id + '/acceptance', 'POST', { resultId, expectedVersion: 2 }).catch(() => {});
  }, { id: follower.id, resultId: followerRun }));
  assert.equal(blindAcceptance.status(), 409);
  assert.match((await blindAcceptance.json()).error, /deliveryPlanVersion/);
  const nativeAccept = page.getByRole('button', { name: '已按要求 v2 复核，验收 v1', exact: true });
  const followerAccepted = await observe('POST', resource(follower.id, 'acceptance'), () => nativeAccept.click());
  assert.equal(followerAccepted.status(), 200);
  assert.deepEqual(followerAccepted.request().postDataJSON(), { resultId: followerRun, expectedVersion: 2, deliveryPlanVersion: 1 });
  const finalGoal = await callWork('goal ' + goal.id);
  assert.deepEqual(finalGoal.projects[0].tasks.map(item => [item.title, item.stage]), [
    [primaryTitle, 'done'], [followerTitle, 'done'],
  ]);
  await enable(true);
  await page.evaluate(() => window.workApp.plugins.open('beings.work-example', 'main'));
  await entry(goal.id).getByText('2 / 2 项已完成', { exact: false }).waitFor();
  assert(network.some(row => row.url.includes(resource(primary.id, 'acceptance')) && row.status === 409 && row.mimeType === 'application/json'));
  assert(network.some(row => row.url.includes(resource(primary.id, 'runs')) && row.status === 200 && row.mimeType === 'application/json'));
  console.log('PASS: Grove, native Work and @work share two delivery versions, reject stale acceptance and wake the dependent exactly once.');
}
