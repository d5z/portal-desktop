import { mkdir, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentBridge } from '../desktop/main/agent-bridge/registry';
import { WorkBoardView, type WorkBoardInitial } from '../desktop/renderer/app/components/work-board';
import { workListed, workPlace } from './support/work-home';
import { WorkCatchUpBanner } from '../desktop/renderer/app/components/work-notices';
import { WorkModel } from '../desktop/renderer/app/models/work';
import { WorkBoardModel, workDraftFromSentence, workErrorWords, workEventWords, workFailureWords, workOwnerReason, workSourceLabels, type WorkBoardViewId, type WorkPerson } from '../desktop/renderer/app/models/work-board';
import type { SceneTask, SubagentStep } from '../desktop/shared/types';
import { workDispatchedTo, workNamed, workStartButton, workUiStates, workUpdateWords, type WorkDecision, type WorkEvent } from '../desktop/shared/work';
import { endpoint, scene, scheduleFixture } from './work-schedule-fixture';

// SPEC-S7b: what the task service itself writes down and says. S7a changed how the page words an update; here the task
// service writes that sentence when the thing happens, so that a Being reading the record back reads what a person does.
// The task service is the real one, in a temporary directory, with one native executor, Codex, that the test plays; the
// page is drawn to static markup the way tests/work-s7a.test.ts draws it. The numbers in the titles are the items of SPEC-S7b §1.

/** The titles and sentences the task service wrote before: its own names for kinds of update. */
const oldTitles = /交代去向：|门槛放行：|授权规则生成：|授权规则撤销：|进入等待：等你点头|结束等待：等你点头|关键词命中|申报过的条目|人点了「开始」/;
/** What no sentence of an update may say: those, and a rule or a decision by its ID. */
const mechanism = new RegExp(`${oldTitles.source}|rule_[0-9a-f]|decision_[0-9a-f]`);
const said = (html: string) => html.replace(/<[^>]*>/g, '');
type Reply = Record<string, any>;

const closers: (() => unknown)[] = [];
beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const close of closers.splice(0).reverse()) await close();
});

/**
 * A board on the real task service. Codex is played here: a run it was given stays `running` until the test ends it
 * with `report`, which is one patrol of the task service reading what Codex said.
 */
async function liveBoard() {
  const fixture = await scheduleFixture();
  closers.push(fixture.close);
  const native: SceneTask[] = [];
  const steps = new Map<string, SubagentStep[]>();
  fixture.network.bridge = new AgentBridge([{
    id: 'codex', name: 'Codex', status: async () => ({ id: 'codex', name: 'Codex', available: true }),
    list: async () => ({ projects: [], tasks: native }),
    start: async (directory, message) => {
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
  const report = async (taskId: string, status: SceneTask['status'], output: string) => {
    const task = native.find(row => row.id === taskId)!;
    steps.get(task.nativeId!)!.push({ at: Date.now(), kind: 'message', output });
    Object.assign(task, { status, endedAt: Date.now() });
    fixture.network.bridge!.invalidate();
    await fixture.network.collectResults();
  };
  // Codex works in a directory: a project of the Being's, registered by a person.
  const directory = path.join(fixture.root, 'project');
  await mkdir(directory);
  const project = await (await fixture.network.handle(new Request('beings://desktop/api/subagent/projects', {
    method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: JSON.stringify({ directory }) }))).json() as { id: string; directory: string };
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => fixture.network.handle(new Request(String(input), init))));
  const work = new WorkModel();
  work.configure(endpoint);
  const board = new WorkBoardModel(work);
  await board.load();
  expect(board.mode).toBe('live');
  board.sceneId = scene.scene_id;
  /** A task the Being took down in that project, with one check so that it can start. */
  const note = async (title: string, input: object = {}) => (await fixture.atTask('note', { title, checks: ['做出来能用'], projectId: project.id, ...input })).item_id as string;
  /** The Being gives a task to itself; it touches nothing that is asked about. */
  const self = (id: string, input: object = {}): Promise<Reply> => fixture.atTask('dispatch', { item_id: id, executor: 'self', touches: [], touches_reason: '只在本机做', ...input });
  /** A person presses the button that starts the task, with Codex. */
  const press = (id: string) => fixture.person(`items/${id}/runs`, 'POST', { scene_id: scene.scene_id, executor: 'codex' });
  const eventsOf = async (id: string) => (await fixture.events()).filter(event => event.workId === id);
  /** A person types one sentence that names Codex and sends it: the task is theirs, and Codex starts on it in the project. */
  const send = async (sentence: string) => {
    await board.load();
    const id = await board.dispatch({ ...workDraftFromSentence(sentence, board.data, project.id), workdir: 'project' });
    if (!id) throw new Error(`「${sentence}」 was not sent: ${JSON.stringify(board.problem)}`);
    return id;
  };
  return { ...fixture, board, native, project, report, note, self, press, send, eventsOf };
}
const render = (board: WorkBoardModel, initial?: WorkBoardInitial) => renderToStaticMarkup(createElement(WorkBoardView, { board, host: {}, now: Date.now(), initial }));
/**
 * The part of the page that lists the tasks of one pick. There is no menu of views (SPEC-UX2): what waits for the reader
 * (`mine`) is the group 等你 of the home, what is under way or unclaimed (`doing`, `unclaimed`) is the group 正在做 with
 * every row opened, and `all` is the page 全部 (`workPlace`). A row of the home is two lines (SPEC-UX3): the reason is
 * the first part of the second, and what is folded under 「详细」 is on the card in 全部 and on the page of the task.
 */
const show = (board: WorkBoardModel, view: WorkBoardViewId) => workListed(render(board, workPlace(board, view)), view);
const opened = async (board: WorkBoardModel, id: string) => { await board.load(); board.open(id); return render(board); };
const cards = (html: string) => new Map([...html.matchAll(/<li class="[^"]*(?:card|row)[^"]*"[^>]* data-state="([^"]*)"[^>]*>.*?<\/li>/gs)]
  .map(([whole]) => [/<span class="[^"]*(?:cardTitle|rowTitle)[^"]*">([^<]*)</.exec(whole)![1], whole] as const));
const reasons = (card: string) => [...card.matchAll(/<(?:p|span) class="[^"]*(?:why|rowWhy)[^"]*"( data-yours="true")?>(.*?)<\/(?:p|span)>/gs)].map(([, , text]) => said(text));
const section = (html: string, id: string) => {
  const from = html.search(new RegExp(`<section[^>]*data-section="${id}"`));
  if (from < 0) throw new Error(`No block ${id}`);
  const rest = html.slice(from + 1), next = rest.search(/<section[^>]*data-section="/);
  return html.slice(from, next < 0 ? undefined : from + 1 + next);
};
/** 动态 of the open task: who said what, the sentence under it, where it comes from, and what is folded under 「详细」. */
const updates = (html: string) => [...section(html, 'events').matchAll(/<li( data-unread="true")?><time[^>]*>[^<]*<\/time><div>(.*?)<\/div><\/li>/gs)].map(([, , body]) => {
  const lines = [...body.matchAll(/<p[^>]*>(.*?)<\/p>/gs)].map(match => match[1]);
  return { title: said(lines[0]), detail: lines.slice(1, -1).map(said).join(' / '), source: /<span[^>]*>([^<]*)<\/span>/.exec(lines.at(-1)!)![1],
    folded: /<details[^>]*><summary>详细<\/summary><(?:q|span)[^>]*>(.*?)<\/(?:q|span)><\/details>/s.exec(body)?.[1] };
});
const event = (seq: number, type: WorkEvent['type'], fields: Partial<WorkEvent> = {}): WorkEvent =>
  ({ seq, id: `event_${seq}`, type, at: seq, workId: 'work_a', actor: { kind: 'being', display: '阿青' }, source: 'self_report', title: '（任务服务写的标题）', ...fields });
const none = { events: [], decisions: [], items: [] };

describe('S7b 1.1 a task given away says so in its reason', () => {
  it('begins 「交出来等人接：」 when the put-back carried handoff:"any", and 「放回排队：」 when it did not; nobody responsible reads 待认领, and a Being who kept it reads 排队中', async () => {
    const { atTask, board, note, self, person, read, eventsOf } = await liveBoard();
    const given = await note('整理上次活动的照片'), kept = await note('核对报名名单');
    expect(await self(given)).toMatchObject({ ok: true, label: '在做' });
    const reason = '这件要懂设计的人来';
    // What the Being reads back when it gives the task away.
    expect(await atTask('end', { item_id: given, outcome: 'drop', handoff: 'any', reason }))
      .toMatchObject({ ok: true, label: '排队中', nextActor: 'nobody', stateReason: `交出来等人接：${reason}` });
    expect(await self(kept)).toMatchObject({ ok: true, label: '在做' });
    expect(await atTask('end', { item_id: kept, outcome: 'drop', reason: '先做急的，下午接着做' }))
      .toMatchObject({ ok: true, label: '排队中', nextActor: 'being', stateReason: '放回排队：先做急的，下午接着做' });

    // What a person reads on the two cards. The whole sentence of DECISION-S7a-report 8.1 is on the first.
    await board.load();
    const html = show(board, 'all');
    expect(reasons(cards(html).get('整理上次活动的照片')!)).toEqual([`交出来等人接：${reason}。还没有人负责，打开它交给自己或别人`]);
    expect(reasons(cards(html).get('核对报名名单')!)).toEqual(['放回排队：先做急的，下午接着做']);
    const stateWord = (title: string) => {
      const card = cards(html).get(title)!;
      return [/data-state="([^"]*)"/.exec(card)![1], /<span class="[^"]*state[^"]*" data-state="queued">.*?<\/svg>([^<]*)</s.exec(card)?.[1]];
    };
    expect(stateWord('整理上次活动的照片')).toEqual(['queued', '待认领']);
    expect(stateWord('核对报名名单')).toEqual(['queued', '排队中']);
    // The record keeps that it was given away as a field of the update, and the item keeps it with where its last turn went.
    expect((await eventsOf(given)).filter(row => row.type === 'turn_ended').map(row => [row.outcome, row.handoff, row.title])).toEqual([['putback', 'any', '先不做了，放回去']]);
    expect((await eventsOf(kept)).filter(row => row.type === 'turn_ended').map(row => [row.outcome, row.handoff, row.title])).toEqual([['putback', undefined, '先不做了，放回去']]);

    // Once somebody has taken it, it is no longer waiting for anyone to: the reason says it is in the queue.
    expect((await person(`items/${given}/owner`, 'POST', { kind: 'human', display: '景明', reason: '我来接' })).status).toBe(200);
    expect(await read(given)).toMatchObject({ label: '排队中', owner: { kind: 'human' }, stateReason: `放回排队：${reason}` });
  });

  it('leaves the six state words as they were', () => {
    expect(workUiStates).toEqual({ waiting_you: '等你', waiting_others: '等别人', waiting_check: '等你检查', doing: '在做', queued: '排队中', done: '已做完', cancelled: '已取消' });
  });
});

describe('S7b 1.2 an update is in a reader\'s words when it is written', () => {
  /**
   * One task through everything the page used to reword: a dispatch that is stopped and asked about, the answer that makes
   * a rule, a start on that rule, every way a turn ends, a rule revoked, a start by a person that withdraws an open card.
   */
  async function throughEverything() {
    const live = await liveBoard();
    const { atTask, command, person, press, decisions, told, clientSent, report } = live;
    /** Everything a Being was answered with on `@task`, as the text it read. */
    const answers: string[] = [];
    const task = async (verb: string, input?: object) => { const reply = await atTask(verb, input); answers.push(JSON.stringify(reply)); return reply as Reply; };

    const id = (await task('note', { title: '给客户发版本说明', checks: ['客户收到了'], projectId: live.project.id })).item_id as string;
    // Stopped and asked about; the person answers 「这一类以后你自己定」, which makes a rule and starts it.
    expect(await task('dispatch', { item_id: id, executor: 'self', touches: ['outward'] })).toMatchObject({ ok: false, error: { code: 'threshold_ask' } });
    const [card] = await decisions();
    expect((await person(`decisions/${card.id}/decide`, 'POST', { choice: 'always', decidedBy: '景明' })).status).toBe(200);
    // The turn ends each way it can.
    expect(await task('end', { item_id: id, outcome: 'waiting', at: Date.now() + 3_600_000, reason: '等客户上班' })).toMatchObject({ ok: true });
    expect(await task('dispatch', { item_id: id, executor: 'self', touches: ['outward'] })).toMatchObject({ ok: true });
    expect(await task('end', { item_id: id, outcome: 'ask', question: '发给哪个邮箱', options: [{ label: '市场部', consequence: '走公共邮箱' }, { label: '对接人', consequence: '直接发给他' }], reason: '两个邮箱都有人在用' })).toMatchObject({ ok: true });
    const asked = (await decisions()).find(row => row.status === 'open')!;
    expect((await person(`decisions/${asked.id}/decide`, 'POST', { choice: asked.options[0].id, decidedBy: '景明' })).status).toBe(200);
    expect(await task('dispatch', { item_id: id, executor: 'self', touches: ['outward'] })).toMatchObject({ ok: true });
    expect(await task('end', { item_id: id, outcome: 'drop', reason: '先做急的' })).toMatchObject({ ok: true });
    // The rule is revoked: the same dispatch is asked about again, and this time the person starts the task from the page.
    const [rule] = (await command('config')).rules as { id: string }[];
    expect((await person(`rules/${rule.id}/revoke`, 'POST', { revokedBy: '景明' })).status).toBe(200);
    expect(await task('dispatch', { item_id: id, executor: 'self', touches: ['outward'] })).toMatchObject({ ok: false, error: { code: 'threshold_ask' } });
    expect((await press(id)).status).toBe(201);
    await report('agent_codex_n1', 'done', '版本说明发出去了');
    await task('here');
    await task('board');
    return { ...live, id, answers, told, clientSent };
  }

  it('writes the sentence the page showed, so the record and the page say the same', async () => {
    const { board, id, eventsOf, events } = await throughEverything();
    const record = (await eventsOf(id)).map(row => [row.type, row.title, row.detail ?? '']);
    const question = '「给客户发版本说明」要开工，会碰到「会被外面看到的」这种事。要做的是：给客户发版本说明。可以吗？';
    const held = ['turn_ended', '这件事要你点头才能开工', '开工会碰到「会被外面看到的」这种事。在上面的「决定」里选一个，才会接着做。'];
    const passed = ['threshold_passed', '不用先问你，可以开工', '开工会碰到「会被外面看到的」这种事。依据：你之前答过「这一类以后你自己定」。'];
    // S7c 2: a round the Being did itself ends as the Being said the task goes. Only the one it put back was put down.
    const round = [['run_started', '开始执行：Being 自己做', ''], ['run_finished', '执行结束：放下了，没做完', '']];
    expect(record).toEqual([
      ['work_created', '任务创建：给客户发版本说明', '带 1 条检查项：客户收到了'],
      // Stopped and asked about.
      ['decision_opened', `待你决定：${question}`, ''],
      held,
      // 「这一类以后你自己定」: the wait is over, there is a rule, and the dispatch goes ahead on it.
      ['waiting_cleared', '不用再等你点头了', '决定已下：这一类以后你自己定'],
      ['rule_created', '这个项目里碰到「会被外面看到的」这种事，以后不用先问', '在「规则与设置」里随时可以撤销。'],
      ['decision_made', `决定已下：${question} → 这一类以后你自己定`, expect.stringMatching(/^item_id work_[0-9a-f-]+，run_id self_[0-9a-f-]+。下一步直接 @task verify 再 @task end，不用再 @task dispatch。$/)],
      passed, round[0], ['run_finished', '停下来，到时间再接着做', ''],
      ['turn_ended', '先停下，到时间再接着做', expect.stringMatching(/^到 \d{4}-\d\d-\d\d \d\d:\d\d$/)],
      // The same dispatch again goes ahead on the rule; the turn ends with a question.
      passed, round[0],
      ['decision_opened', '待你决定：发给哪个邮箱', ''],
      ['run_finished', '停下来问你：发给哪个邮箱', ''],
      ['turn_ended', '先停下，有件事要问你', '发给哪个邮箱'],
      ['waiting_cleared', '不再等你决定了', '决定已下：市场部'],
      ['decision_made', '决定已下：发给哪个邮箱 → 市场部', ''],
      // Once more, and the Being puts it back.
      passed, ...round,
      ['turn_ended', '先不做了，放回去', '先做急的'],
      // The rule is gone, so it is asked about again. The person starts it from the page: the task had run, so the button was 「再执行一轮」.
      ['decision_opened', `待你决定：${question}`, ''],
      held,
      ['threshold_passed', '自己点的开工，不用先问', ''],
      ['run_started', '开始执行：Codex', ''],
      ['decision_withdrawn', `决定作废：${question}`, '你自己点了「再执行一轮」，这件任务已经开工。这张没有人答的卡跟着作废，不用再答；三个选项一个都没有选。'],
      ['waiting_cleared', '不用再等你点头了', '你自己点了「再执行一轮」，那张卡作废了。'],
      ['run_finished', '执行结束：完成', '版本说明发出去了'],
      ['delivery_ready', '成果就绪：第 1 版', ''],
    ]);
    // The rule that was revoked is not about one task: its update is on no task.
    expect((await events('rule_revoked')).map(row => [row.workId, row.title, row.detail])).toEqual([[undefined, '碰到「会被外面看到的」这种事，重新要先问', undefined]]);
    for (const [, title, detail] of record) expect(`${title} ${detail}`).not.toMatch(mechanism);

    // The page shows each of them as it was written: nothing is reworded on the way.
    await board.load();
    for (const row of board.data.events.filter(row => row.workId === id || row.type === 'rule_revoked')) {
      const words = workEventWords(row, board.data);
      expect({ title: words.title, detail: words.detail }, row.title).toEqual({ title: row.title, detail: row.detail });
    }
    board.open(id);
    const shown = updates(render(board));
    // S7d 7: every update but one. 「先停下，有件事要问你」 right after the card of the same question is not listed; the record above has it.
    expect(shown.map(row => row.title.replace(/^[^：]+：/, ''))).toEqual((await eventsOf(id)).map(row => row.title).filter(title => title !== '先停下，有件事要问你'));
  });

  it('gives a Being that reads the record back the same sentences: on @task, on @work events, in a wake-up and in a message from the scheduler', async () => {
    const { command, id, answers, told, clientSent, network, eventsOf } = await throughEverything();
    // `@task`: its answers carry the reason the task is where it is and what it refused, never an update's old title.
    expect(answers.length).toBeGreaterThan(8);
    // (A decision is named by its ID in `decision_id`, which is the field a Being answers with; no sentence has one.)
    for (const answer of answers) {
      expect(answer).not.toMatch(/交代去向：要问（|门槛放行：/);
      expect(answer).not.toMatch(oldTitles);
    }
    // `@work events`: the record itself. What the Being reads there is what was written.
    const raw = await network.context(`events ${JSON.stringify({ workId: id })}`, undefined, scene.scene_id);
    expect(raw).not.toMatch(/交代去向：要问（|门槛放行：|交代去向：|授权规则生成：|授权规则撤销：|关键词命中|申报过的条目/);
    const read = (await command('events', { workId: id })).events as WorkEvent[];
    expect(read.map(row => row.title)).toEqual((await eventsOf(id)).map(row => row.title));
    expect(read.map(row => row.title)).toEqual(expect.arrayContaining(['这件事要你点头才能开工', '不用先问你，可以开工', '先停下，有件事要问你', '先不做了，放回去', '自己点的开工，不用先问', '开始执行：Codex']));
    // A rule and a decision are named by their IDs in the fields that are for them, where a Being can use them; no sentence has one.
    expect(read.find(row => row.type === 'rule_created')!.threshold).toMatchObject({ rules: [expect.stringMatching(/^rule_/)] });
    for (const row of read) expect(`${row.title} ${row.detail ?? ''}`, row.type).not.toMatch(mechanism);
    // A wake-up carries the title of the update it is about, and a message from the scheduler its sentences.
    expect(told.length).toBeGreaterThan(0);
    for (const call of told as { event?: { title?: string } }[]) expect(call.event?.title ?? '').not.toMatch(mechanism);
    for (const message of clientSent()) expect(message).not.toMatch(mechanism);
  });

  it('still words a record made before, from its fields, with the sentence the task service writes now', () => {
    const asked = { touches: ['outward' as const], decisions: ['decision_card'] };
    const card = { id: 'decision_card', threshold: {} } as WorkDecision;
    const data = { ...none, decisions: [card] };
    const old: [WorkEvent, { title: string; detail?: string }][] = [
      [event(1, 'turn_ended', { outcome: 'ask', title: '交代去向：要问（等你点头，派发被门槛拦下）', detail: '「给客户发版本说明」要开工…可以吗？', threshold: asked }), workUpdateWords.held(asked)],
      [event(2, 'turn_ended', { outcome: 'ask', title: '交代去向：要问（连续两轮没交代，转给人决定）' }), { title: '先停下，有件事要问你' }],
      [event(3, 'turn_ended', { outcome: 'waiting', handle: { kind: 'at', ref: '1' }, title: '交代去向：在等（等时间）' }), { title: '先停下，到时间再接着做' }],
      [event(4, 'turn_ended', { outcome: 'putback', title: '交代去向：放回（交给别人接）' }), { title: '先不做了，放回去' }],
      [event(5, 'threshold_passed', { requestedBy: { kind: 'human' }, title: '门槛放行：人点了「开始」', detail: '这次是人点的开始，不用再问。关键词命中：部署（会被外面看到的）。申报过的条目：无。',
        threshold: { touches: [], hits: [{ touch: 'outward', word: '部署' }] } }), workUpdateWords.pressed({ touches: [], hits: [{ touch: 'outward', word: '部署' }] })],
      [event(6, 'threshold_passed', { title: '门槛放行：「会被外面看到的」这种事', detail: '依据：规则 rule_2ec01a0c', threshold: { touches: ['outward'], rules: ['rule_2ec01a0c'] } }),
        workUpdateWords.passed({ touches: ['outward'], rules: ['rule_2ec01a0c'] })],
      [event(7, 'rule_created', { title: '授权规则生成：这个项目里碰到「要花钱的」这种事，以后不用先问', detail: '规则 rule_2ec01a0c，随时可以撤销。' }),
        { title: '这个项目里碰到「要花钱的」这种事，以后不用先问', detail: workUpdateWords.ruleRevocable }],
      [event(8, 'rule_revoked', { title: '授权规则撤销：碰到「要花钱的」这种事，重新要先问', detail: '规则 rule_2ec01a0c' }), { title: '碰到「要花钱的」这种事，重新要先问', detail: undefined }],
    ];
    for (const [row, now] of old) {
      const words = workEventWords(row, data);
      expect({ title: words.title, detail: words.detail }, row.title).toEqual({ title: now.title, detail: 'detail' in now ? now.detail : row.detail });
      expect(`${words.title} ${words.detail ?? ''}`).not.toMatch(mechanism);
    }
    // A record the task service wrote in a reader's words is shown as it is, whatever its fields would have made of it.
    const written = event(9, 'turn_ended', { outcome: 'ask', title: '先停下，有件事要问你', detail: 'Being 写的那句', threshold: asked });
    expect(workEventWords(written, data)).toMatchObject({ title: '先停下，有件事要问你', detail: 'Being 写的那句' });
  });
});

describe('S7b 1.3 what the system wrote down is marked as the system\'s', () => {
  it('marks the start and the end of a round the Being does itself, and a go-ahead the rules gave, as 系统记下的; what a person, a Being or an executor said keeps its own mark', async () => {
    const { atTask, board, note, self, press, person, decisions, report, eventsOf } = await liveBoard();
    const sources = async (id: string) => (await eventsOf(id)).map(row => [row.type, row.actor.kind, row.source]);

    // (1) and (2): a round the Being does itself. Its start and its end are the system's record of them; where the turn went is the Being's word.
    const own = await note('整理上次活动的照片');
    expect(await self(own)).toMatchObject({ ok: true });
    expect(await atTask('end', { item_id: own, outcome: 'drop', reason: '先做急的' })).toMatchObject({ ok: true });
    expect((await sources(own)).filter(([type]) => ['run_started', 'run_finished', 'turn_ended'].includes(type))).toEqual([
      ['run_started', 'system', 'external_receipt'], ['run_finished', 'system', 'external_receipt'], ['turn_ended', 'being', 'self_report']]);

    // (3): a go-ahead on an answer a person gave before. The answer is the person's; that it covers this dispatch is the system's judgement.
    const outward = await note('给客户发版本说明');
    expect(await self(outward, { touches: ['outward'], touches_reason: undefined })).toMatchObject({ ok: false, error: { code: 'threshold_ask' } });
    const [card] = await decisions();
    expect((await person(`decisions/${card.id}/decide`, 'POST', { choice: 'once', decidedBy: '景明' })).status).toBe(200);
    expect((await sources(outward)).filter(([type]) => ['decision_decided', 'decision_made', 'threshold_passed', 'run_started'].includes(type))).toEqual([
      [expect.stringMatching(/^decision_/), 'human', 'human_confirmed'], ['threshold_passed', 'system', 'external_receipt'], ['run_started', 'system', 'external_receipt']]);

    // On the page both read 「系统记下的」 under a line the system said.
    const shown = updates(await opened(board, outward));
    expect(shown.filter(row => /^系统：(不用先问你，可以开工|开始执行：)/.test(row.title)).map(row => [row.title, row.source])).toEqual([
      ['系统：不用先问你，可以开工', workSourceLabels.external_receipt], ['系统：开始执行：Being 自己做', workSourceLabels.external_receipt]]);
    expect(workSourceLabels.external_receipt).toBe('系统记下的');
    for (const row of shown.filter(row => row.title.startsWith('系统：'))) expect(row.source, row.title).toBe('系统记下的');

    // Unchanged: a person who presses the button is a person confirming, and what Codex says of its own run is its own account.
    const pressed = await note('写周报');
    expect((await press(pressed)).status).toBe(201);
    await report('agent_codex_n1', 'done', '周报写好了');
    expect((await sources(pressed)).filter(([type]) => ['threshold_passed', 'run_started', 'run_finished', 'delivery_ready'].includes(type))).toEqual([
      ['threshold_passed', 'human', 'human_confirmed'], ['run_started', 'system', 'external_receipt'], ['run_finished', 'system', 'self_report'], ['delivery_ready', 'system', 'self_report']]);
  });
});

// S7c 1 took the rule of S7b 1.4 out. S7b read five codes of a failed connection, and 「timed out」 beside a word of the
// network, in what the executor said, and called that 「连不上执行器」. An executor that reports such a code was itself
// reached: what it could not get to was something of its own work. So nothing an executor says is read for it any more,
// and these tests now hold the opposite. What does say 「连不上执行器」 is in tests/work-s7c.test.ts.
describe('S7b 1.4, taken out by S7c 1: nothing an executor says is read as 「连不上执行器」', () => {
  it('has no sentence of ours for the five codes, nor for 「timed out」 beside a word of the network', () => {
    for (const error of [
      'connect ETIMEDOUT 104.18.7.192:443', 'connect ECONNREFUSED 127.0.0.1:8443', 'read ECONNRESET', 'getaddrinfo ENOTFOUND api.openai.com', 'getaddrinfo EAI_AGAIN api.openai.com',
      'Connection timed out', 'Request timed out.', 'socket hang up: the socket timed out', 'network request timed out after 30s', 'stream error: request to https://api.openai.com/v1/responses timed out',
    ]) {
      const words = workErrorWords(error);
      expect(workFailureWords(error), error).toEqual({ plain: words.said, next: words.next, said: error });
      expect(words.said, error).not.toMatch(/连不上执行器/);
    }
  });

  it('does not say it of an executor whose own work ran out of time, nor of the word timeout by itself', () => {
    for (const error of [
      // The executor ran a command or a test that took too long: it was reached, and it worked.
      'Command timed out after 600 seconds', 'npm test timed out after 300000ms', '测试跑了十分钟没跑完，timed out',
      // 「timeout」 with nothing of the five codes and no 「timed out」.
      'Timeout', 'timeout: the test suite exceeded 300s', 'request timeout after 30000ms', 'jest: Exceeded timeout of 5000 ms for a test', 'TimeoutError: waiting for selector `.done` failed',
      // A code that only looks like one of the five.
      'error code ETIMEDOUTX', 'MY_ECONNRESET_COUNT=3',
    ]) {
      const words = workErrorWords(error);
      expect(workFailureWords(error), error).toEqual({ plain: words.said, next: words.next, said: error });
      expect(words.said, error).not.toMatch(/连不上执行器/);
    }
  });

  it('shows such an error on the page as what the executor said, word for word, with no sentence of ours over it', async () => {
    const { board, send, report, read } = await liveBoard();
    const error = 'Command timed out after 600 seconds';
    const id = await send('让 Codex 跑一遍全量测试，做到全部通过');
    await report('agent_codex_n1', 'failed', error);
    expect(await read(id)).toMatchObject({ label: '等你', stateReason: `上一轮失败：${error}` });
    await board.load();
    const card = cards(show(board, 'all')).get('跑一遍全量测试')!;
    // S7c 1: the first sentence on the line, as a quotation. S7d 3: it is the whole of what was said, so nothing is folded under it.
    expect(card).toMatch(new RegExp(`<p[^>]*>上一轮失败：执行时出错了</p><details[^>]*><summary>详细</summary><q[^>]*>${error}</q></details>`));
    expect(said(card)).not.toContain('连不上');
    const html = await opened(board, id);
    expect(said(html)).not.toContain('连不上');
    expect(said(html)).toContain(error);

    // A run whose executor reports a code of the network was reached too: Codex answered, and this is what it said.
    await send('让 Codex 跑一遍冒烟测试，做到全部通过');
    await report('agent_codex_n2', 'failed', 'stream disconnected: connect ECONNREFUSED 127.0.0.1:8443');
    await board.load();
    const refused = cards(show(board, 'all')).get('跑一遍冒烟测试')!;
    expect(refused).toMatch(/<p[^>]*>上一轮失败：执行器没在运行<\/p><details[^>]*><summary>详细<\/summary><q[^>]*>stream disconnected: connect ECONNREFUSED 127\.0\.0\.1:8443<\/q><\/details>/);
    expect(said(refused)).not.toContain('连不上执行器');
  });
});

describe('S7b 1.5 a round that failed keeps what the executor said', () => {
  it('stores the error with the round when Codex fails, and shows it in 「这一路做过什么」: folded under 「详细」 when there is a sentence of ours, as a quotation when there is not', async () => {
    const { board, send, press, report, stored, native } = await liveBoard();
    const login = 'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses';
    const id = await send('让 Codex 写一个 hello.txt，做到里面有一行 hello');
    // S7d 4: that Codex is not signed in is what its adapter reads in a field of the run's record and marks. The words alone say nothing of it.
    Object.assign(native[0], { failure: { kind: 'not_signed_in' } });
    await report('agent_codex_n1', 'failed', login);
    // Codex's own record of the run has no error: before S7b this block had nothing to show.
    expect(native[0]).not.toHaveProperty('error');
    const item = async () => (await stored()).items.find(row => row.id === id)!;
    expect((await item()).executions).toMatchObject([{ taskId: 'agent_codex_n1', executor: 'codex', status: 'failed', error: login }]);

    const history = section(await opened(board, id), 'history');
    expect(said(history)).toContain('第 1 轮Codex');
    expect(history).toMatch(/<p[^>]*>执行器没有登录，需要你先登录一次<\/p><details[^>]*><summary>详细<\/summary><q[^>]*>unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https:\/\/api\.openai\.com\/v1\/responses<\/q><\/details>/);

    // A second round fails with something there is no sentence of ours for: the round shows it as it was said.
    expect((await press(id)).status).toBe(201);
    const refused = '邮件服务拒绝了：550 5.1.1 mailbox unavailable';
    await report('agent_codex_n2', 'failed', refused);
    expect((await item()).executions!.map(row => row.error)).toEqual([login, refused]);
    const both = section(await opened(board, id), 'history');
    expect(both).toMatch(/<p[^>]*>执行时出错了。展开下面的原文看具体是什么<\/p><details[^>]*><summary>详细<\/summary><q[^>]*>邮件服务拒绝了：550 5\.1\.1 mailbox unavailable<\/q><\/details>/);
    // The first round still has its own.
    expect(both).toContain('执行器没有登录，需要你先登录一次');

    // A round that worked has none, and what a long failure said is kept by its end.
    expect((await press(id)).status).toBe(201);
    await report('agent_codex_n3', 'done', '写好了 hello.txt');
    expect((await item()).executions!.at(-1)).not.toHaveProperty('error');
    const long = await send('让 Codex 跑一遍全量测试，做到全部通过');
    const output = `${'x'.repeat(3000)}最后一行：exit code 2`;
    await report('agent_codex_n4', 'failed', output);
    const kept = (await stored()).items.find(row => row.id === long)!.executions![0].error!;
    expect(kept).toHaveLength(2000);
    expect(kept.endsWith('最后一行：exit code 2')).toBe(true);
  });
});

describe('S7b 1.6 an executor is called what the page calls it, and a directory by its last part', () => {
  it('writes 「开始执行：Codex」 and 「派给 Codex 执行，我负责」, with a space on each side of the name', async () => {
    const { board, send, eventsOf, read } = await liveBoard();
    // The person sends a sentence that names Codex: the page makes them the owner and says why, and Codex starts.
    const id = await send('让 Codex 写一个 hello.txt，做到里面有一行 hello');
    expect((await eventsOf(id)).filter(row => row.type === 'run_started').map(row => [row.actor.id, row.title])).toEqual([['codex', '开始执行：Codex']]);
    expect((await read(id)).owner).toMatchObject({ kind: 'human', reason: '派给 Codex 执行，我负责' });
    const shown = updates(await opened(board, id));
    expect(shown.map(row => row.title)).toContain('系统：开始执行：Codex');
    // S7d 8: the update says 「交给 Codex 去做」, and the reason, which says the same, is kept on the owner and not said again under it.
    expect(shown.map(row => [row.title, row.detail])).toContainEqual(['你：交给 Codex 去做', '']);
    expect(shown.map(row => row.detail)).not.toContain('派给 Codex 执行，我负责');
    expect(said(render(board))).not.toMatch(/开始执行：codex|派给Codex|Codex执行/);
  });

  it('puts a space between Chinese and a name in Latin letters, and none round a Chinese name', () => {
    expect(workDispatchedTo('Codex')).toBe('派给 Codex 执行，我负责');
    expect(workDispatchedTo('Claude Code')).toBe('派给 Claude Code 执行，我负责');
    expect(workDispatchedTo('内置 Subagent')).toBe('派给内置 Subagent 执行，我负责');
    expect(workDispatchedTo('阿青')).toBe('派给阿青执行，我负责');
    expect(workNamed('交给', 'Codex')).toBe('交给 Codex');
    expect(workUpdateWords.started('内置 Subagent')).toBe('开始执行：内置 Subagent');
  });

  it('names a registered directory by its last part in the update, with the whole path under 「详细」, in the task service and on the page', async () => {
    const { command, board, root, events } = await liveBoard();
    const directory = path.join(root, 'clients', 'spring-campaign');
    await mkdir(directory, { recursive: true });
    const added = await command('add-project', { directory, reason: '这个仓库要改文档，先登记进来' });
    const whole = added.project.directory as string;
    expect(path.basename(whole)).toBe('spring-campaign');
    // Written: the last part. The whole path is in the field that is for it.
    const [registered] = await events('project_registered');
    expect(registered).toMatchObject({ title: 'Being 登记了项目目录：spring-campaign', project: { directory: whole } });
    expect(registered.title).not.toContain(path.sep);
    // On the page: the line at the top lists it by that sentence, and the path is under 「详细」.
    await board.load();
    const words = workEventWords(board.data.events.find(row => row.type === 'project_registered')!, board.data);
    expect(words).toMatchObject({ title: 'Being 登记了项目目录：spring-campaign', more: whole });
    const line = renderToStaticMarkup(createElement(WorkCatchUpBanner, { catchUp: { events: board.data.events.filter(row => row.type === 'project_registered'), missing: 0, open: true },
      titleOf: () => undefined, wordsOf: row => workEventWords(row, board.data), onToggle() {}, onDismiss() {}, onRetry() {}, onOpen() {} }));
    expect(line).toMatch(new RegExp(`<span>Being：Being 登记了项目目录：spring-campaign</span><details[^>]*><summary>详细</summary><span[^>]*>${whole.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</span></details>`));
    // Outside 「详细」 the path is nowhere on the line.
    expect(said(line.replace(/<details.*?<\/details>/gs, ''))).not.toContain(path.dirname(whole));
  });

  it('says a record made before by the same names: an executor by its ID, 「派给Codex执行」, a whole path in a title', () => {
    const people = [{ kind: 'executor', id: 'codex', display: 'Codex' }] as unknown as WorkPerson[];
    const data = { ...none, people };
    const system = (id: string) => ({ kind: 'system' as const, id, display: id });
    expect(workEventWords(event(1, 'run_started', { actor: system('codex'), title: '开始执行：codex' }), data).title).toBe('开始执行：Codex');
    expect(workEventWords(event(2, 'run_started', { actor: system('internal'), title: '开始执行：internal' }), data).title).toBe('开始执行：内置 Subagent');
    expect(workEventWords(event(3, 'run_started', { actor: system('self'), title: '开始执行：Being 自己做' }), data).title).toBe('开始执行：Being 自己做');
    expect(workEventWords(event(4, 'owner_changed', { title: '负责人改为 你', detail: '派给Codex执行，我负责' }), data).detail).toBe('派给 Codex 执行，我负责');
    expect(workOwnerReason('派给Codex执行，我负责')).toBe('派给 Codex 执行，我负责');
    expect(workOwnerReason('派给内置 Subagent执行，我负责')).toBe('派给内置 Subagent 执行，我负责');
    // Written the new way, or about something else: left alone.
    for (const reason of ['派给 Codex 执行，我负责', '派任务时指定', '我来接']) expect(workOwnerReason(reason)).toBe(reason);
    const whole = '/private/var/folders/33/6ftx78/T/s7a-home/clients/spring-campaign';
    expect(workEventWords(event(5, 'project_registered', { title: `Being 登记了项目目录：${whole}`, detail: '要改文档', project: { id: 'proj_a', directory: whole } }), data))
      .toMatchObject({ title: 'Being 登记了项目目录：spring-campaign', detail: '要改文档', more: whole });
    expect(workUpdateWords.projectRegistered('C:\\work\\spring-campaign\\')).toBe('Being 登记了项目目录：spring-campaign');

  });
});

describe('S7b 1.7 a refusal names a button by the name it has on the page', () => {
  it('says 「开始执行」 of a task that had never run and 「再执行一轮」 of one that had, wherever a person pressing it is what the sentence is about', async () => {
    const { atTask, network, person, note, self, press, report, decisions, command } = await liveBoard();
    expect([workStartButton(false), workStartButton(true)]).toEqual(['开始执行', '再执行一轮']);
    const ask = async (title: string) => {
      const id = await note(title);
      expect(await self(id, { touches: ['outward'], touches_reason: undefined })).toMatchObject({ ok: false, error: { code: 'threshold_ask' } });
      return { id, card: (await decisions()).find(row => row.workId === id && row.status === 'open')! };
    };

    // A task that had never run: the person pressed 「开始执行」 while the card was open.
    const first = await ask('给客户发版本说明');
    expect((await press(first.id)).status).toBe(201);
    expect(await person(`decisions/${first.card.id}/decide`, 'POST', { choice: 'once', decidedBy: '景明' })).toEqual({ status: 409,
      body: { ok: false, error: { code: 'already_exists', message: '这张决定卡已经作废：人自己点了「开始执行」，任务已经开工，这个问题不用再答。' } } });
    // The Being is told the same when it tries to wait for that card.
    expect(await atTask('end', { item_id: first.id, outcome: 'waiting', decision_id: first.card.id, reason: '等人点头' })).toMatchObject({ ok: false,
      error: { message: expect.stringContaining('这个决定已经作废了（人自己点「开始执行」开了工，问题不用再答），不能拿来等。') } });

    // A task that had run once and failed: the button the person pressed was 「再执行一轮」.
    const again = await note('给渠道发报价单');
    expect((await press(again)).status).toBe(201);
    await report('agent_codex_n2', 'failed', '邮件服务拒绝了');
    expect(await self(again, { touches: ['outward'], touches_reason: undefined })).toMatchObject({ ok: false, error: { code: 'threshold_ask' } });
    const card = (await decisions()).find(row => row.workId === again && row.status === 'open')!;
    expect((await press(again)).status).toBe(201);
    expect(await person(`decisions/${card.id}/decide`, 'POST', { choice: 'once', decidedBy: '景明' })).toEqual({ status: 409,
      body: { ok: false, error: { code: 'already_exists', message: '这张决定卡已经作废：人自己点了「再执行一轮」，任务已经开工，这个问题不用再答。' } } });

    expect(await atTask('end', { item_id: again, outcome: 'waiting', decision_id: card.id, reason: '等人点头' })).toMatchObject({ ok: false,
      error: { message: expect.stringContaining('这个决定已经作废了（人自己点「再执行一轮」开了工，问题不用再答），不能拿来等。') } });

    // The page of one execution has the same button, by the same name (S7c 5). It is refused by that name on a run that worked.
    await report('agent_codex_n1', 'done', '版本说明发出去了');
    const retried = await network.handle(new Request('beings://desktop/api/subagent/tasks/agent_codex_n1/retry', { method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'Content-Type': 'application/json' }, body: '{}' }));
    expect([retried.status, await retried.json()]).toEqual([409, { error: '只有没做成的那一轮才能点「再执行一轮」。' }]);

    // The side doors a Being may not use: each says which button the person has.
    const refusal = async (verb: string, input: object) => { try { await command(verb, input); } catch (error) { return JSON.parse((error as Error).message) as Reply; } throw new Error(`${verb} was not refused`); };
    expect((await refusal('start', { executor: 'codex', workdir: '/tmp', brief: '顺手把首页改了' })).error.message).toMatch(/想自己开工可以在任务上点「开始执行」。$/);
    expect((await refusal('retry', { task_id: 'agent_codex_n2' })).error.message).toMatch(/想自己再做一遍可以在任务上点「再执行一轮」。$/);
  });

  it('has no sentence left in the task service that calls a button 「开始」 or 「重试」', async () => {
    const directory = path.join(__dirname, '..', 'desktop', 'main', 'portal');
    const files = [...(await readdir(directory)).filter(name => /^work.*\.ts$/.test(name)).map(name => path.join(directory, name)), path.join(__dirname, '..', 'desktop', 'shared', 'work.ts'), path.join(__dirname, '..', 'desktop', 'shared', 'work-task.ts')];
    expect(files.length).toBeGreaterThan(8);
    for (const file of files) {
      const lines = (await readFile(file, 'utf8')).split('\n').map((line, index) => [index + 1, line] as const)
        // A comment may say what it likes; only what is in a string reaches a reader.
        .filter(([, line]) => !/^\s*(?:\/\/|\*|\/\*)/.test(line));
      for (const [number, line] of lines) expect(line, `${path.basename(file)}:${number}`).not.toMatch(/「开始」|「重试」|点开始|点重试|可以重试。/);
    }
  });
});
