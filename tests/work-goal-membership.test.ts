import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WorkItems } from '../desktop/main/portal/work-items';
import { workGoalNeedsConclusion, type WorkGoal, type WorkItemView } from '../desktop/shared/work';
import { taskCloseGoal, taskGoalManual, taskManual } from '../desktop/shared/work-task';
import { endpoint, scheduleFixture } from './work-schedule-fixture';

// SPEC-D1: a task names its goal (`goalId`), whatever project it is in or none. A directory only gives a goal to the
// tasks that are made in it. A goal is closed with one sentence on what came of it.

const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

type Reply = Record<string, any>;
const sameGoal = '子任务和父任务要属于同一个目标';

/** The task service with what these tests make over and over: goals, directories, and tasks said in as few fields as a test needs. */
async function service() {
  const fixture = await scheduleFixture();
  closers.push(fixture.close);
  const api = async (route: string, method = 'GET', body?: unknown) => {
    const response = await fixture.network.handle(new Request(`beings://desktop/api/${route}`, {
      method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: response.status, body: await response.json() as Reply };
  };
  const said = (title: string) => ({ title, outcome: `${title}，有个说法`, acceptanceCriteria: [], status: 'active' });
  /** A goal as the page makes one: the person says who pushes it (UX4 §1b). Here they do it themselves. */
  const goal = async (title: string) => (await api('work/goals', 'POST', { ...said(title), owner: { kind: 'human' } })).body as WorkGoal;
  /** Marks a goal done, with what came of it. */
  const close = (row: WorkGoal, conclusion = '查明了') => api(`work/goals/${row.id}`, 'PATCH', { ...said(row.title), status: 'done', conclusion });
  const project = async (name: string, goalId?: string) => {
    const directory = path.join(fixture.root, name);
    await mkdir(directory);
    return (await api('subagent/projects', 'POST', { directory, ...(goalId === undefined ? {} : { goalId }) })).body as { id: string; goalId?: string };
  };
  const fields = { description: '', projectId: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '', acceptanceCriteria: '做出来能用' };
  /** Makes a task. What is not said is not sent: `goalId` left out is the caller not saying. */
  const create = (title: string, input: object = {}) => api('work/items', 'POST', { ...fields, title, ...input });
  const made = async (title: string, input: object = {}) => {
    const reply = await create(title, input);
    expect(reply.status, JSON.stringify(reply.body)).toBe(201);
    return reply.body as WorkItemView;
  };
  /** Saves a task again as it is, with what is given changed. */
  const edit = async (id: string, input: object) => {
    const { title, description, projectId, executor, priority, labels, dueDate, parentId } = (await api(`work/items/${id}`)).body;
    return api(`work/items/${id}`, 'PATCH', { title, description, projectId, executor, priority, labels, dueDate, parentId, ...input });
  };
  const goalOf = async (id: string) => (await fixture.stored()).items.find(row => row.id === id)!.goalId;
  return { ...fixture, api, said, goal, close, project, create, made, edit, goalOf };
}

describe('§1.1 a task names its goal, and its project is another matter', () => {
  it('stands in each of the four ways: a goal and a project, a goal alone, a project alone, neither', async () => {
    const { goal, project, made, goalOf, api } = await service();
    const why = await goal('弄清要不要自建报表'), where = await project('reports');
    expect(where.goalId).toBeUndefined();
    const both = await made('写报表的导出', { goalId: why.id, projectId: where.id });
    const goalOnly = await made('查现成的报表工具', { goalId: why.id, workdirPolicy: 'none' });
    const projectOnly = await made('修报表页的样式', { projectId: where.id });
    const neither = await made('整理会议记录');
    expect([both, goalOnly, projectOnly, neither].map(item => [item.goalId, item.projectId]))
      .toEqual([[why.id, where.id], [why.id, ''], ['', where.id], ['', '']]);
    for (const item of [both, goalOnly, projectOnly, neither]) expect(await goalOf(item.id)).toBe(item.goalId);
    // The goal has the two that name it, in a project or not (§1.7).
    const told = (await api(`work/goals/${why.id}`)).body;
    expect(told).toMatchObject({ id: why.id, done: 0, total: 2, waiting: 0 });
    expect(told.tasks.map((task: Reply) => [task.id, task.projectId])).toEqual([[both.id, where.id], [goalOnly.id, '']]);
    // The directory gives its new tasks no goal, so it is not among the directories of this goal.
    expect(told.projects).toEqual([]);
  });

  it('counts the tasks that name the goal and no other: done of total, and how many wait for the person', async () => {
    const { goal, project, made, api, person } = await service();
    const why = await goal('把结算服务做稳'), other = await goal('把官网上线');
    const where = await project('billing', why.id);
    const first = await made('修税费算法'), second = await made('补一条回归测试', { projectId: where.id }), third = await made('写上线说明', { projectId: where.id, goalId: other.id });
    const fourth = await made('问财务要报表样例', { goalId: why.id });
    expect([first.goalId, second.goalId, third.goalId, fourth.goalId]).toEqual(['', why.id, other.id, why.id]);
    await person(`items/${second.id}/cancel`, 'POST', { reason: '不做了' });
    expect((await person(`items/${fourth.id}/waiting`, 'POST', { kind: 'human_decision', detail: '等你定用哪家' })).status).toBe(200);
    const told = (await api(`work/goals/${why.id}`)).body;
    // The cancelled one is in neither number; the one in the directory that names the other goal is not counted here at all.
    expect(told.tasks.map((task: Reply) => task.id)).toEqual([second.id, fourth.id]);
    expect({ done: told.done, total: told.total }).toEqual({ done: 0, total: 1 });
    expect((await api(`work/items/${fourth.id}`)).body).toMatchObject({ label: '等你', nextActor: 'you' });
    expect(told.waiting).toBe(1);
    expect((await api(`work/goals/${other.id}`)).body.tasks.map((task: Reply) => task.id)).toEqual([third.id]);
  });
});

describe('§1.2 a task below another is under the goal of the one above it', () => {
  it('takes the goal of the task above it when it says none, and is refused when it says another', async () => {
    const { goal, made, create } = await service();
    const why = await goal('弄清要不要自建报表'), other = await goal('把官网上线');
    const top = await made('比较两条路', { goalId: why.id });
    const below = await made('查现成的报表工具', { parentId: top.id });
    expect(below.goalId).toBe(why.id);
    // Saying the same goal is saying nothing new.
    expect((await made('估自建要多久', { parentId: top.id, goalId: why.id })).goalId).toBe(why.id);
    for (const goalId of [other.id, '']) {
      const refused = await create('问三个组怎么出报表', { parentId: top.id, goalId });
      expect(refused.status).toBe(400);
      expect(refused.body.error).toBe(sameGoal);
      expect(refused.body.next_action).toContain('不带 goalId');
    }
    // Below a task under no goal, a task is under none, and cannot name one.
    const loose = await made('整理会议记录');
    expect((await made('把录音转成文字', { parentId: loose.id })).goalId).toBe('');
    expect((await create('挑出要办的事', { parentId: loose.id, goalId: why.id })).body.error).toBe(sameGoal);
  });

  it('moves the tasks below it that have not ended, in the same write, when the goal of the one above changes', async () => {
    const { goal, made, edit, stored, person, items } = await service();
    const why = await goal('弄清要不要自建报表'), other = await goal('把官网上线');
    const top = await made('比较两条路', { goalId: why.id });
    const open = await made('查现成的报表工具', { parentId: top.id }), ended = await made('估自建要多久', { parentId: top.id });
    await made('问一家的报价', { parentId: open.id });
    await person(`items/${ended.id}/cancel`, 'POST', { reason: '不估了' });
    const goals = async () => Object.fromEntries((await stored()).items.map(row => [row.title, row.goalId]));
    expect(await goals()).toEqual({ 比较两条路: why.id, 查现成的报表工具: why.id, 估自建要多久: why.id, 问一家的报价: why.id });

    // One write: the file is written once for the change, with the goal of every open task under it already in it.
    const writes: string[][] = [];
    const update = items.update.bind(items);
    items.update = ((at: string, change: Parameters<typeof update>[1]) => update(at, data => {
      const value = change(data);
      writes.push(data.items.map(row => row.goalId));
      return value;
    })) as typeof items.update;
    expect((await edit(top.id, { goalId: other.id })).status).toBe(200);
    items.update = update as typeof items.update;
    expect(writes.filter(row => row.includes(other.id))[0]).toEqual([other.id, other.id, why.id, other.id]);
    // The one that had ended stays under the goal it was done for.
    expect(await goals()).toEqual({ 比较两条路: other.id, 查现成的报表工具: other.id, 估自建要多久: why.id, 问一家的报价: other.id });
    // Out of every goal, the same way.
    expect((await edit(top.id, { goalId: '' })).status).toBe(200);
    expect(await goals()).toEqual({ 比较两条路: '', 查现成的报表工具: '', 估自建要多久: why.id, 问一家的报价: '' });
    // A task below another cannot be moved by itself, and an edit that says nothing of the goal leaves it.
    const alone = await edit(open.id, { goalId: why.id });
    expect(alone).toMatchObject({ status: 400, body: { error: sameGoal } });
    expect((await edit(open.id, { title: '查现成的报表工具（三家）' })).status).toBe(200);
    expect((await stored()).items.find(row => row.id === open.id)!.goalId).toBe('');
  });

  it('gives a task that is put below another the goal of the one above it', async () => {
    const { goal, made, edit, goalOf } = await service();
    const why = await goal('弄清要不要自建报表');
    const top = await made('比较两条路', { goalId: why.id }), loose = await made('查现成的报表工具'), child = await made('问一家的报价', { parentId: loose.id });
    expect((await edit(loose.id, { parentId: top.id })).status).toBe(200);
    expect([await goalOf(loose.id), await goalOf(child.id)]).toEqual([why.id, why.id]);
  });
});

describe('§1.3 a goal that is named has to be there and open', () => {
  it('refuses a goal that does not exist and one that is done, saying which and why', async () => {
    const { goal, close, create, made, edit, goalOf } = await service();
    const done = await goal('弄清站内搜索要不要换'), open = await goal('弄清要不要自建报表');
    const before = await made('查搜索慢在哪一步', { goalId: done.id });
    expect((await close(done, '不换')).status).toBe(200);

    const missing = await create('估换一套要多久', { goalId: 'goal_nowhere' });
    expect(missing).toMatchObject({ status: 400, body: { error: '目标不存在：goal_nowhere。goalId 要填一个在做的目标的 id，不归任何目标就填空串。' } });
    const closed = await create('估换一套要多久', { goalId: done.id });
    expect(closed).toMatchObject({ status: 400, body: { error: `目标「弄清站内搜索要不要换」（${done.id}）已经做完，不能再往它下面放任务。要接着做，先把这个目标重新打开。` } });
    // The same on an edit, and the task is where it was.
    const loose = await made('整理会议记录', { goalId: open.id });
    for (const goalId of ['goal_nowhere', done.id]) {
      const refused = await edit(loose.id, { goalId });
      expect(refused.status).toBe(400);
      expect(refused.body.error).toContain(goalId);
    }
    expect(await goalOf(loose.id)).toBe(open.id);
    for (const goalId of [7, null, ['goal']]) expect((await create('估换一套要多久', { goalId })).status).toBe(400);
    // A task that was under the goal before it was done stays there, and is edited without being asked about it.
    expect((await edit(before.id, { title: '查搜索慢在哪一步（索引）' })).status).toBe(200);
    expect(await goalOf(before.id)).toBe(done.id);
    // And a task below it still comes under the same goal: it is the same piece of work.
    expect((await made('看索引多久重建一次', { parentId: before.id })).goalId).toBe(done.id);
  });
});

describe('§1.4 a file from before a task named its goal', () => {
  it('reads each task under the goal its project had, the same every time, writes that on the next write, and never asks the project again', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'work-goal-migration-'));
    closers.push(() => rm(root, { recursive: true, force: true, maxRetries: 3 }));
    const directory = path.join(root, 'items'), file = path.join(directory, `${createHash('sha256').update(endpoint).digest('hex')}.json`);
    const old = { description: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '', createdAt: 1, updatedAt: 1, runIds: [], artifacts: [], notes: [] };
    const legacy = { since: 1, pending: [], results: [], goals: [{ id: 'goal_a', title: '年会', outcome: '', acceptanceCriteria: [], status: 'active', version: 1, createdAt: 1, updatedAt: 1, history: [] }],
      items: [
        { ...old, id: 'work_in_goal_project', title: '订场地', projectId: 'proj_a' },
        { ...old, id: 'work_in_plain_project', title: '修打印机', projectId: 'proj_b' },
        { ...old, id: 'work_in_no_project', title: '整理会议记录', projectId: '' },
        { ...old, id: 'work_in_lost_project', title: '搬服务器', projectId: 'proj_gone' },
        // A task below one of the goal, in a directory with no goal: it reads by its own directory, like the rest.
        { ...old, id: 'work_below', title: '问报价', projectId: 'proj_b', parentId: 'work_in_goal_project' },
      ] };
    await mkdir(directory, { recursive: true });
    await writeFile(file, JSON.stringify(legacy));
    let projects = [{ id: 'proj_a', goalId: 'goal_a' as string | undefined }, { id: 'proj_b', goalId: undefined }], asked = 0;
    const store = () => new WorkItems(directory, async () => { asked++; return projects; });
    const expected = { work_in_goal_project: 'goal_a', work_in_plain_project: '', work_in_no_project: '', work_in_lost_project: '', work_below: '' };
    const goals = async (items: WorkItems) => Object.fromEntries((await items.read(endpoint)).items.map(row => [row.id, row.goalId]));

    // Read twice by one store, and once more by another: the same, and the file is as it was.
    const first = store();
    expect(await goals(first)).toEqual(expected);
    expect(await goals(first)).toEqual(expected);
    expect(await goals(store())).toEqual(expected);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(legacy);
    expect(JSON.stringify(legacy)).not.toContain('goalId');

    // The first write, of anything, saves the goal on every task.
    await first.update(endpoint, data => { data.items[2].title = '整理上周的会议记录'; });
    const saved = JSON.parse(await readFile(file, 'utf8'));
    expect(Object.fromEntries(saved.items.map((row: Reply) => [row.id, row.goalId]))).toEqual(expected);
    expect(saved.items.map(({ goalId, ...row }: Reply) => row)).toEqual(legacy.items.map(row => row.id === 'work_in_no_project' ? { ...row, title: '整理上周的会议记录' } : row));

    // From then on the task says it, and what its project gives new tasks is not read: the project changes, the tasks do not.
    asked = 0;
    projects = [{ id: 'proj_a', goalId: undefined }, { id: 'proj_b', goalId: 'goal_a' }];
    const later = store();
    expect(await goals(later)).toEqual(expected);
    expect(asked).toBe(0);
    await later.update(endpoint, data => { data.items[0].title = '订年会的场地'; });
    expect(await goals(store())).toEqual(expected);
    expect(asked).toBe(0);
  });
});

describe('§1.5 the goal of a directory is the one it gives the tasks that are made in it', () => {
  it('gives it to a task that says no goal, and gives way to what the task says, an empty goal too', async () => {
    const { goal, close, project, made } = await service();
    const why = await goal('把结算服务做稳'), other = await goal('把官网上线');
    const where = await project('billing', why.id);
    expect(where.goalId).toBe(why.id);
    expect((await made('修税费算法', { projectId: where.id })).goalId).toBe(why.id);
    expect((await made('写上线说明', { projectId: where.id, goalId: other.id })).goalId).toBe(other.id);
    expect((await made('顺手修个错别字', { projectId: where.id, goalId: '' })).goalId).toBe('');
    // A task below another takes the goal of the one above it, not the one of its directory.
    const top = await made('清理旧脚本', { projectId: where.id, goalId: '' });
    expect((await made('列出没人用的脚本', { parentId: top.id, projectId: where.id })).goalId).toBe('');
    // Once the goal is done the directory gives it to nothing more: a new task there is under no goal, and is made.
    expect((await close(why)).status).toBe(200);
    expect((await made('补一条回归测试', { projectId: where.id })).goalId).toBe('');
  });

  it('link-project sets that goal and brings the open tasks of the directory that are under no goal under it, and says how many', async () => {
    const { goal, project, made, command, person, stored, api } = await service();
    const why = await goal('把结算服务做稳'), other = await goal('把官网上线');
    const where = await project('billing'), elsewhere = await project('site');
    const loose = await made('修税费算法', { projectId: where.id }), below = await made('补一条回归测试', { projectId: where.id, parentId: loose.id });
    const named = await made('写上线说明', { projectId: where.id, goalId: other.id });
    const ended = await made('删旧的对账脚本', { projectId: where.id }), outside = await made('换首页的图', { projectId: elsewhere.id });
    await person(`items/${ended.id}/cancel`, 'POST', { reason: '不删了' });
    const before = (await stored()).items.map(row => row.updatedAt);

    const linked = await command('link-project', { project_id: where.id, goal_id: why.id });
    expect(linked).toMatchObject({ id: where.id, goalId: why.id, filled: 2 });
    const goals = Object.fromEntries((await stored()).items.map(row => [row.id, row.goalId]));
    // Filled: the two that were open and under none. Left: the one under another goal, the one that had ended, the one in another directory.
    expect(goals).toEqual({ [loose.id]: why.id, [below.id]: why.id, [named.id]: other.id, [ended.id]: '', [outside.id]: '' });
    // Nothing else of a task was touched.
    expect((await stored()).items.map(row => row.updatedAt)).toEqual(before);
    // Again: nothing is left to fill.
    expect(await command('link-project', { project_id: where.id, goal_id: why.id })).toMatchObject({ filled: 0 });
    // The route the page uses answers the same.
    expect((await api(`subagent/projects/${elsewhere.id}`, 'PATCH', { goalId: why.id })).body).toMatchObject({ id: elsewhere.id, goalId: why.id, filled: 1 });
  });

  it('is changed to another goal without a refusal, and the tasks that are under the first stay there', async () => {
    const { goal, close, project, made, command, api, goalOf } = await service();
    const first = await goal('把结算服务做稳'), second = await goal('把官网上线'), done = await goal('弄清站内搜索要不要换');
    const where = await project('billing', first.id);
    const task = await made('修税费算法', { projectId: where.id });
    expect(task.goalId).toBe(first.id);
    // Before SPEC-D1 this was refused with 409 「该项目已关联其他目标。」.
    const moved = await api(`subagent/projects/${where.id}`, 'PATCH', { goalId: second.id });
    expect(moved).toMatchObject({ status: 200, body: { id: where.id, goalId: second.id, filled: 0 } });
    expect(await goalOf(task.id)).toBe(first.id);
    expect((await made('写上线说明', { projectId: where.id })).goalId).toBe(second.id);
    // And back, by the command of the Being.
    expect(await command('link-project', { project_id: where.id, goal_id: first.id })).toMatchObject({ goalId: first.id, filled: 0 });
    // The goal has to be one that is open, like the goal of a task.
    await close(done);
    const refused = await api(`subagent/projects/${where.id}`, 'PATCH', { goalId: done.id });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain('已经做完');
    expect((await api(`subagent/projects/${where.id}`, 'PATCH', { goalId: 'goal_nowhere' })).body.error).toContain('目标不存在：goal_nowhere');
    // With no goal the directory gives none, and nothing is filled.
    const cleared = await api(`subagent/projects/${where.id}`, 'PATCH', { goalId: '' });
    expect(cleared).toMatchObject({ status: 200, body: { id: where.id, filled: 0 } });
    expect(cleared.body.goalId).toBeUndefined();
    expect((await made('补一条回归测试', { projectId: where.id })).goalId).toBe('');
  });
});

describe('§1.6 a goal is closed with what came of it', () => {
  it('refuses done with no conclusion, takes it with one, and keeps the conclusion as a version of the goal', async () => {
    const { goal, said, api } = await service();
    const why = await goal('弄清要不要自建报表');
    const fields = said(why.title);
    for (const conclusion of [undefined, '', '   \n']) {
      const refused = await api(`work/goals/${why.id}`, 'PATCH', { ...fields, status: 'done', ...(conclusion === undefined ? {} : { conclusion }) });
      expect(refused.status).toBe(400);
      expect(refused.body).toEqual({ error: workGoalNeedsConclusion, next_action: `带上结论再发一次：${taskCloseGoal(why.id)}`, retryable: false });
    }
    expect(workGoalNeedsConclusion).toBe('目标做完要写一句结论：成了什么，或者查明了什么');
    expect((await api(`work/goals/${why.id}`)).body).toMatchObject({ status: 'active', version: 1 });
    expect((await api(`work/goals/${why.id}`)).body).not.toHaveProperty('conclusion');
    // A new goal cannot be born done without one either.
    expect((await api('work/goals', 'POST', { ...said('弄清站内搜索要不要换'), owner: { kind: 'human' }, status: 'done' })).body.error).toBe(workGoalNeedsConclusion);

    const closed = await api(`work/goals/${why.id}`, 'PATCH', { ...fields, status: 'done', conclusion: '  买现成的：自建要六周，买的两天能接上。 ' });
    expect(closed.status).toBe(200);
    expect(closed.body).toMatchObject({ status: 'done', version: 2, conclusion: '买现成的：自建要六周，买的两天能接上。' });
    expect(closed.body.history.map((row: Reply) => [row.version, row.conclusion])).toEqual([[1, undefined], [2, '买现成的：自建要六周，买的两天能接上。']]);
    // Saying the same again is no new version; saying another conclusion is.
    expect((await api(`work/goals/${why.id}`, 'PATCH', { ...fields, status: 'done', conclusion: '买现成的：自建要六周，买的两天能接上。' })).body.version).toBe(2);
    // An edit of a done goal that says no conclusion keeps the one it has.
    expect((await api(`work/goals/${why.id}`, 'PATCH', { ...fields, outcome: '有一个能照着办的结论', status: 'done' })).body)
      .toMatchObject({ version: 3, conclusion: '买现成的：自建要六周，买的两天能接上。' });
    const amended = await api(`work/goals/${why.id}`, 'PATCH', { ...fields, outcome: '有一个能照着办的结论', status: 'done', conclusion: '买现成的，先签一年。' });
    expect(amended.body).toMatchObject({ version: 4, conclusion: '买现成的，先签一年。' });
    expect(amended.body.history.map((row: Reply) => row.conclusion)).toEqual([undefined, '买现成的：自建要六周，买的两天能接上。', '买现成的：自建要六周，买的两天能接上。', '买现成的，先签一年。']);
    for (const conclusion of [7, 'x'.repeat(2501)]) expect((await api(`work/goals/${why.id}`, 'PATCH', { ...fields, status: 'done', conclusion })).status).toBe(400);
  });

  it('opens a done goal again with no conclusion of its own, and keeps the old one among its versions', async () => {
    const { goal, close, said, api, made } = await service();
    const why = await goal('弄清要不要自建报表');
    expect((await close(why, '买现成的')).body).toMatchObject({ status: 'done', version: 2, conclusion: '买现成的' });
    expect((await api('work/items', 'POST', { title: '再问一家', description: '', projectId: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '', goalId: why.id })).status).toBe(400);

    const reopened = await api(`work/goals/${why.id}`, 'PATCH', { ...said(why.title), status: 'active' });
    expect(reopened.status).toBe(200);
    expect(reopened.body).toMatchObject({ status: 'active', version: 3 });
    expect(reopened.body).not.toHaveProperty('conclusion');
    expect(reopened.body.history.map((row: Reply) => [row.version, row.conclusion])).toEqual([[1, undefined], [2, '买现成的'], [3, undefined]]);
    // A conclusion said while opening it is not kept: an open goal has none.
    const again = await api(`work/goals/${why.id}`, 'PATCH', { ...said(why.title), status: 'active', conclusion: '还没查完' });
    expect(again.body).not.toHaveProperty('conclusion');
    expect(again.body.version).toBe(3);
    // It takes tasks again, and closing it again asks for a conclusion again: the old one does not stand in.
    expect((await made('再问一家', { goalId: why.id })).goalId).toBe(why.id);
    expect((await api(`work/goals/${why.id}`, 'PATCH', { ...said(why.title), status: 'done' })).body.error).toBe(workGoalNeedsConclusion);
    expect((await close(why, '还是买现成的，换了一家')).body).toMatchObject({ status: 'done', version: 4, conclusion: '还是买现成的，换了一家' });
  });
});

describe('§2 @task and @work on goals', () => {
  it('create and update take goal_id, and update with an empty one takes the task out of its goal', async () => {
    const { goal, project, command, atTask, goalOf, stored } = await service();
    const why = await goal('弄清要不要自建报表'), other = await goal('把官网上线');
    const where = await project('site', other.id);
    const fields = { description: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '' };
    // @work create: under a goal with no project; in a directory, under the goal the directory gives; in it and under none.
    const loose = await command('create', { ...fields, title: '查现成的报表工具', projectId: '', goal_id: why.id });
    const given = await command('create', { ...fields, title: '换首页的图', projectId: where.id });
    const none = await command('create', { ...fields, title: '顺手修个错别字', projectId: where.id, goal_id: '' });
    expect([loose.goalId, given.goalId, none.goalId]).toEqual([why.id, other.id, '']);
    // The same by @task, which answers ok:true.
    const made = await atTask('create', { ...fields, title: '估自建要多久', projectId: '', goal_id: why.id });
    expect(made).toMatchObject({ ok: true, goalId: why.id, projectId: '' });
    // update says only what changes: the rest of the task stays.
    expect(await atTask('update', { item_id: made.id, goal_id: '' })).toMatchObject({ ok: true, id: made.id, goalId: '', title: '估自建要多久' });
    expect(await goalOf(made.id)).toBe('');
    expect(await command('update', { item_id: made.id, goal_id: other.id })).toMatchObject({ id: made.id, goalId: other.id });
    expect((await stored()).items.find(row => row.id === made.id)).toMatchObject({ title: '估自建要多久', projectId: '', goalId: other.id });
    // A refusal is an answer of @task, and is thrown by @work.
    expect(await atTask('update', { item_id: made.id, goal_id: 'goal_nowhere' })).toMatchObject({ ok: false, error: { message: expect.stringContaining('目标不存在：goal_nowhere') } });
    await expect(command('update', { item_id: made.id, goal_id: 'goal_nowhere' })).rejects.toThrow('目标不存在：goal_nowhere');
    expect(await goalOf(made.id)).toBe(other.id);
  });

  it('note takes goal_id and workdir, and a task below another needs neither', async () => {
    const { goal, atTask, stored } = await service();
    const why = await goal('弄清要不要自建报表');
    const top = await atTask('note', { title: '查现成的报表工具', goal_id: why.id, workdir: 'none', checks: ['列出三家的价格和限制'] });
    expect(top.ok).toBe(true);
    const below = await atTask('note', { title: '问一家的报价', parent: top.item_id, checks: ['有一个数'] });
    const items = (await stored()).items;
    expect(items.map(row => [row.title, row.goalId, row.projectId, row.workdirPolicy])).toEqual([['查现成的报表工具', why.id, '', 'none'], ['问一家的报价', why.id, '', undefined]]);
    expect(below.ok).toBe(true);
    expect(await atTask('note', { title: '估自建要多久', goal_id: 'goal_nowhere', checks: ['有一个按周算的估计'] })).toMatchObject({ ok: false, error: { message: expect.stringContaining('目标不存在：goal_nowhere') } });
    expect(await atTask('note', { title: '估自建要多久', workdir: 'somewhere', checks: ['有一个按周算的估计'] }))
      .toMatchObject({ ok: false, error: { code: 'invalid_argument', message: 'workdir 只能是 project、isolated 或 none。' } });
    expect((await stored()).items).toHaveLength(2);
  });

  it('teaches it: the manual points to the page on goals, and that page says a goal and a project do not depend on each other', async () => {
    const { network } = await service();
    expect([...taskManual].length).toBeLessThanOrEqual(800);
    expect(taskManual.split('\n')[0]).toContain('目标看 @task help goal');
    expect(await network.task('help goal')).toBe(taskGoalManual);
    expect(taskGoalManual).toContain('目标和项目互不依赖');
    expect(taskGoalManual).toMatch(/"projectId":"proj_…"/);
    expect(taskGoalManual).toContain('这个目标下新建、没写项目的任务默认用它');
    expect(taskGoalManual).toMatch(/调研类目标的任务可以不要项目，workdir 设 none/);
    expect(taskGoalManual).toContain('关目标要写结论，成了什么或者查明了什么，不写会被拒：');
    // The whole way is in it, in order: a goal, two tasks with no project under it, each judged and ended, the goal closed with what came of it.
    const steps = taskGoalManual.split('\n').filter(line => line.startsWith('@task ')).map(line => line.split(' ')[1]);
    // UX4 §1b: after the way through, how a goal a person made and gave to nobody comes into the Being's name: asked for, then written down.
    expect(steps).toEqual(['create-goal', 'note', 'note', 'dispatch', 'verify', 'end', 'update-goal', 'goal', 'update', 'update-goal', 'archive', 'goals']);
    expect(taskGoalManual).toContain('@task unarchive {"goal_id":"goal_…"}');
    expect(taskGoalManual).toContain('@task delete {"goal_id":"goal_…"}');
    expect(taskGoalManual).toContain('人新建、没指定负责人的目标，你可以在对话里问一句要不要接，不要自己开工。');
    expect(JSON.parse(taskGoalManual.split('\n').filter(line => line.startsWith('@task update-goal {'))[1].slice('@task update-goal '.length))).toEqual({ goal_id: 'goal_…', owner: { kind: 'being' } });
    for (const line of taskGoalManual.split('\n').filter(row => row.startsWith('@task note '))) expect(JSON.parse(line.slice('@task note '.length))).toMatchObject({ workdir: 'none', goal_id: 'goal_…' });
  });

  it('goes the way the page on goals shows, command for command', async () => {
    const { atTask, network, stored } = await service();
    const example = (verb: string, nth = 0) => JSON.parse(taskGoalManual.split('\n').filter(line => line.startsWith(`@task ${verb} {`))[nth].slice(`@task ${verb} `.length));

    // A goal.
    const goal = await atTask('create-goal', example('create-goal'));
    expect(goal).toMatchObject({ ok: true, title: '弄清要不要自建报表', status: 'active', version: 1 });
    expect(goal.id).toMatch(/^goal_/);
    // Two tasks under it, in no project and with no directory to work in.
    const tasks: string[] = [];
    for (const nth of [0, 1]) {
      const noted = await atTask('note', { ...example('note', nth), goal_id: goal.id });
      expect(noted).toMatchObject({ ok: true, title: example('note', nth).title });
      tasks.push(noted.item_id);
    }
    expect((await stored()).items.map(row => [row.goalId, row.projectId, row.workdirPolicy])).toEqual([[goal.id, '', 'none'], [goal.id, '', 'none']]);
    const open = await atTask(`goal ${goal.id}`) as Reply;
    expect(open).toMatchObject({ ok: true, id: goal.id, status: 'active', done: 0, total: 2 });
    expect(open.tasks.map((task: Reply) => task.id)).toEqual(tasks);

    // Closing it with no conclusion is refused, with the command to send instead, ready to copy.
    const bare = await atTask('update-goal', { goal_id: goal.id, status: 'done' });
    expect(bare).toEqual({ ok: false, error: { code: 'invalid_argument', message: workGoalNeedsConclusion },
      next_action: `带上结论再发一次：@task update-goal {"goal_id":"${goal.id}","status":"done","conclusion":"成了什么，或者查明了什么"}`, retryable: false });
    const copied = bare.next_action.slice(bare.next_action.indexOf('@task update-goal ') + '@task update-goal '.length);
    expect(JSON.parse(copied)).toEqual({ goal_id: goal.id, status: 'done', conclusion: '成了什么，或者查明了什么' });
    expect((await atTask(`goal ${goal.id}`)).status).toBe('active');

    // Each task: the Being does it itself, judges its one check with evidence, and says it is done.
    for (const id of tasks) {
      expect(await atTask('dispatch', { ...example('dispatch'), item_id: id })).toMatchObject({ ok: true, item_id: id });
      expect(await atTask('verify', { ...example('verify'), item_id: id })).toMatchObject({ ok: true, item_id: id });
      expect(await atTask('end', { ...example('end'), item_id: id })).toMatchObject({ ok: true, item_id: id, label: '已做完', outcome: 'done' });
    }

    // With the conclusion, in the words of the page, it closes.
    const said = example('update-goal');
    const closed = await atTask('update-goal', { ...said, goal_id: goal.id });
    expect(closed).toMatchObject({ ok: true, id: goal.id, status: 'done', version: 2, conclusion: '买现成的：自建要六周，买的两天能接上' });
    // The goal answers with its two tasks, both done, and what came of it.
    const read = JSON.parse(await network.task(`goal ${goal.id}`));
    expect(read).toMatchObject({ ok: true, id: goal.id, title: '弄清要不要自建报表', status: 'done', conclusion: '买现成的：自建要六周，买的两天能接上', done: 2, total: 2, waiting: 0 });
    expect(read.tasks.map((task: Reply) => [task.id, task.label, task.projectId])).toEqual(tasks.map(id => [id, '已做完', '']));
    expect(read.projects).toEqual([]);
    // The same goal by @work, which the page of the manual does not use.
    expect(JSON.parse(await network.context(`goal ${goal.id}`))).toMatchObject({ id: goal.id, conclusion: read.conclusion, tasks: read.tasks });
    // Every goal, and a task taken out of its goal.
    expect(await atTask('goals')).toMatchObject({ ok: true, goals: [{ id: goal.id, status: 'done', conclusion: read.conclusion }] });
    expect(await atTask('update', { ...example('update'), item_id: tasks[1] })).toMatchObject({ ok: true, id: tasks[1], goalId: '' });
    expect((await atTask(`goal ${goal.id}`)).tasks.map((task: Reply) => task.id)).toEqual([tasks[0]]);
    // A goal that is not there says so.
    expect(await atTask('goal goal_nowhere')).toMatchObject({ ok: false });
  });
});

describe('UX9 goal archive and delete', () => {
  it('archives and unarchives without changing completion, and records one event for each action', async () => {
    const { goal, project, made: makeTask, api, stored } = await service();
    const target = await goal('把新版官网上线');
    const where = await project('site-archived', target.id);
    const archived = await api(`work/goals/${target.id}`, 'PATCH', { archived: true });
    expect(archived).toMatchObject({ status: 200, body: { id: target.id, status: 'active', archivedAt: expect.any(Number) } });
    expect(await makeTask('归档后新建的任务', { projectId: where.id })).toMatchObject({ projectId: where.id, goalId: '' });
    const restored = await api(`work/goals/${target.id}`, 'PATCH', { archived: false });
    expect(restored).toMatchObject({ status: 200, body: { id: target.id, status: 'active' } });
    expect(restored.body.archivedAt).toBeUndefined();
    const events = (await stored()).events!.filter(event => event.cause?.ref === target.id && ['archived', 'unarchived'].includes(event.cause.what || ''));
    expect(events.map(event => [event.cause?.what, event.source, event.title])).toEqual([
      ['archived', 'human_confirmed', '归档目标：把新版官网上线'],
      ['unarchived', 'human_confirmed', '取消归档目标：把新版官网上线'],
    ]);
  });

  it('refuses deleting a goal with any task and leaves both unchanged', async () => {
    const { goal, made, api, stored } = await service();
    const why = await goal('把结算服务做稳');
    const task = await made('核对月底账单', { goalId: why.id });
    const reply = await api(`work/goals/${why.id}`, 'DELETE');
    const message = '这个目标下面有 1 件任务，删了就看不出它们是为什么做的。可以归档：从列表里收起来，随时能拿回来。';
    expect(reply).toMatchObject({ status: 409, body: { error: message, next_action: expect.stringContaining('@task archive'), retryable: false } });
    expect((await stored()).goals).toContainEqual(expect.objectContaining({ id: why.id }));
    expect((await stored()).items).toContainEqual(expect.objectContaining({ id: task.id, goalId: why.id }));
    expect((await stored()).events!.filter(event => event.cause?.ref === why.id && event.cause.what === 'deleted')).toEqual([]);
  });

  it('deletes a goal with no task, clears project defaults, and records the delete event', async () => {
    const { goal, project, api, stored } = await service();
    const why = await goal('弄清要不要自建报表');
    const where = await project('reports-delete', why.id);
    expect(where.goalId).toBe(why.id);
    expect(await api(`work/goals/${why.id}`, 'DELETE')).toMatchObject({ status: 200, body: { id: why.id, deleted: true } });
    expect((await stored()).goals).not.toContainEqual(expect.objectContaining({ id: why.id }));
    const snapshot = await api('subagent/tasks');
    expect(snapshot.body.projects.find((row: Reply) => row.id === where.id)?.goalId).toBeUndefined();
    expect((await stored()).events!.filter(event => event.cause?.ref === why.id && event.cause.what === 'deleted'))
      .toMatchObject([{ source: 'human_confirmed', title: '删除目标：弄清要不要自建报表' }]);
  });

  it('answers the Being archive, unarchive and delete actions, including next_action when delete is refused', async () => {
    const { atTask, made, stored } = await service();
    const goal = await atTask('create-goal', { title: '整理发布流程', outcome: '发布能照着做', acceptanceCriteria: [], status: 'active' });
    expect(await atTask('archive', { goal_id: goal.id })).toMatchObject({ ok: true, id: goal.id, archivedAt: expect.any(Number) });
    expect(await atTask('unarchive', { goal_id: goal.id })).toMatchObject({ ok: true, id: goal.id });
    expect((await atTask('unarchive', { goal_id: goal.id })).archivedAt).toBeUndefined();
    const blocked = await atTask('create-goal', { title: '核对发布结果', outcome: '上线无误', acceptanceCriteria: [], status: 'active' });
    await made('检查线上版本', { goalId: blocked.id });
    expect(await atTask('delete', { goal_id: blocked.id })).toMatchObject({ ok: false,
      error: { message: '这个目标下面有 1 件任务，删了就看不出它们是为什么做的。可以归档：从列表里收起来，随时能拿回来。' },
      next_action: expect.stringContaining('@task archive') });
    expect(await atTask('delete', { goal_id: goal.id })).toMatchObject({ ok: true, id: goal.id, deleted: true });
    const events = (await stored()).events!.filter(event => event.cause?.ref === goal.id);
    expect(events.map(event => [event.title, event.source])).toEqual([
      ['归档目标：整理发布流程', 'self_report'], ['取消归档目标：整理发布流程', 'self_report'], ['删除目标：整理发布流程', 'self_report'],
    ]);
  });
});
