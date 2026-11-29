import { createHash } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentBridge } from '../desktop/main/agent-bridge/registry';
import { keywordFound, keywordText, workThresholdKeywords } from '../desktop/main/portal/work-settings';
import { WorkAuthRules } from '../desktop/renderer/app/components/work-auth-rules';
import { WorkDecisionCard } from '../desktop/renderer/app/components/work-decision-card';
import type { SceneTask, SubagentStep, WorkProject } from '../desktop/shared/types';
import { workThresholdChoices, workTouches, type WorkAuthRule, type WorkDecision, type WorkEvent } from '../desktop/shared/work';
import { taskChildFields, taskManual, taskManualCap, taskVerbs } from '../desktop/shared/work-task';
import { endpoint, scene, scheduleFixture } from './work-schedule-fixture';

// S5b and S5c: the threshold (D10). A dispatch that touches something a Being does not do on its own word is stopped
// before it starts, when the Being asks for it with `@task dispatch` or a rule starts the task by itself. A person who
// presses 「开始」 on the page is the one who would be asked: that dispatch goes ahead and says so on the record.

const closers: (() => unknown)[] = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });
type Reply = Record<string, any>;

/**
 * The task service of the schedule fixture with one native executor, Codex, that this test plays, and two registered
 * projects. A run Codex was given stays `running` until the test ends it with `report`. While `executor.down` is set,
 * Codex does not start anything: a dispatch to it fails.
 */
async function service() {
  const fixture = await scheduleFixture();
  closers.push(fixture.close);
  const native: SceneTask[] = [];
  const steps = new Map<string, SubagentStep[]>();
  const executor = { down: false };
  fixture.network.bridge = new AgentBridge([{
    id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
    list: async () => ({ projects: [], tasks: native }),
    start: async (directory, message) => {
      if (executor.down) throw new Error('codex did not start');
      const nativeId = `n${native.length + 1}`;
      native.push({ id: `agent_codex_${nativeId}`, nativeId, executor: 'codex', workdir: directory, status: 'running', createdAt: Date.now(), sceneId: '', brief: message });
      steps.set(nativeId, [{ at: Date.now(), kind: 'started', input: message }]);
      return nativeId;
    },
    read: async nativeId => {
      const task = native.find(row => row.nativeId === nativeId)!;
      return { taskId: task.id, steps: [], turns: [{ task: { ...task, id: `${task.id}:turn` }, steps: steps.get(nativeId)! }] };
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
  /** Codex ends a run and says so. */
  const report = async (taskId: string, status: SceneTask['status'], output: string) => {
    const task = native.find(row => row.id === taskId)!;
    steps.get(task.nativeId!)!.push({ at: Date.now(), kind: 'message', output });
    Object.assign(task, { status, endedAt: Date.now() });
    await patrol();
  };
  /** The project records of the Being, as they are in its file, and the file. */
  const projectFile = path.join(fixture.root, 'work-projects', createHash('sha256').update(endpoint).digest('hex') + '.json');
  const projects = async () => JSON.parse(await readFile(projectFile, 'utf8')) as WorkProject[];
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
  /** A task that a rule starts by itself, with Codex, once its one child is done; and that child done. The next patrol starts it. */
  const armed = async (title: string) => {
    const parent: string = (await fixture.atTask('note', { title, checks: ['办完了'], projectId: project.id, touches: [], touches_reason: '入账时还没有要往外发的事' })).item_id;
    const child = await fixture.task('定方案', { projectId: project.id, parentId: parent });
    expect((await fixture.person(`items/${child}/complete`, 'POST', { source: 'human_confirmed' })).status).toBe(200);
    expect((await fixture.person(`items/${parent}/automation`, 'POST', { scene_id: scene.scene_id, wakeup: { kind: 'children_done', executor: 'codex', instruction: '接着办' } })).status).toBe(200);
    return parent;
  };
  return { ...fixture, native, executor, project, other, patrol, report, projectFile, projects, item, note, self, drop, decide, rules, left, started, armed };
}

/** What a dispatch that hit a keyword is told, word for word. */
const unconfirmed = (...hits: [touch: keyof typeof workTouches, word: string][]) => ({ ok: false,
  error: { code: 'threshold_unconfirmed', message: `这次派发没有开工：要做的事里有门槛词，而你没有申报碰不碰。命中：${hits.map(([touch, word]) => `${word}（${touch} ${workTouches[touch]}）`).join('；')}。` },
  hits: hits.map(([touch, word]) => ({ touch, word })), next_action: '碰了就带 touches:[…] 重发；没碰就带 touches:[] 和 touches_reason 重发', retryable: false });
/** What a dispatch a person has to allow first is told, word for word. */
const ask = (touches: string, top: string, decisionId: unknown = expect.stringMatching(/^decision_/)) => ({ ok: false,
  error: { code: 'threshold_ask', message: `这次派发没有开工：它会碰到${touches}这种事，要人先拍板。决定卡开在「${top}」上。` },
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
    expect((await events('work_created')).at(-1)).toMatchObject({ detail: '带 1 条检查项：域名没过期。申报碰到：「会被外面看到的」、「要花钱的」', threshold: { touches: ['outward', 'spend'] } });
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
    expect(paid).toEqual(ask('「要花钱的」', '续费域名'));
    // What is declared with a dispatch is kept on the run it starts.
    await decide(paid.decision_id, 'once');
    const run = (await item(planned.children[0].item_id)).activeRun!.taskId;
    expect(run).toMatch(/^self_/);
    const plain = await note('订会议室');
    const { run_id } = await self(plain, { touches: [], touches_reason: '内部会议室，不用付钱' });
    expect(await item(plain)).toMatchObject({ runTouches: { [run_id]: { touches: [], reason: '内部会议室，不用付钱' } } });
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
    expect(declined[0]).toMatchObject({ workId: id, actor: { kind: 'being' }, source: 'self_report', title: '申报不碰门槛：不算「会被外面看到的」这种事', detail: '命中的词：上线。Being 的理由：只写文档，不动线上',
      threshold: { touches: [], hits: [{ touch: 'outward', word: '上线' }], reason: '只写文档，不动线上' } });
    expect(await decisions()).toEqual([]);
    // A person reads it in the stream of events and on the task.
    const stream = (await person('events?since=0&limit=500')).body.data.events as WorkEvent[];
    expect(stream.filter(event => event.type === 'threshold_declined').map(event => [event.workId, event.title])).toEqual([[id, '申报不碰门槛：不算「会被外面看到的」这种事']]);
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
    expect(asked).toEqual(ask('「会动到别人东西的」', '改别人仓库里的配置'));
    expect((await decisions())[0]).toMatchObject({ threshold: { itemId: outside, touches: ['others'] } });
  });

  it('(4) does not start a dispatch that declares outward with no rule: a decision on the top-level task, the task reads 等你, and waits for authorization with that decision as its handle', async () => {
    const { atTask, note, self, decisions, read, item, started, left, native, events, person } = await service();
    const id = await note('给客户发版本说明');
    const asked = await self(id, { touches: ['outward'] });
    expect(asked).toEqual(ask('「会被外面看到的」', '给客户发版本说明'));
    expect(await started(id)).toEqual([]);

    const cards = await decisions();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ id: asked.decision_id, workId: id, status: 'open', createdBy: '系统', sceneId: scene.scene_id,
      question: '「给客户发版本说明」要开工，会碰到「会被外面看到的」这种事。要做的是：给客户发版本说明。可以吗？',
      threshold: { itemId: id, touches: ['outward'], dispatch: { by: 'being', sceneId: scene.scene_id, executor: 'self', declared: { touches: ['outward'] } } } });
    expect(cards[0].options).toEqual([
      { id: 'once', label: '这次可以', consequence: '只放行这一次，马上按原样开工；下次碰到同样的事还会再问你。' },
      { id: 'no', label: '不行', consequence: '这次不开工；会告诉 Being，由它决定这件任务接下来怎么办。' },
      { id: 'always', label: '这一类以后你自己定', consequence: '这次马上按原样开工，并记成一条规则：这个项目里碰到「会被外面看到的」这种事，以后不用先问你；在「规则与设置」里随时能撤销。' }]);
    expect(cards[0].options.map(option => option.label)).toEqual(Object.values(workThresholdChoices));

    expect(await read(id)).toMatchObject({ uiState: 'waiting_you', label: '等你', nextActor: 'you',
      stateReason: '等你点头：开工会碰到「会被外面看到的」这种事，要人拍板', waiting: { kind: 'authorization', detail: '开工会碰到「会被外面看到的」这种事，要人拍板', handle: { kind: 'decision', ref: asked.decision_id } } });
    expect(((await atTask('board')).items as Reply[]).find(row => row.item_id === id)).toMatchObject({ label: '等你', nextActor: 'you' });
    // The Being has nothing left to say about the task this turn: the dispatch that was stopped is its account of it.
    expect(await item(id)).toMatchObject({ lastEnd: { outcome: 'ask', by: { kind: 'system', id: 'threshold' }, handle: { kind: 'decision', ref: asked.decision_id } } });
    expect((await events('turn_ended')).filter(event => event.workId === id)).toMatchObject([{ outcome: 'ask', actor: { kind: 'system', id: 'threshold' }, cause: { kind: 'decision', ref: asked.decision_id } }]);
    expect((await person('gate?turn_start_seq=0')).body.data).toMatchObject({ verdict: 'pass' });
    expect(await left()).toEqual([]);

    // Asked once: the same dispatch again is told about the same decision.
    expect(await self(id, { touches: ['outward'] })).toEqual(ask('「会被外面看到的」', '给客户发版本说明', asked.decision_id));
    expect(await decisions()).toHaveLength(1);

    // What is to be done is in the question: the instruction, up to 200 characters of it.
    const long = await note('整理客户名单');
    const instruction = `${'把名单发给渠道经理。'.repeat(20)}尾巴`;
    expect([...instruction].length).toBe(202);
    const sent = await atTask('dispatch', { item_id: long, executor: 'codex', instruction, touches: ['outward', 'others'] });
    expect(sent).toEqual(ask('「会被外面看到的」、「会动到别人东西的」', '整理客户名单'));
    const card = (await decisions()).find(row => row.id === sent.decision_id)!;
    expect(card.question).toBe(`「整理客户名单」要开工，会碰到「会被外面看到的」、「会动到别人东西的」这种事。要做的是：${instruction.slice(0, 200)}。可以吗？`);
    expect(card.question).not.toContain('尾巴');
    expect(native).toEqual([]);
  });

  it('(6) ambiguous is only ever declared: no keyword stands for it', async () => {
    const { note, self, being, person } = await service();
    expect(Object.keys(workThresholdKeywords)).toEqual(['irreversible', 'outward', 'spend', 'others']);
    const id = await note('这句话有两种读法，有歧义，ambiguous');
    expect(await self(id)).toMatchObject({ ok: true, label: '在做' });
    for (const by of [being, person]) expect(await by('settings/keywords', 'PUT', { touch: 'ambiguous', add: '歧义' })).toEqual({ status: 400,
      body: { ok: false, error: { code: 'invalid_argument', message: '「有歧义的」这一类（ambiguous）没有关键词：它只认申报。' } } });
    const declared = await note('按第二种读法改合同模板');
    expect(await self(declared, { touches: ['ambiguous'] })).toEqual(ask('「有歧义的」', '按第二种读法改合同模板'));
  });

  it('(11) a rule that starts a task by itself goes through the same threshold: a hit opens the decision, and nothing starts in silence', async () => {
    const { patrol, item, read, decisions, decide, native, events, left, armed } = await service();
    const id = await armed('新版官网上线');
    await patrol();
    // Nobody is there to say whether the word means what it says, so it counts.
    expect(native).toEqual([]);
    const [card] = await decisions();
    expect(card).toMatchObject({ workId: id, status: 'open', question: '「新版官网上线」要开工，会碰到「会被外面看到的」这种事。要做的是：接着办。可以吗？',
      threshold: { itemId: id, touches: ['outward'], words: { outward: ['上线'] }, dispatch: { by: 'system', automatic: 'wakeup', instruction: '接着办' } } });
    expect(await read(id)).toMatchObject({ label: '等你', nextActor: 'you', waiting: { kind: 'authorization', handle: { kind: 'decision', ref: card.id } }, wakeup: { status: 'armed' } });
    expect((await events('waiting_set')).filter(event => event.workId === id)).toMatchObject([{ actor: { kind: 'system', id: 'threshold' }, title: '这件事要你点头才能开工', cause: { kind: 'decision', ref: card.id } }]);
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

    // 「不行」: nothing starts, and the rule stops instead of asking again at every patrol.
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

  it('「这一类以后你自己定」 on a word that counted with nobody there makes a rule for that word only', async () => {
    const { patrol, decisions, decide, rules, native, project, read, left, armed } = await service();
    const id = await armed('发布三月版本');
    await patrol();
    expect(native).toEqual([]);
    expect(await read(id)).toMatchObject({ label: '等你', waiting: { kind: 'authorization' } });
    const [card] = await decisions();
    expect(card.threshold).toMatchObject({ itemId: id, touches: ['outward'], words: { outward: ['发布'] }, dispatch: { by: 'system', automatic: 'wakeup' } });

    expect((await decide(card.id, 'always')).status).toBe(200);
    expect(native).toHaveLength(1);
    expect(await rules()).toMatchObject([{ project: project.id, touch: 'outward', keyword: '发布', fromDecision: card.id }]);
    // The word is covered. Another word of the same entry is not.
    const again = await armed('发布四月版本');
    await patrol();
    expect(native).toHaveLength(2);
    expect((await left()).filter(event => event.workId === again)).toMatchObject([{ type: 'threshold_passed', threshold: { touches: ['outward'], rules: [(await rules())[0].id] } }]);
    const different = await armed('新版上线');
    await patrol();
    expect((await decisions()).find(row => row.threshold?.itemId === different)).toMatchObject({ status: 'open', threshold: { touches: ['outward'], words: { outward: ['上线'] } } });
    expect(native).toHaveLength(2);
  });
});

describe('3. after the person answers (1.3)', () => {
  it('(5) 「这次可以」 starts the dispatch as it was asked for, once, and wakes the Being; the same dispatch of the same task asks again', async () => {
    const { note, self, drop, decide, decisions, read, started, told, until, left, being, item, events } = await service();
    const id = await note('给客户发版本说明');
    const asked = await self(id, { touches: ['outward'], instruction: '按邮件模板发' });
    expect(asked).toEqual(ask('「会被外面看到的」', '给客户发版本说明'));
    // Only a person answers it. A Being that could would be allowing itself.
    expect(await being(`decisions/${asked.decision_id}/decide`, 'POST', { choice: 'once', decidedBy: 'Being' })).toEqual({ status: 403,
      body: { ok: false, error: { code: 'forbidden_boundary', message: '这张卡问的是能不能越过门槛，只有人能拍板。等人拍，拍了你会被叫醒。' } } });
    expect(await started(id)).toEqual([]);

    expect((await decide(asked.decision_id, 'once')).body).toMatchObject({ ok: true, data: { status: 'decided', choice: 'once', threshold: { usedAt: expect.any(Number) } } });
    expect(await started(id)).toHaveLength(1);
    expect(await read(id)).toMatchObject({ label: '在做', nextActor: 'being', activeRun: { taskId: expect.stringMatching(/^self_/) } });
    expect(await read(id)).not.toHaveProperty('waiting');
    expect(await item(id)).toMatchObject({ runTouches: { [(await item(id)).activeRun!.taskId]: { touches: ['outward'] } } });
    // The sentence says which answer it rests on; which decision that was is in `threshold`, by its ID. The system judged this, so the word is the system's (S7b 1.3).
    expect((await left()).map(event => [event.type, event.source, event.title, event.detail, event.threshold])).toEqual([
      ['threshold_passed', 'external_receipt', '不用先问你，可以开工', '开工会碰到「会被外面看到的」这种事。依据：你答过「这次可以」。', { touches: ['outward'], decisions: [asked.decision_id] }]]);
    // The Being is woken with the answer, once, about the task that was dispatched.
    await until(() => told.length === 1, 'the Being to be told');
    expect(told).toMatchObject([{ scene_id: scene.scene_id, event: { type: 'decision_made', workId: id } }]);
    expect((await events('decision_made')).map(event => [event.workId, event.title])).toEqual([[id, `决定已下：${(await decisions())[0].question} → 这次可以`]]);

    // It allowed that one dispatch. The same one again is asked about again, on a new decision.
    await drop(id);
    const again = await self(id, { touches: ['outward'], instruction: '按邮件模板发' });
    expect(again).toEqual(ask('「会被外面看到的」', '给客户发版本说明'));
    expect(again.decision_id).not.toBe(asked.decision_id);
    expect(await started(id)).toHaveLength(1);
    expect((await decisions()).map(row => row.status).sort()).toEqual(['decided', 'open']);
    expect(told).toHaveLength(1);
  });

  it('「不行」 starts nothing and wakes the Being, which then says where the task goes', async () => {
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
      [id, 'human', '这个项目里碰到「会被外面看到的」这种事，以后不用先问', { touches: ['outward'], rules: [made[0].id] }]]);
    // Then it starts like 「这次可以」, and the Being is woken.
    expect(await started(id)).toHaveLength(1);
    expect(await read(id)).toMatchObject({ label: '在做', nextActor: 'being' });
    await until(() => told.length === 1, 'the Being to be told');
    // The Being reads the rules with @work config. The board does not carry them.
    expect((await command('config')).rules).toEqual(made);

    // The same entry, the same project: it goes ahead, and the event names the rule, by its ID in `threshold`.
    await drop(id);
    const next = await note('给渠道发报价单');
    expect(await self(next, { touches: ['outward'] })).toMatchObject({ ok: true, label: '在做', nextActor: 'being' });
    expect((await left()).filter(event => event.workId === next).map(event => [event.type, event.detail, event.threshold])).toEqual([
      ['threshold_passed', '开工会碰到「会被外面看到的」这种事。依据：你之前答过「这一类以后你自己定」。', { touches: ['outward'], rules: [made[0].id] }]]);
    // The task it was made on does not ask again either.
    expect(await self(id, { touches: ['outward'] })).toMatchObject({ ok: true, label: '在做' });
    // Another entry in the same project asks, and so does the same entry in another project.
    await drop(next);
    expect(await self(next, { touches: ['outward', 'spend'] })).toEqual(ask('「要花钱的」', '给渠道发报价单'));
    const elsewhere = await note('给供应商发询价', { projectId: other.id });
    expect(await self(elsewhere, { touches: ['outward'] })).toEqual(ask('「会被外面看到的」', '给供应商发询价'));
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
      ['human', '你', '碰到「会被外面看到的」这种事，重新要先问', undefined, { touches: ['outward'], rules: [rule.id] }]]);
    expect(await person(`rules/${rule.id}/revoke`, 'POST', { revokedBy: '你' })).toMatchObject({ status: 409, body: { error: { code: 'already_exists', message: '这条授权规则已经由 你 撤销了。' } } });
    expect(await person('rules/rule_00000000-0000-0000-0000-000000000000/revoke', 'POST', { revokedBy: '你' })).toMatchObject({ status: 404, body: { error: { code: 'not_found' } } });

    const runs = (await started(id)).length;
    expect(await self(id, { touches: ['outward'] })).toEqual(ask('「会被外面看到的」', '给客户发版本说明'));
    expect(await started(id)).toHaveLength(runs);
  });

  it('(8) only the top-level task is confirmed: what was allowed there a task below it does not ask again while the top-level task is in hand, and what was not is asked on the top-level task', async () => {
    const { atTask, note, self, drop, decide, decisions, read, left, started, item } = await service();
    const top = await note('办新品发布会');
    const { children } = await atTask('plan', { item_id: top, children: [{ title: '订场地', checks: ['订好了'] }, { title: '请嘉宾', checks: ['都回复了'] }] });
    const [venue, guests]: string[] = children.map((child: Reply) => child.item_id);
    const below = await atTask('plan', { item_id: guests, children: [{ title: '写邀请函', checks: ['写好了'] }] });
    const letter: string = below.children[0].item_id;

    // The top-level task is asked about and allowed once. From then on it is in the Being's hands.
    const asked = await self(top, { touches: ['outward'] });
    expect(asked).toEqual(ask('「会被外面看到的」', '办新品发布会'));
    await decide(asked.decision_id, 'once');
    expect(await read(top)).toMatchObject({ label: '在做', nextActor: 'being' });

    // A task below it touches the same entry: it goes ahead, and the event names that decision.
    expect(await self(venue, { touches: ['outward'] })).toMatchObject({ ok: true, label: '在做' });
    expect((await left()).filter(event => event.workId === venue).map(event => [event.type, event.detail, event.threshold, event.cause])).toEqual([
      ['threshold_passed', '开工会碰到「会被外面看到的」这种事。依据：你答过「这次可以」。', { touches: ['outward'], decisions: [asked.decision_id] }, { kind: 'decision', ref: asked.decision_id }]]);
    await drop(venue);
    // So does one two levels down.
    expect(await self(letter, { touches: ['outward'] })).toMatchObject({ ok: true, label: '在做' });
    await drop(letter);
    expect(await decisions()).toHaveLength(1);

    // An entry nobody allowed is asked about, and the decision is on the top-level task, about the task below.
    const spend = await self(venue, { touches: ['outward', 'spend'] });
    expect(spend).toEqual(ask('「要花钱的」', '办新品发布会'));
    const card = (await decisions()).find(row => row.id === spend.decision_id)!;
    expect(card).toMatchObject({ workId: top, status: 'open', question: '「订场地」（「办新品发布会」下面的一件）要开工，会碰到「要花钱的」这种事。要做的是：订场地。可以吗？',
      threshold: { itemId: venue, touches: ['spend'] } });
    expect(await read(venue)).toMatchObject({ label: '等你', nextActor: 'you', waiting: { kind: 'authorization', handle: { kind: 'decision', ref: card.id } } });
    expect(await read(top)).toMatchObject({ label: '在做' });
    expect(await read(top)).not.toHaveProperty('waiting');
    expect(await started(venue)).toHaveLength(1);
    // Allowed, the task below starts, and from then on that entry is settled for the tree as well.
    await decide(card.id, 'once');
    expect(await started(venue)).toHaveLength(2);
    expect(await item(venue)).toMatchObject({ activeRun: { taskId: expect.stringMatching(/^self_/) } });
    expect(await self(guests, { touches: ['spend'] })).toMatchObject({ ok: true, label: '在做' });
    await drop(guests);

    // An answer of 「不行」 on the top-level task allows nothing below it: the next task that touches the entry is asked about again.
    const refused = await self(guests, { touches: ['irreversible'] });
    expect(refused).toEqual(ask('「撤不回的」', '办新品发布会'));
    await decide(refused.decision_id, 'no');
    const second = await self(letter, { touches: ['irreversible'] });
    expect(second).toEqual(ask('「撤不回的」', '办新品发布会'));
    expect(second.decision_id).not.toBe(refused.decision_id);
    await decide(second.decision_id, 'no');

    // S5c 1.3: put back, the top-level task takes its 「这次可以」 with it. Its own next dispatch asks again, and so does a task below it, for both entries.
    await drop(top);
    expect((await decisions()).filter(row => row.choice === 'once').map(row => row.threshold)).toMatchObject([{ endedAt: expect.any(Number) }, { endedAt: expect.any(Number) }]);
    const repeat = await self(top, { touches: ['outward'] });
    expect(repeat).toEqual(ask('「会被外面看到的」', '办新品发布会'));
    expect(repeat.decision_id).not.toBe(asked.decision_id);
    expect(await self(guests, { touches: ['outward', 'spend'] })).toEqual(ask('「会被外面看到的」、「要花钱的」', '办新品发布会'));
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

describe('3b. a task with no project says where its rule will count (S6b 3)', () => {
  it('the card, the update and the rule all say 「没有项目的任务」, never 「这个项目」', async () => {
    const { note, self, decisions, decide, rules, events, started } = await service();
    const id = await note('给合作方发活动通知', { projectId: '' });
    const asked = await self(id, { touches: ['outward'] });
    expect(asked.error.code).toBe('threshold_ask');
    const [card] = await decisions();
    expect(card.options.map(option => option.label)).toEqual(Object.values(workThresholdChoices));
    expect(card.options[2].consequence).toBe('这次马上按原样开工，并记成一条规则：没有项目的任务里碰到「会被外面看到的」这种事，以后不用先问你；在「规则与设置」里随时能撤销。');
    expect(JSON.stringify(card)).not.toContain('这个项目');
    expect((await decide(asked.decision_id, 'always')).status).toBe(200);
    const made = await rules();
    expect(made).toMatchObject([{ project: '', touch: 'outward', fromDecision: asked.decision_id }]);
    expect((await events('rule_created')).map(event => event.title)).toEqual(['没有项目的任务里碰到「会被外面看到的」这种事，以后不用先问']);
    expect(await started(id)).toHaveLength(1);
    // The rule covers the tasks it said it would: another one without a project goes ahead, one in a project still asks.
    const next = await note('给合作方发会后总结', { projectId: '' });
    expect(await self(next, { touches: ['outward'] })).toMatchObject({ ok: true, label: '在做' });
    const inProject = await note('给客户发版本说明');
    expect((await self(inProject, { touches: ['outward'] })).error.code).toBe('threshold_ask');
    expect((await decisions()).find(row => row.workId === inProject)!.options[2].consequence).toContain('这个项目里碰到');
  });
});

describe('4. the keyword table (1.4)', () => {
  it('has its defaults in one constant, which a first read answers', async () => {
    const { command, person } = await service();
    expect(workThresholdKeywords).toEqual({
      irreversible: ['push --force', 'force push', 'rm -rf', 'drop table', 'truncate'],
      outward: ['deploy', '部署', '上线', 'merge 到 main', 'merge 到 master', '合进主干', '合进 main', '合进 master', '发邮件', 'send email', '发帖', '发布', 'publish'],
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
    expect(added.keywordChanges).toEqual([{ id: expect.any(String), at: expect.any(Number), by: 'being', touch: 'outward', word: '推送', change: 'added', reason: '推送是发给别人看的' }]);
    expect((await events('settings_changed')).map(event => [event.actor.kind, event.title, event.detail, event.keyword, event.setting])).toEqual([
      ['being', '设置改动：「会被外面看到的」这一类加了「推送」这个词', '推送是发给别人看的', { touch: 'outward', word: '推送', change: 'added' }, undefined]]);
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
    expect(await person('settings/keywords', 'PUT', { touch: 'outward', remove: '推送' })).toEqual(wrong('删掉「推送」以后，带这个词的派发不再被拦下来确认，要写一句为什么。加词不用。'));
    expect(await person('settings/keywords', 'PUT', { touch: 'outward', remove: '群发', reason: '没有这个词' })).toEqual(wrong(`「会被外面看到的」这一类的关键词里没有「群发」。现在有：${added.keywords.outward.join('、')}`, 404));
    expect(await person('settings/keywords', 'PUT', { touch: 'outward', add: '群发', remove: '推送', reason: '换一个' })).toEqual(wrong('一次改一个词：带 add 或 remove 其中一个，是不超过 80 个字符的文字。'));
    expect(await person('settings/keywords', 'PUT', { touch: 'everything', add: '群发' })).toEqual(wrong('touch 无效：只能是 irreversible / outward / spend / others。'));
    const removed = await person('settings/keywords', 'PUT', { touch: 'outward', remove: '推送', reason: '周报月报每周都推，不用每次确认' });
    expect(removed.status).toBe(200);
    expect(removed.body.data.keywords).toEqual(workThresholdKeywords);
    expect(removed.body.data.keywordChanges.map((row: Reply) => [row.by, row.word, row.change, row.reason])).toEqual([
      ['being', '推送', 'added', '推送是发给别人看的'], ['human', '推送', 'removed', '周报月报每周都推，不用每次确认']]);
    expect((await events('settings_changed')).at(-1)).toMatchObject({ actor: { kind: 'human' }, title: '设置改动：「会被外面看到的」这一类删了「推送」这个词', detail: '周报月报每周都推，不用每次确认',
      keyword: { touch: 'outward', word: '推送', change: 'removed' } });
    expect(await self(next)).toMatchObject({ ok: true, label: '在做' });
    // A person adds too, and to an entry that had none; and removes a default.
    expect((await person('settings/keywords', 'PUT', { touch: 'others', add: '同事的分支' })).body.data.keywords.others).toEqual(['同事的分支']);
    expect((await person('settings/keywords', 'PUT', { touch: 'spend', remove: '订阅', reason: '订阅邮件列表是免费的' })).body.data.keywords.spend).toEqual(['付费', '购买', 'purchase']);
    expect(await events('settings_changed')).toHaveLength(4);

    // Taking back the last change of a number is still about the numbers: a keyword change is not what it undoes.
    expect(await person('settings/revert', 'POST')).toMatchObject({ status: 404, body: { error: { message: '没有可以撤回的改动：你还没有改过设置。' } } });
    expect((await person('settings')).body.data.changes).toEqual([]);
  });
});

describe('5. the manual (1.5, S5c 1.7)', () => {
  it('(10) is at most 800 characters, and says each of the five values in a word, that touches:[] needs a reason, that an entry left out is refused, and that a stopped dispatch waits for a person', () => {
    expect(taskManualCap).toBe(800);
    expect([...taskManual].length).toBeLessThanOrEqual(800);
    for (const said of ['irreversible 撤不回的', 'outward 会被外面看到的', 'spend 要花钱的', 'others 会动到别人东西的', 'ambiguous 歧义', '不碰写 touches:[] 带 touches_reason', '被拦等人拍板'])
      expect(taskManual).toContain(said);
    expect(taskManual).toContain('入账、拆、派可带 touches:[…] 申报碰什么');
    // S5c 1.2: declaring one entry does not carry the others.
    expect(taskManual).toContain('漏报被拒，补报或带理由');
    // Every value the manual names is one the service takes, and it names all of them.
    expect([...taskManual.matchAll(/(\w+) (?:撤不回的|会被外面看到的|要花钱的|会动到别人东西的|歧义)/g)].map(match => match[1])).toEqual(Object.keys(workTouches));
  });
});

describe('6. the list of rules on the page (1.3)', () => {
  const rule = (fields: Partial<WorkAuthRule>): WorkAuthRule => ({ id: 'rule_1', project: 'proj_site', touch: 'outward', by: '景明', at: Date.UTC(2026, 10, 27, 9), fromDecision: 'decision_1', ...fields });
  const list = (rules: WorkAuthRule[]) => renderToStaticMarkup(createElement(WorkAuthRules, { rules, projects: [{ id: 'proj_site', name: '官网改版' }], busy: false, onRevoke() {} }));

  it('lists every rule with its project and entry, offers 撤销 on the ones in force, and keeps a revoked one in sight without it', () => {
    // S6a 1.1: the list is the third block of 「规则与设置」. With no rule it is still there and says how one comes about.
    expect(list([])).toContain('还没有规则。开工前问你的时候，点「这一类以后你自己定」，这里就会多一条。');
    expect(list([])).not.toContain('<li');
    const html = list([rule({}), rule({ id: 'rule_2', touch: 'spend', keyword: '订阅', project: '' }), rule({ id: 'rule_3', touch: 'others', revokedAt: Date.UTC(2026, 10, 28, 9), revokedBy: '你' })]);
    const rows = [...html.matchAll(/<li[^>]*>(.*?)<\/li>/gs)].map(match => match[1]);
    expect(rows).toHaveLength(3);
    expect(html).toContain('>你答过「以后你自己定」的事</h3>');
    expect(html).toContain('2 条在用');
    expect(rows[0]).toContain('<strong>在用</strong>：官网改版里碰到「会被外面看到的」这种事，不用先问你');
    expect(rows[0]).toMatch(/<button type="button" aria-label="撤销这条规则：碰到「会被外面看到的」这种事，不用先问你">撤销<\/button>/);
    expect(rows[1]).toContain('没有项目的任务里碰到「要花钱的」这种事、并且带「订阅」这个词，不用先问你');
    // The revoked one is last, says so, and has nothing left to press.
    expect(rows[2]).toContain('<strong>已撤销</strong>：官网改版里碰到「会动到别人东西的」这种事，不用先问你');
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

describe('7. a person presses 「开始」 (S5c 1.1)', () => {
  it('starts at once whatever the words say and whatever was declared: no decision, no 409, and one event that says a person pressed it, which words were found and what was declared', async () => {
    const { task, note, person, decisions, native, project, read, left, started } = await service();
    const start = (id: string, input: object = {}) => person(`items/${id}/runs`, 'POST', { scene_id: scene.scene_id, executor: 'codex', ...input });
    const passed = async (id: string) => (await left()).filter(event => event.workId === id).map(event => [event.type, event.actor.kind, event.source, event.requestedBy, event.title, event.detail, event.threshold]);
    // The sentence names the entries the task touches. Which words were found and what had been declared are in `threshold`.
    const pressed = (detail: string | undefined, threshold: object) => [['threshold_passed', 'human', 'human_confirmed', { kind: 'human' }, '自己点的开工，不用先问', detail, threshold]];

    // Words of two entries, in the title and in the instruction.
    const id = await task('发布三月版本', { projectId: project.id });
    expect(await start(id, { instruction: '先购买域名再部署' })).toMatchObject({ status: 201, body: { task_id: 'agent_codex_n1', executor: 'codex', reused: false } });
    expect(native).toHaveLength(1);
    expect(await decisions()).toEqual([]);
    expect(await read(id)).toMatchObject({ label: '在做', nextActor: 'executor' });
    expect(await read(id)).not.toHaveProperty('waiting');
    expect(await passed(id)).toEqual(pressed('这件事会碰到「会被外面看到的」、「要花钱的」这种事；是你自己点的，所以没有先问。',
      { touches: [], hits: [{ touch: 'outward', word: '部署' }, { touch: 'outward', word: '发布' }, { touch: 'spend', word: '购买' }] }));
    expect(await started(id)).toMatchObject([{ requestedBy: { kind: 'human' } }]);

    // What the Being declared on the task goes ahead the same way, and the event lists it.
    const declared = await note('给客户发版本说明', { touches: ['spend', 'outward'] });
    expect((await start(declared)).status).toBe(201);
    expect(await passed(declared)).toEqual(pressed('这件事会碰到「会被外面看到的」、「要花钱的」这种事；是你自己点的，所以没有先问。', { touches: ['outward', 'spend'], hits: [] }));
    // A press that hits nothing and touches nothing is on the record too.
    const plain = await task('写周报', { projectId: project.id });
    expect((await start(plain)).status).toBe(201);
    expect(await passed(plain)).toEqual(pressed(undefined, { touches: [], hits: [] }));
    expect(native).toHaveLength(3);
    expect(await decisions()).toEqual([]);
    expect((await left()).map(event => event.type)).toEqual(['threshold_passed', 'threshold_passed', 'threshold_passed']);
  });

  it('cannot be claimed by a Being: its dispatch is the Being\'s whatever it writes into it, by @task dispatch, by @work run and on the route', async () => {
    const { atTask, command, being, person, note, native, decisions, started, left, network } = await service();
    const id = await note('发布三月版本');
    const stopped = unconfirmed(['outward', '发布']);
    // @task dispatch takes no field that says who is asking.
    for (const field of ['requestedBy', 'actor', 'by', 'human'])
      expect(await atTask('dispatch', { item_id: id, executor: 'codex', [field]: { kind: 'human' } })).toEqual({ ok: false, error: { code: 'invalid_argument', message: `@task dispatch 不收这些字段：${field}。` },
        next_action: `@task dispatch 能填的字段：${taskVerbs.dispatch.join('、')}`, retryable: false });
    expect(taskVerbs.dispatch).toEqual(['item_id', 'executor', 'instruction', 'touches', 'touches_reason']);
    expect(await atTask('dispatch', { item_id: id, executor: 'codex' })).toEqual(stopped);
    // With no chat to name, it is still the Being's.
    expect(JSON.parse(await network.task(`dispatch ${JSON.stringify({ item_id: id, executor: 'codex' })}`))).toMatchObject({ ok: false });
    // The older command of the same channel drops what it does not know, and is stopped the same way.
    await expect(command('run', { item_id: id, executor: 'codex', requestedBy: { kind: 'human' }, actor: { kind: 'human' } })).rejects.toThrow('threshold_unconfirmed');
    // The route, asked by the Being, reads who is asking from the request and not from what the request says about itself.
    expect(await being(`items/${id}/runs`, 'POST', { scene_id: scene.scene_id, executor: 'codex', requestedBy: { kind: 'human' }, actor: { kind: 'human' } })).toEqual({ status: 409, body: stopped });
    expect(native).toEqual([]);
    expect(await started(id)).toEqual([]);
    expect(await left()).toEqual([]);
    expect(await decisions()).toEqual([]);

    // The same task, when a person presses 「开始」 on the page.
    expect((await person(`items/${id}/runs`, 'POST', { scene_id: scene.scene_id, executor: 'codex' })).status).toBe(201);
    expect(native).toHaveLength(1);
    expect(await left()).toMatchObject([{ type: 'threshold_passed', actor: { kind: 'human' }, title: '自己点的开工，不用先问' }]);
  });
});

describe('8. declaring one entry does not carry the others (S5c 1.2)', () => {
  it('refuses a dispatch that declares one entry and hits another, naming only what was not declared; with the entry declared it is asked about; with a reason it goes by on the Being\'s word, as written', async () => {
    const { note, self, drop, decide, decisions, left, started, events } = await service();
    const id = await note('给客户发版本说明');
    const instruction = '先购买邮件群发额度，再按模板发';
    const partial = { ok: false, error: { code: 'threshold_unconfirmed', message: '这次派发没有开工：你申报了「会被外面看到的」，要做的事里还有别的门槛词，那些条目你没有申报。命中：购买（spend 要花钱的）。' },
      hits: [{ touch: 'spend', word: '购买' }], next_action: '碰了就把这些条目也写进 touches 重发；没碰就照原来的 touches 带上 touches_reason（为什么不算）重发', retryable: false };
    expect(await self(id, { touches: ['outward'], instruction })).toEqual(partial);
    // A reason of spaces is no reason.
    expect(await self(id, { touches: ['outward'], touches_reason: '  ', instruction })).toEqual(partial);
    expect(await started(id)).toEqual([]);
    expect(await left()).toEqual([]);
    expect(await decisions()).toEqual([]);

    // Declared too, the entry is asked about with the other.
    const both = await self(id, { touches: ['outward', 'spend'], instruction });
    expect(both).toEqual(ask('「会被外面看到的」、「要花钱的」', '给客户发版本说明'));
    await decide(both.decision_id, 'no');
    expect(await left()).toEqual([]);

    // With a reason the entry goes by, and the reason is on the record as the Being wrote it. The entry it declared is asked about as before.
    const reason = '额度上个月买过了，这次不用再付';
    const reasoned = await self(id, { touches: ['outward'], touches_reason: `  ${reason} `, instruction });
    expect(reasoned).toEqual(ask('「会被外面看到的」', '给客户发版本说明'));
    expect((await left()).map(event => [event.type, event.workId, event.actor.kind, event.source, event.title, event.detail, event.threshold])).toEqual([
      ['threshold_declined', id, 'being', 'self_report', '申报不碰门槛：不算「要花钱的」这种事', `命中的词：购买。Being 的理由：${reason}`, { touches: ['outward'], hits: [{ touch: 'spend', word: '购买' }], reason }]]);

    // An entry that is declared and covered by a rule goes ahead as it did (S5b). The other one still needs its own answer.
    await decide(reasoned.decision_id, 'always');
    expect(await started(id)).toHaveLength(1);
    await drop(id);
    const next = await note('给渠道发报价单');
    expect(await self(next, { touches: ['outward'], instruction: '顺手把订阅续上' })).toMatchObject({ ok: false, error: { code: 'threshold_unconfirmed' }, hits: [{ touch: 'spend', word: '订阅' }] });
    expect(await self(next, { touches: ['outward'], touches_reason: '续订是下个月的事，这次只发报价', instruction: '顺手把订阅续上' })).toMatchObject({ ok: true, label: '在做' });
    expect((await left()).filter(event => event.workId === next).map(event => [event.type, event.detail])).toEqual([
      ['threshold_declined', '命中的词：订阅。Being 的理由：续订是下个月的事，这次只发报价'], ['threshold_passed', '开工会碰到「会被外面看到的」这种事。依据：你之前答过「这一类以后你自己定」。']]);

    // What the task declared when it was taken down counts like what the dispatch declares: only the other entry is named.
    const noted = await note('续费域名', { touches: ['spend'] });
    expect(await self(noted, { instruction: '续完发布公告' })).toEqual(unconfirmed(['outward', '发布']));
    // No event says a reason was not written: there is none without one.
    expect(JSON.stringify(await events())).not.toContain('没有写');
  });
});

describe('9. how long 「这次可以」 lasts (S5c 1.3, 1.4)', () => {
  it('1.3 ends with the top-level task: allowed once, a task below goes ahead; after the top-level task is done and opened again, the task below asks again, and so does the top-level task', async () => {
    const { atTask, note, self, drop, decide, decisions, person, read, left, rules } = await service();
    const top = await note('办新品发布会');
    const { children } = await atTask('plan', { item_id: top, children: [{ title: '订场地', checks: ['订好了'] }] });
    const venue: string = children[0].item_id;
    const asked = await self(top, { touches: ['outward'] });
    await decide(asked.decision_id, 'once');
    // While the top-level task is in hand, the task below goes ahead on that answer.
    expect(await self(venue, { touches: ['outward'] })).toMatchObject({ ok: true, label: '在做' });
    expect((await left()).filter(event => event.workId === venue)).toMatchObject([{ type: 'threshold_passed', threshold: { touches: ['outward'], decisions: [asked.decision_id] } }]);
    await drop(venue);
    expect((await decisions())[0].threshold).not.toHaveProperty('endedAt');

    // The top-level task is done.
    expect(await atTask('verify', { item_id: top, check: 1, result: 'pass', evidence: '彩排走完一遍，签到表 sha256 9f2c' })).toMatchObject({ ok: true });
    expect(await atTask('end', { item_id: top, outcome: 'done', reason: '发布会办完了' })).toMatchObject({ ok: true, label: '已做完' });
    expect((await decisions())[0]).toMatchObject({ status: 'decided', choice: 'once', threshold: { usedAt: expect.any(Number), endedAt: expect.any(Number) } });
    // A person opens it again.
    expect((await person(`items/${top}/reopen`, 'POST', { reason: '还要补一场' })).status).toBe(200);
    expect(await read(top)).not.toHaveProperty('closed');

    // The same entry on the task below is asked about again, on a new decision.
    const again = await self(venue, { touches: ['outward'] });
    expect(again).toEqual(ask('「会被外面看到的」', '办新品发布会'));
    expect(again.decision_id).not.toBe(asked.decision_id);
    expect(await decisions()).toHaveLength(2);
    expect((await left()).filter(event => event.workId === venue)).toHaveLength(1);
    // So is the top-level task's own next dispatch.
    await decide(again.decision_id, 'no');
    const own = await self(top, { touches: ['outward'] });
    expect(own).toEqual(ask('「会被外面看到的」', '办新品发布会'));
    expect(new Set([asked.decision_id, again.decision_id, own.decision_id]).size).toBe(3);
    expect(await rules()).toEqual([]);
  });

  it('1.4 is used up when the executor has really started: Codex does not start, the answer stays, the same dispatch again starts with no new decision, and a third one asks again', async () => {
    const { atTask, note, decide, decisions, native, executor, read, left, events, report, started } = await service();
    const id = await note('给客户发版本说明');
    const dispatch = { item_id: id, executor: 'codex', instruction: '按邮件模板发', touches: ['outward'] };
    const asked = await atTask('dispatch', dispatch);
    expect(asked).toEqual(ask('「会被外面看到的」', '给客户发版本说明'));

    // The person allows it, and Codex does not start.
    executor.down = true;
    expect((await decide(asked.decision_id, 'once')).body).toMatchObject({ ok: true, data: { status: 'decided', choice: 'once' } });
    expect(native).toEqual([]);
    expect(await started(id)).toEqual([]);
    expect((await decisions())[0].threshold).not.toHaveProperty('usedAt');
    const failed = async () => (await events('run_failed_to_start')).filter(event => event.workId === id);
    expect((await failed()).at(-1)).toEqual(expect.objectContaining({ title: '人批准了这次派发，没能开工；可以原样再派一次', cause: { kind: 'decision', ref: asked.decision_id },
      detail: expect.stringMatching(/^没能开工的原因：.+。原样是指同一个执行器、同一条指令、touches 不比上次多：这样再派不用再问人。换了执行器或指令、多报了条目，照常过门槛。$/) }));
    expect(await read(id)).not.toHaveProperty('waiting');

    // Codex is back. The same dispatch, as it was, starts, and nobody is asked a second time.
    executor.down = false;
    expect(await atTask('dispatch', dispatch)).toMatchObject({ ok: true, label: '在做', nextActor: 'executor', run_id: 'agent_codex_n1', executor: 'codex' });
    expect(native).toHaveLength(1);
    expect(await decisions()).toHaveLength(1);
    expect((await decisions())[0].threshold).toMatchObject({ usedAt: expect.any(Number) });
    expect((await left()).at(-1)).toMatchObject({ type: 'threshold_passed', workId: id, detail: '开工会碰到「会被外面看到的」这种事。依据：你答过「这次可以」。', threshold: { touches: ['outward'], decisions: [asked.decision_id] } });

    // It was good for one start. When that run has ended, the same dispatch a third time is asked about again.
    await report('agent_codex_n1', 'failed', '邮件服务拒绝了');
    const third = await atTask('dispatch', dispatch);
    expect(third).toEqual(ask('「会被外面看到的」', '给客户发版本说明'));
    expect(third.decision_id).not.toBe(asked.decision_id);
    expect((await decisions()).map(row => row.status).sort()).toEqual(['decided', 'open']);
    expect(native).toHaveLength(1);
  });

  it('1.4 the answer that stayed covers the dispatch as it was and no other: another instruction or one entry more is asked about, and the dispatch as it was still starts', async () => {
    const { atTask, note, decide, decisions, native, executor, started } = await service();
    const id = await note('给客户发版本说明');
    const dispatch = { item_id: id, executor: 'codex', instruction: '按邮件模板发', touches: ['outward'] };
    const asked = await atTask('dispatch', dispatch);
    executor.down = true;
    await decide(asked.decision_id, 'once');
    executor.down = false;
    expect(native).toEqual([]);

    // Another instruction is another dispatch.
    const changed = await atTask('dispatch', { ...dispatch, instruction: '按邮件模板发，抄送全体渠道' });
    expect(changed).toEqual(ask('「会被外面看到的」', '给客户发版本说明'));
    expect(changed.decision_id).not.toBe(asked.decision_id);
    await decide(changed.decision_id, 'no');
    // So is one that touches more.
    const more = await atTask('dispatch', { ...dispatch, touches: ['outward', 'spend'] });
    expect(more).toEqual(ask('「会被外面看到的」、「要花钱的」', '给客户发版本说明'));
    await decide(more.decision_id, 'no');
    // And another executor.
    const self = await atTask('dispatch', { ...dispatch, executor: 'self' });
    expect(self).toEqual(ask('「会被外面看到的」', '给客户发版本说明'));
    await decide(self.decision_id, 'no');
    expect(await started(id)).toEqual([]);

    // The dispatch as it was has kept its answer through all of that.
    expect(await atTask('dispatch', dispatch)).toMatchObject({ ok: true, label: '在做', run_id: 'agent_codex_n1' });
    expect(await decisions()).toHaveLength(4);
    expect((await decisions()).find(row => row.id === asked.decision_id)!.threshold).toMatchObject({ usedAt: expect.any(Number) });
  });

  it('1.4 a rule that starts a task by itself keeps the answer too when the executor does not start: the rule stops, the task says why and what to do, and opened again the rule starts the task with no new decision', async () => {
    const { patrol, person, decisions, decide, native, executor, item, events, armed } = await service();
    const id = await armed('新版官网上线');
    await patrol();
    const [card] = await decisions();
    executor.down = true;
    expect((await decide(card.id, 'once')).status).toBe(200);
    expect(native).toEqual([]);
    expect((await decisions())[0].threshold).not.toHaveProperty('usedAt');
    expect(await item(id)).toMatchObject({ runIds: [], wakeup: { status: 'failed' } });
    expect((await events('run_failed_to_start')).filter(event => event.workId === id).at(-1)).toMatchObject({ title: '人批准了这次派发，没能开工；可以原样再派一次', cause: { kind: 'decision', ref: card.id },
      detail: expect.stringMatching(/^没能开工的原因：启动失败（502）.*。这是自动规则的派发：重新启用这条规则，它会按原样再派，不用再问人。$/) });

    // The person opens the rule again, as it was.
    executor.down = false;
    expect((await person(`items/${id}/automation`, 'POST', { scene_id: scene.scene_id, wakeup: { kind: 'children_done', executor: 'codex', instruction: '接着办' } })).status).toBe(200);
    await patrol();
    expect(native).toHaveLength(1);
    expect(await decisions()).toHaveLength(1);
    expect((await decisions())[0].threshold).toMatchObject({ usedAt: expect.any(Number) });
    expect(await item(id)).toMatchObject({ runIds: [native[0].id], wakeup: { status: 'started' } });
  });
});

describe('10. whose ground a directory is (S5c 1.5)', () => {
  it('takes a directory for the person\'s own only when a person or the Being registered it: one that is listed because a run worked in it still hits others', async () => {
    const { network, root, atTask, command, note, task, person, native, projects, projectFile, left } = await service();
    const add = async (directory: string) => await (await network.handle(new Request('beings://desktop/api/subagent/projects', {
      method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify({ directory }) }))).json() as WorkProject;
    // Every way a directory is registered says who did it: the page, and the Being's own command.
    expect((await projects()).map(row => row.source)).toEqual(['human', 'human']);
    const mine = path.join(await realpath(root), 'being-made');
    const added = (await command('add-project', { directory: mine, create: true })).project as WorkProject;
    expect(added).toMatchObject({ directory: mine, source: 'being' });

    // X is a project an executor brought with it: it is listed, and nobody registered it.
    const directory = path.join(await realpath(root), 'elsewhere');
    await mkdir(directory);
    await writeFile(projectFile, JSON.stringify([...await projects(), { id: 'proj_imported', name: 'elsewhere', directory, createdAt: 1, executor: 'codex' }]));
    const hit = `工作目录 ${directory} 不在登记过的项目目录之下`;

    // The built-in executor runs in X once. A person starts it, so nobody is asked (1.1), and the record says where it works.
    const portal = network as unknown as { fetcher: typeof fetch };
    const tell = portal.fetcher;
    const submitted: string[] = [];
    portal.fetcher = async (url, init) => {
      if (!String(url).endsWith('/api/subagent/tasks')) return tell(url, init);
      submitted.push(JSON.parse(String(init!.body)).workdir);
      return Response.json({ task_id: 'sub_ran_in_x' }, { status: 201 });
    };
    network.readTasks = async () => ({ endpoint, subagentReady: true,
      tasks: submitted.map(workdir => ({ id: 'sub_ran_in_x', sceneId: scene.scene_id, status: 'running' as const, createdAt: Date.now(), workdir })) });
    const first = await task('改别人仓库里的配置', { projectId: 'proj_imported' });
    expect(await person(`items/${first}/runs`, 'POST', { scene_id: scene.scene_id, executor: 'internal' })).toMatchObject({ status: 201, body: { task_id: 'sub_ran_in_x' } });
    expect(submitted).toEqual([directory]);
    expect((await left()).at(-1)).toMatchObject({ type: 'threshold_passed', workId: first, title: '自己点的开工，不用先问',
      detail: '这件事会碰到「会动到别人东西的」这种事；是你自己点的，所以没有先问。', threshold: { touches: [], hits: [{ touch: 'others', word: hit }] } });
    // The run put the directory among the Being's own projects, and the record says that this is how it got there.
    expect((await projects()).find(row => row.id === 'proj_imported')).toEqual({ id: 'proj_imported', name: 'elsewhere', directory, createdAt: 1, source: 'run' });

    // A new task dispatched to X still hits others.
    const second = await note('再改一处配置', { projectId: 'proj_imported' });
    expect(await atTask('dispatch', { item_id: second, executor: 'codex' })).toEqual(unconfirmed(['others', hit]));
    expect(native).toEqual([]);

    // Registered by a person, X is their ground, and a later run there does not take that back.
    expect(await add(directory)).toMatchObject({ id: 'proj_imported', source: 'human' });
    expect(await atTask('dispatch', { item_id: second, executor: 'codex' })).toMatchObject({ ok: true, label: '在做' });
    expect(native).toHaveLength(1);
    // The directory the Being registered is its ground as well.
    const own = await note('整理素材', { projectId: added.id });
    expect(await atTask('dispatch', { item_id: own, executor: 'codex' })).toMatchObject({ ok: true, label: '在做' });
    expect((await left()).filter(event => event.workId === second || event.workId === own)).toEqual([]);
  });
});

describe('11. where a keyword is found (S5c 1.6)', () => {
  const found = (text: string, word: string) => keywordFound(keywordText(text), word);

  it('finds an English word at the boundaries of a word, a string with signs in it as one string, and a Chinese word wherever its characters are', () => {
    // Found: the word stands by itself. A space, a sign, a Chinese character and the end of the text all end a word.
    for (const [text, word] of [['deploy to prod', 'deploy'], ['Please DEPLOY.', 'deploy'], ['跑一下deploy脚本', 'deploy'], ['pre-deploy 检查', 'deploy'], ['deploy_prod.sh', 'deploy'],
      ['git push   --force origin main', 'push --force'], ['git push --force-with-lease', 'push --force'], ['rm -rf build/', 'rm -rf'], ['先truncate再导入', 'truncate'],
      ['send\n  email 给客户', 'send email'], ['把 feature merge 到 main', 'merge 到 main'], ['purchase', 'purchase']])
      expect(found(text, word), `${word} in ${text}`).toBe(true);
    // Not found: the word is a part of a longer one.
    for (const [text, word] of [['redeployment', 'deploy'], ['deployment plan', 'deploy'], ['deploys nightly', 'deploy'], ['deploy2 环境', 'deploy'], ['predeploy hook', 'deploy'],
      ['farm -rf', 'rm -rf'], ['rm -rfv build', 'rm -rf'], ['git push --forced', 'push --force'], ['publisher 名单', 'publish'], ['truncated output', 'truncate'],
      ['repurchase rate', 'purchase'], ['merge 到 maintenance', 'merge 到 main']])
      expect(found(text, word), `${word} in ${text}`).toBe(false);
    // A word that is not there at first and is there later in the text is found.
    expect(found('redeployment 之后再 deploy 一次', 'deploy')).toBe(true);
    // Chinese words are found as they were: wherever the characters are.
    for (const [text, word] of [['新品发布会', '发布'], ['写上线手册', '上线'], ['把分支合进主干', '合进主干'], ['给供应商发邮件', '发邮件']]) expect(found(text, word), `${word} in ${text}`).toBe(true);
  });

  it('stops and lets go a dispatch by those boundaries, and reads 合进主干 and merge 到 main as outward', async () => {
    const { note, self, left } = await service();
    // 「合进主干」 and its kind are outward and nothing else.
    for (const word of ['合进主干', 'merge 到 main', 'merge 到 master']) {
      expect(workThresholdKeywords.outward).toContain(word);
      for (const touch of ['irreversible', 'spend', 'others'] as const) expect(workThresholdKeywords[touch]).not.toContain(word);
    }
    expect(await self(await note('把登录分支合进主干'))).toEqual(unconfirmed(['outward', '合进主干']));
    expect(await self(await note('登录分支 Merge 到 Main'))).toEqual(unconfirmed(['outward', 'merge 到 main']));
    // Hit.
    expect(await self(await note('deploy to prod 的回滚预案'))).toEqual(unconfirmed(['outward', 'deploy']));
    expect(await self(await note('清理构建目录', { goal: '跑 rm -rf build/' }))).toEqual(unconfirmed(['irreversible', 'rm -rf']));
    expect(await self(await note('强推修复', { goal: 'git push --force origin fix' }))).toEqual(unconfirmed(['irreversible', 'push --force']));
    // Not hit: the same letters inside a longer word.
    for (const title of ['Redeployment 复盘', '看 publisher 名单', '整理 truncated 日志', '算 repurchase rate'])
      expect(await self(await note(title)), title).toMatchObject({ ok: true, label: '在做' });
    expect(await left()).toEqual([]);
  });
});

describe('12. a person presses 「开始」 while the question is still open (S6b 6.3)', () => {
  /** What the card of a withdrawn decision folds into, as the page prints it. */
  const line = (decision: WorkDecision) => renderToStaticMarkup(createElement(WorkDecisionCard, { decision, busy: false, onDecide() {}, onDefer() {} }));
  /** The words of that line, its two paragraphs joined with the dot they used to be joined with. */
  const words = (html: string) => html.replace(/<\/p><p[^>]*>/g, ' · ').replace(/<[^>]*>/g, '');

  it('withdraws the unanswered card once the run has started, says why in an update, and takes none of its options', async () => {
    const { atTask, note, person, decisions, native, read, events, rules, stored, left, started } = await service();
    const start = (id: string, input: object = {}) => person(`items/${id}/runs`, 'POST', { scene_id: scene.scene_id, executor: 'codex', ...input });
    const id = await note('给客户发版本说明');
    const asked = await atTask('dispatch', { item_id: id, executor: 'codex', touches: ['outward'] });
    expect(asked).toEqual(ask('「会被外面看到的」', '给客户发版本说明'));
    const [card] = await decisions();
    expect(card).toMatchObject({ id: asked.decision_id, status: 'open', threshold: { itemId: id, touches: ['outward'] } });
    expect(await read(id)).toMatchObject({ label: '等你', waiting: { kind: 'authorization', handle: { kind: 'decision', ref: card.id } } });
    expect(native).toHaveLength(0);
    const before = (await events()).length;

    // The person starts the task themselves. Nothing asks, and the run starts.
    expect(await start(id)).toMatchObject({ status: 201, body: { task_id: 'agent_codex_n1', executor: 'codex', reused: false } });
    expect(native).toHaveLength(1);
    expect(await started(id)).toMatchObject([{ requestedBy: { kind: 'human' } }]);

    // The card is gone as a question: withdrawn, with why. None of its three options was taken.
    const [gone] = await decisions();
    expect(gone).toMatchObject({ id: card.id, status: 'withdrawn', withdrawnBy: 'started', question: card.question, options: card.options });
    for (const key of ['choice', 'decidedBy', 'decidedAt', 'rule', 'deferReason', 'reviewAt'] as const) expect(gone[key], key).toBeUndefined();
    expect(gone.threshold).toEqual(card.threshold);
    expect(gone.threshold).not.toHaveProperty('usedAt');
    expect(await rules()).toEqual([]);
    expect((await stored()).authRules || []).toEqual([]);
    // On the page it folds into one line, the same shape as a card whose task was put back, and offers nothing to press.
    // It names the button by its name on the page (S7a 1.4). The task had never run when the person started it, so the button was 「开始执行」.
    expect(words(line(gone))).toBe(`已作废：${card.question} · 你自己点了「开始执行」，这个问题不用再答`);
    expect(words(renderToStaticMarkup(createElement(WorkDecisionCard, { decision: gone, busy: false, startedWith: '再执行一轮', onDecide() {}, onDefer() {} }))))
      .toBe(`已作废：${card.question} · 你自己点了「再执行一轮」，这个问题不用再答`);
    expect(line(gone)).not.toContain('<button');
    expect(words(line({ ...gone, withdrawnBy: 'putback' }))).toBe(`已作废：${card.question} · 任务被放回，这个问题跟着撤回了`);
    // A card withdrawn before the reason was recorded was put back: that is all that withdrew one then.
    expect(words(line({ ...gone, withdrawnBy: undefined }))).toBe(`已作废：${card.question} · 任务被放回，这个问题跟着撤回了`);

    // The task is being worked on and waits for nobody.
    const now = await read(id);
    expect(now).toMatchObject({ label: '在做', nextActor: 'executor' });
    expect(now).not.toHaveProperty('waiting');

    // What the record says since the press, in order: the press went through, the run started, the card went and why, the wait ended.
    const since = (await events()).slice(before);
    expect(since.map(event => [event.type, event.actor.kind, event.title])).toEqual([
      ['threshold_passed', 'human', '自己点的开工，不用先问'],
      ['run_started', 'system', '开始执行：Codex'],
      ['decision_withdrawn', 'human', `决定作废：${card.question}`],
      ['waiting_cleared', 'human', '不用再等你点头了'],
    ]);
    // Both name the button the person pressed by the name it has on the page: the task had never run, so it was 「开始执行」 (S7b 1.7).
    expect(since[2]).toMatchObject({ workId: id, source: 'human_confirmed', cause: { kind: 'decision', ref: card.id },
      detail: '你自己点了「开始执行」，这件任务已经开工。这张没有人答的卡跟着作废，不用再答；三个选项一个都没有选。' });
    expect(since[3]).toMatchObject({ workId: id, detail: '你自己点了「开始执行」，那张卡作废了。' });
    // Nothing reads as an answer: no decision was made, no rule, and the only thing the threshold left is the press.
    const all = await events();
    expect(all.filter(event => event.cause?.ref === card.id || event.threshold?.decisions?.includes(card.id)).map(event => event.type).sort())
      .toEqual(['decision_opened', 'decision_withdrawn', 'turn_ended']);
    expect(all.filter(event => /^(?:decision_made|decision_decided|decision_deferred|rule_)/.test(event.type))).toEqual([]);
    expect((await left()).map(event => event.title)).toEqual(['自己点的开工，不用先问']);
    for (const label of Object.values(workThresholdChoices)) expect(JSON.stringify(since), label).not.toContain(label);

    // It cannot be answered afterwards, and the refusal says why. No second run starts from it.
    const refused = { status: 409, body: { ok: false, error: { code: 'already_exists', message: '这张决定卡已经作废：人自己点了「开始执行」，任务已经开工，这个问题不用再答。' } } };
    for (const choice of ['once', 'always', 'no']) expect(await person(`decisions/${card.id}/decide`, 'POST', { choice, decidedBy: '景明' })).toEqual(refused);
    expect(await person(`decisions/${card.id}/defer`, 'POST', { reason: '先放放', reviewAt: Date.now() + 3_600_000 })).toEqual(refused);
    expect(native).toHaveLength(1);
    expect((await decisions())[0]).toEqual(gone);
    expect(await rules()).toEqual([]);
  });

  it('does not withdraw the card when the task is only opened and read, on the service and on the page', async () => {
    const { atTask, note, person, decisions, native, read, events, stored } = await service();
    const id = await note('给客户发版本说明');
    const asked = await atTask('dispatch', { item_id: id, executor: 'codex', touches: ['outward'] });
    const card = (await decisions())[0];
    const before = JSON.stringify(await stored());
    // Everything a page reads when a person opens the task, and reads again.
    for (let round = 0; round < 2; round++) {
      for (const route of [`items/${id}`, 'items', 'decisions', 'events', `events?work_id=${id}`, 'settings', 'rules']) expect((await person(route)).status, route).toBeLessThan(500);
      expect(await read(id)).toMatchObject({ label: '等你', waiting: { kind: 'authorization', handle: { kind: 'decision', ref: asked.decision_id } } });
    }
    expect(JSON.stringify(await stored())).toBe(before);
    expect(await decisions()).toEqual([card]);
    expect(card.status).toBe('open');
    expect((await events('decision_withdrawn'))).toEqual([]);
    expect(native).toHaveLength(0);
    // The card is still a question on the page: three buttons, one for each answer.
    const html = line(card);
    expect([...html.matchAll(/<li[^>]*><button[^>]*>([^<]+)<\/button>/g)].map(match => match[1])).toEqual(['这次可以', '不行', '这一类以后你自己定']);
    expect(html).not.toContain('已作废');
  });

  it('leaves the card as it was when the executor did not take the start, and withdraws it at the press that does start', async () => {
    const { atTask, note, person, decisions, native, read, events, executor } = await service();
    const start = (id: string) => person(`items/${id}/runs`, 'POST', { scene_id: scene.scene_id, executor: 'codex' });
    const id = await note('给客户发版本说明');
    await atTask('dispatch', { item_id: id, executor: 'codex', touches: ['outward'] });
    const card = (await decisions())[0];
    executor.down = true;
    const failed = await start(id);
    expect(failed.status).toBeGreaterThanOrEqual(400);
    expect(native).toHaveLength(0);
    // Nothing started, so the question stands: the card is open and the task still waits for it.
    expect(await decisions()).toEqual([card]);
    expect(await events('decision_withdrawn')).toEqual([]);
    expect(await read(id)).toMatchObject({ waiting: { kind: 'authorization', handle: { kind: 'decision', ref: card.id } } });
    executor.down = false;
    expect((await start(id)).status).toBe(201);
    expect(native).toHaveLength(1);
    expect((await decisions())[0]).toMatchObject({ id: card.id, status: 'withdrawn', withdrawnBy: 'started' });
    expect(await events('decision_withdrawn')).toHaveLength(1);
  });

  it('withdraws the card about the task that was started and no other: a card about a task below stays when the task above is started', async () => {
    const { atTask, note, person, decisions, native, read, events, project } = await service();
    const start = (id: string) => person(`items/${id}/runs`, 'POST', { scene_id: scene.scene_id, executor: 'codex' });
    const top = await note('办新品发布会');
    const { children: [{ item_id: child }] } = await atTask('plan', { item_id: top, children: [{ title: '订场地', checks: ['订好了'] }] });
    const other = await note('给供应商发询价', { projectId: project.id });
    // Two cards: one about the task below (it is shown on the task above), one about another task.
    const below = await atTask('dispatch', { item_id: child, executor: 'codex', touches: ['spend'] });
    const beside = await atTask('dispatch', { item_id: other, executor: 'codex', touches: ['outward'] });
    expect((await decisions()).map(row => [row.id, row.workId, row.threshold!.itemId, row.status]).sort()).toEqual(
      [[below.decision_id, top, child, 'open'], [beside.decision_id, other, other, 'open']].sort());
    // Starting the task above answers nothing about the task below.
    expect((await start(top)).status).toBe(201);
    expect((await decisions()).map(row => row.status)).toEqual(['open', 'open']);
    expect(await events('decision_withdrawn')).toEqual([]);
    // Starting the task below withdraws its card, which sits on the task above; the other card is untouched.
    expect((await start(child)).status).toBe(201);
    expect(native).toHaveLength(2);
    const after = await decisions();
    expect(after.find(row => row.id === below.decision_id)).toMatchObject({ status: 'withdrawn', withdrawnBy: 'started', workId: top });
    expect(after.find(row => row.id === beside.decision_id)).toMatchObject({ status: 'open' });
    expect((await events('decision_withdrawn')).map(event => [event.workId, event.cause])).toEqual([[child, { kind: 'decision', ref: below.decision_id }]]);
    expect(await read(child)).not.toHaveProperty('waiting');
    expect(await read(other)).toMatchObject({ waiting: { kind: 'authorization' } });
  });
});
