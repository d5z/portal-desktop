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

export interface TurnGateInput {
  items: readonly WorkItem[];
  events: readonly WorkEvent[];
  /** The newest event seq when the turn began. A `turn_ended` after it was said in this turn. */
  turnStartSeq: number;
  /** Blocks up to this seq are not counted: the newest seq when the person last spoke in the chat. Left out, every block since the last account counts. */
  blocksSince?: number;
  /** One store belongs to one Being, so the Town ID only narrows owners that recorded one. */
  being: { townId?: string };
}

export const gatePrompt = (title: string) => `你手上有『${title}』在进行，这一轮结束前要交代：做完、在等、要问，还是放回？用 @work end。`;

/** The decision a person gets when the same item was left without an account twice in a row. */
export function gateDecisionDraft(title: string): { question: string; options: WorkDecisionOption[] } {
  return { question: `『${title}』连续两轮没交代去向，怎么处理？`, options: [
    { id: 'continue', label: '继续由它做', consequence: '负责人不变，Being 下一轮接着做这件事，仍然要交代去向。' },
    { id: 'putback', label: '放回排队', consequence: '这件事回到排队中，负责人不变，轮到了再开工。' },
    { id: 'takeover', label: '我来接手', consequence: '负责人换成你，Being 不再管这件事。' },
    { id: 'cancel', label: '取消', consequence: '这件事不做了，已有的成果和记录保留。' },
  ] };
}

/**
 * The item in the Being's hands is not stored; it is read from the events. An item comes into its hands when it becomes
 * the owner (a claim, or a handoff to it) and when a run is started for it: a run of an item it owns, or a run it asked
 * for on an item nobody owns. It leaves its hands with a `turn_ended` on the item, when the item closes or is deleted,
 * and when someone else becomes the owner. Of the items still in its hands, the one that came last is the one in question.
 *
 * Chat that touches no item leaves no event here, so it always passes: the gate never turns a conversation into a task.
 */
export function turnGate({ items, events, turnStartSeq, blocksSince = 0, being }: TurnGateInput): TurnGateResult {
  const mine = (owner?: Pick<WorkOwner, 'kind' | 'id'>) => owner?.kind === 'being' && (!being.townId || !owner.id || owner.id === being.townId);
  const unowned = (owner?: Pick<WorkOwner, 'kind' | 'id'>) => !owner || owner.kind === 'unclaimed';
  const ownerAt = new Map<string, Pick<WorkOwner, 'kind' | 'id'>>();
  /** Per item: when it last came into the Being's hands, whether only by a run it asked for, its last `turn_ended`, and the blocks since. */
  const hands = new Map<string, { since: number; byRequest: boolean; ended: number; blocks: number }>();
  // The store appends events in seq order, and that is the order they are read in.
  for (const event of events) {
    const id = event.workId;
    if (!id) continue;
    const hand = hands.get(id);
    if (event.type === 'owner_changed' && event.owner) {
      ownerAt.set(id, event.owner);
      if (mine(event.owner)) hands.set(id, { since: event.seq, byRequest: false, ended: hand?.ended ?? 0, blocks: hand?.blocks ?? 0 });
    } else if (event.type === 'run_started') {
      const owner = ownerAt.get(id);
      const requested = event.requestedBy?.kind === 'being' && (!being.townId || !event.requestedBy.id || event.requestedBy.id === being.townId);
      if (mine(owner) || (requested && unowned(owner)))
        hands.set(id, { since: event.seq, byRequest: !mine(owner), ended: hand?.ended ?? 0, blocks: hand?.blocks ?? 0 });
    } else if (event.type === 'turn_ended' && hand) {
      hand.ended = event.seq;
      hand.blocks = 0;
    } else if (event.type === 'turn_blocked' && hand && event.seq > blocksSince) hand.blocks++;
  }
  let held: { item: WorkItem; since: number; blocks: number } | undefined;
  let endedThisTurn = false;
  for (const [id, hand] of hands) {
    if (hand.ended > hand.since) {
      if (hand.ended > turnStartSeq) endedThisTurn = true;
      continue;
    }
    const item = items.find(row => row.id === id);
    // A closed item is nobody's to account for, and neither is one that went to another owner.
    if (!item || item.closed || !(mine(item.owner) || (hand.byRequest && unowned(item.owner)))) continue;
    if (!held || hand.since > held.since) held = { item, since: hand.since, blocks: hand.blocks };
  }
  if (!held) return { verdict: 'pass', why: endedThisTurn ? 'ended' : 'no_active_item' };
  const { item, blocks } = held;
  // Stopping the same item again and again would only burn turns. After the limit a person decides.
  if (blocks >= gateBlockLimit) return { verdict: 'escalate', itemId: item.id, decision: gateDecisionDraft(item.title) };
  return { verdict: 'block', itemId: item.id, prompt: gatePrompt(item.title), blocksSoFar: blocks };
}
