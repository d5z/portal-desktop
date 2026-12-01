import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkNetwork } from '../desktop/main/portal/work-network';
import { workTaskView, workViewTasks } from '../desktop/renderer/app/models/work-board';
import { workSample } from '../desktop/renderer/app/models/work-view-fixtures';
import type { SceneTask } from '../desktop/shared/types';
import {
  workItemState, workUiStateOrder, workUiStates,
  type WorkItem, type WorkItemFields, type WorkItemView, type WorkNextActor, type WorkStateInput, type WorkUiState, type WorkVerdict, type WorkWaiting,
} from '../desktop/shared/work';

// S0: an item stores no stage. Its state is derived from what happened to it, in one place, and comes with the word to show.

const item = (fields: Partial<WorkItem> = {}): WorkItem => ({
  id: 'work_fixture', title: '整理归档', description: '', projectId: '', goalId: '', executor: '', priority: 'none',
  labels: [], dueDate: '', parentId: '', createdAt: 1, updatedAt: 1, runIds: [], artifacts: [], notes: [], ...fields,
});
const criteria = [{ id: 'crit_a', text: '归档里只有真改过的文件', addedAt: 1, addedBy: 'human' }];
const delivery = { version: 1, resultId: 'sub_first', runId: 'sub_first', at: 2 };
const verdict = (result: WorkVerdict['result']): WorkVerdict => ({
  id: `verdict_${result}`, criterionId: 'crit_a', deliveryVersion: 1, result, evidence: '打开归档逐个看过', judgedAt: 3, judgedBy: 'human', source: 'human_confirmed',
});
const waiting = (kind: WorkWaiting['kind'], on: string, detail: string): WorkWaiting => ({ kind, on, detail, since: 1 });
const done = { outcome: 'done', at: 5, by: { kind: 'human' } } as const;
const cancelled = { outcome: 'cancelled', at: 5, by: { kind: 'human' }, reason: '这个后台下个月下线' } as const;
const judy = { kind: 'being', id: 't_judy', display: 'Judy', since: 1 } as const;
const running = [{ status: 'running' }];

describe('the seven state words', () => {
  const cases: [state: WorkUiState, label: string, nextActor: WorkNextActor, reason: string, item: WorkItem, input?: WorkStateInput][] = [
    ['waiting_you', '等你', 'you', '等你决定：景明，用测试签名还是等正式签名', item({ criteria, waiting: waiting('human_decision', '景明', '用测试签名还是等正式签名') })],
    ['waiting_others', '等别人', 'nobody', '等外部：GitHub，等 CI 跑完', item({ criteria, waiting: waiting('external', 'GitHub', '等 CI 跑完') })],
    ['waiting_check', '等你检查', 'you', '第 1 版成果还有 1 条检查没看', item({ criteria, latestDelivery: delivery })],
    ['doing', '在做', 'executor', '执行器正在做', item({ criteria, owner: judy }), { runs: running }],
    ['queued', '待认领', 'nobody', '还没有人认领', item({ criteria })],
    ['done', '已做完', 'nobody', '已做完', item({ criteria, latestDelivery: delivery, closed: done }), { verdicts: [verdict('pass')] }],
    ['cancelled', '已取消', 'nobody', '任务已取消', item({ criteria, closed: cancelled })],
  ];

  it.each(cases)('%s is shown as %s, with %s to move', (uiState, label, nextActor, stateReason, fixture, input) => {
    expect(workItemState(fixture, input)).toEqual({ uiState, label, nextActor, stateReason });
  });

  it('are exactly these seven, each with one word, and a failure is not one of them', () => {
    expect(cases.map(([state]) => state).sort()).toEqual(Object.keys(workUiStates).sort());
    expect(workUiStates).toEqual({ waiting_you: '等你', waiting_others: '等别人', waiting_check: '等你检查', doing: '在做', queued: '排队中', done: '已做完', cancelled: '已取消' });
    expect(Object.values(workUiStates).some(word => word.includes('失败'))).toBe(false);
    // A queued item nobody owns is said as 待认领. Every other case uses the word of its state.
    for (const [uiState, label, , , fixture] of cases) {
      const unclaimed = uiState === 'queued' && (!fixture.owner || fixture.owner.kind === 'unclaimed');
      expect(label).toBe(unclaimed ? '待认领' : workUiStates[uiState]);
    }
  });

  it('are decided in the order 已取消 > 等你 > 等别人 > 等你检查 > 已做完 > 在做 > 排队中', () => {
    const state = (fields: Partial<WorkItem>, runs = running) => workItemState(item({ criteria, ...fields }), { runs }).label;
    expect(state({ closed: cancelled, waiting: waiting('human_decision', '景明', '要不要做') })).toBe('已取消');
    expect(state({ closed: done, waiting: waiting('human_decision', '景明', '要不要做') })).toBe('等你');
    expect(state({ closed: done, waiting: waiting('external', 'GitHub', '等 CI') })).toBe('等别人');
    expect(state({ closed: done, waiting: waiting('human_check', '景明', '看首页') })).toBe('等你检查');
    expect(state({ closed: done })).toBe('已做完');
    expect(state({})).toBe('在做');
    expect(state({ owner: { kind: 'human', since: 1 } }, [])).toBe('排队中');
    expect(state({}, [])).toBe('待认领');
  });

  it('are listed on a board in the order 等你 > 等别人 > 等你检查 > 在做 > 排队中 > 已做完 > 已取消', () => {
    const states = Object.keys(workUiStates) as WorkUiState[];
    expect([...states].reverse().sort((a, b) => workUiStateOrder[a] - workUiStateOrder[b]).map(state => workUiStates[state]))
      .toEqual(['等你', '等别人', '等你检查', '在做', '排队中', '已做完', '已取消']);
  });
});

describe('排队中 and 在做', () => {
  it('queues a task that has not started for whoever owns it', () => {
    expect(workItemState(item({ criteria }))).toMatchObject({ uiState: 'queued', nextActor: 'nobody', stateReason: '还没有人认领' });
    expect(workItemState(item({ criteria, owner: judy }))).toMatchObject({ uiState: 'queued', label: '排队中', nextActor: 'being', stateReason: 'Judy 负责，还没有开始' });
    expect(workItemState(item({ criteria, owner: { kind: 'human', since: 1 } }))).toMatchObject({ uiState: 'queued', nextActor: 'you', stateReason: '你负责，还没有开始' });
    expect(workItemState(item({ criteria, owner: { kind: 'unclaimed', since: 1 } }))).toMatchObject({ uiState: 'queued', nextActor: 'nobody' });
  });

  it('queues a task that has no check, says it cannot start, and names the owner who can add one', () => {
    const reason = '还没有检查项，不能开工';
    expect(workItemState(item())).toEqual({ uiState: 'queued', label: '待认领', nextActor: 'nobody', stateReason: reason });
    expect(workItemState(item({ criteria: [] }))).toMatchObject({ uiState: 'queued', nextActor: 'nobody', stateReason: reason });
    expect(workItemState(item({ owner: judy }))).toMatchObject({ uiState: 'queued', nextActor: 'being', stateReason: reason });
    expect(workItemState(item({ owner: { kind: 'human', since: 1 } }))).toMatchObject({ uiState: 'queued', nextActor: 'you', stateReason: reason });
    // An executor cannot write the check it is missing, and it is never the owner: naming one changes nothing here.
    expect(workItemState(item({ executor: 'codex' }))).toMatchObject({ uiState: 'queued', nextActor: 'nobody', stateReason: reason });
  });

  it('is doing only while a run is queued or running, whoever owns the task', () => {
    for (const owner of [undefined, judy, { kind: 'human', since: 1 } as const, { kind: 'unclaimed', since: 1 } as const]) {
      expect(workItemState(item({ criteria, owner }), { runs: running })).toMatchObject({ uiState: 'doing', label: '在做', nextActor: 'executor', stateReason: '执行器正在做' });
      expect(workItemState(item({ criteria, owner }), { runs: [{ status: 'queued' }] })).toMatchObject({ uiState: 'doing', stateReason: '已经派出去，等执行器开始' });
      expect(workItemState(item({ criteria, owner }), { runs: [] }).uiState).toBe('queued');
    }
  });

  it('queues a task whose check was returned, since nothing is redoing it yet', () => {
    const returned = item({ criteria, latestDelivery: delivery });
    expect(workItemState(returned, { verdicts: [verdict('return')] })).toEqual({ uiState: 'queued', label: '待认领', nextActor: 'executor', stateReason: '第 1 条被退回，等重做' });
    expect(workItemState(returned, { verdicts: [verdict('return')], runs: running }).uiState).toBe('doing');
  });

  // S3 1.9 (3): nothing is stored when the wait ends this way. The item still carries the wait; the state no longer reads it.
  it('lets a wait for a person\'s check end by itself once no check of the latest delivery is left to look at', () => {
    const asked = waiting('human_check', '景明', '第 1 版成果还有 1 条检查待看');
    const waitingItem = item({ criteria, owner: judy, latestDelivery: delivery, waiting: asked });
    expect(workItemState(waitingItem)).toMatchObject({ uiState: 'waiting_check', nextActor: 'you', stateReason: '等你检查：景明，第 1 版成果还有 1 条检查待看' });
    expect(workItemState(waitingItem, { verdicts: [verdict('pending')] }).uiState).toBe('waiting_check');
    // The person passed it: the Being ends it as done. The person returned it: it is to be done again.
    expect(workItemState(waitingItem, { verdicts: [verdict('pass')] })).toEqual({ uiState: 'doing', label: '在做', nextActor: 'being', stateReason: '全部检查已通过，等 Judy 交代做完' });
    expect(workItemState(waitingItem, { verdicts: [verdict('return')] })).toEqual({ uiState: 'queued', label: '排队中', nextActor: 'being', stateReason: '第 1 条被退回，等重做' });
    // Before the first delivery there is nothing the checks could be judged against, so the wait stands.
    expect(workItemState(item({ criteria, waiting: asked })).uiState).toBe('waiting_check');
    // Every other wait is ended by whoever set it, whatever the checks say.
    expect(workItemState(item({ criteria, latestDelivery: delivery, waiting: waiting('human_decision', '景明', '要不要做') }), { verdicts: [verdict('pass')] }).uiState).toBe('waiting_you');
  });

  it('waits for you after a failed round with no newer delivery, instead of a word for failure', () => {
    const failed = [{ status: 'failed', at: 4, error: 'EACCES exports/' }];
    expect(workItemState(item({ criteria }), { runs: failed })).toEqual({ uiState: 'waiting_you', label: '等你', nextActor: 'you', stateReason: '上一轮失败：EACCES exports/' });
    // S3 1.9 (4): the same failure is the Being's to pick up when the Being owns the task, and the word follows whoever moves next.
    expect(workItemState(item({ criteria, owner: judy }), { runs: failed })).toEqual({ uiState: 'doing', label: '在做', nextActor: 'being', stateReason: '上一轮执行失败，等 Judy 决定重跑还是要问' });
    // A delivery registered after the failed round takes over.
    expect(workItemState(item({ criteria, latestDelivery: { ...delivery, at: 6 } }), { runs: failed })).toMatchObject({ uiState: 'waiting_check', label: '等你检查' });
  });
});

describe('types', () => {
  it('have no stage on an item, its fields or its view', () => {
    const fields: WorkItemFields = { title: '整理归档', description: '', projectId: '', goalId: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '' };
    const saved = item();
    const view: WorkItemView = { ...saved, ...workItemState(saved), criteriaCount: 0, verdictSummary: { pass: 0, return: 0, pending: 0, not_run: 0, undeterminable: 0, total: 0 } };
    // @ts-expect-error WorkItemFields has no stage: nothing sets one.
    expect(fields.stage).toBeUndefined();
    // @ts-expect-error WorkItem has no stage: none is stored.
    expect(saved.stage).toBeUndefined();
    // @ts-expect-error WorkItemView has no stage: the view carries uiState and label instead.
    expect(view.stage).toBeUndefined();
    // @ts-expect-error A stage is not a field an item can be created with.
    const staged: WorkItemFields = { ...fields, stage: 'todo' };
    expect(Object.keys(staged)).toContain('stage');
    // What replaced it: an optional close record written by a person, and a derived state with its word.
    const closed: NonNullable<WorkItem['closed']> = { outcome: 'done', at: 1, by: { kind: 'human' }, reason: '看过了' };
    // @ts-expect-error A close has two outcomes, done and cancelled.
    const reopened: NonNullable<WorkItem['closed']> = { ...closed, outcome: 'reopened' };
    expect([closed.outcome, reopened.outcome, view.label]).toEqual(['done', 'reopened', '待认领']);
  });
});

const endpoint = 'fixture';
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 3 }))); });

/** A task service with an executor that accepts every run. A request with `being` set comes from the Being; one without comes from the person. */
async function service() {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'work-state-derived-')));
  roots.push(root);
  const tasks: SceneTask[] = [];
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, pid: 7, endpoint }), async (url, init) => {
    if (String(url).endsWith('/results')) return Response.json({ delivered: true });
    const id = `sub_run${tasks.length + 1}`;
    tasks.push({ id, sceneId: 'scene', workdir: JSON.parse(String(init?.body)).workdir, status: 'running', createdAt: Date.now() });
    return Response.json({ task_id: id });
  });
  network.sceneIds = () => ['scene'];
  network.readTasks = async () => ({ endpoint, tasks, subagentReady: true });
  network.readDetails = async (_endpoint, ids) => ids.map(taskId => ({ taskId, steps: [{ kind: 'message' as const, at: Date.now(), output: '做完了。' }] }));
  await writeFile(path.join(root, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
  await writeFile(path.join(root, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture' }));
  const send = async (being: boolean, route: string, method: string, body?: unknown) => {
    const response = await network.handle(new Request(`beings://desktop/api/work/${route}`, {
      method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json', ...(being ? { 'X-Work-Scene': 'scene' } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) }));
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const person = (route: string, method = 'GET', body?: unknown) => send(false, route, method, body);
  const being = (route: string, method = 'GET', body?: unknown) => send(true, route, method, body);
  /** What the Being types after `@work`. */
  const command = async (name: string, input?: object) => JSON.parse(await network.context(input ? `${name} ${JSON.stringify(input)}` : name, undefined, 'scene'));
  const fields = { title: '写一份调研', description: '', projectId: '', executor: 'internal', priority: 'none', labels: [], dueDate: '', parentId: '', workdirPolicy: 'isolated' };
  const create = async (extra: object = {}) => (await person('items', 'POST', { ...fields, ...extra })).body as WorkItemView;
  const read = async (id: string) => (await person(`items/${id}`)).body as WorkItemView;
  const finish = async (status: SceneTask['status'] = 'done', error?: string) => {
    Object.assign(tasks.at(-1)!, { status, endedAt: Date.now(), error });
    await network.collectResults();
  };
  const stored = async () => readFile(path.join(root, 'work-projects', 'items', createHash('sha256').update(endpoint).digest('hex') + '.json'), 'utf8');
  return { network, tasks, person, being, command, fields, create, read, finish, stored };
}
const unchecked = (id: string) => ({ ok: false, error: { code: 'forbidden_boundary', message: '这件事还没有检查项，先用 @task note 加至少一条再开工。' },
  next_action: `先用 @task note {"item_id":"${id}","checks":["…"]} 给它写检查项；不知道做成了长什么样，就先建一件子任务「弄清楚做成了长什么样」`, retryable: false });

describe('the task service', () => {
  it('shows a new task that nobody owns and nothing runs as 待认领', async () => {
    const { network, create, read, person, command } = await service();
    const bare = await create();
    expect(bare).toMatchObject({ uiState: 'queued', label: '待认领', nextActor: 'nobody', stateReason: '还没有检查项，不能开工', runIds: [], criteriaCount: 0 });
    const planned = await create({ title: '整理访谈记录', acceptanceCriteria: '每条结论都有出处' });
    expect(planned).toMatchObject({ uiState: 'queued', label: '待认领', nextActor: 'nobody', stateReason: '还没有人认领', runIds: [], criteriaCount: 1 });
    for (const row of [bare, planned]) {
      expect(row).not.toHaveProperty('owner');
      expect(row).not.toHaveProperty('activeRun');
      expect(row).not.toHaveProperty('closed');
      expect(row).not.toHaveProperty('stage');
    }
    // The single item, the list, the page's snapshot and the Being's board all carry the same state and the same word.
    const expected = { uiState: 'queued', label: '待认领', nextActor: 'nobody' };
    expect(await read(planned.id)).toMatchObject(expected);
    expect((await person('items')).body.find((row: WorkItemView) => row.id === planned.id)).toMatchObject(expected);
    expect((await network.snapshot()).items?.find(row => row.id === planned.id)).toMatchObject(expected);
    const board = await command('board');
    expect(board.items.find((row: { id: string }) => row.id === planned.id)).toMatchObject(expected);
  });

  it('keeps a task the Being claimed but has not started as 排队中, with the Being to move', async () => {
    const { tasks, create, read, being, command } = await service();
    const routed = await create({ acceptanceCriteria: '每条结论都有出处' });
    const claimed = await being(`items/${routed.id}/owner`, 'POST', { kind: 'being', id: 't_judy', display: 'Judy', reason: '没人认领，我先接' });
    expect(claimed).toMatchObject({ status: 200, body: { ok: true, data: { item: { uiState: 'queued', label: '排队中', nextActor: 'being', stateReason: 'Judy 负责，还没有开始', owner: { kind: 'being', id: 't_judy' } } } } });
    // The same through the Being's own command.
    const typed = await create({ title: '整理访谈记录', acceptanceCriteria: '每条结论都有出处' });
    expect(await command('claim', { item_id: typed.id, reason: '这条我来跟' })).toMatchObject({ work_id: typed.id, uiState: 'queued', label: '排队中', nextActor: 'being', owner: { kind: 'being' } });
    expect(await read(typed.id)).toMatchObject({ uiState: 'queued', label: '排队中', nextActor: 'being', runIds: [] });
    // Claiming started nothing.
    expect(tasks).toEqual([]);
  });

  it('shows a task as 在做 while its run is out, and not before or after', async () => {
    const { tasks, create, read, person, finish } = await service();
    const { id } = await create({ acceptanceCriteria: '每条结论都有出处' });
    expect(await read(id)).toMatchObject({ uiState: 'queued', label: '待认领' });
    expect((await person(`items/${id}/runs`, 'POST', { scene_id: 'scene' })).status).toBe(200);
    expect(tasks.map(task => task.status)).toEqual(['running']);
    expect(await read(id)).toMatchObject({ uiState: 'doing', label: '在做', nextActor: 'executor', stateReason: '执行器正在做', activeRun: { taskId: 'sub_run1' } });
    await finish();
    const delivered = await read(id);
    expect(delivered).toMatchObject({ uiState: 'waiting_check', label: '等你检查', nextActor: 'you', stateReason: '第 1 版成果还有 1 条检查没看' });
    expect(delivered).not.toHaveProperty('activeRun');
  });

  it('refuses to start a task that has no check with 409 forbidden_boundary, and starts it once it has one', async () => {
    const { tasks, create, read, person, being, command } = await service();
    // Creating it is not refused.
    const { id } = await create();
    expect(await person(`items/${id}/runs`, 'POST', { scene_id: 'scene' })).toEqual({ status: 409, body: unchecked(id) });
    expect(await being(`items/${id}/runs`, 'POST', { scene_id: 'scene' })).toEqual({ status: 409, body: unchecked(id) });
    expect(await person(`items/${id}/dispatch`, 'POST', { scene_id: 'scene', before: '' })).toEqual({ status: 409, body: unchecked(id) });
    // The Being's run command is refused with the same code and sentence, which tells it what to do next.
    const refusal = await command('run', { item_id: id }).catch((error: Error) => error.message);
    expect(JSON.parse(refusal)).toEqual(unchecked(id));
    // Nothing was sent to an executor and the task is where it was.
    expect(tasks).toEqual([]);
    expect(await read(id)).toMatchObject({ uiState: 'queued', label: '待认领', stateReason: '还没有检查项，不能开工', runIds: [], criteriaCount: 0 });
    expect(await read(id)).not.toHaveProperty('launches');

    // One check is enough.
    expect(await command('criteria', { item_id: id, text: '每条结论都有出处' })).toMatchObject({ uiState: 'queued', label: '待认领', stateReason: '还没有人认领', criterion: { text: '每条结论都有出处', addedBy: 'being' } });
    expect(await command('run', { item_id: id })).toMatchObject({ work_id: id, task_id: 'sub_run1' });
    expect(tasks.map(task => task.id)).toEqual(['sub_run1']);
    expect(await read(id)).toMatchObject({ uiState: 'doing', label: '在做', runIds: ['sub_run1'], criteriaCount: 1 });
  });

  it('turns three lines of acceptance text into three checks added by whoever created the task', async () => {
    const { create, command } = await service();
    const text = '- 首页能打开\n\n  * 手机上没有横向滚动\n3. 表单能提交\n   \n';
    const byPerson = await create({ acceptanceCriteria: text });
    expect(byPerson.criteria).toEqual([
      { id: expect.stringMatching(/^crit_[0-9a-f-]{36}$/), text: '首页能打开', addedAt: byPerson.createdAt, addedBy: 'human' },
      { id: expect.stringMatching(/^crit_[0-9a-f-]{36}$/), text: '手机上没有横向滚动', addedAt: byPerson.createdAt, addedBy: 'human' },
      { id: expect.stringMatching(/^crit_[0-9a-f-]{36}$/), text: '表单能提交', addedAt: byPerson.createdAt, addedBy: 'human' },
    ]);
    expect(new Set(byPerson.criteria!.map(row => row.id)).size).toBe(3);
    expect(byPerson).toMatchObject({ criteriaCount: 3, verdictSummary: { pass: 0, return: 0, pending: 3, total: 3 }, acceptanceCriteria: ['首页能打开', '手机上没有横向滚动', '表单能提交'] });

    // The Being's create does the same and the checks are its own.
    const byBeing = await command('create', { title: '整理访谈记录', executor: 'internal', workdirPolicy: 'isolated', acceptanceCriteria: text });
    const saved: WorkItemView = (await command(byBeing.id)).item;
    expect(saved.criteria?.map(row => [row.text, row.addedBy])).toEqual([['首页能打开', 'being'], ['手机上没有横向滚动', 'being'], ['表单能提交', 'being']]);

    // Other list numbers go too, lines already separated stay separate, and a line that only begins with a number is left whole.
    const numbered = await create({ acceptanceCriteria: ['1) 导出有四列', '（2）金额保留两位\n3、旧订单能查到', '2.5 秒内打开首页'] });
    expect(numbered.criteria?.map(row => row.text)).toEqual(['导出有四列', '金额保留两位', '旧订单能查到', '2.5 秒内打开首页']);
    // No text, no checks.
    expect((await create({ acceptanceCriteria: ' \n\n' })).criteria ?? []).toEqual([]);
    expect(await create()).not.toHaveProperty('criteria');
  });

  it('closes a task as done when a person confirms it; a Being has no complete, only @work end, which its evidence has to carry', async () => {
    const { create, read, person, being, command, finish, stored } = await service();
    const { id, criteria: [check] } = await create({ acceptanceCriteria: '每条结论都有出处' }) as WorkItemView & { criteria: NonNullable<WorkItemView['criteria']> };
    await person(`items/${id}/runs`, 'POST', { scene_id: 'scene' });
    await finish();
    expect((await being(`items/${id}/verdicts`, 'POST', { criterionId: check.id, result: 'pass', evidence: '逐条对过出处', source: 'verified' })).status).toBe(201);
    expect(await read(id)).toMatchObject({ uiState: 'waiting_you', label: '等你', nextActor: 'you', stateReason: '全部检查已通过，等你确认完成' });

    // Every check passed and it is still not done: the complete route is the person's, and a person only by confirming.
    for (const source of ['self_report', 'verified', 'external_receipt', 'human_confirmed'])
      expect(await being(`items/${id}/complete`, 'POST', { source })).toMatchObject({ status: 403, body: { ok: false, error: { code: 'forbidden_boundary', message: '完成需要人确认。' } } });
    await expect(command('complete', { item_id: id })).rejects.toThrow('没有 @work complete。做完用 @task end 交代');
    // The Being's own way to close is @work end, and a pass whose evidence cannot be re-checked does not carry it.
    await being(`items/${id}/owner`, 'POST', { kind: 'being', reason: '调研归我' });
    expect(await being(`items/${id}/end`, 'POST', { outcome: 'done' })).toMatchObject({ status: 409, body: { ok: false, error: { code: 'missing_evidence_source', message: expect.stringContaining('第 1 条「每条结论都有出处」的证据里没有可以复查的东西') } } });
    expect(await person(`items/${id}/complete`, 'POST', { source: 'verified' })).toMatchObject({ status: 403, body: { error: { code: 'forbidden_boundary' } } });
    expect(await read(id)).not.toHaveProperty('closed');

    const confirmed = await person(`items/${id}/complete`, 'POST', { source: 'human_confirmed', note: '出处都对' });
    expect(confirmed).toMatchObject({ status: 200, body: { ok: true, data: { item: { uiState: 'done', label: '已做完', nextActor: 'nobody', stateReason: '已做完', acceptedDeliveryVersion: 1,
      closed: { outcome: 'done', at: expect.any(Number), by: { kind: 'human' }, reason: '出处都对' } } } } });
    expect((await read(id)).closed).toEqual(confirmed.body.data.item.closed);
    // The close is written together with its event, and the file holds a close record, not a stage.
    expect((await person(`events?workId=${id}`)).body.data.events.at(-1)).toMatchObject({ type: 'work_completed', actor: { kind: 'human' }, source: 'human_confirmed', deliveryVersion: 1, title: '任务完成：写一份调研', detail: '出处都对' });
    const file = await stored();
    expect(JSON.parse(file).items[0].closed).toMatchObject({ outcome: 'done', by: { kind: 'human' } });
    expect(file).not.toMatch(/"stage/i);
    // Done is final.
    for (const [route, body] of [['complete', { source: 'human_confirmed' }], ['cancel', { reason: '改主意了' }], ['runs', { scene_id: 'scene', request_id: 'again' }]] as const)
      expect(await person(`items/${id}/${route}`, 'POST', body)).toMatchObject({ status: 409, body: { ok: false, error: { code: 'already_exists', message: '这个任务已经完成。' } } });
    expect(await read(id)).toMatchObject({ uiState: 'done', label: '已做完', closed: { outcome: 'done', reason: '出处都对' } });
  });

  it('closes a task as cancelled when a person cancels it', async () => {
    const { create, read, person, being, command, stored } = await service();
    const { id } = await create({ acceptanceCriteria: '每条结论都有出处' });
    expect(await being(`items/${id}/cancel`, 'POST', { reason: '看起来不需要了' })).toMatchObject({ status: 403, body: { ok: false, error: { code: 'forbidden_boundary', message: expect.stringContaining('取消任务要由人来做。') } } });
    expect(await person(`items/${id}/cancel`, 'POST', {})).toMatchObject({ status: 400, body: { error: { code: 'invalid_argument' } } });
    expect(await read(id)).not.toHaveProperty('closed');

    const cancelledReply = await person(`items/${id}/cancel`, 'POST', { reason: '这个后台下个月下线' });
    expect(cancelledReply).toMatchObject({ status: 200, body: { ok: true, data: { item: { uiState: 'cancelled', label: '已取消', nextActor: 'nobody', stateReason: '任务已取消',
      closed: { outcome: 'cancelled', at: expect.any(Number), by: { kind: 'human' }, reason: '这个后台下个月下线' } } } } });
    expect((await person(`events?workId=${id}`)).body.data.events.at(-1)).toMatchObject({ type: 'work_cancelled', actor: { kind: 'human' }, title: '任务取消：写一份调研', detail: '这个后台下个月下线' });
    expect(JSON.parse(await stored()).items[0].closed).toMatchObject({ outcome: 'cancelled', reason: '这个后台下个月下线' });
    // Cancelled is final too, and the Being reads the same word.
    expect(await person(`items/${id}/complete`, 'POST', { source: 'human_confirmed' })).toMatchObject({ status: 409, body: { error: { code: 'already_exists', message: '这个任务已经取消。' } } });
    expect(await person(`items/${id}/runs`, 'POST', { scene_id: 'scene' })).toMatchObject({ status: 409, body: { error: { code: 'already_exists' } } });
    expect((await command('board', { view: 'all' })).items.find((row: { id: string }) => row.id === id)).toMatchObject({ uiState: 'cancelled', label: '已取消' });
    expect((await command('board')).items).toEqual([]);
  });

  it('has no way to set a state: not on create, not on edit, not for the Being, and the board routes are gone', async () => {
    const { fields, create, read, person, being, command } = await service();
    const { id } = await create({ acceptanceCriteria: '每条结论都有出处' });
    const noStage = '任务没有可以直接设置的阶段（stage）。状态由发生过的事推出来：认领、交接、等待、判定各有自己的命令；做完用 @task end 交代，取消由人操作。';
    expect(await person('items', 'POST', { ...fields, stage: 'in_progress' })).toEqual({ status: 400, body: { error: noStage } });
    for (const stage of ['todo', 'in_progress', 'review', 'done', 'cancelled']) {
      expect(await person(`items/${id}`, 'PATCH', { ...fields, stage })).toEqual({ status: 400, body: { error: noStage } });
      expect(await being(`items/${id}`, 'PATCH', { ...fields, stage })).toEqual({ status: 400, body: { error: noStage } });
      await expect(command('update', { ...fields, item_id: id, stage })).rejects.toThrow('任务没有可以直接设置的阶段（stage）');
    }
    await expect(command('create', { title: '直接建成已完成', stage: 'done' })).rejects.toThrow('任务没有可以直接设置的阶段（stage）');
    for (const route of ['items/batch', 'items/order']) expect(await person(route, 'POST', { id, ids: [id], before: '' })).toEqual({ status: 404, body: null });
    // An edit of the plan still works and changes nothing about where the task stands.
    expect((await person(`items/${id}`, 'PATCH', { ...fields, title: '写一份竞品调研' })).body).toMatchObject({ title: '写一份竞品调研', uiState: 'queued', label: '待认领' });
    expect(await read(id)).toMatchObject({ uiState: 'queued', label: '待认领', stateReason: '还没有人认领' });
    expect(await read(id)).not.toHaveProperty('closed');
  });
});

describe('the page', () => {
  const NOW = Date.UTC(2026, 10, 27, 9, 0, 0);

  it('shows the state and the word the task service gave for a real task, and derives them only for a sample task', () => {
    const data = workSample(NOW);
    const sample = data.items[0];
    const derived = workTaskView(data, sample);
    expect(sample).not.toHaveProperty('label');
    expect(derived.label).toBe(workUiStates[derived.state]);
    // A real task arrives as a view. Its values are shown as given, even where the page's own data would say otherwise.
    const given: WorkItemView = { ...sample, uiState: 'waiting_others', label: '服务给的词', nextActor: 'nobody', stateReason: '服务给的原因',
      criteriaCount: 0, verdictSummary: { pass: 0, return: 0, pending: 0, not_run: 0, undeterminable: 0, total: 0 } };
    expect(given.uiState).not.toBe(derived.state);
    expect(workTaskView(data, given)).toMatchObject({ state: 'waiting_others', label: '服务给的词', nextActor: 'nobody' });
    const mine: WorkItemView = { ...given, uiState: 'waiting_you', label: '等你', nextActor: 'you' };
    expect(workTaskView({ ...data, decisions: [] }, mine)).toMatchObject({ state: 'waiting_you', label: '等你', why: '服务给的原因' });
  });

  it('lists every task under one of the seven words, ordered by state', () => {
    const data = workSample(NOW);
    const tasks = data.items.map(row => workTaskView(data, row));
    expect(new Set(tasks.map(task => task.state))).toEqual(new Set(Object.keys(workUiStates)));
    for (const task of tasks) {
      const unowned = task.state === 'queued' && (!task.item.owner || task.item.owner.kind === 'unclaimed');
      expect(task.label).toBe(unowned ? '待认领' : workUiStates[task.state]);
    }
    expect(tasks.find(task => task.item.title === '整理上季度的客户反馈')!.label).toBe('待认领');
    expect(tasks.find(task => task.item.title === '写三月版本的发布说明')!.label).toBe('排队中');
    const order = (rows: typeof tasks) => rows.map(task => workUiStateOrder[task.state]);
    const open = workViewTasks(tasks, 'all', { state: 'open', owner: '', project: '', goal: '' });
    expect(order(open)).toEqual([...order(open)].sort((a, b) => a - b));
    expect(open.some(task => task.state === 'queued')).toBe(true);
    expect(open.some(task => task.state === 'done' || task.state === 'cancelled')).toBe(false);
  });
});
