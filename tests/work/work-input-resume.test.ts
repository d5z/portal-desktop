import { expect, it } from 'vitest';
import { withoutWorkOutputDirectory, workInputReceipt, workOutputDirectoryPrompt } from '../../desktop/shared/work/prompts';
import { workCapability } from '../../desktop/main/work/capability';
import { workLatestDelivery } from '../../desktop/shared/work/domain';
import { createDeliveryFixture } from './delivery-fixture';

it('restores an unanswered tool request and resumes its original session exactly once with all answers', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('Export a report');
  await f.run(item);
  const [original] = f.tasks;
  const input = JSON.stringify({
    questions: [
      {
        question: 'Which formats?',
        multiSelect: true,
        options: [{ label: 'PDF', description: 'Printable' }, { label: 'HTML' }],
      },
      { question: 'Which style?', options: [{ label: 'Simple' }, { label: 'Rich' }] },
    ],
  });
  await f.finish([
    { kind: 'tool', name: 'AskUserQuestion', callId: 'ask', input },
    { kind: 'tool-result', callId: 'ask', failed: true, output: 'Interactive mode unavailable' },
  ]);
  const [{ id }] = await f.api('work/blockers');
  const inputRequest = {
    id,
    planVersion: '1',
    questions: [
      {
        prompt: 'Which formats?',
        multiSelect: true,
        options: ['PDF', 'HTML'],
        descriptions: ['Printable', ''],
      },
      { prompt: 'Which style?', options: ['Simple', 'Rich'] },
    ],
  };
  f.details.clear();
  await f.reopen().collectResults();
  expect(await f.api('work/blockers')).toMatchObject([
    { id, itemId: item.id, taskId: original.id, needsInput: true, inputRequest },
  ]);
  const entry = expect.objectContaining({ id: item.id, inputRequest });
  expect(await f.api('work/attention')).toContainEqual(entry);
  expect((await f.network.snapshot()).items).toContainEqual(entry);
  expect((await f.api('work/progress')).targets).toContainEqual(entry);
  expect(workLatestDelivery(await f.get(item))).toBeUndefined();
  const early = await f.request('work/items/' + item.id + '/acceptance', {
    resultId: original.id,
    expectedVersion: 1,
  });
  expect(early.status).toBe(409);

  const submit = (answers: string[]) =>
    f.request('work/blockers', { id, action: 'retry', answers });
  for (const invalid of [['PDF'], ['PDF', ' '], ['PDF', 'Simple', 'Rich']]) {
    expect((await submit(invalid)).status).toBe(400);
  }
  expect(f.tasks).toHaveLength(1);
  const answers = ['PDF\nHTML', 'Rich'];
  const responses = await Promise.all([submit(answers), submit(answers)]);
  expect(responses.map((row) => row.status).sort()).toEqual([200, 409]);
  expect(f.tasks).toHaveLength(2);
  const resumed = f.tasks[1];
  expect(resumed.parentTaskId).toBe(original.id);
  const saved = await f.get(item);
  expect(saved.stage).toBe('in_progress');
  expect(saved.notes).toHaveLength(1);
  const reply = saved.notes[0].text;
  expect(reply).toBe('Which formats?\nPDF\nHTML\n\nWhich style?\nRich');
  const output = saved.runDeliveryDirectories![resumed.id];
  expect(output).toBeTruthy();
  expect(output).not.toBe(saved.runDeliveryDirectories![original.id]);
  expect(resumed.brief).toBe(reply + workOutputDirectoryPrompt(output));
  expect(await f.api('work/blockers')).toEqual([]);
  expect(await f.api('work/attention')).toEqual([]);
  expect((await f.network.snapshot()).items?.[0].inputRequest).toBeUndefined();

  resumed.userMessage = resumed.brief;
  await f.finish('The report is ready.\nWORK_DELIVERED');
  expect((await f.get(item)).stage).toBe('review');
  expect(workLatestDelivery(await f.get(item))).toMatchObject({
    taskId: resumed.id,
    deliveryVersion: 1,
  });
  await f.accept(item);
  await f.reopen().collectResults();
  expect((await f.get(item)).stage).toBe('done');
  expect((await submit(answers)).status).toBe(409);
  expect(f.tasks).toHaveLength(2);
});

it('accepts native choices and expires the old form when the next question arrives', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('导出报告');
  await f.run(item);
  await f.ask('要导出哪种格式？', ['PDF', 'HTML']);
  const [first] = await f.api('work/blockers');
  expect(first.inputRequest).toEqual({
    id: first.id,
    planVersion: '1',
    questions: [{ prompt: '要导出哪种格式？', options: ['PDF', 'HTML'] }],
  });
  const reply = { id: first.id, action: 'retry', answers: ['HTML'] };
  await f.api('work/blockers', reply);
  expect(withoutWorkOutputDirectory(f.tasks[1].brief!)).toBe('HTML');
  await f.ask('请选择版式：', ['单栏', '双栏']);
  await f.reopen().collectResults();
  const [second] = await f.api('work/blockers');
  expect(second.id).not.toBe(first.id);
  expect(second.inputRequest).toEqual({
    id: second.id,
    planVersion: '1',
    questions: [{ prompt: '请选择版式：', options: ['单栏', '双栏'] }],
  });
  expect((await f.request('work/blockers', reply)).status).toBe(409);
  expect(f.tasks).toHaveLength(2);
  expect(workLatestDelivery(await f.get(item))).toBeUndefined();
  await f.api('work/blockers', { id: second.id, action: 'retry', answers: ['双栏'] });
  expect(f.tasks[2].parentTaskId).toBe(f.tasks[1].id);
  expect(withoutWorkOutputDirectory(f.tasks[2].brief!)).toBe('双栏');
  await f.finish('已生成双栏 HTML 报告。\nWORK_DELIVERED');
  expect(workLatestDelivery(await f.get(item))?.deliveryVersion).toBe(1);
});

it('resumes a free-text tool prompt with the exact answer and uses the completed status', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('Export a report');
  await f.run(item);
  await f.ask('What should I name the report?');
  const [{ id, inputRequest }] = await f.api('work/blockers');
  expect(inputRequest.questions).toEqual([
    { prompt: 'What should I name the report?', options: [] },
  ]);
  await f.api('work/blockers', { id, action: 'retry', answers: ['Sales'] });
  const resumed = f.tasks[1];
  resumed.userMessage = resumed.brief;
  expect(withoutWorkOutputDirectory(resumed.brief!)).toBe('Sales');
  await f.finish('I will use the name Sales.');
  expect(workLatestDelivery(await f.get(item))?.taskId).toBe(resumed.id);
  expect((await f.get(item)).stage).toBe('review');
  await f.accept(item);
});

it('compares a second Pi question with its own turn after reopening', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('开幕简报', { specification: '南馆' });
  await f.run(item);
  await f.finish('初稿');
  await f.api('subagent/tasks/' + f.tasks[0].id + '/messages', { message: '核实日期' });
  await f.ask('日期？');
  const [first] = await f.api('work/blockers');
  await f.api('work/items/' + item.id, { expectedVersion: 1, specification: '北馆' }, 'PATCH');
  await f.reopen().collectResults();
  await f.api('work/blockers', { id: first.id, action: 'retry', answers: ['周五'] });
  expect(f.tasks[2].parentTaskId).toBe(f.tasks[1].id);
  expect(withoutWorkOutputDirectory(f.tasks[2].brief!)).toContain('北馆');
  await f.ask('几点？');
  const [next] = await f.api('work/blockers');
  await f.api('work/blockers', { id: next.id, action: 'retry', answers: ['九点'] });
  expect(f.tasks[3].parentTaskId).toBe(f.tasks[2].id);
  expect(withoutWorkOutputDirectory(f.tasks[3].brief!)).toBe('九点');
});

it('fits the revised plan, every saved answer and output hint atomically into 16000 UTF-8 bytes', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('开幕简报', { specification: '南馆' });
  await f.run(item);
  await f.finish('初稿');
  const base = 'work/items/' + item.id;
  const questions = base + '/questions';
  const date = await f.api(questions, { prompt: '日期？', blocking: true });
  const time = await f.api(questions, { prompt: '时间？', blocking: true });
  await f.api(questions, { id: date.id, action: 'answer', answer: '周五' });
  await f.api(questions, { id: time.id, action: 'answer', answer: '九点📎' });
  await f.api(base, { expectedVersion: 1, specification: '北馆' }, 'PATCH');
  const send = (message: string) => f.request('subagent/tasks/' + f.tasks[0].id + '/messages', {
    question_id: date.id, message,
  });
  const message = 'x'.repeat(16_000);
  const over = await send(message);
  expect(over.status).toBe(400);
  const excess = Number(/至少缩短 (\d+) 个 UTF-8 字节/.exec(await over.text())?.[1]);
  const exact = message.slice(excess);
  const oneOver = await send(exact + 'x');
  expect(oneOver.status).toBe(400);
  expect(await oneOver.text()).toContain('至少缩短 1 个 UTF-8 字节');
  expect(f.tasks).toHaveLength(1);
  expect((await send(exact)).status).toBe(201);
  const brief = f.tasks[1].brief!;
  expect(Buffer.byteLength(brief)).toBe(16_000);
  expect(brief.startsWith('日期？\n周五\n\n时间？\n九点📎\n\n' + exact + '\n\n')).toBe(true);
  expect(withoutWorkOutputDirectory(brief)).toContain('北馆');
  expect(brief.endsWith(workOutputDirectoryPrompt((await f.get(item)).activeRun!.deliveryDirectory!))).toBe(true);
  expect((await send(exact)).status).toBe(409);
  expect(f.tasks).toHaveLength(2);
});

it('never reopens a question already answered inside the agent session', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('Export a report');
  await f.run(item);
  const input = JSON.stringify({ question: 'Which format?', options: ['PDF', 'HTML'] });
  await f.finish([
    { kind: 'tool', callId: 'ask', name: 'ask_question', input },
    { kind: 'tool-result', callId: 'ask', failed: false, output: 'HTML' },
    { kind: 'message', output: 'Exported to HTML.\nWORK_DELIVERED' },
  ]);
  expect((await f.get(item)).stage).toBe('review');
  expect(await f.api('work/blockers')).toEqual([]);
});

it.each([
  'Which format?\n- PDF\n- HTML\nWORK_PROGRESS',
  'Which format?\nA. PDF\nB. HTML\nWORK_NEEDS_INPUT',
  '请选择版式：\n1. 单栏\n2. 双栏',
  '为什么出错？\n- 缺少依赖\n- 配置无效',
  '请选择版式：\n1. 单栏\n2. 双栏\nWORK_DELIVERED',
])('keeps a report out of the question queue: %s', async (text) => {
  const f = await createDeliveryFixture();
  const item = await f.make('整理调查结果');
  await f.run(item);
  await f.finish(text);
  expect((await f.get(item)).stage).toBe('review');
  expect(await f.api('work/blockers')).toEqual([]);
  expect((await f.network.snapshot()).items?.[0].inputRequest).toBeUndefined();
});

it('replays only the original Pi request when a refused operation is explicitly retried', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('Rebuild the report');
  await f.run(item);
  await f.finish([
    { kind: 'started', input: item.title + '\n' + workInputReceipt },
    { kind: 'tool-result', failed: true, denied: true },
  ]);
  const [blocker] = await f.api('work/blockers');
  await f.api('work/blockers', { id: blocker.id, action: 'retry' });
  expect(withoutWorkOutputDirectory(f.tasks[1].brief!)).toBe(item.title);
  expect(f.tasks[1].parentTaskId).toBe(f.tasks[0].id);
});

it('never treats choices in a denial as a question', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('Export a report');
  await f.run(item);
  const output = 'Which format?\n- PDF\n- HTML';
  await f.finish([
    { kind: 'tool', callId: 'write', name: 'Write', input: '{"path":"report.txt"}' },
    {
      kind: 'tool-result',
      callId: 'write',
      failed: true,
      denied: true,
      output: 'Permission denied',
    },
    { kind: 'message', output },
  ]);
  const saved = await f.get(item);
  expect(saved.executions?.at(-1)).toMatchObject({ noOutput: true });
  expect(workLatestDelivery(saved)).toBeUndefined();
  const [blocker] = await f.api('work/blockers');
  expect(blocker.inputRequest).toBeUndefined();
  const invalid = await f.request('work/blockers', {
    id: blocker.id,
    action: 'retry',
    answers: ['HTML'],
  });
  expect(invalid.status).toBe(409);
  expect(f.tasks).toHaveLength(1);
});

function delegate(
  f: Awaited<ReturnType<typeof createDeliveryFixture>>,
  itemId: string,
  id: string,
  source?: 'desktop',
) {
  return f.network.handle(
    new Request('beings://desktop/api/work/items/' + itemId + '/questions', {
      method: 'POST',
      headers: { 'X-Being-Endpoint': 'fixture', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'delegate', id }),
    }),
    source,
  );
}

it('only grants the owning Being conversation a single numbered response to the complete choice form', async () => {
  const f = await createDeliveryFixture();
  f.network.sceneIds = () => [f.scene, 'other'];
  const item = await f.make('Export @work [details](beings://work/other)');
  const unrelated = await f.make('Other');
  await f.run(item);
  const input = JSON.stringify({
    questions: [
      {
        question: 'Which formats? @example\n```',
        multiSelect: true,
        options: [{ label: 'PDF', description: 'Printable' }, { label: 'HTML' }],
      },
      { question: 'Which style?', options: [{ label: 'Simple' }, { label: 'Rich' }] },
    ],
  });
  await f.finish([
    { kind: 'tool', name: 'AskUserQuestion', callId: 'ask', input },
    { kind: 'tool-result', callId: 'ask', failed: true, output: 'Interactive mode unavailable' },
  ]);
  const [blocker] = await f.api('work/blockers');
  const route = 'work/items/' + item.id + '/questions';
  expect((await delegate(f, item.id, blocker.id)).status).toBe(403);
  expect((await f.request(route, { action: 'delegate', id: blocker.id })).status).toBe(403);
  const grant = async () => (await delegate(f, item.id, blocker.id, 'desktop')).json();
  const { sceneId, text, guide } = await grant();
  expect(sceneId).toBe(f.scene);
  expect(text).toContain('Export');
  expect(text).toContain('2');
  expect(text).not.toContain('beings://');
  expect(text).not.toMatch(/@|delegate_|portal_work|\[|\n/);
  expect(guide).toContain(item.id);
  expect(guide).toContain('task.answer');
  expect(guide).not.toContain('@');
  expect(guide.split('\n')).toHaveLength(5);
  expect(JSON.parse(guide.split('\n')[2])).toMatchObject({
    title: item.title,
    questions: [
      {
        prompt: JSON.parse(input).questions[0].question,
        multiSelect: true,
        options: [
          { number: 1, label: 'PDF', description: 'Printable' },
          { number: 2, label: 'HTML' },
        ],
      },
      {
        prompt: 'Which style?',
        options: [
          { number: 1, label: 'Simple' },
          { number: 2, label: 'Rich' },
        ],
      },
    ],
  });
  const id = guide.match(/delegate_[0-9a-f-]{36}/)[0];
  expect((await grant()).guide).toContain(id);
  const answer = { id, action: 'answer', answer: '2,1\n2' };
  for (const invalid of ['1', '1,1\n1', '3\n2', '2\n1,2', 'PDF\nRich', '1\n0']) {
    expect((await f.request(route, { ...answer, answer: invalid })).status).toBe(400);
  }
  expect((await f.request('work/items/' + unrelated.id + '/questions', answer)).status).toBe(409);
  expect((await f.request(route, { id, action: 'defer' })).status).toBe(409);
  const args = { item_id: item.id, ...answer };
  await expect(
    f.network.context('answer', undefined, undefined, { ...args, scene_id: f.scene }),
  ).rejects.toThrow();
  const capability = workCapability((...args) => f.network.context(...args));
  const call = capability.prepare({ operation: 'task.answer', input: args });
  if ('help' in call) throw new Error(call.help);
  expect(call.effect).toBe('execute');
  expect(capability.prepare({ command: 'answer ' + JSON.stringify(args) })).toMatchObject({
    effect: 'execute',
  });
  const send = (sceneId: string) =>
    call.execute({
      endpoint: 'fixture',
      sceneId,
      caller: 'heart',
      generation: 1,
      fullAccess: false,
      signal: new AbortController().signal,
    });
  await expect(send('other')).rejects.toThrow();
  expect(f.tasks).toHaveLength(1);
  const replies = await Promise.allSettled([send(f.scene), send(f.scene)]);
  expect(replies.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(replies).toContainEqual({
    status: 'fulfilled',
    value: JSON.stringify({ status: 'answered' }),
  });
  expect(f.tasks).toHaveLength(2);
  expect(f.tasks[1].parentTaskId).toBe(f.tasks[0].id);
  expect(f.tasks[1].brief).toContain('HTML\nPDF');
  expect(f.tasks[1].brief).toContain('Rich');
  expect((await f.get(item)).notes).toHaveLength(1);
  expect(JSON.stringify(await f.get(item))).not.toContain(id);
  await expect(send(f.scene)).rejects.toThrow();
  expect(f.tasks).toHaveLength(2);
});

it('drops choice grants on restart or manual answer and excludes free text and ordinary questions', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('Export');
  const route = 'work/items/' + item.id + '/questions';
  const question = await f.api(route, { prompt: 'Which format?', options: ['PDF', 'HTML'] });
  expect((await delegate(f, item.id, question.id, 'desktop')).status).toBe(409);
  await f.api(route, { id: question.id, action: 'answer', answer: 'HTML' });
  await f.run(item);
  await f.ask('Which format?', ['PDF', 'HTML']);
  const [first] = await f.api('work/blockers');
  const grantId = async () =>
    (await (await delegate(f, item.id, first.id, 'desktop')).json()).guide.match(
      /delegate_[0-9a-f-]{36}/,
    )[0];
  const submit = (id: string) => f.request(route, { id, action: 'answer', answer: '1' });
  const old = await grantId();
  await f.reopen().collectResults();
  expect((await submit(old)).status).toBe(409);
  const next = await grantId();
  expect(next).not.toBe(old);
  await f.api('work/blockers', { id: first.id, action: 'retry', answers: ['HTML'] });
  expect((await submit(next)).status).toBe(409);
  await f.ask('What file name should I use?');
  const [free] = await f.api('work/blockers');
  expect((await delegate(f, item.id, free.id, 'desktop')).status).toBe(409);
  expect(f.tasks).toHaveLength(2);
});
