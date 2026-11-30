import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WorkNetwork } from '../desktop/main/portal/work-network';
import { taskGoalManual } from '../desktop/shared/work-task';
import { workGoalNeedsOwner, type WorkEvent, type WorkGoal, type WorkItemView } from '../desktop/shared/work';

// SPEC-UX4 §1b. A goal has someone who pushes it. What a person does to a goal or a task on the page is written down as
// an update each, which the Being reads with `@work events` and sees counted in 我在哪. Only an update after which the
// goal or the task is the Being's wakes the Being.

const endpoint = 'https://fixture.test/alice/';
const scene = 'desktop-main';
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true, maxRetries: 3 }))); });

/** The task service on a store in a temporary directory, and Portal as a list of what it was told. `portal` answers the telling. */
async function service(portal: () => Response = () => Response.json({ delivered: true })) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'work-ux4-'));
  roots.push(root);
  const told: { scene_id: string; event_id: string; title: string; event?: { type: string; cause?: object } }[] = [];
  const network = new WorkNetwork(() => 'beings://desktop/', () => ({ directory: root, pid: 7, endpoint }), async (url, init) => {
    if (!String(url).endsWith('/api/subagent/results')) throw new Error(`unexpected Portal request: ${url}`);
    told.push(JSON.parse(String(init?.body)));
    return portal();
  });
  network.readTasks = async () => ({ endpoint, tasks: [], subagentReady: false });
  network.sceneIds = () => [scene];
  await writeFile(path.join(root, '.portal-ready.json'), JSON.stringify({ pid: 7, nonce: 'fixture' }));
  await writeFile(path.join(root, '.portal-work.json'), JSON.stringify({ pid: 7, nonce: 'fixture', port: 4321, token: 'fixture', events: true }));

  const send = async (route: string, method: string, body: unknown, asBeing: boolean) => {
    const response = await network.handle(new Request(`beings://desktop/api/work/${route}`, {
      method, headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json', ...(asBeing ? { 'X-Work-Actor': 'being', 'X-Work-Scene': scene } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body) }));
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  /** What the page sends: no actor header, so the task service takes it for the person. */
  const person = (route: string, method = 'GET', body?: unknown) => send(route, method, body, false);
  const being = (route: string, method = 'GET', body?: unknown) => send(route, method, body, true);
  const command = async (verb: string, input: object = {}) => JSON.parse(await network.context(`${verb} ${JSON.stringify(input)}`, undefined, scene));
  /** Every update, as `@work events` gives them to the Being. */
  const events = async (): Promise<WorkEvent[]> => (await command('events', { limit: 500 })).events;
  /** The updates a person's change wrote, once the telling that was started with them has been tried. */
  const byPerson = async () => {
    await vi.waitFor(async () => { if ((await events()).some(event => event.wake && !event.wake.at && !event.wake.error)) throw new Error('a wake is still on its way'); });
    return (await events()).filter(event => event.cause?.by === 'human');
  };
  const goalFields = (title: string) => ({ title, outcome: `${title}，有个说法`, acceptanceCriteria: [], status: 'active' });
  const goal = async (title: string, kind: 'human' | 'being' | 'unclaimed', more: object = {}) => {
    const reply = await person('goals', 'POST', { ...goalFields(title), owner: { kind }, ...more });
    expect(reply.status, JSON.stringify(reply.body)).toBe(201);
    return reply.body as WorkGoal;
  };
  const task = async (title: string, more: object = {}) => {
    const reply = await person('items', 'POST', { title, description: '', projectId: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '', acceptanceCriteria: '做出来能用', ...more });
    expect(reply.status, JSON.stringify(reply.body)).toBe(201);
    return reply.body as WorkItemView;
  };
  return { network, told, person, being, command, events, byPerson, goalFields, goal, task };
}

describe('UX4 §1b a goal has someone who pushes it', () => {
  it('refuses a new goal that does not say who, and one that names a kind there is not', async () => {
    const { person, goalFields, events } = await service();
    expect(await person('goals', 'POST', goalFields('弄清要不要自建报表'))).toEqual({ status: 400, body: { error: workGoalNeedsOwner } });
    const wrong = await person('goals', 'POST', { ...goalFields('弄清要不要自建报表'), owner: { kind: 'executor' } });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toContain('owner.kind 只能是');
    expect((await person('goals')).body).toEqual([]);
    expect(await events()).toEqual([]);
  });

  it('writes one update for a new goal whoever pushes it, all three in @work events, and wakes the Being only for the one that is its own', async () => {
    const { goal, byPerson, told, person } = await service();
    const mine = await goal('把新版官网上线', 'human');
    const beings = await goal('把结算服务做稳', 'being', { scene_id: scene });
    const nobodys = await goal('弄清客服要不要上自动回复', 'unclaimed');
    expect([mine, beings, nobodys].map(row => row.owner.kind)).toEqual(['human', 'being', 'unclaimed']);
    for (const row of [mine, beings, nobodys]) expect(row.history).toMatchObject([{ version: 1, owner: { kind: row.owner.kind } }]);

    const written = await byPerson();
    expect(written.map(event => [event.type, event.title, event.cause, event.detail])).toEqual([
      ['goal_created', '新建目标：把新版官网上线', { kind: 'goal', ref: mine.id, by: 'human', what: 'created' }, '由人推进'],
      ['goal_created', '新建目标：把结算服务做稳', { kind: 'goal', ref: beings.id, by: 'human', what: 'created' }, '由 Being 推进'],
      ['goal_created', '新建目标：弄清客服要不要上自动回复', { kind: 'goal', ref: nobodys.id, by: 'human', what: 'created' }, '先放着，还没有人推进。要不要接，在对话里问一句，不要自己开工。'],
    ]);
    expect(written.every(event => event.actor.kind === 'human' && event.source === 'human_confirmed')).toBe(true);
    // Only the Being's: told in the chat the page was beside, by the path an answered decision card takes.
    expect(written.map(event => !!event.wake)).toEqual([false, true, false]);
    expect(written[1].wake).toEqual({ class: 'needs_you', sceneId: scene, at: expect.any(Number) });
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ event_id: written[1].id, scene_id: scene, title: '新建目标：把结算服务做稳',
      event: { type: 'goal_created', cause: { kind: 'goal', ref: beings.id, by: 'human', what: 'created' } } });
    // The page reads the same updates.
    expect(((await person('events?limit=500')).body.data.events as WorkEvent[]).filter(event => event.type === 'goal_created')).toHaveLength(3);
  });

  it('writes exactly one update that wakes when a goal goes from the person to the Being, and keeps who it was in the versions of the goal', async () => {
    const { goal, person, goalFields, byPerson, told } = await service();
    const made = await goal('把新版官网上线', 'human');
    const handed = await person(`goals/${made.id}`, 'PATCH', { ...goalFields(made.title), owner: { kind: 'being' }, scene_id: scene, expectedVersion: 1 });
    expect(handed).toMatchObject({ status: 200, body: { version: 2, owner: { kind: 'being', since: expect.any(Number) } } });
    expect(handed.body.history.map((row: WorkGoal['history'][number]) => [row.version, row.owner.kind])).toEqual([[1, 'human'], [2, 'being']]);

    const written = await byPerson();
    expect(written.map(event => [event.type, event.cause?.what, !!event.wake])).toEqual([['goal_created', 'created', false], ['goal_updated', 'owner', true]]);
    expect(written[1]).toMatchObject({ title: '目标换了负责人：把新版官网上线', detail: '由 Being 推进', owner: { kind: 'being' }, wake: { class: 'needs_you', sceneId: scene, at: expect.any(Number) } });
    expect(told.map(row => row.event_id)).toEqual([written[1].id]);

    // Taken back: written down, and nobody is woken. Saved again with nothing changed: nothing is written.
    expect((await person(`goals/${made.id}`, 'PATCH', { ...goalFields(made.title), owner: { kind: 'human' } })).body).toMatchObject({ version: 3, owner: { kind: 'human' } });
    expect((await person(`goals/${made.id}`, 'PATCH', goalFields(made.title))).body).toMatchObject({ version: 3, owner: { kind: 'human' } });
    const after = await byPerson();
    expect(after.map(event => [event.cause?.what, !!event.wake])).toEqual([['created', false], ['owner', true], ['owner', false]]);
    expect(told).toHaveLength(1);
  });

  it('writes one update each for an edit, a goal marked done and one opened again, and wakes the Being for them only while the goal is the Being\'s', async () => {
    const { goal, person, goalFields, byPerson, told } = await service();
    const made = await goal('把新版官网上线', 'human');
    const save = (more: object) => person(`goals/${made.id}`, 'PATCH', { ...goalFields(made.title), ...more });
    expect((await save({ outcome: '新访客能在首页完成注册。' })).status).toBe(200);
    expect((await save({ outcome: '新访客能在首页完成注册。', status: 'done', conclusion: '上线了' })).status).toBe(200);
    expect((await save({ outcome: '新访客能在首页完成注册。', status: 'active' })).status).toBe(200);
    expect((await byPerson()).map(event => [event.type, event.cause?.what, event.title, event.detail, !!event.wake])).toEqual([
      ['goal_created', 'created', '新建目标：把新版官网上线', '由人推进', false],
      ['goal_updated', 'edited', '改了目标：把新版官网上线', undefined, false],
      ['goal_updated', 'done', '目标标记完成：把新版官网上线', '上线了', false],
      ['goal_updated', 'reopened', '重新打开目标：把新版官网上线', undefined, false],
    ]);
    expect(told).toEqual([]);

    // The Being's goal: the same three each tell it.
    const beings = await goal('把结算服务做稳', 'being', { scene_id: scene });
    expect((await person(`goals/${beings.id}`, 'PATCH', { ...goalFields(beings.title), outcome: '月底结账不出错。', scene_id: scene })).status).toBe(200);
    const written = (await byPerson()).filter(event => event.cause?.ref === beings.id);
    expect(written.map(event => [event.cause?.what, !!event.wake?.at])).toEqual([['created', true], ['edited', true]]);
    expect(told.map(row => row.event_id)).toEqual(written.map(event => event.id));
  });

  it('writes nothing for what the Being does to a goal itself, and a goal the Being makes is the Being\'s', async () => {
    const { network, events, told } = await service();
    const made = JSON.parse(await network.task('create-goal {"title":"弄清要不要自建报表","outcome":"有个结论","acceptanceCriteria":[],"status":"active"}', undefined, scene));
    expect(made, JSON.stringify(made)).toMatchObject({ ok: true, owner: { kind: 'being' } });
    const taken = JSON.parse(await network.task(`update-goal {"goal_id":"${made.id}","outcome":"自建还是买，有个结论"}`, undefined, scene));
    expect(taken).toMatchObject({ ok: true, version: 2, owner: { kind: 'being' } });
    expect((await events()).filter(event => event.type === 'goal_created' || event.type === 'goal_updated')).toEqual([]);
    expect(told).toEqual([]);
  });

  it('says a goal could not be told when there is no chat to tell it in, and tries again when Portal did not answer', async () => {
    const quiet = await service();
    quiet.network.sceneIds = () => [];
    await quiet.goal('把结算服务做稳', 'being', { scene_id: scene });
    const [untold] = await quiet.byPerson();
    expect(untold.wake).toEqual({ class: 'needs_you', error: '不知道该在哪个对话里告诉 Being：这个目标下还没有 Being 在对话里处理过的任务，旁边也没有开着的对话。' });
    expect(quiet.told).toEqual([]);

    const down = await service(() => new Response('portal is restarting', { status: 503 }));
    await down.goal('把结算服务做稳', 'being', { scene_id: scene });
    const [waiting] = await down.byPerson();
    expect(waiting.wake).toMatchObject({ class: 'needs_you', sceneId: scene, error: '没能告诉 Being（HTTP 503）：portal is restarting', retryAt: expect.any(Number) });
    expect(waiting.wake!.at).toBeUndefined();
  });

  it('teaches the Being to ask before it takes a goal a person made and gave to nobody', () => {
    expect(taskGoalManual).toContain('人新建、没指定负责人的目标，你可以在对话里问一句要不要接，不要自己开工。');
  });
});

describe('UX4 §1b what a person does to a task on the page is written down', () => {
  it('writes one update that wakes nobody for a task made by hand and for one cancelled', async () => {
    const { task, person, byPerson, told } = await service();
    const made = await task('做活动报名页');
    expect((await person(`items/${made.id}/cancel`, 'POST', { reason: '不办了' })).status).toBe(200);
    const written = await byPerson();
    expect(written.map(event => [event.type, event.workId, event.cause, !!event.wake])).toEqual([
      ['work_created', made.id, { kind: 'task', ref: made.id, by: 'human', what: 'created' }, false],
      ['work_cancelled', made.id, { kind: 'task', ref: made.id, by: 'human', what: 'cancelled' }, false],
    ]);
    expect(told).toEqual([]);
  });

  it('wakes the Being for a task given to it, and for its own task cancelled or opened again, and not for a task given to the person', async () => {
    const { task, person, byPerson, told } = await service();
    const made = await task('做活动报名页');
    const give = (kind: string) => person(`items/${made.id}/owner`, 'POST', { kind, reason: '试一下', scene_id: scene });
    expect((await give('being')).status).toBe(200);
    expect((await person(`items/${made.id}/cancel`, 'POST', { reason: '不办了', scene_id: scene })).status).toBe(200);
    expect((await person(`items/${made.id}/reopen`, 'POST', { reason: '还是要办', scene_id: scene })).status).toBe(200);
    expect((await give('human')).status).toBe(200);
    expect((await person(`items/${made.id}/cancel`, 'POST', { reason: '真不办了' })).status).toBe(200);
    expect((await person(`items/${made.id}/reopen`, 'POST', { reason: '再看看' })).status).toBe(200);
    const written = await byPerson();
    expect(written.map(event => [event.type, event.cause?.what, event.wake?.sceneId])).toEqual([
      ['work_created', 'created', undefined],
      ['owner_changed', 'owner', scene],
      ['work_cancelled', 'cancelled', scene],
      ['work_reopened', 'reopened', scene],
      ['owner_changed', 'owner', undefined],
      ['work_cancelled', 'cancelled', undefined],
      ['work_reopened', 'reopened', undefined],
    ]);
    expect(written.every(event => event.cause?.kind === 'task' && event.cause.ref === made.id)).toBe(true);
    expect(told.map(row => row.event_id)).toEqual(written.filter(event => event.wake).map(event => event.id));
    expect(told).toHaveLength(3);
  });

  it('gives a task the Being made no such mark', async () => {
    const { being, events } = await service();
    const made = await being('items', 'POST', { title: '查现成的报表工具', description: '', projectId: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '', acceptanceCriteria: '列出三家', workdirPolicy: 'none' });
    expect(made.status).toBe(201);
    expect((await events()).map(event => [event.type, event.actor.kind, event.cause])).toEqual([['work_created', 'being', undefined]]);
  });

  it('counts them at the end of the count line of 我在哪 until the Being has read them or given an account', async () => {
    const { goal, task, person, command, events } = await service();
    const line = async () => ((await command('here')).text as string).split('\n').at(-1);
    expect(await line()).toBe('另外：排队 0 件，在做 0 件，等人 0 件，等别人 0 件');
    const made = await goal('把新版官网上线', 'unclaimed');
    await task('做活动报名页');
    expect((await person(`goals/${made.id}`, 'PATCH', { title: made.title, outcome: made.outcome, acceptanceCriteria: [], status: 'done', conclusion: '上线了' })).status).toBe(200);
    expect(await line()).toBe('另外：排队 0 件，在做 0 件，等人 0 件，等别人 0 件；人在页面上改了 3 处（@task events 看）');
    // The Being reads them: they are not counted again.
    expect(await command('ack', { upTo: (await events()).at(-1)!.seq })).toMatchObject({ acknowledged: 3 });
    expect(await line()).toBe('另外：排队 0 件，在做 0 件，等人 0 件，等别人 0 件');
  });
});
