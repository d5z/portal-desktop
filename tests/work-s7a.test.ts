import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkBoardView, type WorkBoardInitial } from '../desktop/renderer/app/components/work-board';
import { workGroup, workListed, workPlace, workRows } from './support/work-home';
import { WorkDecisionCard } from '../desktop/renderer/app/components/work-decision-card';
import { WorkTaskCard } from '../desktop/renderer/app/components/work-task-card';
import { WorkModel } from '../desktop/renderer/app/models/work';
import {
  WorkBoardModel, workCatchUpText, workDraftFromSentence, workErrorWords, workEventWords, workFailureWords, workMayStillRun, workSourceLabels, workStartButton, workStartedWith,
  workTaskView, workViewTasks, type WorkBoardViewId,
} from '../desktop/renderer/app/models/work-board';
import { type WorkDecision, type WorkEvent, type WorkFailure, type WorkItemView, type WorkUiState } from '../desktop/renderer/app/models/work-view';
import { endpoint, scene, scheduleFixture } from './work-schedule-fixture';

// SPEC-S7a: what the page says and shows, changed where a reader tripped on it (REPORT-S6b §8). The page is drawn the way
// tests/work-ui.test.ts draws it, to static markup; where the task service answers, it is the real one in a temporary
// directory. The numbers in the titles are the items of SPEC-S7a §1.

const NOW = Date.UTC(2026, 10, 27, 9, 0, 0);
/** What 动态 and the line at the top must not say any more (S7a 1.1, 1.2). */
const engineering = /门槛|交代去向|rule_[0-9a-f]|关键词命中|申报过的条目|等授权|外部系统返回|执行者自述|我方核验|你不在期间|已补齐/;
const said = (html: string) => html.replace(/<[^>]*>/g, '');

const closers: (() => unknown)[] = [];
beforeEach(() => {
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value) });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const close of closers.splice(0).reverse()) await close();
});

/** A board whose every request fails: it shows the sample tasks. */
async function sampleBoard() {
  vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed'); }));
  const work = new WorkModel();
  work.configure('https://being.test/willow');
  const board = new WorkBoardModel(work, () => NOW);
  await board.load();
  return board;
}
/** A board on the real task service, in a temporary directory. */
async function liveBoard() {
  const fixture = await scheduleFixture();
  closers.push(fixture.close);
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => fixture.network.handle(new Request(String(input), init))));
  const work = new WorkModel();
  work.configure(endpoint);
  const board = new WorkBoardModel(work);
  await board.load();
  expect(board.mode).toBe('live');
  board.sceneId = scene.scene_id;
  return { ...fixture, board };
}
const render = (board: WorkBoardModel, initial?: WorkBoardInitial) => renderToStaticMarkup(createElement(WorkBoardView, { board, host: {}, now: board.mode === 'sample' ? NOW : Date.now(), initial }));
/**
 * The part of the page that lists the tasks of one pick. There is no menu of views (SPEC-UX2): what waits for the reader
 * (`mine`) is the group 等你 of the home, what is under way or unclaimed (`doing`, `unclaimed`) is the group 正在做 with
 * every row opened, and `all` is the page 全部 (`workPlace`). A row of the home is two lines (SPEC-UX3): the reason is
 * the first part of the second, and what is folded under 「详细」 is on the card in 全部 and on the page of the task.
 */
const show = (board: WorkBoardModel, view: WorkBoardViewId, state: 'open' | WorkUiState = 'open') => workListed(render(board, workPlace(board, view, state)), view);
/** Every task card of the list on the page, by title. */
const cards = (html: string) => new Map([...html.matchAll(/<li class="[^"]*(?:card|row)[^"]*"[^>]* data-state="([^"]*)"[^>]*>.*?<\/li>/gs)]
  .map(([whole]) => [/<span class="[^"]*(?:cardTitle|rowTitle)[^"]*">([^<]*)</.exec(whole)![1], whole] as const));
/** The lines under a card's first row: the reason, and who closed it. */
const reasons = (card: string) => [...card.matchAll(/<(?:p|span) class="[^"]*(?:why|rowWhy)[^"]*"( data-yours="true")?>(.*?)<\/(?:p|span)>/gs)].map(([, yours, text]) => ({ yours: !!yours, text: said(text) }));
const section = (html: string, id: string) => {
  const from = html.search(new RegExp(`<section[^>]*data-section="${id}"`));
  if (from < 0) throw new Error(`No block ${id}`);
  const rest = html.slice(from + 1), next = rest.search(/<section[^>]*data-section="/);
  return html.slice(from, next < 0 ? undefined : from + 1 + next);
};
/** 动态 of the open task, one entry per update: who said what, the sentence under it, where it comes from, whether it was read. */
const updates = (html: string) => [...section(html, 'events').matchAll(/<li( data-unread="true")?><time[^>]*>[^<]*<\/time><div>(.*?)<\/div><\/li>/gs)].map(([, unread, body]) => {
  const lines = [...body.matchAll(/<p[^>]*>(.*?)<\/p>/gs)].map(match => match[1]);
  const meta = [...lines.at(-1)!.matchAll(/<span[^>]*>([^<]*)<\/span>/g)].map(match => match[1]);
  return { title: said(lines[0]), detail: lines.slice(1, -1).map(said).join(' / '), source: meta[0], mark: meta[1], read: meta[2], unread: !!unread, folded: /<details[^>]*><summary>详细<\/summary><q[^>]*>(.*?)<\/q><\/details>/s.exec(body)?.[1] };
});

describe('S7a 1.1 动态 says what happened in a reader\'s words', () => {
  it('says a stopped dispatch needs the reader\'s nod, and after the answer what it rested on, with no rule number and no name of a mechanism', async () => {
    const { board, atTask, command } = await liveBoard();
    const noted = await atTask('note', { title: '给客户发版本说明', checks: ['客户收到了'] });
    const id = noted.item_id as string;
    expect(await atTask('dispatch', { item_id: id, executor: 'self', touches: ['outward'] })).toMatchObject({ ok: false, error: { code: 'threshold_ask' } });
    await board.load();
    board.open(id);
    const held = updates(render(board));
    // The dispatch that was stopped: one line that says what the reader has to do, and where.
    expect(held.map(row => [row.title, row.detail, row.source])).toEqual([
      ['Being：任务创建：给客户发版本说明', '带 1 条检查项：客户收到了', '做的人自己说的'],
      ['系统：待你决定：「给客户发版本说明」要开工，会碰到「会被外面看到的」这种事。要做的是：给客户发版本说明。可以吗？', '', '系统记下的'],
      ['系统：这件事要你点头才能开工', '开工会碰到「会被外面看到的」这种事。在上面的「决定」里选一个，才会接着做。', '系统记下的'],
    ]);
    // The task service wrote that sentence itself (S7b 1.2): the record and the page say the same.
    expect(board.data.events.filter(event => event.workId === id).map(event => event.title).at(-1)).toBe('这件事要你点头才能开工');
    const waiting = render(board);
    expect(waiting).not.toContain('data-section="waiting"');
    expect(said(waiting)).toContain('有一条决定等你');
    expect(said(waiting)).toContain('开工会碰到「会被外面看到的」这种事');
    expect(said(waiting)).not.toMatch(engineering);

    // The reader answers 「这一类以后你自己定」.
    await board.decide(board.data.decisions.find(row => row.workId === id)!, 'always');
    await board.sync();
    board.open(id);
    const after = updates(render(board)).slice(held.length);
    expect(after.map(row => [row.title, row.detail, row.source])).toEqual([
      ['你：不用再等你点头了', '决定已下：这一类以后你自己定', '人确认的'],
      ['你：没有项目的任务里碰到「会被外面看到的」这种事，以后不用先问', '在「规则与设置」里随时可以撤销。', '人确认的'],
      ['你：决定已下：「给客户发版本说明」要开工，会碰到「会被外面看到的」这种事。要做的是：给客户发版本说明。可以吗？ → 这一类以后你自己定', expect.stringMatching(/^item_id work_[0-9a-f-]+，run_id self_[0-9a-f-]+。下一步直接 @task verify 再 @task end，不用再 @task dispatch。$/), '人确认的'],
      // What the system judged and what it started are the system's word, not a person's and not the doer's (S7b 1.3).
      ['系统：不用先问你，可以开工', '开工会碰到「会被外面看到的」这种事。依据：你之前答过「这一类以后你自己定」。', '系统记下的'],
      ['系统：开始执行：Being 自己做', '', '系统记下的'],
    ]);
    // The rule has a number in the record, in the field that names it, and the Being reads it there. No sentence carries it, and the page shows none.
    const rule = board.data.events.find(event => event.type === 'rule_created')!;
    expect(rule).toMatchObject({ detail: '在「规则与设置」里随时可以撤销。', threshold: { rules: [expect.stringMatching(/^rule_[0-9a-f-]+$/)] } });
    expect(said(render(board))).not.toMatch(engineering);
    // A result the Being hands in itself says where the word comes from with the same name as an update does.
    await command('deliver', { item_id: id, summary: '版本说明写好了，还没有发' });
    await board.load();
    board.open(id);
    const accept = said(section(render(board), 'accept'));
    expect(accept).toMatch(/第 1 版 · \S+ · \d/);
    expect(accept).toContain('结论：版本说明写好了，还没有发');
    expect(accept).not.toContain('做的人自己说的');

    // The next task of the same kind starts without a question, and says what that rests on.
    const next = (await atTask('note', { title: '给合作方发版本说明', checks: ['合作方收到了'] })).item_id as string;
    expect(await atTask('dispatch', { item_id: next, executor: 'self', touches: ['outward'] })).toMatchObject({ ok: true });
    await board.load();
    board.open(next);
    expect(updates(render(board)).map(row => [row.title, row.detail])).toContainEqual(['系统：不用先问你，可以开工', '开工会碰到「会被外面看到的」这种事。依据：你之前答过「这一类以后你自己定」。']);
    expect(said(render(board))).not.toMatch(engineering);
  });

  const event = (seq: number, type: WorkEvent['type'], fields: Partial<WorkEvent> = {}): WorkEvent =>
    ({ seq, id: `event_${seq}`, type, at: NOW + seq, workId: 'work_a', actor: { kind: 'being', display: '阿青' }, source: 'self_report', title: '（任务服务写的标题）', ...fields });
  const none = { events: [], decisions: [], items: [] };

  it('words a start the person pressed without the three 「无」, and names what the task touches only when it touches something', () => {
    const pressed = (threshold: WorkEvent['threshold']) => workEventWords(event(1, 'threshold_passed', { actor: { kind: 'human', display: '你' }, source: 'human_confirmed', requestedBy: { kind: 'human' },
      title: '门槛放行：人点了「开始」', detail: '这次是人点的开始，不用再问。关键词命中：无。申报过的条目：无。', threshold }), none);
    expect(pressed({ touches: [] })).toEqual({ who: '你', title: '自己点的开工，不用先问', detail: undefined });
    expect(pressed({ touches: [], hits: [{ touch: 'outward', word: '上线' }] }))
      .toEqual({ who: '你', title: '自己点的开工，不用先问', detail: '这件事会碰到「会被外面看到的」这种事；是你自己点的，所以没有先问。' });
  });

  it('says which answer a dispatch went ahead on: one given for this once, or one given for the kind', () => {
    // A record made before S7b: the title names the mechanism and the detail names the rule or the decision by its ID.
    const passed = (threshold: WorkEvent['threshold']) => workEventWords(event(1, 'threshold_passed', { actor: { kind: 'system', id: 'threshold', display: '门槛' }, source: 'human_confirmed',
      title: '门槛放行：「要花钱的」这种事', detail: '依据：规则 rule_2ec01a0c-0000-4000-8000-000000000000', threshold }), none);
    expect(passed({ touches: ['spend'], decisions: ['decision_1'] })).toEqual({ who: '系统', title: '不用先问你，可以开工', detail: '开工会碰到「要花钱的」这种事。依据：你答过「这次可以」。' });
    expect(passed({ touches: ['spend'], rules: ['rule_2ec01a0c-0000-4000-8000-000000000000'] }).detail).toBe('开工会碰到「要花钱的」这种事。依据：你之前答过「这一类以后你自己定」。');
  });

  it('words where a turn went: done, waiting for what, a question, or put back', () => {
    // Records made before S7b: every title begins 「交代去向：」.
    const ended = (fields: Partial<WorkEvent>) => workEventWords(event(1, 'turn_ended', { title: '交代去向：在等（等外部）', detail: 'Being 写的那句', ...fields }), { ...none, decisions: [{ id: 'decision_card', threshold: {} } as WorkDecision] });
    expect(ended({ outcome: 'done', title: '交代去向：做完' })).toEqual({ who: '阿青', title: '做完了', detail: 'Being 写的那句' });
    expect(ended({ outcome: 'putback', title: '交代去向：放回' }).title).toBe('先不做了，放回去');
    expect(ended({ outcome: 'ask', title: '交代去向：要问（等你决定）', handle: { kind: 'decision', ref: 'decision_other' } }).title).toBe('先停下，有件事要问你');
    expect([{ kind: 'run', ref: 'run_1' }, { kind: 'decision', ref: 'decision_other' }, { kind: 'at', ref: '1796000000000' }, { kind: 'check', ref: '2' }, { kind: 'decision', ref: 'decision_card' }]
      .map(handle => ended({ outcome: 'waiting', handle: handle as WorkEvent['handle'] }).title))
      .toEqual(['先停下，等执行器交回结果', '先停下，等你决定', '先停下，到时间再接着做', '先停下，等你检查', '先停下，等你点头']);
  });

  it('names the button the person started the task with by the name it has on the page (1.4)', () => {
    expect([workStartButton(false), workStartButton(true)]).toEqual(['开始执行', '再执行一轮']);
    const started = (seq: number) => event(seq, 'run_started', { actor: { kind: 'system' }, source: 'external_receipt' });
    const gone = event(9, 'decision_withdrawn', { actor: { kind: 'human', display: '你' }, source: 'human_confirmed', cause: { kind: 'decision', ref: 'decision_card' },
      title: '决定作废：可以吗？', detail: '人自己点了「开始」，这件任务已经开工。这张没有人答的卡随之作废，不用再答；三个选项一个都没有选。' });
    const cleared = event(10, 'waiting_cleared', { actor: { kind: 'human', display: '你' }, source: 'human_confirmed', title: '结束等待：等你点头', detail: '人自己点了「开始」，等的那张决定卡作废了，等待随之结束。' });
    const held = event(5, 'turn_ended', { actor: { kind: 'system', id: 'threshold' }, outcome: 'ask', handle: { kind: 'decision', ref: 'decision_card' }, threshold: { touches: ['outward'], decisions: ['decision_card'] } });
    const decisions = [{ id: 'decision_card', status: 'withdrawn', withdrawnBy: 'started', threshold: {} } as WorkDecision];
    // The task had never run: the one execution that started is the person's own.
    const first = { ...none, decisions, events: [held, started(8), gone, cleared] };
    expect(workStartedWith(first.events, gone)).toBe('开始执行');
    expect(workEventWords(gone, first).detail).toBe('你自己点了「开始执行」，这件任务已经开工。这张没有人答的卡跟着作废，不用再答；三个选项一个都没有选。');
    expect(workEventWords(cleared, first)).toEqual({ who: '你', title: '不用再等你点头了', detail: '你自己点了「开始执行」，那张卡作废了。' });
    // It had run once before, and that run belongs to this task and not to another.
    const again = { ...none, decisions, events: [started(2), { ...started(3), workId: 'work_b' }, held, started(8), gone, cleared] };
    expect(workStartedWith(again.events, gone)).toBe('再执行一轮');
    expect(workStartedWith([{ ...started(2), workId: 'work_b' }, started(8)], gone)).toBe('开始执行');
    expect(workEventWords(gone, again).detail).toMatch(/^你自己点了「再执行一轮」/);
    expect(workEventWords(cleared, again).detail).toBe('你自己点了「再执行一轮」，那张卡作废了。');
    // A card withdrawn because its task was put back is not the person's start, and keeps the words the task service gave it.
    const putback = { ...none, decisions: [{ ...decisions[0], withdrawnBy: 'putback' } as WorkDecision], events: [held, gone] };
    expect(workEventWords({ ...gone, detail: '任务被放回，这张卡跟着撤回了。' }, putback).detail).toBe('任务被放回，这张卡跟着撤回了。');
  });

  it('calls the four sources by short names a reader would use, the same everywhere', async () => {
    expect(workSourceLabels).toEqual({ self_report: '做的人自己说的', verified: '核对过的', human_confirmed: '人确认的', external_receipt: '系统记下的' });
    const board = await sampleBoard();
    board.open('work_sample_hero');
    const html = render(board);
    expect(new Set(updates(html).map(row => row.source))).toEqual(new Set(Object.values(workSourceLabels)));
    expect(said(html)).not.toMatch(engineering);
  });

  it('marks every update read or not read, so the list shows at a glance what was really read, and counts the unread ones', async () => {
    const board = await sampleBoard();
    board.open('work_sample_hero');
    const html = render(board), rows = updates(html);
    expect(rows.length).toBeGreaterThan(4);
    // The words that say it are the ones there were; a mark stands before each.
    for (const row of rows) {
      expect(row.read, row.title).toMatch(/^(?:对方已读 \d|你已读 \d|已发出 · 未读$|未读$)/);
      expect([row.mark, row.unread], row.title).toEqual(/未读$/.test(row.read) ? ['○', true] : ['✓', false]);
    }
    expect(html).toMatch(/<span class="[^"]*readMark[^"]*" aria-hidden="true">✓<\/span><span>你已读 \d/);
    const unread = rows.filter(row => row.unread).length;
    expect(unread).toBeGreaterThan(0);
    expect(rows.length - unread).toBeGreaterThan(0);
    expect(said(html)).toContain(`过程 · ${rows.length} 条动态 · 2 轮执行 · ${unread} 条你还没读`);
    // With nothing unread the summary no longer carries the unread count.
    for (const row of board.data.events) row[row.actor.kind === 'human' ? 'beingReadAt' : 'readAt'] ??= NOW;
    expect(said(render(board))).not.toContain('条你还没读');
  });

  it('says a lost execution may still be changing things without the words 进程 and 副作用 (S4c 2.3)', () => {
    const item = { id: 'work_a', executions: [{ taskId: 'run_1', sideEffectsMayRemain: true }] } as unknown as WorkItemView;
    const lost = event(3, 'run_finished', { actor: { kind: 'system', id: 'codex' }, source: 'external_receipt', runId: 'run_1', title: '执行结束：失败',
      detail: '执行器失联超过 15 分钟。没能确认它起的进程都停了，可能还有副作用在跑。' });
    expect(workEventWords(lost, { ...none, items: [item] })).toEqual({ who: '系统', title: '执行结束：失败', detail: `执行器失联超过 15 分钟。${workMayStillRun}` });
    expect(workMayStillRun).not.toMatch(/进程|副作用/);
  });
});

describe('S7a 1.2 the line at the top counts the updates the reader has not read', () => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const update = (seq: number, fields: Partial<WorkEvent> = {}): WorkEvent => ({ seq, id: `event_${seq}`, type: 'note_added', at: NOW - (20 - seq) * 60_000, workId: 'work_sample_hero',
    actor: { kind: 'being', display: '阿青' }, source: 'verified', title: `第 ${seq} 条留言`, ...fields });

  /** A board whose reader comes back having seen the first three of these updates. */
  const returning = async (events: WorkEvent[]) => {
    localStorage.setItem('beings:work-seen:https://being.test/willow', '3');
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const url = new URL(String(input));
      if (url.pathname === '/api/subagent/tasks') return json({ endpoint: 'https://being.test/willow', tasks: [], items: [], projects: [], goals: [] });
      if (url.pathname === '/api/work/decisions') return json({ ok: true, data: [] });
      const since = Number(url.searchParams.get('since'));
      return json({ ok: true, data: { events: events.filter(row => row.seq > since), latest: 9, hasMore: false } });
    }));
    const work = new WorkModel();
    work.configure('https://being.test/willow');
    const board = new WorkBoardModel(work, () => NOW);
    await board.load();
    return board;
  };
  const events = () => [update(1), update(2), update(3),
    update(4), update(5, { actor: { kind: 'human', display: '你' }, source: 'human_confirmed' }), update(6, { readAt: NOW }),
    update(7, { type: 'run_started', actor: { kind: 'system', id: 'codex' }, source: 'external_receipt', requestedBy: { kind: 'human' } }),
    update(8, { type: 'run_started', actor: { kind: 'system', id: 'codex' }, source: 'external_receipt', requestedBy: { kind: 'being' } }), update(9, { workId: 'work_other' })];

  it('counts what someone else wrote and the reader has not read; not what the reader did, started or already read', async () => {
    const board = await returning(events());
    expect(board.catchUp?.events.map(row => row.seq)).toEqual([4, 8, 9]);
    expect(render(board)).toMatch(/aria-expanded="false"[^>]*>3 条新动态<\/button>/);
    board.toggleCatchUp();
    const banner = /<section[^>]*aria-label="新动态".*?<\/section>/s.exec(render(board))![0];
    expect(said(banner)).not.toMatch(/不在期间|补齐|离开/);
    expect(banner.match(/<li>/g)).toHaveLength(3);
    // Everything the service returned is on the board all the same; only the count leaves out what is not news.
    expect(board.data.events).toHaveLength(9);
  });

  it('stops counting an update once the reader has read it, and goes when none is left', async () => {
    const board = await returning(events());
    // Opening a task reads what others wrote on it: two of the three were on this one.
    await board.markRead('work_sample_hero');
    expect(board.catchUp?.events.map(row => row.seq)).toEqual([9]);
    board.toggleCatchUp();
    expect(render(board)).toMatch(/aria-expanded="true"[^>]*>1 条新动态<\/button>/);
    expect(/<section[^>]*aria-label="新动态".*?<\/section>/s.exec(render(board))![0].match(/<li>/g)).toHaveLength(1);
    await board.markRead('work_other');
    expect(board.catchUp).toBeUndefined();
    expect(render(board)).not.toContain('aria-label="新动态"');
  });

  it('says how many it read and how many it could not when reading breaks off', () => {
    const rows = [update(4), update(5)];
    expect(workCatchUpText({ events: rows, missing: 0 })).toBe('有 2 条新动态');
    expect(workCatchUpText({ events: rows, missing: 3 })).toBe('读到 2 条新动态，另 3 条没读到');
  });

  it('words the updates in the opened line the way 动态 words them', async () => {
    const board = await sampleBoard();
    board.toggleCatchUp();
    const banner = /<section[^>]*aria-label="新动态".*?<\/section>/s.exec(render(board))![0];
    expect(render(board)).toMatch(/aria-expanded="true"[^>]*>\d+ 条新动态<\/button>/);
    expect(said(banner)).not.toMatch(engineering);
    // The sample's stopped dispatch is written by the threshold; the reader is told the system said it.
    board.open('work_sample_publish');
    expect(updates(render(board)).map(row => row.title)).toContain('系统：开工前有一件事要你定');
  });
});

describe('S7a 1.3 a Being that puts a task back says whether it keeps it', () => {
  async function ownedByBeing(title: string) {
    const live = await liveBoard();
    const id = (await live.atTask('note', { title, checks: ['做出来能用'] })).item_id as string;
    expect(await live.atTask('dispatch', { item_id: id, executor: 'self', touches: [], touches_reason: '只在本机做' })).toMatchObject({ ok: true, label: '在做' });
    const read = async () => (await live.person(`items/${id}`)).body as WorkItemView;
    const inView = async (view: WorkBoardViewId) => { await live.board.load(); return workViewTasks(live.board.tasks, view, { state: 'open', owner: '', project: '', goal: '' }).map(row => row.item.id); };
    return { ...live, id, read, inView };
  }

  it('「我先停一下」: put back with no handoff, the task is still the Being\'s and 排队中', async () => {
    const { atTask, id, read, inView, board } = await ownedByBeing('整理上次活动的照片');
    expect(await atTask('end', { item_id: id, outcome: 'drop', reason: '先做急的，这件谁有空谁接' }))
      .toMatchObject({ ok: true, label: '排队中', nextActor: 'being', stateReason: '放回排队：先做急的，这件谁有空谁接', outcome: 'drop' });
    // The reason is not read for what it means: 「谁有空谁接」 in it changes nothing. Only the field does.
    expect(await read()).toMatchObject({ owner: { kind: 'being' }, uiState: 'queued', label: '排队中', nextActor: 'being' });
    expect(await inView('unclaimed')).toEqual([]);
    expect(await inView('all')).toEqual([id]);
    expect(board.data.events.filter(event => event.workId === id).map(event => event.type)).not.toContain('owner_changed');
    board.open(id);
    expect(updates(render(board)).at(-1)).toMatchObject({ title: 'Being：先不做了，放回去', detail: '先做急的，这件谁有空谁接' });
  });

  it('「交给别人」: put back with handoff:"any", nobody is responsible and the task is in 待认领', async () => {
    const { atTask, id, read, inView, board } = await ownedByBeing('核对报名表的导出');
    const reason = '我读不了后台的导出表，要有后台权限的人来接';
    expect(await atTask('end', { item_id: id, outcome: 'drop', handoff: 'any', reason }))
      .toMatchObject({ ok: true, label: '待认领', nextActor: 'nobody', stateReason: `交出来等人接：${reason}`, outcome: 'drop' });
    const item = await read();
    expect(item).toMatchObject({ owner: { kind: 'unclaimed', reason }, uiState: 'queued', label: '待认领', nextActor: 'nobody' });
    expect(item.ownerHistory?.map(owner => owner.kind).slice(-2)).toEqual(['being', 'unclaimed']);
    expect(await inView('unclaimed')).toEqual([id]);
    expect(await inView('mine')).toEqual([]);
    // The record: the turn ended, then the owner changed, both said by the Being. That it was given away is a field of the first, not a word in its title.
    expect(board.data.events.filter(event => event.workId === id).slice(-2).map(event => [event.type, event.actor.kind, event.title, event.detail, event.handoff])).toEqual([
      ['turn_ended', 'being', '先不做了，放回去', reason, 'any'],
      ['owner_changed', 'being', '放回待认领，等人来接', reason, undefined],
    ]);
    // On the page: the row of the home says how to take it, and the card in 全部 says the same and that nobody is responsible,
    // where a card says who is; 动态 says who put it back and why.
    const row = cards(show(board, 'unclaimed')).get('核对报名表的导出')!, card = cards(show(board, 'all')).get('核对报名表的导出')!;
    expect(card).toContain('aria-label="负责人：待认领。点开交接"');
    for (const html of [row, card]) expect(reasons(html)).toEqual([{ yours: false, text: `交出来等人接：${reason}。还没有人负责，打开它交给自己或别人` }]);
    board.open(id);
    // S7d 7: the two updates carry one reason, and 动态 lists them as one line, the second. The record above still has both.
    expect(updates(render(board)).slice(-2).map(row => [row.title, row.detail])).toEqual([['系统：执行结束：放下了，没做完', ''], ['Being：放回待认领，等人来接', reason]]);
    // The Being no longer has it: it cannot end it again.
    expect(await atTask('end', { item_id: id, outcome: 'drop', reason: '再放一次' })).toMatchObject({ ok: false });
  });

  it('takes handoff only as "any" and only with a put-back, and says the two ways apart when it refuses', async () => {
    const { atTask, id, read, being } = await ownedByBeing('写活动日程');
    const refused = { ok: false, error: { code: 'invalid_argument', message: 'handoff 只能是 "any"，并且只跟放回一起用：带上它是把这件任务交给别人接，任务进待认领；不带是自己先停一下，任务还归你。' } };
    expect(await atTask('end', { item_id: id, outcome: 'drop', handoff: 'someone', reason: '给别人' })).toMatchObject(refused);
    expect(await atTask('end', { item_id: id, outcome: 'drop', handoff: true, reason: '给别人' })).toMatchObject(refused);
    expect(await atTask('end', { item_id: id, outcome: 'waiting', at: Date.now() + 3_600_000, handoff: 'any', reason: '等一小时' })).toMatchObject(refused);
    expect(await read()).toMatchObject({ owner: { kind: 'being' }, label: '在做' });
    // The page's own route takes the same field.
    expect((await being(`items/${id}/end`, 'POST', { outcome: 'putback', handoff: 'any', reason: '这件要别人来' })).status).toBe(200);
    expect(await read()).toMatchObject({ owner: { kind: 'unclaimed' }, label: '待认领', nextActor: 'nobody' });
  });
});

describe('S7a 1.5 every task that is not over says why it is where it is', () => {
  const rows: [state: string, title: string, reason: string, yours: boolean][] = [
    ['等你', '把结算页的税费算法换成新规则', '有一条决定等你', true],
    ['等别人', '接入新的短信服务商', '等外部：短信服务商，正式签名还没批下来，测试签名发不到真实手机', false],
    ['排队中', '写三月版本的发布说明', '你负责，还没有开始', true],
    ['在做', '给导出功能补上 CSV 格式', '执行器正在做', false],
    ['等你检查', '官网首页首屏改版', '第 2 版成果还有 2 条检查没看', true],
  ];
  it.each(rows)('%s: 「%s」 carries one sentence from the task service in 全部', async (state, title, reason, yours) => {
    const board = await sampleBoard();
    const card = cards(show(board, 'all')).get(title)!;
    expect(said(card)).toMatch(new RegExp(`^${state}${title}`));
    expect(reasons(card)).toEqual([{ yours, text: reason }]);
    // The sentence is the task service's own, not one made up for the card.
    const task = board.tasks.find(row => row.item.title === title)!;
    expect(task).toMatchObject({ label: state, why: reason });
  });

  it('prints no empty reason line in any view, and none at all for a task that is over', async () => {
    const board = await sampleBoard();
    for (const view of ['mine', 'doing', 'unclaimed', 'all'] as const) {
      const html = show(board, view), list = cards(html);
      expect(list.size, view).toBeGreaterThan(0);
      for (const [title, card] of list) {
        expect(reasons(card).map(row => row.text.length > 3), `${view} · ${title}`).toEqual([true]);
        // It takes the colour of the reader's own move only when the move is theirs.
        expect(reasons(card)[0].yours, `${view} · ${title}`).toBe(board.tasks.find(row => row.item.title === title)!.nextActor === 'you');
      }
      expect(html, view).not.toMatch(/<(p|span) class="[^"]*(?:why|rowWhy)[^"]*"[^>]*><\/\1>/);
    }
    for (const state of ['done', 'cancelled'] as const) {
      const list = cards(show(board, 'all', state));
      expect(list.size, state).toBeGreaterThan(0);
      for (const [title, card] of list) {
        expect(board.tasks.find(row => row.item.title === title)!.why, title).toBe('');
        // What is left under a finished card says who closed it, when a Being did; it is never a reason to move.
        expect(reasons(card).every(row => !row.yours && /判定做完/.test(row.text)), title).toBe(true);
      }
    }
  });

  it('1.6: once the reader has chosen, the line under the title says what the task waits for now', async () => {
    const board = await sampleBoard();
    board.open('work_sample_tax');
    const head = (html: string) => /<header class="[^"]*detailHead[^"]*"[^>]*>.*?<\/header>/s.exec(html)![0];
    expect(reasons(head(render(board)))).toEqual([{ yours: true, text: '有一条决定等你' }]);
    await board.decide(board.data.decisions.find(row => row.workId === 'work_sample_tax')!, 'a');
    const task = board.tasks.find(row => row.item.id === 'work_sample_tax')!;
    expect(task.why.length).toBeGreaterThan(3);
    expect(task.why).not.toBe('有一条决定等你');
    expect(reasons(head(render(board)))).toEqual([{ yours: task.nextActor === 'you', text: task.why }]);
  });
});

describe('S7a 1.7 and 1.10 the decision card', () => {
  const decision: WorkDecision = { id: 'decision_a', workId: 'work_a', question: '「给报名的人发确认邮件」要开工，会碰到「会被外面看到的」这种事。要做的是：给报名的人发确认邮件。可以吗？',
    options: [{ id: 'once', label: '这次可以', consequence: '只放行这一次。' }, { id: 'no', label: '不行', consequence: '这次不开工。' }, { id: 'always', label: '这一类以后你自己定', consequence: '记成一条规则。' }],
    status: 'open', createdAt: NOW, createdBy: '门槛', threshold: { itemId: 'work_a', touches: ['outward'], dispatch: { by: 'being' } } };
  const card = (props: Partial<Parameters<typeof WorkDecisionCard>[0]>) => renderToStaticMarkup(createElement(WorkDecisionCard, { decision, busy: false, onDecide() {}, onDefer() {}, ...props }));

  it('1.7: puts the question on one line and what was chosen on the next, the name of the choice whole', () => {
    const html = card({ decision: { ...decision, status: 'decided', choice: 'always', decidedBy: '你', decidedAt: NOW }, told: { at: NOW, retrying: false } });
    expect(html).toMatch(new RegExp(`^<div class="[^"]*decisionLine[^"]*"[^>]*><div class="[^"]*decisionSaid[^"]*"><p><strong>已定</strong>：${decision.question.replace(/[?？]/g, '.')}</p>`
      + '<p class="[^"]*decisionAnswer[^"]*"><button[^>]*data-chosen="true"[^>]*>.*?这一类以后你自己定</button><span[^>]*>你 · [^<]*</span> · <span[^>]*role="status">已告诉 Being · [^<]*</span></p></div><button type="button"[^>]*>怎么改主意</button></div>$'));
    // A withdrawn card has the same two lines: the question, then why it is gone.
    expect(card({ decision: { ...decision, status: 'withdrawn', withdrawnBy: 'started' }, startedWith: '再执行一轮' }))
      .toMatch(new RegExp(`<p><strong>已作废</strong>：[^<]*</p><p class="[^"]*meta[^"]*">你自己点了「再执行一轮」，这个问题不用再答</p></div></div>$`));
  });

  it('1.10: says beside 「先不决定」 what pressing it does, as beside the other three', () => {
    const html = card({});
    const beside = [...html.matchAll(/<li[^>]*><button[^>]*>([^<]*)(?:<span[^>]*>建议<\/span>)?<\/button><span[^>]*>([^<]*)/g)].map(match => [match[1], match[2]]);
    expect(beside).toEqual(decision.options.map(option => [option.label, option.consequence]));
    expect(html).toContain('>先不决定</button><span>现在不选。要写一句为什么、定一个再看的时间；到那之前这件事停在这里，不会接着做。</span>');
    // Once the form that takes the reason and the time is open, the sentence has done its work.
    expect(card({ initialMode: 'defer' })).not.toContain('现在不选。');
    // A question the Being asked has the same sentence.
    expect(card({ decision: { ...decision, threshold: undefined, options: [{ id: 'a', label: '江边那家', consequence: '贵两千' }, { id: 'b', label: '园区里那家', consequence: '便宜' }] } })).toContain('先不决定</button><span>现在不选。');
  });

  it('keeps the clock from sitting against 已告诉', () => {
    const html = card({ decision: { ...decision, status: 'decided', choice: 'always', decidedBy: '你', decidedAt: NOW }, told: { at: NOW, retrying: false } });
    const text = said(html);
    expect(text).toContain(' · 已告诉 Being · ');
    expect(text).not.toMatch(/\d已告诉/);
  });
});

describe('S7a 1.8 an executor\'s error the reader can act on is said in their words, and kept word for word under 「详细」', () => {
  const login = '执行器没有登录，需要你先登录一次';
  /** What the task service says of the failure in a field, when the executor's own record of the run said it is not signed in (S7d 4). */
  const notSignedIn: WorkFailure = { kind: 'not_signed_in' };
  it('knows that an executor is not signed in from the mark of the task service, and reads nothing for it out of what the executor said (S7c 1, S7d 4)', () => {
    // S7d 4 took the last rule out that read an executor's words: 401, unauthorized and missing bearer are the executor's own words now, like any other.
    for (const error of ['unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses',
      'HTTP 401', 'Unauthorized', 'missing bearer token',
      // S7c 1 took the rule of S7b 1.4 out: no code and no 「timed out」 in an executor's words says that the executor could not be reached.
      'getaddrinfo ENOTFOUND api.openai.com', 'connect ECONNREFUSED 127.0.0.1:8443', 'request timeout after 30000ms', 'Timeout',
      '连不上数据库：connect ETIMEDOUT 10.0.3.12:5432', '导出目录读不出来：EACCES exports/', 'exit code 4010']) {
      const words = workErrorWords(error);
      expect(workFailureWords(error), error).toEqual({ plain: words.said, next: words.next, said: error });
      expect(words.said, error).not.toMatch(/连不上执行器/);
      expect(workFailureWords(error, notSignedIn), error).toEqual({ plain: login, said: error });
    }
    expect(workFailureWords('')).toEqual({});
  });

  const failed = (error: string, failure?: WorkFailure) => {
    const item = { id: 'work_a', title: '写一个 hello.txt', runIds: ['run_1'], updatedAt: NOW, createdAt: NOW, owner: { kind: 'human', since: NOW }, criteria: [],
      uiState: 'waiting_you', label: '等你', nextActor: 'you', stateReason: `上一轮失败：${error}`, ...(failure ? { failure } : {}) } as unknown as WorkItemView;
    return workTaskView({ items: [item], runs: [], events: [], decisions: [], verdicts: [], goals: [], projects: [], people: [] }, item);
  };
  const drawn = (error: string, failure?: WorkFailure) => renderToStaticMarkup(createElement(WorkTaskCard, { task: failed(error, failure), now: NOW, onOpen() {}, onOwner() {}, onClaim() {}, onNote() {} }));

  it('reads the error out of the task service\'s sentence, whether or not the executor\'s own record of the run has it', () => {
    const raw = 'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses, cf-ray: a6219c51fa25ab65-SIN';
    expect(failed(raw, notSignedIn)).toMatchObject({ why: '上一轮失败：', said: raw, plain: login });
    // S7d 4: without the mark the same words are the executor's, and the line quotes their first sentence.
    expect(failed(raw)).toMatchObject({ why: '上一轮失败：', said: raw, plain: '执行时出错了', next: '展开下面的原文看具体是什么' });
    expect(failed('执行器没有给出错误信息')).toMatchObject({ why: '上一轮失败：执行器没有给出错误信息' });
    expect(failed('执行器没有给出错误信息')).not.toHaveProperty('said');
    expect(failed('执行器没有给出错误信息')).not.toHaveProperty('plain');
  });

  it('shows the sentence, and folds the original under 「详细」 without a letter changed', () => {
    const raw = 'unexpected status 401 Unauthorized: Missing bearer or basic authentication in header, url: https://api.openai.com/v1/responses, cf-ray: a6219c51fa25ab65-SIN';
    expect(drawn(raw, notSignedIn)).toMatch(new RegExp('<p class="[^"]*why[^"]*" data-yours="true">上一轮失败：执行器没有登录，需要你先登录一次</p>'
      + `<details class="[^"]*"><summary>详细</summary><q class="[^"]*">${raw.replace(/[.?]/g, '\\$&')}</q></details>`));
    // S7c 1: a code of the network in what the executor said is the executor's own report. It is quoted, and nothing of ours is said over it.
    // S7d 3: it is one sentence, the line already says all of it, and nothing is folded under it.
    expect(drawn('connect ECONNREFUSED 127.0.0.1:8443')).toMatch(/上一轮失败：执行器没在运行<\/p><details[^>]*><summary>详细<\/summary><q[^>]*>connect ECONNREFUSED 127\.0\.0\.1:8443<\/q><\/details>/);
    expect(drawn('connect ECONNREFUSED 127.0.0.1:8443')).not.toContain('连不上执行器');
    // Not open until asked for: a closed <details> shows its summary only.
    expect(drawn(raw, notSignedIn)).not.toMatch(/<details[^>]*\sopen/);
  });

  it('leaves an error it has no sentence for as the executor said it: its first sentence on the line as a quotation, the whole of it folded when it says more (S7c 1, S7d 3)', () => {
    const html = drawn('导出目录读不出来：EACCES exports/');
    expect(html).toMatch(/<p class="[^"]*why[^"]*" data-yours="true">上一轮失败：没有权限<\/p><details class="[^"]*"><summary>详细<\/summary><q class="[^"]*">导出目录读不出来：EACCES exports\/<\/q><\/details>/);
    const long = '导出目录读不出来。原因是 EACCES exports/，请检查目录权限\n  at export (file.js:10)';
    expect(drawn(long)).toMatch(/上一轮失败：没有权限<\/p><details class="[^"]*"><summary>详细<\/summary><q class="[^"]*">导出目录读不出来。原因是 EACCES exports\/，请检查目录权限\n  at export \(file\.js:10\)<\/q><\/details>/);
  });

  it('does the same in 动态 for the update that ended the run, and leaves what a finished run said alone', () => {
    const ended = (fields: Partial<WorkEvent>): WorkEvent => ({ seq: 1, id: 'event_1', type: 'run_finished', at: NOW, workId: 'work_a', actor: { kind: 'system', id: 'codex' }, source: 'external_receipt', title: '执行结束：失败', ...fields });
    const none = { events: [], decisions: [], items: [] };
    expect(workEventWords(ended({ detail: 'HTTP 401 Unauthorized', failure: notSignedIn }), none))
      .toEqual({ who: '系统', title: '执行结束：失败', detail: '执行器没有登录，需要你先登录一次', said: 'HTTP 401 Unauthorized' });
    // S7d 4: the same words without the mark are what the executor said, and are shown as that.
    expect(workEventWords(ended({ detail: 'HTTP 401 Unauthorized' }), none)).toEqual({ who: '系统', title: '执行结束：失败', detail: '执行时出错了。展开下面的原文看具体是什么', said: 'HTTP 401 Unauthorized' });
    // SPEC-UX4 7: a code of the network is said as what it comes to, and the executor's words are kept whole under it.
    expect(workEventWords(ended({ detail: 'connect ECONNREFUSED 127.0.0.1:8443' }), none)).toEqual({
      who: '系统', title: '执行结束：失败', detail: '执行器没在运行。在 Portal 里确认执行器已启动，再点「再执行一轮」', said: 'connect ECONNREFUSED 127.0.0.1:8443',
    });
    expect(workEventWords(ended({ detail: '导出目录读不出来：EACCES exports/' }), none)).toEqual({
      who: '系统', title: '执行结束：失败', detail: '没有权限。去系统设置给 Portal 授权', said: '导出目录读不出来：EACCES exports/',
    });
    // A run that finished its work reports what it did. A report that mentions a timeout it fixed is not an error.
    expect(workEventWords(ended({ source: 'self_report', title: '执行结束：完成', detail: '把请求的 timeout 从 5 秒改成了 30 秒' }), none).detail).toBe('把请求的 timeout 从 5 秒改成了 30 秒');
  });
});

describe('S7a 1.9 where to work is said once, and is not left in the title', () => {
  const data = { people: [{ kind: 'executor' as const, id: 'codex', display: 'Codex' }], projects: [] };
  const draft = (sentence: string) => { const { title, workdir, criteria } = workDraftFromSentence(sentence, data); return { title, workdir, criteria }; };

  it('takes an aside in brackets that only names the kind of directory out of the title, and keeps what it says', () => {
    expect(draft('让 Codex 写一个 hello.txt（单独开一个空目录做），做到 hello.txt 里只有 hello 这一个词'))
      .toEqual({ title: '写一个 hello.txt', workdir: 'isolated', criteria: ['hello.txt 里只有 hello 这一个词'] });
    expect(draft('让 Codex 清点导出目录(在隔离目录里做)，做到列出每个文件的大小')).toMatchObject({ title: '清点导出目录', workdir: 'isolated' });
    expect(draft('让 Codex 写一份周报（不需要目录），做到列出三件事')).toMatchObject({ title: '写一份周报', workdir: 'none' });
    expect(draft('让 Codex 写一份周报，不需要目录，做到列出三件事')).toMatchObject({ title: '写一份周报', workdir: 'none' });
  });

  it('leaves alone a bracket that says something else, and a title that needs the word to make sense', () => {
    expect(draft('让 Codex 写一份周报（第三版），做到列出三件事').title).toBe('写一份周报（第三版）');
    expect(draft('让 Codex 在单独目录里清点导出文件，做到列出每个文件的大小')).toMatchObject({ title: '在单独目录里清点导出文件', workdir: 'isolated' });
    expect(draft('让 Codex 把空目录都删掉，做到 tmp 下没有空目录')).toMatchObject({ title: '把空目录都删掉' });
  });
});

// SPEC-UX2 §2 took the menu away, and the number beside 全部 with it. What 1.11 asked for stands: the number over a list
// is the number of its rows, and 全部 says how many tasks there are in all when its filters leave some out.
describe('S7a 1.11 the number of all tasks and the number over the list', () => {
  const counts = (html: string, board: WorkBoardModel) => ({
    left: board.tasks.length,
    title: said(/<h2 class="[^"]*listTitle[^"]*">(.*?)<\/h2>/s.exec(html)![1]),
    rows: cards(html).size,
  });

  it('says both when the filters leave some out, and one when they do not', async () => {
    const board = await sampleBoard();
    // 全部 opens on the tasks that are not over: the list is shorter than the number of all tasks, and says so.
    const open = counts(show(board, 'all'), board);
    expect(open.left).toBe(board.tasks.length);
    expect(open.rows).toBeLessThan(open.left);
    expect(open.title).toBe(`全部筛选后 ${open.rows} 个，共 ${open.left} 个`);
    const done = counts(show(board, 'all', 'done'), board);
    expect(done.title).toBe(`全部筛选后 ${done.rows} 个，共 ${done.left} 个`);
    // The groups of the home count what they list, so one number is all there is to say: a row for each task of 等你,
    // and in 正在做 a row for each task that is not below another one of the group.
    board.show('home');
    const home = render(board);
    for (const group of ['waiting', 'doing'] as const) {
      const html = workGroup(home, group), rows = workRows(html).length;
      expect(rows, group).toBeGreaterThan(0);
      expect(said(/<h2[^>]*>(.*?)<\/h2>/s.exec(html)![1]), group).toMatch(new RegExp(`^[^0-9]+${rows} 件$`));
    }
  });

  it('says one number when every task is in the list', async () => {
    const { board, atTask } = await liveBoard();
    for (const title of ['做报名页', '订会场']) await atTask('note', { title, checks: ['做出来能用'] });
    await board.load();
    expect(counts(show(board, 'all'), board)).toEqual({ left: 2, title: '全部2 个', rows: 2 });
  });
});
