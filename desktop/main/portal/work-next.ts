import { workPriorities, type WorkEvent, type WorkItem, type WorkItemState } from '../../shared/work';
import { scheduleMessageCap } from '../../shared/work-schedule-message';
import { heldItem, ownedByBeing } from './work-gate';
import type { WorkSettingValues } from './work-settings';

/**
 * The scheduler: what the Being takes up next when the item in its hands was accounted for, and when it has run on its
 * own long enough for a person to look first.
 *
 * Nothing in this file writes, reads a store or reads a clock. `WorkNetwork.afterTurn` asks `schedule` and does what it
 * answers: it records a `schedule_next` and sends the message, or opens the decision with a `budget_stop`.
 */

type Item = WorkItem & WorkItemState;

export interface ReadyContext<T extends Item = Item> {
  /** Every item of the Being's store with the state the task service derived for it. */
  items: readonly T[];
  /** One store belongs to one Being, so the Town ID only narrows owners that recorded one. */
  being: { townId?: string };
}

/**
 * Whether the Being can start on an item now. All six hold: it is 排队中; the Being owns it, or nobody does and the
 * Being is its executor; it has a check; everything it is blocked by is done; no run of it is out; and every child is
 * done or cancelled, so a parent starts after its children.
 */
export function isReady(item: Item, { items, being }: ReadyContext) {
  return item.uiState === 'queued'
    && (ownedByBeing(item.owner, being) || ((!item.owner || item.owner.kind === 'unclaimed') && !!being.townId && item.executor === being.townId))
    && !!item.criteria?.length
    && (item.blockedBy ?? []).every(id => items.find(row => row.id === id)?.closed?.outcome === 'done')
    && !item.activeRun
    && items.every(row => row.parentId !== item.id || !!row.closed);
}

/** The items someone is waiting on: an event that wakes the Being came for it, and the Being has not acted on it since. */
function waitedFor(events: readonly WorkEvent[]) {
  const waited = new Set<string>();
  for (const event of events) {
    if (!event.workId) continue;
    if (event.wake) waited.add(event.workId);
    else if (event.actor.kind === 'being') waited.delete(event.workId);
  }
  return waited;
}

const priorityRank = Object.keys(workPriorities);

/**
 * The item to take up next, and the line of the order (D6) that put it in front of the runner-up: 1 someone is waiting
 * on it, 2 its priority is higher, 4 it has a due date and the other has none or a later one, 5 it was created
 * earlier, 6 its ID sorts first. Line 3, going on with the item in hand, is not here: the scheduler runs when the
 * hands are empty. `rule` is 0 when the item was the only one ready. `except` is an item that is not to be picked.
 */
export function nextItem<T extends Item>(items: readonly T[], { events, being, except }: { events: readonly WorkEvent[]; being: { townId?: string }; except?: string }): { item: T; rule: number } | undefined {
  const waited = waitedFor(events);
  const order: [rule: number, compare: (a: T, b: T) => number][] = [
    [1, (a, b) => Number(waited.has(b.id)) - Number(waited.has(a.id))],
    [2, (a, b) => priorityRank.indexOf(b.priority) - priorityRank.indexOf(a.priority)],
    // A date is YYYY-MM-DD, so the text sorts by time; an item without one comes after every item with one.
    [4, (a, b) => (a.dueDate || '9999-99-99').localeCompare(b.dueDate || '9999-99-99')],
    [5, (a, b) => a.createdAt - b.createdAt],
    [6, (a, b) => a.id < b.id ? -1 : 1],
  ];
  const [first, second] = items.filter(item => item.id !== except && isReady(item, { items, being }))
    .sort((a, b) => { for (const [, compare] of order) { const by = compare(a, b); if (by) return by; } return 0; });
  if (!first) return;
  return { item: first, rule: second ? order.find(([, compare]) => compare(first, second))![0] : 0 };
}

/** A person looked: a verdict on a check, an answer to a decision, a completion or a reopening by a person, or a message in the Being's chat. Reading alone leaves no event. */
const accepted = (event: WorkEvent) => event.type === 'person_spoke' || (event.actor.kind === 'human' && (
  (event.type === 'verdict_recorded' && event.result !== 'pending') || event.type === 'decision_made' || event.type === 'work_completed' || event.type === 'work_reopened'));

/**
 * How far the Being has run on its own since a person last looked, read from the events and stored nowhere: the items
 * it ended as done, the last of them, and the hours since the scheduler first handed it an item.
 */
export function autoRun(events: readonly WorkEvent[], now: number) {
  let done = 0, lastDone: string | undefined, since: number | undefined;
  for (const event of events) {
    if (accepted(event)) { done = 0; lastDone = undefined; since = undefined; }
    else if (event.type === 'turn_ended' && event.outcome === 'done' && event.actor.kind === 'being') { done++; lastDone = event.workId; }
    else if (event.type === 'schedule_next') since ??= event.at;
  }
  return { done, lastDone, running: since !== undefined, hours: since === undefined ? 0 : (now - since) / 3_600_000 };
}

export interface ScheduleInput<T extends Item = Item> extends ReadyContext<T> {
  events: readonly WorkEvent[];
  settings: Pick<WorkSettingValues, 'autoRunLimit' | 'autoRunHours'>;
  now: number;
  /** The chat has had its `scheduleMessageCap` messages since the person last spoke there. It stops the Being like a limit does. */
  capped: boolean;
}

/**
 * What the scheduler does. It runs with the Being's hands empty and does nothing while an item is in them, or when no
 * item is ready. Else it stops with the question for a person when a limit is reached, and hands over the next item
 * when none is.
 *
 * The item the Being put back with its last account is not the next one: handing it straight back would repeat the
 * turn that just put it down. It is ready again once the Being has accounted for another item.
 */
export function schedule<T extends Item>({ items, events, being, settings, now, capped }: ScheduleInput<T>): { next: T; rule: number } | { stop: string } | undefined {
  const last = events.filter(event => event.type === 'turn_ended' && event.actor.kind === 'being').at(-1);
  const next = heldItem({ items, events, being }).held ? undefined : nextItem(items, { events, being, except: last?.outcome === 'putback' ? last.workId : undefined });
  if (!next) return;
  const run = autoRun(events, now);
  const why = run.done >= settings.autoRunLimit ? `连续 ${run.done} 件没人验收`
    : run.hours >= settings.autoRunHours ? `已经自己跑了 ${Math.floor(run.hours * 10) / 10} 小时`
    : capped ? `排程已经连着递了 ${scheduleMessageCap(settings.autoRunLimit)} 件，中间没有人说话` : '';
  if (!why) return { next: next.item, rule: next.rule };
  const done = items.find(item => item.id === run.lastDone);
  return { stop: `自己跑到上限了：${why}。${done ? `最后做完的是『${done.title}』。` : ''}接着做还是先看看？` };
}
