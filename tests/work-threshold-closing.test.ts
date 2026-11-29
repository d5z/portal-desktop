import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentBridge } from '../desktop/main/agent-bridge/registry';
import { workThresholdKeywords } from '../desktop/main/portal/work-settings';
import type { SceneTask } from '../desktop/shared/types';
import { workThresholdChoices, workThresholdLapsed, type WorkSettingsView } from '../desktop/shared/work';
import { taskManual, taskManualCap } from '../desktop/shared/work-task';
import { endpoint, scene, scheduleFixture } from './work-schedule-fixture';

// S6a 1.0: what was left of the threshold after S5c was handed back (D10, 「S5c 交回后的五条」). Two more default words,
// no way for a Being to start or steer an executor outside a task, a record of every directory a Being registers by
// itself, and a card that says why it asks again after the top-level task was put back.

const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
type Reply = Record<string, any>;

/** The task service with one native executor, Codex, that this test plays, and one registered project. `native` is every run Codex was given. */
async function service() {
  const fixture = await scheduleFixture();
  closers.push(fixture.close);
  const native: SceneTask[] = [];
  /** What Codex was told after a run had started: a follow-up, a change of direction. */
  const heard: string[] = [];
  fixture.network.bridge = new AgentBridge([{
    id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
    list: async () => ({ projects: [], tasks: native }),
    start: async (directory, message) => {
      const nativeId = `n${native.length + 1}`;
      native.push({ id: `agent_codex_${nativeId}`, nativeId, executor: 'codex', workdir: directory, status: 'running', createdAt: Date.now(), sceneId: '', brief: message });
      return nativeId;
    },
    read: async nativeId => ({ taskId: `agent_codex_${nativeId}`, steps: [] }),
    send: async (_id, message) => { heard.push(message); }, steer: async (_task, message) => { heard.push(message); },
    cancel: async id => { native.find(row => row.nativeId === id)!.status = 'interrupted'; }, close() {},
  }]);
  const directory = path.join(fixture.root, 'project');
  await mkdir(directory);
  /** A request on the routes a session is started and gone on with, as the page sends it or as a Being's would be marked. */
  const session = async (route: string, body: object, asBeing = false) => {
    const response = await fixture.network.handle(new Request(`beings://desktop/api/subagent/${route}`, {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json', ...(asBeing ? { 'X-Work-Actor': 'being' } : {}) }, body: JSON.stringify(body) }));
    return { status: response.status, body: await response.json().catch(() => null) as Reply };
  };
  const project = (await session('projects', { directory })).body as { id: string; directory: string };
  const note = async (title: string, input: object = {}) => (await fixture.atTask('note', { title, checks: ['做出来能用'], projectId: project.id, ...input })).item_id as string;
  const self = (id: string, input: object = {}): Promise<Reply> => fixture.atTask('dispatch', { item_id: id, executor: 'self', ...input });
  const drop = (id: string) => fixture.atTask('end', { item_id: id, outcome: 'drop', reason: '先放下' });
  const decide = (id: string, choice: keyof typeof workThresholdChoices) => fixture.person(`decisions/${id}/decide`, 'POST', { choice, decidedBy: '景明' });
  const view = async () => (await fixture.person('settings')).body.data as WorkSettingsView;
  /** What a refused command says to the Being, parsed. */
  const refusal = async (verb: string, input: object): Promise<Reply> => JSON.parse(await fixture.command(verb, input).then(() => '{"ok":true}', error => (error as Error).message));
  return { ...fixture, native, heard, directory, project, session, note, self, drop, decide, view, refusal };
}

describe('1. two more words that mean a merge into the main branch', () => {
  it('has 「合进 main」 and 「合进 master」 among the outward defaults, and a dispatch with either is stopped as outward', async () => {
    const { note, self } = await service();
    expect(workThresholdKeywords.outward).toEqual(expect.arrayContaining(['合进 main', '合进 master']));
    for (const word of ['合进 main', '合进 master']) {
      const id = await note(`把修好的分支${word}`);
      expect(await self(id)).toMatchObject({ ok: false, error: { code: 'threshold_unconfirmed' }, hits: [{ touch: 'outward', word }] });
      // Declared, it is a question for a person, as any other outward dispatch.
      expect(await self(id, { touches: ['outward'] })).toMatchObject({ ok: false, error: { code: 'threshold_ask' } });
    }
  });
});

describe('2. a Being starts no executor outside a task', () => {
  it('refuses @work start as forbidden_boundary, with a sentence for the person and the next step for the Being, and starts nothing', async () => {
    const { refusal, native, directory, events, session } = await service();
    const said = await refusal('start', { executor: 'codex', workdir: directory, brief: '顺手把首页改了' });
    expect(said).toEqual({ ok: false,
      error: { code: 'forbidden_boundary', message: '这次没有开工：Being 想不经过任务、直接让执行器开工，这条路已经关了。活要先记成任务再派出去；你这边不用做什么，想自己开工可以在任务上点「开始执行」。' },
      next_action: '先记成任务：@task note {"title":"…","checks":["…"]}，再派出去：@task dispatch {"item_id":"<上一步返回的 id>","executor":"<执行器>","instruction":"…"}', retryable: false });
    // The sentence for the person has no command in it; the one for the Being has both, in order.
    expect(said.error.message).not.toMatch(/@|item_id|executor/);
    expect(said.next_action).toMatch(/@task note .*@task dispatch /);
    expect(native).toEqual([]);
    expect(await events()).toEqual([]);
    // A request that says it is a Being's, sent past the command, gets the same answer and starts nothing.
    expect(await session('tasks', { executor: 'codex', workdir: directory, brief: '顺手把首页改了', scene_id: scene.scene_id }, true)).toEqual({ status: 403, body: said });
    expect(native).toEqual([]);
  });

  it('leaves a person starting from the page as it was: a task, and a session outside any task', async () => {
    const { session, person, native, directory, task, project, read } = await service();
    const id = await task('改首页', { projectId: project.id });
    expect((await person(`items/${id}/runs`, 'POST', { scene_id: scene.scene_id, executor: 'codex' })).status).toBe(201);
    expect(native).toHaveLength(1);
    expect(await read(id)).toMatchObject({ label: '在做' });
    expect(await session('tasks', { executor: 'codex', workdir: directory, brief: '看一眼日志', scene_id: scene.scene_id })).toMatchObject({ status: 201, body: { task_id: 'agent_codex_n2' } });
    expect(native).toHaveLength(2);
  });

  it('refuses the three other commands that tell a run what to do, in the same shape, and the executor hears nothing', async () => {
    const { refusal, command, session, heard, native, directory, network } = await service();
    const { task_id } = (await session('tasks', { executor: 'codex', workdir: directory, brief: '看一眼日志', scene_id: scene.scene_id })).body;
    for (const [verb, what] of [['send', '这句话没有送到执行器'], ['steer', '这句话没有送到执行器'], ['retry', '这次没有重试']]) {
      const said = await refusal(verb, { task_id, message: '顺便把首页也改了' });
      expect(said, verb).toMatchObject({ ok: false, error: { code: 'forbidden_boundary', message: expect.stringContaining(what) }, retryable: false });
      expect(Object.keys(said)).toEqual(['ok', 'error', 'next_action', 'retryable']);
      expect(said.error.message).not.toMatch(/@|item_id|executor/);
      expect(said.next_action).toContain('@task dispatch {"item_id":"…"');
    }
    for (const action of ['messages', 'steer', 'retry'])
      expect(await session(`tasks/${task_id}/${action}`, { message: '顺便把首页也改了' }, true)).toMatchObject({ status: 403, body: { error: { code: 'forbidden_boundary' } } });
    expect(heard).toEqual([]);
    expect(native).toHaveLength(1);
    // The person changes its direction from the page as before, and the Being may still stop it.
    expect((await session(`tasks/${task_id}/steer`, { message: '只看今天的' })).status).toBe(200);
    expect(heard).toEqual(['只看今天的']);
    network.bridge!.invalidate();
    expect(await command('cancel', { task_id })).toMatchObject({ task_id });
    expect(native[0].status).toBe('interrupted');
  });

  it('still lets a Being read: the commands that change nothing answer as before', async () => {
    const { command, session, directory, network } = await service();
    const { task_id } = (await session('tasks', { executor: 'codex', workdir: directory, brief: '看一眼日志', scene_id: scene.scene_id })).body;
    for (const verb of ['here', 'board', 'events', 'decisions', 'config']) await expect(command(verb), verb).resolves.toBeTruthy();
    for (const id of ['agents', 'projects', 'goals', 'results', '', task_id]) await expect(network.context(id, undefined, scene.scene_id), id).resolves.toBeTruthy();
  });
});

describe('3. a directory the Being registers by itself is on the record', () => {
  it('registers it, leaves one event with who, when, which directory and why, and counts it among what the person has not seen', async () => {
    const { command, root, events, view, person } = await service();
    const directory = path.join(root, 'side');
    await mkdir(directory);
    const before = Date.now();
    const added = await command('add-project', { directory, reason: '这个仓库要改文档，先登记进来' });
    // Not stopped: the project is there, registered by the Being.
    expect(added.project).toMatchObject({ directory: expect.stringContaining('side'), source: 'being' });
    expect(added.recorded).toBe('这次登记记了一条动态，人打开「规则与设置」会看到目录和你写的理由。');
    const [event] = await events('project_registered');
    expect(event).toMatchObject({ actor: { kind: 'being', sceneId: scene.scene_id }, source: 'self_report', title: 'Being 登记了项目目录：side',
      detail: '这个仓库要改文档，先登记进来', project: { id: added.project.id, directory: added.project.directory } });
    // The sentence names the last part of the path only; the whole path is in `project` (S7b 1.6).
    expect(event.title).not.toContain(path.dirname(added.project.directory));
    expect(event.at).toBeGreaterThanOrEqual(before);
    expect(event).not.toHaveProperty('workId');
    expect(await view()).toMatchObject({ unseen: [event.id],
      projects: [{ id: event.id, at: event.at, by: 'being', directory: added.project.directory, reason: '这个仓库要改文档，先登记进来' }] });

    // The same directory again is no news. One with no reason is registered too, and both the person and the Being are told there was none.
    await command('add-project', { directory, reason: '再登记一次' });
    expect(await events('project_registered')).toHaveLength(1);
    const bare = path.join(root, 'bare');
    await mkdir(bare);
    const second = await command('add-project', { directory: bare });
    expect(second.recorded).toBe('这次登记记了一条动态，人会看到「没写理由」。下次带上 reason：一句话说为什么登记这个目录。');
    expect((await view()).projects.map(row => row.reason)).toEqual(['这个仓库要改文档，先登记进来', null]);
    expect((await view()).unseen).toHaveLength(2);
    await expect(command('add-project', { directory: bare, reason: 7 })).rejects.toThrow('reason 是一句不超过 1000 个字符的话');

    // Read by the person, it is no longer among what they have not seen. It stays listed.
    expect((await person('events/read', 'POST', { ids: (await view()).unseen })).status).toBe(200);
    expect(await view()).toMatchObject({ unseen: [], projects: [{ readAt: expect.any(Number) }, { readAt: expect.any(Number) }] });
  });

  it('records the same on the route, and nothing when a person registers a directory or picks one in the chooser', async () => {
    const { session, root, events, view, command, network } = await service();
    for (const name of ['mine', 'chosen', 'routed']) await mkdir(path.join(root, name));
    expect((await session('projects', { directory: path.join(root, 'mine') })).status).toBe(201);
    network.chooseProject = async () => path.join(root, 'chosen');
    expect((await command('add-project')).project).toMatchObject({ source: 'human' });
    expect(await events('project_registered')).toEqual([]);
    expect(await view()).toMatchObject({ projects: [], unseen: [] });
    expect((await session('projects', { directory: path.join(root, 'routed'), reason: '路由上登记的' }, true)).body).toMatchObject({ source: 'being' });
    expect((await events('project_registered')).map(event => [event.actor.kind, event.detail])).toEqual([['being', '路由上登记的']]);
    // A directory the person had registered is theirs: the Being naming it again changes nothing and is no news.
    await command('add-project', { directory: path.join(root, 'mine'), reason: '我也要用' });
    expect(await events('project_registered')).toHaveLength(1);
  });

  it('counts a setting and a keyword the Being changed in the same way, and not the person\'s own changes', async () => {
    const { command, person, view } = await service();
    await person('settings', 'PUT', { key: 'autoRunLimit', value: 5 });
    await person('settings/keywords', 'PUT', { touch: 'spend', add: '打赏' });
    expect((await view()).unseen).toEqual([]);
    await command('config', { key: 'autoRunLimit', value: 3 });
    await command('config', { touch: 'outward', add: '群发' });
    const { unseen, changes, keywordChanges, revert, meta } = await view();
    expect(unseen).toEqual([changes.at(-1)!.id, keywordChanges.at(-1)!.id]);
    expect(changes.map(row => [row.by, row.from, row.to, row.readAt])).toEqual([['human', 10, 5, undefined], ['being', 5, 3, undefined]]);
    // What the person's own take-back would do now, and the label and range of each setting, for the page.
    expect(revert).toEqual({ key: 'autoRunLimit', from: 3, to: 10 });
    expect(meta.autoRunLimit).toEqual({ label: '连续做完几件没人看就停下', initial: 10, min: 1, max: 100, unit: '件' });
    // The Being is not given the two fields that are about the person's side.
    const own = await command('config');
    expect(own).not.toHaveProperty('unseen');
    expect(own).not.toHaveProperty('revert');
  });
});

describe('5. a card that asks again after the top-level task was put back says why', () => {
  it('adds the sentence to the question of a task below, and only while that 「这次可以」 is the last answer about the entry', async () => {
    const { atTask, note, self, drop, decide, decisions } = await service();
    const top = await note('办新品发布会');
    const { children } = await atTask('plan', { item_id: top, children: [{ title: '订场地', checks: ['订好了'] }, { title: '请嘉宾', checks: ['都回复了'] }] });
    const [venue, guests]: string[] = children.map((child: Reply) => child.item_id);
    const question = async (id: string) => (await decisions()).find(row => row.id === id)!.question;

    const asked = await self(top, { touches: ['outward'] });
    expect(await question(asked.decision_id)).toBe('「办新品发布会」要开工，会碰到「会被外面看到的」这种事。要做的是：办新品发布会。可以吗？');
    await decide(asked.decision_id, 'once');
    // While the top-level task is in hand a task below is not asked.
    expect(await self(venue, { touches: ['outward'] })).toMatchObject({ ok: true });
    await drop(venue);

    // Put back, the answer goes with it, and the record says how it ended.
    await drop(top);
    expect((await decisions()).find(row => row.id === asked.decision_id)!.threshold).toMatchObject({ endedAt: expect.any(Number), endedBy: 'putback' });
    const again = await self(venue, { touches: ['outward'] });
    expect(again).toMatchObject({ ok: false, error: { code: 'threshold_ask' } });
    expect(workThresholdLapsed).toBe('上一次的「这次可以」在任务放回时失效了，所以再问一次。');
    expect(await question(again.decision_id)).toBe(`「订场地」（「办新品发布会」下面的一件）要开工，会碰到「会被外面看到的」这种事。要做的是：订场地。可以吗？${workThresholdLapsed}`);
    // An entry nobody had allowed is a first question, not a repeated one.
    const spend = await self(guests, { touches: ['spend'] });
    expect(await question(spend.decision_id)).not.toContain('失效');

    // Answered 「不行」, the last answer about the entry is that one: the next card does not blame the put-back.
    await decide(again.decision_id, 'no');
    const third = await self(venue, { touches: ['outward'] });
    expect(third.decision_id).not.toBe(again.decision_id);
    expect(await question(third.decision_id)).not.toContain('失效');
  });

  it('does not say it when the top-level task ended as done, nor on the top-level task\'s own next dispatch after a used answer', async () => {
    const { note, self, drop, decide, decisions } = await service();
    const top = await note('给客户发版本说明');
    const asked = await self(top, { touches: ['outward'] });
    await decide(asked.decision_id, 'once');
    await drop(top);
    // 「这次可以」 was for that one dispatch, which started: asking about the next one is not a lapse.
    const next = await self(top, { touches: ['outward'] });
    expect((await decisions()).find(row => row.id === next.decision_id)!.question).toBe('「给客户发版本说明」要开工，会碰到「会被外面看到的」这种事。要做的是：给客户发版本说明。可以吗？');
  });

  it('keeps the manual within its cap and with nothing in it that tells a Being to put a parent back to do a task below', () => {
    expect([...taskManual].length).toBeLessThanOrEqual(taskManualCap);
    expect(taskManualCap).toBe(800);
    // The one example of putting back gives another reason, and waiting is what the manual offers for a parent.
    expect(taskManual).toContain('"outcome":"drop","reason":"先做急的"');
    expect(taskManual).not.toMatch(/放回.{0,12}子任务|子任务.{0,12}放回/);
  });
});
