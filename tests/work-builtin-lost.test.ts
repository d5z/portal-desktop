import { afterEach, describe, expect, it, vi } from 'vitest';
import { publicSceneTasks } from '../desktop/main/portal/subagent-tasks';
import type { SceneTask, SubagentStep } from '../desktop/shared/types';
import type { WorkEvent } from '../desktop/shared/work';
import { scheduleMessage } from '../desktop/shared/work-schedule-message';
import { stripScenePortalNotice } from '../desktop/shared/scene-portal-context';
import { stripWorkHere } from '../desktop/shared/work-here-block';
import { endpoint, hereItem, scene, scheduleFixture } from './work-schedule-fixture';

// S4b: the built-in executor's side of D8. Portal says whether something a run it stopped may still be running, and the
// task service files that with the run. A built-in run that shows nothing for the grace period is read as failed like a
// native one, also while Portal cannot be read at all.
// S4c: the Being is told of such a run in the chat, once, by whichever of the client and Portal gets to it first.

const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

const minute = 60_000;
const lostReason = '执行器失联超过 15 分钟';
const mayRemain = '没能确认它已经完全停下，它也许还在后台改东西。';
const lostMessage = scheduleMessage('lost', '写调研', `${lostReason}。${mayRemain}`);
const lostState = { uiState: 'doing', label: '在做', nextActor: 'being', stateReason: `上一次执行失联（${lostReason}），等 Being 决定重跑还是要问` };

/**
 * The task service of the schedule fixture with the built-in executor, played by this test: `runs` is Portal's ledger
 * as the desktop reads it and `steps` what Portal recorded of each run. While `portal.reachable` is false neither can be
 * read. `asked` is every request the task service made to Portal.
 *
 * The Being's chat is down until a test says `unreachable(false)`: a send into it is refused and is no turn. The tests of
 * S4b are about what the patrol writes down, and that is the same whether or not the Being hears of it.
 */
async function service() {
  const fixture = await scheduleFixture();
  closers.push(fixture.close);
  fixture.unreachable(true);
  // The fake clock: the machine's, run ahead by what `advance` was given. Everything that reads the time reads this one.
  const machine = Date.now.bind(Date);
  let ahead = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => machine() + ahead);
  closers.push(() => clock.mockRestore());
  const advance = (ms: number) => { ahead += ms; };
  const runs: SceneTask[] = [];
  const steps = new Map<string, SubagentStep[]>();
  const portal = { reachable: true };
  const asked: string[] = [];
  (fixture.network as unknown as { fetcher: typeof fetch }).fetcher = async (url, init) => {
    const route = new URL(String(url)).pathname;
    asked.push(route);
    if (route === '/api/subagent/results') return Response.json({ delivered: true });
    const input = JSON.parse(String(init?.body));
    const [, parent] = /^\/api\/subagent\/tasks\/(sub_\w+)\/messages$/.exec(route) || [];
    const id = `sub_run${runs.length + 1}`;
    runs.push({ id, ...(parent ? { parentTaskId: parent } : {}), sceneId: input.scene_id || scene.scene_id, status: 'running', createdAt: Date.now(), brief: '写调研' });
    steps.set(id, [{ at: Date.now(), kind: 'started', input: input.brief || input.message }]);
    return Response.json({ task_id: id });
  };
  fixture.network.readTasks = async () => ({ endpoint, tasks: portal.reachable ? runs : [], subagentReady: portal.reachable });
  fixture.network.readDetails = async (_endpoint, ids) => portal.reachable ? ids.map(taskId => ({ taskId, steps: steps.get(taskId) || [] })) : [];
  fixture.network.sceneIds = () => [scene.scene_id];
  /** One 4-second patrol, run now, and every turn it started in the chat run to its end. */
  const patrol = async () => { await fixture.network.collectResults(); await fixture.settled(); };
  /** A task the Being owns with a built-in run out. */
  const running = async (title = '写调研') => {
    const id = await fixture.inHand(title, { executor: 'internal', workdirPolicy: 'isolated' });
    const { task_id: taskId } = await fixture.command('run', { item_id: id });
    return { id, taskId: taskId as string };
  };
  /** Portal records one more step of a run, at the fixture's clock. */
  const step = (taskId: string, output: string) => steps.get(taskId)!.push({ at: Date.now(), kind: 'message', output });
  /** Portal writes down how a run ended. */
  const end = (taskId: string, status: SceneTask['status'], more: Partial<SceneTask> = {}) => Object.assign(runs.find(row => row.id === taskId)!, { status, endedAt: Date.now(), ...more });
  const item = async (id: string) => (await fixture.stored()).items.find(row => row.id === id)!;
  const eventsOf = async (id: string, type?: WorkEvent['type']) => (await fixture.events(type)).filter(event => event.workId === id);
  /** What the client itself said in the chat, without 我在哪 in front. */
  const heard = () => fixture.clientSent().map(message => stripWorkHere(stripScenePortalNotice(message)));
  /** The Being as it answers being told of a lost run: it asks the person what to do, which accounts for the task. */
  const asks = (id: string) => fixture.behave(() => fixture.command('end', { item_id: id, outcome: 'ask', question: '上一次执行失联了，重跑吗？',
    options: [{ id: 'rerun', label: '重跑', consequence: '再起一次执行' }, { id: 'stop', label: '先不跑', consequence: '等你看过再说' }] }));
  /** The wake of the event that says the run is lost. */
  const lostWake = async (id: string) => (await eventsOf(id, 'run_finished')).find(event => event.cause?.ref?.endsWith(':lost'))!.wake!;
  return { ...fixture, advance, runs, portal, asked, patrol, running, step, end, item, eventsOf, heard, asks, lostWake };
}

describe('1.4 what Portal says a stopped built-in run may have left running', () => {
  it('reads side_effects_may_remain of a ledger row only when it is true', () => {
    const row = { scene_id: scene.scene_id, status: 'interrupted', created_ms: 1, ended_ms: 2 };
    const tasks = publicSceneTasks({ tasks: [{ ...row, task_id: 'sub_left', side_effects_may_remain: true }, { ...row, task_id: 'sub_clean', side_effects_may_remain: false },
      { ...row, task_id: 'sub_older' }, { ...row, task_id: 'sub_null', side_effects_may_remain: null }] }, new Set([scene.scene_id]));
    expect(tasks.map(task => [task.id, task.sideEffectsMayRemain])).toEqual([['sub_left', true], ['sub_clean', undefined], ['sub_older', undefined], ['sub_null', undefined]]);
    expect(tasks[1]).not.toHaveProperty('sideEffectsMayRemain');
  });

  it('files it with the run: on the record and the result, in the event, under the checks of 我在哪', async () => {
    const { running, end, patrol, item, read, command, eventsOf, stored } = await service();
    const { id, taskId } = await running();
    // Portal restarted under the run and could not confirm that what it started is gone.
    end(taskId, 'interrupted', { sideEffectsMayRemain: true });
    await patrol();
    const [record] = (await item(id)).executions!;
    expect(record).toMatchObject({ taskId, executor: 'internal', status: 'interrupted', sideEffectsMayRemain: true });
    // Portal reported the run's end. Nobody called it lost.
    expect(record).not.toHaveProperty('lost');
    expect((await stored()).results.filter(row => row.taskId === taskId)).toMatchObject([{ id: taskId, status: 'interrupted', sideEffectsMayRemain: true, workItemId: id }]);
    // The run said nothing itself, so the event's sentence stands alone.
    expect((await eventsOf(id, 'run_finished')).map(event => event.detail)).toEqual([mayRemain]);
    expect((await read(id)).executions).toMatchObject([{ sideEffectsMayRemain: true }]);
    const { text } = await command('here');
    expect(text.split('\n').slice(1, 4)).toEqual(['检查项（还没有成果）：', '1. 做出来能用：没判', '上一次执行：没能确认它已经完全停下，它也许还在后台改东西。']);

    // A run Portal stopped and found nothing left of takes the line away.
    const again = await command('run', { item_id: id });
    end(again.task_id, 'timeout');
    await patrol();
    const records = (await item(id)).executions!;
    expect(records).toMatchObject([{ taskId }, { taskId: again.task_id, status: 'timeout' }]);
    expect(records[1]).not.toHaveProperty('sideEffectsMayRemain');
    expect((await command('here')).text).not.toContain('副作用');
  });
});

describe('1.4 a built-in run that went silent is read as failed (D8)', () => {
  it('counts from the last step Portal recorded, is failed past the grace period on every read, and is written down once by the patrol', async () => {
    const { running, advance, step, patrol, read, item, command, eventsOf, stored, asked, runs } = await service();
    const { id, taskId } = await running();
    await patrol();
    advance(10 * minute);
    step(taskId, '查了一半');
    await patrol();
    // 20 minutes after the start, 10 after the last step.
    advance(10 * minute);
    await patrol();
    expect(await read(id)).toMatchObject({ uiState: 'doing', nextActor: 'executor', stateReason: '执行器正在做' });
    expect((await item(id)).executions).toBeUndefined();

    advance(5 * minute + 1000);
    // Read before any patrol wrote it down.
    expect(await read(id)).toMatchObject(lostState);
    expect((await item(id)).executions).toBeUndefined();
    await patrol();
    await Promise.all([patrol(), patrol()]);
    const saved = await item(id);
    // No process is known to be gone: they are Portal's to stop.
    expect(saved.executions).toMatchObject([{ taskId, executor: 'internal', status: 'failed', lost: true, sideEffectsMayRemain: true }]);
    expect(saved.executions).toHaveLength(1);
    expect(saved.activeRun).toBeUndefined();
    expect(saved.owner).toMatchObject({ kind: 'being', reason: '这件归我跟' });
    expect((await stored()).results.filter(row => row.taskId === taskId)).toMatchObject([{ id: `${taskId}:lost`, status: 'failed', executor: 'internal', summary: lostReason, lost: true,
      sideEffectsMayRemain: true, sceneId: scene.scene_id, workItemId: id }]);
    expect(await eventsOf(id, 'run_finished')).toMatchObject([{ runId: taskId, title: '执行结束：失败', detail: `${lostReason}。${mayRemain}`, actor: { kind: 'system', id: 'internal' } }]);
    expect(await read(id)).toMatchObject(lostState);
    expect((await command('here')).text).toContain('上一次执行：没能确认它已经完全停下，它也许还在后台改东西。');
    // Portal was asked for the launch and nothing since: the run was not stopped from here.
    expect(asked).toEqual(['/api/subagent/tasks']);

    // Portal still lists the lost run as running. That does not hold the task: the Being runs it again.
    expect(runs[0].status).toBe('running');
    const again = await command('run', { item_id: id });
    expect(again.task_id).toBe('sub_run2');
    expect(await read(id)).toMatchObject({ uiState: 'doing', nextActor: 'executor', activeRun: { taskId: 'sub_run2' }, runIds: [taskId, 'sub_run2'] });
  });

  it('goes on counting while Portal cannot be read, and keeps what Portal hands back afterwards as a late result', async () => {
    const { running, advance, patrol, read, item, eventsOf, stored, portal, end, asked } = await service();
    const { id, taskId } = await running();
    await patrol();
    // Portal is gone, and with it the ledger: the run is not in it and nothing new shows.
    portal.reachable = false;
    advance(14 * minute);
    await patrol();
    expect(await read(id)).toMatchObject({ uiState: 'doing', nextActor: 'executor', stateReason: '执行器正在做' });
    advance(minute + 1000);
    expect(await read(id)).toMatchObject(lostState);
    await patrol();
    await patrol();
    expect((await item(id)).executions).toMatchObject([{ taskId, status: 'failed', lost: true, sideEffectsMayRemain: true }]);
    expect((await item(id)).executions).toHaveLength(1);
    expect(asked).toEqual(['/api/subagent/tasks']);

    // Portal is back. It stopped what the run left and reports the run interrupted, with nothing left running.
    portal.reachable = true;
    end(taskId, 'interrupted');
    await patrol();
    await patrol();
    const saved = await item(id);
    expect(saved.executions).toMatchObject([{ taskId, status: 'failed', lost: true, sideEffectsMayRemain: true }, { taskId, status: 'interrupted', late: true }]);
    expect(saved.executions).toHaveLength(2);
    // The late result changed nothing about the task and woke nobody.
    expect(await read(id)).toMatchObject(lostState);
    const finished = await eventsOf(id, 'run_finished');
    expect(finished.map(event => [event.title, event.detail])).toEqual([['执行结束：失败', `${lostReason}。${mayRemain}`], ['执行结束：中断', '这是较早一次执行的迟到结果，任务状态没有变。']]);
    expect(finished[1].wake).toBeUndefined();
    expect((await stored()).results.filter(row => row.taskId === taskId).map(row => row.id)).toEqual([`${taskId}:lost`, taskId]);
  });

  it('gives a lost run no delivery when it turns out to have finished', async () => {
    const { running, advance, patrol, read, item, eventsOf, portal, end, step } = await service();
    const { id, taskId } = await running();
    await patrol();
    portal.reachable = false;
    advance(15 * minute + 1000);
    await patrol();
    portal.reachable = true;
    step(taskId, '调研写完了');
    end(taskId, 'done');
    await patrol();
    expect((await item(id)).executions).toMatchObject([{ status: 'failed', lost: true }, { status: 'done', late: true }]);
    expect((await item(id)).executions![1]).not.toHaveProperty('deliveryVersion');
    expect(await read(id)).toMatchObject(lostState);
    expect(await read(id)).not.toHaveProperty('latestDelivery');
    expect(await eventsOf(id, 'delivery_ready')).toEqual([]);
  });

  it('does not count a run from before this process first saw it out', async () => {
    const { running, advance, patrol, read, item, portal } = await service();
    const { id } = await running();
    // No patrol has seen the run yet, as after a restart of the desktop, and Portal is not up.
    portal.reachable = false;
    advance(40 * minute);
    expect(await read(id)).toMatchObject({ uiState: 'doing', nextActor: 'executor' });
    await patrol();
    expect((await item(id)).executions).toBeUndefined();
    advance(15 * minute + 1000);
    expect(await read(id)).toMatchObject(lostState);
  });

  it('files a lost follow-up under its task while the ledger that links it to the first run cannot be read', async () => {
    const { running, advance, patrol, item, portal, end, step, network } = await service();
    const { id, taskId } = await running();
    step(taskId, '第一版写好了');
    end(taskId, 'done');
    await patrol();
    const response = await network.handle(new Request(`beings://desktop/api/subagent/tasks/${taskId}/messages`, {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify({ message: '把出处补上' }) }));
    expect({ status: response.status, body: await response.json() }).toEqual({ status: 200, body: { task_id: 'sub_run2' } });
    expect(await item(id)).toMatchObject({ activeRun: { taskId: 'sub_run2' }, runIds: [taskId] });
    await patrol();
    portal.reachable = false;
    advance(15 * minute + 1000);
    await patrol();
    expect((await item(id)).executions).toMatchObject([{ taskId, status: 'done' }, { taskId: 'sub_run2', status: 'failed', lost: true, sideEffectsMayRemain: true }]);
    expect((await item(id)).executions![1]).not.toHaveProperty('late');
    expect(await item(id)).not.toHaveProperty('activeRun');
  });
});

describe('1.3 the Being is told of a lost built-in run, once (S4c)', () => {
  it('is told in the chat when the run is first called lost, not again by a later patrol, and not again when Portal comes back with the run interrupted', async () => {
    const { running, advance, patrol, portal, end, unreachable, asks, heard, sent, lostWake, network, eventsOf, item, asked, logged } = await service();
    unreachable(false);
    const { id, taskId } = await running();
    asks(id);
    await patrol();
    // Portal is gone. The chat is not: it goes to Heart without Portal.
    portal.reachable = false;
    advance(14 * minute);
    await patrol();
    expect(heard()).toEqual([]);
    advance(minute + 1000);
    await patrol();
    expect(heard()).toEqual([lostMessage]);
    expect(lostMessage).toBe('【排程】执行失联：『写调研』。执行器失联超过 15 分钟。没能确认它已经完全停下，它也许还在后台改东西。');
    // The message came with 我在哪 of the task whose run it is, and that was the only turn.
    expect(sent.map(hereItem)).toEqual([id]);
    expect(await lostWake(id)).toMatchObject({ class: 'failure', sceneId: scene.scene_id, at: expect.any(Number) });
    expect((await lostWake(id)).error).toBeUndefined();
    expect((await item(id)).executions).toMatchObject([{ taskId, status: 'failed', lost: true, sideEffectsMayRemain: true }]);

    // Patrols go on, also past the time a failed telling would be tried again at. Nothing more is said.
    for (let round = 0; round < 3; round++) {
      advance(31_000);
      await patrol();
    }
    await Promise.all([patrol(), patrol()]);
    expect(heard()).toEqual([lostMessage]);

    // Portal is back. Before it reports the run interrupted it asks, and is answered that the Being knows.
    expect(await network.interrupted(taskId)).toBe('told');
    expect(await network.interrupted(taskId)).toBe('told');
    portal.reachable = true;
    end(taskId, 'interrupted');
    await patrol();
    advance(31_000);
    await patrol();
    // What Portal wrote down of the run is kept as an event that wakes nobody.
    const finished = await eventsOf(id, 'run_finished');
    expect(finished.map(event => event.title)).toEqual(['执行结束：失败', '执行结束：中断']);
    expect(finished[1].wake).toBeUndefined();
    expect((await item(id)).executions).toMatchObject([{ lost: true }, { taskId, status: 'interrupted', late: true }]);
    expect(heard()).toEqual([lostMessage]);
    expect(sent).toHaveLength(1);
    // Nothing went to the Being through Portal either: the launch is all Portal was asked for.
    expect(asked).toEqual(['/api/subagent/tasks']);
    expect(logged.filter(row => row.context === 'schedule').map(row => JSON.parse(row.detail))).toEqual([{ event: 'lost-message-sent', sceneId: scene.scene_id, itemId: id, taskId }]);
  });

  it('leaves the telling to Portal when Portal asks before the chat took the message', async () => {
    const { running, advance, patrol, portal, end, unreachable, heard, sent, lostWake, network, eventsOf } = await service();
    const { id, taskId } = await running();
    await patrol();
    portal.reachable = false;
    advance(15 * minute + 1000);
    // Heart cannot be reached either: the message is not taken, and will be tried again.
    await patrol();
    expect(sent).toEqual([]);
    expect(await lostWake(id)).toMatchObject({ error: expect.stringContaining('没能在对话里告诉 Being'), retryAt: expect.any(Number) });
    expect((await lostWake(id)).at).toBeUndefined();

    // Portal is back first and asks. The Being was not told, so Portal tells it.
    expect(await network.interrupted(taskId)).toBe('tell');
    unreachable(false);
    advance(31_000);
    await patrol();
    portal.reachable = true;
    end(taskId, 'interrupted');
    await patrol();
    advance(31_000);
    await patrol();
    expect(heard()).toEqual([]);
    expect(sent).toEqual([]);
    expect((await eventsOf(id, 'run_finished')).map(event => event.title)).toEqual(['执行结束：失败', '执行结束：中断']);
    // Portal asks again when its report did not get through. The answer is the same.
    expect(await network.interrupted(taskId)).toBe('tell');
  });

  it('says nothing of a loss it calls after Portal took the telling', async () => {
    const { running, advance, patrol, portal, unreachable, asks, sent, network, item } = await service();
    unreachable(false);
    const { id, taskId } = await running();
    asks(id);
    await patrol();
    advance(14 * minute);
    // Portal restarted under the run and reports it. Its ledger is not read here before the grace period is over.
    expect(await network.interrupted(taskId)).toBe('tell');
    portal.reachable = false;
    advance(minute + 1000);
    await patrol();
    advance(31_000);
    await patrol();
    expect((await item(id)).executions).toMatchObject([{ taskId, status: 'failed', lost: true }]);
    expect(sent).toEqual([]);
  });

  it('tries again until the chat takes the message, and then stops', async () => {
    const { running, advance, patrol, portal, unreachable, asks, heard, lostWake } = await service();
    const { id } = await running();
    asks(id);
    await patrol();
    portal.reachable = false;
    advance(15 * minute + 1000);
    await patrol();
    // Not before its time.
    unreachable(false);
    advance(20_000);
    await patrol();
    expect(heard()).toEqual([]);
    advance(11_000);
    await patrol();
    expect(heard()).toEqual([lostMessage]);
    expect(await lostWake(id)).toMatchObject({ at: expect.any(Number) });
    expect((await lostWake(id)).error).toBeUndefined();
    advance(31_000);
    await patrol();
    expect(heard()).toEqual([lostMessage]);
  });

  it('does not call a run lost to the Being once Portal has reported how it ended', async () => {
    const { running, advance, patrol, end, step, unreachable, sent, item } = await service();
    const { id, taskId } = await running();
    await patrol();
    // Portal is up and the run shows nothing: lost, and the chat is down.
    advance(15 * minute + 1000);
    await patrol();
    expect((await item(id)).executions).toMatchObject([{ taskId, status: 'failed', lost: true }]);
    // The run finishes after all. Portal reports that to the Being itself, as it does every end of a built-in run.
    step(taskId, '调研写完了');
    end(taskId, 'done');
    await patrol();
    unreachable(false);
    advance(31_000);
    await patrol();
    expect((await item(id)).executions).toMatchObject([{ lost: true }, { status: 'done', late: true }]);
    expect(sent).toEqual([]);
  });
});
