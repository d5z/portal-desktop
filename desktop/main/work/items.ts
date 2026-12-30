import type { DeliveryArchive } from './deliveries';
import { WorkRequests, type WorkAdmission } from './requests';
import { t } from '../locales/work';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { writeWorkJson } from './persist';
import type { RunReceipt, RunSubmission } from './runs/requests';
import {
  hasWorkChoices,
  newWorkGoalFields,
  workLatestDelivery,
  workPrerequisites,
  workPriorities,
  workRunQuestions,
  workStages,
  type WorkBlocker,
  type WorkGoal,
  type WorkGoalFields,
  type WorkGoalRevision,
  type WorkItem,
  type WorkItemFields,
  type WorkPlanVersion,
  type WorkResult,
} from '../../shared/work/domain';
import type { WorkSplitRecord, SubmittedWorkSplit } from '../../shared/work/split';
import { workGoalId, workRequestId } from '../../shared/work/location';
import { AgentError } from '../agent-bridge/protocol';

export function reviewFollowUp(startedAt: number, planVersion: number) {
  return { planVersion, dueAt: startedAt + 15 * 60_000 };
}

function migrateRunPolicy(row: {
  runPolicy?: WorkResult['runPolicy'];
  codexPolicy?: {
    inherited: boolean;
    approvalsReviewer: string;
    approvalPolicy: string;
    sandbox: string;
    networkAccess: boolean;
  };
}) {
  if (!row.codexPolicy) return;
  const { inherited, approvalsReviewer, approvalPolicy, sandbox, networkAccess } = row.codexPolicy;
  row.runPolicy ??= {
    ...(inherited && { inheritedFrom: 'Codex' }),
    reviewer: approvalsReviewer === 'user' ? 'manual' : 'automatic',
    approvalPolicy,
    sandbox,
    networkAccess,
  };
  delete row.codexPolicy;
}

export interface PendingWorkResult {
  deliveryDirectory?: string;
  runPolicy?: WorkResult['runPolicy'];
  taskId: string;
  sceneId: string;
  expectedTurn?: string;
  offlineNotified?: boolean;
  requestId?: string;
  message: string;
  submittedAt: number;
  planVersion?: number;
  goalRevision?: WorkGoalRevision;
  deferCallback?: boolean;
}
export interface WorkData {
  runRequests?: Record<string, RunReceipt>;
  creations?: Record<string, { id: string; fingerprint: string }>;
  splits?: WorkSplitRecord[];
  blockers?: WorkBlocker[];
  goals?: WorkGoal[];
  // Commit removals with their tasks before the next project or import refresh.
  removedGoalIds?: string[];
  removedProjects?: Array<{ id: string; directory: string }>;
  projectNames?: Record<string, string>;
  items: WorkItem[];
  results: WorkResult[];
  pending: PendingWorkResult[];
  nativeSessionIds?: string[];
  removedItemRunIds?: string[];
  hiddenProjectSessionIds?: string[];
  since: number;
}

export function linkWorkChatSource(
  target: Pick<WorkItem, 'sourceSceneId' | 'chatSource' | 'chatUpdates'>,
  source: WorkItem['chatSource'],
) {
  if (!source) return;
  // A later update cannot stand in for a missing original message.
  if (!target.chatSource && !target.sourceSceneId) {
    target.chatSource = source;
    target.sourceSceneId = source.sceneId;
    return;
  }
  const matches = (row: NonNullable<WorkItem['chatSource']>) =>
    row.seq === source.seq && row.sceneId === source.sceneId;
  if ((target.chatSource && matches(target.chatSource)) || target.chatUpdates?.some(matches))
    return;
  (target.chatUpdates ??= []).push(source);
}

export function managedNativeSessions(data: WorkData) {
  const runs = [...data.items.flatMap((item) => item.runIds), ...(data.removedItemRunIds || [])];
  return new Set([
    ...(data.nativeSessionIds || []),
    ...runs.filter((id) => id.startsWith('agent_')),
  ]);
}

export function nativeSourceScenes(data: WorkData) {
  const scenes = new Map<string, string>();
  for (const row of [...data.results, ...data.pending]) {
    if (row.taskId.startsWith('agent_') && row.sceneId && !scenes.has(row.taskId))
      scenes.set(row.taskId, row.sceneId);
  }
  return scenes;
}

function workGoalIds(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((id) => typeof id === 'string' && workGoalId.test(id)))
    throw new AgentError(t('invalidGoalId'), 400);
  return [...new Set(value)];
}

export function requireWorkGoals(data: WorkData, ids: readonly string[] | undefined) {
  if (ids?.some((id) => !data.goals?.some((goal) => goal.id === id)))
    throw new AgentError(t('linkedGoalMissing'), 404);
}

export function workItemFields(
  input: unknown,
  modelSelection: WorkItemFields['modelSelection'],
): WorkItemFields {
  const body = input as Partial<WorkItemFields> | null;
  if (
    !body ||
    typeof body.title !== 'string' ||
    !body.title.trim() ||
    body.title.length > 200 ||
    typeof body.description !== 'string' ||
    Buffer.byteLength(body.description) > 15000 ||
    (body.notifyBeing !== undefined && typeof body.notifyBeing !== 'boolean') ||
    (body.useWorkDirectory !== undefined && typeof body.useWorkDirectory !== 'boolean') ||
    (body.useWorkDirectory && body.isolated) ||
    (body.isolated !== undefined && typeof body.isolated !== 'boolean') ||
    typeof body.projectId !== 'string' ||
    typeof body.executor !== 'string' ||
    typeof body.stage !== 'string' ||
    !Object.hasOwn(workStages, body.stage) ||
    typeof body.priority !== 'string' ||
    !Object.hasOwn(workPriorities, body.priority) ||
    !Array.isArray(body.labels) ||
    body.labels.length > 20 ||
    !body.labels.every((label) => typeof label === 'string' && label.length <= 40) ||
    typeof body.dueDate !== 'string' ||
    (body.dueDate &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(body.dueDate) ||
        !Number.isFinite(Date.parse(body.dueDate)) ||
        new Date(body.dueDate).toISOString().slice(0, 10) !== body.dueDate)) ||
    typeof body.parentId !== 'string'
  )
    throw new AgentError(t('invalidTaskFields'), 400);
  if (
    body.goal !== undefined &&
    (typeof body.goal !== 'string' || Buffer.byteLength(body.goal) > 2000)
  )
    throw new AgentError(t('goalLength'), 400);
  if (
    body.specification !== undefined &&
    (typeof body.specification !== 'string' || Buffer.byteLength(body.specification) > 5000)
  )
    throw new AgentError(t('specificationLength'), 400);
  if (
    body.acceptanceCriteria !== undefined &&
    (!Array.isArray(body.acceptanceCriteria) ||
      body.acceptanceCriteria.length > 20 ||
      !body.acceptanceCriteria.every(
        (value) => typeof value === 'string' && Buffer.byteLength(value) <= 400,
      ))
  )
    throw new AgentError(t('criteriaLength'), 400);
  return {
    title: body.title.trim(),
    description: body.description.trim(),
    projectId: body.projectId,
    executor: body.executor,
    ...(body.goalIds === undefined ? {} : { goalIds: workGoalIds(body.goalIds) }),
    ...(body.notifyBeing === undefined ? {} : { notifyBeing: body.notifyBeing }),
    ...(body.useWorkDirectory === undefined ? {} : { useWorkDirectory: body.useWorkDirectory }),
    ...(body.isolated === undefined ? {} : { isolated: body.isolated }),
    ...(body.goal === undefined ? {} : { goal: body.goal.trim() }),
    ...(body.specification === undefined ? {} : { specification: body.specification.trim() }),
    ...(body.acceptanceCriteria === undefined
      ? {}
      : {
          acceptanceCriteria: body.acceptanceCriteria.map((value) => value.trim()).filter(Boolean),
        }),
    // Keep the field order used by persisted creation fingerprints.
    ...(modelSelection === undefined ? {} : { modelSelection }),
    stage: body.stage,
    priority: body.priority,
    labels: [...new Set(body.labels.map((label) => label.trim()).filter(Boolean))],
    dueDate: body.dueDate,
    parentId: body.parentId,
  };
}

export interface WorkSplitSource {
  id: string;
  sceneId: string | null;
  quote?: unknown;
}

export function checkWorkDependencyCycle(item: WorkItem, items: WorkItem[]) {
  const visited = new Set<string>();
  const path: WorkItem[] = [];
  const visit = (current: WorkItem) => {
    if (visited.has(current.id)) return;
    visited.add(current.id);
    path.push(current);
    for (const dependency of workPrerequisites(current, items)) {
      if (dependency.id === item.id)
        throw new AgentError(
          t('circularDependencyValue', {
            value: [...path, item].map((row) => row.title).join(' → '),
          }),
          409,
        );
      visit(dependency);
    }
    path.pop();
  };
  visit(item);
}

type CreationKind = 'goal' | 'work' | 'notes' | 'questions';
function creationKey(kind: CreationKind, scene: string | undefined, requestId: unknown) {
  if (typeof requestId !== 'string' || !workRequestId.test(requestId))
    throw new AgentError(t('createRequestId'), 400);
  return JSON.stringify([kind, scene || '', requestId, null]);
}

export function creationRequest(
  kind: CreationKind,
  fields: object,
  scene: string | undefined,
  split: WorkSplitSource | undefined,
  requestId: unknown,
  sourceRef: unknown,
) {
  if (requestId === undefined && !split) return;
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([fields, split?.id, split?.quote, sourceRef]))
    .digest('hex');
  const key =
    requestId === undefined
      ? JSON.stringify([kind, scene || '', null, fingerprint])
      : creationKey(kind, scene, requestId);
  return { key, fingerprint };
}

export function savedCreation(data: WorkData, request: ReturnType<typeof creationRequest>) {
  if (!request) return;
  const saved = data.creations?.[request.key];
  if (saved && saved.fingerprint !== request.fingerprint)
    throw new AgentError(t('createRequestConflict'), 409);
  return saved?.id;
}

// Keep the receipt in the same write as the object, even after its later deletion.
function reserveCreation(
  data: WorkData,
  kind: 'goal' | 'work',
  request: ReturnType<typeof creationRequest>,
) {
  const id = kind + '_' + randomUUID();
  if (request) (data.creations ??= {})[request.key] = { id, fingerprint: request.fingerprint };
  return id;
}

export function linkWorkSplit(
  data: WorkData,
  source: WorkSplitSource | undefined,
  targetId: string,
) {
  if (!source) return;
  const record = data.splits?.find((row) => row.id === source.id && row.sceneId === source.sceneId);
  if (!record) throw new AgentError(t('splitRecordMissing'), 400);
  const { quote } = source;
  if (
    quote !== undefined &&
    (typeof quote !== 'string' ||
      !quote.trim() ||
      quote.length > 2000 ||
      !record.body.includes(quote))
  )
    throw new AgentError(t('quoteRequirements'), 400);
  if (!record.targetIds.includes(targetId)) record.targetIds.push(targetId);
  if (typeof quote === 'string') return { splitId: record.id, text: quote };
}

export function newWorkItem(
  id: string,
  fields: WorkItemFields,
  now: number,
  source: WorkPlanVersion['source'],
  sceneId?: string,
): WorkItem {
  return {
    ...fields,
    ...(sceneId && { sourceSceneId: sceneId }),
    id,
    createdAt: now,
    updatedAt: now,
    runIds: [],
    artifacts: [],
    notes: [],
    planHistory: [workPlanVersion(fields, 1, now, source)],
  };
}

export function recordPlanChange(
  item: WorkItem,
  fields: WorkItemFields,
  at: number,
  source: WorkPlanVersion['source'],
) {
  const version = item.planHistory?.at(-1)?.version || 1;
  const before = workPlanVersion(item, version, at, source);
  const after = workPlanVersion({ ...item, ...fields }, version, at, source);
  if (JSON.stringify(before) === JSON.stringify(after)) return false;
  (item.planHistory ??= [workPlanVersion(item, 1, item.createdAt, 'user')]).push({
    ...after,
    version: version + 1,
  });
  return true;
}

export function workPlanVersion(
  fields: WorkItemFields,
  version: number,
  at: number,
  source: WorkPlanVersion['source'],
): WorkPlanVersion {
  return {
    version,
    at,
    source,
    title: fields.title,
    description: fields.description,
    ...(fields.role && { role: fields.role }),
    ...(fields.confirmedExcerpt && { confirmedExcerpt: fields.confirmedExcerpt }),
    goal: fields.goal || '',
    specification: fields.specification || '',
    acceptanceCriteria: fields.acceptanceCriteria || [],
  };
}

export function saveWorkGoal(
  data: WorkData,
  id: string | undefined,
  input: unknown,
  source?: WorkSplitSource,
  sceneId?: string,
  chatSource?: WorkItem['chatSource'],
) {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new AgentError(t('provideGoalProperties'), 400);
  const goals = (data.goals ??= []);
  const goal = goals.find((row) => row.id === id);
  if (id && !goal) throw new AgentError(t('goalNotFound'), 404);
  const fields = { ...(goal ?? newWorkGoalFields), ...input } as Partial<WorkGoalFields> & {
    expectedVersion?: number;
  };
  if (typeof fields.title !== 'string' || !fields.title.trim() || fields.title.length > 200)
    throw new AgentError(t('goalTitleLength'), 400);
  if (typeof fields.outcome !== 'string' || Buffer.byteLength(fields.outcome) > 2500)
    throw new AgentError(t('outcomeLength'), 400);
  if (!Array.isArray(fields.acceptanceCriteria) || fields.acceptanceCriteria.length > 12)
    throw new AgentError(t('goalCriteriaLimit'), 400);
  const invalidCriterion = fields.acceptanceCriteria.findIndex(
    (value) => typeof value !== 'string' || Buffer.byteLength(value) > 400,
  );
  if (invalidCriterion >= 0)
    throw new AgentError(t('criterionLength', { value: invalidCriterion + 1 }), 400);
  if (fields.status !== 'active' && fields.status !== 'done')
    throw new AgentError(t('invalidGoalStatus'), 400);
  const criteria = {
    title: fields.title.trim(),
    outcome: fields.outcome.trim(),
    acceptanceCriteria: fields.acceptanceCriteria.map((value) => value.trim()).filter(Boolean),
  };
  const status = fields.status;
  const at = Date.now();
  if (goal) {
    if (fields.expectedVersion !== undefined && fields.expectedVersion !== goal.version)
      throw new AgentError(t('goalUpdated'), 409);
    if (
      goal.title !== criteria.title ||
      goal.outcome !== criteria.outcome ||
      JSON.stringify(goal.acceptanceCriteria) !== JSON.stringify(criteria.acceptanceCriteria)
    )
      goal.history.push({ ...criteria, version: ++goal.version, at });
    linkWorkSplit(data, source, goal.id);
    linkWorkChatSource(goal, chatSource);
    Object.assign(goal, criteria, { status, updatedAt: at });
    return goal;
  }
  const payload = input as { request_id?: unknown; sourceRef?: unknown };
  const creation = creationRequest(
    'goal',
    { ...criteria, status },
    sceneId,
    source,
    payload.request_id,
    payload.sourceRef,
  );
  const savedId = savedCreation(data, creation);
  if (savedId) {
    const existing = goals.find((row) => row.id === savedId);
    if (!existing) throw new AgentError(t('originalGoalDeleted'), 410);
    return existing;
  }
  const created = {
    ...criteria,
    status,
    ...(sceneId && { sourceSceneId: sceneId }),
    ...(chatSource && { chatSource }),
    id: reserveCreation(data, 'goal', creation),
    version: 1,
    createdAt: at,
    updatedAt: at,
    history: [{ ...criteria, version: 1, at }],
  };
  linkWorkSplit(data, source, created.id);
  goals.push(created);
  return created;
}

export function linkWorkGoal(data: WorkData, id: string, goalId: unknown, add: boolean) {
  const [target] = workGoalIds([goalId]);
  const item = data.items.find((row) => row.id === id);
  if (!item) throw new AgentError(t('taskNotFound'), 404);
  requireWorkGoals(data, [target]);
  const goals = new Set(item.goalIds);
  if (add) goals.add(target);
  else goals.delete(target);
  item.goalIds = [...goals];
  return { id, goalIds: item.goalIds };
}

export class WorkItems {
  private loads = new Map<string, Promise<WorkData>>();
  private creating = new WorkRequests<WorkItem>(() => t('createRequestConflict'));
  private writing: Promise<unknown> = Promise.resolve();
  constructor(
    private directory: string,
    private onSaved?: (endpoint: string, previous: WorkData, current: WorkData) => void,
  ) {}
  private file(endpoint: string) {
    return path.join(this.directory, createHash('sha256').update(endpoint).digest('hex') + '.json');
  }
  read(endpoint: string) {
    let data = this.loads.get(endpoint);
    if (!data) {
      data = readFile(this.file(endpoint), 'utf8').then(
        (text) => {
          const saved = JSON.parse(text) as WorkData;
          saved.results.forEach(migrateRunPolicy);
          saved.pending.forEach(migrateRunPolicy);
          // Older clients also saved forms inferred from prose. Only tool receipts
          // stored the prompts alone in the summary, without the list of choices.
          for (const row of saved.blockers ?? []) {
            if (!row.inputRequest) continue;
            const { questions } = row.inputRequest;
            const run = saved.items.find((item) => item.id === row.itemId)?.executions?.at(-1);
            const turnId = row.inputTurnId ?? run?.resultId;
            const result = saved.results.findLast(
              (entry) => entry.taskId === row.taskId && (!turnId || entry.id === turnId),
            );
            if (
              (row.executor === 'codex' && !hasWorkChoices(questions)) ||
              result?.summary !== questions.map((q) => q.prompt).join('\n')
            )
              delete row.inputRequest;
          }
          for (const item of saved.items) {
            item.executions?.forEach(migrateRunPolicy);
            // Older clients turned an archive error into an input request. Keep
            // independent questions and unrelated blockers intact.
            const last = item.executions?.at(-1);
            if (
              item.stage === 'blocked' &&
              last?.status === 'done' &&
              last.needsInput &&
              !last.deliveryVersion &&
              !workRunQuestions(item).length
            ) {
              const result = saved.results.find((row) => row.id === last.resultId);
              const blocker = saved.blockers?.find((row) => row.itemId === item.id);
              if (
                result?.deliveryError &&
                !result.inputQuestions?.length &&
                (!blocker ||
                  (blocker.taskId === last.taskId &&
                    !blocker.inputRequest &&
                    blocker.reason === result.deliveryError.slice(0, 2000)))
              ) {
                delete result.needsInput;
                delete last.needsInput;
                last.deliveryError = result.deliveryError;
                item.stage = 'delivery_failed';
                (item.stageHistory ??= []).push({
                  from: 'blocked',
                  to: item.stage,
                  at: item.updatedAt,
                });
                if (blocker) saved.blockers = saved.blockers?.filter((row) => row !== blocker);
              }
            }
            const receipt = item.handoff?.callback;
            if (receipt?.startedAt && !receipt.followUp && item.stage === 'review') {
              const delivery = workLatestDelivery(item);
              if (delivery?.resultId === receipt.resultId)
                receipt.followUp = reviewFollowUp(receipt.startedAt, delivery.planVersion ?? 1);
            }
            // Earlier clients kept an accepted task closed when its requirements changed.
            const plan = item.planHistory?.at(-1);
            if (
              item.stage === 'done' &&
              plan &&
              item.acceptedPlanVersion !== undefined &&
              item.acceptedPlanVersion < plan.version
            ) {
              item.stage = 'review';
              (item.stageHistory ??= []).push({ from: 'done', to: 'review', at: plan.at });
            }
            // Older clients stored an empty activeRun when retry returned a tool envelope.
            if (item.activeRun && !item.activeRun.taskId) {
              delete item.activeRun;
              if (item.runPlans) delete item.runPlans.undefined;
              if (item.runGoals) delete item.runGoals.undefined;
            }
            if (item.stage === 'review' && workRunQuestions(item).length) {
              item.stage = 'blocked';
              (item.stageHistory ??= []).push({
                from: 'review',
                to: 'blocked',
                at: item.updatedAt,
              });
            }
          }
          for (const row of [...saved.items, ...(saved.goals || [])]) {
            if (row.chatSource && !row.sourceSceneId) row.sourceSceneId = row.chatSource.sceneId;
          }
          return saved;
        },
        (error) => {
          if (error.code !== 'ENOENT') throw error;
          return { items: [], results: [], pending: [], since: Date.now() };
        },
      );
      this.loads.set(endpoint, data);
    }
    return data;
  }
  async readAfterWrites(endpoint: string) {
    await this.writing;
    return this.read(endpoint);
  }
  update<T>(
    endpoint: string,
    change: (data: WorkData) => T,
    publish = true,
    archive?: DeliveryArchive,
  ) {
    const write = this.writing.then(async () => {
      const previous = await this.read(endpoint);
      const data = structuredClone(previous);
      const value = await change(data);
      const persist = () => writeWorkJson(this.file(endpoint), data);
      if (archive) await archive.commit(data.results, persist);
      else await persist();
      this.loads.set(endpoint, Promise.resolve(data));
      if (publish) this.onSaved?.(endpoint, previous, data);
      return value;
    });
    this.writing = write.catch(() => {});
    return write;
  }
  rememberNative(
    endpoint: string,
    taskId: string,
    pending?: Omit<PendingWorkResult, 'taskId'>,
    submission?: RunSubmission,
  ) {
    return this.update(endpoint, (data) => {
      data.nativeSessionIds = [...new Set([...(data.nativeSessionIds || []), taskId])];
      if (pending) data.pending.push({ taskId, ...pending });
      submission?.record(data, taskId, !!pending, pending?.expectedTurn);
    });
  }
  saveSplit(endpoint: string, sceneId: string, split: SubmittedWorkSplit) {
    const id = createHash('sha256')
      .update(JSON.stringify([sceneId, split]))
      .digest('hex')
      .slice(0, 24);
    return this.update(endpoint, (data) => {
      const records = (data.splits ??= []);
      if (!records.some((record) => record.id === id)) {
        records.push({
          id,
          sceneId,
          ...split,
          at: Date.now(),
          targetIds: split.scope ? [split.scope] : [],
        });
      }
      return id;
    });
  }
  creationAdmission(endpoint: string, scene: string | undefined, requestId: unknown) {
    const key = creationKey('work', scene, requestId);
    return this.creating.get(endpoint, key)?.admitted;
  }
  async creationStatus(endpoint: string, scene: string | undefined, requestId: unknown) {
    const key = creationKey('work', scene, requestId);
    const data = await this.read(endpoint);
    const receipt = data.creations?.[key];
    if (receipt) {
      return data.items.some((row) => row.id === receipt.id)
        ? { status: 'created', item_id: receipt.id }
        : { status: 'deleted' };
    }
    return { status: this.creating.get(endpoint, key) ? 'pending' : 'unknown' };
  }

  async create(
    endpoint: string,
    fields: WorkItemFields,
    source: WorkPlanVersion['source'] = 'user',
    split?: WorkSplitSource,
    sceneId?: string,
    checks?: {
      signal: AbortSignal;
      prepare(): Promise<WorkItem['chatSource']>;
      beforeCommit(): void;
    },
    requestId?: unknown,
    sourceRef?: unknown,
  ) {
    const request = creationRequest('work', fields, sceneId, split, requestId, sourceRef);
    const create = async (admission?: WorkAdmission) => {
      if (request) {
        const data = await this.read(endpoint);
        const savedId = savedCreation(data, request);
        if (savedId) {
          const item = data.items.find((row) => row.id === savedId);
          if (!item) throw new AgentError(t('originalTaskDeleted'), 410);
          return item;
        }
      }
      // External reads stay outside the ledger queue. Once admitted, finish the atomic write.
      const chatSource = checks ? await checks.prepare() : undefined;
      return this.update(endpoint, (data) => {
        checks?.beforeCommit();
        requireWorkGoals(data, fields.goalIds);
        if (data.removedProjects?.some((project) => project.id === fields.projectId))
          throw new AgentError(t('projectDeleted'), 409);
        if (
          fields.parentId &&
          !data.items.some(
            (item) => item.id === fields.parentId && item.projectId === fields.projectId,
          )
        )
          throw new AgentError(t('parentProjectMismatch'), 400);
        const id = reserveCreation(data, 'work', request);
        const excerpt = linkWorkSplit(data, split, id);
        const item = newWorkItem(
          id,
          excerpt ? { ...fields, confirmedExcerpt: excerpt } : fields,
          Date.now(),
          source,
          sceneId,
        );
        if (chatSource) item.chatSource = chatSource;
        data.items.push(item);
        admission?.admit();
        return item;
      });
    };
    if (!request) return create();
    return this.creating.submit(endpoint, request, checks?.signal, create);
  }
}
