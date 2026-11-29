import { describe, expect, it } from 'vitest';
import { heldItem, turnGate } from '../desktop/main/portal/work-gate';
import { autoRun, isReady, nextItem, schedule } from '../desktop/main/portal/work-next';
import { workSettings } from '../desktop/main/portal/work-settings';
import type { WorkEvent, WorkItem, WorkItemState } from '../desktop/shared/work';
import { scheduleMessageCap } from '../desktop/shared/work-schedule-message';

// S3 1.2 to 1.6, as pure functions: whether an item can start, which one is next, how far the Being has run on its own,
// and which item is in its hands. Nothing here touches a store, a clock or a chat; tests/work-schedule.test.ts wires them.

type Item = WorkItem & WorkItemState;
const being = {};
const hour = 3_600_000;

/** An item the Being can start on: 排队中, its own, with one check, blocked by nothing, no run out, no child. */
const item = (name: string, fields: Partial<Item> = {}): Item => ({
  id: `work_${name}`, title: name, description: '', projectId: '', executor: '', priority: 'none', labels: [], dueDate: '', parentId: '', blockedBy: [],
  createdAt: 1, updatedAt: 1, runIds: [], artifacts: [], notes: [], owner: { kind: 'being', since: 1 }, criteria: [{ id: 'crit', text: '做出来能用', addedAt: 1, addedBy: 'human' }],
  uiState: 'queued', label: '排队中', nextActor: 'being', stateReason: 'Being 负责，还没有开始', ...fields });
const done = { closed: { outcome: 'done', at: 2, by: { kind: 'being' } }, uiState: 'done', label: '已做完' } as const;
const cancelled = { closed: { outcome: 'cancelled', at: 2, by: { kind: 'human' } }, uiState: 'cancelled', label: '已取消' } as const;

/** Events in the order given, seq and time counting up from 1. `at` in the fields overrides the time. */
function stream(...rows: (Partial<WorkEvent> & Pick<WorkEvent, 'type'>)[]): WorkEvent[] {
  return rows.map((row, index) => ({ seq: index + 1, id: `event_${index + 1}`, at: index + 1, actor: { kind: 'being' }, source: 'self_report', title: row.type, ...row }));
}
const person = { kind: 'human' } as const, system = { kind: 'system' } as const;
const wake = { class: 'needs_you' } as const;
const claimed = (name: string) => ({ type: 'owner_changed', workId: `work_${name}`, owner: { kind: 'being' } }) as const;
const ended = (name: string, outcome: NonNullable<WorkEvent['outcome']> = 'done') => ({ type: 'turn_ended', workId: `work_${name}`, outcome }) as const;
const handed = (name: string, at?: number) => ({ type: 'schedule_next', workId: `work_${name}`, actor: system, rule: 5, ...(at === undefined ? {} : { at }) }) as const;

describe('1.2 isReady', () => {
  const ready = (subject: Item, others: Item[] = [], who: { townId?: string } = being) => isReady(subject, { items: [subject, ...others], being: who });

  it('is true for an item that is queued, the Being\'s, with a check, blocked by nothing, with no run out and no child', () => {
    expect(ready(item('a'))).toBe(true);
  });

  it('1. is false for an item that is not 排队中', () => {
    for (const uiState of ['doing', 'waiting_you', 'waiting_others', 'waiting_check', 'done', 'cancelled'] as const) expect(ready(item('a', { uiState }))).toBe(false);
  });

  it('2. is false for an item someone else owns, and for one nobody owns unless the Being is its executor', () => {
    expect(ready(item('a', { owner: { kind: 'human', since: 1 } }))).toBe(false);
    expect(ready(item('a', { owner: { kind: 'executor', id: 'codex', since: 1 } }))).toBe(false);
    expect(ready(item('a', { owner: { kind: 'being', id: 't_other', since: 1 } }), [], { townId: 't_judy' })).toBe(false);
    expect(ready(item('a', { owner: undefined }))).toBe(false);
    expect(ready(item('a', { owner: { kind: 'unclaimed', since: 1 }, executor: 'codex' }), [], { townId: 't_judy' })).toBe(false);
    // Nobody owns it and the Being is the one to carry it out.
    expect(ready(item('a', { owner: undefined, executor: 't_judy' }), [], { townId: 't_judy' })).toBe(true);
    expect(ready(item('a', { owner: { kind: 'unclaimed', since: 1 }, executor: 't_judy' }), [], { townId: 't_judy' })).toBe(true);
  });

  it('3. is false for an item with no check', () => {
    expect(ready(item('a', { criteria: [] }))).toBe(false);
    expect(ready(item('a', { criteria: undefined }))).toBe(false);
  });

  it('4. is false while an item it is blocked by is not done', () => {
    const blocked = item('a', { blockedBy: ['work_b', 'work_c'] });
    expect(ready(blocked, [item('b', done), item('c')])).toBe(false);
    expect(ready(blocked, [item('b', done), item('c', { uiState: 'waiting_check' })])).toBe(false);
    // A cancelled item was not done.
    expect(ready(blocked, [item('b', done), item('c', cancelled)])).toBe(false);
    expect(ready(blocked, [item('b', done), item('c', done)])).toBe(true);
  });

  it('5. is false while a run of the item is out', () => {
    expect(ready(item('a', { activeRun: { taskId: 'sub_1' } }))).toBe(false);
  });

  it('6. is false for a parent until every child is done or cancelled', () => {
    const parent = item('a');
    expect(ready(parent, [item('b', { parentId: 'work_a', ...done }), item('c', { parentId: 'work_a' })])).toBe(false);
    expect(ready(parent, [item('b', { parentId: 'work_a', ...done }), item('c', { parentId: 'work_a', ...cancelled })])).toBe(true);
    // Another item's child holds nothing up.
    expect(ready(parent, [item('b', { parentId: 'work_z' })])).toBe(true);
  });
});

describe('1.3 nextItem, the order of D6', () => {
  const next = (items: Item[], events: WorkEvent[] = []) => {
    const picked = nextItem(items, { events, being });
    return picked && [picked.item.title, picked.rule];
  };

  it('gives nothing when no item is ready, and the only ready one with no line of the order', () => {
    expect(next([])).toBeUndefined();
    expect(next([item('a', { uiState: 'doing' }), item('b', { criteria: [] })])).toBeUndefined();
    expect(next([item('a', { uiState: 'doing' }), item('b')])).toEqual(['b', 0]);
  });

  it('1. puts an item someone is waiting on first, whatever the priority: a decision answered, a check returned, a delivery to judge', () => {
    const items = [item('urgent', { priority: 'urgent' }), item('waited')];
    expect(next(items)).toEqual(['urgent', 2]);
    for (const event of [
      { type: 'decision_made', actor: person, wake },
      { type: 'verdict_recorded', actor: person, result: 'return', wake },
      { type: 'delivery_ready', actor: system, wake: { class: 'delivery_ready' } },
    ] as const) {
      expect(next(items, stream({ ...event, workId: 'work_waited' }))).toEqual(['waited', 1]);
      // Once the Being has acted on the item, nobody is waiting on it any more.
      expect(next(items, stream({ ...event, workId: 'work_waited' }, { type: 'note_added', workId: 'work_waited' }))).toEqual(['urgent', 2]);
      // What the Being did on another item, or what anyone else did on this one, changes nothing.
      expect(next(items, stream({ ...event, workId: 'work_waited' }, { type: 'note_added', workId: 'work_urgent' }, { type: 'note_added', workId: 'work_waited', actor: person }))).toEqual(['waited', 1]);
    }
    // An event that does not wake the Being is nobody waiting.
    expect(next(items, stream({ type: 'verdict_recorded', actor: person, result: 'pass', workId: 'work_waited' }))).toEqual(['urgent', 2]);
  });

  it('2. then the higher priority: urgent, high, medium, low, none', () => {
    const levels = ['none', 'low', 'medium', 'high', 'urgent'] as const;
    for (let high = 1; high < levels.length; high++) {
      // The lower one was created earlier and is due earlier: priority still decides.
      expect(next([item('lower', { priority: levels[high - 1], createdAt: 1, dueDate: '2026-12-01' }), item('higher', { priority: levels[high], createdAt: 9 })])).toEqual(['higher', 2]);
    }
  });

  it('4. then the one with a due date before the one without, and the earlier date first', () => {
    expect(next([item('none', { createdAt: 1 }), item('dated', { dueDate: '2027-01-15', createdAt: 9 })])).toEqual(['dated', 4]);
    expect(next([item('later', { dueDate: '2026-12-10', createdAt: 1 }), item('sooner', { dueDate: '2026-12-05', createdAt: 9 })])).toEqual(['sooner', 4]);
    expect(next([item('next-year', { dueDate: '2027-01-02', createdAt: 1 }), item('this-year', { dueDate: '2026-12-31', createdAt: 9 })])).toEqual(['this-year', 4]);
  });

  it('5. then the one created first', () => {
    expect(next([item('b', { createdAt: 7 }), item('a', { createdAt: 3 }), item('c', { createdAt: 5 })])).toEqual(['a', 5]);
    expect(next([item('b', { createdAt: 7, dueDate: '2026-12-05' }), item('a', { createdAt: 3, dueDate: '2026-12-05' })])).toEqual(['a', 5]);
  });

  it('6. and on a tie the ID that sorts first, in whatever order the items come', () => {
    const tied = [item('m'), item('c'), item('x'), item('k')];
    for (const order of [tied, [...tied].reverse(), [tied[2], tied[0], tied[3], tied[1]], [tied[1], tied[3], tied[0], tied[2]]]) expect(next(order)).toEqual(['c', 6]);
    // The same tie with someone waiting on both, the same priority and the same date.
    const same = { priority: 'high', dueDate: '2026-12-05' } as const;
    const waited = stream({ type: 'decision_made', actor: person, wake, workId: 'work_b' }, { type: 'decision_made', actor: person, wake, workId: 'work_a' });
    expect(next([item('b', same), item('a', same)], waited)).toEqual(['a', 6]);
  });

  it('applies the lines in order: each one decides only between items the lines above it left equal', () => {
    const items = [item('first-come', { createdAt: 1 }), item('dated', { createdAt: 5, dueDate: '2026-12-05' }), item('high', { createdAt: 6, priority: 'high' }), item('waited', { createdAt: 7 })];
    const waited = stream({ type: 'decision_made', actor: person, wake, workId: 'work_waited' });
    const order: (string | number)[][] = [];
    for (let left = items; left.length; left = left.filter(row => row.title !== order.at(-1)![0])) order.push(next(left, waited)!);
    expect(order).toEqual([['waited', 1], ['high', 2], ['dated', 4], ['first-come', 0]]);
  });

  it('leaves out the item it is told not to pick', () => {
    expect(nextItem([item('a'), item('b')], { events: [], being, except: 'work_a' })).toMatchObject({ item: { title: 'b' }, rule: 0 });
  });
});

describe('1.4 autoRun, the two counts, read from the events', () => {
  const settings = { autoRunLimit: workSettings.autoRunLimit.initial, autoRunHours: workSettings.autoRunHours.initial };
  const dones = (count: number, from = 0) => Array.from({ length: count }, (_, index) => ended(`done${from + index}`));
  const plan = (events: WorkEvent[], now = 0, capped = false) => schedule({ items: [item('next'), item('done9', { ...done, title: '第十件' })], events, being, settings, now, capped });
  const handedNext = { next: expect.objectContaining({ title: 'next' }), rule: 0 };

  it('has the defaults of the settings table: 10 items, 8 hours', () => {
    expect(settings).toEqual({ autoRunLimit: 10, autoRunHours: 8 });
  });

  it('A. counts the items the Being ended as done since a person last looked: the 10th is still followed by a next one, the 11th is not handed over', () => {
    expect(autoRun(stream(...dones(9)), 0)).toMatchObject({ done: 9, lastDone: 'work_done8' });
    expect(plan(stream(...dones(9)))).toEqual(handedNext);
    expect(autoRun(stream(...dones(10)), 0)).toMatchObject({ done: 10, lastDone: 'work_done9' });
    expect(plan(stream(...dones(10)))).toEqual({ stop: '自己跑到上限了：连续 10 件没人验收。最后做完的是『第十件』。接着做还是先看看？' });
    // Only a done counts, and only the Being's own.
    expect(autoRun(stream(ended('a', 'putback'), ended('b', 'waiting'), ended('c', 'ask'), { ...ended('d'), actor: system }), 0).done).toBe(0);
  });

  it('A. starts again at a verdict by a person in between', () => {
    for (const result of ['pass', 'return', 'not_run', 'undeterminable'] as const) {
      const events = stream(...dones(6), { type: 'verdict_recorded', actor: person, result, workId: 'work_done5' }, ...dones(6, 6));
      expect(autoRun(events, 0).done).toBe(6);
      expect(plan(events)).toEqual(handedNext);
    }
  });

  it('A. starts again at each of the other signs that a person looked', () => {
    for (const looked of [
      { type: 'decision_made', actor: person }, { type: 'work_completed', actor: person, workId: 'work_done5' },
      { type: 'work_reopened', actor: person, workId: 'work_done5' }, { type: 'person_spoke', actor: person },
    ] as const) expect(autoRun(stream(...dones(10), looked, ...dones(3)), 0)).toMatchObject({ done: 3, lastDone: 'work_done2' });
  });

  it('A. does not start again when a person only looked at it, or when the Being did the same things itself', () => {
    const opened = stream(...dones(10)).map(event => ({ ...event, readAt: 99 }));
    expect(autoRun(opened, 0).done).toBe(10);
    expect(plan(opened)).toMatchObject({ stop: expect.stringContaining('连续 10 件没人验收') });
    for (const event of [
      { type: 'verdict_recorded', result: 'pass' }, { type: 'decision_made' }, { type: 'work_completed' }, { type: 'work_reopened' },
      // A person who puts a check back to not judged has not judged it; a note, an edit and a new task are not a verdict either.
      { type: 'verdict_recorded', actor: person, result: 'pending' }, { type: 'note_added', actor: person }, { type: 'work_updated', actor: person },
      { type: 'work_created', actor: person }, { type: 'settings_changed', actor: person }, { type: 'decision_opened', actor: system }, { type: 'budget_stop', actor: system },
    ] as const) expect(autoRun(stream(...dones(10), event), 0).done).toBe(10);
  });

  it('B. measures from the first time the scheduler handed an item over: at 8 hours nothing more is handed over, at 7 hours 59 minutes it still is', () => {
    const start = 1_800_000_000_000;
    const events = stream(ended('a'), handed('b', start), ended('b'), handed('c', start + 3 * hour));
    expect(autoRun(events, start + 2 * hour)).toMatchObject({ done: 2, running: true, hours: 2 });
    expect(plan(events, start + 8 * hour - 60_000)).toEqual(handedNext);
    expect(plan(events, start + 8 * hour)).toEqual({ stop: '自己跑到上限了：已经自己跑了 8 小时。接着做还是先看看？' });
    expect(plan(events, start + 9.26 * hour)).toMatchObject({ stop: expect.stringContaining('已经自己跑了 9.2 小时') });
    // Before the scheduler handed anything over, no time has run, however long ago the Being ended something.
    expect(autoRun(stream(ended('a')), start + 100 * hour)).toMatchObject({ running: false, hours: 0 });
  });

  it('B. starts again when a person looked: the hours count from the next item the scheduler hands over', () => {
    const start = 1_800_000_000_000;
    const events = stream(handed('a', start), ended('a'), { type: 'person_spoke', actor: person, at: start + 7 * hour }, ended('b'));
    expect(autoRun(events, start + 20 * hour)).toMatchObject({ done: 1, running: false, hours: 0 });
    expect(plan(events, start + 20 * hour)).toEqual(handedNext);
    const again = stream(handed('a', start), ended('a'), { type: 'person_spoke', actor: person, at: start + 7 * hour }, handed('b', start + 7 * hour), ended('b'));
    expect(plan(again, start + 15 * hour - 1)).toEqual(handedNext);
    expect(plan(again, start + 15 * hour)).toMatchObject({ stop: expect.stringContaining('已经自己跑了 8 小时') });
  });

  it('stops the same way when the chat has had its scheduleMessageCap messages, whatever the counts say', () => {
    expect(scheduleMessageCap(10)).toBe(11);
    expect(scheduleMessageCap(3)).toBe(4);
    expect(plan(stream(ended('a')), 0, true)).toEqual({ stop: '自己跑到上限了：排程已经连着递了 11 件，中间没有人说话。接着做还是先看看？' });
  });

  it('does nothing when no item is ready, even past a limit, and nothing while an item is in the Being\'s hands', () => {
    expect(schedule({ items: [item('a', done)], events: stream(...dones(10)), being, settings, now: 0, capped: true })).toBeUndefined();
    expect(schedule({ items: [item('held'), item('next')], events: stream(claimed('held')), being, settings, now: 0, capped: false })).toBeUndefined();
  });

  it('does not hand straight back the item the Being just put back, and hands it over again after another account', () => {
    const items = [item('a', { priority: 'urgent' }), item('b')];
    const run = (events: WorkEvent[]) => schedule({ items, events, being, settings, now: 0, capped: false });
    expect(run(stream(claimed('a'), ended('a', 'putback')))).toMatchObject({ next: { title: 'b' }, rule: 0 });
    expect(run(stream(claimed('a'), ended('a', 'putback'), handed('b'), ended('b', 'putback')))).toMatchObject({ next: { title: 'a' }, rule: 0 });
    expect(schedule({ items: [items[0]], events: stream(claimed('a'), ended('a', 'putback')), being, settings, now: 0, capped: false })).toBeUndefined();
  });
});

describe('1.6 heldItem: an item the scheduler handed over, and an item an event woke the Being for', () => {
  const held = (items: Item[], events: WorkEvent[]) => heldItem({ items, events, being }).held?.item.title;
  const answered = (name: string) => ({ type: 'decision_made', workId: `work_${name}`, actor: person, wake }) as const;

  it('takes the item of a schedule_next into the Being\'s hands, until it is accounted for', () => {
    const items = [item('a'), item('b')];
    expect(held(items, stream(handed('a')))).toBe('a');
    expect(held(items, stream(handed('a'), ended('a', 'putback')))).toBeUndefined();
    // Handed over again after that account, it is in hand again.
    expect(held(items, stream(handed('a'), ended('a', 'putback'), handed('b'), ended('b'), handed('a')))).toBe('a');
    // A closed one is nobody's, and neither is one another owner took.
    expect(held([item('a', done)], stream(handed('a')))).toBeUndefined();
    expect(held([item('a', { owner: { kind: 'human', since: 2 } })], stream(handed('a')))).toBeUndefined();
  });

  it('takes the item of a wake-up into empty hands: the Being owns it, it is open, and the Being has not accounted for it since', () => {
    const items = [item('a')];
    expect(held(items, stream(claimed('a'), ended('a', 'ask'), answered('a')))).toBe('a');
    expect(held(items, stream(claimed('a'), ended('a', 'ask'), answered('a'), ended('a', 'putback')))).toBeUndefined();
    // Not the Being's, or closed: not in its hands.
    expect(held([item('a', { owner: { kind: 'human', since: 1 } })], stream(answered('a')))).toBeUndefined();
    expect(held([item('a', done)], stream(answered('a')))).toBeUndefined();
    // An event that wakes nobody puts nothing into its hands.
    expect(held(items, stream({ type: 'decision_made', workId: 'work_a', actor: person }))).toBeUndefined();
  });

  it('leaves the item in hand where it is when a wake-up comes for another one, and gives that one to the scheduler first', () => {
    const items = [item('a'), item('b'), item('c', { priority: 'urgent' })];
    const events = stream(claimed('b'), ended('b', 'ask'), claimed('a'), answered('b'));
    expect(held(items, events)).toBe('a');
    // Once the item in hand is accounted for the hands are empty: the turn may end, and the scheduler picks the woken item before the urgent one.
    const after = [...events, ...stream(ended('a')).map(event => ({ ...event, seq: 5, id: 'event_5' }))];
    const closed = [item('a', done), items[1], items[2]];
    expect(held(closed, after)).toBeUndefined();
    expect(turnGate({ items: closed, events: after, turnStartSeq: 4, being })).toEqual({ verdict: 'pass', why: 'ended' });
    expect(nextItem(closed, { events: after, being })).toMatchObject({ item: { title: 'b' }, rule: 1 });
  });

  it('is what the turn gate asks about: a turn that leaves a handed-over or a woken item without an account is stopped', () => {
    expect(turnGate({ items: [item('a')], events: stream(handed('a')), turnStartSeq: 1, being })).toMatchObject({ verdict: 'block', itemId: 'work_a', blocksSoFar: 0 });
    expect(turnGate({ items: [item('a')], events: stream(answered('a')), turnStartSeq: 1, being })).toMatchObject({ verdict: 'block', itemId: 'work_a' });
    expect(turnGate({ items: [item('a')], events: stream(handed('a'), ended('a')), turnStartSeq: 1, being })).toEqual({ verdict: 'pass', why: 'ended' });
  });
});
