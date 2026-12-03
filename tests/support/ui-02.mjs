import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

const fence = (name, value) => '```' + name + '\n' + value + '\n```';
const ui = (...rows) => fence('intelligent-ui', rows.map(row => JSON.stringify(row)).join('\n'));

export async function runUI02({ app, page, bookModel, callWork, tasks, received, details, projectDirectory, network }) {
  const output = path.resolve('test-results/ui-02/electron');
  await mkdir(output, { recursive: true });
  const screenshot = name => page.screenshot({ path: path.join(output, name + '.png') });
  const chatNetwork = [];
  page.on('response', response => {
    if (response.url().startsWith('beings://chat/api/work/')) chatNetwork.push({
      url: response.url(), status: response.status(), method: response.request().method(), contentType: response.headers()['content-type'],
    });
  });
  const chat = page.frameLocator('iframe[title="Being 对话"]');
  const api = (suffix, method = 'GET', body, origin = 'desktop', endpoint = 'fixture-being') =>
    (origin === 'chat' ? chat.locator('body') : page.locator('body')).evaluate(async (_el, input) => {
      const response = await fetch('beings://' + input.origin + '/api/' + input.suffix, {
        method: input.method, headers: { 'X-Being-Endpoint': input.endpoint, ...(input.body && { 'Content-Type': 'application/json' }) },
        body: input.body && JSON.stringify(input.body),
      });
      return { status: response.status, value: await response.json() };
    }, { suffix, method, body, origin, endpoint });
  const work = async (...args) => {
    const result = await api('work/' + args[0], ...args.slice(1));
    assert.ok(result.status < 300, JSON.stringify(result));
    return result.value;
  };
  const launchCount = () => received.filter(row => row.path === '/api/subagent/tasks' && row.method === 'POST').length;
  const composer = chat.locator('#input');
  const proposalCard = chat.getByRole('region', { name: '规划建议' });
  const getDraft = () => composer.evaluate(el => el.editor.getMarkdown());
  const setBump = value => app.evaluate((_electron, value) => { globalThis.planFixture.collaboration = value; }, value);
  await page.getByRole('button', { name: '对话', exact: true }).click();
  await composer.waitFor();
  const send = async (message, response, action) => {
    bookModel.respond = async text => {
      const source = text.match(/Plan 来源标识 ([a-f0-9-]{36})/)?.[1];
      assert.ok(source, 'Expected actual ChatProxy source token');
      return await action?.(source, text) || response;
    };
    if (message.includes('#project)')) await composer.evaluate((el, text) => el.editor.commands.setContent(text, { contentType: 'markdown' }), message);
    else await composer.fill(message);
    await chat.locator('#send-btn').click();
    await chat.getByText(response, { exact: true }).waitFor();
  };

  const before = (await work('items')).length;
  await send('明天适合整理资料吗？', '可以先列出手边的资料。', (_source, raw) => {
    assert.ok(!raw.includes('Intelligent UI Beta'));
  });
  assert.equal((await work('items')).length, before);
  assert.equal(await chat.locator('.work-delegations').count(), 0);
  await screenshot('01-普通对话');
  let original;
  const remember = '请记下周五寄样品';
  await send(remember, '已记下周五寄样品。', async sourceRef => {
    original = await callWork('record', { title: '周五寄样品', sourceRef, quote: remember, slot: 1 });
  });
  const originReceipt = chat.getByRole('button', { name: '周五寄样品', exact: true });
  await originReceipt.click();
  const peek = chat.getByRole('dialog', { name: '任务小窗' });
  await peek.getByRole('heading', { name: '周五寄样品' }).waitFor();
  assert.equal(await peek.getByRole('button', { name: '验收通过' }).count(), 0);
  await peek.getByRole('button', { name: '关闭工作小窗' }).click();
  assert.equal((await work('items')).length, before + 1);
  console.log('G01 actual ChatProxy save, original Work record and preview with Beta disabled');

  let proposal;
  await send('帮我规划三项整理工作，先只要建议。', '这三项可以单独选择。', async sourceRef => {
    proposal = await callWork('propose', { sourceRef, entries: ['清点清单', '整理访谈', '核对道具'].map(title => ({
      reason: '可单独进行', basis: '本轮的整理请求', change: { kind: 'create-task', title, description: '先登记待整理内容' },
    })) });
    return '这三项可以单独选择。\n\n' + fence('work-suggestion', proposal.id) + '\n\n' + ui(
      { op: 'begin', version: 2, surfaceId: 'ui-02-counter', title: '本地估算' },
      { op: 'state', key: 'number', initial: 20 },
      { op: 'node', node: { id: 'stepper', type: 'stepper', bind: 'number', min: 18, max: 25, label: '工时' } },
      { op: 'node', node: { id: 'reference', type: 'text', value: '[打开样品任务](beings://work/' + original.id + ')' } },
      { op: 'node', node: { id: 'total', type: 'metric', label: '总工时', value: { state: 'number' } } },
      { op: 'commit' });
  });
  await proposalCard.getByRole('checkbox', { name: '新增任务 · 整理访谈' }).waitFor();
  assert.equal(await proposalCard.getByRole('checkbox', { checked: true }).count(), 0);
  await chat.getByRole('button', { name: '增加工时' }).click();
  assert.equal(await chat.locator('.iui-metric output').textContent(), '21');
  await chat.getByRole('button', { name: '打开样品任务' }).click();
  await peek.getByRole('heading', { name: '周五寄样品' }).waitFor();
  await peek.getByRole('button', { name: '关闭工作小窗' }).click();
  assert.equal((await work('items')).length, before + 1);
  await screenshot('02-提案与生成式界面');
  await proposalCard.getByRole('checkbox', { name: '新增任务 · 整理访谈' }).check();
  await setBump('reject');
  await proposalCard.getByRole('button', { name: '保存选中（1）' }).click();
  await proposalCard.getByText('原服务拒绝保存。', { exact: true }).waitFor();
  assert.equal((await work('items')).length, before + 1);
  assert.equal(await proposalCard.getByRole('checkbox', { checked: true }).count(), 1);
  await setBump('lose-receipt');
  await proposalCard.getByRole('button', { name: '保存选中（1）' }).click();
  await proposalCard.getByRole('button', { name: '整理访谈', exact: true }).waitFor();
  await setBump('ready');
  const saved = (await work('items')).find(row => row.title === '整理访谈');
  assert.ok(saved);
  assert.equal((await work('items')).length, before + 2);
  assert.equal((await work('collaboration/' + proposal.id)).entries[1].saved.value, saved.id);
  const revise = '把整理访谈改成整理试点访谈';
  await send(revise, '已修改原任务。', async sourceRef => {
    const changed = await callWork('update', { sourceRef, quote: revise, item_id: saved.id, title: '整理试点访谈', expectedFields: { title: saved.title } });
    assert.equal(changed.id, saved.id);
    const replay = await callWork('respond-proposal', { sourceRef, quote: revise, id: proposal.id, version: 1, action: 'save', entries: ['2'] });
    assert.equal(replay.entries[1].saved.value, saved.id);
  });
  assert.equal((await work('items')).length, before + 2);
  assert.equal(launchCount(), 0);
  await page.reload();
  await proposalCard.getByRole('button', { name: '整理访谈', exact: true }).waitFor();
  assert.equal(await proposalCard.getByText('已保存', { exact: false }).count(), 1);
  assert.equal(await chat.locator('.iui-metric output').textContent(), '21');
  console.log('G02/G03 partial save, definite failure, lost write response resolved from original proposal, natural revision, durable history');
  await send('继续更新本地计算。', '更新原计算。', () => '更新原计算。\n\n' + ui(
    { op: 'begin', version: 2, surfaceId: 'ui-02-counter', title: '本地估算', mode: 'patch', baseRevision: 1 },
    { op: 'node', node: { id: 'total', type: 'metric', label: '更新的工时', value: { state: 'number' } } },
    { op: 'commit' }));
  await chat.getByText('更新的工时', { exact: true }).waitFor();
  assert.equal(await chat.locator('.iui-metric output').textContent(), '21');
  await send('请显示一段过时的计算。', '旧版本计算。', () => '旧版本计算。\n\n' + ui(
    { op: 'begin', version: 2, surfaceId: 'ui-02-counter', title: '本地估算', mode: 'patch', baseRevision: 1 },
    { op: 'node', node: { id: 'total', type: 'metric', label: '不能覆盖的值', value: 1 } },
    { op: 'commit' }));
  await chat.getByText('界面未更新', { exact: false }).first().waitFor();
  assert.equal(await chat.getByText('不能覆盖的值', { exact: true }).count(), 0);
  console.log('G09/G10 mixed surface persisted local input and refused stale revision');

  const projectResult = await api('subagent/projects', 'POST', { directory: projectDirectory });
  assert.equal(projectResult.status, 201);
  const project = projectResult.value;
  const move = await work('items/' + saved.id + '/ownership?projectId=' + project.id);
  await work('items/' + saved.id + '/ownership', 'PATCH', { projectId: project.id, token: move.token });
  const steps = [];
  const handoff = '请同时整理试点访谈的摘要和问题，再单独核对会议时间。';
  const quoteWithProject = handoff + ' [@原项目](beings://work/' + project.id + '#project)';
  await send(quoteWithProject, '我把摘要、问题与临时核对交给各自的办理步骤。', async sourceRef => {
    for (const [index, outcome] of ['整理摘要', '归纳问题', '临时核对会议时间'].entries()) {
      const input = { sourceRef, quote: handoff, scope: index === 2 ? 'temporary' : 'step', method: 'internal', effect: 'draft',
        ...(index === 2 ? { projectId: project.id } : { taskId: saved.id }), slot: index + 1, outcome, boundary: '只在当前对话交回文本' };
      const row = await callWork('delegate', input);
      assert.ok(row.attempt?.runId, JSON.stringify(row));
      steps.push(row);
    }
  });
  const decisionQuote = '整理试点访谈还需要我确认是否纳入试点，请先问我。';
  let decision;
  await send(decisionQuote, '需要你确认范围。', async sourceRef => {
    const row = await callWork('delegate', { sourceRef, quote: decisionQuote, scope: 'step', taskId: saved.id,
      method: 'direct', effect: 'draft', outcome: '确认范围', boundary: '只确认范围' });
    decision = await callWork('delegation-advance', { sourceRef, quote: decisionQuote, id: row.id, action: 'decision',
      question: '是否纳入试点？', basis: '当前只有试点范围的数据。', options: [{ label: '仅限试点', impact: '范围较窄' }, { label: '扩大样本', impact: '需要补数据' }] });
  });
  await send('这个周末天气怎样？', '天气与前面的工作没有关系。');
  const dock = chat.getByRole('button', { name: '正在处理 2 · 等你确认 1' });
  await dock.waitFor();
  await screenshot('03-Dock-收起');
  await dock.click();
  const panel = chat.locator('[popover][aria-label="当前对话的工作"]');
  await panel.waitFor();
  await panel.getByText('整理试点访谈', { exact: true }).click();
  await panel.getByText('临时核对会议时间', { exact: true }).click();
  assert.equal(await panel.getByRole('button', { name: '查看执行', exact: true }).count(), 3);
  await screenshot('04-Dock-展开');
  await panel.getByRole('button', { name: '在 Plan 中查看' }).focus();
  await page.keyboard.press('Tab');
  assert.equal(await panel.evaluate(el => el.contains(el.ownerDocument.activeElement)), true);
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert.equal(await dock.evaluate(el => el === el.ownerDocument.activeElement), true);
  await composer.fill('中文输入草稿');
  const chatSends = received.filter(row => row.path === '/fixture/chat').length;
  await composer.evaluate(el => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true })));
  assert.equal(received.filter(row => row.path === '/fixture/chat').length, chatSends);
  assert.equal((await getDraft()).trim(), '中文输入草稿');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(575, 710));
  await page.evaluate(() => window.workApp.setTheme('dark'));
  await dock.click();
  await panel.waitFor();
  assert.ok(await panel.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom < innerHeight &&
      el.ownerDocument.documentElement.dataset.theme === 'dark';
  }));
  await screenshot('09-Dock-窄窗深色');
  await panel.getByRole('button', { name: '在 Plan 中查看' }).focus();
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  assert.equal((await getDraft()).trim(), '中文输入草稿');
  await composer.fill('');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 900));
  await page.evaluate(() => window.workApp.setTheme('light'));
  await dock.click();
  await panel.waitFor();
  for (const name of ['整理试点访谈', '临时核对会议时间']) {
    const group = panel.getByText(name, { exact: true }).locator('..');
    if (!(await group.evaluate(el => el.closest('details').open))) await group.click();
  }
  console.log('G12 narrow/dark Electron layout, keyboard return, no send from composing Enter, existing draft preserved');
  const originalSeq = steps[0].source.seq;
  assert.equal((await work('delegations?scene=scene-main&seq=' + originalSeq)).length, 3);
  assert.equal((await work('delegations?scene=scene-main&seq=' + (originalSeq + 4))).length, 0);
  const otherScene = await app.evaluate(() => globalThis.ui02OtherScope('fixture-being', 'scene-review', '另一个 Scene 的临时工作'));
  const otherBeing = await app.evaluate(() => globalThis.ui02OtherScope('fixture-other-being', 'scene-main', '另一个 Being 的临时工作'));
  assert.equal(otherScene.rows[0].title, '另一个 Scene 的临时工作');
  assert.equal(otherBeing.rows[0].title, '另一个 Being 的临时工作');
  const own = await api('work/conversation?scene=scene-main', 'GET', undefined, 'chat');
  assert.equal(own.value.length, 2);
  assert.equal(own.value.some(row => row.id === otherScene.id || row.id === otherBeing.id), false);
  const wrongEndpoint = await api('work/conversation?scene=scene-main', 'GET', undefined, 'chat', 'other-being');
  const wrongScene = await api('work/conversation?scene=scene-other', 'GET', undefined, 'chat');
  assert.equal(wrongEndpoint.status, 409);
  assert.equal(wrongScene.status, 403);
  await panel.getByRole('button', { name: '查看步骤', exact: true }).first().click();
  await panel.getByText('执行控制', { exact: true }).click();
  await panel.getByRole('button', { name: '停止这次运行' }).click();
  await panel.getByText('已停止', { exact: true }).last().waitFor();
  assert.equal(tasks.find(row => row.id === steps[0].attempt.runId).status, 'cancelled');
  assert.equal(tasks.find(row => row.id === steps[1].attempt.runId).status, 'running');
  await panel.getByRole('button', { name: '查看问题', exact: true }).click();
  const question = panel.getByRole('group', { name: '是否纳入试点？' });
  await question.getByRole('radio', { name: /仅限试点/ }).check();
  await question.getByRole('button', { name: '保存答复' }).click();
  await question.getByText('你的答复 · 仅限试点').waitFor();
  await screenshot('05-原问题答复');
  await panel.getByRole('button', { name: '查看原消息' }).first().press('Escape');
  await panel.waitFor({ state: 'hidden' });
  const afterAnswer = await work('delegations/' + decision.id);
  assert.equal(afterAnswer.decision.answers.length, 1);
  assert.equal((await work('focus')).questions.some(row => row.id === decision.decision.id), false);
  assert.equal((await work('items')).length, before + 2);
  for (const index of [2, 1]) {
    const run = tasks.find(row => row.id === steps[index].attempt.runId);
    run.status = 'done'; run.endedAt = Date.now();
    details[run.id].steps.push({ kind: 'message', at: run.endedAt, output: index === 2 ? '临时核对：会议在 10 点。' : '已经归纳问题。' });
    await app.evaluate(() => globalThis.collectWorkResults());
    const returned = await callWork('delegation-status', { id: steps[index].id });
    assert.equal(returned.source.seq, originalSeq);
    assert.equal(returned.taskId, index === 1 ? saved.id : undefined);
    await chat.getByRole('region', { name: 'Being 的交办记录' }).filter({ hasText: steps[index].step.outcome })
      .getByText('查看交付', { exact: true }).waitFor();
  }
  await screenshot('06-临时交办原回执');
  console.log('G04/G05/G06/G07/G14 isolated Electron with WorkNetwork and fixture Portal runs, exact branches and single stop, original receipts');

  const delivery = 'items/' + original.id + '/delivery';
  const deliver = async input => {
    const before = await work(delivery);
    return work(delivery, 'POST', { ...input, requestId: randomUUID(), expectedRevision: before.revision, planVersion: 1, materials: [] });
  };
  const itemId = (await deliver({ action: 'item', name: '试点说明', destination: '原任务' })).items[0].id;
  let version;
  for (const [i, text] of ['第一版', '第二版，现行采用', '第三版，待审阅'].entries()) {
    version = (await deliver({ action: 'publish', itemId, kind: 'text', text })).versions.at(-1);
    if (i === 1) await deliver({ action: 'adopt', itemId, versionId: version.id, purpose: '采用在测试说明中', basis: '本人已核对内容' });
  }
  const adopted = (await work(delivery)).adoptions.at(-1).versionId;
  await send('让我看看候选成果。', '可以查看第三版的原件。', () =>
    '可以查看第三版的原件。\n\n[候选第三版](beings://work/' + original.id + '#delivery=' + version.id + ')');
  await chat.getByRole('link', { name: '候选第三版' }).or(chat.getByRole('button', { name: '候选第三版' })).click();
  await peek.getByText('第三版，待审阅', { exact: true }).waitFor();
  await peek.getByRole('button', { name: 'v2 · 当前采用', exact: true }).waitFor();
  await screenshot('07-任务小窗与指定成果');
  await peek.getByRole('button', { name: '在 Plan 中审阅此版本' }).click();
  await page.getByLabel('试点说明的版本').waitFor();
  assert.equal(await page.getByLabel('试点说明的版本').inputValue(), version.id);
  assert.equal((await work(delivery)).adoptions.at(-1).versionId, adopted);
  assert.equal((await work('items/' + original.id)).lifecycle, 'open');
  console.log('G08 exact candidate preview and Plan navigation preserved adopted version and lifecycle');

  await composer.fill('保留这段草稿');
  await chat.getByRole('button', { name: '周五寄样品', exact: true }).first().click();
  await peek.getByRole('button', { name: '引用到对话草稿' }).click();
  const draft = await getDraft();
  assert.match(draft, /保留这段草稿/);
  assert.match(draft, new RegExp(original.id));
  const sendCount = received.filter(row => row.path === '/fixture/chat').length;
  await chat.getByRole('button', { name: '整理试点访谈', exact: true }).first().click();
  await peek.getByRole('heading', { name: '整理试点访谈' }).waitFor();
  await peek.getByRole('button', { name: '在 Plan 中打开' }).click();
  await page.getByRole('heading', { name: '整理试点访谈' }).first().waitFor();
  await screenshot('08-草稿与双栏');
  await page.getByRole('button', { name: '对话', exact: true }).click();
  assert.equal(await getDraft(), draft);
  assert.equal(received.filter(row => row.path === '/fixture/chat').length, sendCount);
  const goal = await work('goals', 'POST', { title: '验收目标', outcome: '核对原目标的引用' });
  const picker = chat.getByRole('listbox', { name: '引用工作' });
  await composer.fill('@验收目标');
  await picker.getByRole('option', { name: /验收目标.*目标/ }).click();
  assert.match(await getDraft(), new RegExp(goal.id + '#read'));
  await composer.getByRole('button', { name: '@验收目标', exact: true }).click();
  const goalPeek = chat.getByRole('dialog', { name: '目标小窗' });
  await goalPeek.getByRole('heading', { name: '验收目标' }).waitFor();
  await goalPeek.getByRole('button', { name: '关闭工作小窗' }).click();
  await composer.click();
  await composer.fill('@' + project.name);
  await picker.getByRole('option', { name: new RegExp(project.name + '.*项目') }).click();
  assert.match(await getDraft(), new RegExp(project.id + '#project'));
  await composer.getByRole('button', { name: '@' + project.name, exact: true }).click();
  const projectPeek = chat.getByRole('dialog', { name: '项目小窗' });
  await projectPeek.getByRole('heading', { name: project.name }).waitFor();
  await projectPeek.getByRole('button', { name: '关闭工作小窗' }).click();
  await composer.click();
  await composer.fill('@整理试点访谈');
  await picker.getByRole('option', { name: new RegExp('整理试点访谈.*任务.*' + project.name) }).click();
  assert.match(await getDraft(), new RegExp(saved.id));
  assert.equal(received.filter(row => row.path === '/fixture/chat').length, sendCount);
  console.log('G11 draft and exact Task, Project and Goal references preserved across Plan navigation');

  await send('请显示历史计划。', '这是历史计划。', () => '这是历史计划。\n\n' + fence('work-plan', JSON.stringify({
    kind: 'task', title: '旧格式的工作计划', summary: '原内容可读', questions: [], steps: [{ title: '旧步骤', instruction: '了解旧状态', after: 0, executor: 'internal' }],
  })));
  await chat.getByRole('heading', { name: '旧格式的工作计划' }).waitFor();
  assert.equal((await work('items')).length, before + 2);
  console.log('G13 legacy plan card is readable and has no automatic write');

  const legacyTitle = '保留旧规划创建';
  const legacyJson = JSON.stringify({ kind:'task', title:legacyTitle, summary:'仅保存旧格式任务', questions:[], steps:[] });
  await send('/work 为我规划旧格式的待办。', '旧版显式规划。', () => '旧版显式规划。\n\n' + fence('work-plan', legacyJson));
  const legacyPlan = chat.getByRole('region', { name: 'Being 工作计划' }).filter({ hasText: legacyTitle });
  assert.equal(await legacyPlan.getByRole('checkbox', { name: '创建后开工' }).isChecked(), false);
  const beforeLaunch = launchCount();
  let legacyTask;
  bookModel.respond = async message => {
    assert.ok(message.includes('按此创建：' + legacyTitle));
    assert.ok(message.includes('先建成待办，等我确认后再开工。'));
    const splitRef = /保留旧规划创建 → ([a-f0-9]{24})/.exec(message)?.[1];
    assert.ok(splitRef);
    legacyTask = await callWork('create', { title: legacyTitle, splitRef });
    return '原格式任务已保存。';
  };
  await legacyPlan.getByRole('button', { name: '创建任务', exact: true }).click();
  await chat.getByText('原格式任务已保存。', { exact: true }).waitFor();
  const confirmation = chat.getByRole('region', { name: '任务确认记录' }).filter({ hasText: legacyTitle });
  await confirmation.getByRole('button', { name: new RegExp(legacyTitle) }).waitFor();
  assert.equal((await work('items')).filter(row => row.id === legacyTask.id).length, 1);
  assert.equal(launchCount(), beforeLaunch);
  await page.reload();
  await legacyPlan.getByText('已提交 · 请查看原回执', { exact:true }).waitFor();
  assert.equal(await legacyPlan.getByRole('button', { name: '创建任务', exact:true }).count(), 0);
  await confirmation.getByRole('button', { name: new RegExp(legacyTitle) }).click();
  await peek.getByRole('heading', { name: legacyTitle }).waitFor();
  assert.equal((await work('items')).filter(row => row.title === legacyTitle).length, 1);
  console.log('G13 product 02 explicit legacy create, saved original, launch off, reload without resubmission');

  for (const [resource, status] of [['conversation', 200], ['preview', 200], ['collaboration/', 422], ['collaboration/', 504]])
    assert.ok(chatNetwork.some(row => row.url.includes('/api/work/' + resource) && row.status === status), resource + ' ' + status);
  await writeFile(path.join(output, 'network.json'), JSON.stringify({ chat: chatNetwork, desktop: network }, null, 2));
}
