import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { waitForPluginResult } from './plugin-fixture.mjs';

export async function runWorkPluginJourney({ page, callWork, tasks, details, received, network, output, projectDirectory }) {
  const { project } = await callWork('cli project add --input', { directory: projectDirectory });
  const goalTitle = '社区活动资料';
  const primaryTitle = '生成活动清单';
  const followerTitle = '生成交接说明';
  const plugin = page.frameLocator('iframe.plugin-frame').locator('input');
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
    window.workApp.plugins.open('test.board', 'main');
  });
  const createGoal = await observe('POST', '/api/work/goals', () => plugin.evaluate((_, title) =>
    grove.work.goals.create({ title, outcome: '发布清单与交接说明', acceptanceCriteria: ['可离线打开'] }), goalTitle));
  assert.equal(createGoal.status(), 201);
  assert.deepEqual(createGoal.request().postDataJSON(), {
    title: goalTitle, outcome: '发布清单与交接说明', acceptanceCriteria: ['可离线打开'], status: 'active',
  });
  const goal = await createGoal.json();
  assert.equal(goal.version, 1);
  const linked = await observe('PATCH', '/api/subagent/projects/' + project.id, () =>
    plugin.evaluate((_, { id, goalId }) => grove.work.projects.linkGoal(id, { goalId }), { id: project.id, goalId: goal.id }));
  assert.equal(linked.status(), 200);
  assert.deepEqual(linked.request().postDataJSON(), { goalId: goal.id });
  assert.deepEqual(await linked.json(), { id: project.id, goalId: goal.id });
  assert((await callWork('goal ' + goal.id)).projects.some(row => row.id === project.id));

  const createTask = async (title, description, projectId) => {
    const response = await observe('POST', '/api/work/items', () => plugin.evaluate((_, input) =>
      grove.work.items.create(input), { title, description, projectId, executor: 'internal', acceptanceCriteria: [] }));
    assert.equal(response.status(), 201);
    assert.deepEqual(response.request().postDataJSON(), { title, description, projectId, executor: 'internal', acceptanceCriteria: [] });
    return response.json();
  };
  const primary = await createTask(primaryTitle, '整理活动清单', project.id);
  const follower = await createTask(followerTitle, '编写交接说明', '');
  const assigned = await observe('PATCH', '/api/work/items/' + follower.id, () =>
    plugin.evaluate(async (_, { id, projectId }) => {
      const task = await grove.work.items.get(id);
      await grove.work.items.update(id, { projectId, expectedVersion: task.planVersion, expectedProjectId: task.projectId });
    }, { id: follower.id, projectId: project.id }));
  assert.equal(assigned.status(), 200);
  assert.deepEqual(assigned.request().postDataJSON(), { projectId: project.id, expectedVersion: 1, expectedProjectId: '' });
  assert.equal((await currentTask(follower.id)).projectId, project.id);
  const instruction = '按已验收的清单编写交接说明';
  const automation = await observe('POST', resource(follower.id, 'automation'), () =>
    plugin.evaluate((_, { id, itemId, instruction }) => grove.work.automation.setWakeup(id, {
      kind: 'task_done', itemId, executor: 'internal', instruction,
    }), { id: follower.id, itemId: primary.id, instruction }));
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
  const startRun = id => observe('POST', resource(id, 'runs'), () => plugin.evaluate(async (_, id) => {
    try { await grove.work.runs.start(id, { requestId: crypto.randomUUID() }); }
    catch (error) { if (error.status !== 409) throw error; }
  }, id));
  const premature = await startRun(follower.id);
  assert.equal(premature.status(), 409);
  assert.match((await premature.json()).error, /等待.*验收完成/);

  const first = await startRun(primary.id);
  const firstRun = (await first.json()).task_id;
  assert.equal(first.status(), 200);
  const launch = first.request().postDataJSON();
  assert.match(launch.request_id, /^[0-9a-f-]{36}$/);
  assert.deepEqual(launch, { request_id: launch.request_id, scene_id: 'scene-main' });
  assert.equal(first.request().headers().authorization, undefined);
  assert.equal((await currentTask(primary.id)).runIds[0], firstRun);
  // Derive the first run's output path independently of the intercepted request.
  const profile = createHash('sha256').update('fixture-being').digest('hex');
  const outputRoot = path.join(path.dirname(projectDirectory), 'work-projects', 'outputs', profile, primary.id);
  const allocated = await readdir(outputRoot, { withFileTypes: true });
  assert.equal(allocated.length, 1);
  assert(allocated[0].isDirectory());
  assert.match(allocated[0].name, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  const firstOutput = path.join(outputRoot, allocated[0].name);
  assert.equal(await realpath(firstOutput), firstOutput);
  const lookup = await observe('GET', resource(primary.id, 'dispatch'), () =>
    plugin.evaluate((_, { id, request }) => grove.work.runs.status(id, request), { id: primary.id, request: launch.request_id }));
  assert.equal(new URL(lookup.url()).searchParams.get('request_id'), launch.request_id);
  assert.equal((await lookup.json()).task_id, firstRun);

  await finish(firstRun, 'first.html', '活动清单首版');
  const readTask = () => plugin.evaluate((_, id) => grove.work.items.get(id), primary.id);
  const accept = (resultId, expectedVersion) => observe('POST', resource(primary.id, 'acceptance'), () =>
    plugin.evaluate(async (_, { id, resultId, expectedVersion }) => {
      try { await grove.work.deliveries.accept(id, { resultId, expectedVersion }); }
      catch (error) { if (error.status !== 409) throw error; }
    }, { id: primary.id, resultId, expectedVersion }));
  await waitForPluginResult(page, firstRun);
  const initial = await readTask();
  assert.equal(initial.delivery.resultId, firstRun);
  assert.equal(initial.planVersion, 1);
  await callWork('update', { item_id: primary.id, expectedVersion: 1, specification: '增加紧急联系人' });
  const stale = await accept(firstRun, initial.planVersion);
  assert.deepEqual(stale.request().postDataJSON(), { resultId: firstRun, expectedVersion: 1 });
  assert.equal(stale.status(), 409);
  assert.equal(stale.headers()['content-type'], 'application/json');
  const staleBody = { error: '任务要求已更新，请重新核对后验收。' };
  assert.equal(await stale.text(), JSON.stringify(staleBody));
  assert.deepEqual((await currentTask(follower.id)).runIds, []);

  const secondRun = (await callWork('cli run start --input', { item_id: primary.id, request_id: 'second-version' })).task_id;
  await finish(secondRun, 'second.html', '活动清单第二版');
  const result = await waitForPluginResult(page, secondRun);
  assert.equal(result.files[0].name, 'second.html');
  const revised = await readTask();
  assert.equal(revised.planVersion, 2);
  const archived = await callWork('cli delivery get ' + secondRun);
  assert.equal(archived.next_cursor, null);
  const delivery = archived.entries.find(row => row.field === 'delivery');
  assert.equal(delivery.version, 2);
  assert.equal(delivery.plan_version, 2);
  assert.deepEqual(archived.entries.filter(row => row.field === 'file').map(file => file.name), ['second.html']);
  const staleResultBody = { error: '交付结果已变化，请查看最新结果再验收。' };
  const staleResult = await observe('POST', resource(primary.id, 'acceptance'), async () => {
    const failure = await plugin.evaluate(async (_element, { id, resultId }) => {
      try { await grove.work.deliveries.accept(id, { resultId, expectedVersion: 2 }); }
      catch ({ status, contentType, body }) { return { status, contentType, body }; }
    }, { id: primary.id, resultId: firstRun });
    assert.deepEqual(failure, { status: 409, contentType: 'application/json', body: JSON.stringify(staleResultBody) });
  });
  assert.equal(staleResult.status(), 409);
  assert.deepEqual(await staleResult.json(), staleResultBody);
  const accepted = await accept(secondRun, revised.planVersion);
  assert.equal(accepted.status(), 200);
  assert.deepEqual(accepted.request().postDataJSON(), { resultId: secondRun, expectedVersion: 2 });
  assert.deepEqual(await accepted.json(), { id: primary.id, stage: 'done', resultId: secondRun, acceptedDeliveryVersion: 2 });
  assert.equal((await readTask()).acceptedDeliveryVersion, 2);

  const enable = enabled => page.evaluate(async value => {
    const model = window.workApp.plugins;
    await model.act(() => model.api.setEnabled('test.board', value));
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
  const followerRun = awakened.runIds[0];
  const actual = received.filter(row => row.path === '/api/subagent/tasks' && row.method === 'POST').map(row => JSON.parse(row.body));
  const store = path.join(path.dirname(projectDirectory), 'work-projects');
  const launches = new Set();
  const expectedLaunch = async (itemId, runId, lines) => {
    // The Portal fixture records X-Work-Launch in the session independently of the prompt.
    const { session } = tasks.find(task => task.id === runId);
    assert.match(session, /^work-[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
    assert(!launches.has(session));
    launches.add(session);
    const directory = path.join(store, 'outputs', profile, itemId, session.slice('work-'.length));
    if (runId === firstRun) assert.equal(directory, firstOutput);
    assert.equal(await realpath(directory), directory);
    assert((await stat(directory)).isDirectory());
    const hint = '新增交付文件请保存到本轮交付目录，项目变更保留在工作目录。最终回复用 Markdown 绝对路径链接列出本轮交付文件。本轮交付目录：';
    return { brief: [...lines, '', hint + JSON.stringify(directory)].join('\n'), workdir: projectDirectory, scene_id: 'scene-main' };
  };
  const acceptedFile = (await currentTask(primary.id)).executions.find(run => run.resultId === secondRun).files[0];
  const secondHtml = '<!doctype html><h1>活动清单第二版</h1>';
  const digest = createHash('sha256').update(secondHtml).digest('hex');
  const snapshot = path.join(store, 'deliveries', digest, 'second.html');
  assert.equal(acceptedFile.path, snapshot);
  assert.equal(await readFile(snapshot, 'utf8'), secondHtml);
  assert.deepEqual(actual, [
    await expectedLaunch(primary.id, firstRun, [primaryTitle, '整理活动清单']),
    await expectedLaunch(primary.id, secondRun, [
      primaryTitle, '整理活动清单', '交付：增加紧急联系人', path.join(projectDirectory, 'first.html'),
    ]),
    await expectedLaunch(follower.id, followerRun, [
      followerTitle, instruction, '编写交接说明', '前置任务「' + primaryTitle + '」交付：', snapshot, '活动清单第二版',
    ]),
  ]);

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
  await page.evaluate(() => window.workApp.plugins.open('test.board', 'main'));
  const goals = await plugin.evaluate(() => grove.work.goals.list());
  const progress = goals.find(row => row.id === goal.id).progress;
  assert.deepEqual([progress.completed, progress.denominator], [2, 2]);
  assert(network.some(row => row.url.includes(resource(primary.id, 'acceptance')) && row.status === 409 && row.mimeType === 'application/json'));
  assert(network.some(row => row.url.includes(resource(primary.id, 'runs')) && row.status === 200 && row.mimeType === 'application/json'));
  console.log('PASS: Grove, native Work and @work share two delivery versions, reject stale acceptance and wake the dependent exactly once.');
}
