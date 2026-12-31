import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function runWorkProgressDock({ page }) {
  await page.setViewportSize({ width: 1040, height: 760 });
  const chat = page.locator('#chat-frame');
  const dock = chat.getByRole('complementary', { name: '正在跟进的任务' });
  const toggle = dock.getByRole('button', { name: /^任务进度，/ });
  const panel = dock.getByRole('dialog', { name: '任务进度详情' });
  const close = panel.getByRole('button', { name: '关闭浮窗', exact: true });
  const attention = panel.getByRole('region', { name: '需要你处理', exact: true });
  const ordinary = panel.getByRole('region', { name: '任务', exact: true });
  const output = path.resolve('test-results/work-run-dock');
  await mkdir(output, { recursive: true });
  const shot = name => page.screenshot({ path: path.join(output, name + '.png'), animations: 'disabled' });
  const summary = name => dock.getByRole('button', { name: '任务进度，' + name, exact: true }).waitFor();
  const ids = section => section.locator('article[data-task-id]').evaluateAll(rows => rows.map(row => row.dataset.taskId));
  const at = Date.now();
  const task = (id, title, stage, props) => ({ id: 'work_dock_' + id, title, stage, createdAt: at, ...props });
  const delivery = { id: 'result_dock', at, status: 'done', summary: '已交付', files: [] };
  const done = task('done', '竞品研究', 'done', { result: delivery });
  const todo = task('todo', '更新需求文档', 'todo', { dispatch: 'pending' });
  const running = task('running', '整理用户研究', 'in_progress',
    { execution: { runId: 'run_dock', taskId: 'sub_dock_linked', status: 'running', reviewing: false } });
  const question = task('question', '确认用户访谈范围', 'todo',
    { questions: [{ id: 'question_dock', prompt: '这轮也邀请新用户吗？', options: ['邀请', '下次再邀请'], status: 'open' }] });
  const review = task('review', '确认产品设计方案', 'review', { result: delivery });
  const blocked = task('blocked', '确认归档权限', 'blocked', { decision: '等待项目负责人开通权限' });
  const failed = task('failed', '整理访谈录音', 'in_progress', {
    execution: { runId: 'run_dock_failed', status: 'failed', reviewing: false },
    result: { ...delivery, status: 'failed', summary: '暂时无法读取访谈录音' },
  });
  const cancelled = task('cancelled', '备用访谈方案', 'cancelled', { result: delivery });
  const session = { id: 'sub_dock_independent', sceneId: 'scene-main', brief: '检查访谈附件', status: 'running', createdAt: at };
  const linked = { ...session, id: running.execution.taskId, brief: '整理用户研究的执行记录' };
  const publish = async (targets, tasks = [], records = []) => {
    await page.evaluate(({ tasks, progress }) => {
      const url = new URL(window.workApp.chatSource);
      const revision = url.searchParams.get('revision');
      window.workApp.post({ type: 'beings:work-splits', revision, sceneId: 'scene-main', progress });
      window.workApp.post({ type: 'beings:scene-tasks', revision, endpoint: url.searchParams.get('history_scope'), subagentReady: true, tasks });
    }, { tasks, progress: { records, targets } });
    await chat.locator('#messages').evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };

  await chat.locator('#input').waitFor();
  await page.evaluate(() => window.workApp.closePlace());
  await dock.waitFor({ state: 'hidden' });
  await publish([todo]);
  await summary('1 项待办');
  await shot('01-single-collapsed');
  await toggle.click();
  await ordinary.getByText(todo.title, { exact: true }).waitFor();
  assert.equal(await attention.count(), 0);
  assert.equal(await panel.getByText(/已完成/).count(), 0);
  assert.equal(await panel.getByRole('progressbar').count(), 0);
  await close.click();
  await panel.waitFor({ state: 'hidden' });
  assert(await toggle.evaluate(el => el === document.activeElement));
  await toggle.click();
  await ordinary.getByText(todo.title, { exact: true }).waitFor();

  const parallel = [running, ...['核对访谈提纲', '整理竞争产品资料'].map((title, index) =>
    task('running_' + index, title, 'in_progress', { execution: { runId: 'run_dock_' + index, status: 'running', reviewing: false } }))];
  await publish([todo, ...parallel, done]);
  await summary('3 项进行中');
  assert.deepEqual(await ids(ordinary), [...parallel, todo, done].map(item => item.id));
  await panel.getByText('1/5 已完成', { exact: true }).waitFor();

  const dependent = task('dependent', '汇总研究结论', 'todo', { waitingFor: '等待「整理用户研究」验收完成。', prerequisiteId: running.id });
  await publish([running, dependent]);
  await ordinary.getByText('等待前置', { exact: true }).waitFor();
  await ordinary.getByText(dependent.waitingFor, { exact: true }).waitFor();

  await publish([done, todo, question, review, blocked, failed, cancelled, running], [session, linked]);
  await summary('4 项等你处理');
  await attention.getByRole('heading', { name: '等你处理 · 4' }).waitFor();
  assert.deepEqual(await ids(attention), [question, review, blocked, failed].map(item => item.id));
  assert.deepEqual(await ids(ordinary), [running, todo, done, cancelled].map(item => item.id));
  for (const label of ['待答复', '待验收', '已阻塞', '执行失败', question.questions[0].prompt, blocked.decision, failed.result.summary])
    await attention.getByText(label, { exact: true }).waitFor();
  for (const label of ['答复问题', '审核交付'])
    await attention.getByRole('button', { name: label, exact: true }).waitFor();
  await ordinary.getByRole('button', { name: '查看交付', exact: true }).waitFor();
  await ordinary.getByText('已取消', { exact: true }).waitFor();
  await ordinary.getByRole('button', { name: session.brief, exact: true }).waitFor();
  assert.equal(await panel.getByText(linked.brief, { exact: true }).count(), 0);
  await panel.getByText('1/7 已完成', { exact: true }).waitFor();
  await panel.getByRole('button', { name: '在事项中打开', exact: true }).waitFor();
  await shot('02-attention-light');

  async function setTheme(theme) {
    await page.evaluate(value => window.workApp.setTheme(value), theme);
    await page.locator('#chat-frame[data-theme="' + theme + '"]').waitFor({ state: 'attached' });
  }
  await setTheme('dark');
  await shot('03-attention-dark');
  await setTheme('light');
  const otherDone = task('done_notes', '会议纪要', 'done', { result: delivery });
  await publish([done, running, question, otherDone, todo]);
  await panel.getByText('2/5 已完成', { exact: true }).waitFor();
  await panel.screenshot({ path: path.join(output, '06-progress-detail.png'), animations: 'disabled' });
  await close.click();

  const longTitle = '对话中的执行会话标题应在一行内显示，并保留右侧执行状态。'.repeat(6);
  const longSession = { ...session, brief: longTitle };
  await publish([], [longSession]);
  await summary('会话进行中');
  await toggle.click();
  const sessionButton = ordinary.getByRole('button', { name: longTitle, exact: true });
  await sessionButton.waitFor();
  assert.equal(await sessionButton.getAttribute('title'), longTitle);
  assert.equal(await panel.getByText(/已完成/).count(), 0);
  assert.equal(await panel.locator('article[data-session] svg').count(), 1);
  await sessionButton.click();
  await page.waitForFunction(id => window.workApp.workLocation.page === 'sessions' && window.workApp.workLocation.id === id, session.id);
  await page.evaluate(() => window.workApp.closePlace());
  await publish([done], [{ ...session, status: 'unknown' }]);
  await summary('会话状态待核对');
  const failedSession = { ...session, status: 'failed', error: '附件暂时不可用' };
  await publish([done, cancelled], [failedSession]);
  await summary('会话执行异常');
  await publish([], [failedSession]);
  await summary('会话执行异常');
  await toggle.click();
  await attention.getByText(failedSession.error, { exact: true }).waitFor();
  await shot('03-session-failure');
  await attention.getByRole('button', { name: session.brief, exact: true }).click();
  await page.waitForFunction(id => window.workApp.workLocation.id === id, session.id);
  await page.evaluate(() => window.workApp.closePlace());
  await publish([done, cancelled], [{ ...session, status: 'done' }]);
  await dock.waitFor({ state: 'hidden' });

  const many = Array.from({ length: 18 }, (_, index) => task('long_' + index, '任务 ' + (index + 1) + ' · ' + longTitle, 'todo', { dispatch: 'pending' }));
  await publish(many);
  await summary('18 项待办');
  const originalWidth = await chat.evaluate(el => el.style.width);
  await chat.evaluate(el => { el.style.width = '320px'; });
  await toggle.click();
  await panel.getByText('0/18 已完成', { exact: true }).waitFor();
  assert(await panel.evaluate(el => {
    const pane = el.closest('#chat-frame').getBoundingClientRect();
    const { left, right, height } = el.getBoundingClientRect();
    const scroll = el.querySelector('section').parentElement;
    const title = el.querySelector('article button span');
    return pane.width === 320 && left >= pane.left && right <= pane.right && height <= 385 &&
      scroll.scrollHeight > scroll.clientHeight && title.scrollWidth > title.clientWidth && title.clientHeight <= 18;
  }));
  await shot('04-narrow-long-list');
  const last = ordinary.getByRole('button', { name: '在事项中打开「' + many.at(-1).title + '」', exact: true });
  await last.scrollIntoViewIfNeeded();
  assert(await last.evaluate(button => button.closest('section').parentElement.scrollTop > 0));
  await chat.evaluate((el, width) => { el.style.width = width; }, originalWidth);
  await panel.locator('summary[aria-label="更多操作"]').click();
  await panel.getByRole('button', { name: '继续讨论', exact: true }).waitFor();
  await panel.getByRole('button', { name: '隐藏本次进度', exact: true }).click();
  await dock.waitFor({ state: 'hidden' });
  await page.reload();
  await chat.locator('#input').waitFor();
  await publish(many);
  assert.equal(await dock.count(), 0);
  await publish([todo]);
  await summary('1 项待办');

  const round = { id: 'progress-dock-round', at, title: '本轮验收', body: '', targets: [review] };
  await publish([review], [], [round]);
  await summary('1 项等你处理');
  await toggle.click();
  await panel.getByRole('button', { name: '审核交付', exact: true }).waitFor();
  await publish([{ ...review, stage: 'done' }], [], [round]);
  await dock.waitFor({ state: 'hidden' });
  await shot('05-finished');
  console.log('PASS Electron dock summaries, attention, ordering, completion, sessions, light/dark, narrow overflow, close, hide and recovery');
}

export async function runWorkChatCollaboration({ app, page, bookModel, callWork, tasks, details, received }) {
  const folder = path.resolve('test-results/chat-collaboration');
  await mkdir(folder, { recursive: true });
  await page.setViewportSize({ width: 1600, height: 960 });
  const chat = page.locator('#chat-frame');
  const input = chat.locator('#input');
  const dock = chat.getByRole('complementary', { name: '正在跟进的任务' });
  const toggle = dock.getByRole('button', { name: /^任务进度[， ·]/ });
  const progress = dock.getByRole('dialog', { name: '任务进度详情' });
  const entries = progress.locator('article[data-task-id]');
  const entryFor = item => progress.locator('article[data-task-id="' + item.id + '"]');
  const shot = name => page.screenshot({ path: path.join(folder, name + '.png'), animations: 'disabled' });
  const nativeWrites = () => received.filter(entry => entry.path === '/api/subagent/tasks' && entry.method === 'POST');
  const requests = [];
  page.on('request', request => {
    if (request.url().endsWith('/api/chat/stream') && request.method() === 'POST') requests.push(request);
  });
  async function say(text, respond, reply) {
    bookModel.respond = async (wire, scene) => {
      assert.equal(scene, 'scene-main');
      assert(wire.includes(text));
      return respond(wire);
    };
    await input.fill(text);
    const sent = page.waitForResponse(response => response.url().endsWith('/api/chat/stream') && response.request().method() === 'POST');
    await chat.locator('#send-btn').click();
    const response = await sent.catch(async error => {
      console.log('SEND', await input.innerText(), await chat.locator('#send-btn').getAttribute('aria-label'));
      await shot('debug-send');
      throw error;
    });
    assert.equal(response.status(), 200);
    await chat.locator('.message.being').getByText(reply, { exact: true }).last().waitFor();
  }
  await input.waitFor();
  await page.locator('#view-title').getByText('目标', { exact: true }).waitFor();
  await page.evaluate(() => {
    const { workspace, snapshot } = window.workApp;
    workspace.snapshot(snapshot);
  });
  await input.fill('保留已有目标草稿');
  await page.locator('#toggle-split-chat').click();
  await input.waitFor({ state: 'hidden' });
  if (process.argv.includes('--work-chat-collaboration-plan')) {
    await page.getByRole('button', { name: '与 Being 规划目标', exact: true }).click();
  } else {
    await page.getByRole('button', { name: '更多事项操作', exact: true }).click();
    await page.getByRole('dialog', { name: '更多事项操作', exact: true })
      .getByRole('button', { name: '让 Being 创建目标', exact: true }).click();
  }
  await input.getByText('我想达成的目标是：', { exact: true }).waitFor();
  assert.equal(await input.evaluate(element => element.editor.getMarkdown()), '/work 保留已有目标草稿\n\n我想达成的目标是：');
  assert.equal(requests.length, 0);
  console.log('PASS 让 Being 创建目标会打开对话并追加草稿');
  if (process.argv.includes('--work-chat-collaboration-plan')) {
    const planSteps = ['汇总旧活动名单', '制作报名流程说明'];
    const projectName = '活动报名准备';
    await say('/work 给下一次活动列个草案。', async () => {
      const plan = { kind: 'goal', title: '社区活动准备', summary: '明确下次活动的准备工作', questions: [],
        criteria: ['包含明确可交付的准备事项'],
        steps: planSteps.map(title => ({ title, instruction: '梳理现有信息并记录结果', executor: 'internal', after: 0 })) };
      return '先确认草案范围。\n\n```work-plan\n' + JSON.stringify(plan) + '\n```';
    }, '先确认草案范围。');
    const proposal = chat.getByRole('region', { name: 'Being 工作计划' }).last();
    assert.equal((await callWork('goals')).length, 0);
    assert.equal(nativeWrites().length, 0);
    await proposal.getByRole('button', { name: '创建并开工', exact: true }).waitFor();
    await shot('08-plan-overview');
    await proposal.getByRole('button', { name: '编辑目标' }).click();
    await proposal.getByLabel('纳入任务 2 制作报名流程说明').uncheck();
    await proposal.getByRole('button', { name: '创建并开工', exact: true }).waitFor();
    await shot('09-plan-selection');
    bookModel.respond = async (wire, scene) => {
      assert.equal(scene, 'scene-main');
      assert.match(wire, /【纳入的任务】[\s\S]+汇总旧活动名单[\s\S]+【未纳入的任务】[\s\S]+制作报名流程说明/);
      assert.match(wire, /复用已有事项/);
      assert.match(wire, /先建成待办，等我确认后再开工/);
      const splitRef = /社区活动准备 → ([a-f0-9]{24})/.exec(wire)?.[1];
      assert(splitRef);
      const goal = await callWork('create-goal', { splitRef, title: '社区活动准备' });
      const project = await page.evaluate(async ({ name, goalId }) => {
        const response = await fetch('beings://desktop/api/subagent/projects', {
          method: 'POST', headers: { 'X-Being-Endpoint': 'fixture-being' }, body: JSON.stringify({ name, goalId }),
        });
        if (!response.ok) throw new Error(await response.text());
        return response.json();
      }, { name: projectName, goalId: goal.id });
      const task = await callWork('create', { splitRef, title: planSteps[0], stage: 'todo', projectId: project.id });
      return '已创建一条待办。\n\n[' + task.title + '](beings://work/' + task.id + ')';
    };
    const submitted = page.waitForResponse(response => response.url().endsWith('/api/chat/stream') && response.request().method() === 'POST');
    await proposal.getByRole('button', { name: '创建目标', exact: true }).click();
    const response = await submitted;
    assert.equal(response.status(), 200);
    await chat.locator('.message.being').getByText('已创建一条待办。', { exact: true }).waitFor().catch(async error => {
      console.log('PLAN', await chat.locator('#messages').innerText(), await proposal.getByRole('alert').allTextContents());
      await shot('debug-plan');
      throw error;
    });
    const goals = await callWork('goals');
    assert.equal(goals.length, 1);
    const savedPlan = await callWork('goal ' + goals[0].id);
    assert.deepEqual(savedPlan.tasks.map(task => [task.title, task.stage]), [[planSteps[0], 'todo']]);
    assert.equal(nativeWrites().length, 0);
    const confirmation = chat.getByRole('region', { name: '方案确认记录', exact: true });
    await confirmation.getByRole('heading', { name: '社区活动准备', exact: true }).waitFor();
    const submittedPlan = chat.getByRole('region', { name: '已提交的方案' });
    await submittedPlan.getByRole('heading', { name: '社区活动准备' }).waitFor();
    assert(await proposal.isHidden());
    assert.equal(await submittedPlan.locator('[data-work-confirmation]').count(), 0);
    assert(await confirmation.evaluate(el => {
      const token = document.createElement('div');
      token.style.backgroundColor = 'var(--chat-reply-surface, var(--bg))';
      el.append(token);
      const expected = getComputedStyle(token).backgroundColor;
      token.remove();
      return getComputedStyle(el).backgroundColor === expected && el.scrollWidth <= el.clientWidth + 1;
    }), 'A confirmation uses the readable card surface, including inside the user bubble.');
    await chat.getByRole('button', { name: /跳转到提问 .*确认方案 · 社区活动准备$/ }).waitFor({ state: 'attached' });
    const branch = confirmation.locator('summary').filter({ hasText: projectName });
    const confirmedTask = confirmation.getByRole('button', { name: /汇总旧活动名单/ });
    await branch.waitFor();
    assert(await confirmedTask.isHidden());
    await shot('10-plan-created');
    await branch.click();
    await confirmedTask.waitFor();
    assert.equal(await confirmation.getByText(planSteps[1], { exact: true }).count(), 0);
    await shot('11-plan-created-expanded');
    await confirmedTask.click();
    await chat.getByRole('dialog', { name: '任务小窗' }).getByRole('heading', { name: planSteps[0] }).waitFor();
    console.log('PASS 草案不写记录、选择部分事项、仅创建待办、开工动作独立可见');
    return;
  }
  await dock.waitFor({ state: 'hidden' });
  await shot('01-empty');

  const titles = ['整理返校物品清单', '核对周末天气和活动安排', '制作社区活动报名指南'];
  let items, launches;
  await say('/work /doc 交办三项独立工作，交付 Markdown，现在都开始。', async wire => {
    const sourceRef = /事项消息标识 ([0-9a-f-]{36})/.exec(wire)?.[1];
    assert(sourceRef);
    items = await Promise.all(titles.map(title => callWork('create', {
      sourceRef, title, stage: 'todo', executor: 'internal', acceptanceCriteria: ['生成清单文件'],
    })));
    launches = await Promise.all(items.map(item => callWork('run', { item_id: item.id })));
    return '三项工作均已受理。\n\n' + items.map(item => '[' + item.title + '](beings://work/' + item.id + ')').join(' · ');
  }, titles[0]);
  assert.equal(new Set(launches.map(run => run.task_id)).size, 3);
  assert.equal(nativeWrites().length, 3);
  const current = item => callWork('item', { item_id: item.id });
  const source = (await current(items[0])).chatSource;
  assert.deepEqual(source, { sceneId: 'scene-main', seq: 1 });
  await say('换个话题，明天家里还要买牛奶。', async () => {
    assert.equal(nativeWrites().length, 3);
    return '知道了，我们可以接着聊明天的安排。';
  }, '知道了，我们可以接着聊明天的安排。');
  await toggle.waitFor();
  await toggle.click();
  for (const item of items) await entryFor(item).getByRole('button', { name: '处理任务', exact: true }).waitFor();
  assert.equal(await entries.count(), 3);
  assert.equal(await entries.getByText('进行中', { exact: true }).count(), 3);
  await shot('02-three-running');
  const entry = entryFor(items[0]).getByRole('button', { name: '在事项中打开「' + titles[0] + '」' });
  await entry.focus();
  await entry.press('Escape');
  await progress.waitFor({ state: 'hidden' });
  assert.equal(await toggle.evaluate(el => el === document.activeElement), true);
  await toggle.click();
  await progress.locator('summary[aria-label="更多操作"]').click();
  await progress.getByRole('button', { name: '继续讨论', exact: true }).click();
  await progress.waitFor({ state: 'hidden' });
  assert.equal(await input.locator('[data-work-mention]').count(), 1);
  assert.equal(nativeWrites().length, 3);
  console.log('PASS 三项真实受理回执、后台并行、无关话题、浮层键盘关闭和继续讨论草稿');

  const draft = '先保留这段草稿，晚上再发。';
  await input.fill(draft);
  assert.equal(await input.evaluate(element => element.editor.getMarkdown()), draft);
  await chat.locator('#file-input').setInputFiles({ name: '待发送附件.txt', mimeType: 'text/plain', buffer: Buffer.from('原草稿附件') });
  const attachment = chat.getByRole('button', { name: '移除 待发送附件.txt' });
  await attachment.waitFor();
  const preview = chat.getByRole('dialog', { name: '任务小窗' });
  const draftReferences = input.locator('[data-work-mention]');
  const note = '清单按使用场景分类。\n\n请单独列出需要采购的物品。';
  const extraNote = '另附采购预算。';
  for (const [item, text] of [[items[0], note], [items[0], extraNote], [items[0], extraNote], [items[2], '']]) {
    const previous = await input.evaluate(element => element.editor.getMarkdown());
    await chat.locator('[data-work-task="' + item.id + '"]').last().click();
    await preview.getByRole('heading', { name: item.title }).waitFor();
    const supplement = preview.getByRole('textbox', { name: '给 Being 的补充' });
    assert.equal(await supplement.inputValue(), '');
    if (text) await supplement.fill(text);
    assert.equal(await input.evaluate(element => element.editor.getMarkdown()), previous);
    await preview.getByRole('button', { name: '继续讨论' }).click();
    await preview.waitFor({ state: 'hidden' });
    const markdown = await input.evaluate(element => element.editor.getMarkdown());
    assert(markdown.startsWith(draft));
    assert(markdown.includes('beings://work/' + item.id + '#read'));
    assert.equal(markdown.split(note).length, 2);
    if (text !== note) assert.equal(markdown.split(extraNote).length, 2);
    assert.equal(await draftReferences.getByText(item.title, { exact: true }).count(), 1);
    assert.equal(await attachment.count(), 1);
  }
  await shot('03-draft-references');
  await draftReferences.getByRole('button', { name: new RegExp('^移除引用 .*' + titles[0] + '$') }).click();
  assert.equal(await draftReferences.count(), 1);
  assert((await draftReferences.innerText()).includes(titles[2]));
  assert((await input.innerText()).includes(draft));
  assert.equal(await attachment.count(), 1);
  assert.equal(requests.length, 2);
  assert.equal(nativeWrites().length, 3);
  console.log('PASS 继续讨论保留补充和草稿、引用及重复补充去重、移除引用保留正文和附件、未额外发送');

  await toggle.click();
  const order = await entries.evaluateAll(rows => rows.map(row => row.dataset.taskId));
  await callWork('ask', { item_id: items[0].id, prompt: '清单按物品还是按用途分类？', options: ['按物品', '按用途'] });
  await callWork('ask', { item_id: items[1].id, prompt: '将安排放在周六还是周日？', options: ['周六', '周日'] });
  await entryFor(items[0]).getByRole('button', { name: '答复问题' }).waitFor();
  await entryFor(items[1]).getByRole('button', { name: '答复问题' }).waitFor();
  const needsAnswer = new Set(items.slice(0, 2).map(item => item.id));
  const waiting = progress.getByRole('region', { name: '需要你处理' });
  assert.deepEqual(await waiting.locator('article[data-task-id]').evaluateAll(rows => rows.map(row => row.dataset.taskId)),
    order.filter(id => needsAnswer.has(id)));
  assert.deepEqual(await entries.evaluateAll(rows => rows.map(row => row.dataset.taskId)),
    [...order.filter(id => needsAnswer.has(id)), ...order.filter(id => !needsAnswer.has(id))]);
  await shot('04-parallel-asks');
  await entryFor(items[0]).getByRole('button', { name: '答复问题' }).click();
  const question = preview.getByRole('region', { name: '清单按物品还是按用途分类？' });
  await question.getByRole('button', { name: '按物品', exact: true }).click();
  await question.getByRole('button', { name: '提交答复' }).click();
  await question.getByText('已答复 · 按物品', { exact: true }).waitFor();
  assert.equal((await current(items[0])).questions[0].answer, '按物品');
  assert.equal((await current(items[1])).questions[0].status, 'open');
  await preview.getByRole('button', { name: '关闭任务小窗' }).click();
  assert((await input.innerText()).includes(draft));
  assert.equal(await attachment.count(), 1);
  console.log('PASS 两条独立 Ask，仅提交一条，后台更新维持列表顺序');

  await page.setViewportSize({ width: 940, height: 720 });
  await toggle.click();
  const lastOrder = await entries.evaluateAll(rows => rows.map(row => row.dataset.taskId));
  await app.evaluate(() => { globalThis.fixtureProgressUnavailable = true; });
  await page.evaluate(() => dispatchEvent(new Event('focus')));
  await progress.getByText('显示上次确认的进度').waitFor();
  assert.deepEqual(await entries.evaluateAll(rows => rows.map(row => row.dataset.taskId)), lastOrder);
  await shot('05-unavailable-narrow');
  await entryFor(items[1]).getByRole('button', { name: '答复问题' }).click();
  await preview.getByText('当前连接不可用，显示上次确认的事项。').waitFor();
  const cached = preview.getByRole('region', { name: '将安排放在周六还是周日？' });
  for (const name of ['周六','周日','提交答复'])
    assert(await cached.getByRole('button', { name, exact: true }).isDisabled());
  assert.equal(await cached.getByRole('textbox').getAttribute('readonly'), '');
  assert.equal(await cached.getByRole('button', { name: '让 Being 选' }).count(), 0);
  await preview.getByRole('button', { name: '关闭任务小窗' }).click();
  await app.evaluate(() => { globalThis.fixtureProgressUnavailable = false; });
  await toggle.click();
  await progress.getByRole('button', { name: '重新核对' }).click();
  await progress.getByText('显示上次确认的进度').waitFor({ state: 'hidden' });
  await entryFor(items[1]).getByRole('button', { name: '答复问题' }).waitFor();
  assert.equal(await entries.count(), 3);
  assert.equal(nativeWrites().length, 3);
  await shot('06-recovered-narrow');
  await toggle.click();
  console.log('PASS 进度读取失效、窄窗状态、停用过期 Ask、恢复查询且没有重派发');

  for (const [i, launch] of launches.entries()) {
    const task = tasks.find(row => row.id === launch.task_id);
    assert.equal(task.status, 'running');
    const file = path.join(task.workdir, '清单.md');
    await writeFile(file, '# ' + titles[i]);
    task.endedAt = Date.now();
    details[task.id].steps.push({ kind: 'message', at: task.endedAt, output: '已交付 [清单.md](<' + file + '>)' });
    task.status = 'done';
  }
  assert.equal(new Set(launches.map(launch => tasks.find(task => task.id === launch.task_id).workdir)).size, 3);
  await page.setViewportSize({ width: 1600, height: 960 });
  await page.evaluate(() => dispatchEvent(new Event('focus')));
  await toggle.click();
  await entryFor(items[0]).getByRole('button', { name: '审核交付' }).waitFor();
  for (const [i, item] of items.entries()) {
    const saved = await current(item);
    assert.deepEqual(saved.chatSource, source);
    assert.equal(saved.executions.at(-1).taskId, launches[i].task_id);
    assert.equal(await readFile(saved.executions.at(-1).files[0].path, 'utf8'), '# ' + titles[i]);
  }
  assert(nativeWrites().every(entry => JSON.parse(entry.body).scene_id === source.sceneId));
  await shot('07-delivery-list');
  await entryFor(items[0]).getByRole('button', { name: '审核交付' }).click();
  await preview.getByRole('list', { name: '交付文件' }).getByText('清单.md', { exact: true }).waitFor();
  await preview.getByRole('button', { name: '查看原消息' }).click();
  await chat.locator('.index-target[data-history-seq="1"]').waitFor();
  await shot('08-original-message');
  assert.equal(requests.length, 2);
  console.log('PASS 三次结果分别归档并保留原 Task、Run、Scene 与原消息入口');

  const extra = [];
  for (const title of ['整理签到文档', '整理会场文档', '整理宣传文档', '整理复盘文档']) {
    const task = await callWork('create', { title, stage: 'todo', executor: 'internal' });
    await callWork('run', { item_id: task.id });
    extra.push(task);
  }
  await page.evaluate(() => dispatchEvent(new Event('focus')));
  await toggle.click();
  const others = progress.getByRole('region', { name: '任务', exact: true });
  const finalItem = extra.at(-1);
  await others.locator('article[data-task-id="' + finalItem.id + '"]').waitFor();
  assert.equal(await others.locator('article').count(), 4);
  await shot('12-dock-running-list');
  await callWork('ask', { item_id: finalItem.id, prompt: '需要原始版本还是修订版？' });
  await waiting.locator('article[data-task-id="' + finalItem.id + '"]').getByRole('button', { name: '答复问题' }).waitFor();
  assert.equal(await others.locator('article').count(), 3);
  assert(await waiting.evaluate(section => section.nextElementSibling?.getAttribute('aria-label') === '任务'));
  console.log('PASS 运行任务保留在同一列表，新增待答复置于列表顶部');
  await progress.locator('summary[aria-label="更多操作"]').click();
  await progress.getByRole('button', { name: '隐藏本次进度' }).click();
  await dock.waitFor({ state: 'hidden' });
  await page.reload();
  await input.waitFor();
  await dock.waitFor({ state: 'hidden' });
  const next = await callWork('create', { title: '核对新到的申请', stage: 'blocked' });
  await toggle.click();
  await entryFor(next).getByRole('button', { name: '在事项中打开「核对新到的申请」' }).waitFor();
  console.log('PASS 隐藏已有任务后，新任务仍会显示进度');

  const expiring = extra[0];
  const expiringRun = (await current(expiring)).activeRun.taskId;
  await app.evaluate(() => globalThis.setWorkCollection(false));
  const native = tasks.find(task => task.id === expiringRun);
  native.status = 'timeout';
  native.endedAt = Date.now();
  await page.evaluate(() => dispatchEvent(new Event('focus')));
  const timedOut = waiting.locator('article[data-task-id="' + expiring.id + '"]').getByRole('status').filter({ hasText: '执行超时' });
  await timedOut.waitFor();
  assert.equal((await current(expiring)).stage, 'in_progress');
  await Promise.all([
    page.waitForResponse(async response => response.url().endsWith('/api/work/progress') &&
      (await response.json()).targets.some(item => item.id === expiring.id && item.stage === 'blocked')),
    app.evaluate(() => globalThis.setWorkCollection(true)),
  ]);
  await timedOut.waitFor();
  assert.equal((await current(expiring)).stage, 'blocked');
  console.log('PASS 执行超时在回收交付前已可见，归档后保留超时原因');

  await toggle.click();
  const archive = await page.evaluate(() => window.workApp.work.workRequest('projects', 'POST', { name: '社区活动归档' }, 'subagent'));
  const parent = await callWork('create', { title: '整理项目材料' });
  const child = await callWork('create', { title: '整理申请材料附件', parentId: parent.id, executor: 'internal' });
  await callWork('run', { item_id: child.id });
  await assert.rejects(callWork('update', { item_id: parent.id, projectId: archive.id, expectedProjectId: '' }), /等待任务派发和执行回执/);
  assert.equal((await current(parent)).projectId, '');
  assert.equal((await current(child)).projectId, '');
  const before = await current(items[0]);
  const runsBefore = nativeWrites().length;
  await say('/work 把「整理返校物品清单」分配到项目「社区活动归档」。', async wire => {
    assert.match(wire, /用 portal_work 处理事项/);
    const { entries } = await callWork('cli task list --input', { scope: 'all' });
    const target = entries.find(item => item.title === titles[0] && !item.project_id);
    const { projects } = await callWork('cli project list');
    const destination = projects.find(project => project.name === archive.name);
    const result = await callWork('cli task update --input', { item_id: target.id, projectId: destination.id, expectedProjectId: '' });
    assert.equal(result.id, before.id);
    return '已将整理返校物品清单分配到社区活动归档。';
  }, '已将整理返校物品清单分配到社区活动归档。');
  const after = await current(items[0]);
  assert.equal(after.projectId, archive.id);
  assert.equal(after.stage, before.stage);
  for (const field of ['id', 'chatSource', 'executions', 'questions', 'runIds']) assert.deepEqual(after[field], before[field]);
  assert.equal(await readFile(after.executions.at(-1).files[0].path, 'utf8'), '# ' + titles[0]);
  assert.equal(nativeWrites().length, runsBefore);
  console.log('PASS 主对话将已有交付的独立任务分配到指定项目，保留原消息和文件');

  await page.setViewportSize({ width: 1600, height: 960 });
  await input.fill('保留项目草稿');
  await page.evaluate(async id => {
    const { work, workspace, snapshot } = window.workApp;
    workspace.snapshot(snapshot);
    await work.refresh();
    work.selectProject(id);
  }, archive.id);
  const sentBefore = requests.length;
  await page.getByRole('button', { name: '在项目中新建任务', exact: true }).click();
  await page.getByRole('dialog', { name: '在项目中新建任务', exact: true })
    .getByRole('button', { name: '让 Being 创建任务', exact: true }).click();
  await input.locator('[data-work-mention]').filter({ hasText: archive.name }).waitFor();
  const projectDraft = await input.evaluate(element => element.editor.getMarkdown());
  assert(projectDraft.includes('保留项目草稿'));
  assert(projectDraft.includes('beings://work/' + archive.id + '#project'));
  assert(projectDraft.includes('创建一个任务'));
  assert.equal(requests.length, sentBefore);
  assert.equal(nativeWrites().length, runsBefore);
  console.log('PASS 项目加号可让 Being 创建任务，保留已有草稿，未自动发送或执行');
}
