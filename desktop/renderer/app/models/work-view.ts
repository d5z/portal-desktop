/**
 * The single door between the Work interface and the task contract.
 *
 * The backend half of this contract (SPEC-backend.md §1–§2) lands in another commit on this
 * branch. Until then the types below are copied verbatim and the two derivations are
 * implemented here. After the merge this file becomes re-exports from `desktop/shared/work`;
 * no interface file imports `desktop/shared/work` for these names directly.
 */
import type { WorkDeliveryFile, WorkItem } from '../../../shared/work';

export type {
  WorkAssignee, WorkDeliveryFile, WorkExecutionVersion, WorkGoal, WorkItem, WorkItemFields, WorkModelSelection, WorkResult,
} from '../../../shared/work';

// —— 当前负责人：可变状态，不是出生归属 ——
export const workOwnerKinds = { human: '人', being: 'Being', executor: '执行器', unclaimed: '待认领' } as const;
export type WorkOwnerKind = keyof typeof workOwnerKinds;
export interface WorkOwner {
  kind: WorkOwnerKind;
  id?: string;          // kind=executor 时是执行器名（codex/claude/deepseek…），kind=being 时是 town id
  display?: string;     // 界面上显示的名字
  since: number;
  reason?: string;      // 这次接手的理由，认领必须写
}

// —— 来源四档：任何状态变化都要说清是谁说的 ——
export const workSources = {
  self_report: '执行者自述',      // 执行器说自己做完了，未经核验
  verified: '我方核验',           // 我或某个 verifier 亲自跑过、看过实物
  human_confirmed: '人确认',      // 人看过并认可
  external_receipt: '外部回执',    // 系统回执、CI、接口返回
} as const;
export type WorkSource = keyof typeof workSources;

// —— 等待五型：在等什么，必须写清等谁/等什么 ——
export const workWaitingKinds = {
  human_decision: '等你决定',
  human_check: '等你检查',
  external: '等外部',
  resource: '等资源',
  authorization: '等授权',
} as const;
export type WorkWaitingKind = keyof typeof workWaitingKinds;
export interface WorkWaiting {
  kind: WorkWaitingKind;
  on?: string;        // 等谁，或等什么东西（人名/接口名/资源名）
  detail?: string;    // 一句话说清到底在等什么
  since: number;
}

// —— 交付版本 ——
// 复用现有 executions/deliveryVersion，不加新结构；只在 item 上暴露最新版本号。
export interface WorkDeliveryRef { version: number; resultId: string; runId: string; at: number; files?: WorkDeliveryFile[] }

// —— 逐条判定 ——（与题面分开：criterion 是可加不可改的，verdict 是不可变的）
export interface WorkCriterion { id: string; text: string; addedAt: number; addedBy: string }
export const workVerdictResults = { pass: '通过', return: '退回', pending: '待看' } as const;
export type WorkVerdictResult = keyof typeof workVerdictResults;
export interface WorkVerdict {
  id: string;
  criterionId: string;
  deliveryVersion: number;
  result: WorkVerdictResult;
  evidence: string;      // 必填：看到什么、跑了什么、在哪一行
  judgedAt: number;
  judgedBy: string;
  source: WorkSource;    // 判定本身也要有来源
}

// —— 决定 ——
export const workDecisionStatus = { open: '待定', decided: '已定', deferred: '暂缓' } as const;
export type WorkDecisionStatus = keyof typeof workDecisionStatus;
export interface WorkDecisionOption { id: string; label: string; consequence: string }
export interface WorkDecision {
  id: string;
  workId?: string;
  question: string;
  options: WorkDecisionOption[];     // 至少 2 个
  recommendation?: string;
  status: WorkDecisionStatus;
  choice?: string;                   // 选了哪个 option id
  decidedBy?: string;                // status=decided 时必填
  decidedAt?: number;
  deferReason?: string;              // status=deferred 时必填
  reviewAt?: number;                 // 暂缓到什么时候再看
  rule?: string;                     // 以后同类怎么自动处理（例如「默认选 A，除非超预算」）
  createdAt: number;
  createdBy: string;
}

// —— 动态（事件）——
export const workEventTypes = {
  work_created: '任务创建',
  work_updated: '任务更新',
  owner_changed: '负责人变更',
  run_started: '开始执行',
  run_finished: '执行结束',
  delivery_ready: '成果就绪',
  verdict_recorded: '记录判定',
  waiting_set: '进入等待',
  waiting_cleared: '结束等待',
  decision_opened: '待你决定',
  decision_made: '决定已下',
  note_added: '留言',
  work_completed: '任务完成',
  work_cancelled: '任务取消',
} as const;
export type WorkEventType = keyof typeof workEventTypes;

export interface WorkEventActor { kind: 'human' | 'being' | 'system'; id?: string; display?: string }
export interface WorkEventCause { kind: 'run' | 'delivery' | 'decision' | 'owner' | 'human' | 'system'; ref?: string }
export interface WorkEvent {
  seq: number;               // 每端点单调递增，从 1 开始，不重用
  id: string;                // uuid，幂等键
  type: WorkEventType;
  at: number;
  workId?: string;
  runId?: string;
  deliveryVersion?: number;
  actor: WorkEventActor;
  source: WorkSource;
  cause?: WorkEventCause;
  title: string;             // 一行给界面看的短句
  detail?: string;           // 可选补充
  readAt?: number;           // 回执：谁读过
}

// —— 界面状态：只允许这五个词，加两个终态 ——
export const workUiStates = {
  doing: '在做',
  waiting_you: '等你',
  waiting_others: '等别人',
  waiting_check: '等你检查',
  done: '已做完',
  cancelled: '已取消',
} as const;
export type WorkUiState = keyof typeof workUiStates;

/** SPEC-backend §1「WorkItem 上新增」: every field optional so records written before the change still read. */
export interface WorkItemAdditions {
  owner?: WorkOwner;
  ownerHistory?: WorkOwner[];   // 每次换负责人追加一条，不删
  waiting?: WorkWaiting;
  criteria?: WorkCriterion[];
  lastSource?: WorkSource;      // 最近一次状态变化的来源
  latestDelivery?: WorkDeliveryRef;
  workdirPolicy?: 'project' | 'isolated' | 'none';   // 默认 'project'
}
/** SPEC-backend §1「WorkData 上新增」. */
export interface WorkDataAdditions {
  events?: WorkEvent[];
  decisions?: WorkDecision[];
  verdicts?: WorkVerdict[];
  eventSeq?: number;
}
/** A task as the interface reads it. Once the shared `WorkItem` carries these fields this is just `WorkItem`. */
export type WorkViewItem = WorkItem & WorkItemAdditions;

export type WorkNextActor = 'you' | 'being' | 'executor' | 'nobody';
/** What the derivations read besides the task itself. */
export interface WorkStateInput {
  /** The task's executions, oldest first. Queued and running ones are active. */
  runs?: readonly { status: string; error?: string }[];
  verdicts?: readonly WorkVerdict[];
  /** Defaults to the task's own waiting. */
  waiting?: WorkWaiting | null;
}

const deliveredVersion = (item: WorkViewItem) => item.latestDelivery?.version
  ?? Math.max(0, ...(item.executions || []).map(execution => execution.deliveryVersion || 0));
const unchecked = (item: WorkViewItem) => {
  const version = deliveredVersion(item);
  return version > 0 && item.acceptedDeliveryVersion !== version;
};
const running = (runs: NonNullable<WorkStateInput['runs']>) => runs.some(run => run.status === 'running' || run.status === 'queued');

/**
 * SPEC-backend §2. The first rule that holds wins; this is the only place a state is derived.
 * `verdicts` is part of the input but no rule in §2 reads it.
 */
export function workUiState(item: WorkViewItem, { runs = [], waiting = item.waiting }: WorkStateInput = {}): WorkUiState {
  if (item.stage === 'cancelled') return 'cancelled';
  if (waiting?.kind === 'human_decision' || waiting?.kind === 'authorization') return 'waiting_you';
  if (waiting?.kind === 'external' || waiting?.kind === 'resource') return 'waiting_others';
  if (waiting?.kind === 'human_check') return 'waiting_check';
  if (item.stage === 'done') return 'done';
  if (running(runs)) return 'doing';
  if (unchecked(item)) return 'waiting_check';
  return 'doing';
}

/** Who has to move next, following the same order as `workUiState`. */
export function workNextActor(item: WorkViewItem, { runs = [], waiting = item.waiting }: WorkStateInput = {}): WorkNextActor {
  if (item.stage === 'cancelled') return 'nobody';
  if (waiting?.kind === 'human_decision' || waiting?.kind === 'authorization' || waiting?.kind === 'human_check') return 'you';
  if (waiting?.kind === 'external' || waiting?.kind === 'resource') return 'nobody';
  if (item.stage === 'done') return 'nobody';
  if (running(runs)) return 'executor';
  if (unchecked(item)) return 'you';
  const owner = item.owner?.kind;
  return owner === 'human' ? 'you' : owner === 'being' || owner === 'executor' ? owner : 'nobody';
}
