import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { CodexAdapter } from '../../desktop/main/agent-bridge/codex';
import { JsonRpcProcess } from '../../desktop/main/agent-bridge/json-rpc';
import { AgentBridge } from '../../desktop/main/agent-bridge/registry';
import { WorkModel } from '../../desktop/renderer/work/models/work';
import { readStep } from '../../desktop/renderer/work/plan/graph';
import {
  withoutWorkOutputDirectory,
  workOutputDirectoryPrompt,
} from '../../desktop/shared/work/prompts';
import { createDeliveryFixture } from './delivery-fixture';

const question = '正式稿日期定在哪天？';
const options = ['周四', '周五'];
const south = '正式稿，场馆=南馆，时间=09:00。仅内部核对。必须交付 notice.txt。';
const north = south.replace('南馆', '北馆');
const extra = south.replace('notice.txt', 'notice.txt 和 detail.csv');

// Keep the real adapter, writer acquisition, predecessor check and turn collection.
// Only the app-server process and its journal live in memory.
function codexServer(f: Awaited<ReturnType<typeof createDeliveryFixture>>) {
  const adapter = new CodexAdapter([process.execPath]);
  adapter.permissionMode = () => 'full-access';
  const bridge = new AgentBridge([adapter]);
  f.network.bridge = bridge;
  onTestFinished(() => {
    bridge.close();
    vi.restoreAllMocks();
  });
  type Turn = {
    id: string;
    status: string;
    items: object[];
    startedAt: number;
    completedAt?: number;
  };
  const threads: {
    id: string;
    cwd: string;
    updatedAt: number;
    status: { type: string };
    turns: Turn[];
  }[] = [];
  const starts: { threadId: string; input: { type: string; text: string }[] }[] = [];
  let rpc!: JsonRpcProcess;
  vi.spyOn(JsonRpcProcess.prototype, 'start').mockImplementation(function (this: JsonRpcProcess) {
    rpc = this;
  });
  vi.spyOn(JsonRpcProcess.prototype, 'openSocket').mockRejectedValue(Error('offline'));
  vi.spyOn(JsonRpcProcess.prototype, 'request').mockImplementation(async (method, params) => {
    const input = params as (typeof starts)[number] & { limit?: number };
    if (method === 'project/list')
      return { data: [{ id: 'project', name: 'project', roots: [{ path: f.project }] }] };
    if (method === 'thread/list') return { data: threads };
    if (method === 'thread/start')
      threads.push({
        id: 'thread' + (threads.length + 1),
        cwd: f.project,
        updatedAt: 1,
        status: { type: 'active' },
        turns: [],
      });
    const thread =
      method === 'thread/start'
        ? threads.at(-1)!
        : threads.find((row) => row.id === input?.threadId)!;
    if (method === 'thread/start' || method === 'thread/resume')
      return { thread, approvalPolicy: 'never', sandbox: { type: 'dangerFullAccess' } };
    if (method === 'thread/read') return { thread };
    if (method === 'thread/turns/list')
      return { data: input.limit === 1 ? thread.turns.slice(-1) : thread.turns };
    if (method === 'turn/start') {
      starts.push(input);
      const turn = {
        id: 'turn' + (thread.turns.length + 1),
        status: 'inProgress',
        startedAt: Math.floor(Date.now() / 1000),
        items: [{ id: 'request', type: 'userMessage', content: input.input }],
      };
      thread.turns.push(turn);
      return { turn };
    }
    return {};
  });
  async function finish(id: string, text?: string) {
    const thread = threads.find((row) => 'agent_codex_' + row.id === id)!;
    const turn = thread.turns.at(-1)!;
    turn.status = 'completed';
    thread.status.type = 'idle';
    thread.updatedAt = turn.completedAt = turn.startedAt;
    turn.items.push({
      type: 'agentMessage',
      id: 'result',
      text: text ?? question,
      ...(!text && { delivery: 'async', questions: [{ title: question, options }] }),
    });
    rpc.notification('turn/completed', { threadId: thread.id, turn });
    await f.network.collectResults();
  }
  return { starts, finish };
}

async function waiting(executor: string, alternateFirst: boolean) {
  const f = await createDeliveryFixture();
  const native = executor === 'codex' ? codexServer(f) : undefined;
  const title = '开幕简报';
  const main = await f.make(title, {
    executor,
    specification: south,
    acceptanceCriteria: ['核对场馆、日期和时间'],
  });
  const alt = await f.make(title, { executor, specification: '备选稿，场馆=西馆。' });
  for (const item of alternateFirst ? [alt, main] : [main, alt]) await f.run(item);
  const [id] = (await f.get(main)).runIds;
  if (native) await native.finish(id);
  else
    await f.ask(
      question,
      options,
      f.tasks.find((task) => task.id === id)!,
    );
  const [blocker] = await f.api('work/blockers');
  expect(blocker).toMatchObject({ itemId: main.id, taskId: id, needsInput: true });
  const save = (fields: object) =>
    f.api('work/items/' + main.id, { expectedVersion: 1, ...fields }, 'PATCH');
  const submit = () =>
    f.request('work/blockers', { id: blocker.id, action: 'retry', answers: ['周五'] });
  const received = () =>
    native
      ? native.starts.map((s) => ({ target: 'agent_codex_' + s.threadId, text: s.input[0].text }))
      : f.tasks.map((t) => ({ target: t.parentTaskId ?? t.id, text: t.brief! }));
  return { f, native, id, main, alt, blocker, save, submit, received };
}

it.each(['progress', 'attention', 'blockers'])(
  'uses the version shown in %s independently of the last Work snapshot',
  async (view) => {
    const { f, main, save, received } = await waiting('internal', false);
    const goal = await f.api('work/goals', { title: '开幕活动' });
    await f.api('subagent/projects/' + main.projectId, { goalId: goal.id }, 'PATCH');
    const work = new WorkModel();
    work.configure('fixture');
    if (view === 'progress') work.snapshot = await f.network.snapshot();
    const read = async () => {
      const response = await f.api('work/' + view);
      const rows = view === 'progress' ? response.targets : response;
      return rows.find((row: { inputRequest?: unknown }) => row.inputRequest).inputRequest;
    };
    const attempts: [string | null, number][] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const request = new Request(url, init);
      const response = await f.network.handle(request);
      if (init.method === 'POST')
        attempts.push([request.headers.get('X-Work-Plan-Version'), response.status]);
      return response;
    });
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    let shown = await read();
    const id = shown.id;
    await save({ specification: north });
    const answer = () =>
      work.answerInput(shown, ['周五'], async () => {
        shown = await read();
      });
    await expect(answer()).rejects.toThrow('目标或任务要求已更新');
    expect(received()).toHaveLength(2);
    expect(shown.id).toBe(id);
    await answer();
    expect(attempts).toEqual([
      [`1:${goal.id}:1`, 409],
      [`2:${goal.id}:1`, 200],
    ]);
    expect(received()).toHaveLength(3);
    expect(received()[2].text).toContain(north);
  },
);

async function waitingReviewer() {
  const f = await createDeliveryFixture();
  const item = await f.make('人工确认报告', { specification: '南馆' });
  const handoff = {
    executor: 'internal',
    instruction: '只读复核报告',
    requireHumanAcceptance: true,
  };
  await f.api('work/items/plan', {
    targetId: item.id,
    expectedUpdatedAt: item.updatedAt,
    projectId: item.projectId,
    scene_id: f.scene,
    steps: [{ ...readStep(item), role: '文案撰写人', handoff }],
  });
  await f.run(item);
  await f.finish('报告正文');
  await f.ask('审核范围？', ['全文', '摘要']);
  const [worker, reviewer] = f.tasks;
  const [blocker] = await f.api('work/blockers');
  expect(worker.brief).toContain('文案撰写人');
  expect(reviewer.brief).not.toContain('文案撰写人');
  const edit = () =>
    f.api('work/items/' + item.id, { expectedVersion: 2, specification: '改写为北馆' }, 'PATCH');
  const replaceRule = () =>
    f.api('work/items/' + item.id + '/automation', {
      scene_id: f.scene,
      handoff: { ...handoff, instruction: '只读复核并列出依据' },
    });
  const answer = () =>
    f.api('work/blockers', { id: blocker.id, action: 'retry', answers: ['全文'] });
  return { f, item, worker, reviewer, edit, replaceRule, answer };
}

it('starts an already queued review once with the latest plan after restart', async () => {
  const { f, item, worker, edit, replaceRule, answer } = await waitingReviewer();
  await replaceRule();
  await answer();
  expect(f.tasks[2].brief).toBe('全文');
  f.portal.atCapacity = true;
  await f.finish('WORK_REVIEW_PASS ' + worker.id);
  expect((await f.get(item)).launches?.at(-1)?.status).toBe('queued');
  await edit();
  f.portal.atCapacity = false;
  await f.reopen().collectResults();
  await f.network.collectResults();
  expect(f.tasks).toHaveLength(4);
  expect(f.tasks[3].brief).toContain('只读复核并列出依据');
  expect(f.tasks[3].brief).toContain('改写为北馆');
  expect((await f.get(item)).runPlans?.[f.tasks[3].id]).toBe(3);
});

it.each([
  ['answer', false],
  ['answer', true],
  ['message', true],
] as const)('keeps the reviewer role on %s (handoff replaced: %s)', async (via, replace) => {
  const { f, item, worker, reviewer, edit, replaceRule, answer } = await waitingReviewer();
  await edit();
  if (replace) await replaceRule();
  if (via === 'message')
    await f.api('subagent/tasks/' + reviewer.id + '/messages', { message: '全文' });
  else await answer();
  const resumed = f.tasks[2];
  expect(resumed.parentTaskId).toBe(reviewer.id);
  expect(resumed.brief).toContain('全文');
  expect(resumed.brief).toContain('改写为北馆');
  expect(resumed.brief).toContain('v3');
  expect(resumed.brief).not.toContain('文案撰写人');
  expect(resumed.brief).toContain('仅作为审核标准');
  expect(withoutWorkOutputDirectory(resumed.brief!)).toBe(resumed.brief);
  await f.finish('WORK_REVIEW_PASS ' + worker.id);
  const saved = await f.get(item);
  expect(saved.executions?.filter((row) => row.deliveryVersion).map((row) => row.taskId)).toEqual([
    worker.id,
  ]);
  expect(f.tasks).toHaveLength(3);
  expect(saved.stage).toBe('review');
  if (replace) {
    expect(saved.handoff?.status).toBe('armed');
    await f.api('subagent/tasks/' + worker.id + '/messages', { message: '按新版修改' });
    expect(f.tasks[3].brief).toContain('文案撰写人');
    expect(f.tasks[3].brief).toContain('改写为北馆');
    await f.finish('北馆报告正文');
    expect(f.tasks).toHaveLength(5);
    expect(f.tasks[4].brief).toContain('只读复核并列出依据');
    await f.finish('WORK_REVIEW_PASS ' + f.tasks[3].id);
    await f.api('subagent/tasks/' + resumed.id + '/messages', { message: '列出当时的依据' });
    expect(f.tasks[5].brief).toBe('列出当时的依据');
    await f.finish('审核依据');
    expect(f.tasks).toHaveLength(6);
    expect((await f.get(item)).handoff?.runId).toBe(f.tasks[4].id);
  }
});

it('uses the submitted version before the initial Pi result is collected', async () => {
  const f = await createDeliveryFixture();
  const item = await f.make('简报');
  await f.api('work/items/' + item.id, { expectedVersion: 1, description: '北馆' }, 'PATCH');
  const { task_id } = await f.run(item);
  expect(f.tasks[0].brief).toContain('北馆');
  Object.assign(f.tasks[0], { status: 'done', endedAt: Date.now() });
  await f.api('subagent/tasks/' + task_id + '/messages', { message: '补上日期' });
  expect(withoutWorkOutputDirectory(f.tasks[1].brief!)).toBe('补上日期');
});

for (const executor of ['internal', 'codex']) {
  it(
    executor + ' sends only the latest revision on ordinary follow-up, once per change',
    async () => {
      const f = await createDeliveryFixture();
      const native = executor === 'codex' ? codexServer(f) : undefined;
      const item = await f.make('活动简报', { executor, specification: '南馆' });
      const { task_id: root } = await f.run(item);
      const finish = async () => (native ? native.finish(root, '已完成') : f.finish('已完成'));
      const latest = () => (native ? root : f.tasks.at(-1)!.id);
      const message = () =>
        withoutWorkOutputDirectory(
          native ? native.starts.at(-1)!.input[0].text : f.tasks.at(-1)!.brief!,
        );
      const send = (text: string) =>
        f.api('subagent/tasks/' + latest() + '/messages', { message: text });
      const edit = (expectedVersion: number, fields: object) =>
        f.api('work/items/' + item.id, { expectedVersion, ...fields }, 'PATCH');
      await finish();
      await edit(1, { specification: '西馆' });
      await edit(2, {
        title: '新版活动简报',
        description: '供志愿者使用',
        goal: '确定开幕安排',
        specification: '北馆',
        acceptanceCriteria: ['含时间', '附路线图'],
      });
      await send('请核实日期');
      const revised = message();
      expect(revised.startsWith('请核实日期\n\n')).toBe(true);
      for (const value of [
        'v3',
        '新版活动简报',
        '供志愿者使用',
        '确定开幕安排',
        '北馆',
        '含时间',
        '附路线图',
      ])
        expect(revised).toContain(value);
      expect(revised).not.toMatch(/南馆|西馆/);
      if (native) await native.finish(root);
      else await f.ask(question, options);
      const [blocker] = await f.api('work/blockers');
      await f.api('work/blockers', { id: blocker.id, action: 'retry', answers: ['周五'] });
      expect(message()).toBe('周五');
      await finish();
      await send('检查一下');
      expect(message()).toBe('检查一下');
      await finish();
      await edit(3, { specification: '东馆' });
      await send('再次核对');
      expect(message()).toContain('v4');
      expect(message()).toContain('东馆');
      expect(message()).not.toContain('北馆');
      await finish();
      expect((await f.get(item)).executions?.map((row) => row.planVersion)).toEqual([
        1, 3, 3, 3, 4,
      ]);
      expect(native?.starts ?? f.tasks).toHaveLength(5);
    },
  );

  for (const alternateFirst of [false, true]) {
    it.each([
      ['venue', north],
      ['file', extra],
      ['unchanged', south],
    ])(
      executor +
        ' answers the original question once (' +
        (alternateFirst ? 'alternate first' : 'main first') +
        ', %s)',
      async (_, specification) => {
        const { f, native, id, main, alt, save, submit, received } = await waiting(
          executor,
          alternateFirst,
        );
        const other = await f.get(alt);
        const version = specification === south ? 1 : 2;
        if (version === 2) await save({ specification });
        const before = await f.get(main);
        expect(before.planHistory?.at(-1)).toMatchObject({ version, specification });
        expect(before.executions).toMatchObject([{ planVersion: 1, needsInput: true }]);
        const launches = received();
        expect(launches[alternateFirst ? 1 : 0]).toMatchObject({
          target: id,
          text: expect.stringContaining(south),
        });
        expect(launches[alternateFirst ? 0 : 1]).toMatchObject({
          target: other.runIds[0],
          text: expect.stringContaining('西馆'),
        });
        const replies = await Promise.all([submit(), submit()]);
        expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
        expect((await submit()).status).toBe(409);
        expect(received()).toHaveLength(3);
        const { target, text } = received()[2];
        expect(target).toBe(id);
        const active = await f.get(main);
        const directory = active.activeRun!.deliveryDirectory!;
        expect(directory).not.toBe(before.executions![0].deliveryDirectory);
        expect(text.endsWith(workOutputDirectoryPrompt(directory))).toBe(true);
        expect(active.notes.map((n) => n.text)).toEqual(['周五']);
        expect(await f.get(alt)).toEqual(other);
        const message = withoutWorkOutputDirectory(text);
        expect(message.match(/周五/g)).toHaveLength(1);
        expect(message).not.toContain('西馆');
        const files = ['notice.txt'];
        if (message.includes('detail.csv')) files.push('detail.csv');
        const links = [];
        for (const name of files) {
          const source = path.join(directory, name);
          await writeFile(source, (message.includes('北馆') ? '北馆' : '南馆') + '周五');
          links.push('[' + name + '](<' + source + '>)');
        }
        if (native) await native.finish(id, links.join('\n'));
        else await f.finish(links.join('\n'));
        const result = await f.get(main);
        expect(result.executions?.map((r) => r.planVersion)).toEqual([1, version]);
        if (version === 1) expect(message).toBe('周五');
        else {
          expect(message).toContain(specification);
          expect(message).toContain('v2');
          expect(message).toContain('核对场馆、日期和时间');
          if (specification === north) expect(message).not.toContain('南馆');
        }
        expect(result.stage).toBe('review');
        const archived = result.executions![1].files!;
        expect(archived.map((file) => file.name).sort()).toEqual(files.sort());
        expect(await readFile(archived[0].path, 'utf8')).toBe(
          specification === north ? '北馆周五' : '南馆周五',
        );
        await f.accept(main);
        expect((await f.get(main)).acceptedPlanVersion).toBe(version);
        expect(await f.get(alt)).toEqual(other);
        expect(received()).toHaveLength(3);
      },
    );
  }

  it(
    executor + ' rejects a stale view and sends the refreshed plan with the same answer',
    async () => {
      const { f, blocker, save, received } = await waiting(executor, false);
      const work = new WorkModel();
      work.configure('fixture');
      work.snapshot = await f.network.snapshot();
      const responses: number[] = [];
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        const response = await f.network.handle(new Request(url, init));
        if (init.method === 'POST') responses.push(response.status);
        return response;
      });
      onTestFinished(() => {
        vi.unstubAllGlobals();
      });
      await save({
        title: '新版开幕简报',
        description: '请保持简洁',
        goal: '安排开幕',
        specification: north,
        acceptanceCriteria: ['勿漏日期', '复核场馆'],
      });
      const answer = () => {
        const item = work.snapshot!.items!.find((row) => row.id === blocker.itemId)!;
        return work.answerInput(item.inputRequest!, ['周五'], () =>
          work.refresh({ changed: true }),
        );
      };
      await expect(answer()).rejects.toThrow('目标或任务要求已更新');
      expect(responses).toEqual([409]);
      expect(received()).toHaveLength(2);
      expect(await f.api('work/blockers')).toEqual([
        { ...blocker, inputRequest: { ...blocker.inputRequest, planVersion: '2' } },
      ]);
      await answer();
      expect(responses).toEqual([409, 200]);
      expect(received()).toHaveLength(3);
      for (const field of [
        '新版开幕简报',
        '请保持简洁',
        '安排开幕',
        north,
        '勿漏日期',
        '复核场馆',
        '周五',
      ])
        expect(received()[2].text).toContain(field);
    },
  );

  it(
    executor + ' refuses an oversized saved plan without starting or losing the question',
    async () => {
      const { f, main, blocker, save, received, submit } = await waiting(executor, false);
      await save({ description: '中'.repeat(5000), specification: 'x'.repeat(1500) });
      const directory = (await f.get(main)).deliveryDirectory!;
      const previous = await readdir(directory);
      const over = await submit();
      expect(over.status).toBe(400);
      expect(await over.text()).toContain('16000');
      expect(received()).toHaveLength(2);
      expect(await readdir(directory)).toEqual(previous);
      expect(await f.api('work/blockers')).toEqual([
        { ...blocker, inputRequest: { ...blocker.inputRequest, planVersion: '2' } },
      ]);
      expect(await f.get(main)).toMatchObject({
        stage: 'blocked',
        notes: [],
        executions: [{ planVersion: 1 }],
      });
    },
  );

  it(executor + ' still rejects a real missing file from an updated plan', async () => {
    const { f, native, id, main, save, submit } = await waiting(executor, true);
    await save({ specification: extra });
    expect((await submit()).status).toBe(200);
    const source = path.join((await f.get(main)).activeRun!.deliveryDirectory!, 'notice.txt');
    await writeFile(source, '南馆周五');
    const link = '[notice](<' + source + '>)';
    if (native) await native.finish(id, link);
    else await f.finish(link);
    const result = await f.get(main);
    expect(result.stage).toBe('delivery_failed');
    expect(result.executions?.at(-1)).toMatchObject({
      planVersion: 2,
      deliveryError: expect.stringContaining('detail.csv'),
    });
  });
}
