import { workEndOutcomes, workThresholdChoices, workTouches, workWaitingKinds, type WorkDecision, type WorkEventActor, type WorkItem, type WorkThresholdHit, type WorkTouch, type WorkTouchDeclaration, type WorkWaitHandle } from '../../shared/work';
import { openDecision, recordWorkEvent, WorkError, workScene, type WorkData } from './work-items';
import { keywordText, type WorkKeywords } from './work-settings';

/**
 * The threshold (D10): what is decided before a dispatch starts. Every way a run starts comes through `judgeThreshold`:
 * `@task dispatch`, 「开始」 on the page, and a rule that starts a task by itself.
 */

const touchOrder = Object.keys(workTouches) as WorkTouch[];
const names = (touches: readonly WorkTouch[]) => touches.map(touch => workTouches[touch]).join('、');

/** What a Being is told when `touches` cannot be read. */
const declareNext = { next_action: '碰了就列出来，比如 touches:["outward"]；不碰就写 touches:[] 并带 touches_reason', retryable: false };

/**
 * What a Being declared with `touches` and `touches_reason`, checked once, where it comes in. Left out, nothing was
 * declared. `[]` declares that nothing is touched, and needs the reason.
 */
export function touchDeclaration(input: { touches?: unknown; touches_reason?: unknown }): WorkTouchDeclaration | undefined {
  const { touches, touches_reason: reason } = input;
  if (touches === undefined && reason === undefined) return;
  if (!Array.isArray(touches) || !touches.every(touch => typeof touch === 'string' && Object.hasOwn(workTouches, touch)))
    throw new WorkError('invalid_argument', `touches 只收数组，取值只能是 ${touchOrder.join('、')}。`, 400, declareNext);
  if (reason !== undefined && (typeof reason !== 'string' || reason.length > 1000)) throw new WorkError('invalid_argument', 'touches_reason 是一句不超过 1000 个字符的话。', 400, declareNext);
  if (!touches.length && !reason?.trim()) throw new WorkError('invalid_argument', 'touches:[] 是申报「不碰」，要带 touches_reason：一句话说为什么不碰。', 400, declareNext);
  return { touches: touchOrder.filter(touch => touches.includes(touch)), ...(reason?.trim() ? { reason: reason.trim() } : {}) };
}

/** One dispatch, as the threshold reads it. */
export interface ThresholdRequest {
  /** Who asked for the run: a Being, a person, or the system for a rule that starts by itself. */
  actor: WorkEventActor;
  sceneId?: string;
  executor?: string;
  instruction?: string;
  automatic?: 'handoff' | 'wakeup';
  /** What the Being declared with this dispatch. Absent when it declared nothing. */
  declared?: WorkTouchDeclaration;
  keywords: WorkKeywords;
  /** The directory the run would work in, when it is under no registered project. */
  outside?: string;
}

/** Who records what the threshold decided. */
const threshold: WorkEventActor = { kind: 'system', id: 'threshold', display: '门槛' };

/** The decision a person gets when a dispatch touches an entry no rule covers. */
function thresholdDraft(item: WorkItem, top: WorkItem, touches: WorkTouch[], request: ThresholdRequest) {
  const what = (request.instruction || item.goal || item.description || item.title).slice(0, 200);
  const where = top === item ? '' : `（「${top.title.slice(0, 80)}」下面的一件）`;
  return {
    question: `「${item.title.slice(0, 80)}」${where}要开工，会碰到：${names(touches)}。要做的是：${what}。可以吗？`,
    options: [
      { id: 'once', label: workThresholdChoices.once, consequence: '只放行这一次派发，马上按原样开工。下一次碰到同样的事还会再问。' },
      { id: 'no', label: workThresholdChoices.no, consequence: '不开工。Being 会被叫醒，由它交代这件任务的去向。' },
      { id: 'always', label: workThresholdChoices.always, consequence: `生成授权规则：这个项目里碰「${names(touches)}」的派发以后不再问，随时可以撤销。这一次马上按原样开工。` },
    ],
    recommendation: undefined, rule: undefined,
  };
}

/**
 * Decides whether one dispatch of `item` may start, inside the write that would start it.
 *
 * It returns nothing when the run may start, having recorded why if the dispatch touches anything. It returns the
 * decision when a person has to allow it first: the decision is opened on the top-level item, and the dispatched item
 * waits for it. It throws when a Being's dispatch hits the keyword table and the Being declared nothing; nothing is
 * written then.
 */
export function judgeThreshold(data: WorkData, item: WorkItem, request: ThresholdRequest): WorkDecision | undefined {
  const text = keywordText([request.instruction, item.title, item.goal, item.description, item.specification].filter(Boolean).join('\n'));
  const found: WorkThresholdHit[] = (Object.keys(request.keywords) as (keyof WorkKeywords)[]).flatMap(touch => request.keywords[touch].filter(word => text.includes(word)).map(word => ({ touch, word })));
  const hits = request.outside ? [...found, { touch: 'others' as const, word: `工作目录 ${request.outside} 不在登记过的项目目录之下` }] : found;
  const known = new Set<WorkTouch>([...(item.touches || []), ...(request.declared?.touches || [])]);
  // A hit on an entry that was declared, on the task or with this dispatch, says nothing new.
  const stray = hits.filter(hit => !known.has(hit.touch));
  const words: Partial<Record<WorkTouch, string[]>> = {};
  if (request.actor.kind === 'being') {
    if (stray.length && !request.declared) throw new WorkError('threshold_unconfirmed',
      `这次派发没有开工：要做的事里有门槛词，而你没有申报碰不碰。命中：${stray.map(hit => `${hit.word}（${hit.touch} ${workTouches[hit.touch]}）`).join('；')}。`, 409,
      { hits: stray, next_action: '碰了就带 touches:[…] 重发；没碰就带 touches:[] 和 touches_reason 重发', retryable: false });
    // The Being has said what this dispatch touches. A hit it did not own up to goes ahead on its word, and stays on the record.
    if (stray.length) recordWorkEvent(data, { type: 'threshold_declined', workId: item.id, actor: request.actor, source: 'self_report',
      title: `申报不碰门槛：${names([...new Set(stray.map(hit => hit.touch))])}`,
      detail: `命中的词：${stray.map(hit => hit.word).join('、')}。Being 的理由：${request.declared!.reason || '（没有写）'}`,
      threshold: { touches: touchOrder.filter(touch => known.has(touch)), hits: stray, reason: request.declared!.reason } });
  } else for (const hit of stray) {
    // Nobody is there to ask whether the word means what it says, so it counts. The rule a person makes of it covers this word only.
    known.add(hit.touch);
    if (found.includes(hit)) (words[hit.touch] ??= []).push(hit.word);
  }
  const touches = touchOrder.filter(touch => known.has(touch));
  if (!touches.length) return;

  // A rule covers an entry in its project. One with a keyword covers it only where the keyword is found.
  const rules = (data.authRules || []).filter(rule => !rule.revokedAt && rule.project === item.projectId && (!rule.keyword || text.includes(rule.keyword)));
  const covered = touches.flatMap(touch => rules.find(rule => rule.touch === touch) ?? []);
  let open = touches.filter(touch => !covered.some(rule => rule.touch === touch));
  let top = item;
  for (let parent = data.items.find(row => row.id === top.parentId); parent; parent = data.items.find(row => row.id === top.parentId)) top = parent;
  const allowed: WorkDecision[] = [];
  // Only the top-level item is confirmed: what a person allowed there, a task below it does not ask again. A decision whose rule was revoked allows nothing.
  if (top !== item) {
    const revoked = new Set((data.authRules || []).filter(rule => rule.revokedAt).map(rule => rule.fromDecision));
    const cards = data.decisions!.filter(row => row.workId === top.id && row.threshold && row.status === 'decided' && row.choice !== 'no' && !revoked.has(row.id));
    for (const touch of open) allowed.push(...cards.filter(row => row.threshold!.touches.includes(touch)).slice(0, 1));
    open = open.filter(touch => !allowed.some(row => row.threshold!.touches.includes(touch)));
  }
  // 「这次可以」 allows the one dispatch it was asked about, once.
  const grant = open.length ? data.decisions!.find(row => row.threshold?.itemId === item.id && row.status === 'decided' && row.choice === 'once' && !row.threshold.usedAt
    && (row.threshold.dispatch.executor || '') === (request.executor || '') && (row.threshold.dispatch.instruction || '') === (request.instruction || '')
    && row.threshold.dispatch.automatic === request.automatic && open.every(touch => row.threshold!.touches.includes(touch))) : undefined;
  if (grant) {
    grant.threshold!.usedAt = Date.now();
    allowed.push(grant);
    open = [];
  }
  if (!open.length) {
    const by = [...covered.map(rule => `规则 ${rule.id}`), ...new Set(allowed)].map(row => typeof row === 'string' ? row : `决定 ${row.id}（${row.options.find(option => option.id === row.choice)!.label}）`);
    recordWorkEvent(data, { type: 'threshold_passed', workId: item.id, actor: threshold, source: 'human_confirmed', cause: allowed[0] && { kind: 'decision', ref: allowed[0].id },
      title: `门槛放行：${names(touches)}`, detail: `依据：${by.join('、')}`,
      threshold: { touches, ...(covered.length ? { rules: covered.map(rule => rule.id) } : {}), ...(allowed.length ? { decisions: [...new Set(allowed.map(row => row.id))] } : {}) } });
    return;
  }

  // Asked once. Dispatching the item again while nobody has answered returns the same decision.
  const pending = data.decisions!.find(row => row.threshold?.itemId === item.id && (row.status === 'open' || row.status === 'deferred'));
  if (pending) return pending;
  const sceneId = request.sceneId || workScene(data, item.id);
  const decision = openDecision(data, thresholdDraft(item, top, open, request), top.id, threshold, sceneId, { itemId: item.id, touches: open,
    ...(Object.keys(words).length ? { words } : {}),
    dispatch: { by: request.actor.kind, sceneId, executor: request.executor, instruction: request.instruction, automatic: request.automatic, declared: request.declared } });
  const at = Date.now();
  const handle: WorkWaitHandle = { kind: 'decision', ref: decision.id };
  item.waiting = { kind: 'authorization', detail: `开工会碰到${names(open)}，要人拍板`, since: at, handle };
  item.updatedAt = at;
  // The dispatch is the Being's account of the item for this turn: it asked, and the question is with a person. The turn gate does not ask it again.
  if (request.actor.kind === 'being') {
    item.lastEnd = { outcome: 'ask', at, by: threshold, reason: decision.question, handle };
    recordWorkEvent(data, { type: 'turn_ended', workId: item.id, actor: threshold, source: 'external_receipt', outcome: 'ask', handle, cause: { kind: 'decision', ref: decision.id },
      title: `交代去向：${workEndOutcomes.ask}（${workWaitingKinds.authorization}，派发被门槛拦下）`, detail: decision.question, threshold: { touches: open, decisions: [decision.id] } });
  } else recordWorkEvent(data, { type: 'waiting_set', workId: item.id, actor: threshold, source: 'external_receipt', cause: { kind: 'decision', ref: decision.id },
    title: `进入等待：${workWaitingKinds.authorization}`, detail: decision.question, threshold: { touches: open, decisions: [decision.id] } });
  return decision;
}

/** What the caller of a dispatch reads when a person has to allow it first. */
export function thresholdAsk(decision: WorkDecision, data: WorkData) {
  const top = data.items.find(row => row.id === decision.workId);
  return new WorkError('threshold_ask', `这次派发没有开工：它会碰到${names(decision.threshold!.touches)}，要人先拍板。决定卡开在「${top?.title ?? ''}」上。`, 409,
    { decision_id: decision.id, next_action: '不用重发，也不用 @task end：这件任务已经读成「等你」，人拍板后你会被叫醒', retryable: false });
}
