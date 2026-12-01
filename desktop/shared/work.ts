export const workDispatchReply = '收到各项启动回执后立即结束本轮，回复派发状态和可点击的任务标题。任务在后台继续执行，用户可以在同一主对话另发一条消息查询。派发轮只确认启动，不读取执行结果、不等待回执通知。';

export const workPriorities = { none: '无', low: '低', medium: '中', high: '高', urgent: '紧急' } as const;

export type WorkModelSelection = { model: string; provider?: string };

export function workTitleFromMessage(message: string) {
  return message.split(/\r?\n/, 1)[0].slice(0, 80).trimEnd();
}

export interface WorkGoalFields {
  title: string;
  outcome: string;
  acceptanceCriteria: string[];
  status: 'active' | 'done';
  /** What the goal came to: what was achieved, or what was found out. A goal that is done has one; one that is open has none. */
  conclusion?: string;
}

/** Who moves a goal on, as a request names them: a person, the Being, or nobody yet (`unclaimed`, 「先放着」). */
export type WorkGoalOwnerDraft = Pick<WorkOwner, 'kind' | 'id' | 'display'>;
/** A goal as a request sends it. A new goal says who moves it on; an edit that leaves `owner` out keeps the one it has. */
export type WorkGoalDraft = WorkGoalFields & { owner?: WorkGoalOwnerDraft };

export interface WorkGoal extends WorkGoalFields {
  id: string;
  version: number;
  createdAt: number;
  updatedAt: number;
  /** The project a new task under this goal takes when the task names none. */
  projectId?: string;
  /** When the goal was put away from the active and done lists. Archiving does not change whether it is done. */
  archivedAt?: number;
  /** Who moves the goal on. Every goal has one from the moment it is made; nobody is `unclaimed`. */
  owner: WorkOwner;
  /** Every version of the goal: what it said, and who moved it on. A change of owner is a version too. */
  history: (Omit<WorkGoalFields, 'status'> & { version: number; at: number; owner: WorkGoalOwnerDraft })[];
}

/** What a goal that is marked done without a conclusion is told, by the task service and by the page. */
export const workGoalNeedsConclusion = '目标做完要写一句结论：成了什么，或者查明了什么';
/** What a new goal that does not say who moves it on is told. */
export const workGoalNeedsOwner = '新建目标要说谁来推进：owner.kind 填 human（人）、being（Being）或 unclaimed（先放着）。';

export interface WorkGoalRevision { goalId: string; version: number }
export function workGoalRevision(goal?: WorkGoal): WorkGoalRevision | undefined {
  return goal && { goalId: goal.id, version: goal.version };
}

export interface WorkPlanFields {
  goal?: string;
  specification?: string;
  acceptanceCriteria?: string[];
}

export interface WorkPlanVersion extends WorkPlanFields {
  version: number;
  title: string;
  description: string;
  at: number;
  source: 'user' | 'being';
}

export interface WorkDeliveryFile { source: string; path: string; name: string; sha256: string; bytes: number }
/** A delivery registered outside a run: the Being or a person says what was done and where the files are. */
export interface WorkDelivery {
  id: string;
  version: number;
  at: number;
  summary: string;
  files: WorkDeliveryFile[];
  /** Self-reported by a Being, or confirmed by a person. Never an executor's receipt. */
  source: Extract<WorkSource, 'self_report' | 'human_confirmed'>;
  registeredBy: string;
}
/**
 * Why something failed, said in a field and never read out of anyone's words (S7c 1, S7d 4 and 9). Whoever shows the
 * failure, the page or a Being that reads it back, tells it from `kind`.
 *
 * `executor_unreachable`: the client could not reach the executor. It could not start it, the handshake failed, the
 * connection to it was gone, Portal or the bridge to it was not there, the executor that was named is not on the list,
 * or a run that was out showed nothing for the whole grace period. Only the main process writes this, at the place
 * where its own connection failed.
 *
 * `executor_no_reply`: the executor was reached, and a request the client sent it was not answered in time. That is
 * slow, not gone, and it is said as that. `executor` is the executor by the name it has on the page, for the sentence.
 *
 * `not_signed_in`: the executor ran and its own record of the run says, in a field of its protocol, that it is not
 * signed in. Only the adapter of that executor writes this, where it reads that record.
 *
 * What an executor said is never read for any of the three: an executor that reports `ETIMEDOUT` or `401` in words says
 * something of its own work, and that stays its words.
 */
export interface WorkFailure { kind: 'executor_unreachable' | 'executor_no_reply' | 'not_signed_in'; executor?: string }
export const workUnreachable: WorkFailure = { kind: 'executor_unreachable' };
export const workNotSignedIn: WorkFailure = { kind: 'not_signed_in' };
/** What an unreachable executor comes to for the reader, and what to do. The page and the task service say this one sentence. */
export const workUnreachableWords = '连不上执行器，过一会儿再试一次';
/** What a failure that is known from a field comes to for the reader, and what to do. The page and the task service say this one sentence. */
export const workFailureSentence = (failure: WorkFailure) => failure.kind === 'executor_unreachable' ? workUnreachableWords
  : failure.kind === 'not_signed_in' ? '执行器没有登录，需要你先登录一次'
  : workNamed('', failure.executor || '执行器', '一直没回话，这一轮停下了，过一会儿再试一次');
/** What a Being is told to do about a dispatch that did not start because the executor could not be reached or did not answer. */
export const workDispatchAgain = '过一会儿再派一次';
/** How the reason of an item begins whose newest start never got to a run. `workFailureSentence` follows it. */
export const workNotStartedLead = '没能开工：';
/** The header a route answers with when the client itself could not reach the executor, or got no answer from it in time: the `kind`. Only the task service sets it; an executor's answer never carries it. */
export const workFailureHeader = 'X-Work-Failure';

export interface WorkExecutionVersion {
  resultId: string;
  taskId: string;
  executor: string;
  at: number;
  /** `ended` is a run a Being did itself and put down without finishing the item: over, and not a failure. */
  status: WorkResult['status'] | 'ended';
  planVersion?: number;
  goalRevision?: WorkGoalRevision;
  deliveryVersion?: number;
  files?: WorkDeliveryFile[];
  /** The result came in after the item had moved on to a newer run. It is history only and never the item's state. */
  late?: true;
  /** The run was called failed because its executor showed nothing for the whole grace period. */
  lost?: true;
  /** What is known of the failure from a field: a lost run is one the client could not reach, and a run whose executor's record says it is not signed in says that. Any other failure has none. */
  failure?: WorkFailure;
  /** The run's processes could not be confirmed stopped when it was called lost, so something it started may still be running. */
  sideEffectsMayRemain?: true;
  /** What the executor said when the run ended without finishing its work, word for word. A run that was called lost has none: no executor said anything. */
  error?: string;
  /**
   * A run the Being did itself and did not finish (`ended`): where the Being said the item goes when the run ended.
   * `ask` and `waiting` are a stop to hear from someone; only `putback` put the work down. A run that ended because
   * the item went to another owner or was cancelled has none.
   */
  endedAs?: WorkEndOutcome;
}

/**
 * The first sentence of what someone said, for a line that has to stay short: up to the first full stop, question mark,
 * exclamation mark or line break, and never more than `cap` characters. A dot inside a word, a number or an address
 * (`10.0.3.12`) ends nothing. The whole text is shown folded next to it by whoever shows this.
 */
export function workFirstSentence(text: string, cap = 100) {
  const said = text.trim();
  const end = /[。！？!?\r\n]|\.(?=\s|$)/.exec(said);
  // A question keeps its mark; a full stop adds nothing to a line that ends there anyway.
  const first = (end ? said.slice(0, end.index + (/[！？!?]/.test(end[0]) ? 1 : 0)) : said).trim();
  return first.length > cap ? `${first.slice(0, cap)}…` : first;
}

/** Whether the whole of what was said is more than its first sentence. Only then is it kept folded next to the line (S7d 3): a fold that opens on the same sentence again says nothing. A full stop the line left off is not more. */
export const workSaidMore = (text: string) => text.trim().replace(/[。.]$/, '') !== workFirstSentence(text);

/** A run a Being does itself: no executor is started, and the run ends when the Being says where the item goes (`@work end`). */
export const workSelfExecutor = 'self';
export const workSelfRun = (taskId: string | undefined) => !!taskId?.startsWith('self_');
/** Why a run that went silent failed. The number is the grace period of the Being's settings at that moment. */
export const workLostReason = (graceMinutes: number) => `执行器失联超过 ${graceMinutes} 分钟`;
/**
 * A rule that was to start an item by itself found no check on it. The rule stops with this as its error, the event
 * that records the stop has it as its title, and it is the reason the item's state gives until the item has a check.
 */
export const workNoCheckStop = '自动开跑停下：这件事还没有检查项';
/** What the reason of an item goes on saying once it has a check, for as long as the rule that stopped is not opened again. */
export const workRuleStopped = '自动规则还停着，要重新打开才会再试';
/** Whether a rule of the item, a wake-up or a handoff, stopped for want of a check and has not been opened again. */
export const workRuleStoppedOn = (item: Pick<WorkItem, 'handoff' | 'wakeup'>) =>
  [item.wakeup, item.handoff].some(rule => rule?.status === 'failed' && rule.error === workNoCheckStop);

/**
 * The five things a Being does not do on its own word (D10). A task or a dispatch that touches one says so, and a person
 * settles it once: this time, never, or from now on for the project.
 *
 * Each has one name, in the words a person would use for it. The page, the cards, the rules and the updates all say this
 * name and no other; what is stored is the key.
 */
export const workTouches = { irreversible: '撤不回的', outward: '会被外面看到的', spend: '要花钱的', others: '会动到别人东西的', ambiguous: '有歧义的' } as const;
export type WorkTouch = keyof typeof workTouches;
/** The entries as a list: each name in its own quotation marks. 「会被外面看到的」、「要花钱的」. */
export const workTouchNames = (touches: readonly WorkTouch[]) => touches.map(touch => `「${workTouches[touch]}」`).join('、');
/** The entries as a sentence speaks of them: 「会被外面看到的」这种事. What comes before is 碰到, or whatever the sentence needs. */
export const workTouchKinds = (touches: readonly WorkTouch[]) => `${workTouchNames(touches)}这种事`;
/** What a standing answer covers, as the rules and the updates say it: the entry, and the keyword when the rule is for one word only. */
export const workRuleCovers = (touch: WorkTouch, keyword?: string) => `碰到${workTouchKinds([touch])}${keyword ? `、并且带「${keyword}」这个词` : ''}`;
/** What was declared about touching them: which ones, and the reason the others do not count. None (`[]`) always comes with the reason. */
export interface WorkTouchDeclaration { touches: WorkTouch[]; reason?: string }
/** A word of the keyword table that was found in what is to be done, or a working directory outside every registered project, and the entry it stands for. */
export interface WorkThresholdHit { touch: WorkTouch; word: string }
/**
 * A person's standing answer: dispatches of this project that touch this entry go ahead without asking. One with a
 * keyword covers only a dispatch whose words contain it. Only a person's answer on a decision makes one, and only a
 * person revokes it; a revoked one stays on the record and covers nothing.
 */
export interface WorkAuthRule { id: string; project: string; touch: WorkTouch; keyword?: string; by: string; at: number; fromDecision: string; revokedAt?: number; revokedBy?: string }
/**
 * Where a rule made on a task counts, said from that task: its project, or the tasks that have none. A rule is kept by
 * project (`WorkAuthRule.project`), and '' is the tasks without one, so a card on such a task must not promise "this project".
 */
export const workRulePlace = (inProject: boolean) => inProject ? '这个项目里' : '没有项目的任务里';
/** The three answers a person has to a dispatch that touches an entry no rule covers. */
export const workThresholdChoices = { once: '这次可以', no: '不行', always: '这一类以后你自己定' } as const;
/**
 * The three answers as a decision offers them, each with one sentence that says what pressing it does. `touches` are
 * the entries the question is about, `inProject` whether the task that was dispatched has a project. The
 * sentence of the third says where its rule will count and names the place where the rule can be taken back.
 */
export const workThresholdOptions = (touches: readonly WorkTouch[], inProject = true) => [
  { id: 'once', label: workThresholdChoices.once, consequence: '只放行这一次，马上按原样开工；下次碰到同样的事还会再问你。' },
  { id: 'no', label: workThresholdChoices.no, consequence: '这次不开工；会告诉 Being，由它决定这件任务接下来怎么办。' },
  { id: 'always', label: workThresholdChoices.always,
    consequence: `这次马上按原样开工，并记成一条规则：${workRulePlace(inProject)}碰到${workTouchKinds(touches)}，以后不用先问你；在「规则与设置」里随时能撤销。` },
];
/** What a card that asks again says after its question, when the 「这次可以」 before it went with its item being put back. */
export const workThresholdLapsed = '上一次的「这次可以」在任务放回时失效了，所以再问一次。';

/**
 * What a person and their Being may tune (D12: few at first). A smaller number is always the tighter one. One table
 * holds the default, the range and the words the page shows for each; nothing else in the client repeats them.
 */
export const workSettings = {
  /** How long an executor may stay silent before its run counts as lost and is read as failed (D8). */
  graceMinutes: { label: '执行器多久没动静算失联', initial: 15, min: 1, max: 1440, unit: '分钟' },
  /** How many items the Being may end as done in a row with no person looking. */
  autoRunLimit: { label: '连续做完几件没人看就停下', initial: 10, min: 1, max: 100, unit: '件' },
  /** How long the Being may run on its own with no person looking. */
  autoRunHours: { label: '没人看最多自己跑多久', initial: 8, min: 0.5, max: 72, unit: '小时' },
} as const;
export type WorkSettingKey = keyof typeof workSettings;
export type WorkSettingValues = Record<WorkSettingKey, number>;
/** What the page needs to show one setting and to check a new value before it is sent: its words, default, range and unit. */
export interface WorkSettingMeta { label: string; initial: number; min: number; max: number; unit: string }
/**
 * What a person is told when a change to the settings is refused. The task service refuses in these words, and the page
 * says the same sentence before it sends, so a change is stopped in one wording wherever it is stopped.
 */
export const workSettingRefusals = {
  /** The value is not a number in the range. */
  range: ({ label, min, max, unit }: WorkSettingMeta) => `「${label}」只能填 ${min} 到 ${max} 之间的数（${unit}）。`,
  /** A larger value came with no reason. */
  loosened: ({ label, unit }: WorkSettingMeta, from: number, to: number) => `把「${label}」从 ${from} 调大到 ${to} ${unit}是放宽，要写一句为什么。调小不用。`,
  /** A keyword was to be removed with no reason. */
  removed: (word: string) => `删掉「${word}」以后，带这个词的派发不再被拦下来确认，要写一句为什么。加词不用。`,
} as const;

/** The entries a keyword can stand for. `ambiguous` is not among them: two readings are not found by a word, only declared. */
export type WorkKeywordTouch = Exclude<WorkTouch, 'ambiguous'>;
export type WorkKeywords = Record<WorkKeywordTouch, string[]>;

/** Who made a change to the settings and when, and whether the person has seen it (`readAt`, the read mark of its event). */
interface WorkSettingsChangeRow { id: string; at: number; by: WorkEventActor['kind']; reason: string | null; readAt?: number }
export interface WorkSettingChange extends WorkSettingsChangeRow { key: string; from: number; to: number }
export interface WorkKeywordChange extends WorkSettingsChangeRow { touch: WorkTouch; word: string; change: 'added' | 'removed' }
/** A directory the Being registered as a project by itself. */
export interface WorkProjectChange extends WorkSettingsChangeRow { directory: string }
/**
 * What `GET /api/work/settings` and `@work config` answer: the three settings with their last five changes, the keyword
 * table with its last five changes, every authorization rule, and the last five directories the Being registered.
 *
 * `meta` is the table above, so the page copies no default and no range. `unseen` is every change the Being made that
 * the person has not read yet, by event ID, however long ago: the page counts them and marks them read with
 * `POST /api/work/events/read`. `revert` is what 「撤回上一次改动」 would do now, or null when the person has changed nothing.
 */
export interface WorkSettingsView {
  settings: Record<string, number>;
  meta: Record<string, WorkSettingMeta>;
  changes: WorkSettingChange[];
  keywords: WorkKeywords;
  keywordChanges: WorkKeywordChange[];
  rules: WorkAuthRule[];
  projects: WorkProjectChange[];
  unseen: string[];
  revert: { key: string; from: number; to: number } | null;
}

export interface WorkItemFields extends WorkPlanFields {
  title: string;
  description: string;
  projectId: string;
  /** The goal the item is under, or '' for none. Why the item is done, which has nothing to do with where: an item has a goal with or without a project. */
  goalId: string;
  executor: string;
  modelSelection?: WorkModelSelection | null;
  priority: keyof typeof workPriorities;
  labels: string[];
  dueDate: string;
  parentId: string;
  /** The items of the same project that have to be done before this one can start. A new item has none; an edit that leaves it out keeps what is there. */
  blockedBy?: string[];
  /** Where a run of this item works. Absent means 'project'. */
  workdirPolicy?: 'project' | 'isolated' | 'none';
}

/** What a request says of an item. `goalId` left out is the caller not saying: a new item then takes the goal of its parent or of its directory, and an edited one keeps its own. */
export type WorkItemDraft = Omit<WorkItemFields, 'goalId'> & { goalId?: string };

export interface WorkAssignee {
  townId: string;
  display?: string;
}

export interface WorkItem extends WorkItemFields {
  id: string;
  createdAt: number;
  updatedAt: number;
  runIds: string[];
  artifacts: string[];
  notes: { text: string; at: number }[];
  assignee?: WorkAssignee;
  /** Present once the item has ended. An item stores no other state: where it stands is derived by `workItemState`. */
  closed?: WorkClosed;
  planHistory?: WorkPlanVersion[];
  runPlans?: Record<string, number>;
  runGoals?: Record<string, WorkGoalRevision>;
  executions?: WorkExecutionVersion[];
  acceptedDeliveryVersion?: number;
  dispatch?: { id: string; sceneId: string; before: string; expiresAt: number; queued?: boolean; error?: string };
  launches?: WorkLaunch[];
  activeRun?: { taskId: string; submittedAt?: number };
  /** The run whose result was collected last. A result that comes in after it is still compared with this run. */
  settledRun?: { taskId: string; submittedAt?: number };
  handoff?: WorkRule & { kind: 'review' };
  projectHandoffDisabled?: boolean;
  wakeup?: WorkRule & WorkWakeupTrigger;
  owner?: WorkOwner;
  ownerHistory?: WorkOwner[];
  waiting?: WorkWaiting;
  criteria?: WorkCriterion[];
  lastSource?: WorkSource;
  latestDelivery?: WorkDeliveryRef;
  /** Deliveries registered outside a run, oldest first. Kept apart from executions so they never read as a run. */
  deliveries?: WorkDelivery[];
  /** Where the item was said to go the last time a turn on it ended (`@work end`). Written together with its `turn_ended` event. */
  lastEnd?: WorkLastEnd;
  /** The words the item came from. Set when the item is created and never edited. */
  origin?: WorkOrigin;
  /** What the Being declared the item touches when it took it down. `[]` says it touches none, and `touchesReason` says why. */
  touches?: WorkTouch[];
  touchesReason?: string;
  /** What was declared when a run was dispatched, by the run it started. */
  runTouches?: Record<string, WorkTouchDeclaration>;
}

/** How long the excerpt of an item's origin may be, in characters. A longer one is cut when the item is created. */
export const workOriginExcerpt = 200;
/**
 * The words an item came from: the conversation the request to create it was made in, when it was made in one, and the
 * message and the excerpt its creator gave. Nothing here is guessed, so each part is absent when it was not given.
 */
export interface WorkOrigin { sceneId?: string; messageRef?: string; excerpt?: string }

/**
 * How an item ended, recorded together with an event. Done is written when a person confirms completion, or when a Being
 * ends its turn as done and every check has a pass that can be re-checked. Cancelled is written by a person only.
 * A person can take either back by reopening the item.
 */
export interface WorkClosed { outcome: 'done' | 'cancelled'; at: number; by: WorkEventActor; reason?: string }

/** The four places an item can go when a turn on it ends. */
export const workEndOutcomes = { done: '做完', waiting: '在等', ask: '要问', putback: '放回' } as const;
export type WorkEndOutcome = keyof typeof workEndOutcomes;
/**
 * What a wait is checked against: a run that is out, an open decision, a time, the unjudged checks of a delivery,
 * or an executor outside Work (`external`). `at` on an external handle is only the fallback time.
 */
export interface WorkWaitHandle { kind: 'run' | 'decision' | 'at' | 'check' | 'external'; ref: string; at?: number }
/** `handoff` is on a put-back whose owner gave the item to someone else (`handoff: "any"`): nobody is responsible from then on. */
export interface WorkLastEnd { outcome: WorkEndOutcome; at: number; by: WorkEventActor; reason?: string; handle?: WorkWaitHandle; handoff?: 'any' }
/**
 * How the reason of an item that was put back begins. An owner that only stopped for now keeps the item, and it waits in
 * its queue. One that gave it away left it for whoever takes it: the item is 排队中 all the same, and the reason says
 * that it waits for someone, until someone has taken it.
 */
export const workPutBackLeads = { kept: '放回排队', handedOver: '交出来等人接' } as const;

// The current owner is mutable state. Every change is appended to ownerHistory.
// An executor is never an owner: who is responsible is one of these, and who is doing the work is on the run record.
export const workOwnerKinds = { human: '人', being: 'Being', unclaimed: '待认领' } as const;
export type WorkOwnerKind = keyof typeof workOwnerKinds;
export interface WorkOwner {
  kind: WorkOwnerKind;
  /** The Town ID for a Being. */
  id?: string;
  display?: string;
  since: number;
  reason?: string;
}

// Who a state change comes from. A claim is never recorded as a verification.
export const workSources = {
  self_report: '执行者自述',
  verified: '我方核验',
  human_confirmed: '人确认',
  external_receipt: '外部回执',
} as const;
export type WorkSource = keyof typeof workSources;

export const workWaitingKinds = {
  human_decision: '等你决定',
  human_check: '等你检查',
  external: '等外部',
  resource: '等资源',
  authorization: '等你点头',
  schedule: '等时间',
} as const;
export type WorkWaitingKind = keyof typeof workWaitingKinds;
export interface WorkWaiting {
  kind: WorkWaitingKind;
  /** The person, interface or resource being waited for. */
  on?: string;
  detail?: string;
  since: number;
  /** The real object the wait is for. Present when the wait was set by `@work end`. */
  handle?: WorkWaitHandle;
}

/** The newest delivery of an item, read from its executions. */
export interface WorkDeliveryRef { version: number; resultId?: string; runId?: string; at: number; files?: WorkDeliveryFile[];
  /** Present when the delivery was registered outside a run. */
  deliveryId?: string; source?: Extract<WorkSource, 'self_report' | 'human_confirmed'>; registeredBy?: string }

// Criteria are append-only and verdicts are immutable; a new judgement is a new verdict.
export interface WorkCriterion { id: string; text: string; addedAt: number; addedBy: string }
/**
 * `return` says the work did not pass. `not_run` says the check itself could not be run and `undeterminable` that it ran
 * but cannot be told either way: neither is a pass, and neither says the work is wrong.
 */
export const workVerdictResults = { pass: '通过', return: '退回', pending: '待看', not_run: '没跑成', undeterminable: '判不了' } as const;
export type WorkVerdictResult = keyof typeof workVerdictResults;
export interface WorkVerdict {
  id: string;
  criterionId: string;
  deliveryVersion: number;
  result: WorkVerdictResult;
  /** What was seen or run, and where. */
  evidence: string;
  judgedAt: number;
  judgedBy: string;
  source: WorkSource;
}
export interface WorkVerdictSummary { pass: number; return: number; pending: number; not_run: number; undeterminable: number; total: number }

/**
 * `withdrawn` is a decision nobody answered that stopped being a question: its item was put back and the question went
 * with it, or it asked whether a dispatch may start and a person started that item themselves. It cannot be answered any more.
 */
export const workDecisionStatus = { open: '待定', decided: '已定', deferred: '暂缓', withdrawn: '已作废' } as const;
export type WorkDecisionStatus = keyof typeof workDecisionStatus;
/** Why a decision was withdrawn, as the line it folds into says it to the person. `button` is the one the person started the task with, by the name it has on the page. */
export const workDecisionWithdrawn = { putback: '任务被放回，这个问题跟着撤回了', started: (button: string) => `你自己点了「${button}」，这个问题不用再答` } as const;
export type WorkDecisionWithdrawnBy = keyof typeof workDecisionWithdrawn;
export interface WorkDecisionOption { id: string; label: string; consequence: string }
export interface WorkDecision {
  id: string;
  workId?: string;
  question: string;
  options: WorkDecisionOption[];
  recommendation?: string;
  status: WorkDecisionStatus;
  /** The chosen option ID. */
  choice?: string;
  /** Why it was withdrawn. A decision withdrawn before this was recorded has none: its item was put back. */
  withdrawnBy?: WorkDecisionWithdrawnBy;
  decidedBy?: string;
  decidedAt?: number;
  deferReason?: string;
  reviewAt?: number;
  /** How to settle the same kind of question next time. */
  rule?: string;
  createdAt: number;
  createdBy: string;
  /** The Being chat that opened it; the answer is reported there. */
  sceneId?: string;
  /**
   * Present on a decision that asks whether a dispatch may go ahead (D10). The decision is on the top-level item;
   * `itemId` is the item that was dispatched, `touches` the entries no rule covered, and `dispatch` what was asked for,
   * so the same dispatch starts by itself once a person allows it. `words` are the keywords an entry was found by when
   * nobody declared it.
   *
   * 「这次可以」 has a life. `usedAt` is when the one dispatch it allows had really started, a run with an ID: until then
   * the same dispatch may be sent again. `endedAt` is when the top-level item the decision is on was ended, put back or
   * cancelled: from then on the answer allows nothing, neither a task below it nor its own next dispatch.
   */
  threshold?: {
    itemId: string; touches: WorkTouch[]; words?: Partial<Record<WorkTouch, string[]>>; usedAt?: number; endedAt?: number;
    /** How the top-level item ended at `endedAt`. A card that asks again because the item was put back says so. */
    endedBy?: 'done' | 'putback' | 'cancelled';
    dispatch: { by: WorkEventActor['kind']; sceneId?: string; executor?: string; instruction?: string; automatic?: 'handoff' | 'wakeup'; declared?: WorkTouchDeclaration };
  };
}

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
  decision_deferred: '决定暂缓',
  /** The item was put back while a decision on it was unanswered. The decision goes with it. */
  decision_withdrawn: '决定作废',
  note_added: '留言',
  work_completed: '任务完成',
  work_cancelled: '任务取消',
  work_deleted: '任务删除',
  /** The launch never reached a running executor. A run that started and then failed is a `run_finished`. */
  run_failed_to_start: '没能开始执行',
  /** `@work end`: whoever had the item said where it goes. Carries `outcome`, and the handle or the verdicts it rests on. */
  turn_ended: '交代去向',
  /** The turn-end gate stopped a turn that left its item without saying where it goes. */
  turn_blocked: '没交代被拦',
  /** After a block, the gate put its message into the chat and the Being took it. */
  gate_message_sent: '闸消息已发',
  work_reopened: '重新打开',
  /** A person made a goal on the page. Carries `cause` (`goal`, the goal's ID, `created`) and `owner`: who moves it on. */
  goal_created: '目标创建',
  /** A person changed a goal on the page: what it says, that it is done or open again, or who moves it on. `cause.what` says which. */
  goal_updated: '目标更新',
  /** The person said something in the Being's chat. Recorded only while the Being runs on its own, where it starts the count again. */
  person_spoke: '人发了消息',
  /** The scheduler handed the Being its next item. Carries `rule`: which line of the order (D6) put this item first. */
  schedule_next: '排程递下一件',
  /** The scheduler stopped handing items over: the Being ran on its own up to a limit, and a person is asked. */
  budget_stop: '自己跑到上限',
  /** One setting was changed, or one word of the keyword table. Carries `setting` or `keyword`; the reason is the detail. */
  settings_changed: '设置改动',
  /** A dispatch whose words hit the keyword table went ahead because the Being said why the entries it did not declare do not count. Carries `threshold`: those hits, and the Being's reason as it wrote it. */
  threshold_declined: '申报不碰门槛',
  /**
   * A dispatch went ahead without asking. Carries `threshold`: the rules, or the decisions, that cover the entries it
   * touches. One a person started with 「开始」 carries `requestedBy` and the words that were found, and is recorded
   * whether or not any was.
   */
  threshold_passed: '门槛放行',
  /** A person answered 「这一类以后你自己定」. Carries `threshold`: the rule that was made. */
  rule_created: '授权规则生成',
  /** A person revoked an authorization rule. Carries `threshold`: the rule. */
  rule_revoked: '授权规则撤销',
  /** The Being registered a directory as a project by itself. Carries `project`; the reason it gave is the detail. */
  project_registered: '登记项目目录',
} as const;
export type WorkEventType = keyof typeof workEventTypes;

/**
 * What an update says (S7b 1.2, 1.6). The task service writes these sentences when it records what happened, so a
 * person on the page and a Being that reads the record back (`@work events`, a wake-up) read the same words. 「你」 in
 * them is the person, as in 「等你点头」. What an update is about stays in its fields (`outcome`, `handle`, `threshold`,
 * `cause`, `project`): a rule or a decision is named there by its ID, and not in the sentence.
 *
 * The page words an update itself only when it was stored before this, in the task system's own terms
 * (`workEventWords`), and takes its sentences from here too.
 */
/** The button that starts a task, by the name it has on the page: 「开始执行」 on a task that never ran, 「再执行一轮」 after that. */
export const workStartButton = (ran: boolean) => ran ? '再执行一轮' : '开始执行';
/** The button a person started a task with, read from the update `after` that their start led to: 「再执行一轮」 when an execution of the task had started before theirs. */
export const workStartedWith = (events: readonly Pick<WorkEvent, 'type' | 'workId' | 'seq'>[], after: { workId?: string; seq: number }) =>
  workStartButton(events.filter(row => row.type === 'run_started' && row.workId === after.workId && row.seq < after.seq).length > 1);
/** The executor that is part of the client, by the name it has everywhere on the page. Its ID is `internal`. */
export const workBuiltInExecutor = { id: 'internal', name: '内置 Subagent' } as const;
/** A name set into a Chinese sentence: a space goes where the name begins or ends with a Latin letter or a digit. 「派给 Codex 执行」. */
export const workNamed = (before: string, name: string, after = '') =>
  `${before}${before && /^[A-Za-z0-9]/.test(name) ? ' ' : ''}${name}${after && /[A-Za-z0-9]$/.test(name) ? ' ' : ''}${after}`;
/** Why a person who gave a task to an executor is its owner, as the page writes it when it dispatches. */
export const workDispatchedTo = (name: string) => workNamed('派给', name, '执行，我负责');
/** What a turn that ended with a wait is waiting for, by the thing the wait is checked against. `nod` is a card that asks before a dispatch. */
export const workTurnWaits = { run: '等执行器交回结果', decision: '等你决定', at: '到时间再接着做', check: '等你检查', nod: '等你点头', external: '等外面的执行器结束' } as const;
/** The waits that are for the reader: their names already say 「等你…」. */
const workWaitsForYou = (kind: WorkWaitingKind) => kind === 'human_decision' || kind === 'human_check' || kind === 'authorization';
/** What a wait that is not for the reader waits for, when it names nobody. */
const workWaitsFor: Record<WorkWaitingKind, string> = { human_decision: '你决定', human_check: '你检查', authorization: '你点头', external: '外面的回音', resource: '资源', schedule: '时间到' };
type WorkEventThreshold = NonNullable<WorkEvent['threshold']>;
/** Every entry an update about a dispatch names: the ones that were declared, and the ones a keyword was found for. */
const touched = (asked: WorkEventThreshold) => [...new Set([...asked.touches, ...(asked.hits || []).map(hit => hit.touch)])];
export const workUpdateWords = {
  /** A dispatch that was stopped until a person allows it. */
  held: (asked: WorkEventThreshold) => ({ title: '这件事要你点头才能开工', detail: `开工会碰到${workTouchKinds(asked.touches)}。在上面的「决定」里选一个，才会接着做。` }),
  /** Where a turn went. */
  turnEnded: (outcome: WorkEndOutcome, waits?: keyof typeof workTurnWaits) =>
    ({ done: '做完了', waiting: `先停下，${waits ? workTurnWaits[waits] : ''}`, ask: '先停下，有件事要问你', putback: '先不做了，放回去' })[outcome],
  /** A person started the task themselves. What it touches is said only when it touches something. */
  pressed: (asked: WorkEventThreshold) => ({ title: '自己点的开工，不用先问',
    detail: touched(asked).length ? `这件事会碰到${workTouchKinds(touched(asked))}；是你自己点的，所以没有先问。` : undefined }),
  /** A dispatch went ahead on an answer a person gave before: one for the kind, or one for this once. */
  passed: (asked: WorkEventThreshold) => {
    const basis = [asked.rules?.length && `你之前答过「${workThresholdChoices.always}」`, asked.decisions?.length && `你答过「${workThresholdChoices.once}」`].filter(Boolean).join('，');
    return { title: '不用先问你，可以开工', detail: `开工会碰到${workTouchKinds(touched(asked))}。${basis ? `依据：${basis}。` : ''}` };
  },
  /** Under a standing answer that was just made: where it can be taken back. */
  ruleRevocable: '在「规则与设置」里随时可以撤销。',
  /** A card nobody answered went because the person started the task. `button` is the one they pressed. */
  withdrawnByStart: (button: string) => `你自己点了「${button}」，这件任务已经开工。这张没有人答的卡跟着作废，不用再答；三个选项一个都没有选。`,
  /** A wait for a person's nod is over, and why when the card went with the person's own start. */
  nodOver: '不用再等你点头了',
  nodOverByStart: (button: string) => `你自己点了「${button}」，那张卡作废了。`,
  /** Under a lost execution that could not be confirmed stopped. */
  mayStillRun: '没能确认它已经完全停下，它也许还在后台改东西。',
  /** An execution started, and who does it: an executor by the name it has on the page. */
  started: (name: string) => `开始执行：${name}`,
  /**
   * A run the Being did itself is over (S7c 2). `how` is where the Being said the item goes: it stopped to ask, it
   * stopped to wait, or it put the work down. Only the last one says 「放下了」. Without it the run ended because the item
   * went to someone else or was cancelled, and the work was put down too.
   */
  selfRunEnded: (how?: WorkEndOutcome, said?: { question?: string; waits?: keyof typeof workTurnWaits }) =>
    how === 'done' ? '执行结束：完成'
      : how === 'ask' ? `停下来问你${said?.question ? `：${workFirstSentence(said.question)}` : ''}`
      : how === 'waiting' ? `停下来，${said?.waits ? workTurnWaits[said.waits] : '等一等再接着做'}`
      : '执行结束：放下了，没做完',
  /** A Being said why words that were found in a dispatch do not count (S7c 4). `touches` are the entries those words stand for. */
  declined: (touches: readonly WorkTouch[]) => `申报：这件事不算${workTouchNames(touches)}`,
  /** A task was taken down with the declaration that it touches none of the entries, and why. */
  declaredNone: (reason?: string) => `申报什么都不碰${reason ? `：${reason}` : ''}`,
  /** After a turn left its task without saying where it goes, the Being was told so in the chat. `n` counts the reminders since the person last spoke. */
  reminded: (n: number | string, title: string) => `提醒过 Being（第 ${n} 次）：${title}`,
  /** A wait began. The three waits for the reader are said whole (「开始等你决定」); any other names what is waited for. */
  waitingSet: (kind: WorkWaitingKind, on?: string) => workWaitsForYou(kind) ? `开始${workWaitingKinds[kind]}${on ? `（${on}）` : ''}` : `开始等：${on || workWaitsFor[kind]}`,
  /** A wait is over. */
  waitingCleared: (kind: WorkWaitingKind, on?: string) => workWaitsForYou(kind) ? `不再${workWaitingKinds[kind]}了${on ? `（${on}）` : ''}` : `不再等了：${on || workWaitsFor[kind]}`,
  /** A person gave the task to an executor and stays responsible for it. The executor by the name it has on the page. */
  handedTo: (name: string) => workNamed('交给', name, '去做'),
  /** The scheduler handed the Being its next task. */
  nextUp: (title: string) => `接着做下一件：${title}`,
  /** Who is responsible from now on. `name` is what the owner is called; nobody is 「待认领」. */
  ownerNow: (kind: WorkOwnerKind, name?: string) => kind === 'unclaimed' ? `放回${workOwnerKinds.unclaimed}，等人来接` : workNamed('改由', name || workOwnerKinds[kind], '负责'),
  /** A person did something to a goal on the page: 「目标标记完成：官网改版上线」. */
  goalChanged: (what: keyof typeof workHumanChanges.goal, title: string) => `${workHumanChanges.goal[what]}：${title}`,
  /** Who moves a goal on from now on. Nobody is 「先放着」. */
  goalOwner: (owner: Pick<WorkOwner, 'kind' | 'id' | 'display'>) => owner.kind === 'unclaimed' ? '先放着，还没有人推进' : workNamed('由', owner.display || owner.id || workOwnerKinds[owner.kind], '推进'),
  /** Under a goal a person made and gave to nobody, for the Being that reads the update: it may ask, and does not start. */
  goalUnclaimed: '要不要接，在对话里问一句，不要自己开工。',
  /** A dispatch a person allowed did not start. What sending it again unchanged means, and what happens otherwise. */
  resendUnchanged: '原样是指同一个执行器、同一条指令、touches 不比上次多：这样再派不用再问人。换了执行器或指令、多报了条目，照常要先问人。',
  /** A Being registered a directory as a project. Only the last part of the path is said: the whole path is in `project`. */
  projectRegistered: (directory: string) => `Being 登记了项目目录：${directory.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || directory}`,
} as const;

/** `sceneId` is the Being chat an action came from; reports about the item go back to that chat. */
export interface WorkEventActor { kind: 'human' | 'being' | 'system'; id?: string; display?: string; sceneId?: string }
/** Why an event wakes the Being, and whether the report got through. Events without one are progress and stay silent. */
export interface WorkEventWake {
  class: 'needs_you' | 'delivery_ready' | 'failure';
  /** The Being chat the report goes to. */
  sceneId?: string;
  /** When Portal accepted the report, when the client's scheduler took the telling on itself, or when the Being took the chat message about a lost built-in run. An event is reported once. */
  at?: number;
  error?: string;
  retryAt?: number;
}
/** What a person did on the page to a goal or a task, as the update about it names it. */
export const workHumanChanges = {
  goal: {
    created: '新建目标', edited: '改了目标', done: '目标标记完成', reopened: '重新打开目标', owner: '目标换了负责人',
    archived: '归档目标', unarchived: '取消归档目标', deleted: '删除目标',
  },
  task: { created: '新建任务', cancelled: '取消任务', reopened: '重新打开任务', owner: '任务换了负责人' },
} as const;
export type WorkHumanChange = 'created' | 'edited' | 'done' | 'reopened' | 'owner' | 'cancelled' | 'archived' | 'unarchived' | 'deleted';
/**
 * `goal` and `task` are what a person did on the page: `ref` is the goal or the task, `by` is `human`, and `what` is the
 * change. Such an update is the record of it, which the Being reads with `@work events`; it wakes the Being only when
 * the goal or the task is the Being's after the change.
 */
export interface WorkEventCause {
  kind: 'run' | 'delivery' | 'decision' | 'owner' | 'human' | 'system' | 'goal' | 'task';
  ref?: string;
  by?: 'human';
  what?: WorkHumanChange;
}
/** The update a person's change on the page wrote. */
export const workHumanCause = (kind: 'goal' | 'task', ref: string, what: WorkHumanChange): WorkEventCause => ({ kind, ref, by: 'human', what });
export interface WorkEvent {
  /** Increases by one per Being endpoint, starts at 1 and is never reused. */
  seq: number;
  /** Appending the same ID again returns the saved event. */
  id: string;
  type: WorkEventType;
  at: number;
  workId?: string;
  runId?: string;
  deliveryVersion?: number;
  actor: WorkEventActor;
  source: WorkSource;
  cause?: WorkEventCause;
  title: string;
  detail?: string;
  /** When the person read it. */
  readAt?: number;
  /** When the Being acknowledged it. */
  beingReadAt?: number;
  wake?: WorkEventWake;
  /** `owner_changed`, a `work_created` whose creator is its owner from the start, and `goal_created` or a `goal_updated` that changed who moves the goal on: who the owner is from this event on. */
  owner?: Pick<WorkOwner, 'kind' | 'id'>;
  /** `run_started`: who asked for the run, when a person or a Being did. `threshold_passed`: the person who pressed 「开始」. */
  requestedBy?: Pick<WorkEventActor, 'kind' | 'id'>;
  /** `turn_ended`: where the item was said to go. `run_finished` of a run the Being did itself and did not finish: where it said the item goes, which is how the run ended. */
  outcome?: WorkEndOutcome;
  /** `run_finished`, `run_failed_to_start`: what is known of the failure from a field (`WorkFailure`). Whoever shows the update, the page or a Being that reads it back, tells it from this field and never from the words. */
  failure?: WorkFailure;
  /** `turn_ended` with `putback`: the owner gave the item to someone else, and nobody is responsible from this update on. */
  handoff?: 'any';
  /** `turn_ended` with `waiting` or `ask`: what is waited for. */
  handle?: WorkWaitHandle;
  /** `turn_ended` with `done`: the verdicts the completion rests on, one per check. */
  verdictIds?: string[];
  /** `verdict_recorded`: how the check was judged. */
  result?: WorkVerdictResult;
  /** `schedule_next`: the line of the order (D6) that put the item first: 1 someone waits, 2 priority, 4 due date, 5 first come, 6 the ID; 0 when it was the only one ready. */
  rule?: number;
  /** `settings_changed`: which setting, and its value before and after. */
  setting?: { key: string; from: number; to: number };
  /** `settings_changed`: the word that was added to or removed from the keywords of an entry. */
  keyword?: { touch: WorkTouch; word: string; change: 'added' | 'removed' };
  /** `project_registered`: the project and its directory. */
  project?: { id: string; directory: string };
  /** The threshold events: the entries, and what the event is about. */
  threshold?: { touches: WorkTouch[]; hits?: WorkThresholdHit[]; reason?: string; rules?: string[]; decisions?: string[] };
}

/** The seven state words, listed in the order a board shows them. */
export const workUiStates = {
  waiting_you: '等你',
  waiting_others: '等别人',
  waiting_check: '等你检查',
  doing: '在做',
  queued: '排队中',
  done: '已做完',
  cancelled: '已取消',
} as const;
export type WorkUiState = keyof typeof workUiStates;
/** Where a board puts each state: whoever is waited for first, items that have ended last. */
export const workUiStateOrder: Record<WorkUiState, number> = { waiting_you: 0, waiting_others: 1, waiting_check: 2, doing: 3, queued: 4, done: 5, cancelled: 6 };
export type WorkNextActor = 'you' | 'being' | 'executor' | 'nobody';

/** What `workItemState` derives for an item. The page and a Being read the same four values. */
export interface WorkItemState {
  uiState: WorkUiState;
  nextActor: WorkNextActor;
  /** One sentence on why the item is in this state. */
  stateReason: string;
  /**
   * The state word to show. It is `workUiStates[uiState]`, except a queued item nobody owns: that word is 待认领,
   * the same one the page shows. `@task board` reads this field and does not invent a second word.
   */
  label: string;
  /** The item is where it is because of a failure that is known from a field: its last run was lost or its executor is not signed in, or its newest start never got to a run. */
  failure?: WorkFailure;
}

/** What Work adds when it returns an item: the state, its word, the next actor and the reason are derived here, never in the page. */
export interface WorkItemView extends WorkItem, WorkItemState {
  criteriaCount: number;
  verdictSummary: WorkVerdictSummary;
}

export interface WorkStateInput {
  /** The item's runs, oldest first. Queued and running ones are active; the last one tells whether the item failed. */
  runs?: readonly { status: string; error?: string; at?: number; lost?: boolean; failure?: WorkFailure }[];
  verdicts?: readonly WorkVerdict[];
  /** Defaults to the item's own waiting. */
  waiting?: WorkWaiting | null;
}

export function workLatestDelivery(item: Pick<WorkItem, 'latestDelivery' | 'executions'>): WorkDeliveryRef | undefined {
  if (item.latestDelivery) return item.latestDelivery;
  const run = item.executions?.filter(row => row.deliveryVersion).sort((a, b) => a.deliveryVersion! - b.deliveryVersion!).at(-1);
  return run && { version: run.deliveryVersion!, resultId: run.resultId, runId: run.taskId, at: run.at, ...(run.files ? { files: run.files } : {}) };
}

/** Each criterion with its newest verdict on the latest delivery. Verdicts on older deliveries do not carry over. */
export function workCriterionResults(item: Pick<WorkItem, 'criteria' | 'latestDelivery' | 'executions'>, verdicts: readonly WorkVerdict[] = []) {
  const version = workLatestDelivery(item)?.version;
  return (item.criteria || []).map((criterion, index) => {
    const verdict = verdicts.filter(row => row.criterionId === criterion.id && row.deliveryVersion === version).at(-1);
    return { criterion, number: index + 1, verdict, result: verdict?.result || 'pending' as WorkVerdictResult };
  });
}

export function workVerdictSummary(item: Pick<WorkItem, 'criteria' | 'latestDelivery' | 'executions'>, verdicts: readonly WorkVerdict[] = []): WorkVerdictSummary {
  const summary = { pass: 0, return: 0, pending: 0, not_run: 0, undeterminable: 0, total: item.criteria?.length || 0 };
  for (const { result } of workCriterionResults(item, verdicts)) summary[result]++;
  return summary;
}

/** The results that are a judgement and not a pass. They are counted and worded apart, and all three leave the item to be done again. */
export const workUnpassedResults = { return: '被退回', not_run: '没跑成', undeterminable: '判不了' } as const;

/**
 * Whether the evidence of a verdict holds something another reader can check again. One of three is enough: a command with
 * its exit code (`exit`, 退出码), a file with its hash (`sha256`, or 64 hex digits), or the number of a receipt
 * (a job, run, message or task ID). The rule is deliberately narrow: "看过了，没问题" is a claim, not evidence.
 */
export function checkableEvidence(text: string): boolean {
  // `exit` as a word of its own or the tail of a name (EXIT=0, exit_code), not the inside of another word (complexity).
  if (/(?<![a-z])exit/i.test(text) || text.includes('退出码')) return true;
  if (/sha-?256/i.test(text) || /(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/i.test(text)) return true;
  // A receipt number: job_…, run-…, msg_…, sub_…, agent_…, task_…, or "run id: …". The ID needs a digit, so "run-time" is not one.
  return /(?<![a-z0-9])(?:job|run|msg|message|task|sub|agent)[_-](?=[a-z0-9_-]*\d)[a-z0-9_-]+/i.test(text)
    || /(?<![a-z])(?:job|run|msg|message|task)[ _-]?id\s*[:：=#]?\s*(?=[a-z0-9_-]*\d)[a-z0-9_-]+/i.test(text);
}

/**
 * A run that ended without finishing its work. A run does not end the item it belongs to: a cancelled run leaves the item
 * open like a failed one. An item closes when a person confirms or cancels it, or when its owner ends it as done.
 */
export const workFailedRuns = { failed: '失败', timeout: '超时', budget_exhausted: '预算用尽', interrupted: '中断', cancelled: '被取消' } as const;
/**
 * How the reason of an item whose last round failed begins. The executor's own error follows it unchanged, or `workNoError`
 * when it gave none, so whoever shows the sentence can tell the executor's words from ours.
 */
export const workFailedLead = (status: keyof typeof workFailedRuns) => `上一轮${workFailedRuns[status]}：`;
export const workNoError = '执行器没有给出错误信息';

/**
 * The only place that derives an item's state, who has to move and why. An item stores no state of its own: this reads
 * the close, the wait, the runs, the deliveries and the verdicts. The order of the checks is the contract:
 * 已取消 > 等你 > 等别人 > 等你检查 > 已做完 > 在做 > 排队中.
 *
 * The first five are read from what was recorded: a cancel, then the wait someone set (等你, 等别人, 等你检查), then a
 * confirmed completion. 在做 is a run that is queued or running. With no run in flight, what the last run left decides:
 * a failure with no newer delivery is 等你, or 在做 when a Being owns the item (失败 is not a state word), a delivery with unjudged checks is 等你检查, a delivery
 * whose checks all passed is 等你 until a person confirms, or 在做 when a Being owns the item: the Being still has to end
 * it as done, and no person is waited for. Everything else is 排队中: nobody is working on it and it waits
 * for nobody. That covers an item that was never started, one whose returned checks wait for a redo, and one that has no
 * check and therefore cannot start. One exception: an item with no check that a rule, a wake-up or a handoff, tried to
 * start by itself (`workNoCheckStop`) is 等你 when a person owns it, because the rule stopped and the person has to add a
 * check and open it again. A Being that owns it reads the same reason as 排队中, its own move. An item nobody owns waits
 * for nobody: the state is queued and the word is 待认领, on the page and in `@task board`. Once the item has a check the reason goes on saying that the rule is still
 * stopped (`workRuleStopped`), until the rule is opened again.
 *
 * Two things `@work end` adds. A wait for a run of the item itself is not a wait for somebody else: the run tells the
 * state (在做 while it is out, then what it left). And an item its owner put back is 排队中 until something is run or
 * delivered after that, whatever the last run left: putting it back says nobody is on it and it waits for nobody.
 *
 * The word follows whoever moves next. A wait for a person's check is over once no check of the latest delivery is left
 * to look at, and what the checks say decides from there. A failed run of an item a Being owns is 在做: the Being decides
 * whether to run it again or to ask, and no person is waited for.
 *
 * The owner is a person, a Being or nobody, never an executor. Who is doing the work is read from the runs: `executor`
 * as the next actor means a run is out (or a redo is due), and a run the Being does itself (`workSelfRun`) is the Being's
 * move. A run whose executor went silent past the grace period comes in as a failed run marked `lost`.
 */
type WorkStateRead = { state: WorkUiState; nextActor: WorkNextActor; reason: string; failure?: WorkFailure;
  /** Nobody is on the item and nothing is waited for: it is 排队中, or its last run failed. A start that never reached the executor is what such an item says. */
  idle?: true };
function workState(item: WorkItem, input: WorkStateInput = {}): WorkStateRead {
  const read = workStateStalled(item, input, workStateRead(item, input));
  return item.criteria?.length && !item.closed && workRuleStoppedOn(item) ? { ...read, reason: `${read.reason}；${workRuleStopped}` } : read;
}
/**
 * The newest start of the item never got to a run, and the client knows why for itself (`WorkLaunch.failure`): it could
 * not reach the executor, or the executor did not answer in time. While nothing happened after it, no run, no delivery
 * and no account of where the item goes, that is why the item is where it is. The state word and who moves next stay
 * what they were: whoever started it has to try again.
 */
function workStateStalled(item: WorkItem, { runs = [] }: WorkStateInput, read: WorkStateRead): WorkStateRead {
  const launch = item.launches?.at(-1);
  if (!read.idle || launch?.status !== 'failed' || !launch.failure) return read;
  const since = Math.max(runs.at(-1)?.at ?? 0, workLatestDelivery(item)?.at ?? 0, item.lastEnd?.at ?? 0);
  return (launch.failedAt ?? 0) >= since ? { ...read, reason: `${workNotStartedLead}${workFailureSentence(launch.failure)}`, failure: launch.failure } : read;
}
function workStateRead(item: WorkItem, { runs = [], verdicts = [], waiting: given = item.waiting }: WorkStateInput): WorkStateRead {
  const owner = item.owner;
  if (item.closed?.outcome === 'cancelled') return { state: 'cancelled', nextActor: 'nobody', reason: '任务已取消' };
  const delivery = workLatestDelivery(item);
  const results = workCriterionResults(item, verdicts);
  const waiting = given?.handle?.kind === 'run' || (given?.kind === 'human_check' && delivery && !results.some(row => row.result === 'pending')) ? undefined : given;
  const waitingFor = waiting && `${workWaitingKinds[waiting.kind]}${[waiting.on, waiting.detail].some(Boolean) ? '：' + [waiting.on, waiting.detail].filter(Boolean).join('，') : ''}`;
  if (waiting?.kind === 'human_decision' || waiting?.kind === 'authorization') return { state: 'waiting_you', nextActor: 'you', reason: waitingFor! };
  if (waiting?.kind === 'external' || waiting?.kind === 'resource' || waiting?.kind === 'schedule') return { state: 'waiting_others', nextActor: 'nobody', reason: waitingFor! };
  if (waiting?.kind === 'human_check') return { state: 'waiting_check', nextActor: 'you', reason: waitingFor! };
  if (item.closed?.outcome === 'done') return { state: 'done', nextActor: 'nobody', reason: '已做完' };
  const active = runs.find(run => run.status === 'running' || run.status === 'queued');
  // A run the Being does itself is the Being's move, not an executor's.
  if (active) return workSelfRun(item.activeRun?.taskId)
    ? { state: 'doing', nextActor: 'being', reason: `${owner?.display || owner?.id || 'Being'} 自己在做` }
    : { state: 'doing', nextActor: 'executor', reason: active.status === 'queued' ? '已经派出去，等执行器开始' : '执行器正在做' };
  const last = runs.at(-1);
  const putback = item.lastEnd?.outcome === 'putback' ? item.lastEnd : undefined;
  if (putback && putback.at >= Math.max(last?.at ?? 0, delivery?.at ?? 0))
    return { state: 'queued', nextActor: owner?.kind === 'being' ? 'being' : owner?.kind === 'human' ? 'you' : 'nobody', idle: true,
      reason: `${workPutBackLeads[putback.handoff && owner?.kind === 'unclaimed' ? 'handedOver' : 'kept']}：${putback.reason || '没写理由'}` };
  // A failed run with no newer delivery needs someone to decide: the Being that owns the item, or else a person. A delivery registered after it takes over.
  if (last && Object.hasOwn(workFailedRuns, last.status) && (!delivery || delivery.at <= (last.at ?? Infinity))) {
    // A run that was called lost is one the client could not reach. Any other failure is what its executor answered, and has a mark only where its record said why in a field.
    const failure = last.lost ? { failure: workUnreachable } : last.failure ? { failure: last.failure } : {};
    return owner?.kind === 'being'
      ? { state: 'doing', nextActor: 'being', idle: true, ...failure, reason: `${last.lost ? `上一次执行失联（${last.error}）` : '上一轮执行失败'}，等 ${owner.display || owner.id || 'Being'} 决定重跑还是要问` }
      : { state: 'waiting_you', nextActor: 'you', idle: true, ...failure, reason: `${workFailedLead(last.status as keyof typeof workFailedRuns)}${last.error?.trim() || workNoError}` };
  }
  // A rule tried to start it and stopped for want of a check. It no longer tries, so someone has to add a check and open it
  // again: the Being that owns the item, or the person who does. An item nobody owns waits for nobody, and says it is unclaimed.
  if (!item.criteria?.length && workRuleStoppedOn(item))
    return owner?.kind === 'being' ? { state: 'queued', nextActor: 'being', reason: workNoCheckStop }
      : owner?.kind === 'human' ? { state: 'waiting_you', nextActor: 'you', reason: workNoCheckStop }
      : { state: 'queued', nextActor: 'nobody', reason: `${workNoCheckStop}；${workOwnerKinds.unclaimed}，还没有人负责` };
  if (delivery) {
    if (!results.length) return { state: 'waiting_check', nextActor: 'you', reason: `第 ${delivery.version} 版成果已就绪，等你检查` };
    const pending = results.filter(row => row.result === 'pending').length;
    if (pending) return { state: 'waiting_check', nextActor: 'you', reason: `第 ${delivery.version} 版成果还有 ${pending} 条检查没看` };
    // Returned, not run and undeterminable are told apart in the reason. None of them is a pass, so the item goes back to be done again.
    const unpassed = (Object.keys(workUnpassedResults) as (keyof typeof workUnpassedResults)[]).map(result => {
      const rows = results.filter(row => row.result === result);
      return rows.length ? `第 ${rows.map(row => row.number).join('、')} 条${workUnpassedResults[result]}` : '';
    }).filter(Boolean);
    // A fully passed delivery of an item a Being owns is the Being's to end as done: it is still 在做, and the Being moves next.
    // Any other one waits for a person to confirm.
    if (!unpassed.length) return owner?.kind === 'being'
      ? { state: 'doing', nextActor: 'being', reason: `全部检查已通过，等 ${owner.display || owner.id || 'Being'} 交代做完` }
      : { state: 'waiting_you', nextActor: 'you', reason: '全部检查已通过，等你确认完成' };
    return { state: 'queued', nextActor: owner?.kind === 'being' ? 'being' : 'executor', idle: true, reason: `${unpassed.join('，')}，等重做` };
  }
  // Not started. Whoever owns the item has to move.
  if (!item.criteria?.length)
    return { state: 'queued', nextActor: owner?.kind === 'being' ? 'being' : owner?.kind === 'human' ? 'you' : 'nobody', reason: '还没有检查项，不能开工' };
  if (owner?.kind === 'human') return { state: 'queued', nextActor: 'you', idle: true, reason: '你负责，还没有开始' };
  if (owner?.kind === 'being') return { state: 'queued', nextActor: 'being', idle: true, reason: `${owner.display || owner.id || 'Being'} 负责，还没有开始` };
  return { state: 'queued', nextActor: 'nobody', idle: true, reason: '还没有人认领' };
}

/** The state, its word, who has to move and why, derived once. The task service puts these on every item it returns. */
/** The word of a state. A queued item nobody owns reads 待认领; every other state reads its own word. */
export function workStateLabel(state: WorkUiState, owner?: { kind: string }) {
  return state === 'queued' && (!owner || owner.kind === 'unclaimed') ? workOwnerKinds.unclaimed : workUiStates[state];
}
export function workItemState(item: WorkItem, input?: WorkStateInput): WorkItemState {
  const { state, nextActor, reason, failure } = workState(item, input);
  return { uiState: state, nextActor, stateReason: reason, label: workStateLabel(state, item.owner), ...(failure ? { failure } : {}) };
}
export function workUiState(item: WorkItem, input?: WorkStateInput): WorkUiState { return workState(item, input).state; }
export function workNextActor(item: WorkItem, input?: WorkStateInput): WorkNextActor { return workState(item, input).nextActor; }
/** Why the item is in its state, in one sentence. The page and a Being's resume both show this text. */
export function workStateReason(item: WorkItem, input?: WorkStateInput): string { return workState(item, input).reason; }

export interface WorkLaunch {
  id: string;
  sceneId: string;
  status: 'starting' | 'started' | 'failed' | 'unconfirmed';
  taskId?: string;
  error?: string;
  /** With `failed`: the client itself could not reach the executor or got no answer from it in time, and when it knew. A start the executor answered and turned down has none. */
  failure?: WorkFailure;
  failedAt?: number;
  /** The decision whose 「这次可以」 this launch goes ahead on. It is used up when the launch has started a run. */
  grant?: string;
  /** A person asked for this launch. When it has started a run, a question nobody answered about dispatching the item is withdrawn. */
  byPerson?: true;
  recovery?: { key: string; executor: string; submittedAt: number; planVersion: number; goalRevision?: WorkGoalRevision; promptHash: string; nativeId?: string; portalAdmission?: string };
}

export type WorkWakeupTrigger = { kind: 'children_done' } | { kind: 'task_done'; itemId: string } | { kind: 'at'; at: number };
export type WorkRuleInput = { executor: string; instruction: string };
export interface WorkProjectRules { executor: string; handoff?: WorkRuleInput }
export interface WorkRule extends WorkRuleInput {
  id: string;
  sceneId: string;
  status: 'armed' | 'starting' | 'started' | 'failed';
  runId?: string;
  error?: string;
}

export interface WorkResult {
  id: string;
  taskId: string;
  sceneId: string;
  executor: string;
  status: 'done' | 'failed' | 'cancelled' | 'interrupted' | 'timeout' | 'budget_exhausted';
  title: string;
  summary: string;
  at: number;
  read?: boolean;
  delivered?: boolean;
  delivery?: { error: string; retryAt?: number };
  workItemId?: string;
  planVersion?: number;
  goalRevision?: WorkGoalRevision;
  deliveryVersion?: number;
  files?: WorkDeliveryFile[];
  /** Why the file list of an isolated run is incomplete: files left out, or the directory could not be read. */
  filesNote?: string;
  /** Written by the patrol, not by an executor: the run showed nothing for the whole grace period (`workLostReason`). */
  lost?: true;
  /** With `lost`: the client could not reach the executor, written by the patrol. Otherwise what the executor's adapter read in a field of the run's record (`not_signed_in`). Never taken from the words of a result. */
  failure?: WorkFailure;
  /** With `lost`: the run's processes could not be confirmed stopped. */
  sideEffectsMayRemain?: true;
}

export const workDeliveryInstruction = '在最终回复中，用 Markdown 文件链接列出本轮实际交付的文件。路径含空格或括号时用尖括号包裹；引用其他任务的文件时只写文件名。';
export const workContinuationContext = '\n\n当前任务要求（仅作本轮工作背景）\n';

export function workTaskRequirements(item: WorkPlanFields) {
  return [item.goal && `任务目标：${item.goal}`, item.specification && `规格：${item.specification}`,
    item.acceptanceCriteria?.length && `验收标准：\n${item.acceptanceCriteria.map(value => `- ${value}`).join('\n')}`].filter(Boolean).join('\n\n');
}

// The full text for runs originally sent before Work stopped appending project context.
export function legacyWorkPlanPrompt(item: WorkPlanFields, goal?: Pick<WorkGoal, 'version' | 'title' | 'outcome' | 'acceptanceCriteria'>) {
  const context = [goal && [`所属长期目标（v${goal.version}）：${goal.title}`, goal.outcome,
    goal.acceptanceCriteria.length && `长期目标的验收条件：\n${goal.acceptanceCriteria.map(value => `- ${value}`).join('\n')}`].filter(Boolean).join('\n'),
    workTaskRequirements(item)].filter(Boolean);
  return context.length ? [...context, workDeliveryInstruction].join('\n\n') : '';
}

export const workPlanVersionHeader = 'X-Work-Plan-Version';
export function workPlanVersionToken(version: number, goal?: WorkGoal) {
  return goal ? `${version}:${goal.id}:${goal.version}` : String(version);
}

export interface WorkResultPage {
  entries: WorkResult[];
  next: string;
  unread: number;
}
