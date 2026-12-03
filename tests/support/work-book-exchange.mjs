import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function guide(room) {
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>周末旧书交换会 · 现场指南</title><style>
*{box-sizing:border-box}body{margin:auto;max-width:40rem;padding:1.25rem;background:#fbf9f1;color:#213a32;font:18px/1.6 system-ui,sans-serif}h1{font-size:2rem;line-height:1.2}h2{font-size:1.2rem}section{padding:.8rem 0;border-top:1px solid #bdcabc}a,label{display:block;min-height:44px;padding:.55rem 0}a{color:#185445}input{width:18px;height:18px}
</style><main><header><p>社区周末活动</p><h1>旧书交换会</h1><strong>周六 10:00–16:00</strong><p>签到在一楼入口<br>换书在<strong>${room}</strong></p></header>
<section><h2>到了怎么走</h2><p>先在一楼入口签到，领到换书签后前往${room}。需要协助可以直接找签到台志愿者。</p></section>
<section><h2>怎么换书</h2><p>请带封面和内页完整的旧书。一本换一本，双方都同意再交换。仅供展示的书请留在原桌。</p></section>
<section><h2>出门前</h2><label><input type="checkbox"> 检查书况</label><label><input type="checkbox"> 带上装书的袋子</label></section></main></html>`;
}

export async function runBookExchange({
  app,
  page,
  bookModel,
  callWork,
  projectDirectory,
  output,
  tasks,
  details,
}) {
  const folder = path.join(output, 'book-exchange');
  await mkdir(folder, { recursive: true });
  const chat = page.frameLocator('#chat-frame');
  await page.setViewportSize({ width: 1600, height: 960 });
  const transcript = [];
  async function say(message, handle) {
    let response;
    bookModel.respond = async (text, scene) => {
      assert.equal(scene, 'scene-main');
      assert(text.includes(message));
      response = await handle();
      return response;
    };
    await chat.locator('#input').fill(message);
    const sent = page.waitForResponse(
      (r) => r.url().endsWith('/api/chat/stream') && r.request().method() === 'POST',
    );
    await chat.locator('#send-btn').click();
    const exchange = await sent;
    assert.equal(exchange.status(), 200);
    await chat.locator('.message.being').getByText(response, { exact: true }).last().waitFor();
    transcript.push({ message, response });
  }
  let goal, sign, book, poster, first, checkin, next;
  await say('周末办旧书交换会，做份手机能看的指南。先看计划。', async () => {
    return '先准备签到说明和手机换书指南，海报等你决定。';
  });
  assert.deepEqual(await callWork('goals'), []);
  await say('就按这三项建吧。', async () => {
    goal = await callWork('create-goal', {
      title: '周末旧书交换会',
      outcome: '到场的人用手机就能完成签到和换书',
      status: 'active',
      acceptanceCriteria: ['离线可读', '签到和换书地点清楚'],
    });
    const { project } = await callWork('add-project', { directory: projectDirectory, goal_id: goal.id });
    const create = (title, criterion, stage) =>
      callWork('create', {
        projectId: project.id,
        title,
        executor: 'internal',
        stage,
        acceptanceCriteria: [criterion],
      });
    sign = await create('准备签到说明', '说明入口和签到步骤', 'todo');
    book = await create('制作手机换书指南', '时间和地点在手机首屏', 'todo');
    poster = await create('设计活动海报', '确认需要后再做', 'backlog');
    return '目标已建好。签到和指南待办，海报先放在待规划。';
  });
  const current = (item) => callWork('item', { item_id: item.id });
  const update = (item, changes) => callWork('update', { item_id: item.id, ...changes });
  const run = (item) => callWork('run', { item_id: item.id });
  const board = page.locator('section[aria-label="目标"]');
  const showGoal = async () => {
    await page.evaluate(async (id) => {
      const app = window.workApp;
      await app.work.refresh();
      app.work.openGoals(id);
      app.changed();
    }, goal.id);
    await board.getByRole('heading', { name: goal.title, exact: true }).waitFor();
  };
  const events = [];
  const checkpoint = async (message, states) => {
    for (const toggle of await board.locator('button[aria-expanded="false"][aria-controls]').all()) {
      const controls = await toggle.getAttribute('aria-controls');
      if (await board.locator('ul[id="' + controls + '"]').count()) await toggle.click();
    }
    const capture = String(events.length + 1).padStart(2, '0') + '.png';
    for (const [i, item] of [sign, book, poster].entries()) {
      const row = board
        .locator('li[data-task-stage="' + states[i] + '"]')
        .filter({ has: page.getByRole('button', { name: new RegExp(item.title) }) });
      await row.waitFor();
      assert.equal((await current(item)).stage, states[i]);
    }
    await board.screenshot({ path: path.join(folder, capture), animations: 'disabled' });
    events.push({ message, states, capture });
  };
  // Only the executor is controlled here. Work collects, archives and accepts its receipts normally.
  const deliver = async (runId, filename, contents) => {
    const task = tasks.find((task) => task.id === runId);
    assert.equal(task.status, 'running');
    const file = path.join(task.workdir, filename);
    await writeFile(file, contents);
    task.endedAt = Date.now();
    details[runId].steps.push({
      kind: 'message',
      at: task.endedAt,
      output: '已交付 [' + filename + '](<' + file + '>)',
    });
    task.status = 'done';
  };
  const accept = async (item) => {
    const saved = await current(item);
    const latest = saved.executions.at(-1);
    await assert.rejects(callWork('accept', {
      item_id: item.id,
      resultId: latest.resultId,
      expectedVersion: saved.planHistory.at(-1).version,
    }), /本人明确确认/);
    await page.evaluate(id => window.workApp.work.select(id), item.id);
    const action = page.getByRole('button', { name: '采用此版并完成任务', exact: true });
    const [receipt] = await Promise.all([
      page.waitForResponse(r => r.url().endsWith('/' + item.id + '/acceptance') && r.request().method() === 'POST'),
      action.click(),
    ]);
    assert.equal(receipt.status(), 200);
    assert.equal((await current(item)).acceptedDeliveryVersion, latest.deliveryVersion);
    await showGoal();
  };
  await showGoal();
  await checkpoint('就按这三项建吧。', ['todo', 'todo', 'backlog']);
  await say('签到地点先等等。指南可以先做。', async () => {
    await update(sign, { stage: 'blocked' });
    await callWork('note', { item_id: sign.id, value: '等我确认签到地点。' });
    first = await run(book);
    return '签到暂缓，指南已经开始。';
  });
  await checkpoint(transcript.at(-1).message, ['blocked', 'in_progress', 'backlog']);
  assert(!(await callWork('attention')).some((row) => row.id === sign.id), 'a manual phase does not create an execution blocker');
  await say('一楼入口签到。海报不用做了。', async () => {
    await update(sign, { stage: 'todo', specification: '在一楼入口签到、领换书签。' });
    checkin = await run(sign);
    await update(poster, { stage: 'cancelled' });
    return '签到已恢复，海报已取消。';
  });
  await checkpoint(transcript.at(-1).message, ['in_progress', 'in_progress', 'cancelled']);
  const sheet =
    '# 旧书交换会签到\n\n周六 10:00–16:00，在社区中心一楼入口办理。\n\n1. 向志愿者出示要交换的旧书。\n2. 登记本次带书数量，领取换书签。\n3. 按现场指南前往换书区。\n';
  await deliver(checkin.task_id, '签到说明.md', sheet);
  await deliver(first.task_id, '现场指南.html', guide('一楼多功能厅'));
  const guideInReview = board
    .locator('li[data-task-stage="review"]')
    .filter({ has: page.getByRole('button', { name: new RegExp(book.title) }) });
  await guideInReview.waitFor();
  await say('先看看第一版。', async () => {
    assert.equal((await current(book)).executions.at(-1).deliveryVersion, 1);
    return '首版已交付，请核对签到和换书地点。';
  });
  await checkpoint('先看看第一版。', ['review', 'review', 'cancelled']);
  const signArchive = (await current(sign)).executions.at(-1).files[0].path;
  assert.equal(await readFile(signArchive, 'utf8'), sheet);
  const opened = app.waitForEvent('window');
  await app.evaluate(({ BrowserWindow }) => {
    const window = new BrowserWindow({
      width: 390,
      height: 844,
      show: process.platform === 'win32',
      webPreferences: { sandbox: true, partition: 'book-preview' },
    });
    return window.loadURL('about:blank');
  });
  const preview = await opened;
  await preview.setViewportSize({ width: 390, height: 844 });
  const inspect = async (item, room, capture) => {
    const file = (await current(item)).executions.at(-1).files[0].path;
    await preview.goto(pathToFileURL(file).href);
    const location = await preview.getByText(room, { exact: true }).boundingBox();
    assert(location && location.y + location.height < 844);
    assert(await preview.getByText('签到在一楼入口').isVisible());
    const check = preview.getByRole('checkbox', { name: '检查书况' });
    await check.check();
    assert(await check.isChecked());
    assert(await preview.evaluate(() => document.documentElement.scrollWidth === document.documentElement.clientWidth));
    await preview.screenshot({ path: path.join(folder, capture) });
    return file;
  };
  const v1 = await inspect(book, '一楼多功能厅', '手机首版.png');
  const before = await current(book);
  await accept(sign);
  await say('签到可以了。换书改到二楼阅览室。', async () => {
    await update(book, { specification: '换书改在二楼阅览室，签到仍在一楼入口。' });
    next = await callWork('send', { task_id: first.task_id, message: '换书改到二楼阅览室。签到还是一楼。' });
    return '签到已验收。指南在原任务里改第二版。';
  });
  await checkpoint(transcript.at(-1).message, ['done', 'in_progress', 'cancelled']);
  await deliver(next.task_id, '现场指南.html', guide('二楼阅览室'));
  await guideInReview.waitFor();
  await say('再看一次手机上的地点。', async () => {
    assert.equal((await current(book)).executions.at(-1).deliveryVersion, 2);
    return '第二版已交付，等你核对。';
  });
  await checkpoint('再看一次手机上的地点。', ['done', 'review', 'cancelled']);
  const after = await current(book);
  assert.deepEqual(
    after.executions.map((row) => row.deliveryVersion),
    [1, 2],
  );
  const oldReceipt = {
    resultId: before.executions.at(-1).resultId,
    expectedVersion: after.planHistory.at(-1).version,
  };
  const stale = await page.evaluate(
    async ({ id, receipt }) => {
      const response = await fetch('beings://desktop/api/work/items/' + id + '/acceptance', {
        method: 'POST',
        headers: { 'X-Being-Endpoint': 'fixture-being', 'Content-Type': 'application/json' },
        body: JSON.stringify(receipt),
      });
      return { status: response.status, body: await response.text() };
    },
    { id: book.id, receipt: oldReceipt },
  );
  assert.equal(stale.status, 409);
  assert(stale.body.length);
  await assert.rejects(callWork('accept', { item_id: book.id, ...oldReceipt }));
  assert.equal((await current(book)).stage, 'review');
  const previewNetwork = await preview.context().newCDPSession(preview);
  await previewNetwork.send('Network.enable');
  await previewNetwork.send('Network.emulateNetworkConditions', {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  });
  const v2 = await inspect(book, '二楼阅览室', '手机终版.png');
  assert((await readFile(v1, 'utf8')).includes('一楼多功能厅'));
  assert(!(await readFile(v2, 'utf8')).includes('一楼多功能厅'));
  await preview.close();
  await accept(book);
  await say('这版可以，结项。', async () => {
    assert.deepEqual(await callWork('attention'), []);
    await callWork('update-goal', { goal_id: goal.id, status: 'done', expectedVersion: goal.version });
    return '第二版已验收，交换会目标已结项。';
  });
  await chat
    .locator('.message.being')
    .last()
    .screenshot({ path: path.join(folder, '对话结项.png') });
  await page.reload();
  await showGoal();
  await checkpoint('这版可以，结项。', ['done', 'done', 'cancelled']);
  await board.getByLabel('目标属性', { exact: true }).getByText('已达成', { exact: true }).waitFor();
  await board
    .getByRole('region', { name: '目标下的项目' })
    .getByLabel('2 项已完成 · 1 项已取消', { exact: true })
    .waitFor();
  const closed = await callWork('goal ' + goal.id);
  assert.equal(closed.status, 'done');
  const finalTasks = closed.projects.flatMap(project => project.tasks).map(task => ({
    title: task.title, stage: task.stage, acceptedVersion: task.acceptedDeliveryVersion ?? null,
  }));
  assert.deepEqual(Object.fromEntries(finalTasks.map(task => [task.title, task.acceptedVersion])), {
    [sign.title]: 1, [book.title]: 2, [poster.title]: null,
  });
  assert.equal((await current(poster)).executions?.length ?? 0, 0);
  await copyFile(v2, path.join(folder, '现场指南.html'));
  await copyFile(signArchive, path.join(folder, '签到说明.md'));
  await writeFile(
    path.join(folder, '验收记录.json'),
    JSON.stringify(
      {
        environment: '当前 Work 客户端，隔离项目，模拟模型及执行器，真实聊天界面和 Work 服务',
        goal: goal.title,
        goalId: goal.id,
        status: closed.status,
        tasks: finalTasks,
        transcript,
        events,
        staleReceipt: stale,
        acceptedGuideVersion: (await current(book)).acceptedDeliveryVersion,
      },
      null,
      2,
    ),
  );
  console.log(
    'PASS: book exchange, seven interventions, offline mobile guide, revision acceptance and persisted closure',
  );
}
