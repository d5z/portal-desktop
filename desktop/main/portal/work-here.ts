import { workCriterionResults, workEndOutcomes, workLatestDelivery, workUnpassedResults, workUpdateWords, workVerdictResults, type WorkEvent, type WorkGoal, type WorkItem, type WorkItemState, type WorkLastEnd, type WorkOrigin, type WorkVerdict, type WorkVerdictResult } from '../../shared/work';
import { heldItem, ownedByBeing } from './work-gate';

/**
 * 我在哪: what a Being reads first when it wakes up or is interrupted. It tells about the one item in its hands and
 * gives every other item as a count. The tree of items never goes into it, so it does not grow with the number of items.
 *
 * Nothing here writes or reads a store. `@work here`, the message a person sends and the wake-up all show this one text.
 */

/** The longest 我在哪 may be, in characters. Past it the text is shrunk, in the order written at `workHere`. */
export const workHereCap = 1200;

/** A path with more layers than this shows its root and its nearest two; the layers between are counted, not listed. */
const pathLayers = 4;
/** Past the cap, an item with more checks than this lists only the ones that have not passed. */
const checksListed = 8;
/**
 * How long each free text may be, in characters. Every line but a check is bounded by these, and together they stay
 * under the cap; the checks are what the shrinking works on. `ref` holds a scene, a message or a wait handle whole:
 * the IDs this client makes are shorter.
 */
const cuts = { title: 60, goal: 80, excerpt: 80, ref: 64, layer: 30, check: 60, checkShort: 20, reason: 100, end: 80, setting: 30 };
/** How a check stands on the latest delivery. A check nobody judged, or one put back to not judged, is 没判. */
const checkWords: Record<WorkVerdictResult, string> = { pass: workVerdictResults.pass, ...workUnpassedResults, pending: '没判' };

export interface WorkHereInput {
  /** Every item of the Being's store with the state the task service derived for it. */
  items: readonly (WorkItem & WorkItemState)[];
  events: readonly WorkEvent[];
  verdicts: readonly WorkVerdict[];
  /** One store belongs to one Being, so the Town ID only narrows owners that recorded one. */
  being: { townId?: string };
  /** The long-term goals. An item with no goal sentence of its own takes it from the one it is under (`goalId`). */
  goals?: readonly Pick<WorkGoal, 'id' | 'title' | 'outcome'>[];
}

export interface WorkHere {
  /** The item in the Being's hands, in full. The text below cuts and folds; this does not. Absent when nothing is in its hands. */
  held?: {
    id: string;
    title: string;
    goal?: string;
    origin?: WorkOrigin;
    /** From the root down to the item itself, which is last. */
    path: { title: string; label: string }[];
    /** The delivery the checks are judged against. Absent before the first delivery. */
    deliveryVersion?: number;
    checks: { number: number; criterionId: string; text: string; result: WorkVerdictResult }[];
    uiState: WorkItemState['uiState'];
    label: string;
    nextActor: WorkItemState['nextActor'];
    stateReason: string;
    lastEnd?: WorkLastEnd;
  };
  /** The open items this Being owns besides the one above, as the Being counts them: a person it waits for is 等人. */
  others: { queued: number; doing: number; waitingPerson: number; waitingOthers: number };
  /**
   * The count line. When a person did something to a goal or a task on the page since the Being last gave an account,
   * and the Being has not read it, the line ends with how many such things there are (SPEC-UX4 §1b): a Being woken by
   * something else reads there that there is something to look up. It ends the text, unless a person changed a setting
   * since then: that is said in one more line.
   */
  count: string;
  text: string;
}

const line = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat;
};

/**
 * The item is the one `heldItem` reads from the events, the same one the turn gate asks about. The lines come in a
 * fixed order and a line with nothing to say is left out: the goal, the words it came from, the path from the root,
 * the checks, who it is stuck on, where the last turn left it, and the count of the other items.
 *
 * The goal sentence is the item's own goal, else the outcome (else the title) of the long-term goal it is under, else
 * the first line of its description. The path is left out for an item with no parent. The other items
 * are counted the way the Being sees them: 排队 is 排队中, 在做 is 在做, 等人 is 等你 and 等你检查, 等别人 is 等别人.
 *
 * A setting a person changed after the Being last said where an item goes is told in a last line, one entry per
 * setting: its value before the first of those changes and after the last, and the reason given last.
 *
 * Past `workHereCap` the text shrinks in this order: the middle of the path folds, the text of each check is cut
 * shorter, an item with more than `checksListed` checks lists only the ones not passed, and last the list of checks is
 * cut from its end. Every other line is bounded by `cuts`, so the text never passes the cap.
 */
export function workHere({ items, events, verdicts, being, goals = [] }: WorkHereInput): WorkHere {
  const mine = items.filter(item => !item.closed && ownedByBeing(item.owner, being));
  const subject = heldItem({ items, events, being }).held?.item;
  const rest = mine.filter(item => item !== subject);
  const others = { queued: rest.filter(item => item.uiState === 'queued').length,
    doing: rest.filter(item => item.uiState === 'doing').length,
    waitingPerson: rest.filter(item => item.uiState === 'waiting_you' || item.uiState === 'waiting_check').length,
    waitingOthers: rest.filter(item => item.uiState === 'waiting_others').length };
  const accounted = events.filter(event => event.type === 'turn_ended' && event.actor.kind === 'being').at(-1)?.seq ?? 0;
  // Counted, not named: 我在哪 names no task but the one in hand. What each was is in the events.
  const done = events.filter(event => event.cause?.by === 'human' && event.seq > accounted && !event.beingReadAt).length;
  const count = `另外：排队 ${others.queued} 件，在做 ${others.doing} 件，等人 ${others.waitingPerson} 件，等别人 ${others.waitingOthers} 件`
    + (done ? `；人在页面上改了 ${done} 处（@task events 看）` : '');
  const changed = new Map<string, { from: number; to: number; reason?: string }>();
  for (const { seq, type, actor, setting, detail } of events) if (type === 'settings_changed' && actor.kind === 'human' && seq > accounted && setting)
    changed.set(setting.key, { from: changed.get(setting.key)?.from ?? setting.from, to: setting.to, reason: detail });
  const told = [...changed].filter(([, { from, to }]) => from !== to).map(([key, { from, to, reason }]) => `${key} ${from}→${to}（人${reason ? '，理由：' + line(reason, cuts.setting) : ''}）`);
  const end = told.length ? `${count}\n配置改过：${told.join('；')}` : count;
  if (!subject) return { others, count, text: end };

  const chain = [subject];
  // A parent is checked when it is set: it exists, and it is not below its own child.
  for (let parent = items.find(row => row.id === subject.parentId); parent; parent = items.find(row => row.id === chain[0].parentId)) chain.unshift(parent);
  const longTerm = goals.find(row => row.id === subject.goalId);
  const goal = subject.goal || longTerm?.outcome || longTerm?.title || subject.description.split(/\r?\n/).find(text => text.trim());
  const delivery = workLatestDelivery(subject);
  const { id, title, origin, uiState, label, nextActor, stateReason, lastEnd } = subject;
  const held: NonNullable<WorkHere['held']> = { id, title, ...(goal ? { goal } : {}), ...(origin ? { origin } : {}),
    path: chain.map(row => ({ title: row.title, label: row.label })), ...(delivery ? { deliveryVersion: delivery.version } : {}),
    checks: workCriterionResults(subject, verdicts).map(({ criterion, number, result }) => ({ number, criterionId: criterion.id, text: criterion.text, result })),
    uiState, label, nextActor, stateReason, ...(lastEnd ? { lastEnd } : {}) };

  /** `shrink` is how many of the steps above were taken, `listed` the most checks the last step leaves. */
  const render = (shrink: number, listed = Infinity) => {
    const lines = [`目标：「${line(title, cuts.title)}」（${id}）${goal ? '——' + line(goal, cuts.goal) : ''}`];
    if (origin) {
      const where = [origin.sceneId && `对话 ${line(origin.sceneId, cuts.ref)}`, origin.messageRef && `消息 ${line(origin.messageRef, cuts.ref)}`].filter(Boolean).join('，');
      lines.push(`原话：${origin.excerpt ? `「${line(origin.excerpt, cuts.excerpt)}」` : ''}${where ? `（${where}）` : ''}`);
    }
    if (held.path.length > 1) {
      const folded = held.path.length > (shrink ? 3 : pathLayers);
      lines.push('路径（根在上，手上这件在下）：');
      held.path.forEach((row, index) => {
        if (!folded || index === 0 || index >= held.path.length - 2) lines.push(`${index + 1}. ${line(row.title, cuts.layer)}（${row.label}）`);
        else if (index === 1) lines.push(`…（中间 ${held.path.length - 3} 层）`);
      });
    }
    if (held.checks.length) {
      const open = shrink > 2 && held.checks.length > checksListed ? held.checks.filter(row => row.result !== 'pass') : held.checks;
      lines.push(delivery ? `检查项（对第 ${delivery.version} 版成果）：` : '检查项（还没有成果）：');
      for (const row of open.slice(0, listed)) lines.push(`${row.number}. ${line(row.text, shrink > 1 ? cuts.checkShort : cuts.check)}：${checkWords[row.result]}`);
      if (open.length > listed) lines.push(`…还有 ${open.length - listed} 条没列出`);
      if (open.length < held.checks.length) lines.push(`其余 ${held.checks.length - open.length} 条已通过`);
    }
    // The last run was lost and what it started could not be confirmed stopped (D8).
    if ((subject.executions || []).filter(run => !run.late).sort((a, b) => a.at - b.at).at(-1)?.sideEffectsMayRemain) lines.push(`上一次执行：${workUpdateWords.mayStillRun}`);
    lines.push(`卡在谁：${label}——${line(stateReason, cuts.reason)}`);
    lines.push(lastEnd ? `上一轮去向：${workEndOutcomes[lastEnd.outcome]}${lastEnd.reason ? '——' + line(lastEnd.reason, cuts.end) : ''}${lastEnd.handle ? `（${lastEnd.handle.kind} ${line(lastEnd.handle.ref, cuts.ref)}）` : ''}`
      : '上一轮去向：还没交代过');
    lines.push(end);
    return lines.join('\n');
  };
  let text = render(0);
  for (let shrink = 1; text.length > workHereCap && shrink <= 3; shrink++) text = render(shrink);
  for (let listed = held.checks.length - 1; text.length > workHereCap && listed >= 0; listed--) text = render(3, listed);
  return { held, others, count, text };
}
