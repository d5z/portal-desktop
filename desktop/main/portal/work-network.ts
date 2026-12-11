import { createHash, randomUUID } from 'node:crypto';
import { constants, copyFile, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { SceneTask, SceneTaskSnapshot, SubagentStep, SubagentTaskDetail, WorkProject, WorkSnapshot } from '../../shared/types';
import { pathToFileURL } from 'node:url';
import { localFileReference, type LocalFileRevealResult } from '../../shared/local-file';
import type { PermissionMode } from '../../shared/security';
import type { WorkAgentConnection } from '../../shared/work-executor';
import { normalizeTownDisplay, validTownIdentity } from '../../shared/town-identity';
import { workReviewExecution, workVerdicts, type WorkQuestion, type WorkChatSource, workAttentionItems, workBlockingQuestion, workDirectoryKey, workStatusSummary, workDependencyWait, workFailureReason, workDispatchReply, workGoalRevision, workGoalTasks, workPlanVersionHeader, workPlanVersionToken, workQuestionMatchesRun, workRunQuestions, workStages, workTaskRequirements, workTitleFromMessage, type WorkBlocker, type WorkGoal, type WorkGoalRevision, type WorkItem, type WorkOrderGroup, type WorkLaunch, type WorkProjectRules, type WorkRecentArtifact, type WorkResult, type WorkResultPage, type WorkRule, type WorkStage, type WorkWakeupTrigger } from '../../shared/work';
import { workFallbackInstructions, workPlanningInstructions, workSceneInstructions, workSplitViews, workSplitTarget, type WorkSceneProgress } from '../../shared/work-split';
import { linkedWorktreeCommonDir, prepareTaskWorktree } from './work-worktree';
import { WorkProjects, codexProjectAliases, directoryProject, namedWorkProject, prepareWorkProjectDirectory, resolveExecutionDirectory, workProjectName } from './work-projects';
import { workExecutors, workSessionTransport, WorkSessionStartError } from '../../shared/work-executors';
import { agvExecutor } from '../../shared/work-executor';
import { checkWorkFiles, subagentUploadPath } from '../../shared/work-attachments';
import { workCommands } from './work-commands';
import { WorkImports } from './work-imports';
import { checkWorkDependencyCycle, managedNativeSessions, nativeSourceScenes, WorkItems, linkWorkChatSource, linkWorkSplit, workItemFields, workModelSelection, workPlanVersion, requireWorkGoals, type PendingWorkResult, type WorkData } from './work-items';
import { archiveWorkDeliveries, archiveWorkDelivery, compareWorkFiles } from './work-deliveries';
import { AgentBridge, mergeProjects } from '../agent-bridge/registry';
import { AgentError, agentTaskId, type AgentSessionLaunch, type AgentTurn } from '../agent-bridge/types';
import { JsonRpcError } from '../agent-bridge/json-rpc';
import type { PluginWorkAttention, PluginWorkGoal, PluginWorkImports, PluginWorkProject, PluginWorkQuestion, PluginWorkResult, PluginWorkResultPage, PluginWorkSession, PluginWorkTask, PluginWorkTaskDetail } from '../../../plugins/sdk';
import { pluginWorkAccessHeader } from '../../shared/plugins';
import { workCompletion, workGoalProgress, workProjectProgress, workSubtaskProgress } from '../../shared/work';
import { compareWorkResults, isRecentWorkArtifact, workResultTitle, workTaskList, workThreads } from '../../shared/work-view';
import { workReadDelivery, workReadExcerpt, workReadLog, workReadPage, workReadTask, workReadText } from './work-reads';
import { workRunGroupId, workRunGroupRuns, workRunGroupSummary } from './work-run-groups';

function workChildrenByParent(items: WorkItem[]) {
  const childrenByParent = new Map<string, WorkItem[]>();
  for (const item of items) {
    if (!item.parentId) continue;
    const children = childrenByParent.get(item.parentId);
    if (children) children.push(item);
    else childrenByParent.set(item.parentId, [item]);
  }
  return childrenByParent;
}

function recordedTaskStatus(task: SceneTask, results: WorkResult[]): SceneTask {
  if (task.status !== 'unknown') return task;
  const recorded = results.find(row => row.id === (task.latestTurnId || task.id));
  return recorded ? { ...task, status: recorded.status } : task;
}

function setWorkStage(item: WorkItem, stage: WorkStage, acceptance?: { resultId: string; deliveryVersion?: number; planVersion?: number }) {
  item.updatedAt = Date.now();
  if (item.stage === stage) return;
  if (acceptance) {
    item.acceptedResultId = acceptance.resultId;
    item.acceptedDeliveryVersion = acceptance.deliveryVersion;
    item.acceptedPlanVersion = acceptance.planVersion;
  } else if (stage === 'in_progress') {
    delete item.acceptedResultId;
    delete item.acceptedDeliveryVersion;
    delete item.acceptedPlanVersion;
  }
  (item.stageHistory ??= []).push({ from: item.stage, to: stage, at: item.updatedAt });
  item.stage = stage;
}

function workTaskSummary(item: WorkItem, rules?: WorkProjectRules) {
  const { id, title, stage, parentId, acceptedDeliveryVersion, wakeup } = item;
  return { id, title, stage, projectId: item.projectId, goalIds: item.goalIds || [], workspace: item.workspace, isolated: item.isolated, parentId: parentId || undefined, acceptedDeliveryVersion, work_url: `beings://work/${id}`,
    executor: item.executor || item.wakeup?.executor || rules?.executor || undefined,
    reviewer: item.handoff?.executor || (!item.projectHandoffDisabled ? rules?.handoff?.executor : undefined),
    wakeup: wakeup && { kind: wakeup.kind, status: wakeup.status, executor: wakeup.executor,
      ...(wakeup.kind === 'task_done' ? { itemId: wakeup.itemId } : wakeup.kind === 'at' ? { at: wakeup.at } : {}) },
  };
}

function workRunRoot(item: WorkItem, taskId?: string) {
  return taskId && (item.runRoots?.[taskId] || taskId);
}

function isReviewRun(item: WorkItem, taskId: string) {
  const root = workRunRoot(item, taskId);
  return workRunRoot(item, item.handoff?.runId) === root || workRunRoot(item, item.workflow?.reviewTaskId) === root;
}

function setContinuedRun(item: WorkItem, active: NonNullable<WorkItem['activeRun']>) {
  const root = workRunRoot(item, active.taskId);
  if (item.handoff?.runId && workRunRoot(item, item.handoff.runId) === root) item.handoff.runId = active.taskId;
  if (item.workflow?.reviewTaskId && workRunRoot(item, item.workflow.reviewTaskId) === root) item.workflow.reviewTaskId = active.taskId;
  item.activeRun = active;
}

function recordWorkExecution(item: WorkItem, result: WorkResult) {
  const executions = item.executions ??= [];
  let run = executions.find(row => row.resultId === result.id);
  if (!run) {
    run = { resultId: result.id, taskId: result.taskId, status: result.status, executor: result.executor, at: result.at, planVersion: result.planVersion, goalRevision: result.goalRevision };
    executions.push(run);
  } else {
    run.planVersion ??= result.planVersion;
    run.goalRevision ??= result.goalRevision;
  }
  if (result.status === 'done' && !isReviewRun(item, result.taskId)) {
    run.deliveryVersion ??= Math.max(0, ...executions.map(row => row.deliveryVersion || 0)) + 1;
    if (result.files?.length) run.files = result.files;
    result.deliveryVersion = run.deliveryVersion;
  }
  result.workItemId = item.id;
}

function stageForResult(result?: WorkResult): WorkStage {
  return !result ? 'in_progress' : result.status === 'done' ? 'review' : result.status === 'cancelled' ? 'cancelled' : 'blocked';
}

class ExecutorUnavailable extends AgentError {
  constructor(message: string, readonly canSwitch = true) { super(message, 409); }
}

const executorFailure = /\b(?:insufficient[_ ]quota|quota[_ ]exceeded|rate[_ ]limit|usage limit|too many requests|econnrefused|econnreset|connection (?:refused|reset|failed)|unable to connect|model (?:not found|unavailable)|model[^\n]{0,100}(?:does not exist|not supported))\b|额度(?:已用尽|耗尽|不足)|执行器连接失败|限流/i;

function queueBlocker(data: WorkData, blocker: Omit<WorkBlocker, 'id'>) {
  data.blockers = (data.blockers || []).filter(row => blocker.itemId ? row.itemId !== blocker.itemId : row.taskId !== blocker.taskId);
  data.blockers.push({ ...blocker, reason: blocker.reason.slice(0, 2000), id: randomUUID() });
}

function rootTaskId(taskId: string, tasks: Map<string, SceneTask>, stopAt?: string) {
  let task = tasks.get(taskId);
  while (task?.parentTaskId && task.id !== stopAt && tasks.has(task.parentTaskId)) task = tasks.get(task.parentTaskId);
  return task?.id || taskId;
}

const workSessionPath = /^\/api\/work\/sessions\/((?:sub_|agent_)[a-zA-Z0-9_-]{1,160})(?:\/(open))?$/;
const workGoalPath = /^\/api\/work\/goals(?:\/(goal_[0-9a-f-]{36}))?$/;
const projectRuleFields = ['executor', 'instruction', 'handoff', 'portalCallback'];
const workProjectPath = /^\/api\/subagent\/projects(?:\/[a-zA-Z0-9_-]{1,160})?$/;
const workAgentPath = /^\/api\/work\/agents(?:\/([a-z][a-z0-9-]*)(?:\/(connect|install|models))?)?$/;
const workResultPath = /^\/api\/work\/results\/(?!read(?:\/|$))((?:[A-Za-z0-9_:-]|%3[Aa]){1,320})(?:\/files\/(\d+))?$/;

function workSourceResponse(sceneId: string | undefined, seq: number | undefined, headers: Record<string, string>) {
  if (!sceneId) throw new AgentError('没有可定位的来源对话。', 404);
  return Response.json({ sceneId, seq }, { headers });
}

function pluginWorkSession(task: SceneTask): PluginWorkSession {
  return { id: task.id, title: task.brief ? workTitleFromMessage(task.brief) : '未命名会话', executor: task.executor || 'internal',
    projectId: task.projectId, status: task.status, createdAt: task.createdAt, hasSource: !!task.sceneId };
}

function pluginWorkResult(row: WorkResult, items: WorkItem[]): PluginWorkResult {
  const { id, taskId, workItemId, summary, executor, status, at, read, deliveryVersion, planVersion, portalCallback } = row;
  return { id, taskId, workItemId, title: workResultTitle(row, items), summary, executor, status, at, read: !!read, deliveryVersion, planVersion, portalCallback,
    hasSource: !!row.sceneId, files: row.files?.map(({ name, bytes }, id) => ({ id, name, bytes })) };
}

function pluginWorkQuestion({ id, prompt, options, status, answer, resume }: WorkQuestion): PluginWorkQuestion {
  const callback = resume?.callback;
  return { id, prompt, options, status, answer, notification: resume
    ? callback?.delivered ? 'sent' : callback?.retryAt ? 'retrying' : callback?.error ? 'failed' : 'pending'
    : undefined };
}

function pluginWorkHistory(detail: SubagentTaskDetail | undefined, headers: Record<string, string>) {
  if (!detail) throw new AgentError('找不到执行记录。', 404);
  const steps = detail.turns?.length ? detail.turns.flatMap(turn => turn.steps) : detail.steps;
  return Response.json({ entries: steps.flatMap(step => {
    const text = step.kind === 'started' ? step.input : step.kind === 'message' ? step.output : undefined;
    return text ? [{ kind: step.kind, text }] : [];
  }) }, { headers });
}

function workRunLogPage(detail: SubagentTaskDetail | undefined, query: URLSearchParams) {
  if (!detail) throw new AgentError('找不到执行记录。', 404);
  const turnId = query.get('turn_id');
  const turn = turnId ? detail.turns?.find(row => row.task.id === turnId) : detail.turns?.at(-1);
  if (turnId && !turn && turnId !== detail.taskId) throw new AgentError('找不到指定的执行轮次。', 404);
  return workReadPage(workReadLog(turn?.steps ?? detail.steps), query.get('cursor'));
}

function workCommandPayload(raw: string) {
  const json = raw.trim();
  const value = JSON.parse(json.startsWith("'") && json.endsWith("'") ? json.slice(1, -1) : json);
  const payload = typeof value === 'string' ? JSON.parse(value) : value;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new AgentError('请在事项命令后传入 JSON 对象。', 400);
  return payload;
}

type RunVersions = Pick<WorkResult, 'planVersion' | 'goalRevision'>;
type LaunchTransport = RunVersions & { key?: string; deferCallback?: boolean; onCreated?: (nativeId: string) => Promise<void>; onRejected?: () => void; onPortalSend?: (admission?: string) => Promise<void> };
type RunSelection = { dispatchId?: string; requestId?: string; executor?: string; instruction?: string; fallbackExecutor?: string; replaces?: string };

/** Work reads the existing ledger; writes go to the selected Portal's bounded HTTP API. */
export class WorkNetwork {
  bridge?: AgentBridge;
  resolveChatSource?: (endpoint: string, sceneId: string, reference: string, signal: AbortSignal) => Promise<WorkChatSource | undefined>;
  onChanged?: (endpoint: string) => void;
  onBlockersChanged?: (endpoint: string, newRequest: boolean) => void;
  readTasks!: () => Promise<SceneTaskSnapshot>;
  readDetails!: (endpoint: string, ids: string[]) => Promise<SubagentTaskDetail[]>;
  contactDirectory!: (signal: AbortSignal) => Promise<Response>;
  openNativeSession?: (launch: Extract<AgentSessionLaunch, { kind: 'codex' }>) => Promise<void>;
  revealFile!: (file: string) => Promise<LocalFileRevealResult>;
  chooseFiles!: (mode: 'file' | 'image', title: string) => Promise<File[]>;
  permissionMode: () => PermissionMode = () => 'supervised';
  confirmCommand!: (title: string, detail: string, signal: AbortSignal, livePermissionMode: boolean) => Promise<boolean>;
  chooseProject!: () => Promise<string | null>;
  sceneIds: () => string[] = () => [];
  chatSending: () => boolean = () => false;
  private projects: WorkProjects;
  private imports: WorkImports;
  private items: WorkItems;
  private answeringBlockers = new Set<string>();
  private startingItems = new Map<string, string | undefined>();
  private startingGroups = new Set<string>();
  private collecting?: Promise<void>;
  private processingResults?: Promise<void>;
  private contexts = new Map<string, { endpoint: string; taskId: string; text: string; expires: number }>();
  private contextPage(snapshot: string, offset: number, endpoint: string) {
    const saved = this.contexts.get(snapshot);
    if (!saved || saved.endpoint !== endpoint || saved.expires < Date.now()) throw new Error('上下文快照已过期，请重新读取任务。');
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= saved.text.length) throw new Error('上下文页码无效。');
    const content = saved.text.slice(offset, offset + 12000);
    const nextOffset = offset + content.length;
    return JSON.stringify({ task_id: saved.taskId, snapshot, format: 'json', offset, totalCharacters: saved.text.length, content, next: nextOffset < saved.text.length ? `@work context ${JSON.stringify({ snapshot, offset: nextOffset })}` : null, note: '按 offset 顺序拼接 content 得到完整 JSON；继续读取 next，直到 next 为 null。快照保留 10 分钟。' });
  }
  private resultPage(results: WorkResult[], before?: string | null, items?: WorkItem[]): WorkResultPage {
    const ordered = [...results].sort(compareWorkResults);
    const offset = before ? ordered.findIndex(row => row.id === before) + 1 : 0;
    const page = ordered.slice(offset, offset + 50);
    const entries = items ? page.map(result => this.resultWithPortalCallback(result, items, results)) : page;
    return { entries, next: offset + entries.length < ordered.length ? entries.at(-1)!.id : '',
      unread: results.filter(row => !row.read).length };
  }
  private resultWithPortalCallback(result: WorkResult, items: WorkItem[], results: WorkResult[]): WorkResult {
    const owner = items.find(item => item.id === result.workItemId);
    const workflow = owner?.workflow;
    const handoff = owner?.handoff;
    const combined = workflow && (result.taskId === workflow.workerTaskId || result.taskId === workflow.reviewTaskId)
      && result.id === results.find(row => row.taskId === result.taskId)?.id;
    const beingReview = owner && handoff?.executor === 'being' && result.status !== 'cancelled' &&
      (handoff.callback?.resultId === result.id || (['review', 'blocked'].includes(owner.stage) && owner.executions?.at(-1)?.resultId === result.id));
    const receipt = combined ? workflow.callback : beingReview && handoff.callback?.resultId === result.id ? handoff.callback : undefined;
    const waitingReview = combined && !receipt && result.taskId === workflow.workerTaskId && result.status === 'done' &&
      !workflow.reviewError && !results.some(row => row.taskId === workflow.reviewTaskId);
    const error = receipt?.error ?? result.delivery?.error;
    const retryAt = receipt?.retryAt ?? result.delivery?.retryAt;
    let portalCallback: WorkResult['portalCallback'];
    if (receipt?.delivered || result.delivered) portalCallback = 'sent';
    else if (error) portalCallback = retryAt ? 'retrying' : 'failed';
    else if (waitingReview) portalCallback = 'waiting_review';
    else if (combined || beingReview) portalCallback = 'pending';
    else if (result.status === 'cancelled' || result.deferCallback) portalCallback = 'suppressed';
    else portalCallback = result.executor === 'internal' ? result.internalCallback || 'unconfirmed' : 'pending';
    return { ...result, portalCallback };
  }
  private reviewDelivery(item: WorkItem, results: WorkResult[]) {
    const execution = workReviewExecution(item);
    return execution ? results.find(result => result.workItemId === item.id && result.id === execution.resultId)
      : this.resultPage(results.filter(result => result.workItemId === item.id)).entries[0];
  }
  private launchStatus(endpoint: string, item: WorkItem, lookup?: string) {
    const launches = item.launches || [];
    const index = lookup ? launches.findIndex(row => row.id === lookup) : launches.length - 1;
    const original = index >= 0 ? launches[index] : undefined;
    // Retrying an ID appends a fresh primary receipt after the previous fallback.
    const replacement = original?.fallback && launches.find((row, position) => position > index && row.replaces === original.id);
    const launch = replacement || original;
    const active = this.startingItems.get(endpoint + ':' + item.id);
    const existing = (!launch && !lookup) || (!replacement && lookup === 'initial' && (!launch || (launch.status === 'failed' && !launch.fallback?.reason))) ? item.runIds.at(-1) : undefined;
    const taskId = launch?.taskId || existing;
    const switching = !replacement && !!launch?.fallback?.reason && item.stage !== 'done' && item.stage !== 'cancelled';
    const status = switching ? 'starting' : launch?.status === 'starting' && active !== launch.id ? 'unconfirmed'
      : existing ? 'started' : launch?.status || 'not_started';
    return { work_id: item.id, request_id: launch?.id, status, stage: item.stage, task_id: switching ? undefined : taskId, error: launch?.error,
      executor: launch?.recovery?.executor ?? (launch?.replaces ? launches.find(row => row.id === launch.replaces)?.fallback?.executor : undefined),
      fallback_executor: switching ? launch?.fallback?.executor : undefined };
  }
  constructor(private shellURL: () => string, private runtime: () => { directory: string; pid?: number; endpoint: string }, private fetcher: typeof fetch = fetch, private projectDirectory = path.join(runtime().directory, 'work-projects')) {
    this.imports = new WorkImports(path.join(projectDirectory, 'imports'),
      async () => codexProjectAliases((await this.bridge?.snapshot())?.projects || []),
      async ids => {
        const available = (await this.bridge?.snapshot(ids))?.tasks.filter(task => !this.projects.isManagedDirectory(task.workdir || '')) || [];
        if (ids.some(id => !available.some(task => task.id === id)))
          throw new AgentError('请选择当前可导入的原生会话。', 400);
      });
    this.items = new WorkItems(path.join(projectDirectory, 'items'), (endpoint, previous, current) => {
      this.onChanged?.(endpoint);
      if (!this.onBlockersChanged || (!previous.blockers?.length && !current.blockers?.length)) return;
      const before = this.openBlockers(previous).map(row => row.id);
      const after = this.openBlockers(current).map(row => row.id);
      const added = after.some(id => !before.includes(id));
      if (added || before.length !== after.length) this.onBlockersChanged(endpoint, added);
    });
    this.projects = new WorkProjects(projectDirectory, endpoint => this.onChanged?.(endpoint), endpoint => this.items.read(endpoint));
  }
  async prepareSessionDirectory(endpoint: string, sceneId: string, executor: string) {
    if (!endpoint || endpoint !== this.runtime().endpoint || !this.sceneIds().includes(sceneId))
      throw new AgentError('Being 或来源对话已切换，请重试。', 409);
    if (!(await this.snapshot()).agents?.some(agent => agent.id === executor && agent.available && agent.canExecute !== false))
      throw new AgentError('执行器当前不可用。', 409);
    if (endpoint !== this.runtime().endpoint) throw new AgentError('Being 已切换，请重试。', 409);
    return this.projects.allocateExecutionDirectory(endpoint);
  }

  private async executionDirectory(endpoint: string, value: string, projects?: WorkProject[]) {
    const directory = await resolveExecutionDirectory(value);
    if (this.projects.isManagedDirectory(value) || this.projects.isManagedDirectory(directory)) {
      if (!this.projects.ownsExecutionDirectory(endpoint, directory) || workDirectoryKey(value) !== workDirectoryKey(directory))
        throw new AgentError('该默认工作目录不属于当前 Being，或指向了其他位置。', 403);
    } else if (!directoryProject(projects ?? (await this.snapshot()).projects, directory)) {
      throw new AgentError('请先添加此项目目录。', 403);
    }
    return directory;
  }

  saveSplit(...args: Parameters<WorkItems['saveSplit']>) { return this.items.saveSplit(...args); }
  private async launchNativeSession(task?: SceneTask) {
    if (!task?.executor || !task.nativeId) throw new AgentError('执行会话不存在。', 404);
    const adapter = this.bridge!.adapter(task.executor);
    if (!adapter.nativeSessionLaunch) throw new AgentError('此执行器不支持从这里打开原生会话。', 409);
    const launch = await adapter.nativeSessionLaunch(task.nativeId);
    if (launch.kind === 'work') return { task_id: task.id, openInWork: true, detail: launch.detail };
    if (!this.openNativeSession) throw new AgentError('此平台暂不支持打开原生客户端。', 501);
    await this.openNativeSession(launch);
    return { task_id: task.id };
  }
  matches(pathname: string) { return pathname === subagentUploadPath || pathname === '/api/work/attention' || pathname === '/api/work/progress' || pathname === '/api/work/blockers' || pathname === '/api/work/imports' || workAgentPath.test(pathname) || workSessionPath.test(pathname) || workGoalPath.test(pathname) || workProjectPath.test(pathname) || workResultPath.test(pathname) || /^\/api\/work\/(?:items(?:\/(?:batch|order)|\/work_[0-9a-f-]+(?:\/(?:run-groups(?:\/[a-zA-Z0-9-]{1,80})?|dispatch|runs|results|notes|artifacts|automation|assignee|goals|acceptance|criteria|questions|file-diff|file-copy))?)?|results(?:\/read)?)$/.test(pathname) || /^\/api\/subagent\/tasks(?:\/(?:sub_|agent_)[a-zA-Z0-9_-]{1,160}(?:\/(?:messages|cancel|steer|retry))?)?$/.test(pathname); }
  async snapshot(): Promise<WorkSnapshot> {
    const snapshot = await this.readTasks();
    const [selection, data] = await Promise.all([this.imports.read(snapshot.endpoint), this.items.read(snapshot.endpoint)]);
    const managed = managedNativeSessions(data);
    const taskIds = new Set([...managed, ...selection.taskIds]);
    const external = await this.bridge?.snapshot([...taskIds]);
    const managedPaths = new Set(external?.tasks.filter(task => this.projects.isManagedDirectory(task.workdir || '')).map(task => task.id));
    const importedTaskIds = selection.taskIds.filter(id => !managed.has(id) && !managedPaths.has(id));
    const imported = external?.projects.filter(project => !this.projects.isManagedDirectory(project.directory)) || [];
    const aliases = codexProjectAliases(imported);
    const selectedProjects = new Set(await this.imports.reconcileProjects(snapshot.endpoint, selection, aliases));
    const projectIds = new Set(selectedProjects);
    const tasks = external?.tasks.filter(task => taskIds.has(task.id) &&
      (!managedPaths.has(task.id) || (managed.has(task.id) && this.projects.ownsExecutionDirectory(snapshot.endpoint, task.workdir!)))).map(task => recordedTaskStatus(task, data.results)) || [];
    for (const task of tasks) if (task.projectId && !managedPaths.has(task.id)) projectIds.add(task.projectId);
    const workspaceDirs = new Set(data.items.flatMap(item => item.workspace ? [workDirectoryKey(item.workspace.directory)] : []));
    const local = await this.projects.list(snapshot.endpoint, data);
    const registered = local.filter(project => !project.executor && project.directory);
    const removed = (data.removedProjects || []).filter(project => project.directory);
    const removedDirs = new Set(removed.map(row => workDirectoryKey(row.directory)));
    const registeredRoots = [...registered, ...removed];
    const inferredParents = new Map<string, string>();
    for (const project of imported) {
      if (project.executor !== 'codex' || project.nativeId) continue;
      const parent = directoryProject(registeredRoots, project.directory);
      if (parent) inferredParents.set(project.id, parent.id);
    }
    const worktreeParents = new Map<string, string>();
    const rootProjects = new Map([...removed, ...registered, ...imported.filter(project => project.nativeId && projectIds.has(project.id)
      && !removedDirs.has(workDirectoryKey(project.directory)) && !workspaceDirs.has(workDirectoryKey(project.directory)))]
      .map(project => [workDirectoryKey(path.join(project.directory, '.git')), project.id]));
    if (rootProjects.size) await Promise.all(imported.map(async project => {
      if (project.executor !== 'codex' || !projectIds.has(project.id) || selectedProjects.has(project.id)
        || inferredParents.has(project.id) || local.some(row => row.id === project.id) || data.items.some(item => item.projectId === project.id)) return;
      const common = await linkedWorktreeCommonDir(project.directory);
      const parent = common && rootProjects.get(workDirectoryKey(common));
      if (parent) worktreeParents.set(project.id, parent);
    }));
    const projects = mergeProjects(local, imported.filter(project =>
      projectIds.has(project.id) && !inferredParents.has(project.id) && !worktreeParents.has(project.id)
      && !removedDirs.has(workDirectoryKey(project.directory)) && !workspaceDirs.has(workDirectoryKey(project.directory))));
    const projectByDirectory = new Map(projects.filter(project => project.directory).map(project => [workDirectoryKey(project.directory), project]));
    const resolvedProjectIds = new Map(projects.map(project => [project.id, project.id]));
    const itemAliases = new Map<string, string>();
    for (const native of [...local, ...imported]) {
      if (!native.directory) continue;
      const project = projectByDirectory.get(workDirectoryKey(native.directory));
      if (!project) continue;
      resolvedProjectIds.set(native.id, project.id);
      if (!project.executor && project.id !== native.id) itemAliases.set(native.id, project.id);
    }
    for (const [inferred, parent] of inferredParents) {
      // A locally saved project at this exact directory retains its own goal and rules.
      if (!resolvedProjectIds.has(inferred) && resolvedProjectIds.has(parent)) {
        resolvedProjectIds.set(inferred, parent);
        itemAliases.set(inferred, parent);
      }
    }
    for (const [worktree, parent] of worktreeParents) {
      const id = resolvedProjectIds.get(parent);
      if (id && !resolvedProjectIds.has(worktree)) resolvedProjectIds.set(worktree, id);
    }
    for (const [inferred, native] of aliases) {
      const id = resolvedProjectIds.get(native);
      if (id && id !== inferred) itemAliases.set(inferred, id);
    }
    const renamedAliases = data.projectNames && [...itemAliases].some(([from, to]) => data.projectNames?.[from] && !data.projectNames[to]);
    const savedData = renamedAliases || data.items.some(item => itemAliases.has(item.projectId))
      ? await this.items.update(snapshot.endpoint, state => {
        for (const item of state.items) {
          const id = itemAliases.get(item.projectId);
          if (id && !state.removedProjects?.some(project => project.id === id)) item.projectId = id;
        }
        if (state.projectNames) {
          for (const [from, to] of itemAliases) {
            if (state.projectNames[from] && !state.projectNames[to] && !state.removedProjects?.some(project => project.id === to))
              state.projectNames[to] = state.projectNames[from];
          }
        }
        return state;
      }) : data;
    const savedItems = savedData.items;
    const associated = nativeSourceScenes(data);
    const blockerReasons = new Map(this.openBlockers(data).map(row => [row.itemId, row.reason]));
    const items = savedItems.map(item => {
      if (blockerReasons.has(item.id)) item = { ...item, reason: blockerReasons.get(item.id) };
      const launch = item.launches?.at(-1);
      return launch?.status === 'starting' && this.startingItems.get(snapshot.endpoint + ':' + item.id) !== launch.id
        ? { ...item, launches: [...item.launches!.slice(0, -1), { ...launch, status: 'unconfirmed' as const }] } : item;
    });
    const internalReady = !!snapshot.subagentReady;
    const runtime = this.runtime();
    const workCapability = snapshot.endpoint === runtime.endpoint ? await this.portalCapability(runtime).catch(() => undefined) : undefined;
    const recentArtifacts = new Map<string, WorkRecentArtifact>();
    const deliveries = data.results.filter(result => result.files?.length).sort(compareWorkResults);
    for (const result of deliveries) {
      for (const file of result.files || []) {
        // Keep the recent list for finished deliverables. The run still holds every archived file.
        if (!isRecentWorkArtifact(file.name) || recentArtifacts.has(file.path)) continue;
        recentArtifacts.set(file.path, { file: { path: file.path, name: file.name }, resultId: result.id, taskId: result.taskId, workItemId: result.workItemId,
          title: result.title.split('\n', 1)[0], at: result.at, deliveryVersion: result.deliveryVersion });
        if (recentArtifacts.size === 50) break;
      }
      if (recentArtifacts.size === 50) break;
    }
    const goalProjectIds = new Set(projects.filter(project => project.goalId).map(project => project.id));
    const knownGoals = new Set(data.goals?.map(goal => goal.id));
    const deliveredGoalTasks = items.filter(item => (item.stage === 'done' || item.stage === 'review') &&
      (goalProjectIds.has(item.projectId) || item.goalIds?.some(id => knownGoals.has(id))));
    const goalTaskDeliveries: NonNullable<WorkSnapshot['goalTaskDeliveries']> = {};
    if (deliveredGoalTasks.length) {
      const runs = new Map([...snapshot.tasks, ...tasks].map(task => [task.id, task]));
      const owners = new Map(deliveredGoalTasks.flatMap(item => item.runIds.map(id => [id, item.id] as const)));
      const resultsById = new Map<string, WorkResult>();
      const latestByItem = new Map<string, WorkResult>();
      for (const result of data.results) {
        if (result.status !== 'done') continue;
        resultsById.set(result.id, result);
        const itemId = result.workItemId || owners.get(rootTaskId(result.taskId, runs));
        if (itemId && (latestByItem.get(itemId)?.at ?? -Infinity) < result.at) latestByItem.set(itemId, result);
      }
      for (const item of deliveredGoalTasks) {
        const acceptedResultId = item.stage === 'done' ? item.acceptedResultId : undefined;
        const acceptedVersion = item.stage === 'done' ? item.acceptedDeliveryVersion : undefined;
        const execution = acceptedResultId ? item.executions?.find(run => run.resultId === acceptedResultId)
          : acceptedVersion ? item.executions?.find(run => run.deliveryVersion === acceptedVersion)
            : workReviewExecution(item);
        const resultId = acceptedResultId || execution?.resultId;
        const result = resultId ? resultsById.get(resultId) : latestByItem.get(item.id);
        const summary = result?.summary.trim() || '';
        const archived = result?.files || execution?.files || [];
        const files = archived.map(({ path, name }) => ({ path, name }));
        const artifacts = item.artifacts.filter(value => !archived.some(file => file.source === value || file.path === value));
        const planVersion = execution?.planVersion ?? result?.planVersion;
        const reviewVersion = acceptedResultId ? item.acceptedPlanVersion ?? planVersion : planVersion;
        const criteria = item.planHistory?.find(plan => plan.version === reviewVersion)?.acceptanceCriteria || [];
        const accepted = !!(acceptedResultId || acceptedVersion);
        const acceptance = accepted || criteria.length ? {
          accepted, deliveryVersion: acceptedVersion ?? execution?.deliveryVersion ?? result?.deliveryVersion,
          checks: criteria.map((criterion, index) => ({ criterion, review: reviewVersion === planVersion ? execution?.reviews?.find(row => row.index === index) : undefined })),
        } : undefined;
        if (summary || files.length || artifacts.length || acceptance) {
          goalTaskDeliveries[item.id] = { summary, files, artifacts, acceptance };
        }
      }
    }
    return { ...snapshot, items, splits: workSplitViews(data.splits?.filter(row => row.targetIds.length), savedItems, data.goals), recentArtifacts: [...recentArtifacts.values()], goals: data.goals || [], removedItemRunIds: data.removedItemRunIds, hiddenProjectSessionIds: data.hiddenProjectSessionIds, results: this.resultPage(data.results, undefined, data.items), goalTaskDeliveries,
      importedTaskIds,
      portalWorkflowCallbacks: workCapability?.workflowCallbacks === true,
      agents: [{ id: 'internal', name: '内置 Subagent', available: internalReady, canExecute: internalReady,
        ...(internalReady ? { capabilities: { steer: workCapability?.steerAttachments !== false, attachments: workCapability?.files === true ? 'file' as const : workCapability?.images === true ? 'image' as const : undefined,
          steerAttachments: workCapability?.steerAttachments === true } } : {}) }, ...(external?.agents || [])], projects: projects.map(project => namedWorkProject(project, savedData.projectNames)),
      tasks: [...snapshot.tasks, ...tasks].map(task => ({ ...task, sceneId: task.sceneId || associated.get(task.id) || '',
        projectId: this.projects.isManagedDirectory(task.workdir || '') ? undefined
          : (task.projectId && resolvedProjectIds.get(task.projectId)) || (task.workdir ? directoryProject(projects, task.workdir)?.id : undefined) })) };
  }
  collectResults() {
    const runtime = this.runtime();
    if (!runtime.endpoint) return Promise.resolve();
    return this.refreshResults(runtime).then(() => {
      return this.processingResults ??= this.publishResults(runtime).finally(() => { this.processingResults = undefined; });
    });
  }
  private refreshResults(runtime: ReturnType<WorkNetwork['runtime']>) {
    if (this.collecting) return this.collecting;
    this.collecting = this.collect(runtime).finally(() => { this.collecting = undefined; });
    return this.collecting;
  }
  private async applyRunOutcome(endpoint: string, data: WorkData, result?: WorkResult, item?: WorkItem) {
    let stage = stageForResult(result);
    const waitingForContinuation = stage === 'review' && !!item && workRunQuestions(item).length > 0;
    const worker = item?.executions?.filter(run => run.deliveryVersion).at(-1);
    if (result?.status === 'done' && item?.handoff?.runId === result.taskId && worker &&
        worker.planVersion === (item.planHistory?.at(-1)?.version || 1)) {
      const project = (await this.projects.list(endpoint)).find(row => row.id === item.projectId);
      const goal = data.goals?.find(row => row.id === project?.goalId);
      if (!item.handoff.requireHumanAcceptance && worker.goalRevision?.goalId === project?.goalId && worker.goalRevision?.version === goal?.version) {
        const verdict = result.summary.trim().split('\n').at(-1)?.trim();
        if (verdict === 'WORK_REVIEW_PASS ' + worker.resultId && !waitingForContinuation &&
            !worker.reviews?.some(check => check.verdict !== 'pass')) stage = 'done';
        if (verdict === 'WORK_REVIEW_REVISE ' + worker.resultId) stage = 'blocked';
      }
    }
    if (item) {
      if (stage === 'review' && result && item.handoff?.status === 'started' && item.handoff.executor !== 'being' && item.handoff.runId !== result.taskId) {
        item.handoff.id = randomUUID();
        item.handoff.status = 'armed';
        delete item.handoff.runId;
      }
      setWorkStage(item, waitingForContinuation ? 'blocked' : stage, stage === 'done' ? worker : undefined);
    }
    if (data.blockers) data.blockers = data.blockers.filter(row => !(item && row.itemId === item.id) && !(result && row.taskId === result.taskId));
    if (result && stage === 'blocked') {
      const launch = item?.launches?.at(-1);
      if (result.executorFailure && launch?.taskId === result.taskId && launch.fallback && item?.activeRun?.submittedAt === undefined) {
        launch.fallback.reason = result.summary;
        result.deferCallback = true;
        return;
      }
      const retryWorker = result.status === 'done' && item?.handoff?.runId === result.taskId ? worker : undefined;
      const fallback = { budget_exhausted: '执行额度已用尽', timeout: '执行超时', interrupted: '执行已中断', failed: '执行器报告任务失败' };
      queueBlocker(data, { itemId: item?.id, taskId: retryWorker?.taskId || result.taskId, title: item?.title || result.title, executor: retryWorker?.executor || result.executor,
        sceneId: result.sceneId, reason: result.summary || fallback[result.status as keyof typeof fallback] });
    }
  }
  private async collect(runtime: ReturnType<WorkNetwork['runtime']>) {
    const { endpoint } = runtime;
    const internal = await this.readTasks();
    if (internal.endpoint !== endpoint) return;
    // Match a newly completed run against ownership saved before its dispatch.
    const data = await this.items.read(endpoint);
    const external = data.pending.length ? await this.bridge?.snapshot(data.pending.map(row => row.taskId)) : undefined;
    const visibleNative = external?.tasks || [];
    const results: WorkResult[] = [];
    const existing = new Map(data.results.map(row => [row.id, row]));
    const known = new Set(existing.keys());
    const callbackChanges = internal.tasks.filter(task => task.callback && existing.has(task.id) && existing.get(task.id)?.internalCallback !== task.callback);
    const uncollected = internal.tasks.filter(task => task.endedAt && task.endedAt >= data.since && !known.has(task.id));
    const completed = uncollected.filter(task => task.status === 'done').slice(0, 200);
    const details = completed.length ? await this.readDetails(endpoint, completed.map(task => task.id)).catch(() => []) : [];
    const byTask = new Map(details.map(detail => [detail.taskId, detail]));
    for (const task of uncollected) {
      const detail = byTask.get(task.id);
      if (!this.resultStatus(task.status) || (task.status === 'done' && !detail)) continue;
      const summary = task.error || detail?.steps.filter(step => step.kind === 'message').at(-1)?.output || '';
      results.push({ id: task.id, taskId: task.id, sceneId: task.sceneId, executor: 'internal', status: task.status, title: task.brief || '内置 Subagent', summary, at: task.endedAt!,
        ...(task.callback && { internalCallback: task.callback }),
        executorFailure: task.status === 'failed' && executorFailure.test(task.error || '') ? true : undefined });
    }
    const finished = new Set<string>();
    const nativeSubmissions = new Map<string, number>();
    for (const pending of data.pending) {
      const task = visibleNative.find(row => row.id === pending.taskId);
      // The running turn may be newer than the receipt we need to collect.
      if (!task || (task.status !== 'unknown' && !this.resultStatus(task.status) && (!pending.expectedTurn || task.activeTurnId === pending.expectedTurn))) continue;
      const detail = await this.detail(task, endpoint, data.results).catch(() => undefined);
      let turn = detail?.turns?.slice().reverse().find(({ task: run, steps }) => pending.expectedTurn
        ? run.id === pending.expectedTurn
        : steps.some(step => step.kind === 'started' && (pending.requestId
          ? step.requestId === pending.requestId
          : step.at >= pending.submittedAt - 1000 && step.input === pending.message)));
      if (turn?.task.status === 'unknown' && task.status === 'unknown' && task.nativeId && task.executor &&
          external?.agents.find(row => row.id === task.executor)?.canExecute) {
        const originalTurn = turn.task.id;
        const reconciled = await this.bridge?.adapter(task.executor).reconcileDetached?.(task.nativeId).catch(() => undefined);
        turn = reconciled?.turns?.find(row => row.task.id === originalTurn);
      }
      if (!turn || !this.resultStatus(turn.task.status)) continue;
      finished.add(pending.taskId + ':' + pending.submittedAt);
      if (known.has(turn.task.id)) continue;
      known.add(turn.task.id);
      nativeSubmissions.set(turn.task.id, pending.submittedAt);
      results.push({ id: turn.task.id, taskId: task.id, sceneId: pending.sceneId, executor: task.executor!, planVersion: pending.planVersion, goalRevision: pending.goalRevision, deferCallback: pending.deferCallback,
        status: turn.task.status, title: task.brief || task.executor!, at: turn.task.endedAt || Date.now(),
        summary: turn.task.error || (turn.task.status === 'interrupted' ? '执行已中断，请先核对已有产物。' : turn.steps.filter(step => step.kind === 'message').at(-1)?.output || ''),
        executorFailure: turn.task.status === 'failed' && executorFailure.test(turn.task.error || '') ? true : undefined });
    }
    const availabilityChanges = data.pending.flatMap(pending => {
      const agent = external?.agents.find(row => pending.taskId.startsWith(`agent_${row.id}_`));
      if (!agent) return [];
      const unknown = visibleNative.some(task => task.id === pending.taskId && task.status === 'unknown')
        && !finished.has(pending.taskId + ':' + pending.submittedAt);
      const unavailable = !agent.available || unknown;
      if (Boolean(pending.offlineNotified) === unavailable) return [];
      return [{ pending, agent, unavailable, unknown }];
    });
    const runs = new Map([...internal.tasks, ...visibleNative].map(task => [task.id, task]));
    // Portal can continue an internal run directly, without going through the Work route.
    const followups = internal.tasks.filter(task => task.parentTaskId && task.status !== 'unknown')
      .sort((a, b) => b.createdAt - a.createdAt);
    const resumedParents = new Set(followups.map(task => task.parentTaskId));
    const supersededBlocker = (row: WorkBlocker) => !row.itemId && !!row.taskId && resumedParents.has(row.taskId);
    const continuationRoots = followups.flatMap(task => {
      const root = rootTaskId(task.id, runs);
      const owner = data.items.find(row => row.runIds.includes(root));
      return owner && root !== task.id && owner.runRoots?.[task.id] !== root ? [{ ownerId: owner.id, taskId: task.id, root }] : [];
    });
    const continuations = data.items.flatMap(item => {
      if (item.stage !== 'blocked' && item.stage !== 'in_progress' && item.stage !== 'review') return [];
      const previous = item.activeRun?.taskId || item.runIds.at(-1);
      if (!previous?.startsWith('sub_')) return [];
      const next = followups.find(task => task.id !== previous && rootTaskId(task.id, runs, previous) === previous);
      return next ? [{ item, previous, next }] : [];
    });
    // Existing Work receipts can still contain the generic reason from an older client.
    const revisedErrors = data.results.flatMap(old => {
      const reason = runs.get(old.taskId)?.error;
      return old.executor === 'internal' && old.status === 'failed' && reason && reason !== old.summary ? [{ old, reason }] : [];
    });
    if (results.some(result => result.status === 'done')) {
      const projects = await this.projects.list(endpoint);
      await Promise.all(results.filter(result => result.status === 'done').map(async result => {
        const root = rootTaskId(result.taskId, runs);
        const session = runs.get(root)?.session;
        const item = data.items.find(row => row.runIds.includes(root) || row.launches?.some(launch => {
          const recovery = launch.recovery;
          return recovery && (recovery.executor === 'internal' ? session === `work-${recovery.key}`
            : recovery.nativeId && root === agentTaskId(recovery.executor, recovery.nativeId));
        }));
        const directory = runs.get(result.taskId)?.workdir || runs.get(root)?.workdir || item?.workspace?.directory
          || projects.find(row => row.id === item?.projectId)?.directory;
        result.workdir = directory;
        if (!directory || (!item && !this.projects.ownsExecutionDirectory(endpoint, directory)) ||
            (item && isReviewRun(item, root))) return;
        const files = await archiveWorkDeliveries(path.join(this.projectDirectory, 'deliveries'), directory, result.summary);
        if (files.length) result.files = files;
      }));
    }
    if (results.length || finished.size || availabilityChanges.length || revisedErrors.length || callbackChanges.length || continuations.length || continuationRoots.length || data.blockers?.some(supersededBlocker)) await this.items.update(endpoint, async current => {
      for (const task of callbackChanges) {
        const result = current.results.find(row => row.id === task.id);
        if (result) result.internalCallback = task.callback;
      }
      for (const { ownerId, taskId, root } of continuationRoots) {
        const owner = current.items.find(row => row.id === ownerId);
        if (owner) (owner.runRoots ??= {})[taskId] = root;
      }
      for (const { old, reason } of revisedErrors) {
        const result = current.results.find(row => row.id === old.id && row.summary === old.summary);
        if (result) result.summary = reason;
        const blocker = current.blockers?.find(row => row.taskId === old.taskId && row.reason === old.summary);
        if (blocker) blocker.reason = reason;
      }
      for (const { pending, agent, unavailable, unknown } of availabilityChanges) {
        const saved = current.pending.find(row => row.taskId === pending.taskId && row.submittedAt === pending.submittedAt);
        if (!saved) continue;
        saved.offlineNotified = unavailable;
        if (!unavailable) {
          current.blockers = current.blockers?.filter(row => !row.checkOnly || row.taskId !== saved.taskId);
        } else {
          const owner = current.items.find(item => item.runIds.includes(saved.taskId));
          queueBlocker(current, { title: owner?.title || workTitleFromMessage(saved.message) || '执行会话', taskId: saved.taskId, itemId: owner?.id,
            executor: agent.id, sceneId: saved.sceneId, reason: unknown ? '原执行已启动，暂时无法确认结果。请核对原会话。' : agent.message || '执行器已离线，暂时无法确认本轮结果。', checkOnly: true });
        }
      }
      const resumed = new Set<string>();
      for (const { item, previous, next } of continuations) {
        const saved = current.items.find(row => row.id === item.id);
        if (!saved || saved.stage !== item.stage || (saved.activeRun?.taskId || saved.runIds.at(-1)) !== previous) continue;
        const planVersion = saved.runPlans?.[previous];
        const goalRevision = saved.runGoals?.[previous];
        if (planVersion !== undefined) (saved.runPlans ??= {})[next.id] = planVersion;
        if (goalRevision) (saved.runGoals ??= {})[next.id] = goalRevision;
        setContinuedRun(saved, { taskId: next.id });
        resumed.add(saved.id);
      }
      const recorded = new Set(current.results.map(row => row.id));
      for (const result of results) {
        if (recorded.has(result.id)) continue;
        const root = rootTaskId(result.taskId, runs);
        const owner = current.items.find(row => row.runIds.includes(root));
        if (owner) {
          result.planVersion ??= owner.runPlans?.[result.taskId];
          if (result.executor === 'internal') result.goalRevision ??= owner.runGoals?.[result.taskId];
          recordWorkExecution(owner, result);
        }
        if (!owner) await this.applyRunOutcome(endpoint, current, result);
        current.results.push(result);
      }
      current.pending = current.pending.filter(row => !finished.has(row.taskId + ':' + row.submittedAt));
      current.blockers = current.blockers?.filter(row => !supersededBlocker(row));
      for (const item of current.items) {
        const active = item.activeRun;
        if (active && resumed.has(item.id)) {
          const outcome = current.results.find(result => result.id === active.taskId);
          if (outcome && recorded.has(outcome.id)) {
            outcome.planVersion ??= item.runPlans?.[active.taskId];
            outcome.goalRevision ??= item.runGoals?.[active.taskId];
            recordWorkExecution(item, outcome);
          }
          await this.applyRunOutcome(endpoint, current, outcome, item);
          continue;
        }
        if (item.stage !== 'in_progress') continue;
        const root = item.runIds.at(-1);
        const outcome = results.filter(result => active
          ? result.taskId === active.taskId && (active.submittedAt === undefined || nativeSubmissions.get(result.id) === active.submittedAt)
          : rootTaskId(result.taskId, runs) === root).sort((a, b) => b.at - a.at)[0];
        if (outcome) await this.applyRunOutcome(endpoint, current, outcome, item);
      }
    });
  }
  private async publishResults(runtime: ReturnType<WorkNetwork['runtime']>) {
    const { endpoint } = runtime;
    if (this.runtime().endpoint !== endpoint) return;
    const state = await this.items.read(endpoint);
    for (const item of state.items) {
      if (item.stage === 'cancelled' || item.stage === 'done' || this.startingItems.has(endpoint + ':' + item.id)) continue;
      const launch = item.launches?.at(-1);
      if (!launch?.fallback?.reason) continue;
      if (workRunQuestions(item).length) continue;
      const requestId = 'fallback-' + createHash('sha256').update(launch.id).digest('hex').slice(0, 32);
      // A changed item may have started or been cancelled since this snapshot.
      await this.startItem(endpoint, item.id, launch.sceneId, AbortSignal.timeout(30_000), {}, undefined, {
        requestId, executor: launch.fallback.executor, instruction: launch.fallback.instruction, replaces: launch.id,
      }).catch(error => { if (!(error instanceof AgentError)) throw error; });
    }
    await this.dispatchRules(endpoint);
    if (!runtime.pid) return;
    const currentState = await this.items.read(endpoint);
    const { items, results } = currentState;
    // Heart accepts the webhook while a human turn is still streaming, but
    // may not wake Being for that event until the active turn has finished.
    const questionAnswers = this.chatSending() ? [] : items.flatMap(item => (item.questions || []).flatMap(question => {
      const resume = question.resume;
      if (!resume || question.status !== 'answered' || resume.callback?.delivered ||
          (resume.callback?.error && (!resume.callback.retryAt || resume.callback.retryAt > Date.now()))) return [];
      if (workQuestionMatchesRun(item, resume) && this.awaitingResult(item, currentState)) return [];
      return [{ item, question, resume }];
    })).slice(0, 10);
    const answerDeliveries = Promise.all(questionAnswers.map(async ({ item, question, resume }) => {
      const receipt = item.stage === 'done' || item.stage === 'cancelled' || !workQuestionMatchesRun(item, resume)
        ? { delivered: false, error: '事项或原执行已经变化。' }
        : !this.sceneIds().includes(resume.sceneId) ? { delivered: false, error: '来源对话已不可用。' }
          : await this.sendPortalCallback(runtime, '/api/work/questions/answered', {
            item_id: item.id, question_id: question.id, scene_id: resume.sceneId, task_id: resume.taskId,
          });
      return { itemId: item.id, questionId: question.id, receipt };
    }));
    const scheduled = results.filter(row => row.executor !== 'internal' && row.status !== 'cancelled' && !row.deferCallback && !row.delivered &&
      (!row.delivery || (row.delivery.retryAt !== undefined && row.delivery.retryAt <= Date.now()))).slice(0, 10);
    const callbacks = items.flatMap(item => {
      const flow = item.workflow;
      if (!flow || flow.callback?.delivered || (flow.callback && (flow.callback.retryAt === undefined || flow.callback.retryAt > Date.now()))) return [];
      const worker = results.find(result => result.taskId === flow.workerTaskId);
      if (!worker) return [];
      const review = results.find(result => result.taskId === flow.reviewTaskId);
      const reviewError = flow.reviewError;
      if (worker.status === 'done' && !review && !reviewError) return [];
      const title = item.title.slice(0, 200);
      const summary = [`[查看事项任务](beings://work/${item.id})`,
        `执行（${worker.executor}）：${worker.summary.slice(-600) || worker.status}`,
        review ? `审核（${review.executor}）：${review.summary.slice(-600) || review.status}` : reviewError && `审核派发失败：${reviewError.slice(0, 240)}`,
      ].filter(Boolean).join('\n\n');
      return [{ itemId: item.id, result: { ...worker, id: `${worker.taskId}:workflow`, sceneId: flow.sceneId,
        title, summary, status: review?.status || (reviewError ? 'failed' as const : worker.status) }, reviewTaskId: review?.taskId,
        resultIds: review ? [worker.id, review.id] : [worker.id] }];
    }).slice(0, 10);
    // The receipt acknowledges delivery to Being. Only the version-checked Work update accepts the task.
    const beingReviews = items.flatMap(item => {
      const rule = item.handoff;
      if (rule?.executor !== 'being' || !['armed', 'started'].includes(rule.status)) return [];
      if (workRunQuestions(item).length) return [];
      const run = item.executions?.at(-1);
      if (!run || run.status === 'cancelled') return [];
      if (run.status === 'done' ? item.stage !== 'review' || !run.deliveryVersion : item.stage !== 'blocked') return [];
      const previous = rule.callback;
      if (previous?.resultId === run.resultId && (previous.delivered || !previous.retryAt || previous.retryAt > Date.now())) return [];
      const worker = results.find(result => result.id === run.resultId);
      if (!worker) return [];
      const summary = run.status !== 'done'
        ? `[查看事项任务](beings://work/${item.id})\n执行结束（${run.status}）：${worker.summary.slice(-1500) || run.status}`
        : [
        '事项自动审核请求。请在来源对话主动办理这项验收，无需等待用户再次发消息。',
        `先用 portal_work 的 task.get 读任务 ${item.id} 摘要，再用 delivery.get 读取回执 ${worker.id}。用 task.get 的 requirements 核对验收标准，并检查交付 v${run.deliveryVersion} 的文件与证据。`,
        ...(item.workspace ? [`本次交付位于 ${item.workspace.branch}，请在 ${item.workspace.directory} 验收。`] : []),
        `审核要求：${rule.instruction}`,
        `通过后登记产物，用 @work accept 提交 item_id、resultId:"${worker.id}" 和核对时的 expectedVersion；跨版本验收还须提供交付原要求版本 deliveryPlanVersion。读回任务，再检查所属目标的其他任务和整体验收条件，条件齐全时完成目标。`,
        '有分项核对结果时，在整体验收前用 portal_work 的 delivery.review-criterion 将每项结论和依据写入本版交付。不通过时记录缺陷并退回；遇到必须由人确认的要求则保留待审核，说明需要决定的事项。用 @work artifact {item_id,value} 登记已核验的项目文件。',
      ].join('\n');
      return [{ reviewRuleId: rule.id, itemId: item.id, result: { ...worker, sceneId: rule.sceneId, title: item.title, summary,
        id: worker.executor === 'internal' ? worker.taskId + ':workflow' : worker.id + ':being-review' },
        reviewTaskId: undefined, workerResultId: worker.id }];
    }).slice(0, 10);
    const events: { result: WorkResult; itemId?: string; reviewTaskId?: string; reviewRuleId?: string; workerResultId?: string; resultIds?: string[] }[] = [
      ...scheduled.map(result => {
        const child = items.find(item => item.id === result.workItemId);
        const parent = items.find(item => item.id === child?.parentId);
        const launch = child?.launches?.find(row => row.taskId === result.taskId);
        const group = launch && parent?.runGroups?.find(row => row.launchId === (launch.replaces || launch.id));
        if (!parent || !group || child?.executions?.find(row => row.taskId === result.taskId)?.resultId !== result.id) return { result };
        const hint = `并行协作子任务交付。用 portal_work run.group 读取整组：${JSON.stringify({ item_id: parent.id, request_id: group.id })}。等其余子任务回执到齐后再做整组汇报。`;
        return { result: { ...result, summary: [result.summary.slice(-1600), hint].filter(Boolean).join('\n\n') } };
      }),
      ...callbacks,
      ...beingReviews,
    ];
    const deliveries = await Promise.all(events.map(async ({ result, itemId, reviewTaskId, reviewRuleId, workerResultId, resultIds }) => {
      const payload = { task_id: result.taskId, event_id: result.id, scene_id: result.sceneId, executor: result.executor,
        title: result.title.slice(0, 200), status: result.status, summary: itemId ? result.summary : result.summary.slice(-2000),
        ...(itemId && (!reviewRuleId || result.executor === 'internal') ? { workflow: { work_id: itemId, review_task_id: reviewTaskId } } : {}) };
      const { delivered, error, retryAt } = await this.sendPortalCallback(runtime, '/api/subagent/results', payload);
      return { itemId, reviewRuleId, workerResultId, id: result.id, resultIds: resultIds || [workerResultId || result.id],
        delivered, delivery: error ? { error, retryAt } : undefined };
    }));
    const answers = await answerDeliveries;
    if (deliveries.length || answers.length) await this.items.update(endpoint, current => {
      for (const { itemId, questionId, receipt } of answers) {
        const question = current.items.find(item => item.id === itemId)?.questions?.find(row => row.id === questionId);
        if (question?.resume) question.resume.callback = receipt;
      }
      for (const { itemId, reviewRuleId, workerResultId, id, resultIds, ...delivery } of deliveries) {
        for (const resultId of resultIds) {
          const result = current.results.find(row => row.id === resultId);
          if (result) Object.assign(result, delivery);
        }
        if (reviewRuleId && workerResultId) {
          const owner = current.items.find(row => row.id === itemId);
          const rule = owner?.handoff;
          if (!rule || rule.id !== reviewRuleId || owner?.executions?.at(-1)?.resultId !== workerResultId) continue;
          rule.callback = { resultId: workerResultId, delivered: delivery.delivered, ...delivery.delivery };
          if (delivery.delivered) rule.status = 'started';
          else if (!delivery.delivery?.retryAt) {
            rule.status = 'failed';
            rule.error = delivery.delivery?.error;
            queueBlocker(current, { itemId, title: owner.title, executor: 'being', rule: 'handoff', sceneId: rule.sceneId, reason: rule.error || '审核请求发送失败' });
          }
        } else if (itemId) {
          const flow = current.items.find(item => item.id === itemId)?.workflow;
          if (flow && `${flow.workerTaskId}:workflow` === id) flow.callback = { delivered: delivery.delivered, ...delivery.delivery };
        }
      }
    });
  }

  private async sendPortalCallback(runtime: ReturnType<WorkNetwork['runtime']>, pathname: string, payload: object) {
    const response = await this.portalRequest(runtime, pathname, payload, AbortSignal.timeout(30_000), {}).catch(() => undefined);
    if (response?.ok) return { delivered: true };
    const status = response?.status;
    const retry = status === undefined || status >= 500 || status === 408 || status === 409 || status === 429;
    return { delivered: false, error: status ? `回执送达失败（HTTP ${status}）` : '无法连接 Portal 回执接口',
      retryAt: retry ? Date.now() + 30_000 : undefined };
  }
  private resultStatus(status: SceneTask['status']): status is WorkResult['status'] {
    return status !== 'queued' && status !== 'running' && status !== 'unknown';
  }

  private async recordContinuation(endpoint: string, root: string, taskId: string, { planVersion, goalRevision }: RunVersions, pending?: PendingWorkResult) {
    await this.items.update(endpoint, async data => {
      const item = data.items.find(row => row.runIds.includes(root));
      if (data.blockers) data.blockers = data.blockers.filter(row => !(item && row.itemId === item.id) && row.taskId !== root && row.taskId !== taskId);
      if (pending) data.pending.push({ ...pending, planVersion, goalRevision, sceneId: nativeSourceScenes(data).get(taskId) || pending.sceneId });
      if (!item) return;
      if (taskId !== root) (item.runRoots ??= {})[taskId] = root;
      if (!pending && planVersion) (item.runPlans ??= {})[taskId] = planVersion;
      if (!pending && goalRevision) (item.runGoals ??= {})[taskId] = goalRevision;
      setContinuedRun(item, { taskId, submittedAt: pending?.submittedAt });
      const outcome = pending ? undefined : data.results.find(result => result.taskId === taskId);
      if (outcome) {
        outcome.planVersion ??= planVersion;
        outcome.goalRevision ??= goalRevision;
        recordWorkExecution(item, outcome);
      }
      await this.applyRunOutcome(endpoint, data, outcome, item);
    });
  }

  private awaitingResult(item: WorkItem, data: Awaited<ReturnType<WorkItems['read']>>) {
    const active = item.activeRun;
    return active && (active.taskId.startsWith('agent_') ? data.pending.some(row => row.taskId === active.taskId
      && (active.submittedAt === undefined || row.submittedAt === active.submittedAt))
      : !data.results.some(row => row.taskId === active.taskId));
  }

  private async checkClose(endpoint: string, items: WorkItem[], stage: WorkStage, data: WorkData, accepting = false) {
    if (stage !== 'done' && stage !== 'cancelled') return;
    const closing = items.filter(item => item.stage !== stage);
    for (const item of closing) {
      if (stage === 'done') {
        if (workRunQuestions(item).length)
          throw new AgentError('请等阻塞问题处理完、原会话续跑完成后再验收或完成任务。', 409);
        const delivery = item.executions?.filter(run => run.deliveryVersion !== undefined).at(-1);
        if (delivery?.reviews?.some(row => row.verdict !== 'pass'))
          throw new AgentError('这版交付还有退回或未核实的验收项，请先复核。', 409);
        const resultId = delivery?.resultId ?? data.results.filter(row => row.workItemId === item.id && row.status === 'done').at(-1)?.id;
        const acceptedVersion = item.acceptedPlanVersion ?? delivery?.planVersion ?? 1;
        if (!accepting && resultId && (item.acceptedResultId !== resultId || acceptedVersion !== (item.planHistory?.at(-1)?.version || 1)))
          throw new AgentError('请打开交付并按当前版本验收，再结案。', 409);
      }
      if (stage === 'done' && item.workflow && (item.handoff?.status === 'armed' || item.handoff?.status === 'starting') && !item.workflow.callback)
        throw new AgentError('请等待编排审核结束后再结案。', 409);
      if (this.startingItems.has(endpoint + ':' + item.id) || ['starting', 'unconfirmed'].includes(item.launches?.at(-1)?.status || '') ||
          (item.dispatch && !item.dispatch.error && item.dispatch.expiresAt > Date.now()) || this.awaitingResult(item, data))
        throw new AgentError(stage === 'cancelled' ? '派发或执行尚未结束，请先核对派发、停止运行并等待回执，再取消任务。' : '请先确认派发并等待执行结束、收集交付后再结案。', 409);
    }
    // Portal can continue a failed internal session before Work receives the new run.
    const internalRoots = new Set(closing.flatMap(item => item.runIds.filter(id => id.startsWith('sub_'))));
    if (internalRoots.size) {
      const snapshot = await this.readTasks();
      if (snapshot.endpoint !== endpoint || this.runtime().endpoint !== endpoint) throw new AgentError('Being 连接已变化，请重新打开事项。', 409);
      const byId = new Map(snapshot.tasks.map(task => [task.id, task]));
      const collected = new Set(data.results.map(result => result.id));
      if (snapshot.tasks.some(task => (task.status === 'queued' || task.status === 'running' ||
          (task.endedAt && task.endedAt >= data.since && this.resultStatus(task.status) && !collected.has(task.id))) &&
          internalRoots.has(rootTaskId(task.id, byId))))
        throw new AgentError('内置执行尚未结束或收集回执，请稍后再完成或取消任务。', 409);
    }
    const nativeIds = new Set(closing.flatMap(item => item.runIds.filter(id => id.startsWith('agent_'))));
    if (!nativeIds.size || !this.bridge) return;
    // A user can continue a linked session directly in its native client.
    this.bridge.invalidate();
    const { tasks } = await this.bridge.snapshot([...nativeIds]);
    if (this.runtime().endpoint !== endpoint) throw new AgentError('Being 连接已变化，请重新打开事项。', 409);
    if ([...this.activeRunRoots(tasks)].some(id => nativeIds.has(id)))
      throw new AgentError('原生会话正在执行，请等执行结束后再完成或取消任务。', 409);
  }

  private async requireCollectedRun(endpoint: string, root: string) {
    const data = await this.items.read(endpoint);
    const owner = data.items.find(item => item.runIds.includes(root));
    const activeTask = owner?.activeRun?.taskId;
    if (owner && (owner.goal || owner.specification || owner.acceptanceCriteria?.length ||
        (activeTask && (owner.runGoals?.[activeTask] || data.pending.some(row => row.taskId === activeTask && row.goalRevision)))) && this.awaitingResult(owner, data))
      throw new AgentError('请等待上一轮结束并收集交付，再开始下一轮。', 409);
    return owner;
  }

  private async withContinuation<T>(endpoint: string, root: string, submit: (owner?: WorkItem, goal?: WorkGoal, answers?: string) => Promise<T>,
    resume?: { id: string; taskId: string; sceneId: string | null }) {
    const owner = await this.requireCollectedRun(endpoint, root);
    const question = resume && owner?.questions?.find(row => row.id === resume.id);
    if (resume && (!owner || owner.stage === 'done' || owner.stage === 'cancelled' || question?.status !== 'answered' ||
        !question.resume || question.resume.taskId !== resume.taskId || question.resume.sceneId !== resume.sceneId || !workQuestionMatchesRun(owner, question.resume)))
      throw new AgentError('答复或原执行会话已变化，请先核对事项。', 409);
    if (!owner) return submit();
    if (workBlockingQuestion(owner)) throw new AgentError('请先答复当前执行的阻塞问题。', 409);
    if (owner.workflow && !owner.workflow.callback) throw new AgentError('任务正在编排中，请等执行和审核结束后续聊。', 409);
    const key = endpoint + ':' + owner.id;
    if (this.startingItems.has(key)) throw new AgentError('工作正在启动，请稍后续聊。', 409);
    this.startingItems.set(key, undefined);
    try {
      const [projects, data] = await Promise.all([this.projects.list(endpoint), this.items.read(endpoint)]);
      const project = projects.find(row => row.id === owner.projectId);
      const answers = question && workRunQuestions(owner).filter(row => row.status === 'answered')
        .map(row => `用户对「${row.prompt}」的答复：${row.answer}`).join('\n\n');
      return await submit(owner, data.goals?.find(goal => goal.id === project?.goalId), answers);
    }
    finally { this.startingItems.delete(key); }
  }

  private continuationVersions(owner: WorkItem | undefined, goal: WorkGoal | undefined, request: Request): RunVersions {
    const selected = request.headers.get(workPlanVersionHeader);
    const planVersion = owner ? owner.planHistory?.at(-1)?.version || 1 : undefined;
    if (selected !== null && (!planVersion || selected !== workPlanVersionToken(planVersion, goal))) throw new AgentError('目标或任务要求已更新，请同步后重试。', 409);
    return { planVersion, goalRevision: workGoalRevision(goal) };
  }

  private async continueNative(endpoint: string, task: SceneTask, sceneId: string, message: string, request: Request, retryTurnId?: string, questionId?: string) {
    await this.withContinuation(endpoint, task.id, async (owner, goal, answers) => {
      const versions = retryTurnId ? owner?.executions?.filter(run => run.taskId === task.id).at(-1) || {} : this.continuationVersions(owner, goal, request);
      if (answers) message = `${answers}\n\n${message}`;
      if (!retryTurnId && Buffer.byteLength(message) > 16000) throw new AgentError('续聊内容过长，请缩短后重试。', 400);
      const submittedAt = Date.now();
      const turn: AgentTurn | void = await this.bridge!.send(task, message, retryTurnId);
      const pending = {
        taskId: task.id, sceneId, message, submittedAt,
        ...(turn && ('turnId' in turn ? { expectedTurn: task.id + ':' + turn.turnId } : { requestId: turn.requestId })),
      };
      await this.recordContinuation(endpoint, task.id, task.id, versions, pending);
    }, questionId === undefined ? undefined : { id: questionId, taskId: task.id, sceneId: request.headers.get('X-Work-Scene') });
  }

  private async saveAutomation(endpoint: string, item: WorkItem, input: unknown, headers: Record<string, string>, overview: boolean) {
    const body = input as { scene_id?: unknown; handoff?: unknown; wakeup?: unknown } | null;
    const sceneId = body?.scene_id;
    if (typeof sceneId !== 'string' || !this.sceneIds().includes(sceneId)) throw new AgentError('请选择当前客户端对话。', 400);
    if (!body || (!Object.hasOwn(body, 'handoff') && !Object.hasOwn(body, 'wakeup')))
      throw new AgentError('请指定要配置的交接或唤醒。', 400);
    const snapshot = await this.snapshot();
    const validate = (raw: unknown, review = false) => {
      const rule = raw as { executor?: unknown; instruction?: unknown };
      const being = review && rule?.executor === 'being';
      if (being && !snapshot.portalWorkflowCallbacks) throw new AgentError('当前 Portal 版本不支持 Being 自动审核。', 503);
      if (!rule || typeof rule.executor !== 'string' || (!being && !snapshot.agents?.some(agent => agent.id === rule.executor)) ||
        typeof rule.instruction !== 'string' || !rule.instruction.trim() || rule.instruction.length > 1000)
        throw new AgentError('请选择执行器并填写本轮指令。', 400);
      return { id: randomUUID(), executor: rule.executor, instruction: rule.instruction.trim(), sceneId, status: 'armed' } satisfies WorkRule;
    };
    let handoff: WorkItem['handoff'];
    if (body.handoff != null) {
      const rule = validate(body.handoff, true);
      const { requireHumanAcceptance } = body.handoff as { requireHumanAcceptance?: unknown };
      if (requireHumanAcceptance !== undefined && typeof requireHumanAcceptance !== 'boolean')
        throw new AgentError('请选择是否保留人工验收。', 400);
      if (requireHumanAcceptance && rule.executor === 'being')
        throw new AgentError('人工验收前的复核请选择独立执行器。', 400);
      handoff = { ...rule, kind: 'review', ...(requireHumanAcceptance && { requireHumanAcceptance }) };
    }
    let wakeup: WorkItem['wakeup'];
    if (body.wakeup != null) {
      const trigger = body.wakeup as Partial<WorkWakeupTrigger> & { enabled?: boolean };
      if (trigger.enabled !== undefined && typeof trigger.enabled !== 'boolean') throw new AgentError('请选择是否启用自动唤醒。', 400);
      const rule = validate(body.wakeup);
      if (trigger.kind === 'at' && typeof trigger.at === 'number' && Number.isFinite(trigger.at) && trigger.at > Date.now()) {
        wakeup = { ...rule, kind: 'at', at: trigger.at };
      } else if (trigger.kind === 'children_done') {
        wakeup = { ...rule, kind: 'children_done' };
      } else if (trigger.kind === 'task_done' && typeof trigger.itemId === 'string') {
        wakeup = { ...rule, kind: 'task_done', itemId: trigger.itemId };
      } else throw new AgentError('请选择未来时间、同项目的其他任务或全部子任务。', 400);
      if (trigger.enabled === false) wakeup.status = 'paused';
    }
    const saved = await this.items.update(endpoint, state => {
      const current = state.items.find(row => row.id === item.id)!;
      if (this.startingItems.has(endpoint + ':' + item.id)) throw new AgentError('任务正在启动，请稍后修改自动规则。', 409);
      if ((Object.hasOwn(body, 'handoff') && current.handoff?.status === 'starting') ||
        (Object.hasOwn(body, 'wakeup') && current.wakeup?.status === 'starting'))
        throw new AgentError('请先核对自动派发回执，再修改规则。', 409);
      if ((handoff || wakeup) && current.projectId && !snapshot.projects.some(project => project.id === current.projectId))
        throw new AgentError('任务所属项目当前不可用，请检查项目关联。', 409);
      if (Object.hasOwn(body, 'handoff')) {
        if (current.workflow && !current.workflow.callback)
          throw new AgentError('编排中的审核规则将在本次回执后解锁。', 409);
        if (current.handoff?.runId && current.handoff.runId === current.activeRun?.taskId && this.awaitingResult(current, state))
          throw new AgentError('请等待本轮审核结束后再修改审核规则。', 409);
        current.handoff = handoff || undefined;
        current.projectHandoffDisabled = !handoff;
      }
      if (Object.hasOwn(body, 'wakeup')) {
        if (wakeup?.kind === 'task_done' && !state.items.some(row => row.id === wakeup.itemId && row.projectId === current.projectId))
          throw new AgentError('请选择同项目中的前置任务。', 400);
        current.wakeup = wakeup;
        if (wakeup) checkWorkDependencyCycle(current, state.items);
      }
      current.updatedAt = Date.now();
      return current;
    });
    return Response.json(overview ? { id: saved.id } : saved, { headers });
  }

  private eligibleRule(item: WorkItem, rows: WorkItem[], results: WorkResult[], key: 'handoff' | 'wakeup') {
    if (key === 'handoff') return item.stage === 'review' && (!item.workflow || item.workflow.callback ||
      results.some(result => result.taskId === item.workflow?.workerTaskId && result.status === 'done'));
    if (!item.wakeup || (item.stage !== 'todo' && item.stage !== 'blocked')) return false;
    const rule = item.wakeup;
    if (rule.kind === 'at') return rule.at <= Date.now();
    return !workDependencyWait(item, rows);
  }

  private async dispatchRules(endpoint: string) {
    let state = await this.items.read(endpoint);
    const recovering = state.items.filter(item => {
      const launch = item.launches?.at(-1);
      return launch?.recovery &&
        (launch.status === 'starting' || launch.status === 'unconfirmed') && !this.startingItems.has(endpoint + ':' + item.id);
    });
    if (recovering.length) {
      await Promise.allSettled(recovering.map(item => this.recoverLaunch(endpoint, item)));
      state = await this.items.read(endpoint);
    }
    const waiting = new Set(this.openBlockers(state).map(row => row.itemId));
    for (const item of state.items) {
      if (waiting.has(item.id) || this.startingItems.has(endpoint + ':' + item.id) ||
          workRunQuestions(item).length) continue;
      for (const key of ['handoff', 'wakeup'] as const) {
        const rule = item[key];
        if (!rule || (key === 'handoff' && rule.executor === 'being') || (rule.status !== 'starting' && (rule.status !== 'armed' || !this.eligibleRule(item, state.items, state.results, key)))) continue;
        let failure = '上次启动时客户端退出，请核对运行记录后重新启用。';
        if (rule.status === 'armed') {
          if (!this.sceneIds().includes(rule.sceneId)) failure = '来源对话已不可用，请从当前对话重新启用。';
          else {
            const dependency = item.wakeup?.kind === 'task_done' ? item.wakeup.itemId : '';
            const related = key === 'handoff' ? [item] : state.items.filter(row =>
              dependency ? row.id === dependency : item.wakeup?.kind === 'children_done' && row.parentId === item.id);
            const context = related.map(row => {
              const delivery = key === 'handoff'
                ? row.executions?.findLast(run => run.deliveryVersion)
                : row.executions?.find(run => run.deliveryVersion !== undefined && run.deliveryVersion === row.acceptedDeliveryVersion);
              const taskId = row.activeRun?.taskId || row.runIds.at(-1);
              const outcome = delivery ? state.results.find(result => result.id === delivery.resultId) : state.results.findLast(result => result.taskId === taskId);
              const files = (delivery?.files || outcome?.files)?.map(file => key === 'handoff' ? file.source : file.path);
              const input = files?.length ? files.join('\n') : outcome?.summary.slice(key === 'handoff' ? -1400 : -300);
              if (key === 'handoff') return input ? '待审核交付：\n' + input : '';
              return '前置任务「' + row.title + '」' + (input ? '交付：\n' + input : workStages[row.stage]);
            }).join('\n');
            try {
              const response = await this.startItem(endpoint, item.id, rule.sceneId, AbortSignal.timeout(30_000), {}, { key, rule, context });
              if (response.ok) continue;
              const body = await response.text();
              failure = `启动失败（${response.status}）${body ? '：' + body.slice(0, 240) : ''}`;
            } catch (error) {
              if (error instanceof AgentError && error.status === 409 && !(error instanceof ExecutorUnavailable)) continue;
              failure = (error as Error).message;
            }
          }
        }
        const { items } = await this.items.read(endpoint);
        const launch = items.find(row => row.id === item.id)?.launches?.find(row => row.id === rule.id);
        if (launch?.status === 'starting' || launch?.status === 'unconfirmed') continue;
        if (rule.status === 'starting' && launch?.error) failure = launch.error;
        await this.items.update(endpoint, current => {
          const owner = current.items.find(row => row.id === item.id);
          const saved = owner?.[key];
          if (saved?.id === rule.id && (saved.status === 'armed' || saved.status === 'starting')) {
            saved.status = 'failed';
            saved.error = failure;
            if (owner) queueBlocker(current, { itemId: owner.id, title: owner.title, executor: saved.executor,
              rule: key, sceneId: saved.sceneId, reason: failure });
            if (owner?.workflow && !owner.workflow.callback && key === 'handoff') {
              owner.workflow.reviewError = failure;
              setWorkStage(owner, 'blocked');
            }
          }
        });
      }
    }
  }
  private async portalCapability(runtime: ReturnType<WorkNetwork['runtime']>) {
    if (!runtime.pid) return;
    const [ready, capability] = await Promise.all(['.portal-ready.json', '.portal-work.json'].map(file => readFile(path.join(runtime.directory, file), 'utf8').then(JSON.parse)));
    if (ready.pid !== runtime.pid || capability.pid !== runtime.pid || !ready.nonce || capability.nonce !== ready.nonce ||
        !Number.isInteger(capability.port) || capability.port < 1 || capability.port > 65535 || typeof capability.token !== 'string') return;
    return capability;
  }
  private async portalRequest(runtime: ReturnType<WorkNetwork['runtime']>, pathname: string, input: object, signal: AbortSignal, headers: Record<string, string>, launch?: LaunchTransport) {
    const capability = await this.portalCapability(runtime);
    if (!capability) return Response.json({ error: '当前 Portal 未提供事项接口，请重启 Portal。' }, { status: 503, headers });
    if (launch?.onPortalSend) await launch.onPortalSend(typeof capability.launchAdmission === 'string' && capability.launchAdmission || undefined);
    const current = this.runtime();
    if (current.endpoint !== runtime.endpoint || current.pid !== runtime.pid) return Response.json({ error: 'Portal 已切换，请重试。' }, { status: 409, headers });
    const binary = input instanceof ReadableStream;
    const request: RequestInit & { duplex?: 'half' } = {
      method: 'POST', body: binary ? input : JSON.stringify(input),
      ...(binary && { duplex: 'half' as const }),
      headers: { 'Content-Type': binary ? 'application/octet-stream' : 'application/json', Authorization: `Bearer ${capability.token}`,
        ...(launch?.key ? { 'X-Work-Launch': launch.key } : {}) },
      signal, redirect: 'error',
    };
    const response = await this.fetcher(`http://127.0.0.1:${capability.port}${pathname}`, request);
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers: {
      ...headers, 'Content-Type': response.headers.get('Content-Type') || 'application/octet-stream',
    } });
  }

  private async taskReadStatuses(endpoint: string, items: WorkItem[], results: WorkResult[]) {
    if (!items.some(item => item.runIds.length || item.activeRun)) return new Map<string, SceneTask>();
    const nativeIds = [...new Set(items.flatMap(item => [...item.runIds, ...(item.activeRun ? [item.activeRun.taskId] : [])]))]
      .filter(id => id.startsWith('agent_'));
    const [snapshot, external] = await Promise.all([
      this.readTasks(), nativeIds.length ? this.bridge?.snapshot(nativeIds) : undefined,
    ]);
    if (snapshot.endpoint !== endpoint || this.runtime().endpoint !== endpoint) throw new AgentError('Being 连接已变化，请重新读取事项。', 409);
    return new Map([...snapshot.tasks, ...(external?.tasks || [])].map(task => [task.id, recordedTaskStatus(task, results)]));
  }

  private async taskReadPage(request: Request, endpoint: string, query: URLSearchParams, attentionOnly: boolean) {
    const scope = query.get('scope');
    const scene = request.headers.get('X-Work-Scene');
    if (scope !== null && scope !== 'all') throw new AgentError('scope 仅支持 all。', 400);
    if (!scene && scope !== 'all') throw new AgentError('请在当前对话读取，或明确传入 scope=all。', 400);
    const data = await this.items.read(endpoint);
    const blockers = new Map(this.openBlockers(data).map(row => [row.itemId, row]));
    const tasks = await this.taskReadStatuses(endpoint, data.items, data.results);
    const items = data.items.filter(item => scope === 'all' || item.sourceSceneId === scene || item.launches?.at(-1)?.sceneId === scene
      || blockers.get(item.id)?.sceneId === scene || item.runIds.some(run => tasks.get(run)?.sceneId === scene));
    const rank = { answer_question: 0, inspect_blocker: 1, check_delivery: 2, review_delivery: 3 };
    const rows = items.map(item => workReadTask(item, tasks, blockers.get(item.id)))
      .filter(row => (!attentionOnly && scope === 'all') || row.attention)
      .sort((a, b) => (a.attention ? rank[a.attention.kind] : 4) - (b.attention ? rank[b.attention.kind] : 4)
        || b.updated_at - a.updated_at || a.id.localeCompare(b.id));
    return workReadPage(rows, query.get('cursor'));
  }

  private async runGroupRequest(request: Request, endpoint: string, itemId: string, requestId: string | undefined, headers: Record<string, string>) {
    if (request.method === 'POST') {
      const input = await request.json().catch(() => null);
      const id = requestId ?? input?.request_id;
      const sceneId = input?.scene_id;
      if (typeof id !== 'string' || !workRunGroupId.test(id)) throw new AgentError('并行派发需要有效的 request_id。', 400);
      const scene = request.headers.get('X-Work-Scene');
      if (typeof sceneId !== 'string' || !this.sceneIds().includes(sceneId) || (scene && scene !== sceneId))
        throw new AgentError('请使用当前对话派发子任务。', 400);
      const runs = requestId ? undefined : workRunGroupRuns(input.runs);
      request.signal.throwIfAborted();
      const group = await this.items.update(endpoint, data => {
        const parent = data.items.find(item => item.id === itemId);
        if (!parent) throw new AgentError('工作不存在。', 404);
        const existing = parent.runGroups?.find(row => row.id === id);
        if (existing) {
          if (existing.sceneId !== sceneId || (runs && JSON.stringify(existing.runs.map(({ error, ...run }) => run)) !== JSON.stringify(runs)))
            throw new AgentError('此 request_id 已用于另一组派发，请使用原参数或新的 ID。', 409);
          return existing;
        }
        if (!runs) throw new AgentError('找不到该组并行派发。', 404);
        if (runs.some(run => !data.items.some(item => item.id === run.itemId && item.parentId === itemId)))
          throw new AgentError('只能并行派发当前事项的直接子任务。', 400);
        const launchId = 'group-' + createHash('sha256').update(JSON.stringify([itemId, id])).digest('hex').slice(0, 32);
        const created = { id, sceneId, launchId, runs };
        (parent.runGroups ??= []).push(created);
        return created;
      });
      const key = endpoint + ':' + group.launchId;
      const state = await this.items.read(endpoint);
      if (this.runtime().endpoint !== endpoint) throw new AgentError('Being 已切换，请重试。', 409);
      if (!this.startingGroups.has(key)) {
        const children = new Map(state.items.map(item => [item.id, item]));
        const receipt = (item: WorkItem) => this.launchStatus(endpoint, item, group.launchId);
        const pending = group.runs.filter(run => {
          const child = children.get(run.itemId);
          const status = child && receipt(child).status;
          return requestId ? status === 'not_started' && !run.error : status !== 'started' && status !== 'starting';
        });
        if (!pending.length) return Response.json(workRunGroupSummary(state, itemId, group, false, receipt), { headers });
        this.startingGroups.add(key);
        void Promise.allSettled(pending.map(async run => {
          let error: string | undefined;
          try {
            const child = children.get(run.itemId);
            if (!child || child.parentId !== itemId)
              throw new AgentError('子任务已移除或移动。', 409);
            if (child.stage === 'done' || child.stage === 'cancelled')
              throw new AgentError('子任务已结束。', 409);
            if (receipt(child).status !== 'unconfirmed' && run.executor && child.executor && child.executor !== run.executor)
              throw new AgentError('派发执行器与子任务当前配置不一致，请先更新子任务。', 409);
            const response = await this.startItem(endpoint, run.itemId, sceneId, AbortSignal.timeout(60_000), {}, undefined,
              { requestId: group.launchId, executor: run.executor, fallbackExecutor: run.fallbackExecutor, instruction: run.instruction });
            if (!response.ok) error = await workFailureReason(response);
          } catch (reason) { error = reason instanceof Error ? reason.message : String(reason); }
          if (error || run.error) await this.items.update(endpoint, data => {
            const member = data.items.find(item => item.id === itemId)?.runGroups?.find(row => row.id === id)?.runs.find(row => row.itemId === run.itemId);
            if (member) member.error = error;
          });
        })).finally(() => this.startingGroups.delete(key));
      }
      return Response.json({ request_id: id, work_id: itemId, work_url: `beings://work/${itemId}`,
        status: 'submitted', next_step: '用 portal_work run.group 读取同一 request_id 的子任务运行和交付。' }, { status: 202, headers });
    }
    if (request.method !== 'GET' || !requestId) return new Response(null, { status: 405, headers });
    const wait = Number(new URL(request.url).searchParams.get('wait_ms') ?? 0);
    if (!Number.isInteger(wait) || wait < 0 || wait > 5000) throw new AgentError('wait_ms 必须为 0 到 5000 的整数。', 400);
    const deadline = Date.now() + wait;
    while (true) {
      if (this.runtime().endpoint !== endpoint) throw new AgentError('Being 连接已变化，请重新打开事项。', 409);
      const data = await this.items.read(endpoint);
      const group = data.items.find(item => item.id === itemId)?.runGroups?.find(row => row.id === requestId);
      if (!group) throw new AgentError('找不到该组并行派发。', 404);
      const summary = workRunGroupSummary(data, itemId, group, this.startingGroups.has(endpoint + ':' + group.launchId),
        item => this.launchStatus(endpoint, item, group.launchId));
      const remaining = deadline - Date.now();
      if (summary.status !== 'running' || summary.attention || remaining <= 0)
        return Response.json({ ...summary, timed_out: wait > 0 && summary.status === 'running' && !summary.attention }, { headers });
      await delay(Math.min(300, remaining), undefined, { signal: request.signal });
    }
  }

  private async itemRequest(request: Request, pathname: string, endpoint: string, headers: Record<string, string>): Promise<Response> {
    const [, , , , id, action, requestId] = pathname.split('/');
    if (action === 'run-groups') return this.runGroupRequest(request, endpoint, id, requestId, headers);
    const query = new URL(request.url).searchParams;
    const overview = query.get('view') === 'overview';
    const data = await this.items.read(endpoint);
    if (id?.startsWith('work_') && !action && request.method === 'DELETE') {
      const item = data.items.find(row => row.id === id);
      if (!item) throw new AgentError('工作不存在。', 404);
      const nativeIds = item.runIds.filter(run => run.startsWith('agent_'));
      const [internal, native] = await Promise.all([
        item.runIds.some(run => run.startsWith('sub_')) ? this.readTasks() : undefined,
        nativeIds.length ? this.bridge?.snapshot(nativeIds) : undefined,
      ]);
      const activeRuns = this.activeRunRoots([...(internal?.tasks || []), ...(native?.tasks || [])]);
      await this.items.update(endpoint, current => {
        const saved = current.items.find(row => row.id === id);
        if (!saved) throw new AgentError('工作不存在。', 404);
        if (this.deletionBlocked(endpoint, saved, current, activeRuns))
          throw new AgentError('请等派发或执行结束后再删除任务。', 409);
        this.removeItems(current, [saved]);
      });
      return Response.json({ id }, { headers });
    }
    if (id === 'order' && request.method === 'POST') {
      const input = await request.json();
      const anchorId = input?.before ?? input?.after;
      const stage: WorkStage | undefined = input?.stage;
      const group: WorkOrderGroup | undefined = input?.group;
      const scope = input?.scope as { field: 'none' | WorkOrderGroup['field']; value: string; parentId?: string } | undefined;
      if (typeof input?.id !== 'string' || typeof anchorId !== 'string' || input.id === anchorId ||
        (input.before !== undefined && input.after !== undefined) ||
        (stage !== undefined ? typeof stage !== 'string' || !Object.hasOwn(workStages, stage) || input.after !== undefined : !anchorId) ||
        (group !== undefined && (!group || !['projectId', 'stage', 'priority', 'dueDate'].includes(group.field) || typeof group.value !== 'string')))
        throw new AgentError('请选择有效的任务位置。', 400);
      if (scope !== undefined && (!scope || !stage || group !== undefined || !['none', 'stage', 'projectId', 'priority', 'dueDate'].includes(scope.field) ||
        typeof scope.value !== 'string' || (scope.parentId !== undefined && typeof scope.parentId !== 'string')))
        throw new AgentError('请选择有效的排序分组。', 400);
      const inScope = (row: WorkItem) => !scope || ((scope.field === 'none' || row[scope.field] === scope.value) &&
        (scope.parentId === undefined || row.parentId === scope.parentId));
      const updated = await this.items.update(endpoint, async current => {
        const item = current.items.find(row => row.id === input.id);
        const anchor = current.items.find(row => row.id === anchorId && (scope ? inScope(row) : stage === undefined || row.stage === stage));
        if (!item || (scope && (item.stage !== stage || !inScope(item))) || (anchorId && !anchor) ||
          (group && (item[group.field] !== group.value || anchor?.[group.field] !== group.value)))
          throw new AgentError('任务或目标位置已变化，请重新选择落点。', 409);
        if (!scope && stage !== undefined && stage !== item.stage) {
          await this.checkClose(endpoint, [item], stage, current);
          delete item.dispatch;
          setWorkStage(item, stage);
        }
        current.items.splice(current.items.indexOf(item), 1);
        const index = anchor ? current.items.indexOf(anchor) + (input.after !== undefined ? 1 : 0) : current.items.length;
        current.items.splice(index, 0, item);
        return item;
      });
      return Response.json(updated, { headers });
    }
    if (id === 'batch' && request.method === 'POST') {
      const { ids, stage } = await request.json();
      if (!Array.isArray(ids) || !ids.length || ids.length > 200 || !ids.every(id => typeof id === 'string') ||
        typeof stage !== 'string' || !Object.hasOwn(workStages, stage)) throw new AgentError('请选择工作与目标状态。', 400);
      const wanted = new Set(ids);
      const updated = await this.items.update(endpoint, async current => {
        const items = current.items.filter(item => wanted.has(item.id));
        if (items.length !== wanted.size) throw new AgentError('部分工作已不存在。', 404);
        await this.checkClose(endpoint, items, stage as WorkStage, current);
        for (const item of items) {
          if (item.stage !== stage) delete item.dispatch;
          setWorkStage(item, stage as WorkStage);
        }
        return items;
      });
      return Response.json(updated, { headers });
    }
    if (request.method === 'GET' && !action) {
      if (!id) return Response.json(data.items, { headers });
      const item = data.items.find(row => row.id === id);
      if (!item) return Response.json({ error: '工作不存在。' }, { status: 404, headers });
      if (query.get('view') === 'summary') {
        const section = query.get('section');
        if (section === 'requirements') {
          const requirements = workReadText('requirements', 'requirements', workTaskRequirements(item));
          return Response.json(workReadPage(requirements, query.get('cursor')), { headers });
        }
        const children = data.items.filter(child => child.parentId === id);
        if (section === 'children') {
          const rows = children.map(child => ({ id: child.id, title: workReadExcerpt(child.title, 120), stage: child.stage, executor: child.executor || undefined }));
          return Response.json(workReadPage(rows, query.get('cursor')), { headers });
        }
        if (section === 'subtasks') {
          const tasks = await this.taskReadStatuses(endpoint, children, data.results);
          const blockers = new Map(this.openBlockers(data).map(row => [row.itemId, row]));
          return Response.json(workReadPage(children.map(row => workReadTask(row, tasks, blockers.get(row.id))), query.get('cursor')), { headers });
        }
        if (section !== null || query.has('cursor')) throw new AgentError('请选择需要分页的任务详情。', 400);
        const tasks = await this.taskReadStatuses(endpoint, [item], data.results);
        return Response.json({ ...workReadTask(item, tasks, this.openBlockers(data).find(row => row.itemId === id)),
          child_count: children.length, subtask_progress: workSubtaskProgress(data.items, item.id) }, { headers });
      }
      if (query.get('view') === 'source') return workSourceResponse(item.chatSource?.sceneId || item.sourceSceneId, item.chatSource?.seq, headers);
      if (!overview) return Response.json(item, { headers });
      const { title, description, stage, projectId, priority, labels, dueDate, parentId, updatedAt, specification,
        acceptanceCriteria, acceptedResultId, acceptedDeliveryVersion, wakeup } = item;
      const delivery = this.reviewDelivery(item, data.results);
      return Response.json({
        id, kind: 'item', title, description, stage, projectId, goalIds: item.goalIds || [], priority, labels, dueDate, parentId, updatedAt, specification,
        acceptanceCriteria, acceptedResultId, acceptedDeliveryVersion, planVersion: item.planHistory?.at(-1)?.version || 1,
        questions: item.questions?.map(pluginWorkQuestion),
        hasSource: !!(item.chatSource || item.sourceSceneId), subtaskProgress: workSubtaskProgress(data.items, item.id),
        ...(delivery?.status === 'done' && { delivery: { resultId: delivery.id, deliveryVersion: delivery.deliveryVersion, planVersion: delivery.planVersion } }),
        ...(wakeup && { wakeup: { kind: wakeup.kind, status: wakeup.status, ...(wakeup.kind === 'task_done' && { itemId: wakeup.itemId }) } }),
      } satisfies PluginWorkTaskDetail, { headers });
    }
    if (request.method === 'GET' && (action === 'runs' || action === 'results') && query.get('view') === 'summary') {
      const item = data.items.find(row => row.id === id);
      if (!item) throw new AgentError('工作不存在。', 404);
      if (action === 'results') {
        const rows = data.results.filter(result => result.workItemId === id && result.deliveryVersion !== undefined)
          .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id)).map(workReadDelivery);
        return Response.json(workReadPage(rows, query.get('cursor')), { headers });
      }
      const tasks = await this.taskReadStatuses(endpoint, [item], data.results);
      const recorded = item.executions || [];
      const activeId = item.stage === 'in_progress' ? item.activeRun?.taskId : undefined;
      const unrecorded = [...new Set([...(activeId ? [activeId] : []), ...item.runIds.slice().reverse()])]
        .filter(id => activeId === id || !recorded.some(row => row.taskId === id));
      const rows = [...unrecorded.map(id => {
        const task = tasks.get(id);
        return { id: id === activeId ? 'active:' + id : id, run_id: id, status: task?.status || (activeId === id ? 'submitted' : 'unknown'),
          executor: task?.executor || item.executor || undefined, reason: workReadExcerpt(task?.error, 200) };
      }), ...recorded.slice().reverse().map(run => ({ id: run.resultId, run_id: run.taskId, status: run.status, executor: run.executor, at: run.at,
        result_id: run.resultId, delivery_version: run.deliveryVersion,
        ...(run.resultId !== run.taskId && { turn_id: run.resultId }),
        ...(run.status !== 'done' && { reason: workReadExcerpt(data.results.find(row => row.id === run.resultId)?.summary, 200) }) }))];
      return Response.json(workReadPage(rows, query.get('cursor')), { headers });
    }
    if (request.method === 'GET' && action === 'dispatch') {
      const item = data.items.find(row => row.id === id);
      if (!item) throw new AgentError('工作不存在。', 404);
      return Response.json(await this.recoverLaunch(endpoint, item, query.get('request_id') || undefined), { headers });
    }
    if (!action && (request.method === 'POST' && !id || request.method === 'PATCH' && id)) {
      const input = await request.json().catch(() => null);
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AgentError('请提交任务属性。', 400);
      if (['workdir', 'directory', 'cwd'].some(key => Object.hasOwn(input, key)))
        throw new AgentError('任务不支持单独指定工作目录。请在项目设置中选择已授权目录。', 400);
      const source = request.headers.has('X-Work-Scene') ? 'being' : 'user';
      const split = input.splitRef === undefined && input.quote === undefined ? undefined
        : { id: input.splitRef, sceneId: request.headers.get('X-Work-Scene'), quote: input.quote };
      const scene = request.headers.get('X-Work-Scene');
      const ref = input.sourceRef ?? input.splitRef;
      const chatSource = scene && typeof ref === 'string' ? await this.resolveChatSource?.(endpoint, scene, ref, request.signal) : undefined;
      if (input.projectId || input.executor) {
        const snapshot = await this.snapshot();
        if (input.projectId && !snapshot.projects.some(project => project.id === input.projectId))
          throw new AgentError('请选择可用的事项项目。', 400);
        if (input.executor && !snapshot.agents?.some(agent => agent.id === input.executor)) throw new AgentError('请选择执行器。', 400);
      }
      if (!id) {
        const fields = workItemFields({ description: '', projectId: '', executor: '', stage: 'todo', priority: 'none', labels: [], dueDate: '', parentId: '', ...input });
        const item = await this.items.create(endpoint, fields, source, split, scene || undefined, chatSource, input.request_id, input.sourceRef);
        return Response.json(overview ? { id: item.id, planVersion: item.planHistory?.at(-1)?.version || 1 } : item, { status: 201, headers });
      }
      const updated = await this.items.update(endpoint, async current => {
        const item = current.items.find(row => row.id === id);
        if (!item) throw new AgentError('工作不存在。', 404);
        if ((input.expectedProjectId !== undefined && item.projectId !== input.expectedProjectId) ||
            (input.expectedParentId !== undefined && item.parentId !== input.expectedParentId) ||
            (input.expectedPriority !== undefined && item.priority !== input.expectedPriority) ||
            (input.expectedDueDate !== undefined && item.dueDate !== input.expectedDueDate))
          throw new AgentError('任务属性已变化，请重新查看后修改。', 409);
        if (input.addLabel !== undefined && (typeof input.addLabel !== 'string' || !input.addLabel.trim() ||
            input.addLabel.length > 40 || Object.hasOwn(input, 'labels')))
          throw new AgentError('请选择有效的标签，每次只添加一个。', 400);
        const fields = workItemFields({ ...item, ...(input.executor !== undefined && input.executor !== item.executor && { modelSelection: undefined }), ...input,
          ...(input.addLabel !== undefined && { labels: [...new Set([...item.labels, input.addLabel.trim()])] }) });
        if (Object.hasOwn(input, 'goalIds')) requireWorkGoals(current, fields.goalIds);
        if (current.removedProjects?.some(project => project.id === fields.projectId))
          throw new AgentError('项目已删除，请重新选择项目。', 409);
        if (input.expectedResultId !== undefined) {
          const latest = this.resultPage(current.results.filter(result => result.workItemId === id)).entries[0];
          if (!latest || latest.id !== input.expectedResultId || latest.status !== 'done')
            throw new AgentError('交付结果已变化，请查看最新结果再验收。', 409);
        }
        if (input.expectedStage !== undefined && item.stage !== input.expectedStage)
          throw new AgentError('任务状态已变化，请关闭编辑后重新查看。', 409);
        if (this.startingItems.has(endpoint + ':' + id)) throw new AgentError('工作正在启动，请稍后修改。', 409);
        if ((item.runIds.length || item.workspace) && fields.isolated !== undefined && !!item.isolated !== fields.isolated)
          throw new AgentError('已经开始执行的任务不能更换工作区。', 409);
        const assigningProject = !item.projectId && !!fields.projectId;
        if (!assigningProject && fields.projectId !== item.projectId) {
          if (item.workspace || item.runIds.length) throw new AgentError('已有运行记录的工作不能更改项目目录。', 409);
          if (item.handoff?.status === 'armed' || item.wakeup?.status === 'armed' || item.wakeup?.status === 'paused')
            throw new AgentError('请先移除待触发的自动规则，再更改项目目录。', 409);
          if (current.items.some(row => row.parentId === id)) throw new AgentError('请先移除或移动子任务。', 409);
        }
        if (fields.parentId) {
          let ancestor: (typeof current.items)[number] | undefined = current.items.find(row => row.id === fields.parentId && row.projectId === fields.projectId);
          if (!ancestor) throw new AgentError('请选择同项目中的父任务。', 400);
          while (ancestor) {
            if (ancestor.id === id) throw new AgentError('父任务不能指向自己或自己的子任务。', 409);
            const parentId: string = ancestor.parentId;
            ancestor = current.items.find(row => row.id === parentId);
          }
        }
        if (item.executor !== fields.executor) delete item.modelSelection;
        const version = item.planHistory?.at(-1)?.version || 1;
        if (input.expectedVersion !== undefined && input.expectedVersion !== version)
          throw new AgentError('任务要求已更新，请重新打开任务再编辑。', 409);
        const at = Date.now();
        const excerpt = linkWorkSplit(current, split, item.id);
        if (excerpt) fields.confirmedExcerpt = excerpt;
        linkWorkChatSource(item, chatSource);
        const before = workPlanVersion(item, version, at, source);
        const after = workPlanVersion({ ...item, ...fields }, version, at, source);
        if (JSON.stringify(before) !== JSON.stringify(after)) {
          (item.planHistory ??= [workPlanVersion(item, 1, item.createdAt, 'user')]).push({ ...after, version: version + 1 });
          if (item.stage === 'done' && fields.stage === 'done' && (item.acceptedResultId || item.acceptedDeliveryVersion)) fields.stage = 'review';
        }
        await this.checkClose(endpoint, [item], fields.stage, current);
        if (assigningProject) {
          const family = new Map([[item.id, item]]);
          const children = workChildrenByParent(current.items);
          for (const member of family.values()) {
            if (member.workspace) throw new AgentError('任务已有独立工作树，请先处理原工作区。', 409);
            if (this.startingItems.has(endpoint + ':' + member.id) || this.awaitingResult(member, current) ||
                ['starting', 'unconfirmed'].includes(member.launches?.at(-1)?.status || '') ||
                (member.dispatch && !member.dispatch.error && member.dispatch.expiresAt > at))
              throw new AgentError('请等待任务派发和执行回执后再分配项目。', 409);
            for (const child of children.get(member.id) || []) family.set(child.id, child);
          }
          if (current.items.some(row => row.wakeup?.kind === 'task_done' &&
              (row.wakeup.status === 'armed' || row.wakeup.status === 'paused') &&
              family.has(row.id) !== family.has(row.wakeup.itemId)))
            throw new AgentError('分配会使前置任务与依赖任务分属不同项目，请先调整唤醒规则。', 409);
          for (const member of family.values()) {
            member.projectId = fields.projectId;
            member.updatedAt = at;
            delete member.dispatch;
          }
        }
        if (item.stage !== fields.stage || item.projectId !== fields.projectId) delete item.dispatch;
        setWorkStage(item, fields.stage);
        const parentChanged = item.parentId !== fields.parentId;
        Object.assign(item, fields);
        if (parentChanged) checkWorkDependencyCycle(item, current.items);
        return item;
      });
      return Response.json(overview ? { id: updated.id, planVersion: updated.planHistory?.at(-1)?.version || 1 } : updated, { headers });
    }
    if (action === 'goals') {
      if (request.method !== 'PATCH') return new Response(null, { status: 405, headers });
      const input = await request.json().catch(() => null);
      if (!input || typeof input.add !== 'boolean' || Object.keys(input).some(key => key !== 'goalId' && key !== 'add'))
        throw new AgentError('请指定要关联或解除关联的目标。', 400);
      return Response.json(await this.items.linkGoal(endpoint, id, input.goalId, input.add), { headers });
    }
    if (action === 'assignee') {
      if (request.method !== 'PATCH') return new Response(null, { status: 405, headers });
      const input = await request.json();
      const assignee = input?.assignee;
      if (assignee !== null && (!validTownIdentity(assignee?.townId) || !assignee.townId.startsWith('t_')))
        throw new AgentError('请选择其他 Being，或填写完整的 Town ID。', 400);
      const updated = await this.items.update(endpoint, current => {
        const item = current.items.find(row => row.id === id);
        if (!item) throw new AgentError('工作不存在。', 404);
        if (assignee === null) delete item.assignee;
        else item.assignee = { townId: assignee.townId, display: normalizeTownDisplay(assignee.display) || undefined };
        item.updatedAt = Date.now();
        return item;
      });
      return Response.json(updated, { headers });
    }
    if (!action || (request.method !== 'POST' && !(action === 'dispatch' && request.method === 'PATCH')))
      return new Response(null, { status: 405, headers });
    const item = data.items.find(row => row.id === id);
    if (!item) throw new AgentError('工作不存在。', 404);
    const input = await request.json().catch(() => { throw new AgentError('请提交有效的 JSON 正文。', 400); });
    if (action === 'questions') {
      if (input?.id === undefined && input?.blocking === true &&
          (await this.portalCapability(this.runtime()).catch(() => undefined))?.questionCallbacks !== true)
        throw new AgentError('当前 Portal 版本不支持阻塞问题的答复回执。', 503);
      const question = await this.items.update(endpoint, state => {
        const owner = state.items.find(row => row.id === id);
        if (!owner) throw new AgentError('任务不存在。', 404);
        if (owner.stage === 'done' || owner.stage === 'cancelled') throw new AgentError('任务已结束。', 409);
        if (input?.id === undefined) {
          const options = input?.options ?? [];
          if (typeof input?.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 1000 ||
              (input.blocking !== undefined && typeof input.blocking !== 'boolean') ||
              !Array.isArray(options) || options.length > 8 || !options.every(v => typeof v === 'string' && v.trim() && v.length <= 200))
            throw new AgentError('请填写具体问题，可提供最多 8 个选项。', 400);
          const question: WorkQuestion = { id: randomUUID(), prompt: input.prompt.trim(), options: [...new Set<string>(options.map(v => v.trim()))], status: 'open' };
          if (input.blocking) {
            if (owner.workflow && !owner.workflow.callback) throw new AgentError('请等待编排审核结束后，再为原会话登记阻塞问题。', 409);
            const taskId = owner.activeRun?.taskId || owner.runIds.at(-1);
            const root = workRunRoot(owner, taskId);
            const sceneId = owner.launches?.findLast(launch => launch.taskId === root)?.sceneId || owner.sourceSceneId;
            const source = request.headers.get('X-Work-Scene');
            if (!taskId || !sceneId || !this.sceneIds().includes(sceneId) || (source && source !== sceneId))
              throw new AgentError('请在原派发对话中为已有执行会话登记阻塞问题。', 409);
            if (this.startingItems.has(endpoint + ':' + id)) throw new AgentError('执行正在启动，请稍后登记阻塞问题。', 409);
            question.resume = { taskId, sceneId, submittedAt: owner.activeRun?.submittedAt };
            if (owner.stage === 'review') setWorkStage(owner, 'blocked');
          }
          (owner.questions ??= []).push(question);
          owner.updatedAt = Date.now();
          return question;
        }
        const question = owner.questions?.find(row => row.id === input.id);
        if (!question) throw new AgentError('找不到此问题。', 404);
        if (question.status === 'answered') throw new AgentError('此问题已经答复。', 409);
        if (input.action === 'defer') question.status = 'deferred';
        else if (input.action === 'reopen') question.status = 'open';
        else if (input.action === 'answer' && typeof input.answer === 'string' && input.answer.trim() && input.answer.length <= 2000) {
          question.status = 'answered';
          question.answer = input.answer.trim();
        } else throw new AgentError('请选择操作或填写答复，最多 2000 字。', 400);
        owner.updatedAt = Date.now();
        return question;
      });
      return Response.json(overview ? pluginWorkQuestion(question) : question, { headers, status: input.id === undefined ? 201 : 200 });
    }
    if (action === 'criteria') {
      const review = await this.items.update(endpoint, state => {
        const owner = state.items.find(row => row.id === id);
        if (!owner) throw new AgentError('任务不存在。', 404);
        const run = owner.executions?.filter(run => run.deliveryVersion).at(-1);
        if (!run || run.resultId !== input?.resultId || !run.planVersion || run.planVersion !== input.planVersion || owner.stage !== 'review')
          throw new AgentError('交付或任务状态已变化，请重新查看当前版本。', 409);
        const plan = owner.planHistory?.find(plan => plan.version === run.planVersion);
        if (!Number.isInteger(input.index) || !plan?.acceptanceCriteria?.[input.index] ||
            typeof input.verdict !== 'string' || !Object.hasOwn(workVerdicts, input.verdict) ||
            typeof input.evidence !== 'string' || !input.evidence.trim() || input.evidence.length > 2000)
          throw new AgentError('请选择验收项和结论，并填写核对依据（最多 2000 字）。', 400);
        const reviews = run.reviews ??= [];
        const entry = { index: input.index, verdict: input.verdict, evidence: input.evidence.trim() };
        const previous = reviews.find(row => row.index === entry.index);
        if (previous) Object.assign(previous, entry);
        else reviews.push(entry);
        owner.updatedAt = Date.now();
        return entry;
      });
      return Response.json(review, { headers });
    }
    if (action === 'acceptance') {
      if (typeof input?.resultId !== 'string' || !input.resultId || !Number.isInteger(input.expectedVersion) || input.expectedVersion < 1)
        throw new AgentError('验收需要交付回执和任务要求版本。', 400);
      const receipt = await this.items.update(endpoint, async state => {
        const owner = state.items.find(row => row.id === id);
        if (!owner) throw new AgentError('工作不存在。', 404);
        const latest = this.reviewDelivery(owner, state.results);
        if (latest?.status !== 'done' || latest.id !== input.resultId)
          throw new AgentError('交付结果已变化，请查看最新结果再验收。', 409);
        if ((owner.planHistory?.at(-1)?.version || 1) !== input.expectedVersion)
          throw new AgentError('任务要求已更新，请重新核对后验收。', 409);
        if (owner.stage !== 'done' || owner.acceptedResultId !== latest.id ||
            (owner.acceptedPlanVersion ?? latest.planVersion ?? 1) !== input.expectedVersion) {
          if (owner.stage !== 'review') throw new AgentError('任务已离开待审核状态。', 409);
          const deliveryPlan = latest.planVersion ?? workReviewExecution(owner)?.planVersion ?? 1;
          if ((input.deliveryPlanVersion ?? input.expectedVersion) !== deliveryPlan)
            throw new AgentError('交付依据的要求与验收版本不同，请核对当前要求，并提供交付的 deliveryPlanVersion。', 409);
          await this.checkClose(endpoint, [owner], 'done', state, true);
          setWorkStage(owner, 'done', { resultId: latest.id, deliveryVersion: latest.deliveryVersion, planVersion: input.expectedVersion });
          delete owner.dispatch;
        }
        return { id: owner.id, stage: owner.stage, resultId: latest.id, acceptedDeliveryVersion: owner.acceptedDeliveryVersion };
      });
      return Response.json(receipt, { headers });
    }
    if (action === 'file-diff' || action === 'file-copy') {
      const run = item.executions?.find(row => row.resultId === input?.resultId);
      const file = run?.files?.find(row => row.source === input?.source);
      if (!run || !file) throw new AgentError('找不到指定的文件版本。', 404);
      if (action === 'file-diff') {
        const before = item.executions?.find(row => row.resultId === input.from)?.files?.find(row => row.source === file.source);
        if (input.from !== null && !before) throw new AgentError('找不到用于比较的文件版本。', 404);
        return Response.json(await compareWorkFiles(before, file), { headers });
      }
      const snapshot = await this.snapshot();
      const projectId = snapshot.items?.find(owner => owner.id === id)?.projectId;
      const project = snapshot.projects.find(row => row.id === projectId);
      const folder = await realpath(path.dirname(file.source)).catch(() => '');
      const directory = data.results.find(result => result.id === run.resultId)?.workdir || item.workspace?.directory || project?.directory;
      if (!directory || !folder || !directoryProject([{ directory }], folder)) throw new AgentError('原文件所在目录已不在该次执行的工作目录中。', 409);
      const { name, ext } = path.parse(file.source);
      const target = path.join(folder, name + '.v' + run.deliveryVersion + ext);
      await copyFile(file.path, target, constants.COPYFILE_EXCL).catch(error => {
        if (error.code === 'EEXIST') throw new AgentError('项目中已有同名版本副本。', 409);
        throw error;
      });
      return Response.json({ path: target }, { headers, status: 201 });
    }
    if (action === 'dispatch' && request.method === 'PATCH') {
      const declined = typeof input?.error === 'string' && input.error.trim() && input.error.length <= 240;
      if (typeof input?.dispatch_id !== 'string' || (typeof input.queued !== 'boolean' && !declined)) throw new AgentError('接管回执无效。', 400);
      await this.items.update(endpoint, state => {
        const owner = state.items.find(row => row.id === id)!;
        const dispatch = owner.dispatch;
        const launch = owner.launches?.find(row => row.id === input.dispatch_id);
        if (!dispatch || dispatch.id !== input.dispatch_id || (launch && launch.status !== 'failed')) return;
        if (declined) {
          if (dispatch.sceneId !== input.scene_id) throw new AgentError('请在任务来源对话报告派发结果。', 409);
          dispatch.error = input.error.trim();
          if (!launch) {
            (owner.launches ??= []).push({ id: dispatch.id, sceneId: dispatch.sceneId, status: 'failed', error: dispatch.error });
            queueBlocker(state, { title: owner.title, itemId: id, launchId: dispatch.id, sceneId: dispatch.sceneId,
              executor: owner.executor, reason: dispatch.error! });
          }
        } else if (input.queued) {
          dispatch.queued = true;
          dispatch.expiresAt = Date.now() + 5 * 60_000;
        } else if (!dispatch.queued) dispatch.error = 'Being 对话未接收请求，可以重新派发。';
      });
      return Response.json({ id }, { headers });
    }
    if (action === 'notes' || action === 'artifacts') {
      let value = typeof input?.value === 'string' ? input.value.trim() : '';
      if (!value || value.length > (action === 'notes' ? 8000 : 2048)) throw new AgentError('请输入有效内容。', 400);
      let archive: Awaited<ReturnType<typeof archiveWorkDelivery>>;
      const lastResult = item.stage !== 'in_progress' ? item.executions?.at(-1) : undefined;
      if (action === 'artifacts' && input.result_id !== undefined && (!lastResult || input.result_id !== lastResult.resultId))
        throw new AgentError('只能给最新已结束的执行登记新交付。', 409);
      if (action === 'artifacts') {
        if (/^file:/i.test(value)) value = localFileReference(value) || value;
        const url = path.isAbsolute(value) ? null : URL.parse(value);
        if (url) {
          if (url.protocol !== 'https:' || url.username || url.password) throw new AgentError('请输入 HTTPS 链接或项目内的文件路径。', 400);
          value = url.href;
        } else {
          const snapshot = await this.snapshot();
          const projectId = snapshot.items?.find(owner => owner.id === id)?.projectId;
          const project = snapshot.projects.find(row => row.id === projectId);
          const taskId = lastResult?.taskId || item.activeRun?.taskId || item.runIds.at(-1);
          const directory = data.results.find(result => result.id === lastResult?.resultId)?.workdir
            || snapshot.tasks.find(task => task.id === taskId)?.workdir || item.workspace?.directory || project?.directory;
          if (!directory) throw new AgentError('请先执行任务或选择项目目录。', 400);
          const file = await realpath(path.resolve(directory, value)).catch(() => '');
          if (!file || !directoryProject([{ directory }], file) || !(await stat(file)).isFile())
            throw new AgentError('请选择工作目录中的现有文件。', 400);
          value = file;
          if (lastResult?.status === 'done' && !lastResult.files?.some(saved => saved.source === file))
            archive = await archiveWorkDelivery(path.join(this.projectDirectory, 'deliveries'), directory, file);
        }
      }
      const updated = await this.items.update(endpoint, current => {
        const saved = current.items.find(row => row.id === id)!;
        if (action === 'notes') saved.notes.push({ text: value, at: Date.now() });
        else if (!saved.artifacts.includes(value)) saved.artifacts.push(value);
        if (archive && saved.stage !== 'in_progress' && saved.executions?.at(-1)?.resultId === lastResult?.resultId) {
          const result = current.results.find(row => row.id === lastResult?.resultId);
          if (result && !result.files?.some(file => file.source === archive!.source)) {
            result.files = [...(result.files || []), archive];
            recordWorkExecution(saved, result);
          }
        }
        saved.updatedAt = Date.now();
        return saved;
      });
      return Response.json(updated, { status: 201, headers });
    }
    if (action === 'automation') return await this.saveAutomation(endpoint, item, input, headers, overview);
    if (typeof input?.scene_id !== 'string' || !this.sceneIds().includes(input.scene_id))
      throw new AgentError('请在 scene_id 中提供当前客户端对话的场景 ID。', 400);
    if (['workdir', 'directory', 'cwd'].some(key => Object.hasOwn(input, key)))
      throw new AgentError('任务派发暂不支持覆盖工作目录。请在项目设置中选择已授权目录。', 400);
    if (action === 'dispatch') {
      if (typeof input.before !== 'string' || input.before === id) throw new AgentError('请选择有效的任务位置。', 400);
      const snapshot = await this.snapshot();
      const dispatch = await this.items.update(endpoint, state => {
        const saved = state.items.find(row => row.id === id)!;
        if (this.startingItems.has(endpoint + ':' + id) || (saved.dispatch && !saved.dispatch.error && saved.dispatch.expiresAt > Date.now()))
          throw new AgentError('任务已在安排或执行中。', 409);
        if (['starting', 'unconfirmed'].includes(saved.launches?.at(-1)?.status || ''))
          throw new AgentError('上次派发结果尚未确认，请先查询已有运行。', 409);
        const project = snapshot.projects.find(project => project.id === saved.projectId);
        if (saved.projectId && !project) throw new AgentError('任务所属项目当前不可用，请检查项目关联。', 409);
        const executor = saved.executor || project?.rules?.executor;
        if (!snapshot.agents?.some(agent => agent.available && agent.canExecute !== false && (!executor || agent.id === executor)))
          throw new AgentError(executor ? '指定的执行器当前不可用。' : '当前没有可用的执行器。', 409);
        const roots = new Set(saved.runIds);
        const byId = new Map(snapshot.tasks.map(task => [task.id, task]));
        if (state.pending.some(row => roots.has(row.taskId)) || snapshot.tasks.some(task =>
          (task.status === 'queued' || task.status === 'running') && roots.has(rootTaskId(task.id, byId))))
          throw new AgentError('已有运行尚未结束。', 409);
        saved.dispatch = { id: randomUUID(), sceneId: input.scene_id, before: input.before, expiresAt: Date.now() + 10_000 };
        return saved.dispatch;
      });
      return Response.json(dispatch, { status: 201, headers });
    }
    const { dispatch_id, executor, request_id, instruction, fallback_executor } = input;
    if (dispatch_id !== undefined && (typeof dispatch_id !== 'string' || executor === undefined))
      throw new AgentError('请提供接管请求 ID 和执行器。', 400);
    if (executor !== undefined && (typeof executor !== 'string' || !executor))
      throw new AgentError('请选择有效的执行器。', 400);
    if (fallback_executor !== undefined && (typeof fallback_executor !== 'string' || !/^[a-z][a-z0-9-]*$/.test(fallback_executor)))
      throw new AgentError('请选择有效的备用执行器。', 400);
    if (request_id !== undefined && (dispatch_id !== undefined || typeof request_id !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(request_id)))
      throw new AgentError('运行请求 ID 无效。', 400);
    if (instruction !== undefined && typeof instruction !== 'string') throw new AgentError('补充指令必须是文本。', 400);
    return this.startItem(endpoint, id, input.scene_id, request.signal, headers, undefined,
      { dispatchId: dispatch_id, requestId: request_id, executor, instruction: instruction?.trim(), fallbackExecutor: fallback_executor });
  }

  private async startItem(endpoint: string, id: string, sceneId: string, signal: AbortSignal, headers: Record<string, string>, automatic?: { key: 'handoff' | 'wakeup'; rule: WorkRule; context: string }, selection?: RunSelection) {
    const dispatchId = selection?.dispatchId;
    const key = endpoint + ':' + id;
    const data = await this.items.read(endpoint);
    let current = data.items.find(row => row.id === id);
    if (!current) throw new AgentError('工作不存在。', 404);
    const latest = current.launches?.at(-1);
    if (selection?.replaces && (latest?.id !== selection.replaces || !latest.fallback?.reason || current.stage === 'done' || current.stage === 'cancelled'))
      throw new AgentError('任务已变化，备用派发已停止。', 409);
    const workflowHandoff = automatic?.key === 'handoff' && !!current.workflow && !current.workflow.callback;
    const launchId = automatic?.rule.id || dispatchId || selection?.requestId || 'initial';
    const saved = current.launches?.find(row => row.id === launchId);
    if (saved && saved.sceneId !== sceneId) throw new AgentError('请在任务来源对话重试派发。', 409);
    const status = await this.recoverLaunch(endpoint, current, launchId);
    if (status.status === 'started' || status.status === 'starting' || status.status === 'unconfirmed')
      return Response.json(status, { status: status.status === 'started' ? 200 : 202, headers });
    if (this.startingItems.get(key) === launchId)
      return Response.json({ ...status, status: 'starting', request_id: launchId }, { status: 202, headers });
    if (status.status === 'failed') current = (await this.items.read(endpoint)).items.find(row => row.id === id);
    if (!current) throw new AgentError('工作不存在。', 404);
    if (this.startingItems.has(key)) throw new AgentError('工作正在启动。', 409);
    if (['starting', 'unconfirmed'].includes(current.launches?.at(-1)?.status || ''))
      throw new AgentError('上次派发结果尚未确认，请先查询已有运行。', 409);
    if (workBlockingQuestion(current)) throw new AgentError('请先答复当前执行的阻塞问题。', 409);
    if (!automatic && !current.runIds.length) {
      const waiting = workDependencyWait(current, data.items);
      if (waiting) throw new AgentError(waiting, 409);
    }
    const confirmedFailure = current.launches?.some(row => row.id === dispatchId && row.status === 'failed');
    if (dispatchId !== undefined && (current.dispatch?.id !== dispatchId || current.dispatch.sceneId !== sceneId ||
        (!confirmedFailure && (current.dispatch.error || current.dispatch.expiresAt <= Date.now()))))
      throw new AgentError('Being 接管请求已变化，请重新交给 Being。', 409);
    if (dispatchId === undefined && current.dispatch && !current.dispatch.error && current.dispatch.expiresAt > Date.now())
      throw new AgentError('任务已交给 Being，启动时请使用接管请求 ID。', 409);
    signal.throwIfAborted();
    this.startingItems.set(key, launchId);
    const replaces = selection?.replaces ?? saved?.replaces;
    let launch: WorkLaunch = { id: launchId, sceneId, status: 'starting', replaces };
    let submitted = false;
    let selectedExecutor = automatic?.rule.executor || (replaces ? selection?.executor : current.executor || selection?.executor) || '';
    try {
      const snapshot = await this.snapshot();
      if (snapshot.endpoint !== endpoint || this.runtime().endpoint !== endpoint) throw new AgentError('Being 已切换，请重试。', 409);
      const previousRun = current.runIds.at(-1);
      if (previousRun) await this.requireCollectedRun(endpoint, previousRun);
      const roots = new Set(current.runIds);
      const byId = new Map(snapshot.tasks.map(task => [task.id, task]));
      const busy = snapshot.tasks.some(task => (task.status === 'queued' || task.status === 'running') && roots.has(rootTaskId(task.id, byId)));
      if (busy || (await this.items.read(endpoint)).pending.some(row => roots.has(row.taskId))) throw new AgentError('已有运行尚未结束。', 409);
      const projectId = snapshot.items?.find(item => item.id === current.id)?.projectId ?? current.projectId;
      const project = snapshot.projects.find(row => row.id === projectId);
      if (projectId && !project) throw new AgentError('任务所属项目当前不可用，请检查项目关联。', 409);
      const rules = project?.rules;
      const executor = selectedExecutor || rules?.executor
        || snapshot.agents?.find(agent => agent.available && agent.canExecute !== false)?.id;
      selectedExecutor = executor || '';
      if (!executor) throw new AgentError('当前没有可用的执行器。', 400);
      if (!this.sceneIds().includes(sceneId) && selection?.replaces) throw new AgentError('来源对话已不可用，请从当前对话重新派发。', 409);
      if (selection?.fallbackExecutor) {
        const fallback = snapshot.agents?.find(row => row.id === selection.fallbackExecutor);
        if (!fallback || fallback.id === executor) throw new AgentError('请选择与主执行器不同的已知备用执行器。', 400);
        launch.fallback = { executor: fallback.id, instruction: selection.instruction };
      }
      const agent = snapshot.agents?.find(row => row.id === executor);
      if ((selection?.executor || selection?.fallbackExecutor) && (!agent?.available || agent.canExecute === false))
        throw new ExecutorUnavailable(agent?.message || `${executor} 执行环境当前不可用。`);
      const reviewer = current.handoff || (!current.projectHandoffDisabled ? rules?.handoff : undefined);
      const beingReview = reviewer?.executor === 'being';
      const workflowReview = !beingReview && automatic?.key !== 'handoff' && rules?.portalCallback ? reviewer : undefined;
      const deferCallback = beingReview || !!workflowReview || workflowHandoff;
      if (deferCallback && !snapshot.portalWorkflowCallbacks) throw new AgentError('当前 Portal 版本不支持编排回执。', 503);
      if (workflowReview && !snapshot.agents?.some(agent => agent.id === workflowReview.executor && agent.available && agent.canExecute !== false))
        throw new ExecutorUnavailable(`审核执行器 ${workflowReview.executor} 当前不可用。`, false);
      const reviewDefault = workflowReview && { executor: workflowReview.executor, instruction: workflowReview.instruction };
      const planVersion = current.planHistory?.at(-1)?.version || 1;
      const goal = snapshot.goals?.find(row => row.id === project?.goalId);
      const goalRevision = workGoalRevision(goal);
      const descriptionIncludesTitle = current.description === current.title || current.description.startsWith(current.title + '\n') || workTitleFromMessage(current.description) === current.title;
      const reviewTarget = automatic?.key === 'handoff' ? current.executions?.findLast(run => run.deliveryVersion) : undefined;
      const sections: string[] = [];
      const seen = new Set<string>();
      const add = (value: string | undefined, label = '') => {
        const text = value?.trim();
        if (text && !seen.has(text)) {
          seen.add(text);
          sections.push(label + text);
        }
      };
      if (!descriptionIncludesTitle) add(current.title, '任务：');
      add(automatic?.rule.instruction);
      add(current.description, descriptionIncludesTitle ? '任务：' : '');
      add(current.goal, '交付：');
      add(current.specification, current.goal ? '' : '交付：');
      add(current.confirmedExcerpt?.text);
      if (automatic?.key !== 'handoff') add(rules?.instruction);
      if (!automatic) add(selection?.instruction);
      add(automatic?.context);
      if (reviewTarget) add(current.handoff?.requireHumanAcceptance
        ? `本轮只复核交付 v${reviewTarget.deliveryVersion}，逐项报告结论和证据，保留待审核供用户验收。`
        : `审核交付 v${reviewTarget.deliveryVersion}。逐项核实并给出依据。通过后末行写 WORK_REVIEW_PASS ${reviewTarget.resultId}；需返工写 WORK_REVIEW_REVISE ${reviewTarget.resultId}；证据不足或需人工确认时保留待审核。`);
      if (current.acceptanceCriteria?.length) add(current.acceptanceCriteria.join('\n'), '验收：');
      let brief = sections.join('\n');
      const previousDirectory = data.results.find(result => result.id === reviewTarget?.resultId)?.workdir
        || byId.get(reviewTarget?.taskId || previousRun || '')?.workdir;
      let workdir = reviewTarget && previousDirectory || project?.directory;
      if (current.isolated && !(reviewTarget && previousDirectory)) {
        if (!workdir) throw new AgentError('独立 Git 工作树需要已授权的 Git 项目目录。', 422);
        const workspace = await prepareTaskWorktree(await resolveExecutionDirectory(workdir), current);
        workdir = workspace.directory;
        if (!current.workspace) await this.items.update(endpoint, state => { state.items.find(row => row.id === id)!.workspace = workspace; });
        brief += '\n\n本任务在独立 Git 工作树中执行。请在当前工作目录内修改和验收文件：' + workdir;
      }
      workdir ||= previousDirectory && this.projects.ownsExecutionDirectory(endpoint, previousDirectory)
        ? previousDirectory : await this.projects.allocateExecutionDirectory(endpoint, id);
      if (Buffer.byteLength(brief) > 16000) throw new AgentError('执行指令超过 16000 字节，请缩短后重新派发。', 400);
      const delivery = automatic ? undefined : current.executions?.findLast(run => run.deliveryVersion);
      const inputs = [
        ...(current.questions || []).filter(q => q.status === 'answered').map(q => `${q.prompt}：${q.answer}`),
        ...(delivery?.reviews || []).filter(check => check.verdict !== 'pass').map(check => `待复核第 ${check.index + 1} 项：${check.evidence}`),
        ...(delivery?.files?.map(file => file.source) || []),
        ...current.artifacts.slice(-5),
      ];
      for (const input of new Set(inputs)) {
        if (!seen.has(input) && Buffer.byteLength(brief + '\n' + input) <= 16000) brief += '\n' + input;
      }
      const recovery = { key: randomUUID(), executor, submittedAt: Date.now(), planVersion, goalRevision,
        promptHash: createHash('sha256').update(brief).digest('hex'), instruction: selection?.instruction, workflowReview: reviewDefault, deferCallback: deferCallback || undefined,
        workflowHandoff: workflowHandoff || undefined, automatic: automatic?.key };
      launch = { ...launch, recovery };
      await this.saveLaunch(endpoint, id, launch, undefined, automatic?.key);
      const response = await this.handle(new Request('beings://desktop/api/subagent/tasks', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Being-Endpoint': endpoint },
        body: JSON.stringify({ brief, workdir, executor, scene_id: sceneId,
          modelSelection: !automatic && current.executor === executor ? current.modelSelection : undefined }),
        // A confirmed launch continues if the caller stops waiting for its receipt.
        signal: AbortSignal.timeout(60_000),
      }), { key: recovery.key, planVersion, goalRevision, deferCallback,
        onRejected: () => { submitted = false; },
        onCreated: async nativeId => {
          launch = { ...launch, recovery: { ...recovery, nativeId } };
          await this.saveLaunch(endpoint, id, launch);
          submitted = true;
        },
        onPortalSend: async portalAdmission => {
          if (portalAdmission) {
            launch = { ...launch, recovery: { ...recovery, portalAdmission } };
            await this.saveLaunch(endpoint, id, launch);
          }
          submitted = true;
        },
      });
      if (!response.ok) {
        const status = submitted && (response.status === 408 || response.status >= 500) ? 'unconfirmed' : 'failed';
        const reason = await workFailureReason(response.clone());
        const switching = await this.failLaunch(endpoint, id, launch, status, reason,
          response.status === 429 || response.status === 402 || response.status === 503 || executorFailure.test(reason),
          automatic ? undefined : { executor, instruction: selection?.instruction }, headers);
        return switching || response;
      }
      const receipt = await response.clone().json();
      await this.finishLaunch(endpoint, id, receipt.task_id, { executor, sceneId, launch, planVersion, goalRevision,
        handoff: reviewDefault || rules?.handoff, workflow: !!reviewDefault, automatic: automatic?.key });
      return new Response(response.body, { status: response.status, headers: { ...headers, 'Content-Type': 'application/json' } });
    } catch (error) {
      const switching = await this.failLaunch(endpoint, id, launch, submitted ? 'unconfirmed' : 'failed', (error as Error).message,
        error instanceof ExecutorUnavailable && error.canSwitch,
        automatic || (!selection?.replaces && error instanceof AgentError && error.status === 409 && !(error instanceof ExecutorUnavailable))
          ? undefined : { executor: selectedExecutor, instruction: selection?.instruction }, headers);
      if (switching) return switching;
      throw error;
    } finally { this.startingItems.delete(key); }
  }

  private async failLaunch(endpoint: string, id: string, launch: WorkLaunch, status: 'failed' | 'unconfirmed', reason: string,
    maySwitch: boolean, attempt: { executor: string; instruction?: string } | undefined, headers: Record<string, string>) {
    const fallback = status === 'failed' && maySwitch ? launch.fallback : undefined;
    if (fallback) fallback.reason = reason;
    await this.saveLaunch(endpoint, id, { ...launch, status, error: reason }, fallback ? undefined : attempt);
    if (fallback) return Response.json({ work_id: id, request_id: launch.id, status: 'starting', fallback_executor: fallback.executor, error: reason }, { status: 202, headers });
  }

  private async finishLaunch(endpoint: string, id: string, taskId: string, options: {
    executor: string; sceneId: string; planVersion: number; goalRevision?: WorkGoalRevision; launch?: WorkLaunch; handoff?: WorkProjectRules['handoff'];
    workflow?: boolean; automatic?: 'handoff' | 'wakeup'; pending?: PendingWorkResult;
  }) {
    return this.items.update(endpoint, async state => {
      const saved = state.items.find(row => row.id === id)!;
      const recorded = saved.launches?.find(row => row.id === options.launch?.id);
      if (options.launch && (recorded?.recovery?.key !== options.launch.recovery?.key || recorded?.status === 'started')) return saved;
      if (!saved.runIds.includes(taskId)) saved.runIds.push(taskId);
      (saved.runPlans ??= {})[taskId] = options.planVersion;
      if (options.goalRevision) (saved.runGoals ??= {})[taskId] = options.goalRevision;
      if (options.automatic !== 'handoff' && saved.handoff?.status === 'started') {
        saved.handoff.id = randomUUID();
        saved.handoff.status = 'armed';
        delete saved.handoff.runId;
        delete saved.handoff.callback;
      }
      if (options.workflow) saved.workflow = { workerTaskId: taskId, sceneId: options.sceneId };
      else if (options.automatic !== 'handoff') delete saved.workflow;
      if (options.automatic === 'handoff' && saved.workflow && !saved.workflow.callback) saved.workflow.reviewTaskId = taskId;
      const rule = options.automatic && saved[options.automatic];
      if (rule && rule.id === options.launch?.id) Object.assign(rule, { status: 'started', runId: taskId });
      saved.activeRun = { taskId };
      const outcome = state.results.filter(row => row.taskId === taskId).at(-1);
      if (options.pending && !outcome && !state.pending.some(row => row.taskId === taskId)) state.pending.push(options.pending);
      if (outcome) {
        outcome.planVersion ??= options.planVersion;
        outcome.goalRevision ??= options.goalRevision;
        recordWorkExecution(saved, outcome);
      }
      if (recorded) Object.assign(recorded, { status: 'started', taskId, error: undefined });
      await this.applyRunOutcome(endpoint, state, outcome, saved);
      if (options.automatic !== 'handoff') {
        if (saved.executor !== options.executor) delete saved.modelSelection;
        saved.executor = options.executor;
      }
      if (saved.dispatch && saved.dispatch.id === options.launch?.id) {
        const before = state.items.find(row => row.id === saved.dispatch?.before && row.stage === saved.stage);
        state.items.splice(state.items.indexOf(saved), 1);
        state.items.splice(before ? state.items.indexOf(before) : state.items.length, 0, saved);
      }
      delete saved.dispatch;
      if (!saved.handoff && !saved.projectHandoffDisabled && options.handoff)
        saved.handoff = { ...options.handoff, id: randomUUID(), sceneId: options.sceneId, kind: 'review', status: 'armed' };
      if (options.workflow && saved.handoff) saved.handoff.sceneId = options.sceneId;
      return saved;
    });
  }

  private async sceneProgress(endpoint: string, scene: string | null): Promise<WorkSceneProgress> {
    const [data, projects] = await Promise.all([this.items.read(endpoint), this.projects.list(endpoint)]);
    const byProject = new Map(projects.map(row => [row.id, row]));
    const taskNames = new Map(data.items.map(row => [row.id, row.title]));
    const childrenByParent = workChildrenByParent(data.items);
    const records = workSplitViews(data.splits?.filter(record => record.sceneId === scene), data.items, data.goals);
    const linked = new Set(records.flatMap(record => record.targets.map(target => target.id)));
    const goalIds = new Set(data.goals?.filter(goal => goal.sourceSceneId === scene || linked.has(goal.id)).map(goal => goal.id));
    const goalProjects = new Set(projects.filter(project => project.goalId && goalIds.has(project.goalId)).map(project => project.id));
    const blockers = new Map(this.openBlockers(data).map(row => [row.itemId, row.reason]));
    const reviews = new Map(data.items.filter(item => item.stage === 'review' || item.stage === 'done')
      .map(item => [item.id, workReviewExecution(item)]));
    const latest = new Map<string, WorkResult>();
    for (const result of data.results) {
      if (!result.workItemId) continue;
      const review = reviews.get(result.workItemId);
      if (review && result.id !== review.resultId) continue;
      const previous = latest.get(result.workItemId);
      if (!previous || result.at > previous.at || (result.at === previous.at && result.id.localeCompare(previous.id) < 0))
        latest.set(result.workItemId, result);
    }
    const scoped = [...data.items, ...(data.goals || [])]
      .filter(row => row.sourceSceneId === scene || linked.has(row.id) || ('projectId' in row && (goalProjects.has(row.projectId) || row.goalIds?.some(id => goalIds.has(id)))) || ('launches' in row && row.launches?.some(run => run.sceneId === scene))
        || ('dispatch' in row && row.dispatch?.sceneId === scene));
    const active = scoped.filter((row): row is WorkItem => 'stage' in row && !!row.activeRun);
    const runStatuses = await this.taskReadStatuses(endpoint, active, data.results).catch(() => new Map<string, SceneTask>());
    const targets = scoped.map(row => {
        const result = latest.get(row.id);
        const delivery = reviews.get(row.id);
        const currentPlanVersion = 'stage' in row ? row.planHistory?.at(-1)?.version ?? 1 : undefined;
        const project = 'projectId' in row ? byProject.get(row.projectId) : undefined;
        const execution = 'stage' in row ? {
          branch: row.workspace?.branch,
          runId: row.activeRun && row.activeRun.taskId + ':' + (row.activeRun.submittedAt || ''),
          taskId: row.activeRun?.taskId || row.runIds.at(-1),
          status: row.activeRun ? runStatuses.get(row.activeRun.taskId)?.status || 'unknown' as const : undefined,
          relatedIds: row.runIds,
          reviewer: row.handoff?.executor || (!row.projectHandoffDisabled ? project?.rules?.handoff?.executor : undefined),
          reviewing: (row.stage === 'in_progress' && !!row.activeRun && row.handoff?.runId === row.activeRun.taskId) ||
            (row.stage === 'review' && row.handoff?.executor === 'being' && row.handoff.callback?.delivered === true &&
              row.handoff.callback.resultId === row.executions?.at(-1)?.resultId),
        } : undefined;
        const progress = 'stage' in row ? { subtaskProgress: workCompletion(childrenByParent.get(row.id) || []) }
          : { progress: workGoalProgress(data.items, row.id, projects) };
        const launch = 'stage' in row ? row.launches?.at(-1)?.status : undefined;
        const dispatch = 'stage' in row && row.dispatch && !row.dispatch.error && row.dispatch.expiresAt > Date.now()
          ? 'pending' as const : launch !== 'started' ? launch : undefined;
        const launchReferences = 'stage' in row ? row.launches?.flatMap(launch =>
          launch.sceneId === scene && launch.status === 'started' && launch.taskId ? [{ taskId: launch.taskId, requestId: launch.id }] : []) : undefined;
        return { ...workSplitTarget(row), ...progress, dispatch, launchReferences, sourceSceneId: row.sourceSceneId, chatSource: row.chatSource, project: project?.name, goalId: 'projectId' in row ? project?.goalId || '' : undefined, goalIds: 'projectId' in row ? row.goalIds || [] : undefined, execution,
          parent: 'parentId' in row ? taskNames.get(row.parentId) : undefined, description: ('description' in row ? row.description || row.specification : row.outcome)?.slice(0, 600),
          criteria: row.acceptanceCriteria, currentPlanVersion, deliveryPlanVersion: delivery && (delivery.planVersion ?? 1), unresolvedChecks: delivery?.reviews?.filter(check => check.verdict !== 'pass').length,
          decision: blockers.get(row.id), questions: 'questions' in row ? row.questions : undefined,
          waitingFor: 'stage' in row && (row.stage === 'todo' || row.stage === 'backlog') && row.wakeup ? workDependencyWait(row, data.items) : undefined,
          deliveries: 'executions' in row ? row.executions?.map(run => ({ id: run.resultId, at: run.at })) : undefined,
          result: result && { id: result.id, at: result.at, status: result.status, summary: result.summary.slice(0, 1200), files: result.files?.map(({ name, path }) => ({ name, path })) || [] } };
      });
    return { records, targets };
  }

  private openBlockers(data: WorkData) {
    return (data.blockers || []).filter(row => {
      if (row.checkOnly && row.taskId) return data.pending.some(pending => pending.taskId === row.taskId);
      if (!row.itemId) return !data.pending.some(pending => pending.taskId === row.taskId);
      const item = data.items.find(item => item.id === row.itemId);
      if (!item || item.stage === 'done' || item.stage === 'cancelled') return false;
      if (row.rule) return item[row.rule]?.status === 'failed';
      if (row.launchId) return item.launches?.at(-1)?.id === row.launchId && item.launches.at(-1)?.status === (row.checkOnly ? 'unconfirmed' : 'failed');
      return item.stage === 'blocked';
    });
  }

  private async answerBlocker(endpoint: string, request: Request, headers: Record<string, string>) {
    const { id, action, note = '' } = await request.json();
    if (!['retry', 'abandon', 'ignore'].includes(action) || typeof note !== 'string' || note.length > 2000)
      throw new AgentError('请选择处理方式，备注限 2000 字。', 400);
    if (this.answeringBlockers.has(id)) throw new AgentError('正在处理这次审批。', 409);
    this.answeringBlockers.add(id);
    try {
      const data = await this.items.read(endpoint);
      const row = this.openBlockers(data).find(row => row.id === id);
      if (!row || this.runtime().endpoint !== endpoint) throw new AgentError('这次审批已失效，请查看最新任务。', 409);
      if (row.checkOnly && action !== 'ignore') throw new AgentError('请先核对执行器状态。', 409);
      const item = data.items.find(item => item.id === row.itemId);
      if (action === 'retry' && !row.rule) {
        let response: Response;
        if (row.launchId && item) {
          response = await this.startItem(endpoint, item.id, row.sceneId, request.signal, headers, undefined, {
            ...(item.dispatch?.id === row.launchId ? { dispatchId: row.launchId } : { requestId: row.launchId }),
            executor: row.executor || undefined, instruction: [row.instruction, note.trim()].filter(Boolean).join('\n'),
          });
        } else {
          if (row.taskId?.startsWith('sub_')) {
            const ledger = await this.readTasks();
            if (ledger.endpoint !== endpoint || ledger.tasks.some(task => task.parentTaskId === row.taskId))
              throw new AgentError('执行状态已变化，请查看最新运行后再处理阻塞。', 409);
          }
          const rework = data.results.filter(result => result.taskId === row.taskId).at(-1)?.status === 'done';
          const message = [rework ? '请根据审核意见返工：\n' + row.reason : note.trim() && '请重试上一轮任务。',
            note.trim() && '补充说明：' + note.trim()].filter(Boolean).join('\n\n');
          response = await this.handle(new Request(`beings://desktop/api/subagent/tasks/${row.taskId}/${message ? 'messages' : 'retry'}`, {
            method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'X-Work-Scene': row.sceneId, 'Content-Type': 'application/json' },
            body: JSON.stringify(message ? { message } : {}),
            signal: request.signal,
          }));
        }
        if (!response.ok) return response;
      }
      await this.items.update(endpoint, async current => {
        if ((action !== 'retry' || row.rule) && !this.openBlockers(current).some(entry => entry.id === id))
          throw new AgentError('这次审批已失效。', 409);
        const owner = current.items.find(item => item.id === row.itemId);
        if (owner && action === 'abandon') {
          await this.checkClose(endpoint, [owner], 'cancelled', current);
          setWorkStage(owner, 'cancelled');
          delete owner.dispatch;
          for (const rule of [owner.wakeup, owner.handoff]) if (rule?.status === 'armed') rule.status = 'paused';
        }
        if (owner && action === 'retry' && row.rule) {
          const rule = owner[row.rule]!;
          rule.status = 'armed';
          delete rule.error;
          if (row.rule === 'handoff' && owner.handoff) delete owner.handoff.callback;
          if (note.trim()) rule.instruction += '\n' + note.trim();
          if (row.rule === 'handoff') {
            setWorkStage(owner, 'review');
            if (owner.workflow) delete owner.workflow.reviewError;
          }
        }
        if (owner && note.trim()) owner.notes.push({ text: note.trim(), at: Date.now() });
        current.blockers = current.blockers?.filter(entry => entry.id !== id);
      });
      return Response.json({ id, action }, { headers });
    } finally { this.answeringBlockers.delete(id); }
  }

  private async recoverLaunch(endpoint: string, item: WorkItem, lookup?: string) {
    const status = this.launchStatus(endpoint, item, lookup);
    const launch = item.launches?.find(row => row.id === status.request_id);
    const recovery = launch?.recovery;
    if (status.status !== 'unconfirmed' || !launch || !recovery) return status;
    const automatic = recovery.automatic || (recovery.workflowHandoff ? 'handoff' : undefined);
    let taskId: string | undefined;
    let pending: PendingWorkResult | undefined;
    let notAccepted = false;
    if (recovery.executor === 'internal') {
      const snapshot = await this.readTasks();
      if (snapshot.endpoint === endpoint) taskId = snapshot.tasks.find(task => task.session === `work-${recovery.key}` && task.sceneId === launch.sceneId && !task.parentTaskId)?.id;
      if (!taskId && recovery.portalAdmission) {
        const runtime = this.runtime();
        if (runtime.endpoint !== endpoint) return status;
        const reply = await this.portalRequest(runtime, `/api/subagent/dispatches/${recovery.key}/resolve`,
          { admission: recovery.portalAdmission }, AbortSignal.timeout(3000), {}).then(response => response.ok ? response.json() : undefined).catch(() => undefined);
        if (reply?.status === 'started') taskId = reply.task_id;
        notAccepted = reply?.status === 'not_accepted';
      }
    } else if (recovery.nativeId) {
      const detail = await this.bridge?.adapter(recovery.executor).read(recovery.nativeId).catch(() => undefined);
      const turn = detail?.turns?.find(({ steps }) => steps.some(step => step.kind === 'started' && step.input &&
        createHash('sha256').update(step.input).digest('hex') === recovery.promptHash));
      if (turn) {
        taskId = agentTaskId(recovery.executor, recovery.nativeId);
        pending = { taskId, sceneId: launch.sceneId, expectedTurn: turn.task.id, message: '', submittedAt: recovery.submittedAt,
          planVersion: recovery.planVersion, goalRevision: recovery.goalRevision, deferCallback: recovery.deferCallback || !!recovery.workflowReview || recovery.workflowHandoff };
      }
    } else notAccepted = true;
    if (notAccepted && this.runtime().endpoint === endpoint) {
      const updated = await this.items.update(endpoint, data => {
        const saved = data.items.find(row => row.id === item.id);
        const original = saved?.launches?.find(row => row.id === launch.id && row.recovery?.key === recovery.key);
        if (saved && original && original.status !== 'started') {
          Object.assign(original, { status: 'failed', error: '已确认原派发未被执行器接收，可以重试。' });
          if (!automatic) queueBlocker(data, { itemId: saved.id, launchId: original.id, title: saved.title, executor: recovery.executor,
            sceneId: original.sceneId, reason: original.error!, instruction: recovery.instruction ??
              data.blockers?.find(row => row.itemId === saved.id && row.launchId === original.id)?.instruction });
          if (saved.dispatch?.id === original.id) saved.dispatch.error = original.error;
        }
        return saved;
      });
      return updated ? this.launchStatus(endpoint, updated, launch.id) : status;
    }
    if (!taskId || this.runtime().endpoint !== endpoint) return status;
    const project = (await this.projects.list(endpoint)).find(row => row.id === item.projectId);
    const saved = await this.finishLaunch(endpoint, item.id, taskId, { launch, pending, executor: recovery.executor,
      sceneId: launch.sceneId, planVersion: recovery.planVersion, goalRevision: recovery.goalRevision,
      handoff: recovery.workflowReview || project?.rules?.handoff, workflow: !!recovery.workflowReview, automatic });
    return this.launchStatus(endpoint, saved, launch.id);
  }
  private async saveLaunch(endpoint: string, id: string, launch: WorkLaunch, attempt?: { executor: string; instruction?: string }, startRule?: 'handoff' | 'wakeup') {
    await this.items.update(endpoint, state => {
      const item = state.items.find(row => row.id === id);
      if (!item) throw new AgentError('工作不存在。', 404);
      if (startRule) {
        const rule = item[startRule];
        if (rule?.id !== launch.id || rule.status !== 'armed' || !this.eligibleRule(item, state.items, state.results, startRule))
          throw new AgentError('自动规则已变化。', 409);
        rule.status = 'starting';
      }
      if ((launch.status === 'failed' || launch.status === 'unconfirmed') && attempt) queueBlocker(state, { title: item.title, itemId: id, launchId: launch.id, checkOnly: launch.status === 'unconfirmed',
        sceneId: launch.sceneId, reason: launch.error || '派发失败', ...attempt });
      item.launches = [...(item.launches || []).filter(row => row.id !== launch.id), launch];
      if (item.dispatch?.id === launch.id && launch.status === 'failed') item.dispatch.error = launch.error;
    });
  }
  private async projectGoal(endpoint: string, goalId: unknown) {
    if (goalId === '' || goalId === undefined) return undefined;
    const goal = (await this.items.read(endpoint)).goals?.find(row => row.id === goalId);
    if (!goal) throw new AgentError('请选择当前事项中的目标。', 400);
    return goal.id;
  }

  private activeRunRoots(tasks: SceneTask[]) {
    const byId = new Map(tasks.map(task => [task.id, task]));
    return new Set(tasks.filter(task => task.status === 'running' || task.status === 'queued').map(task => rootTaskId(task.id, byId)));
  }

  private deletionBlocked(endpoint: string, item: WorkItem, data: WorkData, activeRuns: Set<string>) {
    const launch = item.launches?.at(-1);
    const dispatch = item.dispatch;
    return this.startingItems.has(endpoint + ':' + item.id) || launch?.status === 'starting' || launch?.status === 'unconfirmed'
      || (dispatch && !dispatch.error && dispatch.expiresAt > Date.now())
      || item.runIds.some(id => activeRuns.has(id) || data.pending.some(row => row.taskId === id));
  }

  private removeItems(data: WorkData, items: WorkItem[]) {
    const removed = new Map(items.map(item => [item.id, item]));
    data.items = data.items.filter(item => !removed.has(item.id));
    for (const row of data.items) {
      const parent = removed.get(row.parentId);
      if (parent) {
        row.parentId = parent.parentId;
        row.updatedAt = Date.now();
      }
      if (row.wakeup?.kind === 'task_done' && removed.has(row.wakeup.itemId) && ['armed', 'paused'].includes(row.wakeup.status)) {
        row.wakeup.status = 'failed';
        row.wakeup.error = '作为唤醒条件的任务已删除。';
      }
    }
    const runs = items.flatMap(item => item.runIds);
    if (runs.length) data.removedItemRunIds = [...new Set([...(data.removedItemRunIds || []), ...runs])];
  }

  private removeProjects(endpoint: string, data: WorkData, projects: WorkProject[], deleteTasks: boolean, tasks: SceneTask[]) {
    const ids = new Set(projects.map(project => project.id));
    const items = data.items.filter(item => ids.has(item.projectId));
    const activeRuns = this.activeRunRoots(tasks);
    if (tasks.some(task => task.projectId && ids.has(task.projectId) && (task.status === 'running' || task.status === 'queued')) ||
        items.some(item => this.deletionBlocked(endpoint, item, data, activeRuns)))
      throw new AgentError('请等项目中的任务派发或执行结束后再删除。', 409);
    if (deleteTasks) this.removeItems(data, items);
    else for (const item of items) {
      item.projectId = '';
      item.updatedAt = Date.now();
    }
    (data.removedProjects ??= []).push(...projects.map(({ id, directory }) => ({ id, directory })));
  }

  private async deleteProject(endpoint: string, id: string, deleteTasks: boolean, headers: Record<string, string>) {
    const snapshot = await this.snapshot();
    if (snapshot.endpoint !== endpoint) throw new AgentError('Being 连接已变化，请重新打开事项。', 409);
    const project = snapshot.projects.find(row => row.id === id);
    if (!project) throw new AgentError('此项目尚未同步到事项。', 404);
    await this.items.update(endpoint, data => {
      if (data.removedProjects?.some(row => row.id === id)) throw new AgentError('此项目尚未同步到事项。', 404);
      this.removeProjects(endpoint, data, [project], deleteTasks, snapshot.tasks);
    });
    return Response.json({ id }, { headers });
  }

  private async goalRequest(request: Request, endpoint: string, id: string | undefined, headers: Record<string, string>) {
    if (request.method === 'GET') {
      const data = await this.items.read(endpoint);
      if (!id) {
        const projects = await this.projects.list(endpoint, data);
        return Response.json((data.goals || []).map(goal => ({ ...goal, progress: workGoalProgress(data.items, goal.id, projects) })), { headers });
      }
      const goal = data.goals?.find(row => row.id === id);
      if (!goal) throw new AgentError('目标不存在。', 404);
      if (new URL(request.url).searchParams.get('view') === 'source')
        return workSourceResponse(goal.chatSource?.sceneId || goal.sourceSceneId, goal.chatSource?.seq, headers);
      const allProjects = await this.projects.list(endpoint, data);
      const projects = allProjects.filter(project => project.goalId === id);
      const rules = new Map(allProjects.map(project => [project.id, project.rules]));
      const tasks = workGoalTasks(data.items, id, projects).map(item => workTaskSummary(item, rules.get(item.projectId)));
      return Response.json({ ...goal, splits: data.splits?.filter(row => row.targetIds.includes(goal.id)), work_url: `beings://work/${id}`, tasks,
        progress: workGoalProgress(data.items, id, projects),
        projects: projects.map(project => ({ ...project, progress: workProjectProgress(data.items, project.id),
          tasks: tasks.filter(task => task.projectId === project.id) })) }, { headers });
    }
    if (id && request.method === 'DELETE') {
      const deleteProjects = new URL(request.url).searchParams.get('deleteProjects');
      if (deleteProjects !== null && deleteProjects !== 'true' && deleteProjects !== 'false')
        throw new AgentError('请选择是否同时删除关联的项目和任务。', 400);
      const snapshot = deleteProjects === 'true' ? await this.snapshot() : undefined;
      if (snapshot && snapshot.endpoint !== endpoint) throw new AgentError('Being 连接已变化，请重新打开事项。', 409);
      const removeGoal = (projects: WorkProject[]) => this.items.update(endpoint, data => {
        const index = data.goals?.findIndex(row => row.id === id) ?? -1;
        if (index < 0) throw new AgentError('目标不存在。', 404);
        const linked = projects.filter(project => project.goalId === id && !data.removedProjects?.some(row => row.id === project.id));
        if (linked.length) this.removeProjects(endpoint, data, linked, true, snapshot?.tasks || []);
        data.goals!.splice(index, 1);
        for (const item of data.items) {
          if (item.goalIds?.includes(id)) item.goalIds = item.goalIds.filter(goalId => goalId !== id);
        }
        (data.removedGoalIds ??= []).push(id);
      });
      // Keep goal association edits ordered with the ledger commit.
      if (deleteProjects === 'true') await this.projects.withProjects(endpoint, removeGoal);
      else await removeGoal([]);
      return Response.json({ id }, { headers });
    }
    if (request.method !== (id ? 'PATCH' : 'POST')) return new Response(null, { status: 405, headers });
    const body = await request.json().catch(() => null);
    const sceneId = request.headers.get('X-Work-Scene');
    const ref = body?.sourceRef ?? body?.splitRef;
    const chatSource = sceneId && typeof ref === 'string' ? await this.resolveChatSource?.(endpoint, sceneId, ref, request.signal) : undefined;
    const goal = await this.items.saveGoal(endpoint, id, body, body?.splitRef === undefined ? undefined : { id: body.splitRef, sceneId }, sceneId || undefined, chatSource)
      .catch(error => {
        if (error instanceof AgentError) throw error;
        const code = (error as NodeJS.ErrnoException).code;
        throw new AgentError(code ? `目标保存失败（${code}）。` : '目标保存失败，请检查客户端数据目录。', 500);
      });
    const overview = new URL(request.url).searchParams.get('view') === 'overview';
    return Response.json(overview ? { id: goal.id, version: goal.version } : { ...goal, work_url: `beings://work/${goal.id}` }, { status: id ? 200 : 201, headers });
  }

  async detail(task: Pick<SceneTask, 'id' | 'executor' | 'nativeId'>, endpoint: string, results?: WorkResult[]) {
    if (!task.executor) return (await this.readDetails(endpoint, [task.id]))[0];
    const detail = await this.bridge!.read(task);
    if (!detail.turns?.some(turn => turn.task.status === 'unknown')) return detail;
    const recorded = results ?? (await this.items.read(endpoint)).results;
    return { ...detail, turns: detail.turns.map(turn => ({ ...turn, task: recordedTaskStatus(turn.task, recorded) })) };
  }
  async context(id: string, signal?: AbortSignal, sceneId?: string) {
    const endpoint = this.runtime().endpoint;
    if (!endpoint) throw new Error('请先连接 Being。');
    if (/^work_[0-9a-f-]{36}$/.test(id)) id = 'read-item ' + JSON.stringify({ item_id: id });
    if (id.startsWith('context ')) {
      const page = workCommandPayload(id.slice('context '.length));
      return this.contextPage(page.snapshot, page.offset, endpoint);
    }
    if (id === 'plan') return workPlanningInstructions;
    const separator = id.indexOf(' ');
    const command = separator < 0 ? id : id.slice(0, separator);
    if (separator >= 0 && ['status', 'results', 'result', 'goal', 'project'].includes(command) && /[|<>&;]/.test(id))
      throw new AgentError('请在 portal_exec 中单独执行一条 @work 命令，移除管道、重定向和拼接的 shell 命令。', 400);
    if (id.startsWith('status ')) {
      const item = (await this.items.read(endpoint)).items.find(row => row.id === id.slice('status '.length));
      if (!item) throw new Error('事项任务不存在或不属于当前 Being。');
      return JSON.stringify(await this.recoverLaunch(endpoint, item));
    }
    if (id === 'goals' || id.startsWith('goal ') || /^goal_[0-9a-f-]{36}$/.test(id)) {
      const goalId = command === 'goal' ? id.slice(separator + 1).trim() : id === 'goals' ? '' : id;
      const response = await this.handle(new Request(`beings://desktop/api/work/goals${goalId ? '/' + encodeURIComponent(goalId) : ''}`, {
        headers: { 'X-Being-Endpoint': endpoint }, signal,
      }));
      if (!response.ok) throw new Error(await response.text());
      return response.text();
    }
    if (id === 'help' || id === '--help') return JSON.stringify({
      syntax: '在 portal_exec 中单独执行一条 @work 命令，不加 shell 管道或重定向。写操作使用命令名 + JSON 对象，路径中的 :item_id 等占位符是必填字段。无参数命令直接调用。',
      scene: workSceneInstructions,
      fallback: workFallbackInstructions,
      example: '@work run {"item_id":"<事项 ID>","scene_id":"<当前场景 ID>","executor":"codex"}',
      cli: '通过 portal_exec 调用 heart-portal work --help 或 @work cli --help。命令组和具体动作都支持 --help。',
      commands: workCommands,
      context: ['plan', 'progress', 'goals', 'goal <goal_id>', 'projects', 'project <project_id>', 'agents',
        'add-project {"name":"…","goal_id":"…","directory":"<绝对路径>","create_directory":true}; 选择已有目录时省略 create_directory，创建目录时父目录须已存在。「始终允许」直接登记指定目录，「每次询问」先确认目录。',
        'attach-directory {"project_id":"…","directory":"<绝对路径>","create_directory":true}; 为无目录项目关联或新建目录，使用同一权限规则。',
        '<work_id> (task summary)', 'status <work_id> (dispatch receipt)', 'result <result_id>', 'results [work_id …]', 'context {snapshot,offset} (legacy)',
        'models {executor}', 'share {item_id} (status draft; send via Town only when requested)',
        'start-with-files {project_id?,executor?,modelSelection?,message?}; user selects attachments in the client',
        'send-with-files {task_id,message?}', 'steer-with-files {task_id,message?}', 'sessions', 'recent-artifacts', 'contacts',
        'open-codex {task_id}', 'delivery-file {item_id,resultId,source} (preview link)', 'reveal-file {item_id,resultId,source}'],
    });
    if (id === 'contacts') {
      const response = await this.contactDirectory(signal ?? new AbortController().signal);
      if (!response.ok) throw new Error(await response.text());
      return this.pagedContext(endpoint, id, await response.text());
    }
    if (['share', 'delivery-file', 'reveal-file'].includes(command)) {
      const input = workCommandPayload(id.slice(separator + 1));
      const item = (await this.items.read(endpoint)).items.find(row => row.id === input.item_id);
      if (!item) throw new AgentError('工作不存在。', 404);
      if (command === 'share') return JSON.stringify({ work_url: `beings://work/${item.id}`, content: workStatusSummary(item) });
      const file = item.executions?.find(run => run.resultId === input.resultId)?.files?.find(file => file.source === input.source);
      if (!file) throw new AgentError('找不到指定的文件版本。', 404);
      return JSON.stringify(command === 'reveal-file' ? await this.revealFile(file.path) : { ...file, url: pathToFileURL(file.path).href });
    }
    if (['models', 'start-with-files', 'send-with-files', 'steer-with-files'].includes(command)) {
      const input = workCommandPayload(id.slice(separator + 1));
      const dataURL = async (file: File) => `data:${file.type};base64,${Buffer.from(await file.arrayBuffer()).toString('base64')}`;
      const transport: typeof fetch = (url, init) => {
        const request = new Request(url, { ...init, signal });
        return new URL(request.url).hostname === 'desktop' ? this.handle(request) : this.native(request);
      };
      if (command === 'models') {
        if (input.executor === 'internal') return JSON.stringify({ groups: [], usesConfiguredModel: true });
        if (input.executor === agvExecutor.id) {
          const groups = await this.bridge?.adapter(agvExecutor.id).models?.(signal ?? new AbortController().signal);
          if (!groups) throw new AgentError('Antigravity CLI 模型目录尚未就绪。', 503);
          return this.pagedContext(endpoint, command, JSON.stringify({ groups }));
        }
        const native = workExecutors(endpoint, sceneId, transport, dataURL);
        if (!Object.hasOwn(native, input.executor)) throw new AgentError('请选择可用的执行器。', 400);
        return this.pagedContext(endpoint, command, JSON.stringify({ groups: await native[input.executor].models(signal ?? new AbortController().signal) }));
      }
      const snapshot = await this.snapshot();
      const starting = command === 'start-with-files';
      const task = starting ? undefined : snapshot.tasks.find(row => row.id === input.task_id);
      if (!starting && !task) throw new AgentError('执行会话不存在。', 404);
      const project = starting ? snapshot.projects.find(row => row.id === input.project_id) : undefined;
      if (starting && input.project_id !== undefined && !project) throw new AgentError('请选择当前 Being 的事项项目。', 404);
      if (starting && ['workdir', 'directory', 'cwd'].some(key => Object.hasOwn(input, key)))
        throw new AgentError('选文件启动暂不支持覆盖工作目录。请使用已授权项目或默认工作空间。', 400);
      const executor = starting ? input.executor || 'internal' : task?.executor || 'internal';
      const agent = snapshot.agents?.find(row => row.id === executor);
      const mode = agent?.capabilities?.attachments;
      const steering = command === 'steer-with-files';
      if (!agent?.available || agent.canExecute === false || !mode || (steering && !agent.capabilities?.steerAttachments))
        throw new AgentError('执行器当前无法接收此操作的附件。', 409);
      const message = input.message ?? '';
      if (typeof message !== 'string' || message.length > 16000) throw new AgentError('请输入有效的附件说明。', 400);
      if (!sceneId || !this.sceneIds().includes(sceneId)) throw new AgentError('请选择当前客户端对话。', 400);
      const files = await this.chooseFiles(mode, project?.name || task?.brief || executor);
      if (!files.length) return JSON.stringify({ cancelled: true });
      if (signal?.aborted || this.runtime().endpoint !== endpoint) throw new Error('操作已取消或 Being 已切换。');
      checkWorkFiles(mode, files);
      const session = workSessionTransport(executor, endpoint, task?.sceneId || sceneId, transport, dataURL);
      if (starting) {
        const model = workModelSelection(input.modelSelection, executor);
        const directory = project?.directory || (executor === 'internal' ? '' : await this.projects.allocateExecutionDirectory(endpoint));
        try { return JSON.stringify(await session.start(directory, message, model ?? undefined, files, !project?.directory)); }
        catch (error) {
          if (error instanceof WorkSessionStartError)
            throw new Error(`已创建会话 ${agentTaskId(executor, error.nativeId)}，请先核对首轮执行。原因：${error.message}`);
          throw error;
        }
      }
      const latest = (await this.snapshot()).tasks.find(row => row.id === task!.id);
      if (!latest || ['queued', 'unknown'].includes(latest.status) || (latest.status === 'running') !== steering)
        throw new AgentError('运行状态已变化，请重新查看会话。', 409);
      const turnId = steering && executor === 'codex' ? (await this.detail(latest, endpoint)).turns?.at(-1)?.task.id.split(':')[1] : undefined;
      const owner = !steering && snapshot.items?.find(item => item.runIds.includes(latest.id));
      const projectGoalId = owner ? snapshot.projects.find(row => row.id === owner.projectId)?.goalId : undefined;
      const planVersion = owner ? workPlanVersionToken(owner.planHistory?.at(-1)?.version || 1, snapshot.goals?.find(row => row.id === projectGoalId)) : undefined;
      return JSON.stringify(await session.send(latest, message, { action: steering ? 'steer' : 'messages', files, turnId, planVersion }));
    }
    if (Object.hasOwn(workCommands, command)) {
      const spec = workCommands[command];
      const input = separator < 0 ? {} : workCommandPayload(id.slice(separator + 1));
      if (command === 'ask' && Object.hasOwn(input, 'id')) throw new AgentError('请用 task.answer 操作已有问题。', 400);
      if (command === 'answer' && !Object.hasOwn(input, 'id')) throw new AgentError('请在参数中提供要操作的问题 ID。', 400);
      let commandScene = sceneId;
      if (!commandScene && input.scene_id !== undefined) {
        if (typeof input.scene_id !== 'string' || !this.sceneIds().includes(input.scene_id)) throw new AgentError('请选择当前客户端对话。', 400);
        commandScene = input.scene_id;
      }
      // Dedicated Work tools may omit transport metadata. A saved confirmation
      // already owns its source scene; keep that association when applying it.
      if (!commandScene && typeof input.splitRef === 'string')
        commandScene = (await this.items.read(endpoint)).splits?.find(row => row.id === input.splitRef)?.sceneId;
      const body = { ...input };
      const pathname = spec.path.replace(/:(\w+)/g, (_match, key: string) => {
        const value = body[key];
        const valid = key === 'result_id' ? /^[a-zA-Z0-9_:-]{1,320}$/ : /^[a-zA-Z0-9_-]+$/;
        if (typeof value !== 'string' || !valid.test(value)) throw new AgentError('事项命令需要有效的 ' + key, 400);
        delete body[key];
        return encodeURIComponent(value);
      });
      const url = new URL(pathname, 'beings://desktop');
      let deletionScope = '';
      if (spec.method === 'DELETE') {
        for (const [key, value] of Object.entries(body)) {
          if (!spec.query?.includes(key)) throw new AgentError('此删除操作不支持参数 ' + key + '。', 400);
          if (typeof value !== 'boolean') throw new AgentError('级联选项必须是明确的布尔值。', 400);
          url.searchParams.set(key, String(value));
        }
        if (command === 'delete-goal')
          deletionScope = (input.deleteProjects === true ? '同时删除该目标所属的项目及其任务。' : '保留关联项目和任务，仅解除它们与该目标的关系。') + '\n';
        if (command === 'delete-project')
          deletionScope = (input.deleteTasks === true ? '同时删除该项目下的事项任务。' : '保留任务并移到未分配项目。') + ' 保留原生会话和实际文件。\n';
      }
      if (spec.confirm) {
        const livePermissionMode = command === 'delete';
        if (!livePermissionMode || this.permissionMode() !== 'full-access') {
          const allowed = await this.confirmCommand(spec.confirm, deletionScope + JSON.stringify(input, null, 2), signal ?? new AbortController().signal, livePermissionMode);
          if (!allowed) return JSON.stringify({ cancelled: true });
        }
        if (signal?.aborted || this.runtime().endpoint !== endpoint) throw new Error('操作已取消或 Being 已切换。');
      }
      if (spec.requiresScene) body.scene_id = commandScene;
      if (command === 'link-project') {
        if (typeof input.goal_id !== 'string' || Object.hasOwn(body, 'goalId'))
          throw new AgentError('请通过 goal_id 指定所属目标，解除关联时传空字符串。', 400);
        body.goalId = input.goal_id;
        delete body.goal_id;
      }
      if (command === 'rename-project' && !Object.hasOwn(body, 'name')) throw new AgentError('请提供新的项目名称。', 400);
      if (command === 'project-rules' && Object.keys(body).some(key => !projectRuleFields.includes(key)))
        throw new AgentError('请仅提交要修改的项目执行和审核规则。', 400);
      if (command === 'result-page' && input.before) url.searchParams.set('before', input.before);
      if (spec.view) {
        url.searchParams.set('view', spec.view);
        for (const [key, value] of Object.entries(body)) {
          if (!spec.query?.includes(key) || typeof value !== 'string') throw new AgentError('无效的事项读取参数 ' + key, 400);
          url.searchParams.set(key, value);
        }
      }
      const hasBody = spec.method === 'PATCH' || spec.method === 'POST';
      const operation = this.handle(new Request(url, {
        method: spec.method, headers: { 'X-Being-Endpoint': endpoint, ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
          // Presence identifies a Being command even when its transport omits the scene.
          'X-Work-Scene': commandScene || '' },
        body: hasBody ? JSON.stringify(body) : undefined, signal,
      }));
      let timer: ReturnType<typeof setTimeout> | undefined;
      const response = command === 'run' ? await Promise.race([
        operation,
        new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 6000); }),
      ]).finally(() => clearTimeout(timer)) : await operation;
      const workLink = { work_id: input.item_id, work_url: `beings://work/${input.item_id}`, next_step: workDispatchReply };
      if (response) {
        if (!response.ok) throw new Error(await response.text() || '事项操作失败，请核对对象 ID（' + response.status + '）。');
        if (command === 'create') return JSON.stringify({ ...await response.json(), next_step: '指定了审核方式时，先用 @work automate 保存，再开工。' });
        if (command === 'run') return JSON.stringify({ ...await response.json(), ...workLink });
        if (command === 'start') return JSON.stringify({ ...await response.json(), next_step: workDispatchReply });
        const text = await response.text();
        return !spec.view && (spec.method === 'GET' || command === 'file-diff') ? this.pagedContext(endpoint, command, text) : text;
      }
      const item = (await this.items.read(endpoint)).items.find(row => row.id === input.item_id);
      if (!item) throw new Error('事项任务不存在或不属于当前 Being。');
      const launchId = input.dispatch_id || input.request_id || 'initial';
      const status = this.launchStatus(endpoint, item, launchId);
      const stillStarting = status.status === 'not_started' && this.startingItems.get(endpoint + ':' + item.id) === launchId;
      return JSON.stringify({ ...status, ...workLink, ...(stillStarting ? { status: 'starting', request_id: launchId } : {}) });
    }
    if (command === 'results' || command === 'result') {
      // Read the saved outcome even if another executor's history is slow.
      let tasks: SceneTask[] = [];
      const legacy = command === 'results' && separator >= 0 ? this.readTasks().then(snapshot => {
        if (snapshot.endpoint === endpoint) tasks = snapshot.tasks;
      }) : Promise.resolve();
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([Promise.allSettled([this.refreshResults(this.runtime()), legacy]),
        new Promise<void>(resolve => { timer = setTimeout(resolve, 1500); })]).finally(() => clearTimeout(timer));
      const data = await this.items.read(endpoint);
      const results = sceneId ? data.results.filter(result => result.sceneId === sceneId) : data.results;
      if (command === 'result') {
        const result = results.find(row => row.id === id.slice(separator + 1));
        if (!result) throw new Error('该结果不在当前 Being 对话中。');
        return JSON.stringify(result);
      }
      let entries: unknown[];
      if (separator < 0) entries = this.resultPage(results).entries;
      else {
        const ids = new Set(id.slice(separator + 1).trim().split(/\s+/));
        const items = data.items.filter(item => ids.has(item.id));
        if (items.length !== ids.size) throw new Error('事项任务不存在或不属于当前 Being。');
        const runs = new Map(tasks.map(task => [task.id, task]));
        const blockers = this.openBlockers(data).filter(row => !sceneId || row.sceneId === sceneId);
        entries = items.map(item => ({
          pendingDecisions: blockers.filter(row => row.itemId === item.id).map(({ executor, reason, checkOnly }) => ({ executor, reason, checkOnly })),
          work_id: item.id, work_url: `beings://work/${item.id}`, title: item.title, stage: item.stage,
          result: item.stage === 'in_progress' && item.activeRun ? null
            : this.resultPage(results.filter(row => row.workItemId === item.id || item.runIds.includes(rootTaskId(row.taskId, runs)))).entries[0] ?? null,
        }));
      }
      // The Being tool transport clips oversized lines. Keep each result on its own line.
      return `[\n${entries.map(entry => JSON.stringify(entry)).join(',\n')}\n]`;
    }
    if (command === 'add-project' || command === 'attach-directory') {
      if (signal?.aborted) throw new Error('项目添加已取消或 Being 已切换。');
      const input = separator < 0 ? {} : workCommandPayload(id.slice(separator + 1));
      const attach = command === 'attach-directory';
      if (attach && (typeof input.project_id !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(input.project_id)))
        throw new AgentError('请提供已有项目的 project_id。', 400);
      if (input.create_directory !== undefined && (typeof input.create_directory !== 'boolean' || input.directory === undefined))
        throw new AgentError('create_directory 需要同时提供项目目录的绝对路径。', 400);
      const goalId = attach ? undefined : await this.projectGoal(endpoint, input.goal_id);
      const prepared = input.directory !== undefined || attach ? await prepareWorkProjectDirectory(input.directory, input.create_directory === true) : undefined;
      let directory = prepared?.directory;
      if (prepared) {
        if (this.permissionMode() !== 'full-access' && !await this.confirmCommand(prepared.create ? '创建并登记事项项目目录' : '登记事项项目目录',
          prepared.directory, signal ?? new AbortController().signal, true)) return JSON.stringify({ cancelled: true });
      } else if (input.name === undefined) {
        directory = await this.chooseProject() || undefined;
        if (!directory && !signal?.aborted) return JSON.stringify({ cancelled: true });
      }
      if (signal?.aborted || this.runtime().endpoint !== endpoint) throw new Error('项目添加已取消或 Being 已切换。');
      const project = attach ? await this.projects.attachDirectory(endpoint, input.project_id, directory, prepared)
        : await this.projects.add(endpoint, { directory, name: input.name }, goalId, undefined, prepared);
      return JSON.stringify({ project, usage: project.directory ? '用返回的项目 ID 建待办，再派发任务。' : '用返回的项目 ID 建待办。任务默认在独立工作空间执行，需要访问特定目录时用 attach-directory。' });
    }
    if (id.startsWith('directory ')) {
      const directory: unknown = JSON.parse(id.slice('directory '.length));
      if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error('项目目录无效。');
      const resolved = await realpath(directory);
      if (this.projects.isManagedDirectory(directory) || this.projects.isManagedDirectory(resolved))
        return JSON.stringify({ allowed: this.projects.ownsExecutionDirectory(endpoint, resolved) && workDirectoryKey(directory) === workDirectoryKey(resolved) });
      return JSON.stringify({ allowed: !!directoryProject(await this.projects.registered(endpoint), resolved) });
    }
    const snapshot = await this.snapshot();
    if (command === 'open-codex') {
      const { task_id } = workCommandPayload(id.slice(separator + 1));
      const task = snapshot.tasks.find(row => row.id === task_id && row.executor === 'codex');
      await this.launchNativeSession(task);
      return JSON.stringify({ task_id });
    }
    if (id === 'recent-artifacts') return this.pagedContext(endpoint, id, JSON.stringify(snapshot.recentArtifacts || []));
    if (id === 'sessions') return this.pagedContext(endpoint, id, JSON.stringify(snapshot.tasks.map(({ userMessage: _message, ...task }) => task)));
    if (id === 'agents') return JSON.stringify(snapshot.agents);
    const usage = [
      '用 portal_work 查看目标、项目、任务、执行和交付命令。也可通过 portal_exec 执行 heart-portal work --help 或 @work cli --help。',
      '用 task create 登记任务，再用 run executors 和 run start 派发。普通独立任务和无目录项目用默认工作空间。需要访问特定目录时才用 project list 查已授权目录。派发成功后回复用户并结束当前轮。',
      workSceneInstructions,
      '已知事项 ID 先用 task.get 读摘要；需要执行、交付和日志时再用 run.list、delivery.for-task、delivery.get 或 run.history。需要判断本轮有哪些事情要处理时用 task.attention。',
      '同一次派发重试沿用 request_id；启动未确认时用 run.status。结构化读取的 next_cursor 作为同一操作的 cursor 续读，其余参数保持一致。',
    ].join('\n');
    if (!id || id === 'projects') {
      const projects = snapshot.projects.map(project => ({ ...project, progress: workProjectProgress(snapshot.items || [], project.id) }));
      return this.pagedContext(endpoint, id || 'overview', JSON.stringify({ projectProgressScope: 'top_level_items', agents: snapshot.agents, projects, items: id ? undefined : snapshot.items,
        tasks: id ? undefined : snapshot.tasks.map(({ userMessage: _message, ...task }) => task), usage }));
    }
    if (id.startsWith('project ')) {
      const project = snapshot.projects.find(project => project.id === id.slice('project '.length));
      if (!project) throw new Error('项目不存在或不属于当前 Being。');
      const items = snapshot.items?.filter(item => item.projectId === project.id) || [];
      return this.pagedContext(endpoint, id, JSON.stringify({ project, projectProgressScope: 'top_level_items',
        progress: workProjectProgress(items, project.id), goal: snapshot.goals?.find(goal => goal.id === project.goalId), items,
        tasks: snapshot.tasks.filter(task => task.projectId === project.id).map(({ userMessage: _message, ...task }) => task), usage }));
    }
    if (separator >= 0) throw new AgentError('未识别的事项命令「' + command + '」。请用 @work help 查看命令与参数。', 400);
    const item = snapshot.items?.find(row => row.id === id);
    if (!item && !snapshot.tasks.some(task => task.id === id)) throw new Error('事项任务不存在或不属于当前 Being。');
    const tasks = snapshot.tasks;
    const byId = new Map(tasks.map(task => [task.id, task]));
    const roots = new Set(item?.runIds || []);
    if (!item) {
      let root = byId.get(id)!;
      while (root.parentTaskId && byId.has(root.parentTaskId)) root = byId.get(root.parentTaskId)!;
      roots.add(root.id);
    }
    const chain = tasks.filter(task => {
      let ancestor = task;
      while (ancestor.parentTaskId && byId.has(ancestor.parentTaskId)) ancestor = byId.get(ancestor.parentTaskId)!;
      return roots.has(ancestor.id);
    }).sort((a, b) => a.createdAt - b.createdAt);
    const details = await Promise.all(chain.map(task => this.detail(task, snapshot.endpoint)));
    if (signal?.aborted || this.runtime().endpoint !== endpoint) throw new Error('上下文读取已取消或 Being 已切换。');
    const summarize = (steps: SubagentStep[]) => steps.map(({ attachments, ...step }) => attachments?.length
      ? { ...step, attachments: attachments.map(({ type, name }) => ({ type, name })) } : step);
    const conversation = details.map(({ taskId, steps, turns }, index) => ({
      taskId, steps: summarize(steps), turns: turns?.map(turn => ({ task: turn.task, steps: summarize(turn.steps) })),
      request: chain[index].userMessage || chain[index].brief,
    }));
    const project = item && snapshot.projects.find(row => row.id === item.projectId);
    const children = item && snapshot.items?.filter(row => row.parentId === item.id).map(row => workTaskSummary(row, project?.rules));
    const text = JSON.stringify({ item, splits: item && snapshot.splits?.filter(row => row.targets.some(target => target.id === item.id)), project: project && { id: project.id, name: project.name, goalId: project.goalId },
      children, subtaskProgress: item && workSubtaskProgress(snapshot.items || [], item.id), tasks: chain, conversation });
    return this.pagedContext(endpoint, id, text);
  }
  private pagedContext(endpoint: string, id: string, text: string) {
    if (text.length <= 12000) return text;
    for (const [key, saved] of this.contexts) if (saved.expires < Date.now() || saved.endpoint !== endpoint) this.contexts.delete(key);
    if (this.contexts.size >= 8) this.contexts.delete(this.contexts.keys().next().value!);
    const token = randomUUID();
    this.contexts.set(token, { endpoint, taskId: id, text, expires: Date.now() + 600000 });
    return this.contextPage(token, 0, endpoint);
  }

  nativeHost(host: string) { return this.bridge?.hasNative(host) || false; }
  async native(request: Request): Promise<Response> {
    const shell = new URL(this.shellURL());
    const origin = `${shell.protocol}//${shell.host}`;
    const headers = { 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Cache-Control': 'no-store' };
    if (request.headers.get('Origin') && request.headers.get('Origin') !== origin) return new Response(null, { status: 403 });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...headers, 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': `Content-Type, X-Being-Endpoint, X-Work-Scene, ${workPlanVersionHeader}` } });
    const endpoint = this.runtime().endpoint;
    if (!endpoint || request.headers.get('X-Being-Endpoint') !== endpoint) return new Response(null, { status: 409, headers });
    if (request.method !== 'POST') return new Response(null, { status: 405, headers });
    try {
      const url = new URL(request.url);
      const sceneId = request.headers.get('X-Work-Scene');
      const adapter = this.bridge!.adapter(url.hostname);
      const resource = url.hostname + url.pathname;
      if (resource === 'codex/thread/start' || resource === 'deepseek/api/workspace/create' || resource === 'codex/project/create') {
        const input = await request.clone().json();
        const directories = resource === 'codex/project/create' && Array.isArray(input?.roots)
          ? input.roots.map((root: { path?: unknown }) => root?.path)
          : [resource === 'codex/thread/start' ? input?.cwd : input?.payload?.args?.request?.path];
        if (!directories.length || directories.some((folder: unknown) => typeof folder !== 'string' || !path.isAbsolute(folder)))
          throw new AgentError('请提供工作目录绝对路径。', 400);
        for (const folder of directories) {
          const resolved = await this.executionDirectory(endpoint, folder);
          if (resource === 'codex/project/create' && this.projects.isManagedDirectory(resolved))
            throw new AgentError('默认工作目录不能登记为项目。', 403);
        }
      }
      if (this.runtime().endpoint !== endpoint) throw new AgentError('Being 已切换，请重试。', 409);
      const response = await adapter.native!(request, {
        created: async nativeId => { await this.items.rememberNative(endpoint, agentTaskId(adapter.id, nativeId)); },
        turn: async (nativeId, submit) => {
          if (!sceneId || !this.sceneIds().includes(sceneId)) return (await submit()).response;
          const root = agentTaskId(adapter.id, nativeId);
          return this.withContinuation(endpoint, root, async (owner, goal) => {
            const versions = request.headers.has(workPlanVersionHeader) ? this.continuationVersions(owner, goal, request) : {};
            const submittedAt = Date.now();
            const { response, receipt } = await submit();
            if (receipt && response.ok) {
              const turn = 'turnId' in receipt ? { expectedTurn: root + ':' + receipt.turnId } : receipt;
              await this.recordContinuation(endpoint, root, root, versions, { taskId: root, sceneId, submittedAt, message: '', ...turn });
            }
            return response;
          });
        },
      });
      this.bridge!.invalidate();
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers: { ...headers, 'Content-Type': response.headers.get('content-type') || 'application/json' } });
    } catch (error) {
      return error instanceof AgentError ? new Response(error.body, { status: error.status, headers: { ...headers, 'Content-Type': error.contentType } }) : Response.json({ error: (error as Error).message }, { status: 502, headers });
    }
  }
  async handle(request: Request, launch?: LaunchTransport): Promise<Response> {
    const shell = new URL(this.shellURL());
    const origin = `${shell.protocol}//${shell.host}`;
    const headers = { 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Cache-Control': 'no-store' };
    const source = request.headers.get('Origin');
    if (source && source !== origin) return new Response(null, { status: 403 });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...headers,
      'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE', 'Access-Control-Allow-Headers': `Cache-Control, Content-Type, X-Being-Endpoint, X-Work-Scene, ${workPlanVersionHeader}, ${pluginWorkAccessHeader}` } });
    const url = new URL(request.url);
    if (!this.matches(url.pathname)) return new Response(null, { status: 404, headers });
    const runtime = this.runtime();
    const agent = workAgentPath.exec(url.pathname);
    if ((!runtime.endpoint && !agent) || request.headers.get('X-Being-Endpoint') !== runtime.endpoint) return Response.json({ error: 'Being 连接已变化，请重新打开事项。' }, { status: 409, headers });
    try {
      if (url.pathname === subagentUploadPath) {
        if (request.method !== 'POST') return new Response(null, { status: 405, headers });
        if (!this.sceneIds().includes(url.searchParams.get('scene_id') || ''))
          throw new AgentError('请选择当前客户端对话。', 400);
        if (request.headers.get('Content-Type') !== 'application/octet-stream' || !request.body)
          throw new AgentError('附件必须使用二进制上传。', 415);
        return await this.portalRequest(runtime, url.pathname + url.search, request.body, request.signal, headers);
      }
      const view = url.searchParams.get('view');
      const overview = view === 'overview';
      if (view === 'summary' && request.method === 'GET' && ['/api/work/items', '/api/work/attention'].includes(url.pathname)) {
        return Response.json(await this.taskReadPage(request, runtime.endpoint, url.searchParams, url.pathname.endsWith('/attention')), { headers });
      }
      if (overview && request.method === 'GET' && (url.pathname === '/api/work/goals' || url.pathname === '/api/work/items')) {
        const snapshot = await this.snapshot();
        if (snapshot.endpoint !== runtime.endpoint || this.runtime().endpoint !== runtime.endpoint)
          throw new AgentError('Being 连接已变化，请重新打开事项。', 409);
        const items = snapshot.items || [];
        if (url.pathname === '/api/work/goals') {
          const goals = (snapshot.goals || []).map(({ id, version, title, outcome, status, acceptanceCriteria, chatSource, sourceSceneId }): PluginWorkGoal => {
            const projects = snapshot.projects.filter(project => project.goalId === id)
              .map(({ id, name }) => ({ id, name, progress: workProjectProgress(items, id) }));
            const tasks = workGoalTasks(items, id, snapshot.projects);
            return { id, version, title, outcome, status, acceptanceCriteria, projects, hasSource: !!(chatSource || sourceSceneId),
              tasks: tasks.map(({ id, title, stage, goalIds }) => ({ id, title, stage, goalIds: goalIds || [] })),
              progress: workGoalProgress(items, id, snapshot.projects) };
          });
          return Response.json(goals, { headers });
        }
        const projects = new Map(snapshot.projects.map(({ id, name }) => [id, name]));
        const tasks = workTaskList(snapshot, workThreads(snapshot.tasks)).map(({
          id, title, description, stage, projectId, goalIds, priority, labels, dueDate, parentId, updatedAt,
        }): PluginWorkTask => ({
          id, kind: id.startsWith('sub_') ? 'session' : 'item', title, description, stage,
          projectId, goalIds: goalIds || [], project: projects.get(projectId), priority, labels, dueDate, parentId, updatedAt,
        }));
        return Response.json(tasks, { headers });
      }
      if (url.pathname === '/api/work/attention') {
        if (request.method !== 'GET') return new Response(null, { status: 405, headers });
        const [data, projects] = await Promise.all([this.items.read(runtime.endpoint), this.projects.list(runtime.endpoint)]);
        const byProject = new Map(projects.map(project => [project.id, project]));
        const blockers = new Map(this.openBlockers(data).map(row => [row.itemId, row.reason]));
        const entries = workAttentionItems(data.items.map(item => blockers.has(item.id) ? { ...item, reason: blockers.get(item.id) } : item)).map(item => {
          const delivery = workReviewExecution(item);
          return {
            ...workTaskSummary(item, byProject.get(item.projectId)?.rules),
            project: byProject.get(item.projectId)?.name,
            sourceSceneId: item.launches?.at(-1)?.sceneId || item.sourceSceneId,
            latestResultId: delivery?.resultId, reason: blockers.get(item.id), questions: item.questions?.filter(q => q.status !== 'answered'),
            deliveryVersion: delivery?.deliveryVersion,
          };
        });
        if (overview) return Response.json(entries.map(({ id, title, stage, projectId, goalIds, project, reason, deliveryVersion, questions }): PluginWorkAttention => ({
          id, title, stage, projectId, goalIds, project, reason, deliveryVersion,
          questions: questions?.flatMap(({ id, prompt, options, status }) => status === 'answered' ? [] : [{ id, prompt, options, status }]),
        })), { headers });
        return Response.json(entries, { headers });
      }
      if (url.pathname === '/api/work/progress') {
        if (request.method !== 'GET') return new Response(null, { status: 405, headers });
        const scene = request.headers.get('X-Work-Scene');
        return Response.json(await this.sceneProgress(runtime.endpoint, scene), { headers });
      }
      if (url.pathname === '/api/work/blockers') {
        if (request.method === 'GET') return Response.json(this.openBlockers(await this.items.read(runtime.endpoint)), { headers });
        if (request.method === 'POST') return await this.answerBlocker(runtime.endpoint, request, headers);
        return new Response(null, { status: 405, headers });
      }
      if (agent) {
        const [, id, action] = agent;
        if (!id && request.method === 'GET') {
          this.bridge?.invalidate();
          const [snapshot, external] = await Promise.all([this.readTasks(), this.bridge?.connections()]);
          const ready = !!snapshot.subagentReady;
          const internal: WorkAgentConnection = { id: 'internal', name: '内置 Subagent', available: ready, canExecute: ready,
            ...(ready ? {} : { diagnostic: 'unavailable', message: '请在模型设置中检查 Subagent 配置和 Portal 运行状态。' }) };
          return Response.json([internal, ...(external || [])], { headers });
        }
        if (!this.bridge) throw new AgentError('执行器连接服务尚未就绪。', 503);
        if (action === 'models' && request.method === 'GET') {
          const adapter = this.bridge.adapter(id);
          if (!adapter.models) throw new AgentError('此执行器没有本机模型目录。', 404);
          return Response.json(await adapter.models(request.signal), { headers });
        }
        if (action === 'install' && request.method === 'POST') {
          await this.bridge.install(id);
          this.onChanged?.(runtime.endpoint);
          return Response.json({ installed: true }, { status: 201, headers });
        }
        if (action === 'connect' && request.method === 'POST') {
          await this.bridge.connect(id);
          this.onChanged?.(runtime.endpoint);
          return Response.json({ restartRequired: true }, { headers });
        }
        if (id && !action && request.method === 'PATCH') {
          const body = await request.json().catch(() => null);
          if (typeof body?.enabled !== 'boolean') throw new AgentError('请选择是否允许此执行器在事项中执行。', 400);
          const saved = await this.bridge.setExecutionEnabled(id, body.enabled);
          this.onChanged?.(runtime.endpoint);
          return Response.json(saved, { headers });
        }
        return new Response(null, { status: 405, headers });
      }
      const goal = workGoalPath.exec(url.pathname);
      if (goal) return await this.goalRequest(request, runtime.endpoint, goal[1], headers);
      if (url.pathname.startsWith('/api/work/items')) return await this.itemRequest(request, url.pathname, runtime.endpoint, headers);
      const session = workSessionPath.exec(url.pathname);
      if (session) {
        const [, id, action] = session;
        if (action === 'open') {
          if (request.method !== 'POST') return new Response(null, { status: 405, headers });
          const { endpoint, tasks } = await this.snapshot();
          if (endpoint !== runtime.endpoint || this.runtime().endpoint !== endpoint)
            throw new AgentError('Being 连接已变化，请重新打开事项。', 409);
          return Response.json(await this.launchNativeSession(tasks.find(row => row.id === id)), { headers });
        }
        if (request.method !== 'PATCH') return new Response(null, { status: 405, headers });
        const input = await request.json();
        if (typeof input?.projectVisible !== 'boolean') throw new AgentError('请选择会话是否在项目列表中显示。', 400);
        const { endpoint, tasks } = await this.snapshot();
        if (endpoint !== runtime.endpoint) throw new AgentError('Being 连接已变化，请重新打开事项。', 409);
        const byId = new Map(tasks.map(task => [task.id, task]));
        if (!byId.has(id) || rootTaskId(id, byId) !== id) throw new AgentError('执行会话不存在。', 404);
        await this.items.update(endpoint, data => {
          const hidden = new Set(data.hiddenProjectSessionIds);
          if (input.projectVisible) hidden.delete(id);
          else hidden.add(id);
          data.hiddenProjectSessionIds = [...hidden];
        });
        return Response.json({ id, projectVisible: input.projectVisible }, { headers });
      }
      if (url.pathname.startsWith('/api/subagent/projects/')) {
        const id = url.pathname.split('/').at(-1)!;
        if (request.method === 'DELETE') {
          const deleteTasks = url.searchParams.get('deleteTasks');
          if (deleteTasks !== null && deleteTasks !== 'true' && deleteTasks !== 'false')
            throw new AgentError('请选择是否同时删除项目任务。', 400);
          return await this.deleteProject(runtime.endpoint, id, deleteTasks === 'true', headers);
        }
        if (request.method !== 'PATCH') return new Response(null, { status: 405, headers });
        const input = await request.json().catch(() => null);
        if (!input || typeof input !== 'object' || Array.isArray(input))
          throw new AgentError('请提供要更新的项目属性。', 400);
        const allowed = Object.hasOwn(input, 'name') ? ['name'] : Object.hasOwn(input, 'directory') ? ['directory']
          : Object.hasOwn(input, 'goalId') ? ['goalId', 'expectedGoalId'] : projectRuleFields;
        if (Object.keys(input).some(key => !allowed.includes(key)))
          throw new AgentError('项目请求包含不支持的字段或混合了多项操作，请分别提交修改。', 400);
        if (Object.hasOwn(input, 'name')) {
          const name = workProjectName(input.name);
          const local = await this.projects.list(runtime.endpoint);
          const snapshot = !local.some(project => project.id === id) ? await this.snapshot() : undefined;
          if (this.runtime().endpoint !== runtime.endpoint || (snapshot && snapshot.endpoint !== runtime.endpoint))
            throw new AgentError('Being 连接已变化，请重新打开事项。', 409);
          if (!(snapshot?.projects || local).some(project => project.id === id))
            throw new AgentError('此项目尚未同步到事项。', 404);
          // Store the display name against the current project ID.
          await this.items.update(runtime.endpoint, data => {
            if (data.removedProjects?.some(project => project.id === id))
              throw new AgentError('此项目尚未同步到事项。', 404);
            data.projectNames = { ...data.projectNames, [id]: name };
          }).catch(error => {
            if (error instanceof AgentError) throw error;
            throw new AgentError('项目名称未保存，请检查客户端数据目录后重试。', 500);
          });
          return Response.json({ id, name }, { headers });
        }
        const rules = input as WorkProjectRules & { directory?: unknown; goalId?: unknown; expectedGoalId?: unknown };
        if (Object.hasOwn(rules, 'directory')) {
          return Response.json(await this.projects.attachDirectory(runtime.endpoint, id, rules.directory), { headers });
        }
        if (Object.hasOwn(rules, 'goalId')) {
          if (typeof rules.goalId !== 'string' || (rules.expectedGoalId !== undefined && typeof rules.expectedGoalId !== 'string'))
            throw new AgentError('请选择有效的所属目标。', 400);
          const goalId = await this.projectGoal(runtime.endpoint, rules.goalId);
          const project = (await (overview ? this.projects.registered(runtime.endpoint) : this.projects.list(runtime.endpoint))).find(row => row.id === id)
            || (!overview && (await this.snapshot()).projects.find(row => row.id === id));
          if (!project) throw new AgentError('此项目尚未同步到事项。', 404);
          const saved = await this.projects.setGoal(runtime.endpoint, project, goalId || '', rules.expectedGoalId);
          return Response.json(overview ? { id: saved.id, goalId: saved.goalId } : saved, { headers });
        }
        if (!Object.keys(input).length) throw new AgentError('请提供要修改的项目规则。', 400);
        const { agents, projects, portalWorkflowCallbacks } = await this.snapshot();
        const project = projects.find(row => row.id === id);
        if (!project) throw new AgentError('此项目尚未同步到事项。', 404);
        const saved = await this.projects.setRules(runtime.endpoint, project, current => {
          const { executor, instruction, handoff, portalCallback } = { executor: '', ...current, ...input } as
            Omit<WorkProjectRules, 'handoff'> & { handoff?: WorkProjectRules['handoff'] | null };
          if (typeof executor !== 'string' || (Object.hasOwn(input, 'executor') && executor && !agents?.some(agent => agent.id === executor)) ||
            (instruction !== undefined && (typeof instruction !== 'string' || instruction.length > 1000)) ||
            (portalCallback !== undefined && typeof portalCallback !== 'boolean') || (portalCallback && !handoff) ||
            (Object.hasOwn(input, 'handoff') && handoff !== null && (!handoff || Object.keys(handoff).some(key => !['executor', 'instruction'].includes(key)) ||
              (handoff.executor !== 'being' && !agents?.some(agent => agent.id === handoff.executor)) ||
              typeof handoff.instruction !== 'string' || !handoff.instruction.trim() || handoff.instruction.length > 1000)))
            throw new AgentError('请选择可用的项目执行器，并填写审核指令。', 400);
          if (((input.portalCallback === true) || (Object.hasOwn(input, 'handoff') && handoff?.executor === 'being')) && !portalWorkflowCallbacks)
            throw new AgentError('当前 Portal 版本不支持编排回执。', 503);
          return { executor, instruction: instruction?.trim() || undefined, handoff: handoff ? { executor: handoff.executor, instruction: handoff.instruction.trim() } : undefined,
            portalCallback: portalCallback || undefined };
        });
        return Response.json(saved, { headers });
      }
      if (url.pathname === '/api/work/imports') {
        if (request.method === 'POST' || request.method === 'PATCH') {
          const input = await request.json();
          const patch = request.method === 'PATCH';
          const selection = await this.imports.save(runtime.endpoint, input, patch).catch(error => { throw new AgentError(error.message, 400); });
          const added: string[] = (patch ? input.add : input)?.projectIds || [];
          const removed = added.length ? (await this.items.read(runtime.endpoint)).removedProjects : undefined;
          if (added.length && removed?.length) {
            const catalog = (await this.bridge?.snapshot(selection.taskIds))?.projects.filter(project => !this.projects.isManagedDirectory(project.directory)) || [];
            const aliases = codexProjectAliases(catalog);
            const selected = new Set(added.map(id => aliases.get(id) || id));
            const restored = new Set(catalog.filter(project => selected.has(project.id)).map(project => workDirectoryKey(project.directory)));
            if (removed.some(project => project.directory && restored.has(workDirectoryKey(project.directory)))) {
              await this.projects.pruneRemoved(runtime.endpoint);
              await this.items.update(runtime.endpoint, data => {
                data.removedProjects = data.removedProjects?.filter(project => !project.directory || !restored.has(workDirectoryKey(project.directory)));
              });
            }
          }
          this.bridge?.invalidate();
          this.onChanged?.(runtime.endpoint);
          return Response.json(selection, { headers });
        }
        if (request.method !== 'GET') return new Response(null, { status: 405, headers });
        const [selection, data] = await Promise.all([this.imports.read(runtime.endpoint), this.items.read(runtime.endpoint)]);
        const managed = managedNativeSessions(data);
        const taskIds = selection.taskIds.filter(id => !managed.has(id));
        const external = await this.bridge?.snapshot(taskIds);
    const projects = external?.projects.filter(project => !this.projects.isManagedDirectory(project.directory))
      .map(project => namedWorkProject(project, data.projectNames)) || [];
        const removedDirs = new Set(data.removedProjects?.filter(row => row.directory).map(row => workDirectoryKey(row.directory)));
        const removedIds = new Set(projects.filter(project => removedDirs.has(workDirectoryKey(project.directory))).map(project => project.id));
        const projectIds = (await this.imports.reconcileProjects(runtime.endpoint, selection, codexProjectAliases(projects))).filter(id => !removedIds.has(id));
        const tasks = external?.tasks.filter(task => !managed.has(task.id) && !this.projects.isManagedDirectory(task.workdir || '')) || [];
        if (overview) return Response.json({ projectIds, taskIds, projects: projects.map(({ id, name, executor }) => ({ id, name, executor })),
          sessions: tasks.map(pluginWorkSession) } satisfies PluginWorkImports, { headers });
        return Response.json({ projectIds, taskIds, projects, tasks, agents: external?.agents.filter(agent => agent.capabilities?.historyImport !== false) || [] }, { headers });
      }
      if (!['GET', 'POST'].includes(request.method)) return new Response(null, { status: 405, headers });
      const resultPath = workResultPath.exec(url.pathname);
      if (resultPath) {
        if (request.method !== 'GET') return new Response(null, { status: 405, headers });
        const data = await this.items.read(runtime.endpoint);
        const result = data.results.find(row => row.id === decodeURIComponent(resultPath[1]));
        if (!result) throw new AgentError('工作结果不存在。', 404);
        if (resultPath[2] !== undefined) {
          const file = result.files?.[Number(resultPath[2])];
          if (!file) throw new AgentError('找不到指定的归档文件。', 404);
          return Response.json({ path: file.path }, { headers });
        }
        if (url.searchParams.get('view') === 'source') {
          const item = data.items.find(row => row.id === result.workItemId);
          return workSourceResponse(item?.chatSource?.sceneId || result.sceneId, item?.chatSource?.seq, headers);
        }
        if (view === 'detail') {
          const meta = workReadDelivery(result);
          const rows = [{ ...meta, field: 'delivery', goal_revision: result.goalRevision }, ...workReadText('summary', 'summary', result.summary),
            ...(result.files || []).map((file, index) => ({ id: `file:${index}`, field: 'file', name: workReadExcerpt(file.name, 180), bytes: file.bytes,
              path: file.path, source: file.source,
              url: `beings://desktop/api/work/results/${encodeURIComponent(result.id)}/files/${index}` }))];
          return Response.json(workReadPage(rows, url.searchParams.get('cursor')), { headers });
        }
        return Response.json(pluginWorkResult(this.resultWithPortalCallback(result, data.items, data.results), data.items), { headers });
      }
      if (url.pathname === '/api/work/results' && request.method === 'GET') {
        const data = await this.items.read(runtime.endpoint);
        if (view === 'summary') {
          const item = url.searchParams.get('item_id');
          const scene = request.headers.get('X-Work-Scene');
          if (item !== null && !data.items.some(row => row.id === item)) throw new AgentError('工作不存在。', 404);
          const rows = data.results.filter(row => row.deliveryVersion !== undefined && (item !== null ? row.workItemId === item : !scene || row.sceneId === scene))
            .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id)).map(workReadDelivery);
          return Response.json(workReadPage(rows, url.searchParams.get('cursor')), { headers });
        }
        const page = this.resultPage(data.results, url.searchParams.get('before'), data.items);
        if (overview) {
          const result: PluginWorkResultPage = { ...page, entries: page.entries.map(row => pluginWorkResult(row, data.items)) };
          return Response.json(result, { headers });
        }
        return Response.json(page, { headers });
      }
      if (url.pathname === '/api/work/results/read' && request.method === 'POST') {
        const { id } = await request.json();
        await this.items.update(runtime.endpoint, data => {
          const result = data.results.find(row => row.id === id);
          if (!result) throw new AgentError('工作结果不存在。', 404);
          result.read = true;
        });
        return Response.json({ id }, { headers });
      }
      if (url.pathname === '/api/subagent/projects') {
        if (request.method === 'GET') {
          const projects = await this.projects.registered(runtime.endpoint);
          if (!overview) return Response.json(projects, { headers });
          const { items } = await this.items.read(runtime.endpoint);
          return Response.json(projects.map(({ id, name, goalId, directory }): PluginWorkProject =>
            ({ id, name, goalId, hasDirectory: !!directory, progress: workProjectProgress(items, id) })), { headers });
        }
        const input = await request.json();
        const goalId = await this.projectGoal(runtime.endpoint, input?.goalId);
        try { return Response.json(await this.projects.add(runtime.endpoint, input, goalId), { status: 201, headers }); }
        catch (error) { if (error instanceof AgentError) throw error; return Response.json({ error: (error as Error).message }, { status: 400, headers }); }
      }
      const [, , , , id, action] = url.pathname.split('/');
      // History reads must not wait for every executor's project/session discovery.
      if (id && request.method === 'GET' && !action) {
        const source = url.searchParams.get('view') === 'source';
        if (id.startsWith('agent_')) {
          const [selection, data] = await Promise.all([this.imports.read(runtime.endpoint), this.items.read(runtime.endpoint)]);
          if (!selection.taskIds.includes(id) && !managedNativeSessions(data).has(id))
            return Response.json({ error: '会话尚未导入。' }, { status: 404, headers });
          if (source) return workSourceResponse(nativeSourceScenes(data).get(id), undefined, headers);
          const [, executor, nativeId] = /^agent_([^_]+)_(.+)$/.exec(id)!;
          const detail = await this.detail({ id, executor, nativeId }, runtime.endpoint, data.results);
          if (view === 'log') return Response.json(workRunLogPage(detail, url.searchParams), { headers });
          if (overview) return pluginWorkHistory(detail, headers);
          const { records: _records, ...conversation } = detail;
          return Response.json(conversation, { headers });
        }
        const internal = await this.readTasks();
        const task = internal.tasks.find(task => task.id === id);
        if (!task) return Response.json({ error: '任务不存在。' }, { status: 404, headers });
        if (source) return workSourceResponse(task.sceneId, undefined, headers);
        const [detail] = await this.readDetails(runtime.endpoint, [id]);
        if (view === 'log') return Response.json(workRunLogPage(detail, url.searchParams), { headers });
        return overview ? pluginWorkHistory(detail, headers) : Response.json(detail, { headers });
      }
      if (!id && request.method === 'GET' && request.headers.get('Cache-Control') === 'no-cache') this.bridge?.invalidate();
      const snapshot = await this.snapshot();
      if (snapshot.endpoint !== runtime.endpoint || this.runtime().endpoint !== runtime.endpoint)
        throw new AgentError('Being 已切换，请重试。', 409);
      let startInput;
      if (!id && request.method === 'GET') return Response.json(overview ? snapshot.tasks.map(pluginWorkSession) : snapshot, { headers });
      if (!id && request.method === 'POST') {
        const input = await request.json();
        if (!input || typeof input.brief !== 'string' || !input.brief.trim() || input.brief.length > 16000 || typeof input.scene_id !== 'string' || !this.sceneIds().includes(input.scene_id) || Object.keys(input).some(key => !['brief', 'workdir', 'scene_id', 'executor', 'modelSelection', 'attachments', 'file_receipts'].includes(key)))
          throw new AgentError('请提供任务说明和当前客户端对话。', 400);
        if (input.workdir !== undefined && (typeof input.workdir !== 'string' || !path.isAbsolute(input.workdir)))
          throw new AgentError('请提供有效的工作目录绝对路径。', 400);
        if (input.executor !== undefined && typeof input.executor !== 'string') throw new AgentError('执行器无效。', 400);
        const modelSelection = workModelSelection(input.modelSelection, input.executor);
        const requested = input.workdir ?? await this.projects.allocateExecutionDirectory(runtime.endpoint);
        const workdir = await this.executionDirectory(runtime.endpoint, requested, snapshot.projects);
        const managed = this.projects.isManagedDirectory(workdir);
        if (this.runtime().endpoint !== runtime.endpoint) throw new AgentError('Being 已切换，请重试。', 409);
        if (input.executor && input.executor !== 'internal') {
          if (input.attachments !== undefined || input.file_receipts !== undefined) return Response.json({ error: '请使用该执行器的原生接口发送附件。' }, { status: 400, headers });
          const submittedAt = Date.now();
          if (this.runtime().endpoint !== runtime.endpoint) throw new AgentError('Being 已切换，请重试。', 409);
          const receipt = await this.bridge!.start(input.executor, workdir, input.brief, modelSelection ?? undefined,
            async nativeId => {
              await launch?.onCreated?.(nativeId);
              await this.items.rememberNative(runtime.endpoint, agentTaskId(input.executor, nativeId));
            }, managed).catch(error => {
            if (error instanceof JsonRpcError) launch?.onRejected?.();
            throw error;
          });
          await this.items.rememberNative(runtime.endpoint, receipt.task_id, { sceneId: input.scene_id, submittedAt, message: input.brief,
            planVersion: launch?.planVersion, goalRevision: launch?.goalRevision, deferCallback: launch?.deferCallback });
          return Response.json(receipt, { status: 201, headers });
        }
        if (!managed) {
          // Explicit submission authorizes the imported directory for the internal runtime.
          const directoryKey = workDirectoryKey(workdir);
          const workspaceOwner = snapshot.items?.find(item => item.workspace && workDirectoryKey(item.workspace.directory) === directoryKey);
          const ownerProject = workspaceOwner ? snapshot.projects.find(row => row.id === workspaceOwner.projectId)
            : snapshot.projects.find(row => row.directory && workDirectoryKey(row.directory) === directoryKey);
          await this.projects.add(runtime.endpoint, { directory: ownerProject?.directory || workdir }, undefined, ownerProject?.id);
        }
        startInput = { ...input, workdir };
      }
      if (id && !snapshot.tasks.some(task => task.id === id)) return Response.json({ error: '任务不存在。' }, { status: 404, headers });
      const task = snapshot.tasks.find(task => task.id === id);
      if (task && request.method === 'GET' && !action) return Response.json(await this.detail(task, runtime.endpoint), { headers });
      if (task && request.method === 'POST' && action === 'messages' && ['unknown', 'queued'].includes(task.status))
        throw new AgentError('请等执行状态明确后再续聊。', 409);
      let questionId: string | undefined;
      if (task && request.method === 'POST' && (action === 'messages' || action === 'retry')) {
        const input = await request.clone().json();
        if (input?.question_id !== undefined) {
          if (action !== 'messages' || typeof input.question_id !== 'string' || !/^[a-f0-9-]{36}$/.test(input.question_id))
            throw new AgentError('请提交有效的阻塞问题 ID。', 400);
          questionId = input.question_id;
        }
        if (['workdir', 'directory', 'cwd'].some(key => Object.hasOwn(input ?? {}, key)))
          throw new AgentError('续聊和重试沿用原工作目录。', 400);
        if (task.workdir && this.projects.isManagedDirectory(task.workdir))
          await this.executionDirectory(runtime.endpoint, task.workdir, snapshot.projects);
        else if (task.workdir) await resolveExecutionDirectory(task.workdir);
      }
      if (task && request.method === 'POST' && action === 'retry') {
        const last = task.executor ? (await this.detail(task, runtime.endpoint)).turns?.at(-1) : undefined;
        const status = last?.task.status ?? task.status;
        if (!this.resultStatus(status) || status === 'done') throw new AgentError('只能重试未成功结束的运行。', 409);
        if (task.executor) {
          if (!last) throw new AgentError('找不到原始运行指令。', 409);
          const message = last.task.userMessage || last.steps.find(step => step.kind === 'started')?.input;
          await this.continueNative(runtime.endpoint, task, task.sceneId || request.headers.get('X-Work-Scene') || '', message || '', request, last.task.id);
          return Response.json({ task_id: task.id }, { status: 201, headers });
        }
      }
      if (task?.executor && request.method === 'POST' && action) {
        if (action === 'cancel') await this.bridge!.cancel(task);
        else {
          const input = await request.json();
          if (input?.attachments !== undefined || input?.file_receipts !== undefined) throw new AgentError('请使用执行器原生附件接口或事项的选文件命令。', 400);
          if (typeof input?.message !== 'string' || !input.message.trim() || input.message.length > 16000) return Response.json({ error: '请提供续聊内容。' }, { status: 400, headers });
          if (action === 'steer') {
            if (task.status !== 'running') throw new AgentError('这次运行已经结束，请改用续聊。', 409);
            await this.bridge!.steer(task, input.message);
          } else {
            await this.continueNative(runtime.endpoint, task, task.sceneId || request.headers.get('X-Work-Scene') || '', input.message, request, undefined, questionId);
          }
        }
        return Response.json({ task_id: id }, { headers });
      }
      if (request.method !== 'POST' || (id && !action)) return new Response(null, { status: 405, headers });
      const input = startInput ?? await request.json();
      delete input.executor;
      delete input.modelSelection;
      delete input.question_id;
      if (questionId !== undefined) delete input.scene_id;
      if (launch?.deferCallback) input.defer_callback = true;
      const continuing = task && (action === 'messages' || action === 'retry')
        ? rootTaskId(task.id, new Map(snapshot.tasks.map(row => [row.id, row]))) : undefined;
      if (!continuing) return await this.portalRequest(runtime, url.pathname, input, request.signal, headers, launch);
      return await this.withContinuation(runtime.endpoint, continuing, async (owner, goal, answers) => {
        const versions = action === 'retry' ? { planVersion: owner?.runPlans?.[task!.id], goalRevision: owner?.runGoals?.[task!.id] }
          : this.continuationVersions(owner, goal, request);
        if (answers && typeof input.message === 'string') input.message = `${answers}\n\n${input.message}`;
        if (action === 'messages' && typeof input.message === 'string' && Buffer.byteLength(input.message) > 16000)
          throw new AgentError('续聊内容过长，请缩短后重试。', 400);
        const response = await this.portalRequest(runtime, url.pathname, input, request.signal, headers);
        if (!response.ok) return response;
        const receipt = await response.clone().json();
        // Portal retry returns a tool result. Continue returns the receipt directly.
        const run = action === 'retry' && Array.isArray(receipt.content)
          ? JSON.parse(receipt.content[0].text) : receipt;
        if (typeof run.task_id !== 'string' || !run.task_id) throw new AgentError('Portal 未返回执行轮次 ID，请查看原任务的运行记录。', 502);
        await this.recordContinuation(runtime.endpoint, continuing, run.task_id, versions);
        return response;
      }, questionId === undefined ? undefined : { id: questionId, taskId: task!.id, sceneId: request.headers.get('X-Work-Scene') });
    } catch (error) {
      if (error instanceof AgentError) return new Response(error.body, { status: error.status, headers: { ...headers, 'Content-Type': error.contentType } });
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
      return Response.json({ error: missing ? '当前 Portal 不支持事项续聊，请更新并重启 Portal。' : '事项请求失败，请检查 Portal 状态后重试。' }, { status: missing ? 503 : 502, headers });
    }
  }
}
