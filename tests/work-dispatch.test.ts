import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentBridge } from '../desktop/main/agent-bridge/registry';
import { WorkNetwork } from '../desktop/main/portal/work-network';
import type { SceneTask, SubagentStep, WorkProject } from '../desktop/shared/types';
import type { WorkEvent } from '../desktop/shared/work';
import { endpoint, scene, scheduleFixture } from './work-schedule-fixture';

// S4: dispatch and execution. Who is responsible (a person, a Being, nobody yet) is kept apart from who is running the
// work; nothing starts without a check; a run whose executor went silent past the Being's grace period is read as failed.

const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

const minute = 60_000;
const noCheck = (id: string) => ({ ok: false, error: { code: 'forbidden_boundary', message: '这件事还没有检查项，先用 @task note 加至少一条再开工。' },
  next_action: `先用 @task note {"item_id":"${id}","checks":["…"]} 给它写检查项；不知道做成了长什么样，就先建一件子任务「弄清楚做成了长什么样」`, retryable: false });
/** What the Being reads when a command is refused. */
const refusal = (run: Promise<unknown>) => run.then(() => { throw new Error('the command was not refused'); }, (error: Error) => JSON.parse(error.message));

/**
 * The task service of the schedule fixture with one native executor, Codex, that this test plays. A run it was given
 * stays `running` until the test ends it. `group` is the process group the executor says it started for a run, when it
 * has one; `refuseCancel` makes it refuse to stop a run.
 */
async function service() {
  const fixture = await scheduleFixture();
  closers.push(fixture.close);
  // The fake clock: the machine's, run ahead by what `advance` was given. Everything that reads the time reads this one, the executor included.
  const machine = Date.now.bind(Date);
  let ahead = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => machine() + ahead);
  closers.push(() => clock.mockRestore());
  const advance = (ms: number) => { ahead += ms; };
  const native: SceneTask[] = [];
  const nativeProjects: WorkProject[] = [];
  const steps = new Map<string, SubagentStep[]>();
  const cancelled: string[] = [];
  const options: { group?: number; refuseCancel?: boolean } = {};
  fixture.network.bridge = new AgentBridge([{
    id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
    list: async () => ({ projects: nativeProjects, tasks: native }),
    start: async (directory, message) => {
      const nativeId = `n${native.length + 1}`;
      // As the real Codex does: every directory it runs in becomes a project of its own, named after the folder.
      let project = nativeProjects.find(row => row.directory === directory);
      if (!project) nativeProjects.push(project = { id: `codex_project_p${nativeProjects.length + 1}_0`, nativeId: `p${nativeProjects.length + 1}`, executor: 'codex', name: path.basename(directory), directory, createdAt: Date.now() });
      native.push({ id: `agent_codex_${nativeId}`, nativeId, executor: 'codex', projectId: project.id, workdir: directory, status: 'running', createdAt: Date.now(), sceneId: '', brief: message });
      steps.set(nativeId, [{ at: Date.now(), kind: 'started', input: message }]);
      return nativeId;
    },
    read: async nativeId => {
      const task = native.find(row => row.nativeId === nativeId)!;
      return { taskId: task.id, steps: [], turns: [{ task: { ...task, id: `${task.id}:turn` }, steps: steps.get(nativeId)! }] };
    },
    send: async () => {},
    cancel: async nativeId => {
      if (options.refuseCancel) throw new Error('executor is gone');
      cancelled.push(nativeId);
    },
    runGroup: () => options.group,
    close() {},
  }]);
  /** One 4-second patrol, run now. */
  const patrol = async () => { fixture.network.bridge!.invalidate(); await fixture.network.collectResults(); };
  /** The executor shows one more step of a run, at the fixture's clock. */
  const step = (taskId: string, output: string) => steps.get(native.find(row => row.id === taskId)!.nativeId!)!.push({ at: fixture.network.now(), kind: 'message', output });
  /** The executor ends a run and says so. */
  const report = async (taskId: string, status: SceneTask['status'], output: string) => {
    const task = native.find(row => row.id === taskId)!;
    step(taskId, output);
    Object.assign(task, { status, endedAt: fixture.network.now() });
    await patrol();
  };
  /** A task with one check that Codex is to run in an empty directory of its own. */
  const forCodex = { executor: 'codex', workdirPolicy: 'isolated' };
  const item = async (id: string) => (await fixture.stored()).items.find(row => row.id === id)!;
  const eventsOf = async (id: string, type?: WorkEvent['type']) => (await fixture.events(type)).filter(event => event.workId === id);
  return { ...fixture, advance, native, nativeProjects, cancelled, options, patrol, step, report, forCodex, item, eventsOf };
}

describe('the empty directory of a run is not a project (S6b 3)', () => {
  it('leaves it out of the projects the board lists, though the executor calls it one, and keeps the person\'s own', async () => {
    const { network, native, nativeProjects, forCodex, task, person, root } = await service();
    const alone = await task('写一个 hello.txt', forCodex);
    expect((await person(`items/${alone}/runs`, 'POST', { scene_id: scene.scene_id })).status).toBe(201);
    // The run got a directory of its own under <state>/runs, named by an ID, and the executor made that a project by that name.
    const [{ workdir }] = native;
    expect(path.dirname(workdir!)).toBe(path.join(await realpath(root), 'runs'));
    expect(nativeProjects.map(project => project.name)).toEqual([path.basename(workdir!)]);
    expect(nativeProjects[0].name).toMatch(/^[0-9a-f-]{36}$/);
    // The board's 项目 filter is this list: the ID is not in it, and the run belongs to no project.
    const first = await network.snapshot();
    expect(first.projects).toEqual([]);
    expect(first.tasks.find(row => row.id === native[0].id)).toMatchObject({ workdir });
    expect(first.tasks.find(row => row.id === native[0].id)!.projectId).toBeUndefined();

    // A directory the person added is listed once, under the name it has here, when the executor runs in it too.
    const directory = path.join(root, '活动报名');
    await mkdir(directory);
    const project = await (await network.handle(new Request('beings://desktop/api/subagent/projects', {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify({ directory }) }))).json();
    const inProject = await task('做报名页', { executor: 'codex', projectId: project.id });
    expect((await person(`items/${inProject}/runs`, 'POST', { scene_id: scene.scene_id })).status).toBe(201);
    expect(nativeProjects).toHaveLength(2);
    const second = await network.snapshot();
    expect(second.projects.map(row => [row.id, row.name])).toEqual([[project.id, '活动报名']]);
    expect(second.tasks.find(row => row.id === native[1].id)!.projectId).toBe(project.id);
  });
});

describe('dispatch without a project directory', () => {
  it('gives commands to register a project and attach it before retrying', async () => {
    const { atTask, command, inHand, native, root, item } = await service();
    const description = '长描述'.repeat(1000);
    const id = await inHand('做报名页', { executor: 'codex', description });
    const reply = await atTask('dispatch', { item_id: id, executor: 'codex' });
    expect(reply).toMatchObject({ ok: false, error: { code: 'invalid_argument', message: '请先为工作选择项目目录。' }, retryable: false });
    expect(reply.next_action).toContain('@work add-project {"directory":');
    expect(reply.next_action).not.toMatch(/@work add-project(?!\s*\{)/);
    expect(reply.next_action).not.toContain(description);
    const directory = path.join(root, '报名项目');
    const { project } = await command('add-project', { directory, create: true });
    const fields = await item(id);
    await command('update', { ...fields, item_id: id, projectId: project.id });
    expect(await atTask('dispatch', { item_id: id, executor: 'codex' })).toMatchObject({ ok: true });
    expect(native).toHaveLength(1);
  });
});

describe('1.1 开工拦: nothing starts without a check', () => {
  it('refuses every way a run starts, says what to do next, sends nothing to an executor and leaves the task as it was', async () => {
    const { native, forCodex, task, inHand, person, being, command, read, item, eventsOf, told } = await service();
    const id = await inHand('做报名页', { ...forCodex, acceptanceCriteria: '' });
    const before = await item(id);
    // The Being's command, the page's 开始, the page's handover to the Being, and a run the Being would do itself.
    expect(await refusal(command('run', { item_id: id }))).toEqual(noCheck(id));
    expect(await refusal(command('run', { item_id: id, executor: 'self' }))).toEqual(noCheck(id));
    expect(await person(`items/${id}/runs`, 'POST', { scene_id: scene.scene_id })).toEqual({ status: 409, body: noCheck(id) });
    expect(await being(`items/${id}/runs`, 'POST', { scene_id: scene.scene_id, executor: 'codex' })).toEqual({ status: 409, body: noCheck(id) });
    expect(await person(`items/${id}/dispatch`, 'POST', { scene_id: scene.scene_id, before: '' })).toEqual({ status: 409, body: noCheck(id) });
    // Nothing went out, and the task is where it was: no run, no launch, no event of one.
    expect(native).toEqual([]);
    expect(told).toEqual([]);
    expect(await item(id)).toEqual(before);
    expect(await read(id)).toMatchObject({ uiState: 'queued', label: '排队中', nextActor: 'being', stateReason: '还没有检查项，不能开工', runIds: [] });
    expect((await eventsOf(id)).map(event => event.type)).toEqual(['work_created', 'owner_changed']);

    // One check is enough, and the same command then starts it.
    await command('criteria', { item_id: id, text: '手机上能填完表单' });
    expect(await command('run', { item_id: id })).toMatchObject({ task_id: 'agent_codex_n1', executor: 'codex', reused: false });
    expect(native).toHaveLength(1);
    // A task a person owns is held to the same.
    const theirs = await task('订场地', { ...forCodex, acceptanceCriteria: '' });
    expect(await person(`items/${theirs}/runs`, 'POST', { scene_id: scene.scene_id })).toEqual({ status: 409, body: noCheck(theirs) });
    expect(native).toHaveLength(1);
  });

  it('does not let a rule that starts a task by itself get past it either', async () => {
    const { network, native, task, person, patrol, item, eventsOf, root } = await service();
    const directory = path.join(root, 'project');
    await mkdir(directory);
    const project = await (await network.handle(new Request('beings://desktop/api/subagent/projects', {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify({ directory }) }))).json();
    // A parent with no check that is to start by itself once its children are done, and its one child, done.
    const parent = await task('办年会', { projectId: project.id, acceptanceCriteria: '' });
    const child = await task('定场地', { projectId: project.id, parentId: parent });
    expect((await person(`items/${child}/complete`, 'POST', { source: 'human_confirmed' })).status).toBe(200);
    expect((await person(`items/${parent}/automation`, 'POST', { scene_id: scene.scene_id, wakeup: { kind: 'children_done', executor: 'codex', instruction: '接着办' } })).status).toBe(200);
    await patrol();
    await patrol();
    expect(native).toEqual([]);
    // The rule stopped at the first try and says why (S5a 1.4); tests/work-task-surface.test.ts follows it from there.
    expect(await item(parent)).toMatchObject({ runIds: [], wakeup: { status: 'failed', error: '自动开跑停下：这件事还没有检查项' } });
    expect((await eventsOf(parent)).some(event => event.type === 'run_started')).toBe(false);
  });
});

describe('1.2 a refusal says what to do next', () => {
  it('names the run that is still out and how to look at it, and says the request can be repeated', async () => {
    const { native, forCodex, inHand, command, person, read } = await service();
    const id = await inHand('做报名页', forCodex);
    const { task_id: taskId } = await command('run', { item_id: id });
    const out = { error: '已有运行尚未结束。', next_action: `等 ${taskId} 的回报再派：用 @work results ${id} 看它交回了什么，用 @work ${taskId} 看它做到哪了`, retryable: true };
    // The same request again is answered with the launch it already made. A new request for the task while that run is out is refused.
    expect(await command('run', { item_id: id })).toMatchObject({ task_id: taskId, status: 'started', reused: true });
    expect(await refusal(command('run', { item_id: id, request_id: 'again' }))).toEqual(out);
    expect(await person(`items/${id}/runs`, 'POST', { scene_id: scene.scene_id, request_id: 'page' })).toEqual({ status: 409, body: out });
    expect(await person(`items/${id}/dispatch`, 'POST', { scene_id: scene.scene_id, before: '' })).toEqual({ status: 409, body: out });
    expect(native).toHaveLength(1);
    expect(await read(id)).toMatchObject({ uiState: 'doing', activeRun: { taskId }, runIds: [taskId] });
  });

  it('says a handover to the Being that has changed can be asked for again', async () => {
    const { native, forCodex, task, person, command } = await service();
    const id = await task('做报名页', forCodex);
    const dispatch = (await person(`items/${id}/dispatch`, 'POST', { scene_id: scene.scene_id, before: '' })).body;
    expect(dispatch).toMatchObject({ id: expect.any(String) });
    const changed = await refusal(command('run', { item_id: id, dispatch_id: 'stale', executor: 'codex' }));
    expect(changed).toEqual({ error: 'Being 接管请求已变化，请重新交给 Being。', retryable: true,
      next_action: `这次的接管请求过期了或换了新的。用 @work ${id} 读任务上现在的 dispatch：有就带它的 id 重试，没有就不带 dispatch_id 重新 @work run` });
    expect(native).toEqual([]);
    // What it says to do works.
    expect(await command('run', { item_id: id, dispatch_id: dispatch.id, executor: 'codex' })).toMatchObject({ task_id: 'agent_codex_n1', reused: false });
    expect(native).toHaveLength(1);
  });
});

describe('1.3 an executor is not an owner', () => {
  const notAnOwner = { ok: false, error: { code: 'invalid_argument', message: '执行器不能当负责人：负责人只能是人、Being 或待认领，执行器只负责跑。' },
    next_action: '要让执行器做，用 @task dispatch（任务还是你负责）', retryable: false };

  it('refuses a handoff to an executor and says to use @work run; a person and a Being can be handed a task', async () => {
    const { inHand, command, person, read, eventsOf } = await service();
    const id = await inHand('做报名页');
    expect(await refusal(command('handoff', { item_id: id, to: { kind: 'executor', id: 'codex', display: 'Codex' }, reason: '交给 Codex 写' }))).toEqual(notAnOwner);
    expect(await person(`items/${id}/owner`, 'POST', { kind: 'executor', id: 'codex', reason: '交给 Codex 写' })).toEqual({ status: 400, body: notAnOwner });
    // The owner did not change and no change was recorded.
    expect((await read(id)).owner).toMatchObject({ kind: 'being', reason: '这件归我跟' });
    expect((await eventsOf(id, 'owner_changed'))).toHaveLength(1);
    await expect(command('handoff', { item_id: id, to: { kind: 'unclaimed' }, reason: '放回去' })).rejects.toThrow('to.kind 无效：只能交给 human（人）或 being。自己接手用 @task dispatch 派给自己（executor 填 self）。');
    expect(await command('handoff', { item_id: id, to: { kind: 'being', id: 't_other', display: '阿青' }, reason: '阿青更熟这一块' })).toMatchObject({ owner: { kind: 'being', id: 't_other', display: '阿青' } });
    expect(await command('handoff', { item_id: id, to: { kind: 'human', display: '泽平' }, reason: '要泽平自己定' })).toMatchObject({ owner: { kind: 'human', display: '泽平' }, nextActor: 'you' });
  });

  it('reads an item that a file from before gave to an executor as one nobody owns, without rewriting the file', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'work-dispatch-old-'));
    closers.push(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
    const file = path.join(root, 'work-projects', 'items', createHash('sha256').update(endpoint).digest('hex') + '.json');
    const old = (id: string, fields: object) => ({ id, title: id, description: '', projectId: '', executor: 'codex', priority: 'none', labels: [], dueDate: '', parentId: '',
      createdAt: 1, updatedAt: 1, runIds: [], artifacts: [], notes: [], owner: { kind: 'executor', id: 'codex', display: 'Codex', since: 5, reason: '交给 Codex 写' },
      ownerHistory: [{ kind: 'executor', id: 'codex', display: 'Codex', since: 5, reason: '交给 Codex 写' }], ...fields });
    const [checked, bare, theirs] = ['a', 'b', 'c'].map(last => `work_00000000-0000-4000-8000-00000000000${last}`);
    const saved = JSON.stringify({ since: 1, results: [], pending: [], items: [
      old(checked, { criteria: [{ id: 'crit_a', text: '表单能填', addedAt: 2, addedBy: 'human' }] }),
      old(bare, {}),
      { ...old(theirs, {}), owner: { kind: 'human', display: '泽平', since: 6 } },
    ] });
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, saved);
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, pid: 7, endpoint }), async () => { throw new Error('nothing is sent to Portal here'); });
    network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: false });
    network.sceneIds = () => [scene.scene_id];
    const get = async (route: string) => (await network.handle(new Request(`beings://desktop/api/work/${route}`, { headers: { 'X-Being-Endpoint': endpoint } }))).json();

    // Every way of reading it: one task, the list, the page's snapshot, the Being's board and 我在哪.
    const unowned = { kind: 'unclaimed', since: 5, reason: '交给 Codex 写' };
    expect(await get(`items/${checked}`)).toMatchObject({ owner: unowned, uiState: 'queued', label: '待认领', nextActor: 'nobody', stateReason: '还没有人认领' });
    expect(await get(`items/${bare}`)).toMatchObject({ owner: unowned, uiState: 'queued', nextActor: 'nobody', stateReason: '还没有检查项，不能开工' });
    expect((await get('items')).map((row: { owner: object }) => row.owner)).toEqual([unowned, unowned, { kind: 'human', display: '泽平', since: 6 }]);
    expect((await network.snapshot()).items!.map(row => row.owner?.kind)).toEqual(['unclaimed', 'unclaimed', 'human']);
    const board = JSON.parse(await network.context('board {"view":"unclaimed"}', undefined, scene.scene_id));
    expect(board.items.map((row: { id: string }) => row.id).sort()).toEqual([checked, bare]);
    expect(JSON.parse(await network.context('here', undefined, scene.scene_id))).not.toHaveProperty('held');
    // The file is the one that was there, byte for byte.
    expect(await readFile(file, 'utf8')).toBe(saved);
  });
});

describe('1.4 派给自己: a run the Being does itself', () => {
  it('starts no executor, records a run self_<uuid> that is 在做 for the Being, and ends it as done with @work end', async () => {
    const { native, told, inHand, command, read, item, eventsOf, finish } = await service();
    const id = await inHand('写调研');
    const run = await command('run', { item_id: id, executor: 'self' });
    expect(run).toMatchObject({ work_id: id, task_id: expect.stringMatching(/^self_[0-9a-f-]{36}$/), status: 'started', executor: 'self', reused: false,
      next_step: '这一次由你自己做，没有执行器在跑。做完或放下时用 @task end 交代去向，这次执行跟着结束。' });
    expect(native).toEqual([]);
    expect(told).toEqual([]);
    // The owner is who it was; the run is the item's and is out.
    expect(await read(id)).toMatchObject({ uiState: 'doing', label: '在做', nextActor: 'being', stateReason: 'Being 自己在做',
      owner: { kind: 'being', reason: '这件归我跟' }, runIds: [run.task_id], activeRun: { taskId: run.task_id } });
    expect((await item(id)).ownerHistory).toHaveLength(1);
    // The system wrote both ends of the run down: neither is the Being's own account of the work (S7b 1.3).
    expect((await eventsOf(id, 'run_started'))).toMatchObject([{ runId: run.task_id, title: '开始执行：Being 自己做', source: 'external_receipt', requestedBy: { kind: 'being' } }]);
    // While the Being is on it nothing else runs it, and the answer says why.
    expect(await refusal(command('run', { item_id: id, executor: 'self' }))).toEqual({ error: '已有运行尚未结束。', retryable: true,
      next_action: `这件任务你自己正在做（${run.task_id}）。先用 @task end 交代它的去向，再派给执行器` });
    expect(await refusal(command('run', { item_id: id, executor: 'codex', request_id: 'codex-too' }))).toMatchObject({ error: '已有运行尚未结束。', retryable: true });
    // A run of its own is not something to wait for: no executor will hand anything back.
    await expect(command('end', { item_id: id, outcome: 'waiting', run_id: run.task_id })).rejects.toThrow('是你自己在做的这一次');

    // It delivers, passes the check and says done: the run ends with it, as a success.
    await finish(id);
    const done = await item(id);
    expect(done.closed).toMatchObject({ outcome: 'done' });
    expect(done.activeRun).toBeUndefined();
    expect(done.executions).toMatchObject([{ resultId: run.task_id, taskId: run.task_id, executor: 'self', status: 'done' }]);
    expect((await eventsOf(id, 'run_finished'))).toMatchObject([{ runId: run.task_id, title: '执行结束：完成', source: 'external_receipt' }]);
    expect(await read(id)).toMatchObject({ uiState: 'done', label: '已做完' });
  });

  it('ends the run without calling it a failure when the Being puts the task down, waits, or hands it to a person', async () => {
    const { inHand, command, read, item, eventsOf } = await service();
    const put = await inHand('整理照片');
    const first = await command('run', { item_id: put, executor: 'self' });
    await command('end', { item_id: put, outcome: 'putback', reason: '先做更急的' });
    expect((await item(put)).executions).toMatchObject([{ taskId: first.task_id, executor: 'self', status: 'ended' }]);
    expect((await item(put)).activeRun).toBeUndefined();
    expect((await eventsOf(put, 'run_finished'))).toMatchObject([{ title: '执行结束：放下了，没做完' }]);
    // Not a failed run: the task is queued again for its owner, and it can be taken up once more.
    expect(await read(put)).toMatchObject({ uiState: 'queued', nextActor: 'being', stateReason: '放回排队：先做更急的' });
    const second = await command('run', { item_id: put, executor: 'self' });
    expect(second.task_id).not.toBe(first.task_id);
    await command('end', { item_id: put, outcome: 'waiting', at: Date.now() + 60 * minute, detail: '等照片传完' });
    expect((await item(put)).executions?.map(row => row.status)).toEqual(['ended', 'ended']);
    expect(await read(put)).toMatchObject({ uiState: 'waiting_others', label: '等别人' });

    const handed = await inHand('订会议室');
    const run = await command('run', { item_id: handed, executor: 'self' });
    await command('handoff', { item_id: handed, to: { kind: 'human', display: '泽平' }, reason: '要泽平自己订' });
    expect(await item(handed)).toMatchObject({ owner: { kind: 'human' }, executions: [{ taskId: run.task_id, status: 'ended' }] });
    expect((await item(handed)).activeRun).toBeUndefined();
    expect(await read(handed)).toMatchObject({ uiState: 'queued', nextActor: 'you', stateReason: '你负责，还没有开始' });
  });

  it('takes a task nobody owns for the Being (S5b 1.6.3: no claim is needed), and is refused on a task a person owns', async () => {
    const { native, task, command, person, item, read, eventsOf } = await service();
    const id = await task('订场地');
    expect((await item(id)).owner).toBeUndefined();
    // Giving an unclaimed task to itself is how the Being takes it: it owns the task from this run on.
    expect(await command('run', { item_id: id, executor: 'self' })).toMatchObject({ status: 'started', executor: 'self', task_id: expect.stringMatching(/^self_/) });
    expect(await item(id)).toMatchObject({ owner: { kind: 'being', reason: '派给自己，认领了这件任务' }, ownerHistory: [{ kind: 'being' }] });
    expect((await eventsOf(id)).map(event => [event.type, event.owner?.kind])).toEqual([['work_created', undefined], ['owner_changed', 'being'], ['run_started', undefined]]);
    expect(await read(id)).toMatchObject({ label: '在做', nextActor: 'being', stateReason: 'Being 自己在做' });

    // A task a person owns is not taken this way, and the refusal does not send the Being to a command it was never taught.
    const theirs = await task('订酒店');
    await person(`items/${theirs}/owner`, 'POST', { kind: 'human', display: '泽平', reason: '我自己订' });
    expect(await refusal(command('run', { item_id: theirs, executor: 'self' }))).toEqual({ ok: false, error: { code: 'forbidden_boundary', message: '这件任务的负责人是人，不能派给自己。' },
      next_action: '要接手，在对话里问人；人把它交给你以后再派给自己', retryable: false });
    // The page is a person: it cannot start the Being's own run for it, on a task nobody owns either.
    const unowned = await task('订车');
    expect(await person(`items/${unowned}/runs`, 'POST', { scene_id: scene.scene_id, executor: 'self' })).toEqual({ status: 403, body: { ok: false, error: { code: 'forbidden_boundary', message: '派给自己只能由 Being 自己来做。' } } });
    for (const untouched of [theirs, unowned]) expect((await item(untouched)).runIds).toEqual([]);
    expect((await item(unowned)).owner).toBeUndefined();
    expect(native).toEqual([]);
  });
});

describe('1.5 a run whose executor went silent is read as failed (D8)', () => {
  const lostReason = (minutes: number) => `执行器失联超过 ${minutes} 分钟`;
  /** A task the Being owns with a Codex run out. */
  const running = async (fixture: Awaited<ReturnType<typeof service>>, title = '做报名页') => {
    const id = await fixture.inHand(title, fixture.forCodex);
    const { task_id: taskId } = await fixture.command('run', { item_id: id });
    return { id, taskId: taskId as string };
  };

  it('is 在做 inside the grace period and failed past it, on every read and before any patrol; the owner stays', async () => {
    const fixture = await service();
    const { advance, read, command, item, person, task, native, cancelled } = fixture;
    const { id, taskId } = await running(fixture);
    const theirs = await task('订场地', fixture.forCodex);
    expect((await person(`items/${theirs}/owner`, 'POST', { kind: 'human', display: '泽平', reason: '我盯' })).status).toBe(200);
    expect((await person(`items/${theirs}/runs`, 'POST', { scene_id: scene.scene_id })).status).toBe(201);

    advance(14 * minute);
    expect(await read(id)).toMatchObject({ uiState: 'doing', label: '在做', nextActor: 'executor', stateReason: '执行器正在做' });
    expect(await read(theirs)).toMatchObject({ uiState: 'doing', nextActor: 'executor' });

    advance(minute + 1000);
    // The Being's task: still 在做, and now the Being's move. Failed is not a state word; the reason says the last run was lost.
    const lost = { uiState: 'doing', label: '在做', nextActor: 'being', stateReason: `上一次执行失联（${lostReason(15)}），等 Being 决定重跑还是要问` };
    expect(await read(id)).toMatchObject({ ...lost, owner: { kind: 'being', reason: '这件归我跟' } });
    expect((await fixture.network.snapshot()).items!.find(row => row.id === id)).toMatchObject(lost);
    // A person's task waits for the person.
    expect(await read(theirs)).toMatchObject({ uiState: 'waiting_you', label: '等你', nextActor: 'you', stateReason: `上一轮失败：${lostReason(15)}`, owner: { kind: 'human', display: '泽平' } });
    // All of that was read. Nothing has been written, stopped or killed: no patrol has run.
    expect(await item(id)).toMatchObject({ activeRun: { taskId }, ownerHistory: [{ kind: 'being' }] });
    expect((await item(id)).executions).toBeUndefined();
    expect((await fixture.events('run_finished'))).toEqual([]);
    expect(cancelled).toEqual([]);
    expect(native.map(row => row.status)).toEqual(['running', 'running']);
    // The Being's board and 我在哪 collect results before they answer, so they are a patrol too; they read the same sentence.
    expect((await command('board', { view: 'mine' })).items.find((row: { id: string }) => row.id === id)).toMatchObject({ label: '在做', nextActor: 'being', resume: { pickUp: lost.stateReason } });
    expect((await command('here')).text).toContain(`卡在谁：在做——${lost.stateReason}`);
    expect(await read(id)).toMatchObject({ ...lost, owner: { kind: 'being', reason: '这件归我跟' } });
  });

  it('counts from the last step the executor showed, not only from the submission', async () => {
    const fixture = await service();
    const { advance, read, patrol, step } = fixture;
    const { id, taskId } = await running(fixture);
    advance(10 * minute);
    step(taskId, '表单做了一半');
    await patrol();
    // 20 minutes after the submission, 10 after the last step.
    advance(10 * minute);
    await patrol();
    expect(await read(id)).toMatchObject({ uiState: 'doing', nextActor: 'executor', stateReason: '执行器正在做' });
    expect((await fixture.item(id)).executions).toBeUndefined();
    advance(5 * minute + 1000);
    expect(await read(id)).toMatchObject({ nextActor: 'being', stateReason: expect.stringContaining('上一次执行失联') });
  });

  it('follows graceMinutes as it is set for this Being', async () => {
    const fixture = await service();
    const { advance, read, person } = fixture;
    const { id } = await running(fixture);
    const set = async (value: number, reason?: string) => expect((await person('settings', 'PUT', { key: 'graceMinutes', value, reason })).status).toBe(200);
    await set(30, '这一批执行都很长');
    advance(16 * minute);
    expect(await read(id)).toMatchObject({ uiState: 'doing', nextActor: 'executor' });
    // Tightened, the same silence is past it at once, and the reason carries the number in force.
    await set(5);
    expect(await read(id)).toMatchObject({ nextActor: 'being', stateReason: `上一次执行失联（${lostReason(5)}），等 Being 决定重跑还是要问` });
    await set(20, '还是给长一点');
    expect(await read(id)).toMatchObject({ uiState: 'doing', nextActor: 'executor' });
    await set(1);
    expect(await read(id)).toMatchObject({ nextActor: 'being', stateReason: expect.stringContaining(lostReason(1)) });
  });

  it('has the patrol stop the run and write the failure down once, and lets the task be run again', async () => {
    const fixture = await service();
    const { advance, read, patrol, item, eventsOf, told, cancelled, native, command, stored } = fixture;
    const { id, taskId } = await running(fixture);
    await patrol();
    expect((await eventsOf(id, 'run_finished'))).toEqual([]);
    advance(15 * minute + 1000);
    await patrol();
    await Promise.all([patrol(), patrol()]);
    await patrol();

    // One failed run, one event with the reason, one report to the Being. The executor was asked to stop it, once.
    const finished = await eventsOf(id, 'run_finished');
    expect(finished).toMatchObject([{ runId: taskId, title: '执行结束：失败', detail: lostReason(15), source: 'external_receipt', actor: { kind: 'system', id: 'codex' }, wake: { class: 'failure' } }]);
    expect(cancelled).toEqual(['n1']);
    const saved = await item(id);
    expect(saved.executions).toMatchObject([{ taskId, executor: 'codex', status: 'failed', lost: true }]);
    // The executor took the stop and no process was this run's alone, so nothing is known to be left running.
    expect(saved.executions![0]).not.toHaveProperty('sideEffectsMayRemain');
    expect(saved.activeRun).toBeUndefined();
    expect(saved.owner).toMatchObject({ kind: 'being', reason: '这件归我跟' });
    expect(saved.ownerHistory).toHaveLength(1);
    const results = (await stored()).results.filter(row => row.taskId === taskId);
    expect(results).toMatchObject([{ id: expect.stringMatching(new RegExp(`^${taskId}:lost-\\d+$`)), status: 'failed', executor: 'codex', summary: lostReason(15), lost: true, workItemId: id }]);
    expect(told.filter(row => (row as { task_id?: string }).task_id === taskId)).toMatchObject([{ event_id: results[0].id, status: 'failed', summary: lostReason(15), event: { type: 'run_finished' } }]);
    expect(await read(id)).toMatchObject({ uiState: 'doing', nextActor: 'being', stateReason: `上一次执行失联（${lostReason(15)}），等 Being 决定重跑还是要问` });

    // The executor still lists the lost run as running. That does not hold the task: the Being runs it again, in a new session.
    expect(native[0].status).toBe('running');
    const again = await command('run', { item_id: id });
    expect(again).toMatchObject({ task_id: 'agent_codex_n2', executor: 'codex', reused: false });
    expect(await read(id)).toMatchObject({ uiState: 'doing', nextActor: 'executor', stateReason: '执行器正在做', activeRun: { taskId: 'agent_codex_n2' }, runIds: [taskId, 'agent_codex_n2'] });
  });

  it('marks the run when the executor would not stop it and no process was this run\'s alone, and 我在哪 says so under the checks', async () => {
    const fixture = await service();
    const { advance, patrol, item, read, command, eventsOf, options } = fixture;
    const { id, taskId } = await running(fixture);
    options.refuseCancel = true;
    advance(15 * minute + 1000);
    await patrol();
    expect((await item(id)).executions).toMatchObject([{ taskId, status: 'failed', lost: true, sideEffectsMayRemain: true }]);
    // The board reads it on the item; the Being reads it under the checks of 我在哪 and in the event.
    expect((await read(id)).executions).toMatchObject([{ sideEffectsMayRemain: true }]);
    const { text } = await command('here');
    expect(text.split('\n').slice(1, 4)).toEqual(['检查项（还没有成果）：', '1. 做出来能用：没判', '上一次执行：没能确认它已经完全停下，它也许还在后台改东西。']);
    expect(text.split('\n')[4]).toMatch(/^卡在谁：/);
    expect((await eventsOf(id, 'run_finished'))[0].detail).toBe('执行器失联超过 15 分钟。没能确认它已经完全停下，它也许还在后台改东西。');
    // A run that then ends cleanly takes the line away.
    options.refuseCancel = false;
    const again = await command('run', { item_id: id });
    await fixture.report(again.task_id, 'done', '做好了');
    expect((await command('here')).text).not.toContain('副作用');
  });
});

describe('1.5 收进程: what a lost run left running (D8-3)', () => {
  const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  /** The processes of a group that are still running. A killed child of this process stays listed as a zombie until Node reaps it. */
  const inGroup = (pgid: number) => execFileSync('ps', ['-axo', 'pid=,pgid=,stat='], { encoding: 'utf8' }).split('\n').map(line => line.trim().split(/\s+/))
    .filter(([, group, stat]) => Number(group) === pgid && !stat.startsWith('Z')).map(([pid]) => Number(pid));
  // Real time is read from `performance`: the fake clock of `service` moves Date.now.
  const until = async (met: () => boolean, what: string, limit = 5000) => {
    for (const started = performance.now(); !met();) {
      if (performance.now() - started > limit) throw new Error(`still waiting for ${what}`);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };

  it('kills the whole group that was this run\'s alone, cannot reach what left the group and says so, and touches nothing else', async () => {
    const fixture = await service();
    const { advance, patrol, item, command, options, root } = fixture;
    const work = path.join(root, 'executor');
    await mkdir(work);
    // A process of this test that has nothing to do with the run.
    const bystander = spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });
    // The executor this run alone got: a parent that leads its own group, a child in the group that ignores TERM and would write a file after
    // 6 seconds (the shape of heart-portal's process_manager.rs:1088), and a grandchild that left the group.
    const parent = spawn(process.execPath, ['-e', `
      const { spawn } = require('node:child_process');
      spawn('sh', ['-c', "trap '' TERM; (sleep 6; echo leaked > child.txt) & wait"], { stdio: 'ignore' });
      spawn(process.execPath, ['-e', "const away = require('node:child_process').spawn('sleep', ['60'], { detached: true, stdio: 'ignore' });"
        + "require('node:fs').writeFileSync('grandchild.pid', String(away.pid)); setInterval(() => {}, 1000);"], { stdio: 'ignore' });
      setInterval(() => {}, 1000);
    `], { cwd: work, detached: true, stdio: 'ignore' });
    const started = performance.now();
    let grandchild = 0;
    closers.push(() => { for (const pid of [bystander.pid!, grandchild]) if (pid && alive(pid)) process.kill(pid, 'SIGKILL'); });
    closers.push(() => { if (inGroup(parent.pid!).length) process.kill(-parent.pid!, 'SIGKILL'); });
    await until(() => existsSync(path.join(work, 'grandchild.pid')) && inGroup(parent.pid!).length >= 5, 'the executor and its children to be up');
    grandchild = Number(await readFile(path.join(work, 'grandchild.pid'), 'utf8'));
    // Parent, its sh, the subshell, the sleep and the child that started the grandchild are one group; the grandchild is not in it.
    expect(inGroup(parent.pid!)).toContain(parent.pid);
    expect(inGroup(parent.pid!)).not.toContain(grandchild);
    expect(alive(grandchild)).toBe(true);

    const id = await fixture.inHand('做报名页', fixture.forCodex);
    const { task_id: taskId } = await command('run', { item_id: id });
    options.group = parent.pid;
    advance(15 * minute + 1000);
    const patrolled = performance.now();
    await patrol();

    // The failure is written only after the group is gone: TERM, three seconds, then KILL for what ignored it.
    const failedAt = performance.now();
    expect((await item(id)).executions).toMatchObject([{ taskId, status: 'failed', lost: true, sideEffectsMayRemain: true }]);
    expect(failedAt - patrolled).toBeGreaterThanOrEqual(3000);
    await until(() => !inGroup(parent.pid!).length, 'the group to be gone', 1000);
    expect(performance.now() - failedAt).toBeLessThan(1000);
    // What left the group is out of reach. It is still running, which is what the mark says. Nothing else was touched.
    expect(alive(grandchild)).toBe(true);
    expect(alive(bystander.pid!)).toBe(true);
    // The child would have written its file 6 seconds after it started. It did not live to.
    await new Promise(resolve => setTimeout(resolve, Math.max(0, 7000 - (performance.now() - started))));
    expect(existsSync(path.join(work, 'child.txt'))).toBe(false);
    expect((await command('here')).text).toContain('上一次执行：没能确认它已经完全停下，它也许还在后台改东西。');
  }, 30_000);

  it('leaves no mark when the group that was this run\'s alone is gone with everything it started', async () => {
    const fixture = await service();
    const { advance, patrol, item, command, options } = fixture;
    const parent = spawn('sh', ['-c', 'sleep 60 & wait'], { detached: true, stdio: 'ignore' });
    closers.push(() => { if (inGroup(parent.pid!).length) process.kill(-parent.pid!, 'SIGKILL'); });
    await until(() => inGroup(parent.pid!).length >= 2, 'the executor to be up');
    const id = await fixture.inHand('做报名页', fixture.forCodex);
    await command('run', { item_id: id });
    options.group = parent.pid;
    advance(15 * minute + 1000);
    await patrol();
    expect(inGroup(parent.pid!)).toEqual([]);
    expect((await item(id)).executions).toMatchObject([{ status: 'failed', lost: true }]);
    expect((await item(id)).executions![0]).not.toHaveProperty('sideEffectsMayRemain');
  }, 15_000);
});

describe('1.5 / 1.6 a report that is not of the current run', () => {
  it('keeps a result that comes in after its run was called lost as late: the run stays failed, and what it handed back can be read', async () => {
    const fixture = await service();
    const { advance, patrol, report, item, read, eventsOf, stored, command, network } = fixture;
    const id = await fixture.inHand('做报名页', fixture.forCodex);
    const { task_id: taskId } = await command('run', { item_id: id });
    advance(15 * minute + 1000);
    await patrol();
    const failed = await read(id);
    expect(failed).toMatchObject({ nextActor: 'being', stateReason: expect.stringContaining('上一次执行失联') });

    // The executor was alive after all and hands its result back.
    await report(taskId, 'done', '报名页做好了，四个字段都能填');
    await patrol();
    const saved = await item(id);
    expect(saved.executions).toMatchObject([{ taskId, status: 'failed', lost: true }, { taskId, resultId: `${taskId}:turn`, status: 'done', late: true }]);
    // No delivery came of it, so no check has anything to be judged on, and the task reads as it did.
    expect(saved.executions![1]).not.toHaveProperty('deliveryVersion');
    expect(saved.latestDelivery).toBeUndefined();
    expect(saved.activeRun).toBeUndefined();
    expect(await read(id)).toMatchObject({ uiState: failed.uiState, nextActor: failed.nextActor, stateReason: failed.stateReason, verdictSummary: failed.verdictSummary });
    expect((await eventsOf(id, 'run_finished')).map(event => [event.title, event.detail])).toEqual([
      ['执行结束：失败', '执行器失联超过 15 分钟'], ['执行结束：完成', '这是较早一次执行的迟到结果，任务状态没有变。报名页做好了，四个字段都能填']]);
    expect((await eventsOf(id, 'delivery_ready'))).toEqual([]);
    // What it handed back is there to read.
    expect(JSON.parse(await network.context(`result ${taskId}:turn`, undefined, scene.scene_id))).toMatchObject({ taskId, status: 'done', summary: '报名页做好了，四个字段都能填', workItemId: id });
    // The run is no longer watched.
    expect((await stored()).lost).toEqual([]);
    expect((await stored()).pending).toEqual([]);
  });

  it('does not let a report with another run\'s ID end the current run or touch the checks', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'work-dispatch-stale-'));
    closers.push(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
    const runs: SceneTask[] = [];
    const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, pid: 7, endpoint }), async (url, init) => {
      if (String(url).endsWith('/api/subagent/results')) return Response.json({ delivered: true });
      const id = `sub_run${runs.length + 1}`;
      runs.push({ id, sceneId: JSON.parse(String(init?.body)).scene_id, status: 'running', createdAt: Date.now() });
      return Response.json({ task_id: id });
    });
    network.readTasks = async () => ({ endpoint, tasks: runs, subagentReady: true });
    network.readDetails = async (_endpoint, ids) => ids.map(taskId => ({ taskId, steps: [{ kind: 'message' as const, at: Date.now(), output: '做完了。' }] }));
    network.sceneIds = () => [scene.scene_id];
    await writeFile(path.join(root, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
    await writeFile(path.join(root, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture', events: true }));
    const send = async (route: string, method = 'GET', body?: unknown) => {
      const response = await network.handle(new Request(`beings://desktop/api/work/${route}`, { method, body: body === undefined ? undefined : JSON.stringify(body),
        headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json', 'X-Work-Actor': 'being', 'X-Work-Scene': scene.scene_id } }));
      return { status: response.status, body: await response.json() };
    };
    const id: string = (await send('items', 'POST', { title: '写调研', description: '', projectId: '', executor: 'internal', priority: 'none', labels: [], dueDate: '', parentId: '',
      workdirPolicy: 'isolated', acceptanceCriteria: '结论有出处\n不超过两页' })).body.id;
    await send(`items/${id}/owner`, 'POST', { kind: 'being', reason: '我来跟' });
    const start = async (requestId: string) => (await send(`items/${id}/runs`, 'POST', { scene_id: scene.scene_id, request_id: requestId })).body.task_id as string;

    // The first run delivered, and one of its two checks was passed on that delivery.
    const first = await start('first');
    Object.assign(runs[0], { status: 'done', endedAt: Date.now() });
    await network.collectResults();
    const before = (await send(`items/${id}`)).body;
    const judged = await send(`items/${id}/verdicts`, 'POST', { criterionId: before.criteria[0].id, result: 'pass', evidence: 'npm test，exit 0', source: 'verified' });
    expect(judged.status).toBe(201);
    // The second run is the current one.
    const second = await start('second');
    expect([first, second]).toEqual(['sub_run1', 'sub_run2']);
    const current = (await send(`items/${id}`)).body;
    expect(current).toMatchObject({ uiState: 'doing', nextActor: 'executor', activeRun: { taskId: second }, latestDelivery: { version: 1, runId: first },
      verdictSummary: { pass: 1, pending: 1, total: 2 } });

    // A report comes in under the first run's ID: a child of it that failed, and another that says done.
    runs.push({ id: 'sub_stale_failed', parentTaskId: first, sceneId: scene.scene_id, status: 'failed', createdAt: Date.now(), endedAt: Date.now(), error: '旧的那一轮报错了' },
      { id: 'sub_stale_done', parentTaskId: first, sceneId: scene.scene_id, status: 'done', createdAt: Date.now(), endedAt: Date.now() });
    await network.collectResults();
    await network.collectResults();
    const after = (await send(`items/${id}`)).body;
    // Both are kept, as late. Neither ended the current run, made a delivery, or changed what the checks say.
    expect(after.executions.filter((row: { late?: boolean }) => row.late)).toMatchObject([{ taskId: 'sub_stale_failed', status: 'failed', late: true }, { taskId: 'sub_stale_done', status: 'done', late: true }]);
    expect(after.executions.filter((row: { late?: boolean }) => row.late).some((row: object) => 'deliveryVersion' in row)).toBe(false);
    expect(after).toMatchObject({ uiState: 'doing', label: '在做', nextActor: 'executor', stateReason: '执行器正在做', activeRun: current.activeRun, latestDelivery: current.latestDelivery,
      verdictSummary: current.verdictSummary, criteria: current.criteria });
    const events = (await send(`events?workId=${id}&limit=500`)).body.data.events as WorkEvent[];
    const stale = events.filter(event => event.type === 'run_finished' && event.runId?.startsWith('sub_stale'));
    expect(stale.map(event => event.detail)).toEqual(['这是较早一次执行的迟到结果，任务状态没有变。旧的那一轮报错了', '这是较早一次执行的迟到结果，任务状态没有变。做完了。']);
    // A late failure wakes nobody.
    expect(stale.some(event => event.wake)).toBe(false);
    expect(events.filter(event => event.type === 'delivery_ready')).toHaveLength(1);

    // The current run's own report is what ends it.
    Object.assign(runs[1], { status: 'done', endedAt: Date.now() });
    await network.collectResults();
    expect((await send(`items/${id}`)).body).toMatchObject({ uiState: 'waiting_check', latestDelivery: { version: 2, runId: second } });
    expect((await send(`items/${id}`)).body).not.toHaveProperty('activeRun');
  });
});


describe('S7e callback dispatch', () => {
  it('both scene validation routes explain waiting', async () => {
    const { inHand, forCodex, person } = await service();
    const id = await inHand('等对话', forCodex);
    for (const action of ['automation', 'runs']) {
      const result = await person(`items/${id}/${action}`, 'POST', {});
      expect(result.body.next_action).toContain('@task end');
      expect(result.body.next_action).toContain('waiting');
    }
  });
  it('reconnects the task scene, rejects unavailable scenes, and keeps the current scene', async () => {
    const { network, inHand, forCodex, item, eventsOf } = await service();
    const id = await inHand('回报后继续', forCodex);
    const dispatch = (taskId: string, current?: string) => network.task(`dispatch ${JSON.stringify({ item_id: taskId, executor: 'codex' })}`, undefined, current).then(JSON.parse);
    const reply = await dispatch(id);
    expect(reply).toMatchObject({ ok: true, scene_notice: expect.stringContaining('按任务原来的对话') });
    expect((await item(id)).launches?.at(-1)?.sceneId).toBe(scene.scene_id);
    expect((await eventsOf(id)).some(event => event.actor.sceneId === scene.scene_id)).toBe(true);
    const missing = await inHand('对话已消失', forCodex);
    network.sceneIds = () => [];
    const refused = await dispatch(missing);
    expect(refused).toMatchObject({ ok: false, next_action: expect.stringContaining('@task end') });
    expect(refused.next_action).toContain('waiting');
    network.sceneIds = () => [scene.scene_id, 'current'];
    const current = await inHand('当前对话优先', forCodex);
    expect(await dispatch(current, 'current')).toMatchObject({ ok: true });
    expect((await item(current)).launches?.at(-1)?.sceneId).toBe('current');
  });
});
