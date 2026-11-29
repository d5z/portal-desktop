import { afterEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkNetwork } from '../desktop/main/portal/work-network';
import type { SceneTask } from '../desktop/shared/types';
import { checkableEvidence, type WorkItemFields } from '../desktop/shared/work';

// S1: `@work end` and `POST /api/work/items/:id/end`. Whoever has a task says where it goes when the turn ends:
// done, waiting, ask or putback. The checks and the record are one write, and the write appends a `turn_ended` event.

const endpoint = 'fixture-being';
const roots: string[] = [];
const closers: (() => void)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) close();
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

const sha = '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';
const fields: WorkItemFields = { title: '做活动报名页', description: '', projectId: '', executor: 'internal', priority: 'none', labels: [], dueDate: '', parentId: '', workdirPolicy: 'isolated' };
const options = [{ id: 'resend', label: '换一家发信服务', consequence: '今天能发，要多付一份月费' }, { id: 'wait', label: '等现在这家修好', consequence: '不花钱，可能拖到下周' }];
type Reply = { status: number; body: any };
type Row = { id: string; seq: number; type: string; [key: string]: unknown };

/** A person on the desktop routes, a Being on the same routes and on its command channel, and an executor whose runs the test ends. */
async function service() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-end-'));
  roots.push(root);
  const runs: SceneTask[] = [];
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, pid: 7, endpoint }), async (url, init) => {
    if (String(url).endsWith('/api/subagent/results')) return Response.json({ delivered: true });
    const body = JSON.parse(String(init?.body));
    const id = `sub_run${runs.length + 1}`;
    runs.push({ id, sceneId: body.scene_id, workdir: body.workdir, status: 'running', createdAt: Date.now() });
    return Response.json({ task_id: id });
  });
  network.readTasks = async () => ({ endpoint, tasks: runs, subagentReady: true });
  network.readDetails = async (_endpoint, ids) => ids.map(taskId => ({ taskId, steps: [{ kind: 'message' as const, at: Date.now(), output: '做完了。' }] }));
  network.sceneIds = () => ['scene'];
  closers.push(() => network.bridge?.close());
  await writeFile(path.join(root, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
  await writeFile(path.join(root, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture', events: true }));
  const send = async (route: string, method: string, body: unknown, asBeing: boolean): Promise<Reply> => {
    const response = await network.handle(new Request(`beings://desktop/api/work/${route}`, {
      method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json', ...(asBeing ? { 'X-Work-Actor': 'being', 'X-Work-Scene': 'scene' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  const person = (route: string, method = 'GET', body?: unknown) => send(route, method, body, false);
  const being = (route: string, method = 'GET', body?: unknown) => send(route, method, body, true);
  /** The Being's command channel: `@work <verb> {json}`, answered as text. */
  const command = async (verb: string, input: object) => JSON.parse(await network.context(`${verb} ${JSON.stringify(input)}`, undefined, 'scene'));
  /** A task with these checks. `owner` is who has it: the Being by default. */
  const task = async (checks: string[] = ['手机上能填完表单', '提交后能收到确认邮件'], owner: object | null = { kind: 'being', id: 't_judy', display: 'Judy', reason: '报名页归我跟' }) => {
    const id: string = (await person('items', 'POST', fields)).body.id;
    const criteria: string[] = [];
    for (const text of checks) criteria.push((await person(`items/${id}/criteria`, 'POST', { text })).body.data.criterion.id);
    if (owner) expect((await person(`items/${id}/owner`, 'POST', owner)).status).toBe(200);
    return { id, criteria };
  };
  const deliver = async (id: string) => expect((await being(`items/${id}/deliveries`, 'POST', { summary: '报名页做好了，表单四个字段' })).status).toBe(201);
  /** The Being judges one check. Its own judgement is `verified`; what makes it count is the evidence. */
  const judge = async (id: string, criterionId: string, result = 'pass', evidence = `npx vitest run tests/signup.test.ts，exit 0`, source = 'verified') => {
    const reply = await being(`items/${id}/verdicts`, 'POST', { criterionId, result, evidence, source });
    expect(reply.status).toBe(201);
    return reply.body.data.verdict.id as string;
  };
  const end = (id: string, body: object, by = being) => by(`items/${id}/end`, 'POST', body);
  const read = async (id: string) => (await person(`items/${id}`)).body;
  const events = async (id: string) => (await person(`events?workId=${id}&limit=500`)).body.data.events as Row[];
  const start = async (id: string) => (await being(`items/${id}/runs`, 'POST', { scene_id: 'scene' })).body.task_id as string;
  const finish = async (status: SceneTask['status'] = 'done') => { Object.assign(runs.at(-1)!, { status, endedAt: Date.now() }); await network.collectResults(); };
  return { network, person, being, command, task, deliver, judge, end, read, events, start, finish };
}
const refused = (status: number, code: string, ...parts: string[]) => ({ status, body: { ok: false, error: { code, message: parts.length === 1 ? expect.stringContaining(parts[0]) : expect.stringMatching(new RegExp(parts.map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s\\S]*'))) } } });

describe('checkableEvidence', () => {
  it.each([
    ['npx tsc --noEmit，exit 0'],
    ['跑了 node scripts/run-tests.mjs，退出码 0，1786 passed'],
    ['$ curl -sf localhost:4321/health; echo EXIT CODE $? → 0'],
    [`dist/signup.zip sha256 ${sha}`],
    [`out/report.pdf ${sha.toUpperCase()}`],
    ['SHA-256 见 build/manifest.json 第 3 行'],
    ['Portal 回执 job_8f3a21，状态 succeeded'],
    ['执行 run-20261129-07 的结果里有这一条'],
    ['邮件服务商回执 msg_01HZX9'],
    ['发信回执 message id: 4821'],
    ['见 sub_run2 的输出第 40 行'],
  ])('accepts evidence another reader can check again: %s', text => {
    expect(checkableEvidence(text)).toBe(true);
  });
  it.each([
    ['我看过了，没问题'],
    ['逐条对过出处'],
    ['用 375 宽度走完了一遍，四个字段都能填'],
    ['应该可以'],
    ['tests pass'],
    ['跑了一遍 run-tests，都过了'],
    ['the job is done'],
    ['run id 待补'],
    ['flexitime 已调整'],
    [`只有 63 位：${sha.slice(1)}`],
    [`66 位十六进制，不是一个校验和：${sha}ab`],
    [''],
  ])('refuses evidence with nothing to check again: %s', text => {
    expect(checkableEvidence(text)).toBe(false);
  });
});

describe('done', () => {
  it('closes the task when every check has a pass on the latest delivery that can be re-checked, and records what it rests on', async () => {
    const { task, deliver, judge, end, read, events, person } = await service();
    const { id, criteria } = await task();
    await deliver(id);
    // The first pass is the Being's own with a command and its exit code; the second is a person's, which counts as it is.
    const first = await judge(id, criteria[0]);
    const second: string = (await person(`items/${id}/verdicts`, 'POST', { criterionId: criteria[1], result: 'pass', evidence: '我收到确认邮件了', source: 'human_confirmed' })).body.data.verdict.id;
    const before = (await events(id)).length;

    const reply = await end(id, { outcome: 'done', reason: '表单和确认邮件都通了' });
    expect(reply).toMatchObject({ status: 200, body: { ok: true, data: {
      end: { outcome: 'done', handle: null, verdictIds: [first, second] },
      item: { uiState: 'done', label: '已做完', nextActor: 'nobody', stateReason: '已做完', acceptedDeliveryVersion: 1,
        closed: { outcome: 'done', at: expect.any(Number), by: { kind: 'being', id: 't_judy', display: 'Judy' }, reason: '表单和确认邮件都通了' },
        lastEnd: { outcome: 'done', at: expect.any(Number), by: { kind: 'being' }, reason: '表单和确认邮件都通了' } } } } });
    expect(reply.body.data).not.toHaveProperty('decision');
    // One write: the close and the account of it, and the account names the verdicts.
    expect((await events(id)).slice(before)).toMatchObject([
      { type: 'work_completed', actor: { kind: 'being', display: 'Judy' }, source: 'verified', deliveryVersion: 1, title: '任务完成：做活动报名页', detail: '表单和确认邮件都通了' },
      { type: 'turn_ended', actor: { kind: 'being' }, source: 'verified', outcome: 'done', verdictIds: [first, second], title: '交代去向：做完', detail: '表单和确认邮件都通了' },
    ]);
    expect((await read(id)).closed).toEqual(reply.body.data.item.closed);
  });

  it('refuses a task with no checks', async () => {
    const { task, end, read } = await service();
    const { id } = await task([]);
    expect(await end(id, { outcome: 'done' })).toMatchObject(refused(409, 'forbidden_boundary', '没有检查项，不能算做完'));
    expect(await read(id)).not.toHaveProperty('closed');
  });

  it('refuses while any check is not a pass, and names each one with what is wrong with it', async () => {
    const { task, deliver, judge, end, read, events } = await service();
    const { id, criteria } = await task(['表单能填', '邮件能收到', '页面能离线打开', '按钮有文字说明', '加载不超过两秒']);
    // No delivery yet: nothing is judged.
    expect(await end(id, { outcome: 'done' })).toMatchObject(refused(409, 'forbidden_boundary', '第 1 条「表单能填」还没有判定', '第 5 条「加载不超过两秒」还没有判定', '还没有成果'));
    await deliver(id);
    await judge(id, criteria[0]);
    await judge(id, criteria[1], 'return', '提交后 5 分钟没有邮件');
    await judge(id, criteria[2], 'not_run', '手边没有能断网的设备');
    await judge(id, criteria[3], 'undeterminable', '规格没写哪些按钮算');
    await judge(id, criteria[4], 'pending', '明天测');
    const reply = await end(id, { outcome: 'done' });
    expect(reply).toMatchObject(refused(409, 'forbidden_boundary',
      '第 2 条「邮件能收到」被退回', '第 3 条「页面能离线打开」没跑成', '第 4 条「按钮有文字说明」判不了', '第 5 条「加载不超过两秒」待看', '每条检查项对第 1 版成果都要有「通过」的判定'));
    expect(reply.body.error.message).not.toContain('第 1 条');
    // One missing judgement is enough.
    for (const index of [1, 2, 3]) await judge(id, criteria[index]);
    expect(await end(id, { outcome: 'done' })).toMatchObject(refused(409, 'forbidden_boundary', '第 5 条「加载不超过两秒」待看'));
    // A pass on an older delivery is not a pass on the latest one.
    await judge(id, criteria[4]);
    await deliver(id);
    expect(await end(id, { outcome: 'done' })).toMatchObject(refused(409, 'forbidden_boundary', '第 1 条「表单能填」还没有判定', '第 2 版成果'));
    expect(await read(id)).not.toHaveProperty('closed');
    expect((await events(id)).some(event => event.type === 'turn_ended' || event.type === 'work_completed')).toBe(false);
  });

  it('refuses a pass whose evidence holds nothing to check again, and says what to add', async () => {
    const { task, deliver, judge, end, read } = await service();
    const { id, criteria } = await task();
    await deliver(id);
    await judge(id, criteria[0]);
    await judge(id, criteria[1], 'pass', '我看过了，邮件能收到');
    const reply = await end(id, { outcome: 'done' });
    expect(reply).toMatchObject(refused(409, 'missing_evidence_source', '第 2 条「提交后能收到确认邮件」的证据里没有可以复查的东西', '用 @work verdict 重新判定', '命令和它的退出码', '文件路径和 sha256', '回执编号'));
    expect(reply.body.error.message).not.toContain('第 1 条');
    expect(await read(id)).not.toHaveProperty('closed');
    // Judged again with a receipt number, it goes through.
    await judge(id, criteria[1], 'pass', '邮件服务商回执 msg_01HZX9，收件箱里有');
    expect((await end(id, { outcome: 'done' })).status).toBe(200);
  });

  it('refuses a pass that is only the executor\'s own report, whatever its evidence says', async () => {
    const { task, deliver, judge, end, read } = await service();
    const { id, criteria } = await task(['表单能填']);
    await deliver(id);
    await judge(id, criteria[0], 'pass', `自测通过，exit 0，sha256 ${sha}`, 'self_report');
    expect(await end(id, { outcome: 'done' })).toMatchObject(refused(409, 'missing_evidence_source', '第 1 条「表单能填」的「通过」只有执行者自述'));
    expect(await read(id)).not.toHaveProperty('closed');
    // The same evidence under the Being's own check is enough.
    await judge(id, criteria[0], 'pass', `重跑了一遍，exit 0，sha256 ${sha}`);
    expect((await end(id, { outcome: 'done' })).status).toBe(200);
  });

  it('refuses while a run of the task is still out, and points at waiting for it', async () => {
    const { task, deliver, judge, end, start, finish, read } = await service();
    const { id, criteria } = await task(['表单能填']);
    await deliver(id);
    await judge(id, criteria[0]);
    const run = await start(id);
    expect(run).toBe('sub_run1');
    expect(await end(id, { outcome: 'done' })).toMatchObject(refused(409, 'forbidden_boundary', '这个任务还有执行在途', 'outcome: waiting 带 run_id'));
    expect(await read(id)).not.toHaveProperty('closed');
    await finish();
    // The run delivered a second version, so the old pass no longer covers the latest one.
    expect(await end(id, { outcome: 'done' })).toMatchObject(refused(409, 'forbidden_boundary', '第 1 条「表单能填」还没有判定'));
  });
});

describe('waiting', () => {
  it('waits for a run of the task that is still out, stays 在做, and stops waiting when the run reports', async () => {
    const { task, end, start, finish, read, events } = await service();
    const { id } = await task();
    const run = await start(id);
    const reply = await end(id, { outcome: 'waiting', run_id: run });
    expect(reply).toMatchObject({ status: 200, body: { ok: true, data: { end: { outcome: 'waiting', handle: { kind: 'run', ref: run }, verdictIds: null },
      item: { uiState: 'doing', label: '在做', waiting: { kind: 'external', on: '执行器', since: expect.any(Number), handle: { kind: 'run', ref: run } },
        lastEnd: { outcome: 'waiting', handle: { kind: 'run', ref: run } } } } } });
    expect((await events(id)).at(-1)).toMatchObject({ type: 'turn_ended', outcome: 'waiting', handle: { kind: 'run', ref: run }, cause: { kind: 'run', ref: run }, title: '交代去向：在等（等外部）' });
    await finish();
    const after = await read(id);
    expect(after).toMatchObject({ uiState: 'waiting_check', label: '等你检查', latestDelivery: { version: 1 } });
    expect(after).not.toHaveProperty('waiting');
    expect((await events(id)).map(event => event.type).slice(-3)).toEqual(['waiting_cleared', 'run_finished', 'delivery_ready']);
  });

  it('waits for an open decision on the task, and stops waiting when the person decides', async () => {
    const { task, end, being, person, read } = await service();
    const { id } = await task();
    const decision: string = (await being('decisions', 'POST', { workId: id, question: '确认邮件怎么发', options })).body.data.id;
    expect(await end(id, { outcome: 'waiting', decision_id: decision })).toMatchObject({ status: 200, body: { data: { end: { outcome: 'waiting', handle: { kind: 'decision', ref: decision } },
      item: { uiState: 'waiting_you', label: '等你', nextActor: 'you', stateReason: '等你决定：确认邮件怎么发',
        waiting: { kind: 'human_decision', detail: '确认邮件怎么发', handle: { kind: 'decision', ref: decision } } } } } });
    expect((await person(`decisions/${decision}/decide`, 'POST', { choice: 'resend', decidedBy: '泽平' })).status).toBe(200);
    const after = await read(id);
    expect(after).not.toHaveProperty('waiting');
    expect(after).toMatchObject({ uiState: 'queued', label: '排队中', owner: { kind: 'being', display: 'Judy' } });
  });

  it('waits for a time to come, as 等时间', async () => {
    const { task, end, events } = await service();
    const { id } = await task();
    const at = Date.now() + 3_600_000;
    expect(await end(id, { outcome: 'waiting', at, detail: '域名解析要一小时生效' })).toMatchObject({ status: 200, body: { data: { end: { outcome: 'waiting', handle: { kind: 'at', ref: String(at) } },
      item: { uiState: 'waiting_others', label: '等别人', nextActor: 'nobody', stateReason: expect.stringMatching(/^等时间：到 \d{4}-\d{2}-\d{2} \d{2}:\d{2}，域名解析要一小时生效$/),
        waiting: { kind: 'schedule', handle: { kind: 'at', ref: String(at) } } } } } });
    expect((await events(id)).at(-1)).toMatchObject({ type: 'turn_ended', outcome: 'waiting', handle: { kind: 'at', ref: String(at) }, title: '交代去向：在等（等时间）' });
  });

  it('waits for a person to look, when the latest delivery has checks nobody has judged', async () => {
    const { task, deliver, judge, end } = await service();
    const { id, criteria } = await task();
    await deliver(id);
    await judge(id, criteria[0]);
    expect(await end(id, { outcome: 'waiting', human_check: true })).toMatchObject({ status: 200, body: { data: { end: { outcome: 'waiting', handle: { kind: 'check', ref: '1' } },
      item: { uiState: 'waiting_check', label: '等你检查', nextActor: 'you', stateReason: '等你检查：第 1 版成果还有 1 条检查待看',
        waiting: { kind: 'human_check', detail: '第 1 版成果还有 1 条检查待看', handle: { kind: 'check', ref: '1' } } } } } });
  });

  it('refuses a wait with no handle, with more than one, or with a handle of the wrong shape', async () => {
    const { task, end, read, events } = await service();
    const { id } = await task();
    const at = Date.now() + 60_000;
    expect(await end(id, { outcome: 'waiting' })).toMatchObject(refused(400, 'invalid_argument', '在等必须带一个句柄', '这次一个也没带'));
    expect(await end(id, { outcome: 'waiting', detail: '等等看' })).toMatchObject(refused(400, 'invalid_argument', '在等必须带一个句柄'));
    expect(await end(id, { outcome: 'waiting', at, human_check: true })).toMatchObject(refused(400, 'invalid_argument', '这次带了 2 个：at、human_check'));
    expect(await end(id, { outcome: 'waiting', run_id: 7 })).toMatchObject(refused(400, 'invalid_argument', 'run_id 必须是编号文本'));
    expect(await end(id, { outcome: 'waiting', at: '明天' })).toMatchObject(refused(400, 'invalid_argument', 'at 必须是毫秒时间戳'));
    expect(await end(id, { outcome: 'waiting', human_check: 'yes' })).toMatchObject(refused(400, 'invalid_argument', 'human_check 只能是 true'));
    expect(await read(id)).not.toHaveProperty('waiting');
    expect((await events(id)).some(event => event.type === 'turn_ended')).toBe(false);
  });

  it('refuses a run_id that is not a run of this task still out', async () => {
    const { task, end, start, finish, read } = await service();
    const { id } = await task();
    const other = await task();
    expect(await end(id, { outcome: 'waiting', run_id: 'sub_run9' })).toMatchObject(refused(404, 'not_found', '这个任务没有在途的执行 sub_run9', '它现在没有在途的执行'));
    const run = await start(other.id);
    // Another task's run is not this task's.
    expect(await end(id, { outcome: 'waiting', run_id: run })).toMatchObject(refused(404, 'not_found', `这个任务没有在途的执行 ${run}`));
    await finish();
    // A run that has ended is nothing to wait for.
    expect(await end(other.id, { outcome: 'waiting', run_id: run })).toMatchObject(refused(400, 'invalid_argument', `执行 ${run} 已经结束，不能再等它`));
    for (const row of [id, other.id]) expect(await read(row)).not.toHaveProperty('waiting');
  });

  it('refuses a decision_id that is not an open decision on this task', async () => {
    const { task, end, being, person, read } = await service();
    const { id } = await task();
    const other = await task();
    expect(await end(id, { outcome: 'waiting', decision_id: 'decision_00000000-0000-4000-8000-000000000000' })).toMatchObject(refused(404, 'not_found', '这个任务上没有这个决定'));
    const elsewhere: string = (await being('decisions', 'POST', { workId: other.id, question: '照片怎么分', options })).body.data.id;
    expect(await end(id, { outcome: 'waiting', decision_id: elsewhere })).toMatchObject(refused(404, 'not_found', '这个任务上没有这个决定'));
    const loose: string = (await being('decisions', 'POST', { question: '不挂任务的决定', options })).body.data.id;
    expect(await end(id, { outcome: 'waiting', decision_id: loose })).toMatchObject(refused(404, 'not_found', '这个任务上没有这个决定'));
    const own: string = (await being('decisions', 'POST', { workId: id, question: '确认邮件怎么发', options })).body.data.id;
    await person(`decisions/${own}/defer`, 'POST', { reason: '下周再看', reviewAt: Date.now() + 60_000 });
    expect(await end(id, { outcome: 'waiting', decision_id: own })).toMatchObject(refused(400, 'invalid_argument', '这个决定被暂缓了'));
    await person(`decisions/${own}/decide`, 'POST', { choice: 'wait', decidedBy: '泽平' });
    expect(await end(id, { outcome: 'waiting', decision_id: own })).toMatchObject(refused(400, 'invalid_argument', '这个决定已经定了（等现在这家修好）'));
    expect(await read(id)).not.toHaveProperty('waiting');
  });

  it('refuses a time that is not in the future', async () => {
    const { task, end, read } = await service();
    const { id } = await task();
    for (const at of [Date.now() - 1000, 0, 1_700_000_000_000])
      expect(await end(id, { outcome: 'waiting', at })).toMatchObject(refused(400, 'invalid_argument', 'at 必须是将来的时间', '已经过去了'));
    expect(await read(id)).not.toHaveProperty('waiting');
  });

  it('refuses human_check when the latest delivery has nothing left for a person to look at', async () => {
    const { task, deliver, judge, end, read } = await service();
    const { id, criteria } = await task(['表单能填']);
    expect(await end(id, { outcome: 'waiting', human_check: true })).toMatchObject(refused(400, 'invalid_argument', '还没有成果，没有可以请人看的'));
    await deliver(id);
    await judge(id, criteria[0], 'return', '日期选择器点不开');
    expect(await end(id, { outcome: 'waiting', human_check: true })).toMatchObject(refused(400, 'invalid_argument', '第 1 版成果的检查项都判过了，没有待看的'));
    expect(await read(id)).not.toHaveProperty('waiting');
  });
});

describe('ask', () => {
  it('opens a decision on the task and waits for the person to choose', async () => {
    const { task, end, events, person } = await service();
    const { id } = await task();
    const before = (await events(id)).length;
    const reply = await end(id, { outcome: 'ask', question: '确认邮件怎么发', options, recommendation: '换一家，周五前要上线' });
    const decision = reply.body.data.decision;
    expect(reply).toMatchObject({ status: 200, body: { ok: true, data: {
      decision: { id: expect.stringMatching(/^decision_/), workId: id, status: 'open', question: '确认邮件怎么发', options, recommendation: '换一家，周五前要上线', createdBy: 'being', sceneId: 'scene' },
      end: { outcome: 'ask', handle: { kind: 'decision', ref: decision.id }, verdictIds: null },
      item: { uiState: 'waiting_you', label: '等你', nextActor: 'you', stateReason: '等你决定：确认邮件怎么发',
        waiting: { kind: 'human_decision', detail: '确认邮件怎么发', handle: { kind: 'decision', ref: decision.id } }, owner: { kind: 'being', display: 'Judy' } } } } });
    expect((await events(id)).slice(before)).toMatchObject([
      { type: 'decision_opened', cause: { kind: 'decision', ref: decision.id }, title: '待你决定：确认邮件怎么发' },
      { type: 'turn_ended', outcome: 'ask', handle: { kind: 'decision', ref: decision.id }, title: '交代去向：要问（等你决定）', detail: '确认邮件怎么发' },
    ]);
    expect((await person(`decisions?workId=${id}`)).body.data).toMatchObject([{ id: decision.id, status: 'open' }]);
  });

  it('refuses a question with fewer than two options, by the same rules as a decision card', async () => {
    const { task, end, read, person } = await service();
    const { id } = await task();
    expect(await end(id, { outcome: 'ask', question: '确认邮件怎么发', options: options.slice(0, 1) })).toMatchObject(refused(400, 'invalid_argument', 'options 至少要有 2 个选项'));
    expect(await end(id, { outcome: 'ask', question: '确认邮件怎么发' })).toMatchObject(refused(400, 'invalid_argument', 'options 至少要有 2 个选项'));
    expect(await end(id, { outcome: 'ask', options })).toMatchObject(refused(400, 'invalid_argument', '缺少 question'));
    expect(await end(id, { outcome: 'ask', question: '确认邮件怎么发', options: [options[0], { label: '等现在这家修好' }] })).toMatchObject(refused(400, 'invalid_argument', '缺少 options[1].consequence'));
    expect(await read(id)).not.toHaveProperty('waiting');
    expect((await person(`decisions?workId=${id}`)).body.data).toEqual([]);
  });
});

describe('putback', () => {
  it('needs a reason', async () => {
    const { task, end, events } = await service();
    const { id } = await task();
    for (const body of [{ outcome: 'putback' }, { outcome: 'putback', reason: '  ' }])
      expect(await end(id, body)).toMatchObject(refused(400, 'invalid_argument', '缺少 reason', '放回必须写明理由'));
    expect((await events(id)).some(event => event.type === 'turn_ended')).toBe(false);
  });

  it('ends the wait, keeps the owner and puts the task back to 排队中', async () => {
    const { task, deliver, end, read, events, command } = await service();
    const { id } = await task();
    await deliver(id);
    const at = Date.now() + 3_600_000;
    await end(id, { outcome: 'waiting', at });
    expect(await read(id)).toMatchObject({ uiState: 'waiting_others', waiting: { kind: 'schedule' } });
    const before = (await events(id)).length;

    const reply = await end(id, { outcome: 'putback', reason: '先做更急的发布，这件下午再接' });
    expect(reply).toMatchObject({ status: 200, body: { ok: true, data: { end: { outcome: 'putback', handle: null, verdictIds: null },
      item: { uiState: 'queued', label: '排队中', nextActor: 'being', stateReason: '放回排队：先做更急的发布，这件下午再接',
        owner: { kind: 'being', id: 't_judy', display: 'Judy' }, lastEnd: { outcome: 'putback', reason: '先做更急的发布，这件下午再接' } } } } });
    expect(reply.body.data.item).not.toHaveProperty('waiting');
    expect(reply.body.data.item).not.toHaveProperty('closed');
    expect((await events(id)).slice(before)).toMatchObject([
      { type: 'waiting_cleared', detail: '放回排队：先做更急的发布，这件下午再接' },
      { type: 'turn_ended', actor: { kind: 'being' }, source: 'self_report', outcome: 'putback', title: '交代去向：放回', detail: '先做更急的发布，这件下午再接' },
    ]);
    // The owner did not change, so it is still on the Being's list.
    expect((await command('board', { view: 'mine' })).items).toMatchObject([{ id, label: '排队中', owner: { kind: 'being', display: 'Judy' }, resume: { pickUp: '放回排队：先做更急的发布，这件下午再接' } }]);
  });
});

describe('who may end, and what', () => {
  it('lets a Being end only a task it owns, and says who the owner is', async () => {
    const { task, end, person, read, events } = await service();
    const human = await task(undefined, { kind: 'human', display: '泽平', reason: '我自己做' });
    const executor = await task(undefined, { kind: 'executor', id: 'codex', display: 'Codex', reason: '交给 Codex' });
    const unclaimed = await task(undefined, null);
    for (const outcome of [{ outcome: 'putback', reason: '不做了' }, { outcome: 'done' }, { outcome: 'waiting', at: Date.now() + 60_000 }, { outcome: 'ask', question: '怎么办', options }]) {
      expect(await end(human.id, outcome)).toMatchObject(refused(403, 'forbidden_boundary', '这个任务的负责人是泽平，不是你'));
      expect(await end(executor.id, outcome)).toMatchObject(refused(403, 'forbidden_boundary', '这个任务的负责人是Codex，不是你'));
      expect(await end(unclaimed.id, outcome)).toMatchObject(refused(403, 'forbidden_boundary', '这个任务的负责人是待认领，还不是你', '先用 @work claim 认领'));
    }
    for (const row of [human, executor, unclaimed]) expect((await events(row.id)).some(event => event.type === 'turn_ended')).toBe(false);
    // A person is not held to this: whoever is at the desktop can say where a task goes.
    expect(await end(executor.id, { outcome: 'putback', reason: '今天先不派' }, person)).toMatchObject({ status: 200, body: { data: { item: { uiState: 'queued', owner: { kind: 'executor' } } } } });
    expect((await read(executor.id)).lastEnd).toMatchObject({ outcome: 'putback', by: { kind: 'human' } });
  });

  it('refuses every outcome on a task that has ended, and an outcome it does not know', async () => {
    const { task, deliver, judge, end, person } = await service();
    const done = await task(['表单能填']);
    await deliver(done.id);
    await judge(done.id, done.criteria[0]);
    expect((await end(done.id, { outcome: 'done' })).status).toBe(200);
    const cancelled = await task();
    await person(`items/${cancelled.id}/cancel`, 'POST', { reason: '活动取消了' });
    for (const body of [{ outcome: 'done' }, { outcome: 'putback', reason: '再放回去' }, { outcome: 'waiting', at: Date.now() + 60_000 }, { outcome: 'ask', question: '怎么办', options }]) {
      expect(await end(done.id, body)).toMatchObject(refused(409, 'already_exists', '这个任务已经完成。已经结束的任务没有去向可交代'));
      expect(await end(cancelled.id, body)).toMatchObject(refused(409, 'already_exists', '这个任务已经取消'));
    }
    const open = await task();
    expect(await end(open.id, { outcome: 'finished' })).toMatchObject(refused(400, 'invalid_argument', 'outcome'));
    expect(await end(open.id, {})).toMatchObject(refused(400, 'invalid_argument', 'outcome'));
    expect(await end('work_00000000-0000-4000-8000-000000000000', { outcome: 'putback', reason: '不存在的任务' })).toMatchObject(refused(404, 'not_found', '任务不存在'));
  });
});

describe('reopen', () => {
  it('lets a person take back a close the Being made, and refuses the Being', async () => {
    const { task, deliver, judge, end, person, being, command, read, events, network } = await service();
    const { id, criteria } = await task(['表单能填']);
    await deliver(id);
    await judge(id, criteria[0]);
    expect((await end(id, { outcome: 'done', reason: '表单通了' })).status).toBe(200);

    // The Being cannot, on either channel.
    expect(await being(`items/${id}/reopen`, 'POST', { reason: '我想再改改' })).toMatchObject(refused(403, 'forbidden_boundary', '重新打开要由人来做'));
    await expect(network.context(`reopen ${JSON.stringify({ item_id: id })}`, undefined, 'scene')).rejects.toMatchObject({ code: 'forbidden_boundary', status: 403 });
    expect(await read(id)).toMatchObject({ uiState: 'done', closed: { outcome: 'done' } });

    const reply = await person(`items/${id}/reopen`, 'POST', { reason: '安卓上日期选择器点不开' });
    // Open again, and the state is worked out from what happened: every check still passes on the latest delivery.
    // The task is Judy's, so the next word on it is Judy's account, not the person's confirmation: it is 在做, not 等你.
    expect(reply).toMatchObject({ status: 200, body: { ok: true, data: { item: { uiState: 'doing', label: '在做', nextActor: 'being', stateReason: '全部检查已通过，等 Judy 交代做完', owner: { kind: 'being', display: 'Judy' } } } } });
    expect(reply.body.data.item).not.toHaveProperty('closed');
    expect(reply.body.data.item).not.toHaveProperty('acceptedDeliveryVersion');
    expect((await events(id)).at(-1)).toMatchObject({ type: 'work_reopened', actor: { kind: 'human' }, source: 'human_confirmed', title: '重新打开：做活动报名页',
      detail: '之前由Judy判定做完。安卓上日期选择器点不开' });
    // Not closed, so there is nothing to reopen; and the task can be ended again.
    expect(await person(`items/${id}/reopen`, 'POST', {})).toMatchObject(refused(409, 'unspecified', '这个任务没有结束，不需要重新打开'));
    expect((await command('end', { item_id: id, outcome: 'putback', reason: '等安卓那条修好' })).label).toBe('排队中');
  });

  it('reopens a task a person completed or cancelled, too', async () => {
    const { task, person, read, events } = await service();
    const { id } = await task();
    await person(`items/${id}/cancel`, 'POST', { reason: '活动取消了' });
    expect(await read(id)).toMatchObject({ uiState: 'cancelled' });
    expect(await person(`items/${id}/reopen`, 'POST', {})).toMatchObject({ status: 200, body: { data: { item: { uiState: 'queued', label: '排队中' } } } });
    expect((await events(id)).at(-1)).toMatchObject({ type: 'work_reopened', detail: '之前由人取消' });
  });
});
