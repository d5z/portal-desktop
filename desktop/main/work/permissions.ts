import { WorkCallback } from './callback-scope';
import { submittedWorkSplits } from '../../shared/work/split';
import { marked } from 'marked';
import { workDraftReference } from '../../shared/work/draft';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { displayLocalPath } from '../../shared/files/local';
import type { WorkGrant, ToolApprovalView } from '../../shared/security';
import type { WorkItem, WorkProjectRules } from '../../shared/work/domain';
import { t } from '../locales/work';
import { t as chatText } from '../locales/chat';
import { AgentError } from '../agent-bridge/protocol';
import { workOperation, workOperationDescription } from './commands';
import { workStorageKey, writeWorkJson } from './persist';
import type { WorkEndpoint, WorkState } from './runtime';
import { prepareWorkProjectDirectory } from './projects';
import { needsDispatchCatalog, workSnapshot } from './queries/snapshot';
import { pendingGroupRuns, workRunGroupRuns } from './run-groups';

export interface SandboxRequest {
  confirmRequest?: boolean;
  resourceRevision?: number;
  boundary: {
    root: string;
    directory: string;
    rootObject: string;
    directoryObject: string;
    upgradeRead?: boolean;
  };
  file?: { target: string; write: boolean };
  arguments: Record<string, unknown>;
}

export interface WorkReview {
  submission: object;
  submissionId?: string;
  fullAccess?: boolean;
  // Resolve only local orchestration while the message source is unconfirmed.
  workflowOnly?: boolean;
  // The current engine can consume a combined source and operation decision.
  combineReview?: boolean;
  internalOnly?: boolean;
  groupItems?: readonly string[];
  current(): boolean;
  confirm(
    message: string,
    detail: string,
    grant?: ToolApprovalView['workGrant'],
    count?: number,
    scope?: 'task' | 'retry' | 'impact',
  ): Promise<boolean | 'always'>;
}

// Only a request created by this process can carry the original chat review.
// Renderer headers and arguments cannot select or suppress a deletion prompt.
export const workDeletions = new WeakMap<Request, WorkReview>();
// Only the in-process review can restrict a launch to local orchestration.
export type InternalLaunch = Pick<WorkReview, 'submission' | 'submissionId'>;
export const internalLaunches = new WeakMap<Request, InternalLaunch>();
export const groupApprovals = new WeakMap<Request, readonly string[]>();

// A Work todo has no source scene before its first launch. Bind its run link
// to the actual outgoing message, never to the tool arguments or relay summary.
interface PlanScope {
  id: string;
  confirmed: boolean;
  checkFile(file: string, registration: boolean): Promise<boolean>;
}
// Only access decisions can follow a submitted plan. Source confirmation and
// mutation receipts always belong to one POST, including when a plan continues.
type PlanAccess = { id: string; access: Map<string, boolean> };
const pendingPlans = new WeakMap<object, Map<string, PlanAccess>>();
interface WorkBinding {
  scene: string;
  requests: Map<string, string>;
  plan?: PlanScope;
  access: PlanAccess['access'];
  planning: boolean;
  continued: boolean;
  split?: { ref: string; title: string };
}
const workRuns = new WeakMap<object, WorkBinding>();
export function bindWorkRuns(
  submission: object,
  scene: string,
  message: string,
  checkFile: PlanScope['checkFile'],
  source?: { connection: object; continuation?: string },
) {
  const requests = new Map<string, string>();
  const scopes = new Set<string>();
  const splits = submittedWorkSplits(message);
  let continuing = false;
  let label: string | undefined;
  for (const block of marked.lexer(message.split(/\n\n\[客户端/)[0])) {
    if (block.type !== 'paragraph' || !block.tokens) continue;
    void marked.walkTokens(block.tokens, (token) => {
      if (token.type !== 'link' || !token.text.startsWith('@')) return;
      const ref = workDraftReference(token.href);
      if (ref?.kind === 'run') requests.set(ref.id, ref.value);
      if (ref?.kind === 'plan' || ref?.kind === 'continue') {
        scopes.add(ref.id);
        label = token.tokens
          ?.map((part) => ('text' in part ? part.text : part.raw))
          .join('')
          .slice(1);
        continuing ||= ref.kind === 'continue';
      }
    });
  }
  for (const split of splits) if (split.scope) scopes.add(split.scope);
  const id = scopes.size === 1 ? [...scopes][0] : undefined;
  const confirmed = continuing || splits.some((split) => split.scope === id && !!id);
  const plan = id ? { id, confirmed, checkFile } : undefined;
  const pending = source && (pendingPlans.get(source.connection) ?? new Map<string, PlanAccess>());
  const previous = pending?.get(scene);
  pending?.delete(scene);
  const standalone = !scopes.size && !requests.size;
  const creation = standalone && splits.length === 1 ? splits[0] : undefined;
  // A new goal has no Work ID yet. Only the original local response carries
  // its one-use handle. Neither a matching title nor a tool-supplied ID suffices.
  const ticket =
    source && standalone && !splits.length && /^\/work\s/.test(message.trimStart())
      ? randomUUID()
      : undefined;
  const draft = confirmed
    ? id
    : creation && source?.continuation === previous?.id
      ? source?.continuation
      : undefined;
  const inherited = previous && previous.id === draft ? previous : undefined;
  const access = inherited?.access ?? new Map<string, boolean>();
  const start = ticket ?? (!confirmed ? id : undefined);
  if (start && pending && source) {
    pending.set(scene, { id: start, access });
    pendingPlans.set(source.connection, pending);
  }
  const binding: WorkBinding = {
    scene,
    requests,
    plan,
    access,
    planning: !!start,
    continued: !!inherited,
  };
  workRuns.set(submission, binding);
  return {
    label: id ? label : undefined,
    scope: draft ? { confirmed: draft } : { plan: start },
    ticket,
    bindSplit: creation
      ? (ref: string) => {
          binding.split = { ref, title: creation.title };
        }
      : undefined,
  };
}

function submittedRun(item: WorkItem, scene: string, submission: object) {
  const runs = workRuns.get(submission);
  if (
    runs?.scene === scene &&
    item.stage === 'todo' &&
    !item.sourceSceneId &&
    !item.dispatch &&
    !item.launches?.length
  )
    return runs.requests.get(item.id);
}

function inConversation(item: WorkItem, scene: string) {
  return (
    item.sourceSceneId === scene ||
    item.dispatch?.sceneId === scene ||
    item.launches?.some((launch) => launch.sceneId === scene)
  );
}

// Limit the plan to locally submitted Work references and records visible in
// this scene. A tool argument alone cannot bind a plan or authorize file I/O.
async function planReview(
  ctx: WorkState,
  owner: WorkEndpoint,
  scene: string,
  review: WorkReview,
  policy: ReturnType<typeof workOperation>,
) {
  const binding = workRuns.get(review.submission);
  const plan = binding?.plan;
  if (binding?.scene !== scene || policy.kind === 'impact') return;
  if (binding.split && policy.kind === 'action' && policy.operation === 'goal.create') {
    const input = JSON.parse(policy.args || '{}');
    if (input.splitRef === binding.split.ref && input.title === binding.split.title) return review;
  }
  if (!plan) return;
  const data = await ctx.items.read(owner.endpoint);
  const goal = data.goals?.find((g) => g.id === plan.id);
  const task = data.items.find((item) => item.id === plan.id);
  if (!goal && !task) return;
  if (policy.kind === 'directory') {
    // Registering an existing folder named by the user only records its location.
    // Creating, attaching or choosing another folder still requires review.
    const input = policy.project.input;
    if (
      !policy.project.attach &&
      goal &&
      input.goal_id === goal.id &&
      !input.create_directory &&
      typeof input.directory === 'string' &&
      path.isAbsolute(input.directory) &&
      (await plan.checkFile(input.directory, true))
    )
      return {
        ...review,
        confirm: async (...args: Parameters<WorkReview['confirm']>) =>
          args[2] === 'directory' ? true : review.confirm(...args),
      };
    return;
  }
  if (!plan.confirmed || policy.kind !== 'action') return;
  const linked = (item: WorkItem) => item.id === plan.id || inConversation(item, scene);
  if (policy.operation === 'goal.update' && goal && JSON.parse(policy.args).goal_id === goal.id)
    return review;
  if (policy.operation === 'task.update' || policy.operation === 'task.artifact') {
    const input = JSON.parse(policy.args || '{}');
    const item = data.items.find((row) => row.id === input.item_id);
    if (!item || !linked(item)) return;
    // The same conversation may contain several independent tasks. A move
    // into this goal's project can establish membership, a file argument cannot.
    const projectId = policy.operation === 'task.update' && input.projectId;
    const projects =
      projectId || item.projectId ? await ctx.projects.list(owner.endpoint, data) : [];
    const belongs = (id: string) =>
      projects.some(
        (project) =>
          project.id === id && (project.goalId === plan.id || project.id === task?.projectId),
      );
    if (projectId && !belongs(projectId)) return;
    if (
      item.id !== plan.id &&
      !item.goalIds?.includes(plan.id) &&
      !belongs(item.projectId) &&
      !projectId &&
      !data.splits?.some(
        (split) =>
          split.scope === plan.id && split.sceneId === scene && split.targetIds.includes(item.id),
      )
    )
      return;
    if (policy.operation === 'task.artifact') {
      const file = typeof input.value === 'string' ? input.value.trim() : '';
      if (!path.isAbsolute(file) || !(await plan.checkFile(file, false))) return;
    }
    return review;
  }
}

// Check again at dispatch, after resolving any executor defaults. A worktree
// changes the checkout and external handoff can send data off this device.
export function internalRun(
  item: WorkItem,
  scene: string,
  executor: string,
  fallback?: string,
  rules?: WorkProjectRules,
  submission?: object,
  requestId?: string,
) {
  const handoff = item.handoff || (!item.projectHandoffDisabled && rules?.handoff);
  return (
    (inConversation(item, scene) ||
      (!!submission && !!requestId && submittedRun(item, scene, submission) === requestId)) &&
    !item.isolated &&
    executor === 'internal' &&
    !fallback &&
    (!handoff || handoff.executor === 'internal')
  );
}
type SavedGrant = WorkGrant & {
  scope: string;
  mount?: Pick<SandboxRequest['boundary'], 'root' | 'rootObject'>;
};
function includesPath(root: string, file: string) {
  const relative = path.relative(path.toNamespacedPath(root), path.toNamespacedPath(file));
  return !path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..';
}
function mount({ root, rootObject }: SandboxRequest['boundary']) {
  return { root, rootObject };
}
function sandboxDescription({ root, directory, upgradeRead }: SandboxRequest['boundary']) {
  const description =
    root === directory
      ? displayLocalPath(root)
      : chatText('sandboxDirectories', {
          root: displayLocalPath(root),
          directory: displayLocalPath(directory),
        });
  return upgradeRead ? [description, chatText('upgradeFolderRule')].join('\n\n') : description;
}
function scopeKey(owner: WorkEndpoint, scene: string, resource: unknown) {
  return workStorageKey(
    JSON.stringify([owner.subject, owner.endpoint, owner.workspace, scene, resource]),
  );
}
function sandboxBoundary({
  root,
  directory,
  rootObject,
  directoryObject,
}: SandboxRequest['boundary']) {
  return [process.platform, root, directory, rootObject, directoryObject];
}
function parentSandboxScope(
  owner: WorkEndpoint,
  scene: string,
  boundary: SandboxRequest['boundary'],
) {
  const { root, directory, rootObject } = boundary;
  const relative = path.relative(root, directory);
  if (!relative || path.isAbsolute(relative) || relative.split(path.sep)[0] === '..') return;
  return scopeKey(owner, scene, [
    'sandbox',
    sandboxBoundary({ root, rootObject, directory: root, directoryObject: rootObject }),
  ]);
}
// The engine can proceed to source review only when nothing ran.
const sourceRequired = JSON.stringify({ text: null });
type Decisions = { access: Map<string, boolean>; receipts: Map<string, string> };
const changed = () => new AgentError(t('connectionChanged'), 409);

// Validate the actual resource before any source or access question. Reads of
// Work metadata already go straight to their own handler, as a single request.
async function checkResource(
  ctx: WorkState,
  owner: WorkEndpoint,
  { field, id }: { field: string; id: unknown },
) {
  if (typeof id !== 'string' || !id)
    throw new AgentError(t('requiredCommandKey', { key: field }), 400);
  if (field === 'item_id' || field === 'goal_id') {
    const data = await ctx.items.read(owner.endpoint);
    const rows = field === 'item_id' ? data.items : data.goals;
    if (!rows?.some((row) => row.id === id))
      throw new AgentError(t(field === 'item_id' ? 'workItemNotFound' : 'goalNotFound'), 404);
  } else if (field === 'project_id') {
    const local = await ctx.projects.list(owner.endpoint);
    if (
      !local.some((row) => row.id === id) &&
      !(await workSnapshot(ctx, true)).projects.some((row) => row.id === id)
    )
      throw new AgentError(t('projectMissing'), 404);
  } else if (field === 'task_id') {
    const snapshot = id.startsWith('sub_')
      ? await ctx.host.readTasks()
      : await workSnapshot(ctx, true);
    if (snapshot.endpoint !== owner.endpoint) throw changed();
    const task = snapshot.tasks.find((row) => row.id === id);
    if (!task) throw new AgentError(t('taskNotFound'), 404);
    return task;
  }
}

async function dispatchTargets(
  ctx: WorkState,
  owner: WorkEndpoint,
  scene: string,
  operation: string,
  args: string,
  submission: object,
  reviewedItems?: readonly string[],
) {
  const input = JSON.parse(args || '{}');
  const data = await ctx.items.read(owner.endpoint);
  const parent = data.items.find((item) => item.id === input.item_id);
  if (!parent) throw new AgentError(t('workItemNotFound'), 404);
  const resume = operation === 'run.resume-group';
  const group =
    resume || operation === 'run.parallel'
      ? parent.runGroups?.find((row) => row.id === input.request_id)
      : undefined;
  if (resume && !group) throw new AgentError(t('groupNotFound'), 404);
  const children = new Map<string, WorkItem>();
  if (group || operation === 'run.parallel') {
    for (const item of data.items) if (item.parentId === parent.id) children.set(item.id, item);
  }
  const pending = group
    ? pendingGroupRuns(ctx, owner.endpoint, children, group, resume)
    : operation === 'run.parallel'
      ? workRunGroupRuns(input.runs)
      : undefined;
  // Confirmation can only cover members that were available when the card was shown.
  const runs = reviewedItems
    ? pending?.filter((run) => reviewedItems.includes(run.itemId))
    : pending;
  const groupItems: string[] | undefined = runs ? [] : undefined;
  const items = runs ? runs.map((run) => children.get(run.itemId)) : [parent];
  const local = await ctx.projects.list(owner.endpoint, data);
  const projectIds = items.map((item) => item?.projectId ?? '');
  const view = (await needsDispatchCatalog(ctx, owner.endpoint, local, projectIds))
    ? await workSnapshot(ctx, 'dispatch-preview')
    : undefined;
  if (view && view.endpoint !== owner.endpoint) throw changed();
  const projects = view?.projects ?? local;
  const targets = new Map<string, string>();
  const requestId = operation === 'run.start' ? (input.request_id ?? 'initial') : undefined;
  let internal =
    !!inConversation(parent, scene) ||
    (!!requestId && submittedRun(parent, scene, submission) === requestId);
  let defaultReady: boolean | undefined;
  for (const [index, item] of items.entries()) {
    if (!item) throw changed();
    const projectId = view?.items?.find((row) => row.id === item.id)?.projectId ?? item.projectId;
    const project = projects.find((row) => row.id === projectId);
    if (projectId && !project) {
      if (groupItems) continue;
      throw new AgentError(t('taskProjectUnavailable'), 409);
    }
    const folder = item.workspace?.directory || project?.directory;
    let identity: string | undefined;
    if (folder) {
      try {
        identity = (await prepareWorkProjectDirectory(folder, false, () => {})).object;
      } catch (error) {
        if (groupItems && error instanceof AgentError) continue;
        throw error;
      }
    }
    groupItems?.push(item.id);
    const run = runs?.[index];
    const fallback = run ? run.fallbackExecutor : input.fallback_executor;
    let executor =
      item.executor || (run ? run.executor : input.executor) || project?.rules?.executor;
    if (internal && !executor) {
      defaultReady ??= !!(await ctx.host.readTasks()).subagentReady;
      if (defaultReady) executor = 'internal';
    }
    internal &&= !!internalRun(
      item,
      scene,
      executor,
      fallback,
      project?.rules,
      submission,
      requestId,
    );
    const key = JSON.stringify([
      project?.id,
      project?.createdAt,
      project?.rules,
      executor,
      fallback,
      item.isolated || !project ? item.id : undefined,
      projectId,
      folder,
      identity,
    ]);
    targets.set(key, [project?.name || item.title, folder].filter(Boolean).join(' · '));
  }
  return {
    internal,
    groupItems,
    boundary: [...targets.keys()].sort(),
    target: [...targets.values()].join('\n'),
  };
}

export class WorkPermissions {
  private decisions = new WeakMap<object, Decisions>();
  private writing: Promise<unknown> = Promise.resolve();
  constructor(
    private directory: string,
    private grantsChanged?: (endpoint: string) => void,
  ) {}

  private file(owner: WorkEndpoint) {
    return path.join(
      this.directory,
      'permissions',
      workStorageKey(owner.endpoint, owner.subject) + '.json',
    );
  }
  private async load(owner: WorkEndpoint): Promise<SavedGrant[]> {
    try {
      const rows = JSON.parse(await readFile(this.file(owner), 'utf8'));
      if (
        !Array.isArray(rows) ||
        !rows.every(
          (row) =>
            row &&
            ['id', 'scene', 'scope', 'operation', 'target'].every(
              (key) => typeof row[key] === 'string',
            ),
        )
      )
        throw changed();
      return rows;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
  }
  async list(owner: WorkEndpoint) {
    await this.writing;
    return (await this.load(owner)).map(({ id, operation, target, scene }) => ({
      id,
      operation,
      target,
      scene,
    }));
  }

  private update(
    owner: WorkEndpoint,
    current: () => boolean,
    change: (rows: SavedGrant[]) => SavedGrant[],
  ) {
    const saved = this.writing.then(async () => {
      const rows = change(await this.load(owner));
      await writeWorkJson(this.file(owner), rows, () => {
        if (!current()) throw changed();
      });
      this.grantsChanged?.(owner.endpoint);
    });
    this.writing = saved.catch(() => {});
    return saved;
  }

  invalidateDirectory(
    owner: WorkEndpoint,
    entry: { path: string; object: string },
    current: () => boolean,
  ) {
    return this.update(owner, current, (rows) =>
      rows.filter((row) => {
        if (row.operation !== 'sandbox') return true;
        // Legacy single-root grants kept the absolute path as their target.
        const root = row.mount?.root ?? (path.isAbsolute(row.target) ? row.target : undefined);
        return (
          !!root &&
          row.mount?.rootObject !== entry.object &&
          !includesPath(root, entry.path) &&
          !includesPath(entry.path, root)
        );
      }),
    );
  }

  revoke(owner: WorkEndpoint, id: string, current: () => boolean) {
    return this.update(owner, current, (rows) => {
      if (!rows.some((row) => row.id === id)) throw changed();
      return rows.filter((row) => row.id !== id);
    });
  }

  // A child borrows the actual conversation grant. Never mint a second
  // task-local permission from a lookup, including for queued file batches.
  async taskSandbox(
    owner: WorkEndpoint,
    scene: string,
    boundary: SandboxRequest['boundary'],
    current: () => boolean,
    prompt?: (description: string) => Promise<string>,
  ) {
    const scope = scopeKey(owner, scene, ['sandbox', sandboxBoundary(boundary)]);
    const parent = parentSandboxScope(owner, scene, boundary);
    await this.writing;
    const grants = (await this.load(owner)).filter(
      (row) => row.scene === scene && row.operation === 'sandbox',
    );
    const saved =
      grants.find((row) => row.scope === scope) ??
      (parent ? grants.find((row) => row.scope === parent) : undefined);
    if (!current()) throw changed();
    if (saved) return saved.id;
    if (!prompt) return 'missing';
    const target = sandboxDescription(boundary);
    const result = await prompt(target);
    if (!current()) throw changed();
    if (result !== 'allow-always') return result;
    if (boundary.upgradeRead) return 'allow-folder';
    return this.saveGrant(owner, current, {
      operation: 'sandbox',
      target,
      scene,
      scope,
      mount: mount(boundary),
    });
  }

  private async saveGrant(
    owner: WorkEndpoint,
    current: () => boolean,
    input: Omit<SavedGrant, 'id'>,
  ) {
    const grant = { ...input, id: randomUUID() };
    await this.update(owner, current, (rows) => [
      ...rows.filter((row) => row.scope !== grant.scope),
      grant,
    ]);
    return grant.id;
  }

  // The engine serializes equal invocations. The receipt key identifies an
  // effect, while the authorization key identifies the user-visible boundary.
  async run(
    owner: WorkEndpoint,
    scene: string,
    command: string | SandboxRequest,
    review: WorkReview,
    ctx: WorkState,
    execute: (id: string, review?: WorkReview) => Promise<string>,
  ) {
    const check = () => {
      if (!review.current()) throw changed();
    };
    check();
    let callback: ReturnType<WorkCallback['authorize']>;
    if (review.submission instanceof WorkCallback) {
      if (typeof command !== 'string' || !owner.subject || review.submission.event.scene !== scene)
        throw changed();
      const event = review.submission.event;
      // A fast reviewer can arrive before the local delivery receipt commits.
      if ('receipt' in event && command.startsWith('review-start ')) {
        await event.receipt;
        check();
      }
      callback = review.submission.authorize(await ctx.items.read(owner.endpoint), command);
      check();
      if (!callback) throw changed();
    }
    const binding = workRuns.get(review.submission);
    let decisions = this.decisions.get(review.submission);
    if (!decisions) {
      decisions = { access: binding?.access ?? new Map(), receipts: new Map() };
      this.decisions.set(review.submission, decisions);
    }
    const key = (resource: unknown) => scopeKey(owner, scene, resource);
    let operation: WorkGrant['operation'];
    let target = '';
    let detail: string;
    let boundary: unknown;
    let canSave = !!owner.subject;
    let reviewedGroup: WorkReview | undefined;
    let validateTargets: (() => Promise<void>) | undefined;
    let fullAccess = false;
    let mutation = false;
    let receipt: string | undefined;
    const remember = (text: string) => {
      if (!receipt || text === JSON.stringify({ cancelled: true })) return;
      // The launch/request ledger, not a cached intermediate reply, owns progress and retries.
      if (text.startsWith('{')) {
        const result = JSON.parse(text);
        if (['pending', 'starting', 'queued', 'unconfirmed', 'unknown'].includes(result.status))
          return;
      }
      decisions.receipts.set(receipt, text);
    };
    if (typeof command !== 'string') {
      operation = 'sandbox';
      target = sandboxDescription(command.boundary);
      detail = [target, chatText(binding?.planning ? 'offlinePlan' : 'offlineSubmission')].join(
        '\n\n',
      );
      boundary = sandboxBoundary(command.boundary);
    } else {
      const policy = workOperation(command);
      const trusted = !!owner.subject && !!scene;
      fullAccess =
        trusted && policy.kind === 'action' && !!review.fullAccess && !review.workflowOnly;
      mutation = policy.kind !== 'read' && policy.kind !== 'directory';
      if ((policy.kind === 'impact' || policy.kind === 'action') && policy.replayable)
        receipt = key(command);
      const previous = receipt ? decisions.receipts.get(receipt) : undefined;
      if (!review.workflowOnly && previous !== undefined) return previous;
      let internalAnswer = false;
      if (
        previous === undefined &&
        'resource' in policy &&
        policy.resource &&
        policy.access !== 'dispatch'
      ) {
        const task = await checkResource(ctx, owner, policy.resource);
        // Only the original built-in run may resume without an extra operation
        // prompt. withContinuation validates the saved answer again at dispatch.
        if (callback === 'continue' && task?.sceneId !== scene) throw changed();
        internalAnswer =
          callback === 'continue' && !!task && !task.executor && task.id.startsWith('sub_');
        check();
      }
      // Paging inherits the originating resource, never a caller-supplied type.
      let internal = policy.internal || internalAnswer;
      if (policy.kind === 'read' && policy.operation === 'run.page') {
        const saved = ctx.contexts.get(policy.snapshot);
        if (!saved || saved.endpoint !== owner.endpoint || saved.expires < Date.now())
          throw new AgentError(t('snapshotExpired'), 404);
        const origin = workOperation(saved.taskId);
        internal = origin.kind === 'read' && origin.metadata;
      }
      const scoped =
        trusted && policy.kind !== 'read' && !internal
          ? await planReview(ctx, owner, scene, review, policy)
          : undefined;
      check();
      if (
        review.workflowOnly &&
        !review.combineReview &&
        !scoped &&
        (policy.kind === 'directory' || policy.kind === 'impact')
      )
        return sourceRequired;
      // Only a decision on a visible card can confirm the live submission.
      // Internal orchestration, plan approvals and receipts stay silent.
      const perform = async (scope: WorkReview) => {
        check();
        let confirmed = false;
        const text =
          previous ??
          (await execute(command, {
            ...scope,
            confirm: async (...args) => {
              const answer = await scope.confirm(...args);
              confirmed = !!answer && scope === review;
              return answer;
            },
          }));
        check();
        const cancelled = text === JSON.stringify({ cancelled: true });
        if (previous === undefined) remember(text);
        if (!review.workflowOnly) return text;
        return JSON.stringify(
          cancelled ? { denied: true } : { text, confirmed: confirmed || undefined },
        );
      };
      if (policy.kind === 'directory' || policy.kind === 'impact') return perform(scoped ?? review);
      if (scoped) return perform(scoped);
      if (trusted && internalAnswer) return perform({ ...review, internalOnly: true });
      if (trusted && (internal || callback === 'review' || callback === 'read'))
        return perform(review);
      operation = policy.access;
      canSave = canSave && policy.named;
      if (policy.kind === 'read') boundary = [policy.operation, policy.args];
      if (operation === 'dispatch') {
        const targets = await dispatchTargets(
          ctx,
          owner,
          scene,
          policy.operation,
          policy.args,
          review.submission,
        );
        check();
        if (targets.groupItems) reviewedGroup = { ...review, groupItems: targets.groupItems };
        if (trusted && targets.internal) {
          return perform({ ...(reviewedGroup ?? review), internalOnly: true });
        }
        if (trusted && !review.workflowOnly && reviewedGroup && !targets.boundary.length)
          return perform(reviewedGroup);
        target = targets.target;
        boundary = targets.boundary;
        validateTargets = async () => {
          const latest = await dispatchTargets(
            ctx,
            owner,
            scene,
            policy.operation,
            policy.args,
            review.submission,
            targets.groupItems,
          );
          if (JSON.stringify(latest) !== JSON.stringify(targets)) throw changed();
          check();
        };
      } else if (operation === 'exact') {
        boundary = command;
        target = workOperationDescription(policy.operation) ?? policy.operation;
      }
      // Review the request with the actual operation, including dispatch.
      if (review.workflowOnly && !review.combineReview) return sourceRequired;
      detail = [
        target && chatText('workGrantTarget', { target }),
        operation !== 'exact' && workOperationDescription(policy.operation),
        policy.args || (!policy.operation.includes('.') ? command : ''),
      ]
        .filter(Boolean)
        .join('\n\n');
      if (operation === 'read') target = workOperationDescription(policy.operation) ?? '';
    }
    const scope = key([operation, boundary]);
    // Only task decisions expire with the local policy. Persistent grants
    // remain tied to the same verified resource across mode changes.
    const taskKey = (range: string) =>
      JSON.stringify([range, typeof command === 'string' ? undefined : command.resourceRevision]);
    const activeKey =
      operation === 'sandbox'
        ? taskKey(scope)
        : canSave || operation === 'read'
          ? scope
          : undefined;
    const rootScope =
      typeof command !== 'string' ? parentSandboxScope(owner, scene, command.boundary) : undefined;
    // Older cards explicitly confirmed all Work reads for this conversation.
    // Honor those grants until revoked, without writing new unbounded grants.
    const legacyRead = operation === 'read' ? key(['read', undefined]) : undefined;
    await this.writing;
    const saved = canSave
      ? (await this.load(owner)).find(
          (row) =>
            (row.scope === scope || row.scope === rootScope || row.scope === legacyRead) &&
            row.scene === scene &&
            row.operation === operation,
        )
      : undefined;
    check();
    // The chat boundary resolves and rechecks the active submission. The
    // transport's optional metadata is not part of the authorized resource.
    let decision: boolean | 'always' = true;
    const previous = activeKey
      ? (decisions.access.get(activeKey) ??
        (rootScope ? decisions.access.get(taskKey(rootScope)) : undefined))
      : undefined;
    // A saved rule by itself cannot confirm an unbound message.
    const continued = binding?.continued && binding.scene === scene && operation === 'read';
    if (review.workflowOnly && !continued && (saved || previous !== undefined))
      return sourceRequired;
    const denied = review.workflowOnly
      ? JSON.stringify({ denied: true })
      : typeof command === 'string'
        ? JSON.stringify({ cancelled: true })
        : 'deny';
    if (previous === false) return denied;
    // A remembered directory covers access, but cannot confirm a new
    // request. Keep its original grant ID and revocation lifetime.
    if (saved && typeof command !== 'string' && command.confirmRequest && previous === undefined) {
      const accepted = await review.confirm(
        chatText('useSavedDirectory'),
        detail,
        undefined,
        undefined,
        'task',
      );
      check();
      if (!accepted) return denied;
    } else if (!fullAccess && !saved && previous === undefined) {
      const message = chatText(
        (
          {
            read: 'readWorkAccess',
            organize: 'organizeWorkAccess',
            dispatch: 'dispatchWorkAccess',
            sandbox: 'shellWorkAccess',
            exact: 'exactWorkAccess',
          } as const
        )[operation],
      );
      decision = await review.confirm(
        message,
        detail,
        canSave ? operation : undefined,
        undefined,
        activeKey ? 'task' : undefined,
      );
      check();
      if (activeKey && decision !== 'always') decisions.access.set(activeKey, decision);
      if (!decision) return denied;
    }
    await validateTargets?.();
    let grantId = saved?.id;
    if (canSave && decision === 'always') {
      if (typeof command !== 'string' && command.boundary.upgradeRead) return 'allow-folder';
      grantId = await this.saveGrant(owner, review.current, {
        scope,
        operation,
        target,
        scene,
        mount: typeof command === 'string' ? undefined : mount(command.boundary),
      });
    }
    check();
    if (typeof command !== 'string') return grantId ?? 'allow-once';
    if (grantId && mutation) {
      await this.writing;
      if (
        !(await this.load(owner)).some(
          (row) => row.id === grantId && row.scope === (saved?.scope ?? scope),
        )
      )
        throw changed();
      check();
    }
    const text = await execute(command, reviewedGroup);
    check();
    remember(text);
    if (
      !mutation &&
      grantId &&
      !(await this.load(owner)).some(
        (row) => row.id === grantId && row.scope === (saved?.scope ?? scope),
      )
    )
      throw changed();
    check();
    return review.workflowOnly
      ? JSON.stringify({ text, confirmed: !saved && previous === undefined })
      : text;
  }
}
