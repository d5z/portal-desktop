import type { WorkDecisionOption, WorkEvent, WorkItem, WorkOwner } from '../../shared/work';

/**
 * The turn-end gate: may a Being stop here, or does the item in its hands still need an account of where it goes?
 *
 * Nothing in this file writes. `turnGate` reads the items and the events and answers; the caller records a block with
 * `WorkItems.recordGateBlock` and turns an escalation into a decision with `WorkItems.escalateGate`. The caller is
 * `WorkNetwork.afterTurn`, which the chat proxy runs when a turn of the main conversation has ended.
 */

/** How many turns in a row may be stopped for the same item before the question goes to a person instead. */
export const gateBlockLimit = 2;

export type TurnGateResult =
  | { verdict: 'pass'; why: 'no_active_item' | 'ended' }
  | { verdict: 'block'; itemId: string; prompt: string; blocksSoFar: number }
  | { verdict: 'escalate'; itemId: string; decision: { question: string; options: WorkDecisionOption[] } };

export interface TurnGateInput<Item extends WorkItem = WorkItem> {
  items: readonly Item[];
  events: readonly WorkEvent[];
  /** The newest event seq when the turn began. A `turn_ended` after it was said in this turn. */
  turnStartSeq: number;
  /** Blocks up to this seq are not counted: the newest seq when the person last spoke in the chat. Left out, every block since the last account counts. */
  blocksSince?: number;
  /** One store belongs to one Being, so the Town ID only narrows owners that recorded one. */
  being: { townId?: string };
}

export const gatePrompt = (title: string) => `你手上有『${title}』在进行，这一轮结束前要交代：做完、在等、要问，还是放回？用 @task end。`;

/** The decision a person gets when an item was left without an account: stopped twice in a row, or with no gate message left to send. */
export function gateDecisionDraft(title: string): { question: string; options: WorkDecisionOption[] } {
  return { question: `『${title}』还没交代去向，怎么处理？`, options: [
    { id: 'continue', label: '继续由它做', consequence: '负责人不变，Being 下一轮接着做这件事，仍然要交代去向。' },
    { id: 'putback', label: '放回排队', consequence: '这件事回到排队中，负责人不变，轮到了再开工。' },
    { id: 'takeover', label: '我来接手', consequence: '负责人换成你，Being 不再管这件事。' },
    { id: 'cancel', label: '取消', consequence: '这件事不做了，已有的成果和记录保留。' },
  ] };
}

/** Whether an owner is this Being. One store belongs to one Being, so the Town ID only narrows owners that recorded one. */
export const ownedByBeing = (owner: Pick<WorkOwner, 'kind' | 'id'> | undefined, being: { townId?: string }) =>
  owner?.kind === 'being' && (!being.townId || !owner.id || owner.id === being.townId);

/** The item in the Being's hands: the event seq it came into them at, and the turns stopped for it since its last account. */
export interface HeldItem<Item extends WorkItem = WorkItem> { item: Item; since: number; blocks: number }

/**
 * The item in the Being's hands is not stored; it is read from the events. An item comes into its hands when it becomes
 * the owner (a claim, or a handoff to it; not when it takes a new item down, which only puts the item in the queue), when a run is started for it (a run of an item it owns, or a run it asked
 * for on an item nobody owns), and when the scheduler hands it over (`schedule_next`). An event that wakes the Being
 * puts its item there too, but only into empty hands: with another item in them it changes nothing, and the scheduler
 * picks the item up first once that other one is accounted for. An item leaves its hands with a `turn_ended` on it,
 * when the item closes or is deleted, and when someone else becomes the owner. Of the items still in its hands, the one
 * that came last is the one in hand.
 *
 * This is the only definition of it: the turn gate asks about this item, and 我在哪 tells about it. `accounted` is the
 * newest `turn_ended` that took an item out of its hands, 0 when there is none; the gate reads from it whether the
 * account was given in the turn it judges.
 */
export function heldItem<Item extends WorkItem>({ items, events, blocksSince = 0, being }: Omit<TurnGateInput<Item>, 'turnStartSeq'>): { held?: HeldItem<Item>; accounted: number } {
  const mine = (owner?: Pick<WorkOwner, 'kind' | 'id'>) => ownedByBeing(owner, being);
  const unowned = (owner?: Pick<WorkOwner, 'kind' | 'id'>) => !owner || owner.kind === 'unclaimed';
  const ownerAt = new Map<string, Pick<WorkOwner, 'kind' | 'id'>>();
  type Hand = { since: number; byRequest: boolean; ended: number; blocks: number };
  /** Per item: when it last came into the Being's hands, whether it may be one nobody owns (a run it asked for, or the scheduler's pick), its last `turn_ended`, and the blocks since. */
  const hands = new Map<string, Hand>();
  /** The item of a hand, while it is the Being's to account for. A closed item is nobody's, and neither is one that went to another owner. */
  const open = (id: string, hand: Hand) => {
    const item = items.find(row => row.id === id);
    return item && !item.closed && (mine(item.owner) || (hand.byRequest && unowned(item.owner))) ? item : undefined;
  };
  const lastEnded = new Map<string, number>();
  for (const event of events) if (event.type === 'turn_ended' && event.workId) lastEnded.set(event.workId, event.seq);
  // The store appends events in seq order, and that is the order they are read in.
  for (const event of events) {
    const id = event.workId;
    if (!id) continue;
    const hand = hands.get(id);
    if (event.type === 'schedule_next') hands.set(id, { since: event.seq, byRequest: true, ended: hand?.ended ?? 0, blocks: hand?.blocks ?? 0 });
    // Hands are full when another item was in them at this event: one still there now, or one accounted for after it.
    else if (event.wake) {
      if (![...hands].some(([other, held]) => other !== id && held.ended <= held.since && (open(other, held) || lastEnded.get(other)! > event.seq)))
        hands.set(id, { since: event.seq, byRequest: false, ended: hand?.ended ?? 0, blocks: hand?.blocks ?? 0 });
    } else if (event.type === 'owner_changed' && event.owner) {
      ownerAt.set(id, event.owner);
      if (mine(event.owner)) hands.set(id, { since: event.seq, byRequest: false, ended: hand?.ended ?? 0, blocks: hand?.blocks ?? 0 });
    // An item the Being took down (`@task note`, `@task plan`) is its own from the start and waits in the queue: it is not in its hands yet.
    } else if (event.type === 'work_created' && event.owner) ownerAt.set(id, event.owner);
    else if (event.type === 'run_started') {
      const owner = ownerAt.get(id);
      const requested = event.requestedBy?.kind === 'being' && (!being.townId || !event.requestedBy.id || event.requestedBy.id === being.townId);
      if (mine(owner) || (requested && unowned(owner)))
        hands.set(id, { since: event.seq, byRequest: !mine(owner), ended: hand?.ended ?? 0, blocks: hand?.blocks ?? 0 });
    } else if (event.type === 'turn_ended' && hand) {
      hand.ended = event.seq;
      hand.blocks = 0;
    } else if (event.type === 'turn_blocked' && hand && event.seq > blocksSince) hand.blocks++;
  }
  let held: HeldItem<Item> | undefined;
  let accounted = 0;
  for (const [id, hand] of hands) {
    if (hand.ended > hand.since) {
      accounted = Math.max(accounted, hand.ended);
      continue;
    }
    const item = open(id, hand);
    if (item && (!held || hand.since > held.since)) held = { item, since: hand.since, blocks: hand.blocks };
  }
  return { held, accounted };
}

/**
 * May the turn end? It may when nothing is in the Being's hands (`heldItem`), and it is stopped for the item that is.
 *
 * Chat that touches no item leaves no event here, so it always passes: the gate never turns a conversation into a task.
 */
export function turnGate({ turnStartSeq, ...input }: TurnGateInput): TurnGateResult {
  const { held, accounted } = heldItem(input);
  if (!held) return { verdict: 'pass', why: accounted > turnStartSeq ? 'ended' : 'no_active_item' };
  const { item, blocks } = held;
  // Stopping the same item again and again would only burn turns. After the limit a person decides.
  if (blocks >= gateBlockLimit) return { verdict: 'escalate', itemId: item.id, decision: gateDecisionDraft(item.title) };
  return { verdict: 'block', itemId: item.id, prompt: gatePrompt(item.title), blocksSoFar: blocks };
}
