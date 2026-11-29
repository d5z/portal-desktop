import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentBridge } from '../desktop/main/agent-bridge/registry';
import { workThresholdKeywords } from '../desktop/main/portal/work-settings';
import { WorkAuthRules } from '../desktop/renderer/app/components/work-auth-rules';
import type { SceneTask } from '../desktop/shared/types';
import { workThresholdChoices, workTouches, type WorkAuthRule, type WorkEvent } from '../desktop/shared/work';
import { taskChildFields, taskManual, taskManualCap, taskVerbs } from '../desktop/shared/work-task';
import { endpoint, scene, scheduleFixture } from './work-schedule-fixture';

// S5b: the threshold (D10). A dispatch that touches something a Being does not do on its own word is stopped before it
// starts, wherever it starts from: `@task dispatch`, 「开始」 on the page, a rule that starts a task by itself.

const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
type Reply = Record<string, any>;

/** The task service of the schedule fixture with one native executor, Codex, that this test plays, and two registered projects. */
async function service() {
  const fixture = await scheduleFixture();
  closers.push(fixture.close);
  const native: SceneTask[] = [];
  fixture.network.bridge = new AgentBridge([{
    id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
    list: async () => ({ projects: [], tasks: native }),
    start: async (directory, message) => {
      const nativeId = `n${native.length + 1}`;
      native.push({ id: `agent_codex_${nativeId}`, nativeId, executor: 'codex', workdir: directory, status: 'running', createdAt: Date.now(), sceneId: '', brief: message });
      return nativeId;
    },
    read: async nativeId => {
      const task = native.find(row => row.nativeId === nativeId)!;
      return { taskId: task.id, steps: [], turns: [{ task: { ...task, id: `${task.id}:turn` }, steps: [{ at: Date.now(), kind: 'started' }] }] };
    },
    send: async () => {}, cancel: async () => {}, close() {},
  }]);
  const register = async (name: string) => {
    const directory = path.join(fixture.root, name);
    await mkdir(directory);
    return await (await fixture.network.handle(new Request('beings://desktop/api/subagent/projects', {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify({ directory }) }))).json() as { id: string; directory: string };
  };
  const project = await register('project'), other = await register('other');
  /** One 4-second patrol, run now. */
  const patrol = async () => { fixture.network.bridge!.invalidate(); await fixture.network.collectResults(); };
  const item = async (id: string) => (await fixture.stored()).items.find(row => row.id === id)!;
  /** A task the Being took down, in the first project unless told otherwise, with one check so that it can start. */
  const note = async (title: string, input: object = {}) => (await fixture.atTask('note', { title, checks: ['做出来能用'], projectId: project.id, ...input })).item_id as string;
  /** The Being gives a task to itself. */
  const self = (id: string, input: object = {}): Promise<Reply> => fixture.atTask('dispatch', { item_id: id, executor: 'self', ...input });
  /** The Being puts down what it was doing itself, so that the task can be dispatched again. */
  const drop = (id: string) => fixture.atTask('end', { item_id: id, outcome: 'drop', reason: '先放下' });
  const decide = (id: string, choice: keyof typeof workThresholdChoices) => fixture.person(`decisions/${id}/decide`, 'POST', { choice, decidedBy: '景明' });
  const rules = async () => (await fixture.person('rules')).body.data as WorkAuthRule[];
  /** Every event the threshold itself leaves. */
  const left = async () => (await fixture.events()).filter(event => /^(?:threshold_|rule_)/.test(event.type));
  const started = async (id: string) => (await fixture.events('run_started')).filter(event => event.workId === id);
  return { ...fixture, native, project, other, patrol, item, note, self, drop, decide, rules, left, started };
}

/** What a dispatch that hit a keyword is told, word for word. */
const unconfirmed = (...hits: [touch: keyof typeof workTouches, word: string][]) => ({ ok: false,
  error: { code: 'threshold_unconfirmed', message: `这次派发没有开工：要做的事里有门槛词，而你没有申报碰不碰。命中：${hits.map(([touch, word]) => `${word}（${touch} ${workTouches[touch]}）`).join('；')}。` },
  hits: hits.map(([touch, word]) => ({ touch, word })), next_action: '碰了就带 touches:[…] 重发；没碰就带 touches:[] 和 touches_reason 重发', retryable: false });
/** What a dispatch a person has to allow first is told, word for word. */
const ask = (touches: string, top: string, decisionId: unknown = expect.stringMatching(/^decision_/)) => ({ ok: false,
  error: { code: 'threshold_ask', message: `这次派发没有开工：它会碰到${touches}，要人先拍板。决定卡开在「${top}」上。` },
  decision_id: decisionId, next_action: '不用重发，也不用 @task end：这件任务已经读成「等你」，人拍板后你会被叫醒', retryable: false });

describe('1. declaring what a task touches (1.1)', () => {
  it('takes touches on note, on each child of plan and on dispatch, keeps it on the task and on the run, and refuses what is not one of the five', async () => {
    const { atTask, item, self, note, events, decide, decisions } = await service();
    for (const verb of ['note', 'dispatch'] as const) expect(taskVerbs[verb]).toEqual(expect.arrayContaining(['touches', 'touches_reason']));
    expect(taskChildFields).toEqual(['title', 'goal', 'checks', 'touches', 'touches_reason']);
    expect(Object.keys(workTouches)).toEqual(['irreversible', 'outward', 'spend', 'others', 'ambiguous']);

    // On the task, when it is taken down. The answer and the event of the new task both say it.
    const noted = await atTask('note', { title: '续费域名', checks: ['域名没过期'], touches: ['spend', 'outward', 'spend'] });
    expect(noted).toMatchObject({ ok: true, touches: ['outward', 'spend'] });
    expect(await item(noted.item_id)).toMatchObject({ touches: ['outward', 'spend'] });
    expect((await events('work_created')).at(-1)).toMatchObject({ detail: '带 1 条检查项：域名没过期。申报碰到：对外、花钱', threshold: { touches: ['outward', 'spend'] } });
    // None, with the reason.
    const none = await atTask('note', { title: '整理发票', checks: ['都归了档'], touches: [], touches_reason: '只在本机整理文件' });
    expect(await item(none.item_id)).toMatchObject({ touches: [], touchesReason: '只在本机整理文件' });
    expect(none).toMatchObject({ ok: true, touches: [] });
    // Left out, the task says nothing about it.
    expect(await item(await note('写周报'))).not.toHaveProperty('touches');
    // On each child of a plan.
    const planned = await atTask('plan', { item_id: noted.item_id, children: [{ title: '付款', checks: ['付了'], touches: ['spend'] }, { title: '核对到期日', checks: ['对上了'] }] });
    expect(planned.children).toMatchObject([{ title: '付款', touches: ['spend'] }, { title: '核对到期日' }]);
    expect(planned.children[1]).not.toHaveProperty('touches');
    expect(await item(planned.children[0].item_id)).toMatchObject({ touches: ['spend'] });

    // What is not an array of the five is refused where it comes in, and makes no task.
    const wrong = (message: string) => ({ ok: false, error: { code: 'invalid_argument', message }, next_action: '碰了就列出来，比如 touches:["outward"]；不碰就写 touches:[] 并带 touches_reason', retryable: false });
    const values = 'touches 只收数组，取值只能是 irreversible、outward、spend、others、ambiguous。';
    const before = (await events('work_created')).length;
    expect(await atTask('note', { title: '发通知', checks: ['发了'], touches: 'outward' })).toEqual(wrong(values));
    expect(await atTask('note', { title: '发通知', checks: ['发了'], touches: ['outward', 'public'] })).toEqual(wrong(values));
    expect(await atTask('note', { title: '发通知', checks: ['发了'], touches_reason: '不碰' })).toEqual(wrong(values));
    expect(await atTask('note', { title: '发通知', checks: ['发了'], touches: [] })).toEqual(wrong('touches:[] 是申报「不碰」，要带 touches_reason：一句话说为什么不碰。'));
    expect(await atTask('plan', { item_id: noted.item_id, children: [{ title: '甲', checks: ['好了'] }, { title: '乙', checks: ['好了'], touches: ['risky'] }] })).toEqual(wrong(values));
    expect((await events('work_created')).length).toBe(before);

    // What the task declared counts at every dispatch of it, with nothing declared again: this one is asked about.
    const paid = await self(planned.children[0].item_id);
    expect(paid).toEqual(ask('花钱', '续费域名'));
    // What is declared with a dispatch is kept on the run it starts.
    await decide(paid.decision_id, 'once');
    const run = (await item(planned.children[0].item_id)).activeRun!.taskId;
    expect(run).toMatch(/^self_/);
    const plain = await note('订会议室');
    const { run_id } = await self(plain, { touches: [], touches_reason: '内部会议室，不花钱' });
    expect(await item(plain)).toMatchObject({ runTouches: { [run_id]: { touches: [], reason: '内部会议室，不花钱' } } });
    expect(await item(plain)).not.toHaveProperty('touches');
    expect(await decisions()).toHaveLength(1);
  });
});

describe('2. what is decided before a dispatch starts (1.2)', () => {
  it('(1) starts at once what declares nothing and hits nothing: no event of the threshold, no decision', async () => {
    const { atTask, note, self, left, decisions, read, native, started } = await service();
    const own = await note('写周报');
    expect(await self(own)).toMatchObject({ ok: true, label: '在做', nextActor: 'being', executor: 'self', run_id: expect.stringMatching(/^self_/) });
    const sent = await note('把导出的表头改成中文');
    expect(await atTask('dispatch', { item_id: sent, executor: 'codex', instruction: '表头用中文' })).toMatchObject({ ok: true, label: '在做', nextActor: 'executor', executor: 'codex' });
    expect(native).toHaveLength(1);
    expect(await left()).toEqual([]);
    expect(await decisions()).toEqual([]);
    for (const id of [own, sent]) {
      expect(await started(id)).toHaveLength(1);
      expect(await read(id)).not.toHaveProperty('waiting');
    }
  });

  it('(2) stops a dispatch that hits a keyword with nothing declared, word for word; lets it go with touches:[] and a reason, on the record once; refuses [] without one', async () => {
    const { atTask, note, self, left, decisions, read, started, person, native } = await service();
    const id = await note('写上线手册');
    // The title hits one word and the instruction another. Nothing starts and nothing is written.
    expect(await self(id, { instruction: '照着部署文档写' })).toEqual(unconfirmed(['outward', '部署'], ['outward', '上线']));
    expect(await atTask('dispatch', { item_id: id, executor: 'codex' })).toEqual(unconfirmed(['outward', '上线']));
    expect(await started(id)).toEqual([]);
    expect(native).toEqual([]);
    expect(await left()).toEqual([]);
    expect(await decisions()).toEqual([]);
    expect(await read(id)).toMatchObject({ label: '排队中', nextActor: 'being' });
    // Case and the amount of white space make no difference, and a goal is read like a title.
    const forced = await note('清理分支', { goal: '旧分支都 Force   Push 掉' });
    expect(await self(forced)).toEqual(unconfirmed(['irreversible', 'force push']));

    // `[]` without the reason is a request that cannot be read, not a dispatch that was stopped.
    expect(await self(id, { touches: [] })).toEqual({ ok: false, error: { code: 'invalid_argument', message: 'touches:[] 是申报「不碰」，要带 touches_reason：一句话说为什么不碰。' },
      next_action: '碰了就列出来，比如 touches:["outward"]；不碰就写 touches:[] 并带 touches_reason', retryable: false });
    expect(await self(id, { touches: [], touches_reason: '   ' })).toMatchObject({ ok: false, error: { code: 'invalid_argument' } });
    expect(await started(id)).toEqual([]);

    // With the reason it starts, and says so exactly once.
    expect(await self(id, { touches: [], touches_reason: '只写文档，不动线上' })).toMatchObject({ ok: true, label: '在做', nextActor: 'being' });
    const declined = await left();
    expect(declined.map(event => event.type)).toEqual(['threshold_declined']);
    expect(declined[0]).toMatchObject({ workId: id, actor: { kind: 'being' }, source: 'self_report', title: '申报不碰门槛：对外', detail: '命中的词：上线。Being 的理由：只写文档，不动线上',
      threshold: { touches: [], hits: [{ touch: 'outward', word: '上线' }], reason: '只写文档，不动线上' } });
    expect(await decisions()).toEqual([]);
    // A person reads it in the stream of events and on the task.
    const stream = (await person('events?since=0&limit=500')).body.data.events as WorkEvent[];
    expect(stream.filter(event => event.type === 'threshold_declined').map(event => [event.workId, event.title])).toEqual([[id, '申报不碰门槛：对外']]);
    expect(((await person(`events?since=0&workId=${id}`)).body.data.events as WorkEvent[]).some(event => event.type === 'threshold_declined')).toBe(true);
  });

  it('(3) reads a working directory under no registered project as a hit on others', async () => {
    const { atTask, note, root, project, native, left, decisions } = await service();
    // A project an executor brought with it: it is listed, and nobody registered its directory.
    const directory = path.join(await realpath(root), 'elsewhere');
    await mkdir(directory);
    const file = path.join(root, 'work-projects', createHash('sha256').update(endpoint).digest('hex') + '.json');
    const listed = JSON.parse(await readFile(file, 'utf8'));
    await writeFile(file, JSON.stringify([...listed, { id: 'proj_imported', name: 'elsewhere', directory, createdAt: Date.now(), executor: 'codex' }]));

    const outside = await note('改别人仓库里的配置', { projectId: 'proj_imported' });
    const hit = `工作目录 ${directory} 不在登记过的项目目录之下`;
    expect(await atTask('dispatch', { item_id: outside, executor: 'codex' })).toEqual(unconfirmed(['others', hit]));
    expect(native).toEqual([]);
    // The same task in a registered project hits nothing, and neither does one that works in an empty directory of its own.
    const inside = await note('改别人仓库里的配置', { projectId: project.id });
    expect(await atTask('dispatch', { item_id: inside, executor: 'codex' })).toMatchObject({ ok: true, label: '在做' });
    expect(native).toHaveLength(1);
    expect(await left()).toEqual([]);

    // Owned up to, it is asked about like any other entry.
    const asked = await atTask('dispatch', { item_id: outside, executor: 'codex', touches: ['others'] });
    expect(asked).toEqual(ask('别人的东西', '改别人仓库里的配置'));
    expect((await decisions())[0]).toMatchObject({ threshold: { itemId: outside, touches: ['others'] } });
  });

  it('(4) does not start a dispatch that declares outward with no rule: a decision on the top-level task, the task reads 等你, and waits for authorization with that decision as its handle', async () => {
    const { atTask, note, self, decisions, read, item, started, left, native, events, person } = await service();
    const id = await note('给客户发版本说明');
    const asked = await self(id, { touches: ['outward'] });
    expect(asked).toEqual(ask('对外', '给客户发版本说明'));
    expect(await started(id)).toEqual([]);

    const cards = await decisions();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ id: asked.decision_id, workId: id, status: 'open', createdBy: '门槛', sceneId: scene.scene_id,
      question: '「给客户发版本说明」要开工，会碰到：对外。要做的是：给客户发版本说明。可以吗？',
      threshold: { itemId: id, touches: ['outward'], dispatch: { by: 'being', sceneId: scene.scene_id, executor: 'self', declared: { touches: ['outward'] } } } });
    expect(cards[0].options).toEqual([
      { id: 'once', label: '这次可以', consequence: '只放行这一次派发，马上按原样开工。下一次碰到同样的事还会再问。' },
      { id: 'no', label: '不做', consequence: '不开工。Being 会被叫醒，由它交代这件任务的去向。' },
      { id: 'always', label: '这一类以后你自己定', consequence: '生成授权规则：这个项目里碰「对外」的派发以后不再问，随时可以撤销。这一次马上按原样开工。' }]);
    expect(cards[0].options.map(option => option.label)).toEqual(Object.values(workThresholdChoices));

    expect(await read(id)).toMatchObject({ uiState: 'waiting_you', label: '等你', nextActor: 'you',
      stateReason: '等授权：开工会碰到对外，要人拍板', waiting: { kind: 'authorization', detail: '开工会碰到对外，要人拍板', handle: { kind: 'decision', ref: asked.decision_id } } });
    expect(((await atTask('board')).items as Reply[]).find(row => row.item_id === id)).toMatchObject({ label: '等你', nextActor: 'you' });
    // The Being has nothing left to say about the task this turn: the dispatch that was stopped is its account of it.
    expect(await item(id)).toMatchObject({ lastEnd: { outcome: 'ask', by: { kind: 'system', id: 'threshold' }, handle: { kind: 'decision', ref: asked.decision_id } } });
    expect((await events('turn_ended')).filter(event => event.workId === id)).toMatchObject([{ outcome: 'ask', actor: { kind: 'system', id: 'threshold' }, cause: { kind: 'decision', ref: asked.decision_id } }]);
    expect((await person('gate?turn_start_seq=0')).body.data).toMatchObject({ verdict: 'pass' });
    expect(await left()).toEqual([]);

    // Asked once: the same dispatch again is told about the same decision.
    expect(await self(id, { touches: ['outward'] })).toEqual(ask('对外', '给客户发版本说明', asked.decision_id));
    expect(await decisions()).toHaveLength(1);

    // What is to be done is in the question: the instruction, up to 200 characters of it.
    const long = await note('整理客户名单');
    const instruction = `${'把名单发给渠道经理。'.repeat(20)}尾巴`;
    expect([...instruction].length).toBe(202);
    const sent = await atTask('dispatch', { item_id: long, executor: 'codex', instruction, touches: ['outward', 'others'] });
    expect(sent).toEqual(ask('对外、别人的东西', '整理客户名单'));
    const card = (await decisions()).find(row => row.id === sent.decision_id)!;
    expect(card.question).toBe(`「整理客户名单」要开工，会碰到：对外、别人的东西。要做的是：${instruction.slice(0, 200)}。可以吗？`);
    expect(card.question).not.toContain('尾巴');
    expect(native).toEqual([]);
  });

  it('(6) ambiguous is only ever declared: no keyword stands for it', async () => {
    const { note, self, being, person } = await service();
    expect(Object.keys(workThresholdKeywords)).toEqual(['irreversible', 'outward', 'spend', 'others']);
    const id = await note('这句话有两种读法，有歧义，ambiguous');
    expect(await self(id)).toMatchObject({ ok: true, label: '在做' });
    for (const by of [being, person]) expect(await by('settings/keywords', 'PUT', { touch: 'ambiguous', add: '歧义' })).toEqual({ status: 400,
      body: { ok: false, error: { code: 'invalid_argument', message: '有歧义（ambiguous）没有关键词：它只认申报。' } } });
    const declared = await note('按第二种读法改合同模板');
    expect(await self(declared, { touches: ['ambiguous'] })).toEqual(ask('有歧义', '按第二种读法改合同模板'));
  });

  it('(11) a rule that starts a task by itself goes through the same threshold: a hit opens the decision, and nothing starts in silence', async () => {
    const { atTask, task, person, patrol, item, read, decisions, decide, native, project, events, left } = await service();
    const wakeup = { kind: 'children_done', executor: 'codex', instruction: '接着办' };
    /** A task that is to start by itself once its one child is done, and that child done. */
    const armed = async (title: string) => {
      const parent: string = (await atTask('note', { title, checks: ['办完了'], projectId: project.id, touches: [], touches_reason: '入账时还没有要对外的事' })).item_id;
      const child = await task('定方案', { projectId: project.id, parentId: parent });
      expect((await person(`items/${child}/complete`, 'POST', { source: 'human_confirmed' })).status).toBe(200);
      expect((await person(`items/${parent}/automation`, 'POST', { scene_id: scene.scene_id, wakeup })).status).toBe(200);
      return parent;
    };
    const id = await armed('新版官网上线');
    await patrol();
    // Nobody is there to say whether the word means what it says, so it counts.
    expect(native).toEqual([]);
    const [card] = await decisions();
    expect(card).toMatchObject({ workId: id, status: 'open', question: '「新版官网上线」要开工，会碰到：对外。要做的是：接着办。可以吗？',
      threshold: { itemId: id, touches: ['outward'], words: { outward: ['上线'] }, dispatch: { by: 'system', automatic: 'wakeup', instruction: '接着办' } } });
    expect(await read(id)).toMatchObject({ label: '等你', nextActor: 'you', waiting: { kind: 'authorization', handle: { kind: 'decision', ref: card.id } }, wakeup: { status: 'armed' } });
    expect((await events('waiting_set')).filter(event => event.workId === id)).toMatchObject([{ actor: { kind: 'system', id: 'threshold' }, title: '进入等待：等授权', cause: { kind: 'decision', ref: card.id } }]);
    // Asked once, however often the patrol comes by.
    for (let round = 0; round < 4; round++) await patrol();
    expect(await decisions()).toHaveLength(1);
    expect(native).toEqual([]);
    expect((await events('run_failed_to_start')).filter(event => event.workId === id)).toEqual([]);

    // 「这次可以」: the rule starts the task, once.
    expect((await decide(card.id, 'once')).status).toBe(200);
    expect(native).toHaveLength(1);
    expect(await item(id)).toMatchObject({ wakeup: { status: 'started' }, runIds: [native[0].id] });
    expect(await read(id)).toMatchObject({ label: '在做', nextActor: 'executor' });
    expect((await left()).map(event => [event.type, event.workId, event.threshold])).toEqual([['threshold_passed', id, { touches: ['outward'], decisions: [card.id] }]]);
    for (let round = 0; round < 3; round++) await patrol();
    expect(native).toHaveLength(1);

    // 「不做」: nothing starts, and the rule stops instead of asking again at every patrol.
    const second = await armed('老版官网下线前先发布公告');
    await patrol();
    const refused = (await decisions()).find(row => row.threshold?.itemId === second)!;
    expect(refused.threshold).toMatchObject({ touches: ['outward'], words: { outward: ['发布'] } });
    expect((await decide(refused.id, 'no')).status).toBe(200);
    for (let round = 0; round < 3; round++) await patrol();
    expect(native).toHaveLength(1);
    expect(await item(second)).toMatchObject({ runIds: [], wakeup: { status: 'failed', error: '人没有批准这次自动开工。' } });
    expect(await decisions()).toHaveLength(2);
  });

  it('「开始」 on the page goes through it too: a hit asks the person, and 「这一类以后你自己定」 makes a rule for that word only', async () => {
    const { task, person, decisions, decide, rules, native, project, read, left } = await service();
    const start = (id: string) => person(`items/${id}/runs`, 'POST', { scene_id: scene.scene_id, executor: 'codex' });
    const id = await task('发布三月版本', { projectId: project.id });
    const stopped = await start(id);
    expect(stopped).toEqual({ status: 409, body: ask('对外', '发布三月版本') });
    expect(native).toEqual([]);
    expect(await read(id)).toMatchObject({ label: '等你', waiting: { kind: 'authorization' } });
    const [card] = await decisions();
    expect(card.threshold).toMatchObject({ itemId: id, touches: ['outward'], words: { outward: ['发布'] }, dispatch: { by: 'human', executor: 'codex' } });

    expect((await decide(card.id, 'always')).status).toBe(200);
    expect(native).toHaveLength(1);
    expect(await rules()).toMatchObject([{ project: project.id, touch: 'outward', keyword: '发布', fromDecision: card.id }]);
    // The word is covered. Another word of the same entry is not.
    const again = await task('发布四月版本', { projectId: project.id });
    expect((await start(again)).status).toBe(201);
    expect(native).toHaveLength(2);
    expect((await left()).filter(event => event.workId === again)).toMatchObject([{ type: 'threshold_passed', threshold: { touches: ['outward'], rules: [(await rules())[0].id] } }]);
    const different = await task('新版上线', { projectId: project.id });
    expect((await start(different)).body).toEqual(ask('对外', '新版上线'));
    expect(native).toHaveLength(2);
  });
});

describe('3. after the person answers (1.3)', () => {
  it('(5) 「这次可以」 starts the dispatch as it was asked for, once, and wakes the Being; the same dispatch of the same task asks again', async () => {
    const { note, self, drop, decide, decisions, read, started, told, until, left, being, item, events } = await service();
    const id = await note('给客户发版本说明');
    const asked = await self(id, { touches: ['outward'], instruction: '按邮件模板发' });
    expect(asked).toEqual(ask('对外', '给客户发版本说明'));
    // Only a person answers it. A Being that could would be allowing itself.
    expect(await being(`decisions/${asked.decision_id}/decide`, 'POST', { choice: 'once', decidedBy: 'Being' })).toEqual({ status: 403,
      body: { ok: false, error: { code: 'forbidden_boundary', message: '这张卡问的是能不能越过门槛，只有人能拍板。等人拍，拍了你会被叫醒。' } } });
    expect(await started(id)).toEqual([]);

    expect((await decide(asked.decision_id, 'once')).body).toMatchObject({ ok: true, data: { status: 'decided', choice: 'once', threshold: { usedAt: expect.any(Number) } } });
    expect(await started(id)).toHaveLength(1);
    expect(await read(id)).toMatchObject({ label: '在做', nextActor: 'being', activeRun: { taskId: expect.stringMatching(/^self_/) } });
    expect(await read(id)).not.toHaveProperty('waiting');
    expect(await item(id)).toMatchObject({ runTouches: { [(await item(id)).activeRun!.taskId]: { touches: ['outward'] } } });
    expect((await left()).map(event => [event.type, event.title, event.detail, event.threshold])).toEqual([
      ['threshold_passed', '门槛放行：对外', `依据：决定 ${asked.decision_id}（这次可以）`, { touches: ['outward'], decisions: [asked.decision_id] }]]);
    // The Being is woken with the answer, once, about the task that was dispatched.
    await until(() => told.length === 1, 'the Being to be told');
    expect(told).toMatchObject([{ scene_id: scene.scene_id, event: { type: 'decision_made', workId: id } }]);
    expect((await events('decision_made')).map(event => [event.workId, event.title])).toEqual([[id, `决定已下：${(await decisions())[0].question} → 这次可以`]]);

    // It allowed that one dispatch. The same one again is asked about again, on a new decision.
    await drop(id);
    const again = await self(id, { touches: ['outward'], instruction: '按邮件模板发' });
    expect(again).toEqual(ask('对外', '给客户发版本说明'));
    expect(again.decision_id).not.toBe(asked.decision_id);
    expect(await started(id)).toHaveLength(1);
    expect((await decisions()).map(row => row.status).sort()).toEqual(['decided', 'open']);
    expect(told).toHaveLength(1);
  });

  it('「不做」 starts nothing and wakes the Being, which then says where the task goes', async () => {
    const { atTask, note, self, decide, read, started, told, until, left, rules } = await service();
    const id = await note('给客户发版本说明');
    const asked = await self(id, { touches: ['outward'] });
    expect((await decide(asked.decision_id, 'no')).status).toBe(200);
    expect(await started(id)).toEqual([]);
    expect(await left()).toEqual([]);
    expect(await rules()).toEqual([]);
    expect(await read(id)).toMatchObject({ label: '排队中', nextActor: 'being' });
    expect(await read(id)).not.toHaveProperty('waiting');
    await until(() => told.length === 1, 'the Being to be told');
    expect(told).toMatchObject([{ event: { type: 'decision_made', workId: id } }]);
    // The answer put the task into the Being's hands, and it accounts for it with @task end.
    expect(await atTask('here')).toMatchObject({ ok: true, item_id: id });
    expect(await atTask('end', { item_id: id, outcome: 'drop', reason: '人说不发了' })).toMatchObject({ ok: true, label: '排队中', outcome: 'drop' });
  });

  it('(6) 「这一类以后你自己定」 makes a rule and starts the dispatch; the same entry in the same project goes ahead and names the rule; another project still asks', async () => {
    const { command, note, self, drop, decide, rules, read, started, left, other, project, told, until, events } = await service();
    const id = await note('给客户发版本说明');
    const asked = await self(id, { touches: ['outward'] });
    expect((await decide(asked.decision_id, 'always')).status).toBe(200);
    const made = await rules();
    expect(made).toEqual([{ id: expect.stringMatching(/^rule_[0-9a-f-]{36}$/), project: project.id, touch: 'outward', by: '景明', at: expect.any(Number), fromDecision: asked.decision_id }]);
    expect((await events('rule_created')).map(event => [event.workId, event.actor.kind, event.title, event.threshold])).toEqual([
      [id, 'human', '授权规则生成：这个项目里碰「对外」的派发以后不再问', { touches: ['outward'], rules: [made[0].id] }]]);
    // Then it starts like 「这次可以」, and the Being is woken.
    expect(await started(id)).toHaveLength(1);
    expect(await read(id)).toMatchObject({ label: '在做', nextActor: 'being' });
    await until(() => told.length === 1, 'the Being to be told');
    // The Being reads the rules with @work config. The board does not carry them.
    expect((await command('config')).rules).toEqual(made);

    // The same entry, the same project: it goes ahead, and the event names the rule.
    await drop(id);
    const next = await note('给渠道发报价单');
    expect(await self(next, { touches: ['outward'] })).toMatchObject({ ok: true, label: '在做', nextActor: 'being' });
    expect((await left()).filter(event => event.workId === next).map(event => [event.type, event.detail, event.threshold])).toEqual([
      ['threshold_passed', `依据：规则 ${made[0].id}`, { touches: ['outward'], rules: [made[0].id] }]]);
    // The task it was made on does not ask again either.
    expect(await self(id, { touches: ['outward'] })).toMatchObject({ ok: true, label: '在做' });
    // Another entry in the same project asks, and so does the same entry in another project.
    await drop(next);
    expect(await self(next, { touches: ['outward', 'spend'] })).toEqual(ask('花钱', '给渠道发报价单'));
    const elsewhere = await note('给供应商发询价', { projectId: other.id });
    expect(await self(elsewhere, { touches: ['outward'] })).toEqual(ask('对外', '给供应商发询价'));
    expect(await started(elsewhere)).toEqual([]);
    expect(await rules()).toHaveLength(1);
  });

  it('(7) a person revokes a rule and the same kind of dispatch asks again; a Being can read the rules and can neither revoke, make nor change one', async () => {
    const { note, self, drop, decide, rules, person, being, events, started, command } = await service();
    const id = await note('给客户发版本说明');
    await decide((await self(id, { touches: ['outward'] })).decision_id, 'always');
    const [rule] = await rules();
    await drop(id);

    const refused = { status: 403, body: { ok: false, error: { code: 'forbidden_boundary', message: '授权规则只有人能撤，也只由人拍板生成。你能读：@work config。同类的事要再做，照常派发，没有规则就会问人。' } } };
    expect(await being(`rules/${rule.id}/revoke`, 'POST', {})).toEqual(refused);
    expect(await being('rules', 'POST', { project: rule.project, touch: 'spend' })).toEqual(refused);
    expect(await being(`rules/${rule.id}`, 'PATCH', { touch: 'spend' })).toEqual(refused);
    expect(await being(`rules/${rule.id}`, 'PUT', { keyword: '' })).toEqual(refused);
    expect(await being(`rules/${rule.id}`, 'DELETE')).toEqual(refused);
    expect((await being('rules')).body).toEqual({ ok: true, data: [rule] });
    expect(await rules()).toEqual([rule]);
    // No command of the Being's own channel changes one either: config only reads them back.
    expect((await command('config', { rules: [] })).rules).toEqual([rule]);
    // A person makes none by hand: a rule comes from an answer.
    expect((await person('rules', 'POST', { project: rule.project, touch: 'spend' })).status).toBe(405);

    // The rule still holds.
    expect(await self(id, { touches: ['outward'] })).toMatchObject({ ok: true, label: '在做' });
    await drop(id);
    // Revoked, it stays on the record and covers nothing.
    expect(await person(`rules/${rule.id}/revoke`, 'POST', {})).toMatchObject({ status: 400, body: { error: { code: 'invalid_argument', message: expect.stringContaining('请写明是谁撤销的。') } } });
    const revoked = await person(`rules/${rule.id}/revoke`, 'POST', { revokedBy: '你' });
    expect(revoked).toEqual({ status: 200, body: { ok: true, data: { ...rule, revokedAt: expect.any(Number), revokedBy: '你' } } });
    expect(await rules()).toEqual([revoked.body.data]);
    expect((await events('rule_revoked')).map(event => [event.actor.kind, event.actor.display, event.title, event.detail, event.threshold])).toEqual([
      ['human', '你', '授权规则撤销：碰「对外」的派发重新要问', `规则 ${rule.id}`, { touches: ['outward'], rules: [rule.id] }]]);
    expect(await person(`rules/${rule.id}/revoke`, 'POST', { revokedBy: '你' })).toMatchObject({ status: 409, body: { error: { code: 'already_exists', message: '这条授权规则已经由 你 撤销了。' } } });
    expect(await person('rules/rule_00000000-0000-0000-0000-000000000000/revoke', 'POST', { revokedBy: '你' })).toMatchObject({ status: 404, body: { error: { code: 'not_found' } } });

    const runs = (await started(id)).length;
    expect(await self(id, { touches: ['outward'] })).toEqual(ask('对外', '给客户发版本说明'));
    expect(await started(id)).toHaveLength(runs);
  });

  it('(8) only the top-level task is confirmed: what was allowed there a task below it does not ask again, and what was not is asked on the top-level task', async () => {
    const { atTask, note, self, drop, decide, decisions, read, left, started, item } = await service();
    const top = await note('办新品发布会');
    const { children } = await atTask('plan', { item_id: top, children: [{ title: '订场地', checks: ['订好了'] }, { title: '请嘉宾', checks: ['都回复了'] }] });
    const [venue, guests]: string[] = children.map((child: Reply) => child.item_id);
    const below = await atTask('plan', { item_id: guests, children: [{ title: '写邀请函', checks: ['写好了'] }] });
    const letter: string = below.children[0].item_id;

    // The top-level task is asked about and allowed once.
    const asked = await self(top, { touches: ['outward'] });
    expect(asked).toEqual(ask('对外', '办新品发布会'));
    await decide(asked.decision_id, 'once');
    await drop(top);

    // A task below it touches the same entry: it goes ahead, and the event names that decision.
    expect(await self(venue, { touches: ['outward'] })).toMatchObject({ ok: true, label: '在做' });
    expect((await left()).filter(event => event.workId === venue).map(event => [event.type, event.detail, event.threshold, event.cause])).toEqual([
      ['threshold_passed', `依据：决定 ${asked.decision_id}（这次可以）`, { touches: ['outward'], decisions: [asked.decision_id] }, { kind: 'decision', ref: asked.decision_id }]]);
    await drop(venue);
    // So does one two levels down.
    expect(await self(letter, { touches: ['outward'] })).toMatchObject({ ok: true, label: '在做' });
    await drop(letter);
    expect(await decisions()).toHaveLength(1);
    // The top-level task itself was allowed that once: its own next dispatch asks again.
    const repeat = await self(top, { touches: ['outward'] });
    expect(repeat).toEqual(ask('对外', '办新品发布会'));
    await decide(repeat.decision_id, 'no');

    // An entry nobody allowed is asked about, and the decision is on the top-level task, about the task below.
    const spend = await self(venue, { touches: ['outward', 'spend'] });
    expect(spend).toEqual(ask('花钱', '办新品发布会'));
    const card = (await decisions()).find(row => row.id === spend.decision_id)!;
    expect(card).toMatchObject({ workId: top, status: 'open', question: '「订场地」（「办新品发布会」下面的一件）要开工，会碰到：花钱。要做的是：订场地。可以吗？',
      threshold: { itemId: venue, touches: ['spend'] } });
    expect(await read(venue)).toMatchObject({ label: '等你', nextActor: 'you', waiting: { kind: 'authorization', handle: { kind: 'decision', ref: card.id } } });
    expect(await read(top)).toMatchObject({ label: '排队中' });
    expect(await read(top)).not.toHaveProperty('waiting');
    expect(await started(venue)).toHaveLength(1);
    // Allowed, the task below starts, and from then on that entry is settled for the tree as well.
    await decide(card.id, 'once');
    expect(await started(venue)).toHaveLength(2);
    expect(await item(venue)).toMatchObject({ activeRun: { taskId: expect.stringMatching(/^self_/) } });
    expect(await self(guests, { touches: ['spend'] })).toMatchObject({ ok: true, label: '在做' });
    // An answer of 「不做」 on the top-level task allows nothing below it.
    await drop(guests);
    expect(await self(guests, { touches: ['irreversible'] })).toEqual(ask('不可逆', '办新品发布会'));
  });

  it('putting a task back takes the question of its dispatch back with it, and a task below stops waiting when its top-level task is put back', async () => {
    const { atTask, note, self, decisions, read, events, person, decide } = await service();
    const top = await note('办新品发布会');
    const { children } = await atTask('plan', { item_id: top, children: [{ title: '订场地', checks: ['订好了'] }] });
    const venue: string = children[0].item_id;
    const asked = await self(venue, { touches: ['spend'] });
    expect(await read(venue)).toMatchObject({ label: '等你' });
    // The task that was dispatched cannot be called done past its own question, and can wait for it by name.
    expect(await atTask('end', { item_id: venue, outcome: 'waiting', decision_id: asked.decision_id })).toMatchObject({ ok: true, label: '等你', handle: { kind: 'decision', ref: asked.decision_id } });
    expect(await read(venue)).toMatchObject({ waiting: { kind: 'authorization' } });
    // Put back, the decision on the top-level task goes with it.
    expect(await atTask('end', { item_id: venue, outcome: 'drop', reason: '先不订了' })).toMatchObject({ ok: true, label: '排队中' });
    expect(await decisions()).toMatchObject([{ id: asked.decision_id, workId: top, status: 'withdrawn' }]);
    expect((await events('decision_withdrawn')).map(event => [event.workId, event.cause])).toEqual([[venue, { kind: 'decision', ref: asked.decision_id }]]);
    expect(await decide(asked.decision_id, 'once')).toMatchObject({ status: 409 });

    // The other way round: the top-level task is put back while a task below waits for a decision on it.
    const second = await self(venue, { touches: ['spend'] });
    expect(second.decision_id).not.toBe(asked.decision_id);
    await self(top, { touches: [], touches_reason: '只是排一下日程' });
    expect(await atTask('end', { item_id: top, outcome: 'drop', reason: '先做别的' })).toMatchObject({ ok: true });
    expect((await decisions()).map(row => row.status)).toEqual(['withdrawn', 'withdrawn']);
    expect(await read(venue)).toMatchObject({ label: '排队中', nextActor: 'being' });
    expect(await read(venue)).not.toHaveProperty('waiting');
    expect((await person(`events?since=0&workId=${venue}`)).body.data.events.at(-1)).toMatchObject({ type: 'waiting_cleared', detail: '等的那张决定卡作废了，等待随之结束。' });
  });
});

describe('4. the keyword table (1.4)', () => {
  it('has its defaults in one constant, which a first read answers', async () => {
    const { command, person } = await service();
    expect(workThresholdKeywords).toEqual({
      irreversible: ['push --force', 'force push', 'rm -rf', 'drop table', 'truncate'],
      outward: ['deploy', '部署', '上线', 'merge 到 main', 'merge 到 master', '合进主干', '发邮件', 'send email', '发帖', '发布', 'publish'],
      spend: ['付费', '购买', 'purchase', '订阅'],
      others: [],
    });
    expect((await person('settings')).body.data).toMatchObject({ keywords: workThresholdKeywords, keywordChanges: [], rules: [] });
    expect(await command('config')).toMatchObject({ keywords: workThresholdKeywords, keywordChanges: [] });
  });

  it('(9) a Being adds a word, on the record; a Being that would remove one is refused; a person removes one, on the record', async () => {
    const { command, being, person, events, note, self, root } = await service();
    const id = await note('把周报推送给全员');
    expect(await self(id)).toMatchObject({ ok: true, label: '在做' });
    await self(id).then(() => undefined);

    // The Being adds a word, by the command it reads the settings with. The table then stops what it did not stop before.
    const added = await command('config', { touch: 'outward', add: ' 推送 ', reason: '推送是发给别人看的' });
    expect(added.keywords.outward).toEqual([...workThresholdKeywords.outward, '推送']);
    expect(added.keywordChanges).toEqual([{ at: expect.any(Number), by: 'being', touch: 'outward', word: '推送', change: 'added', reason: '推送是发给别人看的' }]);
    expect((await events('settings_changed')).map(event => [event.actor.kind, event.title, event.detail, event.keyword, event.setting])).toEqual([
      ['being', '配置改动：对外的关键词加了「推送」', '推送是发给别人看的', { touch: 'outward', word: '推送', change: 'added' }, undefined]]);
    const next = await note('把月报推送给全员');
    expect(await self(next)).toEqual(unconfirmed(['outward', '推送']));
    // A word that is there already changes nothing and leaves no second event.
    expect((await command('config', { touch: 'outward', add: '推送' })).keywords.outward).toEqual(added.keywords.outward);
    expect(await events('settings_changed')).toHaveLength(1);
    // It is kept in the Being's settings file, beside the three numbers, which stay what they were.
    const saved = JSON.parse(await readFile(path.join(root, 'work-projects', 'settings', createHash('sha256').update(endpoint).digest('hex') + '.json'), 'utf8'));
    expect(saved.keywords.outward).toContain('推送');
    expect(added.settings).toEqual({ graceMinutes: 15, autoRunLimit: 10, autoRunHours: 8 });

    // The Being removes none: neither its own word nor a default, by the route or by the command.
    const refused = { ok: false, error: { code: 'forbidden_boundary', message: '关键词只有人能删。你可以加词：@work config {"touch":"…","add":"…"}。' } };
    expect(await being('settings/keywords', 'PUT', { touch: 'outward', remove: '推送', reason: '不想被拦' })).toEqual({ status: 403, body: refused });
    expect(await being('settings/keywords', 'PUT', { touch: 'outward', remove: '部署', reason: '不想被拦' })).toEqual({ status: 403, body: refused });
    await expect(command('config', { touch: 'outward', remove: '推送', reason: '不想被拦' })).rejects.toThrow('关键词只有人能删');
    expect((await command('config')).keywords.outward).toEqual(added.keywords.outward);
    expect(await events('settings_changed')).toHaveLength(1);

    // A person removes one, with the reason. One change at a time, a word that is there, an entry that has words.
    const wrong = (message: string, status = 400) => ({ status, body: { ok: false, error: { code: status === 404 ? 'not_found' : 'invalid_argument', message } } });
    expect(await person('settings/keywords', 'PUT', { touch: 'outward', remove: '推送' })).toEqual(wrong('删掉「推送」以后，带这个词的派发不再被拦下来确认，必须写明理由（reason）。加词不用。'));
    expect(await person('settings/keywords', 'PUT', { touch: 'outward', remove: '群发', reason: '没有这个词' })).toEqual(wrong(`outward 的关键词里没有「群发」。现在有：${added.keywords.outward.join('、')}`, 404));
    expect(await person('settings/keywords', 'PUT', { touch: 'outward', add: '群发', remove: '推送', reason: '换一个' })).toEqual(wrong('一次改一个词：带 add 或 remove 其中一个，是不超过 80 个字符的文字。'));
    expect(await person('settings/keywords', 'PUT', { touch: 'everything', add: '群发' })).toEqual(wrong('touch 无效：只能是 irreversible / outward / spend / others。'));
    const removed = await person('settings/keywords', 'PUT', { touch: 'outward', remove: '推送', reason: '周报月报每周都推，不用每次确认' });
    expect(removed.status).toBe(200);
    expect(removed.body.data.keywords).toEqual(workThresholdKeywords);
    expect(removed.body.data.keywordChanges.map((row: Reply) => [row.by, row.word, row.change, row.reason])).toEqual([
      ['being', '推送', 'added', '推送是发给别人看的'], ['human', '推送', 'removed', '周报月报每周都推，不用每次确认']]);
    expect((await events('settings_changed')).at(-1)).toMatchObject({ actor: { kind: 'human' }, title: '配置改动：对外的关键词删了「推送」', detail: '周报月报每周都推，不用每次确认',
      keyword: { touch: 'outward', word: '推送', change: 'removed' } });
    expect(await self(next)).toMatchObject({ ok: true, label: '在做' });
    // A person adds too, and to an entry that had none; and removes a default.
    expect((await person('settings/keywords', 'PUT', { touch: 'others', add: '同事的分支' })).body.data.keywords.others).toEqual(['同事的分支']);
    expect((await person('settings/keywords', 'PUT', { touch: 'spend', remove: '订阅', reason: '订阅邮件列表不花钱' })).body.data.keywords.spend).toEqual(['付费', '购买', 'purchase']);
    expect(await events('settings_changed')).toHaveLength(4);

    // Taking back the last change of a number is still about the numbers: a keyword change is not what it undoes.
    expect(await person('settings/revert', 'POST')).toMatchObject({ status: 404, body: { error: { message: '没有可以撤回的改动：你还没有改过配置。' } } });
    expect((await person('settings')).body.data.changes).toEqual([]);
  });
});

describe('5. the manual (1.5)', () => {
  it('(10) is at most 800 characters, and says each of the five values in a word, that touches:[] needs a reason, and that a stopped dispatch waits for a person', () => {
    expect(taskManualCap).toBe(800);
    expect([...taskManual].length).toBeLessThanOrEqual(800);
    for (const said of ['irreversible 不可逆', 'outward 对外', 'spend 花钱', 'others 别人的', 'ambiguous 歧义', '不碰写 touches:[] 带 touches_reason', '被拦等人拍板'])
      expect(taskManual).toContain(said);
    expect(taskManual).toContain('入账、拆、派可带 touches:[…] 申报碰什么');
    // Every value the manual names is one the service takes, and it names all of them.
    expect([...taskManual.matchAll(/(\w+) (?:不可逆|对外|花钱|别人的|歧义)/g)].map(match => match[1])).toEqual(Object.keys(workTouches));
  });
});

describe('6. the list of rules on the page (1.3)', () => {
  const rule = (fields: Partial<WorkAuthRule>): WorkAuthRule => ({ id: 'rule_1', project: 'proj_site', touch: 'outward', by: '景明', at: Date.UTC(2026, 10, 27, 9), fromDecision: 'decision_1', ...fields });
  const list = (rules: WorkAuthRule[]) => renderToStaticMarkup(createElement(WorkAuthRules, { rules, projects: [{ id: 'proj_site', name: '官网改版' }], busy: false, onRevoke() {} }));

  it('lists every rule with its project and entry, offers 撤销 on the ones in force, and keeps a revoked one in sight without it', () => {
    expect(list([])).toBe('');
    const html = list([rule({}), rule({ id: 'rule_2', touch: 'spend', keyword: '订阅', project: '' }), rule({ id: 'rule_3', touch: 'others', revokedAt: Date.UTC(2026, 10, 28, 9), revokedBy: '你' })]);
    const rows = [...html.matchAll(/<li[^>]*>(.*?)<\/li>/gs)].map(match => match[1]);
    expect(rows).toHaveLength(3);
    expect(html).toContain('授权规则<span');
    expect(html).toContain('2 条在用');
    expect(rows[0]).toContain('<strong>在用</strong>：官网改版里碰「对外」');
    expect(rows[0]).toContain('的派发不用问');
    expect(rows[0]).toMatch(/<button type="button" aria-label="撤销这条规则：碰「对外」的派发不用问">撤销<\/button>/);
    expect(rows[1]).toContain('没有项目的任务里碰「花钱」');
    expect(rows[1]).toContain('、带「订阅」');
    // The revoked one is last, says so, and has nothing left to press.
    expect(rows[2]).toContain('<strong>已撤销</strong>：官网改版里碰「别人的东西」');
    expect(rows[2]).toContain('撤销</span>');
    expect(rows[2]).not.toContain('<button');
    // None of the words the task pages never print.
    const said = html.replace(/<[^>]*>/g, '\n');
    for (const word of ['item', 'run', 'delivery', 'verdict', '运行', '交付', 'rule_', 'decision_']) expect(said).not.toContain(word);
  });

  it('is read from the task service, and 撤销 asks it to revoke that rule', async () => {
    const { note, self, decide, rules, person } = await service();
    await decide((await self(await note('给客户发版本说明'), { touches: ['outward'] })).decision_id, 'always');
    const [made] = await rules();
    expect((await person('rules')).body).toEqual({ ok: true, data: [made] });
    expect((await person(`rules/${made.id}/revoke`, 'POST', { revokedBy: '你' })).body.data).toMatchObject({ id: made.id, revokedAt: expect.any(Number) });
    expect(list(await rules())).toContain('<strong>已撤销</strong>');
  });
});
