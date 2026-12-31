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
  chatResume = false,
  verifyDeliveryLink = false,
}) {
  const folder = path.join(output, 'book-exchange');
  await mkdir(folder, { recursive: true });
  const chat = page.locator('#chat-frame');
  await page.setViewportSize({ width: 1600, height: 960 });
  const transcript = [];
  async function say(message, handle) {
    let response;
    bookModel.respond = async (text, scene) => {
      assert.equal(scene, 'scene-main');
      assert(text.includes(message));
      response = await handle(text);
      return response;
    };
    await chat.locator('#input').fill(message);
    const sent = page.waitForResponse(
      (r) => r.url().endsWith('/api/chat/stream') && r.request().method() === 'POST',
    );
    await chat.locator('#send-btn').click();
    const exchange = await sent;
    assert.equal(exchange.status(), 200);
    await chat.locator('.message.being').getByText(response.includes('](beings://work/') ? response.match(/\[([^\]]+)\]\(beings:/)[1] : response, { exact: true }).last().waitFor();
    transcript.push({ message, response });
  }
  let goal, sign, book, poster, handoff, first, checkin, next;
  await say('周末办旧书交换会，做份手机能看的指南。先看计划。', async () => {
    return '先准备签到说明和手机换书指南，海报等你决定。指南验收后，再整理志愿者交接清单。';
  });
  assert.deepEqual(await callWork('goals'), []);
  await say('/work /doc 就按这四项建吧，指南用 HTML，验收后再交接。', async text => {
    const sourceRef = /事项消息标识 ([0-9a-f-]{36})/.exec(text)?.[1];
    assert(sourceRef);
    goal = await callWork('create-goal', {
      title: '周末旧书交换会', sourceRef,
      outcome: '到场的人用手机就能完成签到和换书',
      status: 'active',
      acceptanceCriteria: ['离线可读', '签到和换书地点清楚'],
    });
    const { project } = await callWork('add-project', { directory: projectDirectory, goal_id: goal.id });
    const create = (title, criterion, stage, executor = 'internal') =>
      callWork('create', {
        projectId: project.id, sourceRef,
        title,
        executor,
        stage,
        acceptanceCriteria: Array.isArray(criterion) ? criterion : [criterion],
      });
    sign = await create('准备签到说明', '说明入口和签到步骤', 'todo', 'codex');
    book = await create('制作手机换书指南', ['断网也能打开', '时间和地点在手机首屏'], 'todo');
    poster = await create('设计活动海报', '确认需要后再做', 'backlog');
    handoff = await create('整理志愿者交接清单', '列出已验收的签到说明和终版指南', 'todo');
    await callWork('automate', { item_id: handoff.id, wakeup: { kind: 'task_done', itemId: book.id,
      executor: 'internal', instruction: '根据已验收的地点和指南整理交接清单。', enabled: true } });
    await callWork('ask', { item_id: sign.id, prompt: '签到地点在哪里？', options: ['一楼入口', '二楼大厅'] });
    return '目标已建好。请确认[准备签到说明](beings://work/' + sign.id + ')的地点。';
  });
  const current = (item) => callWork('item', { item_id: item.id });
  const update = (item, changes) => callWork('update', { item_id: item.id, ...changes });
  const run = (item) => callWork('run', { item_id: item.id });
  if (chatResume) {
    await say('开始制作换书指南', async () => '正在制作[指南](beings://work/' + book.id + ')。');
    const { task_id } = await run(book);
    const task = tasks.find(row => row.id === task_id);
    Object.assign(task, { status: 'done', endedAt: Date.now(), callback: 'suppressed' });
    details[task_id].steps.push({
      kind: 'tool', name: 'AskUserQuestion', at: task.endedAt, callId: 'date',
      input: JSON.stringify({ questions: [{ question: '选择日期？', options: [{ label: '周四' }, { label: '周五' }] }] }),
    });
    await page.waitForFunction(id => window.workApp.work.snapshot?.items.find(row => row.id === id)?.inputRequest, book.id);
    await page.evaluate(() => window.workApp.closePlace());
    await page.locator('#place-panel').waitFor({ state: 'detached' });
    await chat.locator('[data-work-task="' + book.id + '"]').last().click();
    const dialog = chat.getByRole('dialog', { name: '任务小窗' });
    const original = dialog.getByRole('button', { name: '查看原消息' });
    await original.waitFor();
    await dialog.getByRole('button', { name: '周五', exact: true }).click();

    // Wait for a visible change from the new progress snapshot before submitting.
    // Work is closed and still has v1, while Chat sees v2 and a remote source.
    await update(book, { specification: '活动地点改为北馆。' });
    await app.evaluate((_, id) => globalThis.setRemoteSource(id), book.id);
    await page.evaluate(() => dispatchEvent(new Event('focus')));
    // Focus also brings up the global prompt. Return to the answer already entered in Chat.
    await page.getByRole('dialog', { name: book.title, exact: true })
      .getByRole('button', { name: '稍后处理' }).click();
    await dialog.getByText('来源对话在本机暂不可用。').waitFor();
    assert.equal(await original.count(), 0);
    assert.deepEqual(await page.evaluate(id => {
      const app = window.workApp;
      const calls = [];
      const change = app.changeChatSession;
      const snapshot = app.snapshot;
      app.changeChatSession = async (...args) => { calls.push(args); };
      const open = { type: 'beings:work-source', itemId: id, sceneId: 'scene-main' };
      app.chatHost.notify(open);
      const sameName = { ...snapshot.chatScene, scene_id: 'other-device' };
      app.snapshot = { ...snapshot, chatSessions: [...snapshot.chatSessions, sameName] };
      app.chatHost.notify({ ...open, sceneId: 'stale' });
      app.chatHost.notify(open);
      app.snapshot = snapshot;
      app.changeChatSession = change;
      return calls;
    }, book.id), [['select', 'other-device', 42]]);
    assert.equal(await page.evaluate(id =>
      window.workApp.work.snapshot.items.find(row => row.id === id).planHistory.at(-1).version, book.id), 1);
    const [response] = await Promise.all([
      page.waitForResponse(response =>
        response.url().endsWith('/work/blockers') && response.request().method() === 'POST'),
      dialog.getByRole('button', { name: '答复并继续', exact: true }).click(),
    ]);
    assert.equal(response.request().headers()['x-work-plan-version'], '2:' + goal.id + ':' + goal.version);
    assert.equal(response.status(), 200);
    const resumed = tasks.filter(row => row.parentTaskId === task_id);
    assert.equal(resumed.length, 1);
    assert.match(resumed[0].brief, /周五/);
    assert.match(resumed[0].brief, /活动地点改为北馆/);
    console.log('PASS 聊天小窗拦截跨设备来源跳转，按最新进度答复并续作一次');
    return;
  }
  const board = page.getByRole('region', { name: '事项目标', exact: true });
  const showGoal = async () => {
    const sidebar = page.getByRole('navigation', { name: '事项视图', exact: true });
    if (!await sidebar.isVisible()) await page.getByRole('button', { name: '展开事项侧栏', exact: true }).click();
    await sidebar.getByRole('button', { name: '目标', exact: true }).click();
    await page.getByRole('group', { name: '目标视图工具栏', exact: true }).getByRole('button', { name: '筛选目标状态', exact: true }).click();
    await page.getByRole('listbox', { name: '筛选目标状态', exact: true }).getByRole('option', { name: '全部状态', exact: true }).click();
    await board.getByRole('region', { name: '目标列表' }).getByRole('button', { name: goal.title, exact: true }).click();
    await board.getByRole('heading', { name: goal.title, exact: true }).waitFor();
    const related = board.getByRole('region', { name: '关联项目', exact: true });
    const expand = related.getByRole('button', { name: /^展开 / }).first();
    await expand.waitFor();
    if (await expand.getAttribute('aria-expanded') === 'false') await expand.click();
  };
  const events = [];
  const checkpoint = async (message, states) => {
    const capture = String(events.length + 1).padStart(2, '0') + '.png';
    for (const [i, item] of [sign, book, poster, handoff].entries()) {
      const row = board
        .locator('li[data-task-stage="' + states[i] + '"]')
        .filter({ has: page.locator('[data-work-item="' + item.id + '"]') });
      await row.waitFor();
      assert.equal((await current(item)).stage, states[i]);
    }
    await board.screenshot({ path: path.join(folder, capture), animations: 'disabled' });
    events.push({ at: new Date().toISOString(), message, states, capture });
    console.log('CHECKPOINT', events.length, message, states.join(' / '));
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
      output: (verifyDeliveryLink && runId === first.task_id ? '## Result\n\n任务完成，以下为回执。\n\n' : '') +
        '已交付 [' + filename + '](<' + file + '>)',
    });
    task.status = 'done';
  };
  const accept = async (item) => {
    const saved = await current(item);
    const latest = saved.executions.at(-1);
    return callWork('accept', {
      item_id: item.id,
      resultId: latest.resultId,
      expectedVersion: saved.planHistory.at(-1).version,
    });
  };
  await showGoal();
  assert.deepEqual(goal.chatSource, {sceneId:'scene-main',seq:3});
  assert.deepEqual(sign.chatSource,goal.chatSource);
  const dock = chat.getByRole('complementary', { name:'正在跟进的任务' });
  const toggle = dock.getByRole('button', { name:'任务进度，1 项等你处理' });
  await toggle.click();
  const progressPanel = dock.getByRole('dialog', { name:'任务进度详情' });
  await progressPanel.getByText('0/4 已完成', { exact:true }).waitFor();
  for (const item of [sign, book, poster, handoff])
    await progressPanel.getByRole('button', {name:'在事项中打开「' + item.title + '」', exact:true}).waitFor();
  await progressPanel.screenshot({path:path.join(folder,'聊天四项任务进度.png')});
  await progressPanel.locator('summary[aria-label="更多操作"]').click();
  await progressPanel.getByRole('button', {name:'补充目标', exact:true}).click();
  const goalPreview = chat.getByRole('dialog', {name:'目标小窗', exact:true});
  await goalPreview.getByLabel('给 Being 的补充').waitFor();
  await goalPreview.getByRole('button', {name:'关闭目标小窗'}).click();
  await toggle.click();
  await progressPanel.getByRole('button', {name:'在事项中打开',exact:true}).click();
  await page.waitForFunction(id => window.workApp.workLocation.page === 'goals' && window.workApp.workLocation.id === id, goal.id);
  await board.getByRole('button', { name: '历史与高级操作', exact: true }).click();
  await board.getByRole('button',{name:'查看原消息'}).click();
  await chat.locator('.index-target[data-history-seq="3"]').waitFor();
  await chat.locator('[data-work-task="'+sign.id+'"]').last().click();
  const question=chat.getByRole('region',{name:'签到地点在哪里？'});
  await question.getByRole('button',{name:'一楼入口'}).click();
  await question.getByRole('button',{name:'提交答复'}).click();
  await question.getByText('已答复 · 一楼入口',{exact:true}).waitFor();
  assert.equal((await current(sign)).questions[0].answer,'一楼入口');
  assert(!(await callWork('attention')).some(row=>row.id===sign.id));
  await chat.getByRole('button',{name:'关闭任务小窗'}).click();
  await checkpoint('确认四项任务和交接依赖。', ['todo', 'todo', 'backlog', 'todo']);
  await say('签到地点先等等。指南可以先做。', async () => {
    await update(sign, { stage: 'blocked' });
    await callWork('note', { item_id: sign.id, value: '等我确认签到地点。' });
    first = await run(book);
    return '签到暂缓，指南已经开始。';
  });
  await checkpoint(transcript.at(-1).message, ['blocked', 'in_progress', 'backlog', 'todo']);
  assert((await callWork('attention')).some((row) => row.id === sign.id));
  await say('一楼入口签到。海报不用做了。', async () => {
    await update(sign, { stage: 'todo', specification: '在一楼入口签到、领换书签。' });
    checkin = await run(sign);
    await update(poster, { stage: 'cancelled' });
    return '签到已恢复，海报已取消。';
  });
  await checkpoint(transcript.at(-1).message, ['in_progress', 'in_progress', 'cancelled', 'todo']);
  const concurrentQuestion = await callWork('ask', { item_id: book.id, prompt: '现场指南需要标注无障碍入口吗？', options: ['需要'] });
  await page.evaluate(id => {
    const work = window.workApp.work;
    work.select(id);
    return work.refresh();
  }, book.id);
  const runningDetail = page.getByRole('region', { name: '任务详情', exact: true });
  const runningQuestion = runningDetail.getByRole('region', { name: '需要你处理', exact: true })
    .getByRole('region', { name: '现场指南需要标注无障碍入口吗？', exact: true });
  await runningQuestion.getByRole('button', { name: '需要', exact: true }).click();
  await runningDetail.getByRole('region', { name: '进展', exact: true }).getByRole('button', { name: '查看执行', exact: true }).waitFor();
  await page.screenshot({ path: path.join(folder, '任务详情-执行中待答复.png'), animations: 'disabled' });
  await runningQuestion.getByRole('button', { name: '提交答复', exact: true }).click();
  await runningQuestion.waitFor({ state: 'hidden' });
  assert.equal((await current(book)).questions.find(question => question.id === concurrentQuestion.id).answer, '需要');
  assert.equal((await current(book)).stage, 'in_progress');
  await showGoal();
  const sheet =
    '# 旧书交换会签到\n\n周六 10:00–16:00，在社区中心一楼入口办理。\n\n1. 向志愿者出示要交换的旧书。\n2. 登记本次带书数量，领取换书签。\n3. 按现场指南前往换书区。\n';
  const checkinFile = path.join(projectDirectory, '签到说明.md');
  await writeFile(checkinFile, sheet);
  await app.evaluate((_electron, args) => globalThis.completeCheckin(...args), [checkin.task_id, checkinFile]);
  await deliver(first.task_id, '现场指南.html', guide('一楼多功能厅'));
  const guideInReview = board
    .locator('li[data-task-stage="review"]')
    .filter({ has: page.locator('[data-work-item="' + book.id + '"]') });
  await guideInReview.waitFor();
  await say('先看看第一版。', async () => {
    assert.equal((await current(book)).executions.at(-1).deliveryVersion, 1);
    return '首版已交付，请核对签到和换书地点。';
  });
  await checkpoint('先看看第一版。', ['review', 'review', 'cancelled', 'todo']);
  if (verifyDeliveryLink) {
    await page.evaluate(() => window.workApp.work.openPanel('results'));
    await page.getByRole('radio', { name: '缩略图视图', exact: true }).click();
    const guideTile = page.locator('article[data-result-id]').filter({ hasText: '现场指南.html' });
    const reviewButton = guideTile.getByRole('button', { name: '待验收', exact: true });
    await reviewButton.waitFor();
    const label = await guideTile.locator('strong').boundingBox();
    assert((await reviewButton.boundingBox()).y >= label.y + label.height);
    await reviewButton.click();
    await page.getByRole('region', { name: '任务详情', exact: true }).getByText('交付 v1', { exact: true }).first().waitFor();
    await page.getByRole('button', { name: '返回上一页', exact: true }).click();
    await page.getByRole('radio', { name: '列表视图', exact: true }).click();
    const prompts = ['指南需要附上场馆电话吗？', '要给儿童区加上单独的指引吗？'];
    for (const prompt of prompts) await callWork('ask', { item_id: book.id, prompt });
    await page.evaluate(() => window.workApp.work.openPanel('attention'));
    const inbox = page.getByRole('region', { name: '待我处理的任务', exact: true });
    const entry = inbox.locator('[data-work-item="' + book.id + '"]');
    const detail = inbox.getByRole('region', { name: '待处理详情', exact: true });
    const review = detail.getByRole('region', { name: '待验收', exact: true });
    await entry.click();
    assert.equal(await entry.count(), 1);
    await entry.getByText('待答复', { exact: true }).waitFor();
    await entry.getByText('待验收', { exact: true }).waitFor();
    await review.getByText('交付 v1', { exact: true }).waitFor();
    const answer = prompt => detail.getByRole('region', { name: prompt, exact: true });
    await answer(prompts[0]).getByRole('textbox').waitFor();
    await answer(prompts[1]).getByRole('textbox').waitFor();
    const split = page.locator('#toggle-split-chat');
    if (await split.getAttribute('aria-expanded') === 'true') await split.click();
    await page.screenshot({ path: path.join(folder, '收件箱-多问题与审核.png'), animations: 'disabled' });
    await inbox.getByRole('radio', { name: '待验收', exact: true }).click();
    await entry.click();
    const archived = (await current(book)).executions.at(-1).files[0];
    const preview = review.getByRole('button', { name: '预览文件：现场指南.html', exact: true });
    const fileIcon = button => button.locator('svg').first().evaluate(icon => ({
      glyph: icon.innerHTML,
      color: getComputedStyle(icon).color,
      size: icon.getBoundingClientRect().width,
    }));
    const inboxIcon = await fileIcon(preview);
    assert.equal(await preview.getAttribute('data-local-file'), archived.source);
    assert.notEqual(archived.path, archived.source);
    assert.equal(await review.getByText('Result', { exact: true }).count(), 0);
    const intro = review.getByText('任务完成，以下为回执。', { exact: true });
    assert.equal(await intro.isVisible(), false);
    await review.screenshot({ path: path.join(folder, '待验收-交付文件.png'), animations: 'disabled' });
    await preview.click();
    await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
    const notes = review.locator('summary').filter({ hasText: '完整结果' });
    await notes.click();
    await intro.waitFor();
    assert.equal(await review.locator('[data-local-file]').count(), 1);
    await notes.click();
    assert.equal((await current(book)).stage, 'review');
    await review.getByRole('button', { name: '查看交付', exact: true }).click();
    const delivery = page.getByRole('region', { name: '任务详情', exact: true }).getByRole('region', { name: '成果', exact: true });
    await delivery.getByText('交付 v1', { exact: true }).waitFor();
    const detailFile = delivery.getByRole('button', { name: '现场指南.html', exact: true });
    assert.equal(await detailFile.getAttribute('data-local-file'), archived.source);
    assert.deepEqual(await fileIcon(detailFile), inboxIcon);
    await page.getByRole('button', { name: '返回上一页', exact: true }).click();
    await entry.waitFor();
    assert.equal(await entry.getAttribute('aria-current'), 'true');
    await answer(prompts[0]).getByRole('textbox').fill('请附上场馆电话。');
    await answer(prompts[0]).getByRole('button', { name: '提交答复' }).click();
    await answer(prompts[0]).waitFor({ state: 'hidden' });
    assert.equal(await entry.getAttribute('aria-current'), 'true');
    const nextAnswer = answer(prompts[1]).getByRole('textbox');
    assert(await nextAnswer.evaluate(input => document.activeElement === input));
    await nextAnswer.fill('请补充儿童区指引。');
    await answer(prompts[1]).getByRole('button', { name: '提交答复' }).click();
    await answer(prompts[1]).waitFor({ state: 'hidden' });
    assert.equal(await entry.getAttribute('aria-current'), 'true');
    await review.getByRole('button', { name: '查看交付', exact: true }).waitFor();
    if (await split.getAttribute('aria-expanded') !== 'true') await split.click();
    await showGoal();
    console.log('PASS 同一事项并列展示多条问题及待验收，逐项处理保持选中与焦点');
  }
  const signed = (await current(sign)).executions.at(-1);
  assert.equal(signed.executor, 'codex');
  assert.equal((await current(book)).executions.at(-1).executor, 'internal');
  const signArchive = signed.files[0].path;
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
  await guideInReview.locator('[data-work-item="' + book.id + '"]').click();
  const reviewDetail = page.getByRole('region',{name:'任务详情',exact:true});
  const checks = reviewDetail.getByRole('region',{name:'分项验收',exact:true});
  const checksToggle = checks.getByRole('button',{name:/^分项验收/});
  assert.equal(await checksToggle.getAttribute('aria-expanded'),'true');
  assert.equal(await reviewDetail.getByRole('button', {name:'查看交付', exact:true}).count(), 0);
  assert.equal(await reviewDetail.getByRole('region', {name:'成果', exact:true}).getByText('待审阅', {exact:true}).count(), 0);
  assert.equal(await reviewDetail.getByRole('button', {name:'任务状态', exact:true}).getAttribute('data-value'), 'review');
  await checks.getByRole('button', {name:'要求修改', exact:true}).waitFor();
  await reviewDetail.getByRole('region', {name:'成果', exact:true}).locator('[data-current-delivery] ul li').first().waitFor();
  await page.screenshot({path:path.join(folder,'任务详情-待验收.png'), animations:'disabled'});
  const disclosures = [reviewDetail.locator('summary[data-current-requirements]'),
    reviewDetail.getByRole('button', { name: '执行设置', exact: true }), reviewDetail.locator('[data-task-history] > summary')];
  const positions = [];
  for (const row of disclosures) {
    await row.hover();
    positions.push(await row.evaluate(el => {
      const rect = el.getBoundingClientRect(), icon = el.querySelector('svg').getBoundingClientRect();
      const range = new Range();
      range.selectNodeContents(el.firstChild);
      return { left: range.getBoundingClientRect().left - rect.left, right: rect.right - icon.right,
        height: rect.height, radius: parseFloat(getComputedStyle(el).borderRadius), y: rect.y };
    }));
  }
  assert(positions.every(p => p.left >= 7 && p.right >= 7 && p.radius >= 6 && p.height === positions[0].height), JSON.stringify(positions));
  assert.equal(positions[1].y - positions[0].y, positions[2].y - positions[1].y);
  const captureHover = async (row, name) => {
    const clip = await reviewDetail.boundingBox();
    await row.hover();
    await row.evaluate(el => Promise.all(el.getAnimations().map(animation=>animation.finished)));
    assert(await row.evaluate(el => el.matches(':hover') && getComputedStyle(el).backgroundColor !== 'rgba(0, 0, 0, 0)'));
    await page.screenshot({path: path.join(folder, name), clip});
  };
  await captureHover(disclosures[1], '详情悬停.png');
  await page.evaluate(() => { window.workApp.theme = 'dark'; window.workApp.changed(); });
  await page.locator('html[data-theme="dark"]').waitFor({state:'attached'});
  await captureHover(disclosures[2], '详情悬停-深色.png');
  await page.evaluate(() => { window.workApp.theme = 'light'; window.workApp.changed(); });
  const offlineCheck=checks.getByRole('listitem').filter({hasText:'断网也能打开'});
  const locationCheck=checks.getByRole('listitem').filter({hasText:'时间和地点在手机首屏'});
  await offlineCheck.getByRole('button',{name:'记录结论'}).click();
  await checks.getByLabel('核对结论').selectOption('pass');
  await checks.getByLabel('核对依据').fill('直接打开归档 HTML，签到和换书步骤可读。');
  await checks.getByRole('button',{name:'保存结论'}).click();
  await offlineCheck.getByRole('button',{name:'通过',exact:true}).waitFor();
  await locationCheck.getByRole('button',{name:'记录结论'}).click();
  await checks.getByLabel('核对结论').selectOption('fail');
  const locationFeedback = '390px 手机首屏地点仍是一楼，需要改为二楼阅览室。';
  await checks.getByLabel('核对依据').fill(locationFeedback);
  const panel = reviewDetail;
  const form = checks.locator('form');
  await page.setViewportSize({width:1840, height:1000});
  const title = await page.locator('#view-title').textContent();
  assert.equal(title, book.title);
  const requirements = reviewDetail.getByRole('region', {name:'任务要求', exact:true});
  assert.equal(await requirements.getByRole('region', {name:'验收条件', exact:true}).count(), 0);
  await requirements.locator('summary').filter({hasText:'现行要求'}).click();
  await requirements.getByRole('region', {name:'验收条件', exact:true}).getByText('断网也能打开', {exact:true}).waitFor();
  await page.getByRole('button', {name:'任务操作', exact:true}).click();
  await page.getByRole('menu', {name:'任务操作', exact:true}).getByRole('menuitem', {name:'高级执行设置', exact:true}).click();
  const routing = reviewDetail.getByRole('region', {name:'执行设置', exact:true});
  const routingToggle = routing.getByRole('button', {name:'执行设置', exact:true});
  assert.equal(await routingToggle.getAttribute('aria-expanded'),'true');
  await routing.getByRole('button', {name:'配置执行器与环境', exact:true}).waitFor();
  const headings = await Promise.all([
    reviewDetail.getByRole('heading', { name: '交付 v1' }).boundingBox(), requirements.locator('summary').boundingBox(),
    routing.getByRole('heading', { name: /^执行设置/ }).boundingBox(),
  ]);
  assert(headings.every(box => box && Math.abs(box.x - headings[0].x) <= 10));
  await routingToggle.click();
  const fieldPositions = () => form.evaluate(el => [el.querySelector('select'), el.querySelector('textarea')]
    .map(field => field.getBoundingClientRect().toJSON()));
  const [wideVerdict, wideEvidence] = await fieldPositions();
  assert(Math.abs(wideVerdict.y - wideEvidence.y) <= 1);
  await panel.evaluate(el => { el.scrollTop = 0; });
  await panel.screenshot({path:path.join(folder,'任务详情与验收.png'), animations:'disabled'});
  await page.setViewportSize({width:390, height:844});
  await page.waitForFunction(el => getComputedStyle(el).gridTemplateColumns.split(' ').length === 1, await form.elementHandle());
  const [verdictBox, evidenceBox] = await fieldPositions();
  assert(evidenceBox.y >= verdictBox.y + verdictBox.height);
  assert(Math.abs(evidenceBox.x - verdictBox.x) <= 1);
  assert(await form.evaluate(el => el.scrollWidth <= el.clientWidth));
  await form.screenshot({path:path.join(folder,'窄屏验收编辑.png'), animations:'disabled'});
  await page.setViewportSize({width:1600, height:960});
  const verdictResponse=page.waitForResponse(res=>res.url().endsWith('/criteria') && res.request().method()==='POST');
  await checks.getByRole('button',{name:'保存结论'}).click();
  assert.equal((await verdictResponse).status(),200);
  await checks.getByRole('button',{name:'退回',exact:true}).waitFor();
  const acceptFirst = reviewDetail.getByRole('button',{name:'验收 v1'});
  assert(await acceptFirst.isDisabled());
  const acceptBox = await acceptFirst.boundingBox();
  const reworkBox = await checks.getByRole('button',{name:'起草返工意见（1 项）'}).boundingBox();
  assert.equal(acceptBox.y, reworkBox.y);
  assert.equal(acceptBox.height, reworkBox.height);
  await checks.screenshot({path:path.join(folder,'首版分项验收.png')});
  await assert.rejects(accept(book),/退回或未核实/);
  const before = await current(book);
  await say('签到可以了。换书改到二楼阅览室。', async () => {
    await accept(sign);
    await update(book, { specification: '换书改在二楼阅览室，签到仍在一楼入口。' });
    return '签到已验收，指南的地点要求已更新。';
  });
  const composer = page.getByRole('textbox', {name: '继续与子智能体对话', exact: true});
  assert.equal(await composer.count(), 0);
  await page.getByRole('button', {name: '任务操作', exact: true}).click();
  await page.getByRole('menu', {name: '任务操作', exact: true}).getByRole('menuitem', {name: '打开执行对话', exact: true}).click();
  const note = '请保留一楼签到的说明。';
  await composer.fill(note);
  const backToTask = page.getByRole('button', {name: '返回任务详情', exact: true});
  await backToTask.click();
  const rework = checks.getByRole('button', {name: '起草返工意见（1 项）'});
  const reopenChecks = async () => {
    if (await checksToggle.getAttribute('aria-expanded') === 'false') await checksToggle.click();
  };
  await reopenChecks();
  await rework.click();
  const feedback = await composer.innerText();
  const source = before.executions.at(-1).files[0].source;
  assert(feedback.includes(note) && feedback.includes(source));
  assert(feedback.includes('时间和地点在手机首屏') && feedback.includes(locationFeedback));
  assert.doesNotMatch(feedback, /断网也能打开|交付 v1|按要求 v1|WORK_/);
  assert.equal((await current(book)).stage, 'review');
  await backToTask.click();
  await reopenChecks();
  await rework.click();
  assert.equal(await composer.innerText(), feedback);
  await composer.screenshot({path: path.join(folder, '返工草稿.png')});
  const continued = page.waitForResponse(res => res.request().method() === 'POST' && res.url().endsWith('/' + first.task_id + '/messages'));
  await page.getByRole('button', {name: '发送', exact: true}).click();
  const response = await continued;
  assert.equal(response.status(), 200);
  assert.equal(response.request().postDataJSON().message,
    note + '\n\n- `' + source + '`\n\n- 时间和地点在手机首屏\n  ' + locationFeedback);
  next = await response.json();
  const followUp = tasks.find(task => task.id === next.task_id);
  assert.equal(followUp.parentTaskId, first.task_id);
  assert(followUp.brief.startsWith(response.request().postDataJSON().message + '\n\n'));
  assert.match(followUp.brief, /换书改在二楼阅览室，签到仍在一楼入口。/);
  assert.match(followUp.brief, /断网也能打开/);
  await showGoal();
  await checkpoint(transcript.at(-1).message, ['done', 'in_progress', 'cancelled', 'todo']);
  await deliver(next.task_id, '现场指南.html', guide('二楼阅览室'));
  await guideInReview.waitFor();
  await say('再看一次手机上的地点。', async () => {
    assert.equal((await current(book)).executions.at(-1).deliveryVersion, 2);
    return '第二版已交付，等你核对。';
  });
  await checkpoint('再看一次手机上的地点。', ['done', 'review', 'cancelled', 'todo']);
  const after = await current(book);
  assert.deepEqual(after.executions.map(row => row.planVersion), [1, 2]);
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
      return { url: response.url, method: 'POST', status: response.status, contentType: response.headers.get('Content-Type'), body: await response.text() };
    },
    { id: book.id, receipt: oldReceipt },
  );
  assert.equal(stale.status, 409);
  assert.match(stale.contentType, /^application\/json/);
  assert.match(JSON.parse(stale.body).error, /交付结果已变化/);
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
  assert.equal(after.executions.at(-1).reviews,undefined);
  assert.deepEqual(after.executions[0].reviews.map(row=>row.verdict),['pass','fail']);
  if (verifyDeliveryLink) {
    await dock.getByRole('button', { name: /^任务进度/ }).click();
    await progressPanel.locator('[data-task-id="' + book.id + '"]').getByRole('button', { name: '审核交付' }).click();
    const peek = chat.getByRole('dialog', { name: '任务小窗' });
    await peek.getByRole('button', { name: '打开交付与验收' }).click();
    await reviewDetail.getByRole('region', { name: '成果', exact: true }).locator('strong').filter({ hasText: /^交付 v2$/ }).waitFor();
    assert.equal(await page.evaluate(() => window.workApp.work.deliveryResultId), after.executions.at(-1).resultId);
    await page.screenshot({ path: path.join(folder, '聊天进入第二版验收.png'), animations: 'disabled' });
    console.log('PASS 主对话预览打开同一个 v2 交付记录');
  } else {
    await guideInReview.locator('[data-work-item="' + book.id + '"]').click();
  }
  const activityHistory = reviewDetail.locator('details[data-task-history]');
  assert.equal(await activityHistory.getAttribute('open'), null);
  await activityHistory.locator(':scope > summary').click();
  const history = reviewDetail.locator('details:has(> summary:has-text("往次运行结果"))');
  await history.locator('summary').first().click();
  const prior = history.getByRole('region', {name:'分项验收', exact:true});
  await prior.getByRole('button',{name:/^分项验收/}).click();
  await prior.getByText(locationFeedback).waitFor();
  assert.equal(await prior.getByRole('button').count(), 1, '历史验收只能展开查看');
  await history.locator('summary').first().click();
  await activityHistory.locator(':scope > summary').click();
  assert.equal(await checksToggle.getAttribute('aria-expanded'),'true');
  await locationCheck.getByRole('button',{name:'记录结论'}).click();
  await checks.getByLabel('核对结论').selectOption('pass');
  await checks.getByLabel('核对依据').fill('已在 390px 手机首屏核对二楼阅览室。');
  await checks.getByRole('button',{name:'保存结论'}).click();
  await checks.getByRole('button',{name:'通过',exact:true}).waitFor();
  assert((await readFile(v1, 'utf8')).includes('一楼多功能厅'));
  assert(!(await readFile(v2, 'utf8')).includes('一楼多功能厅'));
  await preview.close();
  assert.equal((await current(handoff)).runIds.length, 0);
  await reviewDetail.getByRole('button', {name:'验收 v2', exact:true}).click();
  await showGoal();
  await checkpoint('验收指南 v2，交接清单自动开工。', ['done', 'done', 'cancelled', 'in_progress']);
  const handoffRuns = (await current(handoff)).runIds;
  assert.equal(handoffRuns.length, 1);
  const failed = tasks.find(task => task.id === handoffRuns[0]);
  const cardStage = stage => dock.locator('button[aria-haspopup="dialog"] [data-stage="' + stage + '"]');
  Object.assign(failed, { status: 'failed', error: '缺少交接地点', endedAt: Date.now() });
  await checkpoint('交接清单执行遇到阻塞。', ['done', 'done', 'cancelled', 'blocked']);
  await cardStage('blocked').waitFor();
  await page.evaluate(id => window.workApp.work.select(id), handoff.id);
  await reviewDetail.getByRole('region', { name: '需要你处理', exact: true }).getByText('缺少交接地点', { exact: true }).waitFor();
  assert.equal(await reviewDetail.getByRole('region', { name: '成果', exact: true }).count(), 0);
  await page.screenshot({ path: path.join(folder, '任务详情-执行阻塞.png'), animations: 'disabled' });
  if (verifyDeliveryLink) {
    const prompt = '交接点能安排在楼梯旁吗？';
    const blockedQuestion = await callWork('ask', { item_id: handoff.id, prompt });
    await page.evaluate(() => window.workApp.work.openPanel('attention'));
    const inbox = page.getByRole('region', { name: '待我处理的任务', exact: true });
    await inbox.getByRole('radio', { name: '已阻塞', exact: true }).click();
    const entry = inbox.locator('[data-work-item="' + handoff.id + '"]');
    await entry.click();
    await entry.getByText('缺少交接地点', { exact: true }).waitFor();
    const detail = inbox.getByRole('region', { name: '待处理详情', exact: true });
    const blocked = detail.getByRole('region', { name: '已阻塞', exact: true });
    await blocked.getByText('缺少交接地点', { exact: true }).waitFor();
    await detail.getByRole('region', { name: prompt, exact: true }).getByRole('textbox').waitFor();
    await page.screenshot({ path: path.join(folder, '收件箱-阻塞与待答复.png'), animations: 'disabled' });
    await blocked.getByRole('button', { name: '处理阻塞', exact: true }).click();
    assert.equal(await page.evaluate(() => window.workApp.work.blockerItemId), handoff.id);
    await page.evaluate(() => { window.workApp.work.blockerItemId = ''; });
    await callWork('answer', { item_id: handoff.id, id: blockedQuestion.id, action: 'answer', answer: '请改在一楼入口。' });
  }
  await showGoal();
  const retryId = 'sub_book_handoff_retry';
  await say('在一楼入口交接，请恢复清单任务。', async () => {
    tasks.push({ ...failed, id: retryId, parentTaskId: failed.id, status: 'running', createdAt: Date.now(), endedAt: undefined, error: undefined });
    details[retryId] = { taskId: retryId, steps: [] };
    return '原清单任务已恢复执行。';
  });
  await cardStage('in_progress').waitFor();
  const synced = page.waitForResponse(async response => {
    if (response.url() !== 'beings://desktop/api/work/progress' || response.request().method() !== 'GET' || response.status() !== 200) return false;
    const { targets } = await response.json();
    return targets.some(target => target.id === handoff.id && target.stage === 'review' && target.result?.id === retryId);
  });
  await deliver(retryId, '志愿者交接清单.md', '一楼入口签到，二楼阅览室换书。\n\n请向志愿者交接签到说明 v1 和现场指南 v2。\n');
  const progress = await synced;
  assert.match(progress.headers()['content-type'], /^application\/json/);
  await cardStage('review').waitFor();
  await checkpoint('交接清单已交付。', ['done', 'done', 'cancelled', 'review']);
  const priorHandoff = await current(handoff);
  const historicalQuestion = await callWork('ask', { item_id: handoff.id, prompt: '是否还有备注？' });
  assert((await callWork('attention')).some(row => row.id === handoff.id));
  const setGoalTaskLayout = async name => {
    await board.getByRole('button', { name: '显示目标任务', exact: true }).click();
    await board.getByRole('dialog', { name: '显示目标任务', exact: true }).getByRole('radio', { name, exact: true }).click();
  };
  await setGoalTaskLayout('看板');
  const taskBoard = board.getByRole('region', { name: '任务看板' });
  const rejectDrop = async board => {
    const handle = board.locator('[data-board-lane="review"] li').filter({
      has: page.locator('[data-work-item="' + handoff.id + '"]'),
    }).locator('[data-task-drag-handle]');
    const destination = board.locator('[data-board-lane="done"] > header');
    await handle.waitFor();
    await destination.waitFor();
    const transfer = await page.evaluateHandle(() => new DataTransfer());
    try {
      await handle.dispatchEvent('dragstart', { dataTransfer: transfer });
      await board.locator('[data-board-lane="review"] [data-dragging]').waitFor();
      await destination.dispatchEvent('dragover', { dataTransfer: transfer });
      await board.locator('[data-board-lane="done"][data-group-target]').waitFor();
      const [rejected] = await Promise.all([
        page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/items/batch')),
        destination.dispatchEvent('drop', { dataTransfer: transfer }),
      ]);
      assert.equal(rejected.status(), 409);
      assert.equal((await current(handoff)).stage, 'review');
      assert.equal((await current(handoff)).acceptedResultId, priorHandoff.acceptedResultId);
    } finally { await transfer.dispose(); }
  };
  await rejectDrop(taskBoard);
  await setGoalTaskLayout('列表');
  await page.evaluate(id => {
    const work = window.workApp.work;
    work.selectProject(id);
    work.views.update({ filters: { stage: ['review', 'done'] } });
    work.views.setLayout('board');
  }, priorHandoff.projectId);
  const collection = page.getByRole('region', { name: '工作任务', exact: true });
  await rejectDrop(collection.getByRole('region', {name:'任务看板',exact:true}));
  await collection.getByRole('alert').getByText(/请打开交付并按当前版本验收/).waitFor();
  await page.screenshot({ path: path.join(folder, '拖到完成被拦截.png'), animations: 'disabled' });
  await collection.locator('[data-work-item="' + handoff.id + '"]').click();
  await reviewDetail.getByRole('button', { name: '验收 v1', exact: true }).click();
  await reviewDetail.locator('[data-current-delivery]').getByText('已验收', { exact: true }).waitFor();
  await reviewDetail.locator('[data-current-delivery]').getByText('交付 v1', { exact: true }).waitFor();
  assert.equal(await reviewDetail.getByRole('region', { name: '需要你处理', exact: true }).count(), 0);
  const closedHandoff = await current(handoff);
  assert.equal(closedHandoff.questions.find(row => row.id === historicalQuestion.id).status, 'open');
  assert.deepEqual(closedHandoff.runIds, handoffRuns);
  await assert.rejects(callWork('answer', { item_id: handoff.id, id: historicalQuestion.id, action: 'answer', answer: '无' }), /任务已结束/);
  const handoffFile = (await current(handoff)).executions.at(-1).files[0].path;
  assert.match(await readFile(handoffFile, 'utf8'), /签到说明 v1 和现场指南 v2/);
  await say('交接也验收了，结项。', async () => {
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
  await checkpoint('交接也验收了，结项。', ['done', 'done', 'cancelled', 'done']);
  const goalOverview = board.getByRole('region', { name: '目标总览' });
  await goalOverview.getByRole('img', { name: '已完成', exact: true }).waitFor();
  const goalProgress = board.getByRole('group', { name: '任务进度', exact: true }).getByRole('progressbar');
  assert.equal(await goalProgress.getAttribute('aria-valuetext'), '3 / 3 项已完成 · 1 项已取消');
  assert.deepEqual(await goalProgress.evaluate(node => [
    Number(node.getAttribute('aria-valuenow')), Number(node.getAttribute('aria-valuemax')),
  ]), [3, 3]);
  const closed = await callWork('goal ' + goal.id);
  assert.equal(closed.status, 'done');
  assert.deepEqual(closed.progress, {
    total: 4, completed: 3, cancelled: 1, remaining: 0, denominator: 3, label: '3 / 3 项已完成 · 1 项已取消',
  });
  const finalTasks = closed.projects.flatMap(project => project.tasks).map(task => ({
    title: task.title, executor: task.executor, stage: task.stage, acceptedVersion: task.acceptedDeliveryVersion ?? null,
  }));
  assert.deepEqual(Object.fromEntries(finalTasks.map(task => [task.title, task.acceptedVersion])), {
    [sign.title]: 1, [book.title]: 2, [poster.title]: null, [handoff.title]: 1,
  });
  assert.equal((await current(poster)).executions?.length ?? 0, 0);
  await board.getByRole('region', { name: '关联项目', exact: true }).getByRole('button', { name: closed.projects[0].name, exact: true }).click();
  const projectTabs = page.getByRole('tablist', { name: '项目视图', exact: true });
  await projectTabs.getByRole('tab', { name: '任务', exact: true, selected: true }).waitFor();
  await projectTabs.getByRole('tab', { name: '概览', exact: true }).click();
  const projectOverview = page.getByRole('region', { name: '项目概览', exact: true });
  const overviewResults = projectOverview.getByRole('region', { name: '资料与成果', exact: true });
  const handoffResult = overviewResults.getByRole('listitem').filter({ hasText: '志愿者交接清单.md' });
  await handoffResult.getByText('志愿者交接清单.md', { exact: true }).waitFor();
  assert.equal(await overviewResults.getByText('现场指南.html', { exact: true }).count(), 1);
  assert.equal(await projectOverview.getByRole('region', { name: '当前工作', exact: true }).count(), 0);
  await page.screenshot({ path: path.join(folder, 'project-overview-results.png'), animations: 'disabled' });
  await handoffResult.getByRole('button', { name: '查看交付', exact: true }).click();
  await reviewDetail.locator('[data-current-delivery]').getByText('已验收', { exact: true }).waitFor();
  await copyFile(v2, path.join(folder, '现场指南.html'));
  await copyFile(signArchive, path.join(folder, '签到说明.md'));
  await copyFile(handoffFile, path.join(folder, '志愿者交接清单.md'));
  await writeFile(
    path.join(folder, '验收记录.json'),
    JSON.stringify(
      {
        environment: '当前 Work 客户端，隔离项目，模拟模型及执行器，真实聊天界面和 Work 服务',
        goal: goal.title,
        goalId: goal.id,
        status: closed.status,
        tasks: finalTasks,
        checkpointTaskOrder: [sign.title, book.title, poster.title, handoff.title],
        transcript,
        events,
        staleReceipt: stale,
        acceptedGuideVersion: (await current(book)).acceptedDeliveryVersion,
      },
      null,
      2,
    ),
  );
  for (const closedTask of [closedHandoff, await current(poster)]) {
    const reopened = await update(closedTask, { stage: 'todo' });
    assert.equal(reopened.id, closedTask.id);
    assert.equal(reopened.stage, 'todo');
    assert.deepEqual(reopened.runIds, closedTask.runIds);
    assert.deepEqual(reopened.executions, closedTask.executions);
  }
  console.log(
    'PASS: book exchange, offline mobile guide, revision acceptance, blocked handoff recovery and persisted closure',
  );
  return { goal, book, handoff };
}
