import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

export async function runPlan03({ app, page, stage, bookModel, callWork, tasks, received, details, projectDirectory }) {
  const output = path.resolve('test-results/plan-03/native');
  await mkdir(output, { recursive: true });
  const taskCount = tasks.length;
  const launchCount = () => received.filter(row => row.path === '/api/subagent/tasks' && row.method === 'POST').length;
  const resource = async (suffix, method = 'GET', body) => page.evaluate(async ({ suffix, method, body }) => {
    const response = await fetch('beings://desktop/api/work/' + suffix, { method, headers: {
      'X-Being-Endpoint': 'fixture-being', ...(body && { 'Content-Type': 'application/json' }),
    }, body: body && JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  }, { suffix, method, body });
  const chat = page.frameLocator('iframe[title="Being 对话"]');
  const composer = chat.locator('#input');
  const ref = text => text.match(/Plan 来源标识 ([a-f0-9-]{36})/)?.[1];
  await page.getByRole('button', { name: '对话', exact: true }).click();
  await composer.waitFor();
  const send = async (message, reply, respond) => {
    bookModel.respond = async text => {
      assert.ok(ref(text));
      await respond?.(ref(text), text);
      return reply;
    };
    await composer.fill(message);
    await chat.locator('#send-btn').click();
    await chat.getByText(reply, { exact: true }).waitFor();
  };
  const baseline = (await resource('items')).data.length;
  await send('这些用户反馈说明什么？先想想，暂时不用做。', '先对比反馈的共同点。', async (_source, text) => {
    assert.match(text, /普通讨论只读/);
  });
  assert.equal((await resource('items')).data.length, baseline);
  let sample;
  let interview;
  const recordQuote = '记下周五寄样品和整理访谈';
  await send(recordQuote + '，只有访谈之后交你办理。', '已记录寄样品和整理访谈。', async sourceRef => {
    await app.evaluate(() => { globalThis.planFixture.write = 'lose-receipt'; });
    try {
      sample = await callWork('record', { sourceRef, quote: recordQuote, slot: 1, title: '周五寄样品' });
    } finally { await app.evaluate(() => { globalThis.planFixture.write = 'ready'; }); }
    interview = await callWork('record', { sourceRef, quote: recordQuote, slot: 2, title: '整理访谈' });
    const repeated = await callWork('record', { sourceRef, quote: recordQuote, slot: 1, title: '周五寄样品' });
    assert.equal(repeated.id, sample.id);
    assert.equal(sample.chatSources[0].seq, interview.chatSources[0].seq);
    await assert.rejects(callWork('record', { sourceRef: 'invalid', quote: recordQuote, title: '不应保存' }), /无法核对/);
    await assert.rejects(callWork('run', {item_id: sample.id, sourceRef}), /实际交办/);
    assert.equal((await callWork('chat-work', { seq: sample.chatSources[0].seq })).tasks.length, 2);
    await app.evaluate(() => globalThis.setPlanEndpoint('fixture-other-being'));
    try {
      await assert.rejects(callWork('record', { sourceRef, quote: recordQuote, slot: 1, title: '旧消息不得写入' }), /无法核对/);
    } finally { await app.evaluate(() => globalThis.setPlanEndpoint('fixture-being')); }
  });
  assert.equal((await resource('items')).data.length, baseline + 2);
  assert.equal(launchCount(), 0);
  assert.equal(tasks.length, taskCount);
  assert(!sample.wakeup && !sample.handoff && !interview.wakeup && !interview.handoff);
  console.log('PASS C01/C05 associated creation, replay and origin lookup; deterministic Being response.');

  await resource('items/' + interview.id, 'PATCH', { dueDate: '2026-12-10', expectedFields: { dueDate: '' } });
  let organize;
  const quote = '请给整理访谈补标签和已有资料';
  await send(quote, '已补标签和资料。', async sourceRef => {
    const entry = change => ({ reason: '访谈需要', basis: '既有访谈记录', change: { taskId: interview.id, ...change } });
    organize = await callWork('organize', { sourceRef, quote, entries: [
      entry({ kind: 'tag', name: '访谈' }),
      entry({ kind: 'material', title: '访谈原文', source: 'https://example.org/intake' }),
      entry({ kind: 'material', title: '受限原件', source: '/tmp/unregistered.txt' }),
    ] });
    assert.deepEqual(organize.entries.map(row => row.status), ['saved', 'saved', 'failed']);
    await assert.rejects(callWork('update', { sourceRef, quote, item_id: interview.id, dueDate: '2026-12-11', expectedFields: { dueDate: '' } }), /已被修改/);
    await assert.rejects(callWork('organize', { sourceRef, quote: '请顺带外发', entries: [entry({ kind: 'tag', name: '不得创建' })] }), /原话/);
  });
  let current = (await resource('items/' + interview.id)).data;
  assert.equal(current.dueDate, '2026-12-10');
  assert.equal(current.materials.length, 1);
  assert.deepEqual(current.labels, ['访谈']);
  await resource('items/' + interview.id, 'PATCH', { labels: ['访谈', '人工编辑'], expectedFields: { labels: ['访谈'] } });
  const undone = await resource('collaboration/' + organize.id, 'POST', { action: 'undo', version: 1, entries: ['1', '2'] });
  assert.deepEqual(undone.data.entries.map(row => row.status), ['saved', 'undone', 'failed']);
  current = (await resource('items/' + interview.id)).data;
  assert.deepEqual(current.labels, ['访谈', '人工编辑']);
  assert.equal(current.materials.length, 0);
  await send('请把整理访谈的截止日期改到 12 月 12 日。', '已修改截止日期。', async sourceRef => {
    const item = await callWork('update', { sourceRef, quote: '请把整理访谈的截止日期改到 12 月 12 日。', item_id: interview.id, dueDate: '2026-12-12', expectedFields: { dueDate: current.dueDate } });
    assert.equal(item.dueDate, '2026-12-12');
  });
  const titleFor = id => page.locator('button[data-work-item="' + id + '"]');
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await page.getByRole('button', { name: 'All Tasks', exact: true }).click();
  await titleFor(sample.id).click();
  await page.getByRole('button', { name: '和 Being 一起规划', exact: true }).click();
  await composer.getByRole('button', { name: '@周五寄样品', exact: true }).waitFor();
  await page.getByRole('button', { name: 'All Tasks', exact: true }).click();
  await titleFor(interview.id).click();
  assert.equal(await composer.getByRole('button', { name: '@周五寄样品', exact: true }).count(), 1);
  const priorSends = received.filter(row => row.path === '/fixture/chat').length;
  await composer.getByRole('button', { name: '移除引用 周五寄样品' }).click();
  assert.equal(await composer.locator('[data-work-mention]').count(), 0);
  assert.equal(received.filter(row => row.path === '/fixture/chat').length, priorSends);

  await page.getByRole('button', { name: 'All Tasks', exact: true }).click();
  await titleFor(sample.id).click();
  await page.getByRole('button', { name: '和 Being 一起规划', exact: true }).click();
  await composer.getByRole('button', { name: '@周五寄样品', exact: true }).waitFor();
  await page.getByRole('button', { name: 'All Tasks', exact: true }).click();
  await titleFor(interview.id).click();
  const anchoredQuote = '把刚才引用的任务改到周四处理。';
  bookModel.respond = async text => {
    const update = await callWork('update', { sourceRef: ref(text), quote: anchoredQuote, item_id: sample.id,
      planDate: '2026-12-03', expectedFields: { planDate: '' } });
    assert.equal(update.id, sample.id);
    return '原引用任务已改到周四处理。';
  };
  await composer.press('End');
  await page.keyboard.insertText(' ' + anchoredQuote);
  await chat.locator('#send-btn').click();
  await chat.getByText('原引用任务已改到周四处理。', { exact: true }).waitFor();
  assert.equal((await resource('items/' + sample.id)).data.planDate, '2026-12-03');
  assert.equal((await resource('items/' + interview.id)).data.planDate || '', '');

  await resource('items/' + sample.id, 'PATCH', { title: interview.title, expectedFields: { title: sample.title } });
  await page.getByRole('button', { name: '对话', exact: true }).click();
  await send('把整理访谈改名为新名字。', '有两个同名任务，要改哪一个？', async sourceRef => {
    const matches = await callWork('find', { query: interview.title });
    assert.ok(matches.tasks.some(task => task.id === sample.id));
    assert.ok(matches.tasks.some(task => task.id === interview.id));
    await assert.rejects(callWork('update', { sourceRef, quote: '把整理访谈改名为新名字。', item_id: sample.id,
      title: '新名字', expectedFields: { title: interview.title } }), /指向哪条/);
  });
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await page.getByRole('button', { name: 'All Tasks', exact: true }).click();
  await titleFor(sample.id).click();
  await page.getByRole('button', { name: '和 Being 一起规划', exact: true }).click();
  await composer.getByRole('button', { name: '@整理访谈', exact: true }).waitFor();
  bookModel.respond = async text => {
    const updated = await callWork('update', { sourceRef: ref(text), quote: '请改回周五寄样品。', item_id: sample.id,
      title: sample.title, expectedFields: { title: interview.title } });
    assert.equal(updated.id, sample.id);
    assert.ok(updated.chatSources.length >= 3);
    return '已按明确引用改回原名。';
  };
  await composer.press('End');
  await page.keyboard.insertText(' 请改回周五寄样品。');
  await chat.locator('#send-btn').click();
  await chat.getByText('已按明确引用改回原名。', { exact: true }).waitFor();
  await page.getByRole('button', { name: '对话', exact: true }).click();
  assert.equal((await resource('items')).data.length, baseline + 2);
  console.log('PASS C02/C03 explicit source survives current task changes and ambiguous edit resolves against the chosen original.');
  console.log('PASS C04/C06 different fields, same-field conflict, permission rejection, selective undo, and subsequent manual authorization.');
  await page.screenshot({ path: path.join(output, '03A-共同管理.png') });
  if (stage === 'a') return;
  const goal = (await resource('goals', 'POST', { title: '核对待测范围', outcome: '获得测试覆盖数据' })).data;
  const firstProject = (await resource('projects', 'POST', { name: '用户测试' })).data;
  const changedProject = (await resource('projects', 'POST', { name: '用户研究' })).data;
  const getItem = async () => (await resource('items/' + interview.id)).data;
  const item = change => ({ reason: '关联访谈安排', basis: '访谈资料 v1', change: { taskId: interview.id, ...change } });
  const material = item({ kind: 'material', title: '访谈素材', source: 'https://example.org/interview' });
  const goalLink = item({ kind: 'goal', goalId: goal.id, expectedLinked: false });
  const movePreview = (await resource('items/' + interview.id + '/ownership?projectId=' + firstProject.id)).data;
  const move = item({ kind: 'move', projectId: firstProject.id, parentId: '', token: movePreview.token });
  const depends = { ...item({ kind: 'tag', name: '受前置约束' }), requires: [1] };
  await send('下周的测试怎么做？还只想想。', '先列访谈准备、实施、复看三个步骤。', async () => {
    assert.equal((await resource('items')).data.length, baseline + 2);
  });
  let proposal;
  bookModel.respond = async text => {
    proposal = await callWork('propose', { sourceRef: ref(text), entries: [material, goalLink, move, depends] });
    return '可以从这几项开始。\n\n```work-suggestion\n' + proposal.id + '\n```';
  };
  await composer.fill('看下怎么组织整理访谈，可以独立选择哪些建议？');
  await chat.locator('#send-btn').click();
  const card = chat.getByRole('region', { name: '规划建议' });
  await card.getByRole('checkbox', { name: '补充资料 访谈素材' }).waitFor();
  assert.equal(await card.getByRole('checkbox', { checked: true }).count(), 0);
  assert.equal((await getItem()).materials.length, 0);
  await card.getByRole('checkbox', { name: '添加标签 受前置约束' }).check();
  await card.getByRole('button', { name: '保存选中（1）' }).click();
  await card.getByText('请先保存此项所需的前置建议。').waitFor();
  await card.getByRole('checkbox', { name: '添加标签 受前置约束' }).uncheck();
  await card.getByRole('checkbox', { name: '补充资料 访谈素材' }).check();
  await card.getByRole('button', { name: '保存选中（1）' }).click();
  await card.getByRole('button', { name: interview.title }).waitFor();
  await card.getByRole('listitem').filter({ hasText: '关联目标' }).getByRole('button', { name: '拒绝此项' }).click();
  await card.getByText('已拒绝', { exact: false }).waitFor();
  const relocated = (await resource('items/' + interview.id + '/ownership?projectId=' + changedProject.id)).data;
  assert.equal((await resource('items/' + interview.id + '/ownership', 'PATCH', {
    projectId: changedProject.id, token: relocated.token,
  })).status, 200);
  await send('先把第三项移动存下来，第一项存过也帮我确认一下。', '已核对改动；移动需要重新查看。', async sourceRef => {
    const answer = await callWork('respond-proposal', {
      sourceRef, quote: '先把第三项移动存下来，第一项存过也帮我确认一下。', id: proposal.id, version: 1, action: 'save', entries: ['1', '3'],
    });
    assert.deepEqual(answer.entries.map(row => row.status), ['saved', 'rejected', 'conflict', 'failed']);
  });
  assert.equal((await getItem()).materials.length, 1);
  assert.equal((await getItem()).projectId, changedProject.id);
  assert.equal((await getItem()).goalIds?.length || 0, 0);
  await send('按原访谈资料再复查一次，只做建议。', '已复查，没有重复提议关联目标。', async sourceRef => {
    const repeated = await callWork('propose', { sourceRef, entries: [goalLink] });
    assert.equal(repeated.entries.length, 0);
  });
  assert.equal(launchCount(), 0);
  await page.screenshot({ path: path.join(output, '03B-局部采纳.png') });
  console.log('PASS C07/C09/C10/C11 save-only scenarios: empty default selection, dependency constraint, UI partial save, explicit rejection, stale move protection, natural-language replay.');
  if (stage === 'b') return;
  const project = await page.evaluate(async directory => {
    const response = await fetch('beings://desktop/api/subagent/projects', { method: 'POST',
      headers: { 'X-Being-Endpoint': 'fixture-being', 'Content-Type': 'application/json' }, body: JSON.stringify({ directory }) });
    return response.json();
  }, projectDirectory);
  assert.ok(project.directory);
  await resource('items/' + interview.id + '/assignee', 'PATCH', { assignee: { role: 'self' } });
  const moveAgain = (await resource('items/' + interview.id + '/ownership?projectId=' + project.id)).data;
  assert.equal((await resource('items/' + interview.id + '/ownership', 'PATCH', { projectId: project.id, token: moveAgain.token })).status, 200);
  let execution;
  const request = '整理访谈只请你做测试摘要，发布我自己来。';
  await send(request, '我先处理测试摘要。', async sourceRef => {
    const payload = { sourceRef, quote: request, scope: 'step', taskId: interview.id, method: 'internal', effect: 'draft',
      outcome: '丢失启动回执 访谈测试摘要', boundary: '仅整理测试摘要，禁止发布', criteria: ['包含三个已核对的发现'] };
    execution = await callWork('delegate', payload);
    assert.equal(execution.status, 'unconfirmed');
    assert.equal((await callWork('delegate', payload)).attempt.id, execution.attempt.id);
    assert.equal(launchCount(), 1);
    assert.equal((await getItem()).assignee.role, 'self');
    assert.equal((await callWork('delegation-status', { id: execution.id })).status, 'running');
  });
  await send('对了，今天有几个话题？', '这是另一个话题。');
  const run = tasks.find(row => row.session === 'work-' + execution.attempt.id);
  assert.ok(run);
  run.status = 'done';
  run.endedAt = Date.now();
  details[run.id].steps.push({ kind: 'message', output: '已整理一条发现，仍缺两条。', at: run.endedAt });
  await app.evaluate(() => globalThis.collectWorkResults());
  const delivered = await callWork('delegation-status', { id: execution.id });
  assert.equal(delivered.source.seq, execution.source.seq);
  assert.equal(delivered.attempt.runId, run.id);
  assert.equal(delivered.delivery.text, '已整理一条发现，仍缺两条。');
  assert.equal(delivered.delivery.missing.length, 1);
  assert.equal((await getItem()).lifecycle, 'open');
  assert.equal((await getItem()).acceptedResultId, undefined);
  const original = await resource('delegations?scene=scene-main&seq=' + execution.source.seq);
  assert.equal(original.data[0].id, execution.id);
  assert.equal((await resource('delegations?scene=scene-main&seq=' + (execution.source.seq + 2))).data.length, 0);
  const byTask = await resource('delegations?task=' + interview.id);
  assert.equal(byTask.data[0].delivery.resultId, delivered.delivery.resultId);

  let agreement;
  const decisionRequest = '把整理访谈整件交给你，先起草，发送我来决定。';
  await send(decisionRequest, '这一步需要你决定范围。', async sourceRef => {
    const payload = { sourceRef, quote: decisionRequest, scope: 'whole', taskId: interview.id, expectedOwner: { role: 'self' },
      method: 'direct', effect: 'draft', outcome: '访谈草案', boundary: '仅起草' };
    await assert.rejects(callWork('delegate', { ...payload, effect: 'send' }), /请明确/);
    agreement = await callWork('delegate', payload);
    agreement = await callWork('delegation-advance', { sourceRef, quote: decisionRequest, id: agreement.id, action: 'decision',
      question: '是否纳入试点？', basis: '目前只有内部试点证据。', options: [
        { label: '仅试点', impact: '范围较窄' }, { label: '推荐全面', impact: '存在待核实数据' },
      ] });
    assert.equal((await getItem()).assignee.role, 'being');
    assert.equal(agreement.decision.answers.length, 0);
  });
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await page.getByRole('button', { name: 'All Tasks', exact: true }).click();
  await page.locator('button[data-work-item="' + interview.id + '"]').click();
  const decisionCard = page.getByRole('region', { name: 'Being 的交办记录' }).filter({ hasText: '是否纳入试点？' });
  await decisionCard.getByRole('radio', { name: /仅试点/ }).check();
  await decisionCard.getByRole('button', { name: '保存答复' }).click();
  await decisionCard.getByText('你的答复 · 仅试点').waitFor();
  await chat.getByRole('region', { name: 'Being 的交办记录' }).filter({ hasText: '是否纳入试点？' })
    .getByText('你的答复 · 仅试点').waitFor();
  const answer = { action: 'answer', questionId: agreement.decision.id, version: 1, answer: '仅试点' };
  assert.equal((await resource('delegations/' + agreement.id, 'POST', answer)).data.decision.answers.length, 1);
  await page.screenshot({ path: path.join(output, '03C-交付与决定.png') });
  const corrected = await resource('delegations/' + agreement.id, 'POST', { ...answer, action: 'correct', answer: '内部试点加一组', expected: '仅试点' });
  assert.deepEqual(corrected.data.decision.answers.map(row => row.answer), ['仅试点', '内部试点加一组']);
  await page.getByRole('button', { name: '对话', exact: true }).click();
  await send('试点材料读不到，请报告，不要发送任何东西。', '已答，材料暂不可用。', async sourceRef => {
    const failure = await callWork('delegation-advance', { sourceRef, quote: '试点材料读不到，请报告', id: agreement.id, action: 'failed', reason: '原材料暂不可访问。' });
    assert.equal(failure.status, 'failed');
    assert.equal(failure.decision.answers.length, 2);
  });
  await send('试点范围有新证据，再问我受到影响的选择。', '只需要重新决定新增的试点。', async sourceRef => {
    const revised = await callWork('delegation-advance', { sourceRef, quote: '试点范围有新证据', id: agreement.id,
      action: 'decision', questionId: agreement.decision.id, version: 1,
      question: '是否加入新增的外部试点？', basis: '后来收到新的范围证据。', options: [
        { label: '保留内部', impact: '范围维持' }, { label: '加入新增试点', impact: '需核对权限' },
      ] });
    assert.deepEqual(revised.decision.answers, []);
    assert.equal(revised.pastDecisions[0].answers.at(-1).answer, '内部试点加一组');
    assert.equal((await resource('delegations/' + agreement.id, 'POST', answer)).status, 409);
  });
  await send('给我一行比较这两种措辞的正文，直接这里交付。', '第一种更简洁，第二种适用于正式说明。');
  assert.equal((await resource('items')).data.length, baseline + 2);
  assert.equal(launchCount(), 1);
  console.log('PASS C12 temporary immediate response uses no Task/Run; live native temporary execution is covered by the separate runtime test.');
  let waiting;
  const waitingText = '整理访谈只交给你等原文，其他我做。';
  await send(waitingText, '已记下要等原文。', async sourceRef => {
    waiting = await callWork('delegate', { sourceRef, quote: waitingText, scope: 'step', taskId: interview.id,
      method: 'wait', effect: 'draft', outcome: '核查补充材料', boundary: '等待原文，不发送' });
  });
  const returned = (await resource('delegations/' + waiting.id, 'POST', { action: 'return' })).data;
  assert.match(waiting.next.detail, /没有自动续办/);
  assert.equal(returned.status, 'returned');
  assert.ok(returned.authorization.withdrawnAt);
  assert.equal(launchCount(), 1);
  const deniedText = '周五寄样品的一步交给你处理，先核对准备清单。';
  await send(deniedText, '已接下；这个任务没有可用的执行目录。', async sourceRef => {
    const denied = await callWork('delegate', { sourceRef, quote: deniedText, scope: 'step', taskId: sample.id,
      method: 'internal', effect: 'draft', outcome: '核对准备清单', boundary: '只交文字' });
    assert.equal(denied.status, 'blocked');
    assert.match(denied.next.detail, /执行目录/);
    assert.equal(denied.attempt, undefined);
  });
  assert.equal(launchCount(), 1);
  let active;
  const activeText = '整理访谈的后续一小步交给你核对。';
  await send(activeText, '已开始核对这一小步。', async sourceRef => {
    active = await callWork('delegate', { sourceRef, quote: activeText, scope: 'step', taskId: interview.id,
      method: 'internal', effect: 'draft', outcome: '核对访谈摘要', boundary: '只交文字' });
    assert.equal(active.status, 'running');
  });
  const activeReturn = (await resource('delegations/' + active.id, 'POST', { action: 'return' })).data;
  assert.equal(activeReturn.status, 'returned');
  const running = tasks.find(row => row.id === active.attempt.runId);
  assert.equal(running.status, 'running');
  running.status = 'done';
  running.endedAt = Date.now();
  details[running.id].steps.push({ kind: 'message', output: '迟到的核对结果。', at: running.endedAt });
  await app.evaluate(() => globalThis.collectWorkResults());
  const late = await callWork('delegation-status', { id: active.id });
  assert.equal(late.status, 'returned');
  assert.equal(late.delivery.text, '迟到的核对结果。');
  assert.equal(late.authorization.withdrawnAt, activeReturn.authorization.withdrawnAt);
  assert.equal(launchCount(), 2);
  console.log('PASS C14/C19 blocked directory, active return and late receipt preservation.');
  console.log('PASS C13–C19 cases exercised: delayed dispatch receipt, one physical request, original scope, partial delivery, shared decision and corrected answer, withdrawal.');
}
