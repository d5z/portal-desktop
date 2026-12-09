import { createHash, randomUUID } from 'node:crypto';
import { constants, copyFile, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import type { SceneTask, SceneTaskSnapshot, SubagentStep, SubagentTaskDetail, WorkProject, WorkSnapshot } from '../../shared/types';
import { pathToFileURL } from 'node:url';
import { localFileReference, type LocalFileRevealResult } from '../../shared/local-file';
import type { PermissionMode } from '../../shared/security';
import type { WorkAgentConnection } from '../../shared/work-executor';
import { normalizeTownDisplay, validTownIdentity } from '../../shared/town-identity';
import { workReviewExecution, workVerdicts, type WorkQuestion, type WorkChatSource, workAttentionItems, workDirectoryKey, workStatusSummary, workDependencyWait, workFailureReason, workDispatchReply, workGoalRevision, workPlanVersionHeader, workPlanVersionToken, workStages, workTaskRequirements, workTitleFromMessage, type WorkBlocker, type WorkGoal, type WorkGoalRevision, type WorkItem, type WorkLaunch, type WorkProjectRules, type WorkRecentArtifact, type WorkResult, type WorkResultPage, type WorkRule, type WorkStage, type WorkWakeupTrigger } from '../../shared/work';
import { workFallbackInstructions, workPlanningInstructions, workReviewerInstructions, workSceneInstructions, workSplitViews, workSplitTarget, type WorkSceneProgress } from '../../shared/work-split';
import { linkedWorktreeCommonDir, prepareTaskWorktree } from './work-worktree';
import { WorkProjects, codexProjectAliases, directoryProject, prepareWorkProjectDirectory } from './work-projects';
import { workExecutors, workPromptImages } from '../../shared/work-executors';
import { checkWorkFiles } from '../../shared/work-attachments';
import { workCommands } from './work-commands';
import { WorkImports } from './work-imports';
import { managedNativeSessions, nativeSourceScenes, WorkItems, linkWorkChatSource, linkWorkSplit, workItemFields, workModelSelection, workPlanVersion, type PendingWorkResult, type WorkData } from './work-items';
import { archiveWorkDeliveries, archiveWorkDelivery, collectPublishedDelivery, compareWorkFiles } from './work-deliveries';
import { AgentBridge, mergeProjects } from '../agent-bridge/registry';
import { AgentError, agentTaskId, type AgentTurn } from '../agent-bridge/types';
import { JsonRpcError } from '../agent-bridge/json-rpc';
import type { PluginWorkAttention, PluginWorkGoal, PluginWorkImports, PluginWorkProject, PluginWorkResult, PluginWorkResultPage, PluginWorkSession, PluginWorkTask, PluginWorkTaskDetail } from '../../../plugins/sdk';
import { pluginWorkAccessHeader } from '../../shared/plugins';
import { workCompletion } from '../../shared/work';
import { workResultTitle, workTaskList, workThreads } from '../../shared/work-view';
import { canReadWorkScene, workReadDelivery, workReadExcerpt, workReadLog, workReadPage, workReadTask, workReadText } from './work-reads';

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
  return { id, title, stage, workspace: item.workspace, isolated: item.isolated, stop_on_error: item.stop_on_error, parentId: parentId || undefined, acceptedDeliveryVersion, work_url: `beings://work/${id}`,
    executor: item.executor || item.wakeup?.executor || rules?.executor || undefined,
    reviewer: item.handoff?.executor || (!item.projectHandoffDisabled ? rules?.handoff?.executor : undefined),
    wakeup: wakeup && { kind: wakeup.kind, status: wakeup.status, executor: wakeup.executor,
      ...(wakeup.kind === 'task_done' ? { itemId: wakeup.itemId } : wakeup.kind === 'at' ? { at: wakeup.at } : {}) },
  };
}

function workItemInScene(item: WorkItem, scene: string | null | undefined, results: WorkResult[]): WorkItem {
  if (scene == null) return item;
  return { ...item, chatSource: item.chatSource?.sceneId === scene ? item.chatSource : undefined,
    dispatch: canReadWorkScene(scene, item.dispatch?.sceneId) ? item.dispatch : undefined,
    executions: item.executions?.map(run => !(run.files?.length || run.reviews?.length) ||
      canReadWorkScene(scene, results.find(result => result.id === run.resultId)?.sceneId)
      ? run : { ...run, files: undefined, reviews: undefined }),
    launches: item.launches?.map(launch => launch.sceneId === scene ? launch
      : { id: launch.id, sceneId: launch.sceneId, taskId: launch.taskId, status: launch.status }),
  };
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
  const workflowReview = item.handoff?.runId === result.taskId || item.workflow?.reviewTaskId === result.taskId;
  if (result.status === 'done' && !workflowReview) {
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

function rootTaskId(taskId: string, tasks: Map<string, SceneTask>) {
  let task = tasks.get(taskId);
  while (task?.parentTaskId && tasks.has(task.parentTaskId)) task = tasks.get(task.parentTaskId);
  return task?.id || taskId;
}

function windowRecoveryRuns(tasks: SceneTask[]) {
  const byId = new Map(tasks.map(task => [task.id, task]));
  const newest = new Map<string, SceneTask>();
  for (const task of tasks) {
    const root = rootTaskId(task.id, byId);
    if (task.createdAt >= (newest.get(root)?.createdAt ?? -Infinity)) newest.set(root, task);
  }
  return { byId, newest };
}

function windowRecoveryFor(item: WorkItem, scene: string | null, runs: ReturnType<typeof windowRecoveryRuns>) {
  if (!scene || item.stage === 'done' || item.stage === 'cancelled' ||
      ['starting', 'unconfirmed'].includes(item.launches?.at(-1)?.status || '') ||
      (item.dispatch && !item.dispatch.error && item.dispatch.expiresAt > Date.now())) return;
  const current = item.activeRun?.taskId || item.runIds.at(-1);
  if (!current || !runs.byId.has(current)) return;
  const root = rootTaskId(current, runs.byId);
  const task = runs.newest.get(root);
  if (root !== item.runIds.at(-1) || (current !== root && current !== task?.id)) return;
  if (task?.status === 'failed' && task.sceneId === scene && task.windowRecovery === 'resume') return task.id;
}

const workSessionPath = /^\/api\/work\/sessions\/((?:sub_|agent_)[a-zA-Z0-9_-]{1,160})$/;
const workGoalPath = /^\/api\/work\/goals(?:\/(goal_[0-9a-f-]{36}))?$/;
const workProjectPath = /^\/api\/subagent\/projects(?:\/[a-zA-Z0-9_-]{1,160})?$/;
const workAgentPath = /^\/api\/work\/agents(?:\/([a-z][a-z0-9-]*)(\/connect)?)?$/;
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
  const { id, taskId, workItemId, summary, executor, status, at, read, deliveryVersion, planVersion } = row;
  return { id, taskId, workItemId, title: workResultTitle(row, items), summary, executor, status, at, read: !!read, deliveryVersion, planVersion,
    hasSource: !!row.sceneId, files: row.files?.map(({ name, bytes }, id) => ({ id, name, bytes })) };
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
type RunSelection = { stop_on_error?: boolean; ui_target?: WorkLaunch['ui_target']; dispatchId?: string; requestId?: string; executor?: string; instruction?: string; fallbackExecutor?: string; replaces?: string };

/** Work reads the existing ledger; writes go to the selected Portal's bounded HTTP API. */
export class WorkNetwork {
  bridge?: AgentBridge;
  resolveChatSource?: (endpoint: string, sceneId: string, reference: string, signal: AbortSignal) => Promise<WorkChatSource | undefined>;
  onChanged?: (endpoint: string) => void;
  onBlockersChanged?: (endpoint: string, newRequest: boolean) => void;
  readTasks!: () => Promise<SceneTaskSnapshot>;
  readDetails!: (endpoint: string, ids: string[]) => Promise<SubagentTaskDetail[]>;
  contactDirectory!: (signal: AbortSignal) => Promise<Response>;
  openCodexThread!: (id: string) => Promise<void>;
  revealFile!: (file: string) => Promise<LocalFileRevealResult>;
  chooseFiles!: (mode: 'file' | 'image', title: string) => Promise<File[]>;
  permissionMode: () => PermissionMode = () => 'supervised';
  confirmCommand!: (title: string, detail: string, signal: AbortSignal, livePermissionMode: boolean) => Promise<boolean>;
  chooseProject!: () => Promise<string | null>;
  workspace: () => string | undefined = () => undefined;
  sceneIds: () => string[] = () => [];
  private projects: WorkProjects;
  private imports: WorkImports;
  private items: WorkItems;
  private answeringBlockers = new Set<string>();
  private startingItems = new Map<string, string | undefined>();
  private collecting?: Promise<void>;
  private processingResults?: Promise<void>;
  private contexts = new Map<string, { endpoint: string; sceneId?: string; taskId: string; text: string; expires: number }>();
  private contextPage(snapshot: string, offset: number, endpoint: string, sceneId?: string) {
    const saved = this.contexts.get(snapshot);
    if (!saved || saved.endpoint !== endpoint || saved.sceneId !== sceneId || saved.expires < Date.now()) throw new Error('上下文快照已过期，请重新读取任务。');
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= saved.text.length) throw new Error('上下文页码无效。');
    const content = saved.text.slice(offset, offset + 12000);
    const nextOffset = offset + content.length;
    return JSON.stringify({ task_id: saved.taskId, snapshot, format: 'json', offset, totalCharacters: saved.text.length, content, next: nextOffset < saved.text.length ? `@work context ${JSON.stringify({ snapshot, offset: nextOffset })}` : null, note: '按 offset 顺序拼接 content 得到完整 JSON；继续读取 next，直到 next 为 null。快照保留 10 分钟。' });
  }
  private resultPage(results: WorkResult[], before?: string | null): WorkResultPage {
    const ordered = [...results].sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
    const offset = before ? ordered.findIndex(row => row.id === before) + 1 : 0;
    const entries = ordered.slice(offset, offset + 50);
    return { entries, next: offset + entries.length < ordered.length ? entries.at(-1)!.id : '',
      unread: results.filter(row => !row.read).length };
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
      executor: launch?.recovery?.executor, fallback_executor: switching ? launch?.fallback?.executor : undefined };
  }
  private rerunState(item: WorkItem, data: WorkData, tasks: SceneTask[]) {
    const taskId = item.activeRun?.taskId || item.runIds.at(-1);
    const activeRoots = this.activeRunRoots(tasks);
    const live = tasks.find(task => task.id === taskId);
    const pending = data.pending.some(row => row.taskId === taskId || item.runIds.includes(row.taskId));
    const submitted = item.activeRun?.submittedAt ?? 0;
    const receipt = item.executions?.filter(row => row.taskId === taskId && row.at >= submitted).at(-1)
      ?? data.results.filter(row => row.taskId === taskId && row.at >= submitted).at(-1);
    const status = live?.status === 'running' || live?.status === 'queued' ? live.status
      : pending ? 'unknown' : receipt?.status ?? live?.status ?? 'unknown';
    const ended = status !== 'running' && status !== 'queued' && status !== 'unknown';
    return { latest_run: taskId ? { task_id: taskId, status, ended } : null,
      can_rerun: !!taskId && ended && !pending && !this.awaitingResult(item, data)
        && !item.runIds.some(id => activeRoots.has(id)) };
  }
  private async itemStatus(endpoint: string, item: WorkItem, sceneId?: string, lookup?: string) {
    await this.recoverLaunch(endpoint, item, lookup);
    const snapshot = await this.snapshot();
    const data = await this.items.read(endpoint);
    const current = data.items.find(row => row.id === item.id);
    if (!current || snapshot.endpoint !== endpoint || this.runtime().endpoint !== endpoint) throw new AgentError('事项或连接已变化，请重新查询。', 409);
    const state = this.rerunState(current, data, snapshot.tasks);
    const latest = current.launches?.at(-1);
    const launch = this.launchStatus(endpoint, current, lookup);
    return { ...launch, error: canReadWorkScene(sceneId, current.launches?.find(row => row.id === launch.request_id)?.sceneId) ? launch.error : undefined, ...state,
      can_rerun: state.can_rerun && !this.startingItems.has(endpoint + ':' + item.id)
        && latest?.status !== 'starting' && latest?.status !== 'unconfirmed'
        && !(current.dispatch && !current.dispatch.error && current.dispatch.expiresAt > Date.now()) };
  }
  constructor(private shellURL: () => string, private runtime: () => { directory: string; pid?: number; endpoint: string }, private fetcher: typeof fetch = fetch, private projectDirectory = path.join(runtime().directory, 'work-projects')) {
    this.imports = new WorkImports(path.join(projectDirectory, 'imports'), async () => codexProjectAliases((await this.bridge?.snapshot())?.projects || []));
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
  saveSplit(...args: Parameters<WorkItems['saveSplit']>) { return this.items.saveSplit(...args); }
  matches(pathname: string) { return pathname === '/api/work/attention' || pathname === '/api/work/progress' || pathname === '/api/work/blockers' || pathname === '/api/work/imports' || workAgentPath.test(pathname) || workSessionPath.test(pathname) || workGoalPath.test(pathname) || workProjectPath.test(pathname) || workResultPath.test(pathname) || /^\/api\/work\/(?:items(?:\/(?:batch|order)|\/work_[0-9a-f-]+(?:\/(?:dispatch|runs|results|notes|artifacts|automation|assignee|acceptance|criteria|questions|file-diff|file-copy))?)?|results(?:\/read)?)$/.test(pathname) || /^\/api\/subagent\/tasks(?:\/(?:sub_|agent_)[a-zA-Z0-9_-]{1,160}(?:\/(?:messages|cancel|steer|retry))?)?$/.test(pathname); }
  async snapshot(scene?: string | null): Promise<WorkSnapshot> {
    const snapshot = await this.readTasks();
    const [selection, data] = await Promise.all([this.imports.read(snapshot.endpoint), this.items.read(snapshot.endpoint)]);
    const taskIds = managedNativeSessions(data);
    const importedTaskIds = selection.taskIds.filter(id => !taskIds.has(id));
    for (const id of importedTaskIds) taskIds.add(id);
    const external = await this.bridge?.snapshot([...taskIds]);
    const imported = external?.projects || [];
    const aliases = codexProjectAliases(imported);
    const selectedProjects = new Set(await this.imports.reconcileProjects(snapshot.endpoint, selection, aliases));
    const projectIds = new Set(selectedProjects);
    const tasks = external?.tasks.filter(task => taskIds.has(task.id)) || [];
    for (const task of tasks) if (task.projectId) projectIds.add(task.projectId);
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
    const savedItems = data.items.some(item => itemAliases.has(item.projectId))
      ? await this.items.update(snapshot.endpoint, state => {
        for (const item of state.items) {
          const id = itemAliases.get(item.projectId);
          if (id && !state.removedProjects?.some(project => project.id === id)) item.projectId = id;
        }
        return state.items;
      }) : data.items;
    const associated = nativeSourceScenes(data);
    const items = savedItems.map(item => {
      const launch = item.launches?.at(-1);
      return launch?.status === 'starting' && this.startingItems.get(snapshot.endpoint + ':' + item.id) !== launch.id
        ? { ...item, launches: [...item.launches!.slice(0, -1), { ...launch, status: 'unconfirmed' as const }] } : item;
    });
    const internalReady = !!snapshot.subagentReady;
    const runtime = this.runtime();
    const workCapability = snapshot.endpoint === runtime.endpoint ? await this.portalCapability(runtime).catch(() => undefined) : undefined;
    const recentArtifacts = new Map<string, WorkRecentArtifact>();
    const visibleResults = scene != null ? data.results.filter(result => canReadWorkScene(scene, result.sceneId)) : data.results;
    const deliveries = visibleResults.filter(result => result.files?.length).sort((a, b) => b.at - a.at || a.id.localeCompare(b.id));
    for (const result of deliveries) {
      for (const file of result.files || []) {
        // Keep the recent list for finished deliverables. The run still holds every archived file.
        if (!/\.(?:html?|md|markdown|txt|rtf|pdf|docx?|odt|pptx?|odp|xlsx?|ods|csv|tsv|png|jpe?g|gif|webp|avif|svg|mp4|mov|webm|mp3|wav|m4a)$/i.test(file.name) || recentArtifacts.has(file.path)) continue;
        recentArtifacts.set(file.path, { file: { path: file.path, name: file.name }, resultId: result.id, taskId: result.taskId,
          title: result.title.split('\n', 1)[0], at: result.at, deliveryVersion: result.deliveryVersion });
        if (recentArtifacts.size === 50) break;
      }
      if (recentArtifacts.size === 50) break;
    }
    const goalProjectIds = new Set(projects.filter(project => project.goalId).map(project => project.id));
    const deliveredGoalTasks = items.filter(item => (item.stage === 'done' || item.stage === 'review') && goalProjectIds.has(item.projectId));
    const goalTaskDeliveries: NonNullable<WorkSnapshot['goalTaskDeliveries']> = {};
    if (deliveredGoalTasks.length) {
      const runs = new Map([...snapshot.tasks, ...tasks].map(task => [task.id, task]));
      const owners = new Map(deliveredGoalTasks.flatMap(item => item.runIds.map(id => [id, item.id] as const)));
      const resultsById = new Map<string, WorkResult>();
      const latestByItem = new Map<string, WorkResult>();
      for (const result of visibleResults) {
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
        if (scene != null && !result) continue;
        const summary = result?.summary.trim() || '';
        const archived = result?.files || execution?.files || [];
        const files = archived.map(({ path, name }) => ({ path, name }));
        const artifacts = item.artifacts.filter(value => !archived.some(file => file.source === value || file.path === value));
        const planVersion = execution?.planVersion ?? result?.planVersion;
        const criteria = item.planHistory?.find(plan => plan.version === planVersion)?.acceptanceCriteria || [];
        const accepted = !!(acceptedResultId || acceptedVersion);
        const acceptance = accepted || criteria.length ? {
          accepted, deliveryVersion: acceptedVersion ?? execution?.deliveryVersion ?? result?.deliveryVersion,
          checks: criteria.map((criterion, index) => ({ criterion, review: execution?.reviews?.find(row => row.index === index) })),
        } : undefined;
        if (summary || files.length || artifacts.length || acceptance) {
          goalTaskDeliveries[item.id] = { summary, files, artifacts, acceptance };
        }
      }
    }
    return { ...snapshot, items: scene != null ? items.map(item => workItemInScene(item, scene, data.results)) : items, splits: workSplitViews(data.splits?.filter(row => row.targetIds.length && (canReadWorkScene(scene, row.sceneId))), savedItems, data.goals), recentArtifacts: [...recentArtifacts.values()], goals: data.goals || [], removedItemRunIds: data.removedItemRunIds, hiddenProjectSessionIds: data.hiddenProjectSessionIds, results: this.resultPage(visibleResults), goalTaskDeliveries,
      importedTaskIds,
      portalWorkflowCallbacks: workCapability?.workflowCallbacks === true,
      agents: [{ id: 'internal', name: '内置 Subagent', available: internalReady, canExecute: internalReady,
        ...(internalReady ? { capabilities: { steer: workCapability?.steerAttachments !== false, ...(workCapability?.images === true ? { attachments: 'image' as const, steerAttachments: workCapability.steerAttachments === true } : {}) } } : {}) }, ...(external?.agents || [])], projects,
      tasks: [...snapshot.tasks, ...tasks].map(task => ({ ...task, sceneId: task.sceneId || associated.get(task.id) || '',
        projectId: (task.projectId && resolvedProjectIds.get(task.projectId)) ||
          (task.workdir ? directoryProject(projects, task.workdir)?.id : undefined) })).filter(task => canReadWorkScene(scene, task.sceneId)) };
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
    const worker = item?.executions?.filter(run => run.deliveryVersion).at(-1);
    if (result?.status === 'done' && item?.handoff?.runId === result.taskId && worker &&
        worker.planVersion === (item.planHistory?.at(-1)?.version || 1)) {
      const project = (await this.projects.list(endpoint)).find(row => row.id === item.projectId);
      const goal = data.goals?.find(row => row.id === project?.goalId);
      if (worker.goalRevision?.goalId === project?.goalId && worker.goalRevision?.version === goal?.version) {
        const verdict = result.summary.trim().split('\n').at(-1)?.trim();
        if (verdict === 'WORK_REVIEW_PASS ' + worker.resultId && !worker.reviews?.some(check => check.verdict !== 'pass')) stage = 'done';
        if (verdict === 'WORK_REVIEW_REVISE ' + worker.resultId) stage = 'blocked';
      }
    }
    if (item) {
      if (stage === 'review' && result && item.handoff?.status === 'started' && item.handoff.executor !== 'being' && item.handoff.runId !== result.taskId) {
        item.handoff.status = 'armed';
        delete item.handoff.runId;
      }
      setWorkStage(item, stage, stage === 'done' ? worker : undefined);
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
    const availabilityChanges = data.pending.flatMap(pending => {
      const agent = external?.agents.find(row => pending.taskId.startsWith(`agent_${row.id}_`));
      if (!agent || Boolean(pending.offlineNotified) === !agent.available) return [];
      return [{ pending, agent }];
    });
    const results: WorkResult[] = [];
    const known = new Set(data.results.map(row => row.id));
    const uncollected = internal.tasks.filter(task => task.endedAt && task.endedAt >= data.since && !known.has(task.id));
    const completed = uncollected.filter(task => task.status === 'done').slice(0, 200);
    const details = completed.length ? await this.readDetails(endpoint, completed.map(task => task.id)).catch(() => []) : [];
    const byTask = new Map(details.map(detail => [detail.taskId, detail]));
    for (const task of uncollected) {
      const detail = byTask.get(task.id);
      if (!this.resultStatus(task.status) || (task.status === 'done' && !detail)) continue;
      const summary = task.error || detail?.steps.filter(step => step.kind === 'message').at(-1)?.output || '';
      results.push({ id: task.id, taskId: task.id, sceneId: task.sceneId, executor: 'internal', status: task.status, title: task.brief || '内置 Subagent', summary, at: task.endedAt!,
        executorFailure: task.status === 'failed' && executorFailure.test(task.error || '') ? true : undefined });
    }
    const finished = new Set<string>();
    const nativeSubmissions = new Map<string, number>();
    for (const pending of data.pending) {
      const task = visibleNative.find(row => row.id === pending.taskId);
      // The running turn may be newer than the receipt we need to collect.
      if (!task || (!this.resultStatus(task.status) && (!pending.expectedTurn || task.activeTurnId === pending.expectedTurn))) continue;
      const detail = await this.detail(task, endpoint).catch(() => undefined);
      const turn = detail?.turns?.slice().reverse().find(({ task: run, steps }) => pending.expectedTurn
        ? run.id === pending.expectedTurn
        : steps.some(step => step.kind === 'started' && (pending.requestId
          ? step.requestId === pending.requestId
          : step.at >= pending.submittedAt - 1000 && step.input === pending.message)));
      if (!turn || !this.resultStatus(turn.task.status)) continue;
      finished.add(pending.taskId + ':' + pending.submittedAt);
      if (known.has(turn.task.id)) continue;
      known.add(turn.task.id);
      nativeSubmissions.set(turn.task.id, pending.submittedAt);
      results.push({ id: turn.task.id, taskId: task.id, sceneId: pending.sceneId, executor: task.executor!, planVersion: pending.planVersion, goalRevision: pending.goalRevision, deferCallback: pending.deferCallback,
        status: turn.task.status, title: task.brief || task.executor!, at: turn.task.endedAt || Date.now(),
        summary: turn.task.error || turn.steps.filter(step => step.kind === 'message').at(-1)?.output || '',
        executorFailure: turn.task.status === 'failed' && executorFailure.test(turn.task.error || '') ? true : undefined });
    }
    const runs = new Map([...internal.tasks, ...visibleNative].map(task => [task.id, task]));
    // Existing Work receipts can still contain the generic reason from an older client.
    const revisedErrors = data.results.flatMap(old => {
      const reason = runs.get(old.taskId)?.error;
      return old.executor === 'internal' && old.status === 'failed' && reason && reason !== old.summary ? [{ old, reason }] : [];
    });
    const pendingArchives = new Map<string, Omit<WorkBlocker, 'id'>>();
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
        const directory = item?.workspace?.directory || projects.find(row => row.id === item?.projectId)?.directory || runs.get(result.taskId)?.workdir;
        if (!item || !directory || item.workflow?.reviewTaskId === result.taskId || item.handoff?.runId === result.taskId) return;
        const receipt = byTask.get(result.taskId)?.steps.filter(step =>
          step.kind === 'tool-result' && step.name === 'portal_archive_deliverables' && !step.failed).at(-1);
        const store = path.join(this.projectDirectory, 'deliveries');
        if (receipt) {
          try {
            result.files = await collectPublishedDelivery(store, runs.get(result.taskId)?.workdir || directory, result.taskId, receipt.output || '');
          } catch (error) {
            pendingArchives.set(result.id, { itemId: item.id, taskId: result.taskId, sceneId: result.sceneId, executor: result.executor,
              title: item.title, reason: '交付文件待收集。' + (error instanceof Error ? error.message : String(error)), checkOnly: true, collectionPending: true });
          }
          return;
        }
        const files = await archiveWorkDeliveries(store, directory, result.summary);
        if (files.length) result.files = files;
      }));
    }
    const ready = results.filter(result => !pendingArchives.has(result.id));
    const archiveChanges = [...pendingArchives.values()].filter(pending =>
      !data.blockers?.some(row => row.taskId === pending.taskId && row.reason === pending.reason));
    if (ready.length || archiveChanges.length || finished.size || availabilityChanges.length || revisedErrors.length) await this.items.update(endpoint, async current => {
      for (const { old, reason } of revisedErrors) {
        const result = current.results.find(row => row.id === old.id && row.summary === old.summary);
        if (result) result.summary = reason;
        const blocker = current.blockers?.find(row => row.taskId === old.taskId && row.reason === old.summary);
        if (blocker) blocker.reason = reason;
      }
      for (const { pending, agent } of availabilityChanges) {
        const saved = current.pending.find(row => row.taskId === pending.taskId && row.submittedAt === pending.submittedAt);
        if (!saved) continue;
        saved.offlineNotified = !agent.available;
        if (agent.available) {
          current.blockers = current.blockers?.filter(row => !row.checkOnly || row.taskId !== saved.taskId);
        } else {
          const owner = current.items.find(item => item.runIds.includes(saved.taskId));
          queueBlocker(current, { title: owner?.title || workTitleFromMessage(saved.message) || '执行会话', taskId: saved.taskId, itemId: owner?.id,
            executor: agent.id, sceneId: saved.sceneId, reason: agent.message || '执行器已离线，暂时无法确认本轮结果。', checkOnly: true });
        }
      }
      const recorded = new Set(current.results.map(row => row.id));
      for (const pending of archiveChanges) {
        if (!recorded.has(pending.taskId!)) queueBlocker(current, pending);
      }
      for (const result of ready) {
        if (recorded.has(result.id)) continue;
        if (current.blockers?.some(row => row.checkOnly && row.taskId === result.taskId))
          current.blockers = current.blockers.filter(row => !(row.checkOnly && row.taskId === result.taskId));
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
      for (const item of current.items) {
        if (item.stage !== 'in_progress') continue;
        const root = item.runIds.at(-1);
        const active = item.activeRun;
        const outcome = ready.filter(result => active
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
      const requestId = 'fallback-' + createHash('sha256').update(launch.id).digest('hex').slice(0, 32);
      // A changed item may have started or been cancelled since this snapshot.
      await this.startItem(endpoint, item.id, launch.sceneId, AbortSignal.timeout(30_000), {}, undefined, {
        requestId, executor: launch.fallback.executor, instruction: launch.fallback.instruction, replaces: launch.id,
      }).catch(error => { if (!(error instanceof AgentError)) throw error; });
    }
    await this.dispatchRules(endpoint);
    if (!runtime.pid) return;
    const { items, results } = await this.items.read(endpoint);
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
        title, summary, status: review?.status || (reviewError ? 'failed' as const : worker.status) }, reviewTaskId: review?.taskId }];
    }).slice(0, 10);
    // The receipt acknowledges delivery to Being. Only the version-checked Work update accepts the task.
    const beingReviews = items.flatMap(item => {
      const rule = item.handoff;
      if (rule?.executor !== 'being' || !['armed', 'started'].includes(rule.status)) return [];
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
        `通过后登记产物，用 @work accept 提交 item_id、resultId:"${worker.id}" 和核对时的 expectedVersion。读回任务，再检查所属目标的其他任务和整体验收条件，条件齐全时完成目标。`,
        '不通过时记录逐项缺陷并退回；遇到必须由人确认的要求则保留待审核，说明需要决定的事项。用 @work note {item_id,value} 记下证据及结论；用 @work artifact {item_id,value} 登记已核验的项目文件。',
      ].join('\n');
      return [{ reviewRuleId: rule.id, itemId: item.id, result: { ...worker, sceneId: rule.sceneId, title: item.title, summary,
        id: worker.executor === 'internal' ? worker.taskId + ':workflow' : worker.id + ':being-review' },
        reviewTaskId: undefined, workerResultId: worker.id }];
    }).slice(0, 10);
    const events: { result: WorkResult; itemId?: string; reviewTaskId?: string; reviewRuleId?: string; workerResultId?: string }[] = [
      ...scheduled.map(result => ({ result, itemId: undefined, reviewTaskId: undefined })),
      ...callbacks,
      ...beingReviews,
    ];
    const deliveries = await Promise.all(events.map(async ({ result, itemId, reviewTaskId, reviewRuleId, workerResultId }) => {
      const payload = { task_id: result.taskId, event_id: result.id, scene_id: result.sceneId, executor: result.executor,
        title: result.title.slice(0, 200), status: result.status, summary: itemId ? result.summary : result.summary.slice(-2000),
        ...(itemId && (!reviewRuleId || result.executor === 'internal') ? { workflow: { work_id: itemId, review_task_id: reviewTaskId } } : {}) };
      const response = await this.portalRequest(runtime, '/api/subagent/results', payload, AbortSignal.timeout(30_000), {}).catch(() => undefined);
      const status = response?.status;
      const retry = status === undefined || status >= 500 || status === 408 || status === 409 || status === 429;
      const error = status ? `回执送达失败（HTTP ${status}）` : '无法连接 Portal 回执接口';
      return { itemId, reviewRuleId, workerResultId, id: result.id, delivered: !!response?.ok, delivery: response?.ok ? undefined : { error, retryAt: retry ? Date.now() + 30_000 : undefined } };
    }));
    if (deliveries.length) await this.items.update(endpoint, current => {
      for (const { itemId, reviewRuleId, workerResultId, id, ...delivery } of deliveries) {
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
          if (flow) flow.callback = { delivered: delivery.delivered, ...delivery.delivery };
        } else Object.assign(current.results.find(row => row.id === id)!, delivery);
      }
    });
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
      if (!pending && planVersion) (item.runPlans ??= {})[taskId] = planVersion;
      if (!pending && goalRevision) (item.runGoals ??= {})[taskId] = goalRevision;
      item.activeRun = { taskId, submittedAt: pending?.submittedAt };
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

  private checkClose(endpoint: string, item: WorkItem, stage: WorkStage, data: WorkData, accepting = false) {
    if ((stage !== 'done' && stage !== 'cancelled') || item.stage === stage) return;
    if (stage === 'done') {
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

  private async requireCollectedRun(endpoint: string, root: string) {
    const data = await this.items.read(endpoint);
    const owner = data.items.find(item => item.runIds.includes(root));
    const activeTask = owner?.activeRun?.taskId;
    if (owner && (owner.goal || owner.specification || owner.acceptanceCriteria?.length ||
        (activeTask && (owner.runGoals?.[activeTask] || data.pending.some(row => row.taskId === activeTask && row.goalRevision)))) && this.awaitingResult(owner, data))
      throw new AgentError('请等待上一轮结束并收集交付，再开始下一轮。', 409);
    return owner;
  }

  private async withContinuation<T>(endpoint: string, root: string, submit: (owner?: WorkItem, goal?: WorkGoal) => Promise<T>) {
    const owner = await this.requireCollectedRun(endpoint, root);
    if (!owner) return submit();
    if (owner.workflow && !owner.workflow.callback) throw new AgentError('任务正在编排中，请等执行和审核结束后续聊。', 409);
    const key = endpoint + ':' + owner.id;
    if (this.startingItems.has(key)) throw new AgentError('工作正在启动，请稍后续聊。', 409);
    this.startingItems.set(key, undefined);
    try {
      const [projects, data] = await Promise.all([this.projects.list(endpoint), this.items.read(endpoint)]);
      const project = projects.find(row => row.id === owner.projectId);
      return await submit(owner, data.goals?.find(goal => goal.id === project?.goalId));
    }
    finally { this.startingItems.delete(key); }
  }

  private continuationVersions(owner: WorkItem | undefined, goal: WorkGoal | undefined, request: Request): RunVersions {
    const selected = request.headers.get(workPlanVersionHeader);
    const planVersion = owner ? owner.planHistory?.at(-1)?.version || 1 : undefined;
    if (selected !== null && (!planVersion || selected !== workPlanVersionToken(planVersion, goal))) throw new AgentError('目标或任务要求已更新，请同步后重试。', 409);
    return { planVersion, goalRevision: workGoalRevision(goal) };
  }

  private async continueNative(endpoint: string, task: SceneTask, sceneId: string, message: string, request: Request, retryTurnId?: string) {
    await this.withContinuation(endpoint, task.id, async (owner, goal) => {
      const versions = retryTurnId ? owner?.executions?.filter(run => run.taskId === task.id).at(-1) || {} : this.continuationVersions(owner, goal, request);
      if (!retryTurnId && Buffer.byteLength(message) > 16000) throw new AgentError('续聊内容过长，请缩短后重试。', 400);
      const submittedAt = Date.now();
      const turn: AgentTurn | void = await this.bridge!.send(task, message, retryTurnId);
      const pending = {
        taskId: task.id, sceneId, message, submittedAt,
        ...(turn && ('turnId' in turn ? { expectedTurn: task.id + ':' + turn.turnId } : { requestId: turn.requestId })),
      };
      await this.recordContinuation(endpoint, task.id, task.id, versions, pending);
    });
  }

  private async saveAutomation(endpoint: string, item: WorkItem, input: unknown, headers: Record<string, string>, overview: boolean, scene: string | null, results: WorkResult[]) {
    const body = input as { scene_id?: unknown; handoff?: unknown; wakeup?: unknown } | null;
    const sceneId = body?.scene_id;
    if (typeof sceneId !== 'string' || !this.sceneIds().includes(sceneId)) throw new AgentError('请选择当前客户端对话。', 400);
    if (!body || (!Object.hasOwn(body, 'handoff') && !Object.hasOwn(body, 'wakeup')))
      throw new AgentError('请指定要配置的交接或唤醒。', 400);
    const snapshot = await this.snapshot();
    const projectId = snapshot.items?.find(row => row.id === item.id)?.projectId;
    const validate = (raw: unknown, review = false) => {
      const rule = raw as { executor?: unknown; instruction?: unknown };
      const being = review && rule?.executor === 'being';
      if (being && !snapshot.portalWorkflowCallbacks) throw new AgentError('当前 Portal 版本不支持 Being 自动审核。', 503);
      if (!rule || typeof rule.executor !== 'string' || (!being && !snapshot.agents?.some(agent => agent.id === rule.executor)) ||
        typeof rule.instruction !== 'string' || !rule.instruction.trim() || rule.instruction.length > 1000)
        throw new AgentError('请选择执行器并填写本轮指令。', 400);
      return { id: randomUUID(), executor: rule.executor, instruction: rule.instruction.trim(), sceneId, status: 'armed' } satisfies WorkRule;
    };
    const handoff = body.handoff == null ? body.handoff : { ...validate(body.handoff, true), kind: 'review' as const };
    let wakeup: WorkItem['wakeup'];
    if (body.wakeup != null) {
      const trigger = body.wakeup as Partial<WorkWakeupTrigger> & { enabled?: boolean };
      if (trigger.enabled !== undefined && typeof trigger.enabled !== 'boolean') throw new AgentError('请选择是否启用自动唤醒。', 400);
      const rule = validate(body.wakeup);
      if (trigger.kind === 'at' && typeof trigger.at === 'number' && Number.isFinite(trigger.at) && trigger.at > Date.now()) {
        wakeup = { ...rule, kind: 'at', at: trigger.at };
      } else if (trigger.kind === 'children_done') {
        wakeup = { ...rule, kind: 'children_done' };
      } else if (trigger.kind === 'task_done' && typeof trigger.itemId === 'string' && trigger.itemId !== item.id &&
        snapshot.items?.some(row => row.id === trigger.itemId && row.projectId === projectId)) {
        wakeup = { ...rule, kind: 'task_done', itemId: trigger.itemId };
      } else throw new AgentError('请选择未来时间、同项目的其他任务或全部子任务。', 400);
      if (trigger.enabled === false) wakeup.status = 'paused';
    }
    const saved = await this.items.update(endpoint, state => {
      const current = state.items.find(row => row.id === item.id)!;
      if (this.startingItems.has(endpoint + ':' + item.id)) throw new AgentError('任务正在启动，请稍后修改自动规则。', 409);
      if ((handoff || wakeup) && !snapshot.projects.some(project => project.id === current.projectId))
        throw new AgentError('请先选择任务项目。', 400);
      if (Object.hasOwn(body, 'handoff')) {
        if (current.workflow && !current.workflow.callback)
          throw new AgentError('编排中的审核规则将在本次回执后解锁。', 409);
        if (current.handoff?.runId && current.handoff.runId === current.activeRun?.taskId && this.awaitingResult(current, state))
          throw new AgentError('请等待本轮审核结束后再修改审核规则。', 409);
        current.handoff = handoff || undefined;
        current.projectHandoffDisabled = !handoff;
      }
      if (Object.hasOwn(body, 'wakeup')) current.wakeup = wakeup;
      current.updatedAt = Date.now();
      return current;
    });
    return Response.json(overview ? { id: saved.id } : workItemInScene(saved, scene, results), { headers });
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
      return (launch?.recovery?.workflowReview || launch?.recovery?.workflowHandoff) &&
        (launch.status === 'starting' || launch.status === 'unconfirmed') && !this.startingItems.has(endpoint + ':' + item.id);
    });
    for (const item of recovering) await this.recoverLaunch(endpoint, item);
    if (recovering.length) state = await this.items.read(endpoint);
    const waiting = new Set(this.openBlockers(state).map(row => row.itemId));
    for (const item of state.items) {
      if (waiting.has(item.id) || this.startingItems.has(endpoint + ':' + item.id)) continue;
      for (const key of ['handoff', 'wakeup'] as const) {
        const rule = item[key];
        if (!rule || (key === 'handoff' && rule.executor === 'being') || (rule.status !== 'starting' && (rule.status !== 'armed' || !this.eligibleRule(item, state.items, state.results, key)))) continue;
        let failure = '上次启动时客户端退出，请核对运行记录后重新启用。';
        if (rule.status === 'armed') {
          if (!this.sceneIds().includes(rule.sceneId)) failure = '来源对话已不可用，请从当前对话重新启用。';
          else {
            const dependency = item.wakeup?.kind === 'task_done' ? item.wakeup.itemId : '';
            const related = key === 'handoff' ? [item] : state.items.filter(row => dependency ? row.id === dependency : row.parentId === item.id);
            const context = JSON.stringify(related.map(row => {
              const delivery = key === 'handoff'
                ? row.executions?.filter(run => run.deliveryVersion).at(-1)
                : row.executions?.find(run => run.deliveryVersion !== undefined && run.deliveryVersion === row.acceptedDeliveryVersion);
              const taskId = delivery?.taskId || row.activeRun?.taskId || row.runIds.at(-1);
              const outcome = delivery ? state.results.find(result => result.id === delivery.resultId) : state.results.filter(result => result.taskId === taskId).at(-1);
              return { work_id: row.id, workspace: row.workspace, title: row.title.slice(0, 100), stage: row.stage, task_id: outcome?.taskId || taskId,
                delivery_version: delivery?.deliveryVersion, result: outcome?.summary.slice(key === 'handoff' ? -1400 : -300), files: (delivery?.files || outcome?.files)?.map(file => key === 'handoff' ? file.source : file.path) };
            }));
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
        if (key === 'handoff' && item.workflow) {
          const { items } = await this.items.read(endpoint);
          const launch = items.find(row => row.id === item.id)?.launches?.find(row => row.id === rule.id);
          if (launch && (launch.status === 'starting' || launch.status === 'unconfirmed')) continue;
        }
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
    const response = await this.fetcher(`http://127.0.0.1:${capability.port}${pathname}`, {
      method: 'POST', body: JSON.stringify(input), headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${capability.token}`,
        ...(launch?.key ? { 'X-Work-Launch': launch.key } : {}) },
      signal, redirect: 'error',
    });
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers: {
      ...headers, 'Content-Type': response.headers.get('Content-Type') || 'application/octet-stream',
    } });
  }

  private async taskReadStatuses(endpoint: string, items: WorkItem[]) {
    if (!items.some(item => item.runIds.length || item.activeRun)) return new Map<string, SceneTask>();
    const nativeIds = [...new Set(items.flatMap(item => [...item.runIds, ...(item.activeRun ? [item.activeRun.taskId] : [])]))]
      .filter(id => id.startsWith('agent_'));
    const [snapshot, external] = await Promise.all([
      this.readTasks(), nativeIds.length ? this.bridge?.snapshot(nativeIds) : undefined,
    ]);
    if (snapshot.endpoint !== endpoint || this.runtime().endpoint !== endpoint) throw new AgentError('Being 连接已变化，请重新读取事项。', 409);
    return new Map([...snapshot.tasks, ...(external?.tasks || [])].map(task => [task.id, task]));
  }

  private async taskReadPage(request: Request, endpoint: string, query: URLSearchParams, attentionOnly: boolean) {
    const scope = query.get('scope');
    const scene = request.headers.get('X-Work-Scene');
    if (scope !== null && scope !== 'all') throw new AgentError('scope 仅支持 all。', 400);
    if (!scene && scope !== 'all') throw new AgentError('请在当前对话读取，或明确传入 scope=all。', 400);
    const data = await this.items.read(endpoint);
    const blockers = new Map(this.openBlockers(data).map(row => [row.itemId, row]));
    const tasks = await this.taskReadStatuses(endpoint, data.items);
    const items = data.items.filter(item => scope === 'all' || item.sourceSceneId === scene || item.launches?.at(-1)?.sceneId === scene
      || blockers.get(item.id)?.sceneId === scene || item.runIds.some(run => tasks.get(run)?.sceneId === scene));
    const rank = { answer_question: 0, inspect_blocker: 1, check_delivery: 2, review_delivery: 3 };
    const rows = items.map(item => workReadTask(item, tasks, blockers.get(item.id), scene))
      .filter(row => (!attentionOnly && scope === 'all') || row.attention)
      .sort((a, b) => (a.attention ? rank[a.attention.kind] : 4) - (b.attention ? rank[b.attention.kind] : 4)
        || b.updated_at - a.updated_at || a.id.localeCompare(b.id));
    return workReadPage(rows, query.get('cursor'));
  }

  private async itemRequest(request: Request, pathname: string, endpoint: string, headers: Record<string, string>): Promise<Response> {
    const [, , , , id, action] = pathname.split('/');
    const query = new URL(request.url).searchParams;
    const overview = query.get('view') === 'overview';
    const data = await this.items.read(endpoint);
    const callerScene = request.headers.get('X-Work-Scene');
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
      if (typeof input?.id !== 'string' || typeof input?.before !== 'string' || input.id === input.before ||
        typeof input.stage !== 'string' || !Object.hasOwn(workStages, input.stage)) throw new AgentError('请选择有效的任务位置。', 400);
      const updated = await this.items.update(endpoint, current => {
        const item = current.items.find(row => row.id === input.id);
        const before = current.items.find(row => row.id === input.before && row.stage === input.stage);
        if (!item || (input.before && !before)) throw new AgentError('任务或目标位置已变化。', 409);
        this.checkClose(endpoint, item, input.stage, current);
        current.items.splice(current.items.indexOf(item), 1);
        if (item.stage !== input.stage) delete item.dispatch;
        setWorkStage(item, input.stage);
        if (before) current.items.splice(current.items.indexOf(before), 0, item);
        else current.items.push(item);
        return item;
      });
      return Response.json(workItemInScene(updated, callerScene, data.results), { headers });
    }
    if (id === 'batch' && request.method === 'POST') {
      const { ids, stage } = await request.json();
      if (!Array.isArray(ids) || !ids.length || ids.length > 200 || !ids.every(id => typeof id === 'string') ||
        typeof stage !== 'string' || !Object.hasOwn(workStages, stage)) throw new AgentError('请选择工作与目标状态。', 400);
      const wanted = new Set(ids);
      const updated = await this.items.update(endpoint, current => {
        const items = current.items.filter(item => wanted.has(item.id));
        if (items.length !== wanted.size) throw new AgentError('部分工作已不存在。', 404);
        for (const item of items) {
          this.checkClose(endpoint, item, stage as WorkStage, current);
          if (item.stage !== stage) delete item.dispatch;
          setWorkStage(item, stage as WorkStage);
        }
        return items;
      });
      return Response.json(updated.map(row => workItemInScene(row, callerScene, data.results)), { headers });
    }
    if (request.method === 'GET' && !action) {
      if (!id) return Response.json(data.items.map(row => workItemInScene(row, callerScene, data.results)), { headers });
      const item = data.items.find(row => row.id === id);
      if (!item) return Response.json({ error: '工作不存在。' }, { status: 404, headers });
      if (query.get('view') === 'summary') {
        const section = query.get('section');
        if (section === 'requirements') {
          const requirements = workReadText('requirements', 'requirements', workTaskRequirements(item));
          return Response.json(workReadPage(requirements, query.get('cursor')), { headers });
        }
        if (section !== null || query.has('cursor')) throw new AgentError('请选择需要分页的任务详情。', 400);
        const tasks = await this.taskReadStatuses(endpoint, [item]);
        return Response.json(workReadTask(item, tasks, this.openBlockers(data).find(row => row.itemId === id), callerScene), { headers });
      }
      if (query.get('view') === 'source') return workSourceResponse(item.chatSource?.sceneId || item.sourceSceneId, item.chatSource?.seq, headers);
      if (!overview) return Response.json(workItemInScene(item, callerScene, data.results), { headers });
      const { title, description, stage, projectId, priority, labels, dueDate, parentId, updatedAt, specification,
        acceptanceCriteria, acceptedResultId, acceptedDeliveryVersion, wakeup } = item;
      const delivery = this.reviewDelivery(item, data.results);
      return Response.json({
        id, kind: 'item', title, description, stage, projectId, priority, labels, dueDate, parentId, updatedAt, specification,
        acceptanceCriteria, acceptedResultId, acceptedDeliveryVersion, planVersion: item.planHistory?.at(-1)?.version || 1,
        hasSource: !!(item.chatSource || item.sourceSceneId),
        ...(delivery?.status === 'done' && { delivery: { resultId: delivery.id, deliveryVersion: delivery.deliveryVersion, planVersion: delivery.planVersion } }),
        ...(wakeup && { wakeup: { kind: wakeup.kind, status: wakeup.status, ...(wakeup.kind === 'task_done' && { itemId: wakeup.itemId }) } }),
      } satisfies PluginWorkTaskDetail, { headers });
    }
    if (request.method === 'GET' && (action === 'runs' || action === 'results') && query.get('view') === 'summary') {
      const item = data.items.find(row => row.id === id);
      if (!item) throw new AgentError('工作不存在。', 404);
      if (action === 'results') {
        const rows = data.results.filter(result => result.workItemId === id && (canReadWorkScene(callerScene, result.sceneId)) && result.deliveryVersion !== undefined)
          .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id)).map(workReadDelivery);
        return Response.json(workReadPage(rows, query.get('cursor')), { headers });
      }
      const tasks = await this.taskReadStatuses(endpoint, [item]);
      const recorded = item.executions || [];
      const activeId = item.stage === 'in_progress' ? item.activeRun?.taskId : undefined;
      const unrecorded = [...new Set([...(activeId ? [activeId] : []), ...item.runIds.slice().reverse()])]
        .filter(id => activeId === id || !recorded.some(row => row.taskId === id));
      const rows = [...unrecorded.map(id => {
        const task = tasks.get(id);
        return { id: id === activeId ? 'active:' + id : id, run_id: id, status: task?.status || (activeId === id ? 'submitted' : 'unknown'),
          executor: task?.executor || item.executor || undefined, reason: canReadWorkScene(callerScene, task?.sceneId) ? workReadExcerpt(task?.error, 200) : undefined };
      }), ...recorded.slice().reverse().map(run => ({ id: run.resultId, run_id: run.taskId, status: run.status, executor: run.executor, at: run.at,
        result_id: run.resultId, delivery_version: run.deliveryVersion,
        ...(run.resultId !== run.taskId && { turn_id: run.resultId }),
        ...(run.status !== 'done' && { reason: workReadExcerpt(data.results.find(row => row.id === run.resultId && (canReadWorkScene(callerScene, row.sceneId)))?.summary, 200) }) }))];
      return Response.json(workReadPage(rows, query.get('cursor')), { headers });
    }
    if (request.method === 'GET' && action === 'dispatch') {
      const item = data.items.find(row => row.id === id);
      if (!item) throw new AgentError('工作不存在。', 404);
      return Response.json(await this.itemStatus(endpoint, item, request.headers.get('X-Work-Scene') ?? undefined, query.get('request_id') || undefined), { headers });
    }
    if (!action && (request.method === 'POST' && !id || request.method === 'PATCH' && id)) {
      const input = await request.json().catch(() => null);
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AgentError('请提交任务属性。', 400);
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
        const item = await this.items.create(endpoint, fields, source, split, scene || undefined, chatSource);
        return Response.json(overview ? { id: item.id, planVersion: item.planHistory?.at(-1)?.version || 1 } : item, { status: 201, headers });
      }
      const updated = await this.items.update(endpoint, current => {
        const item = current.items.find(row => row.id === id);
        if (!item) throw new AgentError('工作不存在。', 404);
        const fields = workItemFields({ ...item, ...(input.executor !== undefined && input.executor !== item.executor && { modelSelection: undefined }), ...input });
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
        if ((item.runIds.length || item.workspace) && fields.projectId !== item.projectId) throw new AgentError('已有运行记录的工作不能更改项目目录。', 409);
        if (fields.projectId !== item.projectId && (item.handoff?.status === 'armed' || item.wakeup?.status === 'armed' || item.wakeup?.status === 'paused'))
          throw new AgentError('请先移除待触发的自动规则，再更改项目目录。', 409);
        if (fields.parentId) {
          let ancestor: (typeof current.items)[number] | undefined = current.items.find(row => row.id === fields.parentId && row.projectId === fields.projectId);
          if (!ancestor) throw new AgentError('请选择同项目中的父任务。', 400);
          while (ancestor) {
            if (ancestor.id === id) throw new AgentError('父任务不能指向自己或自己的子任务。', 409);
            const parentId: string = ancestor.parentId;
            ancestor = current.items.find(row => row.id === parentId);
          }
        }
        if (fields.projectId !== item.projectId && current.items.some(row => row.parentId === id))
          throw new AgentError('请先移除或移动子任务。', 409);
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
        }
        this.checkClose(endpoint, item, fields.stage, current);
        if (item.stage !== fields.stage || item.projectId !== fields.projectId) delete item.dispatch;
        setWorkStage(item, fields.stage);
        Object.assign(item, fields);
        return item;
      });
      return Response.json(overview ? { id: updated.id, planVersion: updated.planHistory?.at(-1)?.version || 1 } : workItemInScene(updated, callerScene, data.results), { headers });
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
      return Response.json(workItemInScene(updated, callerScene, data.results), { headers });
    }
    if (!action || (request.method !== 'POST' && !(action === 'dispatch' && request.method === 'PATCH')))
      return new Response(null, { status: 405, headers });
    const item = data.items.find(row => row.id === id);
    if (!item) throw new AgentError('工作不存在。', 404);
    const input = await request.json().catch(() => { throw new AgentError('请提交有效的 JSON 正文。', 400); });
    if (action === 'questions') {
      const question = await this.items.update(endpoint, state => {
        const owner = state.items.find(row => row.id === id);
        if (!owner) throw new AgentError('任务不存在。', 404);
        if (owner.stage === 'done' || owner.stage === 'cancelled') throw new AgentError('任务已结束。', 409);
        if (input?.id === undefined) {
          const options = input?.options ?? [];
          if (typeof input?.prompt !== 'string' || !input.prompt.trim() || input.prompt.length > 1000 ||
              !Array.isArray(options) || options.length > 8 || !options.every(v => typeof v === 'string' && v.trim() && v.length <= 200))
            throw new AgentError('请填写具体问题，可提供最多 8 个选项。', 400);
          const question: WorkQuestion = { id: randomUUID(), prompt: input.prompt.trim(), options: [...new Set<string>(options.map(v => v.trim()))], status: 'open' };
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
      return Response.json(question, { headers, status: input.id === undefined ? 201 : 200 });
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
      const receipt = await this.items.update(endpoint, state => {
        const owner = state.items.find(row => row.id === id);
        if (!owner) throw new AgentError('工作不存在。', 404);
        const latest = this.reviewDelivery(owner, state.results);
        if (latest?.status !== 'done' || latest.id !== input.resultId)
          throw new AgentError('交付结果已变化，请查看最新结果再验收。', 409);
        if ((owner.planHistory?.at(-1)?.version || 1) !== input.expectedVersion)
          throw new AgentError('任务要求已更新，请重新核对后验收。', 409);
        if (owner.stage !== 'done' || owner.acceptedResultId !== latest.id) {
          if (owner.stage !== 'review') throw new AgentError('任务已离开待审核状态。', 409);
          this.checkClose(endpoint, owner, 'done', state, true);
          setWorkStage(owner, 'done', { resultId: latest.id, deliveryVersion: latest.deliveryVersion, planVersion: input.expectedVersion });
          delete owner.dispatch;
        }
        return { id: owner.id, stage: owner.stage, resultId: latest.id, acceptedDeliveryVersion: owner.acceptedDeliveryVersion };
      });
      return Response.json(receipt, { headers });
    }
    if (action === 'file-diff' || action === 'file-copy') {
      const versions = workItemInScene(item, callerScene, data.results).executions;
      const run = versions?.find(row => row.resultId === input?.resultId);
      const file = run?.files?.find(row => row.source === input?.source);
      if (!run || !file) throw new AgentError('找不到指定的文件版本。', 404);
      if (action === 'file-diff') {
        const before = versions?.find(row => row.resultId === input.from)?.files?.find(row => row.source === file.source);
        if (input.from !== null && !before) throw new AgentError('找不到用于比较的文件版本。', 404);
        return Response.json(await compareWorkFiles(before, file), { headers });
      }
      const snapshot = await this.snapshot();
      const projectId = snapshot.items?.find(owner => owner.id === id)?.projectId;
      const project = snapshot.projects.find(row => row.id === projectId);
      const folder = await realpath(path.dirname(file.source)).catch(() => '');
      if (!project || !folder || !directoryProject([project], folder)) throw new AgentError('原文件所在目录已不在当前项目中。', 409);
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
          if (!project?.directory) throw new AgentError('请先选择项目目录。', 400);
          const directory = item.workspace?.directory || project.directory;
          const file = await realpath(path.resolve(directory, value)).catch(() => '');
          if (!file || !directoryProject([{ directory }], file) || !(await stat(file)).isFile())
            throw new AgentError('请选择项目目录中的现有文件。', 400);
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
      return Response.json(workItemInScene(updated, callerScene, data.results), { status: 201, headers });
    }
    if (action === 'automation') return await this.saveAutomation(endpoint, item, input, headers, overview, callerScene, data.results);
    if (typeof input?.scene_id !== 'string' || !this.sceneIds().includes(input.scene_id))
      throw new AgentError('请在 scene_id 中提供当前客户端对话的场景 ID。', 400);
    if (input.stop_on_error !== undefined && typeof input.stop_on_error !== 'boolean') throw new AgentError('stop_on_error 须为布尔值。', 400);
    if (input.ui_target !== undefined && !['arco','none'].includes(input.ui_target)) throw new AgentError('ui_target 须为 arco 或 none。', 400);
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
        if (!project) throw new AgentError('请先为任务选择项目目录。', 400);
        if (!project.directory) throw new AgentError('请先为任务所在项目关联文件夹。', 400);
        const strict = saved.stop_on_error || input.stop_on_error;
        if (input.ui_target && saved.executor && saved.executor !== 'internal') throw new AgentError('ui_target 仅适用于内置执行器。', 400);
        if (strict && saved.executor && saved.executor !== 'internal') throw new AgentError('stop_on_error 仅适用于内置执行器。', 400);
        const requiredExecutor = strict || input.ui_target ? 'internal' : saved.executor;
        if (!snapshot.agents?.some(agent => agent.available && agent.canExecute !== false && (!requiredExecutor || agent.id === requiredExecutor)))
          throw new AgentError(requiredExecutor ? '指定的执行器当前不可用。' : '当前没有可用的执行器。', 409);
        if (saved.runIds.length && !this.rerunState(saved, state, snapshot.tasks).can_rerun)
          throw new AgentError('已有运行尚未结束。', 409);
        saved.dispatch = { id: randomUUID(), sceneId: input.scene_id, before: input.before, expiresAt: Date.now() + 10_000,
          ...(input.stop_on_error && { stop_on_error: true }), ...(input.ui_target && { ui_target: input.ui_target }) };
        return saved.dispatch;
      });
      return Response.json(dispatch, { status: 201, headers });
    }
    const { dispatch_id, executor, request_id, instruction, stop_on_error, fallback_executor } = input;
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
      { dispatchId: dispatch_id, requestId: request_id, executor, instruction: instruction?.trim(), fallbackExecutor: fallback_executor, stop_on_error, ui_target: input.ui_target });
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
    const launchId = automatic ? (workflowHandoff ? automatic.rule.id : undefined) : dispatchId || selection?.requestId || 'initial';
    if (launchId) {
      const saved = current.launches?.find(row => row.id === launchId);
      if (saved && saved.sceneId !== sceneId) throw new AgentError('请在任务来源对话重试派发。', 409);
      const admittedTarget = saved ? saved.ui_target : (dispatchId === current.dispatch?.id ? current.dispatch?.ui_target : undefined);
      if (selection?.ui_target !== undefined && (saved || admittedTarget !== undefined) && selection.ui_target !== admittedTarget)
        throw new AgentError('同一派发的 ui_target 已确定，请使用新请求更改目标。', 409);
      const status = await this.recoverLaunch(endpoint, current, launchId);
      if (status.status === 'started' || status.status === 'starting' || status.status === 'unconfirmed')
        return Response.json(status, { status: status.status === 'started' ? 200 : 202, headers });
      if (this.startingItems.get(key) === launchId)
        return Response.json({ ...status, status: 'starting', request_id: launchId }, { status: 202, headers });
      if (status.status === 'failed') current = (await this.items.read(endpoint)).items.find(row => row.id === id);
    }
    if (!current) throw new AgentError('工作不存在。', 404);
    if (this.startingItems.has(key)) throw new AgentError('工作正在启动。', 409);
    if (['starting', 'unconfirmed'].includes(current.launches?.at(-1)?.status || ''))
      throw new AgentError('上次派发结果尚未确认，请先查询已有运行。', 409);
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
    let launch: WorkLaunch | undefined;
    let submitted = false;
    const priorLaunch = launchId ? current.launches?.find(row => row.id === launchId) : undefined;
    const instruction = selection?.instruction ?? priorLaunch?.instruction;
    let selectedExecutor = automatic?.rule.executor || (selection?.replaces ? selection.executor : current.executor || selection?.executor) || '';
    try {
      // Retrying a failed dispatch reuses its policy. A fresh round inherits the item policy.
      const stopOnError = (automatic?.key !== 'handoff' && current.stop_on_error) || selection?.stop_on_error ||
        (dispatchId && current.dispatch?.stop_on_error) ||
        priorLaunch?.stop_on_error;
      const uiTarget = selection?.ui_target ?? (dispatchId ? current.dispatch?.ui_target : undefined) ?? priorLaunch?.ui_target;
      const snapshot = await this.snapshot();
      if (snapshot.endpoint !== endpoint || this.runtime().endpoint !== endpoint) throw new AgentError('Being 已切换，请重试。', 409);
      const state = await this.items.read(endpoint);
      const saved = state.items.find(row => row.id === id);
      if (!saved) throw new AgentError('工作不存在。', 404);
      if (saved.runIds.length && !this.rerunState(saved, state, snapshot.tasks).can_rerun)
        throw new AgentError('上一轮仍在运行或尚未确认结束，请等待结束并收集交付后再开始下一轮。', 409);
      if (launchId) launch = { ...(uiTarget && { ui_target: uiTarget }), id: launchId, sceneId, replaces: selection?.replaces, status: 'starting', instruction, ...(stopOnError && { stop_on_error: true }) };
      const projectId = snapshot.items?.find(item => item.id === current.id)?.projectId ?? current.projectId;
      const project = snapshot.projects.find(row => row.id === projectId);
      if (!project) throw new AgentError('请先为工作选择项目目录。', 400);
      if (!project.directory) throw new AgentError('请先为任务所在项目关联文件夹。', 400);
      const executor = automatic?.rule.executor || (selection?.replaces ? selection.executor : current.executor || selection?.executor || (stopOnError || uiTarget ? 'internal' : project.rules?.executor));
      selectedExecutor = executor || '';
      if (!executor) throw new AgentError('请先为任务选择执行器。', 400);
      if (uiTarget && executor !== 'internal') throw new AgentError('ui_target 仅适用于内置执行器。', 400);
      if (stopOnError && executor !== 'internal') throw new AgentError('stop_on_error 仅适用于内置执行器。', 400);
      if ((stopOnError || uiTarget) && selection?.fallbackExecutor && selection.fallbackExecutor !== 'internal')
        throw new AgentError('本轮策略仅适用于内置执行器，不能使用此外部备用执行器。', 400);
      if (!this.sceneIds().includes(sceneId) && selection?.replaces) throw new AgentError('来源对话已不可用，请从当前对话重新派发。', 409);
      if (launch && selection?.fallbackExecutor) {
        const fallback = snapshot.agents?.find(row => row.id === selection.fallbackExecutor);
        if (!fallback || fallback.id === executor) throw new AgentError('请选择与主执行器不同的已知备用执行器。', 400);
        launch.fallback = { executor: fallback.id, instruction: selection.instruction };
      }
      const agent = snapshot.agents?.find(row => row.id === executor);
      if ((selection?.executor || selection?.fallbackExecutor || stopOnError || uiTarget) && (!agent?.available || agent.canExecute === false))
        throw new ExecutorUnavailable(agent?.message || `${executor} 执行环境当前不可用。`);
      const reviewer = current.handoff || (!current.projectHandoffDisabled ? project.rules?.handoff : undefined);
      const beingReview = reviewer?.executor === 'being';
      const workflowReview = !beingReview && automatic?.key !== 'handoff' && project.rules?.portalCallback ? reviewer : undefined;
      const deferCallback = beingReview || !!workflowReview || workflowHandoff;
      if (deferCallback && !snapshot.portalWorkflowCallbacks) throw new AgentError('当前 Portal 版本不支持编排回执。', 503);
      if (workflowReview && !snapshot.agents?.some(agent => agent.id === workflowReview.executor && agent.available && agent.canExecute !== false))
        throw new ExecutorUnavailable(`审核执行器 ${workflowReview.executor} 当前不可用。`, false);
      const reviewDefault = workflowReview && { executor: workflowReview.executor, instruction: workflowReview.instruction };
      const planVersion = current.planHistory?.at(-1)?.version || 1;
      const goal = snapshot.goals?.find(row => row.id === project.goalId);
      const goalRevision = workGoalRevision(goal);
      const descriptionIncludesTitle = current.description === current.title || current.description.startsWith(current.title + '\n') || workTitleFromMessage(current.description) === current.title;
      const requirements = workTaskRequirements(current);
      let brief = [!descriptionIncludesTitle && current.title, current.description, requirements, project.rules?.instruction, instruction].filter(Boolean).join('\n\n');
      if (automatic) {
        await this.items.update(endpoint, state => {
          const item = state.items.find(row => row.id === id);
          if (!item) throw new AgentError('工作不存在。', 404);
          const rule = item[automatic.key];
          if (rule?.id !== automatic.rule.id || rule.status !== 'armed' || !this.eligibleRule(item, state.items, state.results, automatic.key))
            throw new AgentError('自动规则已变化。', 409);
          rule.status = 'starting';
        });
        const reviewTarget = automatic.key === 'handoff' && current.executions?.filter(run => run.deliveryVersion).at(-1);
        brief = [
          current.title, automatic.key === 'wakeup' && project.rules?.instruction, automatic.rule.instruction,
          '以下原始任务和触发记录仅作背景。请按本轮指令执行。',
          current.description.slice(0, 1300),
          requirements,
          automatic.context,
          reviewTarget && `本轮审核交付 v${reviewTarget.deliveryVersion}。逐项核实标准并给出证据。全部必选项通过时，最后单独一行写 WORK_REVIEW_PASS ${reviewTarget.resultId}；需返工写 WORK_REVIEW_REVISE ${reviewTarget.resultId}；缺少人工确认或证据不足时说明待确认项，保留待审核。`,
        ].filter(Boolean).join('\n\n');
      }
      let workdir = project.directory;
      if (current.isolated) {
        const workspace = await prepareTaskWorktree(project.directory, current);
        workdir = workspace.directory;
        if (!current.workspace) await this.items.update(endpoint, state => { state.items.find(row => row.id === id)!.workspace = workspace; });
        brief += '\n\n本任务在独立 Git 工作树中执行。请在当前工作目录内修改和验收文件：' + workdir;
      }
      if (Buffer.byteLength(brief) > 16000) throw new AgentError('执行指令超过 16000 字节，请缩短后重新派发。', 400);
      // Each new session reads this item's ledger. The current instructions take
      // priority over optional history within the executor's UTF-8 input limit.
      const previous = automatic ? undefined : current.executions?.at(-1);
      const outcome = previous && data.results.find(row => row.id === previous.resultId);
      const delivery = automatic ? undefined : current.executions?.filter(row => row.deliveryVersion).at(-1);
      const references = [
        ...(current.questions || []).filter(q => q.status === 'answered').map(q => `已确认：${q.prompt}\n用户答复：${q.answer}`),
        ...(delivery?.reviews || []).map(check => `交付 v${delivery?.deliveryVersion} 第 ${check.index + 1} 项 · ${workVerdicts[check.verdict]}：${check.evidence}`),
        outcome && `上轮执行（${outcome.executor}，${outcome.status}）${outcome.sceneId === sceneId ? '：' + outcome.summary.slice(-1200) : ''}`,
        ...(delivery?.files?.map(file => `交付 v${delivery.deliveryVersion} 文件：${file.source}`) || []),
        ...current.notes.slice(-3).map(note => `任务备注：${note.text.slice(0, 800)}`),
        ...current.artifacts.slice(-5).map(value => `已登记产物：${value}`),
      ];
      let history = '';
      const heading = '\n\n本任务的历史记录（供本轮参考）';
      let remaining = 16000 - Buffer.byteLength(brief + heading);
      for (const reference of references) {
        if (!reference) continue;
        const bytes = Buffer.byteLength('\n' + reference);
        if (bytes > remaining) continue;
        history += '\n' + reference;
        remaining -= bytes;
      }
      if (history) brief += heading + history;
      const recovery = launch && { key: randomUUID(), executor, submittedAt: Date.now(), planVersion, goalRevision,
        promptHash: createHash('sha256').update(brief).digest('hex'), workflowReview: reviewDefault, deferCallback: deferCallback || undefined, workflowHandoff: workflowHandoff || undefined };
      if (launch) {
        launch = { ...launch, recovery };
        await this.saveLaunch(endpoint, id, launch);
      }
      const response = await this.handle(new Request('beings://desktop/api/subagent/tasks', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Being-Endpoint': endpoint },
        body: JSON.stringify({ brief, workdir, executor, scene_id: sceneId,
          ...(stopOnError && { stop_on_error: true }), ...(uiTarget && { ui_target: uiTarget }),
          modelSelection: !automatic && current.executor === executor ? current.modelSelection : undefined }),
        // A confirmed launch continues if the caller stops waiting for its receipt.
        signal: launch ? AbortSignal.timeout(60_000) : signal,
      }), recovery ? { key: recovery.key, planVersion, goalRevision, deferCallback,
        onRejected: () => { submitted = false; },
        onCreated: async nativeId => {
          launch = { ...launch!, recovery: { ...recovery, nativeId } };
          await this.saveLaunch(endpoint, id, launch);
          submitted = true;
        },
        onPortalSend: async portalAdmission => {
          if (portalAdmission) {
            launch = { ...launch!, recovery: { ...recovery, portalAdmission } };
            await this.saveLaunch(endpoint, id, launch);
          }
          submitted = true;
        },
      } : { planVersion, goalRevision, deferCallback });
      if (!response.ok) {
        if (launch) {
          const status = submitted && (response.status === 408 || response.status >= 500) ? 'unconfirmed' : 'failed';
          const reason = await workFailureReason(response.clone());
          const switching = await this.failLaunch(endpoint, id, launch, status, reason,
            response.status === 429 || response.status === 402 || response.status === 503 || executorFailure.test(reason),
            automatic ? undefined : { executor, instruction }, headers);
          if (switching) return switching;
        }
        return response;
      }
      const receipt = await response.clone().json();
      await this.finishLaunch(endpoint, id, receipt.task_id, { executor, sceneId, launch, planVersion, goalRevision,
        handoff: reviewDefault || project.rules?.handoff, workflow: !!reviewDefault, automatic: automatic?.key });
      return new Response(response.body, { status: response.status, headers: { ...headers, 'Content-Type': 'application/json' } });
    } catch (error) {
      if (launch) {
        const switching = await this.failLaunch(endpoint, id, launch, submitted ? 'unconfirmed' : 'failed', (error as Error).message,
          error instanceof ExecutorUnavailable && error.canSwitch,
          automatic || (!selection?.replaces && error instanceof AgentError && error.status === 409 && !(error instanceof ExecutorUnavailable))
            ? undefined : { executor: selectedExecutor, instruction }, headers);
        if (switching) return switching;
      }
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
        saved.handoff.status = 'armed';
        delete saved.handoff.runId;
        delete saved.handoff.callback;
      }
      if (options.workflow) saved.workflow = { workerTaskId: taskId, sceneId: options.sceneId };
      else if (options.automatic !== 'handoff') delete saved.workflow;
      if (options.automatic === 'handoff' && saved.workflow && !saved.workflow.callback) saved.workflow.reviewTaskId = taskId;
      if (options.automatic) Object.assign(saved[options.automatic]!, { status: 'started', runId: taskId });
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
    const [data, projects, snapshot] = await Promise.all([this.items.read(endpoint), this.projects.list(endpoint), this.readTasks()]);
    const byProject = new Map(projects.map(row => [row.id, row]));
    const recoveries = windowRecoveryRuns(snapshot.endpoint === endpoint ? snapshot.tasks : []);
    const taskNames = new Map(data.items.map(row => [row.id, row.title]));
    const records = workSplitViews(data.splits?.filter(record => record.sceneId === scene), data.items, data.goals);
    const linked = new Set(records.flatMap(record => record.targets.map(target => target.id)));
    const goalIds = new Set(data.goals?.filter(goal => goal.sourceSceneId === scene || linked.has(goal.id)).map(goal => goal.id));
    const goalProjects = new Set(projects.filter(project => project.goalId && goalIds.has(project.goalId)).map(project => project.id));
    const blockers = new Map(this.openBlockers(data).filter(row => row.sceneId === scene).map(row => [row.itemId, row.reason]));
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
    const targets = [...data.items, ...(data.goals || [])]
      .filter(row => row.sourceSceneId === scene || linked.has(row.id) || ('projectId' in row && goalProjects.has(row.projectId)) || ('launches' in row && row.launches?.some(run => run.sceneId === scene)))
      .map(row => {
        const result = latest.get(row.id);
        const delivery = reviews.get(row.id);
        const plan = delivery && 'planHistory' in row ? row.planHistory?.find(plan => plan.version === delivery.planVersion) : undefined;
        const project = 'projectId' in row ? byProject.get(row.projectId) : undefined;
        const execution = 'stage' in row ? {
          branch: row.workspace?.branch,
          runId: row.activeRun && row.activeRun.taskId + ':' + (row.activeRun.submittedAt || ''),
          reviewer: row.handoff?.executor || (!row.projectHandoffDisabled ? project?.rules?.handoff?.executor : undefined),
          reviewing: (row.stage === 'in_progress' && !!row.activeRun && row.handoff?.runId === row.activeRun.taskId) ||
            (row.stage === 'review' && row.handoff?.executor === 'being' && row.handoff.callback?.delivered === true &&
              row.handoff.callback.resultId === row.executions?.at(-1)?.resultId),
        } : undefined;
        return { ...workSplitTarget(row), sourceSceneId: row.sourceSceneId, chatSource: row.chatSource, project: project?.name, goalId: 'projectId' in row ? project?.goalId || '' : undefined, execution,
          parent: 'parentId' in row ? taskNames.get(row.parentId) : undefined, description: ('description' in row ? row.description || row.specification : row.outcome)?.slice(0, 600),
          criteria: plan?.acceptanceCriteria ?? row.acceptanceCriteria, unresolvedChecks: delivery?.reviews?.filter(check => check.verdict !== 'pass').length,
          decision: blockers.get(row.id), questions: 'questions' in row ? row.questions : undefined,
          waitingFor: 'stage' in row && (row.stage === 'todo' || row.stage === 'backlog') && row.wakeup ? workDependencyWait(row, data.items) : undefined,
          deliveries: 'executions' in row ? row.executions?.map(run => ({ id: run.resultId, at: run.at })) : undefined,
          result: result?.sceneId === scene ? { id: result.id, at: result.at, status: result.status, summary: result.summary.slice(0, 1200), files: result.files?.map(({ name, path }) => ({ name, path })) || [] } : undefined,
          windowRecovery: 'runIds' in row && !this.startingItems.has(endpoint + ':' + row.id) ? windowRecoveryFor(row, scene, recoveries) : undefined };
      });
    return { records, targets };
  }

  private openBlockers(data: WorkData) {
    return (data.blockers || []).filter(row => {
      if (row.collectionPending) return !data.results.some(result => result.taskId === row.taskId);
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
      if (row.collectionPending && row.taskId && action === 'abandon') {
        const taskId = row.taskId;
        await this.items.update(endpoint, current => {
          const pending = current.blockers?.find(blocker => blocker.id === id);
          if (!pending || current.results.some(result => result.taskId === taskId))
            throw new AgentError('本轮交付状态已更新。', 409);
          const owner = current.items.find(item => item.id === row.itemId);
          const result: WorkResult = { id: taskId, taskId, status: 'cancelled', title: row.title, sceneId: row.sceneId,
            executor: row.executor, at: Date.now(), summary: '已放弃本轮交付。' + pending.reason,
            planVersion: owner?.runPlans?.[taskId], goalRevision: owner?.runGoals?.[taskId] };
          current.results.push(result);
          if (owner) {
            recordWorkExecution(owner, result);
            if (owner.activeRun?.taskId === taskId) setWorkStage(owner, 'cancelled');
          }
          current.blockers = current.blockers?.filter(blocker => blocker.id !== id);
        });
        return Response.json({ abandoned: true }, { headers });
      }
      if (row.collectionPending && action === 'retry') {
        await this.collectResults();
        const latest = await this.items.read(endpoint);
        if (!latest.results.some(result => result.taskId === row.taskId))
          throw new AgentError(latest.blockers?.find(blocker => blocker.taskId === row.taskId)?.reason || '交付文件仍待收集。', 409);
        return Response.json({ collected: true }, { headers });
      }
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
      await this.items.update(endpoint, current => {
        if ((action !== 'retry' || row.rule) && !this.openBlockers(current).some(entry => entry.id === id))
          throw new AgentError('这次审批已失效。', 409);
        const owner = current.items.find(item => item.id === row.itemId);
        if (owner && action === 'abandon') {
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
          queueBlocker(data, { itemId: saved.id, launchId: original.id, title: saved.title, executor: recovery.executor,
            sceneId: original.sceneId, reason: original.error!, instruction: original.instruction ?? data.blockers?.find(row => row.launchId === original.id && row.itemId === saved.id)?.instruction });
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
      handoff: recovery.workflowReview || project?.rules?.handoff, workflow: !!recovery.workflowReview, automatic: recovery.workflowHandoff ? 'handoff' : undefined });
    return this.launchStatus(endpoint, saved, launch.id);
  }
  private async saveLaunch(endpoint: string, id: string, launch: WorkLaunch, attempt?: { executor: string; instruction?: string }) {
    await this.items.update(endpoint, state => {
      const item = state.items.find(row => row.id === id);
      if (!item) throw new AgentError('工作不存在。', 404);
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

  private removeProjects(endpoint: string, data: WorkData, projects: WorkProject[], deleteTasks: boolean, activeRuns: Set<string>) {
    const ids = new Set(projects.map(project => project.id));
    const items = data.items.filter(item => ids.has(item.projectId));
    if (items.some(item => this.deletionBlocked(endpoint, item, data, activeRuns)))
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
    const activeRuns = this.activeRunRoots(snapshot.tasks);
    await this.items.update(endpoint, data => {
      if (data.removedProjects?.some(row => row.id === id)) throw new AgentError('此项目尚未同步到事项。', 404);
      this.removeProjects(endpoint, data, [project], deleteTasks, activeRuns);
    });
    return Response.json({ id }, { headers });
  }

  private async goalRequest(request: Request, endpoint: string, id: string | undefined, headers: Record<string, string>) {
    if (request.method === 'GET') {
      const data = await this.items.read(endpoint);
      if (!id) return Response.json(data.goals || [], { headers });
      const goal = data.goals?.find(row => row.id === id);
      if (!goal) throw new AgentError('目标不存在。', 404);
      if (new URL(request.url).searchParams.get('view') === 'source')
        return workSourceResponse(goal.chatSource?.sceneId || goal.sourceSceneId, goal.chatSource?.seq, headers);
      const projects = (await this.projects.list(endpoint)).filter(project => project.goalId === id);
      const scene = request.headers.get('X-Work-Scene');
      return Response.json({ ...goal, splits: data.splits?.filter(row => row.targetIds.includes(goal.id) && (canReadWorkScene(scene, row.sceneId))), work_url: `beings://work/${id}`, projects: projects.map(project => ({ ...project,
        tasks: data.items.filter(item => item.projectId === project.id).map(item => workTaskSummary(item, project.rules)),
      })) }, { headers });
    }
    if (id && request.method === 'DELETE') {
      const deleteProjects = new URL(request.url).searchParams.get('deleteProjects');
      if (deleteProjects !== null && deleteProjects !== 'true' && deleteProjects !== 'false')
        throw new AgentError('请选择是否同时删除关联的项目和任务。', 400);
      const snapshot = deleteProjects === 'true' ? await this.snapshot() : undefined;
      if (snapshot && snapshot.endpoint !== endpoint) throw new AgentError('Being 连接已变化，请重新打开事项。', 409);
      const activeRuns = this.activeRunRoots(snapshot?.tasks || []);
      const removeGoal = (projects: WorkProject[]) => this.items.update(endpoint, data => {
        const index = data.goals?.findIndex(row => row.id === id) ?? -1;
        if (index < 0) throw new AgentError('目标不存在。', 404);
        const linked = projects.filter(project => project.goalId === id && !data.removedProjects?.some(row => row.id === project.id));
        if (linked.length) this.removeProjects(endpoint, data, linked, true, activeRuns);
        data.goals!.splice(index, 1);
        (data.removedGoalIds ??= []).push(id);
      });
      // Keep goal association edits ordered with the ledger commit.
      if (deleteProjects === 'true') await this.projects.withProjects(endpoint, removeGoal);
      else await removeGoal([]);
      return Response.json({ id }, { headers });
    }
    if (request.method !== (id ? 'PATCH' : 'POST')) return new Response(null, { status: 405, headers });
    const body = await request.json();
    const sceneId = request.headers.get('X-Work-Scene');
    const ref = body?.sourceRef ?? body?.splitRef;
    const chatSource = sceneId && typeof ref === 'string' ? await this.resolveChatSource?.(endpoint, sceneId, ref, request.signal) : undefined;
    const goal = await this.items.saveGoal(endpoint, id, body, body?.splitRef === undefined ? undefined : { id: body.splitRef, sceneId }, sceneId || undefined, chatSource);
    const overview = new URL(request.url).searchParams.get('view') === 'overview';
    return Response.json(overview ? { id: goal.id, version: goal.version } : { ...goal, work_url: `beings://work/${goal.id}` }, { status: id ? 200 : 201, headers });
  }

  async detail(task: import('../../shared/types').SceneTask, endpoint: string) {
    return task.executor ? this.bridge!.read(task) : (await this.readDetails(endpoint, [task.id]))[0];
  }
  async context(id: string, signal?: AbortSignal, sceneId = '') {
    const endpoint = this.runtime().endpoint;
    if (!endpoint) throw new Error('请先连接 Being。');
    if (/^work_[0-9a-f-]{36}$/.test(id)) id = 'read-item ' + JSON.stringify({ item_id: id });
    if (id.startsWith('context ')) {
      const page = workCommandPayload(id.slice('context '.length));
      return this.contextPage(page.snapshot, page.offset, endpoint, sceneId);
    }
    if (id === 'plan') return workPlanningInstructions;
    const separator = id.indexOf(' ');
    const command = separator < 0 ? id : id.slice(0, separator);
    if (separator >= 0 && ['status', 'results', 'result', 'goal', 'project'].includes(command) && /[|<>&;]/.test(id))
      throw new AgentError('请在 portal_exec 中单独执行一条 @work 命令，移除管道、重定向和拼接的 shell 命令。', 400);
    if (id.startsWith('status ')) {
      const item = (await this.items.read(endpoint)).items.find(row => row.id === id.slice('status '.length));
      if (!item) throw new Error('事项任务不存在或不属于当前 Being。');
      return JSON.stringify(await this.itemStatus(endpoint, item, sceneId));
    }
    if (id === 'goals' || id.startsWith('goal ') || /^goal_[0-9a-f-]{36}$/.test(id)) {
      const goalId = command === 'goal' ? id.slice(separator + 1).trim() : id === 'goals' ? '' : id;
      const response = await this.handle(new Request(`beings://desktop/api/work/goals${goalId ? '/' + encodeURIComponent(goalId) : ''}`, {
        headers: { 'X-Being-Endpoint': endpoint, 'X-Work-Scene': sceneId }, signal,
      }));
      if (!response.ok) throw new Error(await response.text());
      return response.text();
    }
    if (command === 'help' || id === '--help') {
      const topic = id === '--help' ? '' : id.slice(command.length).trim();
      const syntax = '用 @work help <命令名> 查询单条用法。在 portal_exec 中单独执行一条 @work 命令，不加 shell 管道或重定向。写操作使用命令名 + JSON 对象，路径中的 :item_id 等占位符是必填字段。无参数命令直接调用。';
      const context = ['plan', 'progress', 'goals', 'goal <goal_id>', 'projects', 'project <project_id>', 'agents',
        'add-project {"name":"…","goal_id":"…","directory":"<绝对路径>","create_directory":true}; 选择已有目录时省略 create_directory，创建目录时父目录须已存在。完整访问下可直接登记工作区或已登记项目内的目录。',
        'attach-directory {"project_id":"…","directory":"<绝对路径>","create_directory":true}; 为无目录项目关联或新建目录，使用同一权限规则。',
        '<work_id> (task summary)', 'status <work_id> (dispatch receipt)', 'result <result_id>', 'results [work_id …]', 'context {snapshot,offset} (legacy)',
        'models {executor}', 'share {item_id} (status draft; send via Town only when requested)',
        'start-with-files {project_id,executor?,modelSelection?,message?}; user selects attachments in the client',
        'send-with-files {task_id,message?}', 'steer-with-files {task_id,message?}', 'sessions', 'recent-artifacts', 'contacts',
        'open-codex {task_id}', 'delivery-file {item_id,resultId,source} (preview link)', 'reveal-file {item_id,resultId,source}'];
      if (!topic) return JSON.stringify({ syntax, scene: workSceneInstructions, fallback: workFallbackInstructions, cli: "heart-portal work --help", commands: workCommands, context });
      if (Object.hasOwn(workCommands, topic)) return JSON.stringify({ syntax, commands: { [topic]: workCommands[topic] } });
      const entry = context.find(usage => usage.split(' ', 1)[0] === topic);
      if (entry) return JSON.stringify({ syntax, context: [entry], ...(topic === 'status' && {
        usage: 'status 是派发回执。latest_run 是此事项最近运行的状态；can_rerun 为 true 时可用新的 request_id 开新一轮。跨对话也用此查询，无需读取原会话日志。',
      }) });
      throw new AgentError('找不到事项命令「' + topic + '」的帮助。请用 @work help 查看命令与参数。', 400);
    }
    if (id === 'contacts') {
      const response = await this.contactDirectory(signal ?? new AbortController().signal);
      if (!response.ok) throw new Error(await response.text());
      return this.pagedContext(endpoint, id, await response.text(), sceneId);
    }
    if (['share', 'delivery-file', 'reveal-file'].includes(command)) {
      const input = workCommandPayload(id.slice(separator + 1));
      const data = await this.items.read(endpoint);
      const item = data.items.find(row => row.id === input.item_id);
      if (!item) throw new AgentError('工作不存在。', 404);
      if (command === 'share') return JSON.stringify({ work_url: `beings://work/${item.id}`, content: workStatusSummary(item) });
      if (!data.results.some(row => row.id === input.resultId && canReadWorkScene(sceneId, row.sceneId)))
        throw new AgentError('找不到指定的交付文件。', 404);
      const file = item.executions?.find(run => run.resultId === input.resultId)?.files?.find(file => file.source === input.source);
      if (!file) throw new AgentError('找不到指定的文件版本。', 404);
      return JSON.stringify(command === 'reveal-file' ? await this.revealFile(file.path) : { ...file, url: pathToFileURL(file.path).href });
    }
    if (['models', 'start-with-files', 'send-with-files', 'steer-with-files'].includes(command)) {
      const input = workCommandPayload(id.slice(separator + 1));
      const dataURL = async (file: File) => `data:${file.type};base64,${Buffer.from(await file.arrayBuffer()).toString('base64')}`;
      const transports = (origin: string | undefined) => workExecutors(endpoint, origin, (url, init) => this.native(new Request(url, { ...init, signal })), dataURL);
      if (command === 'models') {
        if (input.executor === 'internal') return JSON.stringify({ groups: [], usesConfiguredModel: true });
        const native = transports(sceneId);
        if (!Object.hasOwn(native, input.executor)) throw new AgentError('请选择可用的执行器。', 400);
        return this.pagedContext(endpoint, command, JSON.stringify({ groups: await native[input.executor].models(signal ?? new AbortController().signal) }), sceneId);
      }
      const snapshot = await this.snapshot();
      const starting = command === 'start-with-files';
      const task = starting ? undefined : snapshot.tasks.find(row => row.id === input.task_id);
      if (!starting && !task) throw new AgentError('执行会话不存在。', 404);
      const project = starting ? snapshot.projects.find(row => row.id === input.project_id) : undefined;
      if (starting && !project) throw new AgentError('请选择当前 Being 的事项项目。', 404);
      if (starting && !project?.directory) throw new AgentError('请先为项目关联文件夹。', 400);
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
      if (executor === 'internal') {
        const text = message || '请查看附图。';
        const resource = starting ? '/api/subagent/tasks' : steering ? `/api/subagent/tasks/${task!.id}/steer` : `/api/subagent/tasks/${task!.id}/messages`;
        const response = await this.handle(new Request('beings://desktop' + resource, {
          method: 'POST', headers: { 'X-Being-Endpoint': endpoint, 'X-Work-Scene': sceneId, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...(starting ? { brief: text, workdir: project!.directory, scene_id: sceneId } : { message: text }),
            attachments: await workPromptImages(files, dataURL) }), signal,
        }));
        if (!response.ok) throw new Error(await response.text());
        return response.text();
      }
      const adapter = transports(task?.sceneId || sceneId)[executor];
      if (starting) {
        const model = workModelSelection(input.modelSelection, executor);
        const nativeId = await adapter.start(project!.directory, message, model ?? undefined, files);
        return JSON.stringify({ task_id: agentTaskId(executor, nativeId) });
      }
      const latest = (await this.snapshot()).tasks.find(row => row.id === task!.id);
      if (!latest || ['queued', 'unknown'].includes(latest.status) || (latest.status === 'running') !== steering)
        throw new AgentError('运行状态已变化，请重新查看会话。', 409);
      if (steering) {
        const turn = executor === 'codex' ? (await this.detail(latest, endpoint)).turns?.at(-1)?.task.id.split(':')[1] : undefined;
        await adapter.steer(latest.nativeId!, message, files, turn);
      } else {
        const owner = snapshot.items?.find(item => item.runIds.includes(latest.id));
        const project = snapshot.projects.find(row => row.id === owner?.projectId);
        const goal = snapshot.goals?.find(row => row.id === project?.goalId);
        const planVersion = owner && workPlanVersionToken(owner.planHistory?.at(-1)?.version || 1, goal);
        await adapter.send(latest.nativeId!, message, { files, planVersion });
      }
      return JSON.stringify({ task_id: latest.id });
    }
    if (Object.hasOwn(workCommands, command)) {
      const spec = workCommands[command];
      const input = separator < 0 ? {} : workCommandPayload(id.slice(separator + 1));
      if (command === 'ask' && Object.hasOwn(input, 'id')) throw new AgentError('请用 task.answer 操作已有问题。', 400);
      if (command === 'answer' && !Object.hasOwn(input, 'id')) throw new AgentError('请在参数中提供要操作的问题 ID。', 400);
      let commandScene = sceneId;
      const acceptsSourceScene = spec.requiresScene || command === 'create' || command === 'create-goal';
      if (!commandScene && acceptsSourceScene && input.scene_id !== undefined) {
        if (typeof input.scene_id !== 'string' || !this.sceneIds().includes(input.scene_id)) throw new AgentError('请选择当前客户端对话。', 400);
        commandScene = input.scene_id;
      }
      // Dedicated Work tools may omit transport metadata. A saved confirmation
      // already owns its source scene; keep that association when applying it.
      if (!commandScene && acceptsSourceScene && typeof input.splitRef === 'string')
        commandScene = (await this.items.read(endpoint)).splits?.find(row => row.id === input.splitRef)?.sceneId || '';
      const body = { ...input };
      const pathname = spec.path.replace(/:(\w+)/g, (_match, key: string) => {
        const value = body[key];
        const valid = key === 'result_id' ? /^[a-zA-Z0-9_:-]{1,320}$/ : /^[a-zA-Z0-9_-]+$/;
        if (typeof value !== 'string' || !valid.test(value)) throw new AgentError('事项命令需要有效的 ' + key, 400);
        delete body[key];
        return encodeURIComponent(value);
      });
      if (spec.confirm) {
        const livePermissionMode = command === 'delete';
        if (!livePermissionMode || this.permissionMode() !== 'full-access') {
          const allowed = await this.confirmCommand(spec.confirm, JSON.stringify(input, null, 2), signal ?? new AbortController().signal, livePermissionMode);
          if (!allowed) return JSON.stringify({ cancelled: true });
        }
        if (signal?.aborted || this.runtime().endpoint !== endpoint) throw new Error('操作已取消或 Being 已切换。');
      }
      if (spec.requiresScene) body.scene_id = commandScene;
      if (command === 'link-project') { body.goalId = input.goal_id; delete body.goal_id; }
      if (command === 'project-rules' && Object.hasOwn(body, 'goalId')) throw new AgentError('请使用 link-project 变更项目所属目标。', 400);
      const url = new URL(pathname, 'beings://desktop');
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
        if (!response.ok) throw new Error(await response.text());
        if (command === 'create') return JSON.stringify({ ...await response.json(), next_step: workReviewerInstructions });
        if (command === 'run') return JSON.stringify({ ...await response.json(), ...workLink });
        if (command === 'start') return JSON.stringify({ ...await response.json(), next_step: workDispatchReply });
        const text = await response.text();
        return !spec.view && (spec.method === 'GET' || command === 'file-diff') ? this.pagedContext(endpoint, command, text, sceneId) : text;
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
      const results = data.results.filter(result => canReadWorkScene(sceneId, result.sceneId));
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
        const blockers = this.openBlockers(data).filter(row => canReadWorkScene(sceneId, row.sceneId));
        entries = items.map(item => {
          const latest = this.resultPage(data.results.filter(row => row.workItemId === item.id || item.runIds.includes(rootTaskId(row.taskId, runs)))).entries[0];
          return {
            pendingDecisions: blockers.filter(row => row.itemId === item.id).map(({ executor, reason, checkOnly }) => ({ executor, reason, checkOnly })),
            work_id: item.id, work_url: `beings://work/${item.id}`, title: item.title, stage: item.stage,
            result: (item.stage !== 'in_progress' || !item.activeRun) && latest && (canReadWorkScene(sceneId, latest.sceneId)) ? latest : null,
          };
        });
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
        const workspace = this.workspace();
        const root = workspace && await realpath(workspace).catch(() => undefined);
        const registered = await this.projects.registered(endpoint);
        const allowed = this.permissionMode() === 'full-access' && directoryProject(root ? [{ directory: root }, ...registered] : registered, prepared.directory);
        if (!allowed && !await this.confirmCommand(prepared.create ? '创建并登记事项项目目录' : '登记事项项目目录',
          prepared.directory, signal ?? new AbortController().signal, false)) return JSON.stringify({ cancelled: true });
      } else if (input.name === undefined) {
        directory = await this.chooseProject() || undefined;
        if (!directory && !signal?.aborted) return JSON.stringify({ cancelled: true });
      }
      if (signal?.aborted || this.runtime().endpoint !== endpoint) throw new Error('项目添加已取消或 Being 已切换。');
      const project = attach ? await this.projects.attachDirectory(endpoint, input.project_id, directory, prepared)
        : await this.projects.add(endpoint, { directory, name: input.name }, goalId, undefined, prepared);
      return JSON.stringify({ project, usage: project.directory ? '用返回的项目 ID 建待办，再派发任务。' : '用返回的项目 ID 建待办。派发前用 attach-directory 关联目录。' });
    }
    if (id.startsWith('directory ')) {
      const directory: unknown = JSON.parse(id.slice('directory '.length));
      if (typeof directory !== 'string' || !path.isAbsolute(directory)) throw new Error('项目目录无效。');
      const resolved = await realpath(directory);
      return JSON.stringify({ allowed: !!directoryProject(await this.projects.registered(endpoint), resolved) });
    }
    const snapshot = await this.snapshot(sceneId);
    if (command === 'open-codex') {
      const { task_id } = workCommandPayload(id.slice(separator + 1));
      const task = snapshot.tasks.find(row => row.id === task_id && row.executor === 'codex');
      if (!task?.nativeId) throw new AgentError('找不到当前事项中的 Codex 会话。', 404);
      await this.openCodexThread(task.nativeId);
      return JSON.stringify({ task_id });
    }
    if (id === 'recent-artifacts') return this.pagedContext(endpoint, id, JSON.stringify(snapshot.recentArtifacts || []), sceneId);
    if (id === 'sessions') return this.pagedContext(endpoint, id, JSON.stringify(snapshot.tasks.map(({ userMessage: _message, ...task }) => task)), sceneId);
    if (id === 'agents') return JSON.stringify(snapshot.agents);
    const usage = [
      '用 portal_work 查看目标、项目、任务、执行和交付命令。也可通过 portal_exec 执行 heart-portal work --help 或 @work cli --help。',
      '先用 project list 查授权目录，用 task create 登记任务，再用 run executors 和 run start 派发。派发成功后回复用户并结束当前轮。',
      workSceneInstructions,
      '内置执行器的 run 和 dispatch 支持 stop_on_error 和 ui_target。跨对话重跑前用 @work status <work_id> 查看 latest_run 和 can_rerun。',
      '已知事项 ID 先用 task.get 读摘要；需要执行、交付和日志时再用 run.list、delivery.for-task、delivery.get 或 run.history。需要判断本轮有哪些事情要处理时用 task.attention。',
      '同一次派发重试沿用 request_id；启动未确认时用 run.status。结构化读取的 next_cursor 作为同一操作的 cursor 续读，其余参数保持一致。',
    ].join('\n');
    if (!id || id === 'projects') return this.pagedContext(endpoint, id || 'overview', JSON.stringify({ agents: snapshot.agents, projects: snapshot.projects, items: id ? undefined : snapshot.items, tasks: id ? undefined : snapshot.tasks.map(({ userMessage: _message, ...task }) => task), usage }), sceneId);
    if (id.startsWith('project ')) {
      const project = snapshot.projects.find(project => project.id === id.slice('project '.length));
      if (!project) throw new Error('项目不存在或不属于当前 Being。');
      return this.pagedContext(endpoint, id, JSON.stringify({ project, goal: snapshot.goals?.find(goal => goal.id === project.goalId), items: snapshot.items?.filter(item => item.projectId === project.id), tasks: snapshot.tasks.filter(task => task.projectId === project.id).map(({ userMessage: _message, ...task }) => task), usage }), sceneId);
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
      children, tasks: chain, conversation });
    return this.pagedContext(endpoint, id, text, sceneId);
  }
  private pagedContext(endpoint: string, id: string, text: string, sceneId?: string) {
    if (text.length <= 12000) return text;
    for (const [key, saved] of this.contexts) if (saved.expires < Date.now() || saved.endpoint !== endpoint) this.contexts.delete(key);
    if (this.contexts.size >= 8) this.contexts.delete(this.contexts.keys().next().value!);
    const token = randomUUID();
    this.contexts.set(token, { endpoint, sceneId, taskId: id, text, expires: Date.now() + 600000 });
    return this.contextPage(token, 0, endpoint, sceneId);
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
  async handle(request: Request, launch?: LaunchTransport, fromDesktopView = false): Promise<Response> {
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
            const projects = snapshot.projects.filter(project => project.goalId === id).map(({ id, name }) => ({ id, name }));
            const ids = new Set(projects.map(project => project.id));
            return { id, version, title, outcome, status, acceptanceCriteria, projects, hasSource: !!(chatSource || sourceSceneId),
              progress: workCompletion(items.filter(item => ids.has(item.projectId))) };
          });
          return Response.json(goals, { headers });
        }
        const projects = new Map(snapshot.projects.map(({ id, name }) => [id, name]));
        const tasks = workTaskList(snapshot, workThreads(snapshot.tasks)).map(({
          id, title, description, stage, projectId, priority, labels, dueDate, parentId, updatedAt,
        }): PluginWorkTask => ({
          id, kind: id.startsWith('sub_') ? 'session' : 'item', title, description, stage,
          projectId, project: projects.get(projectId), priority, labels, dueDate, parentId, updatedAt,
        }));
        return Response.json(tasks, { headers });
      }
      if (url.pathname === '/api/work/attention') {
        if (request.method !== 'GET') return new Response(null, { status: 405, headers });
        const [data, projects] = await Promise.all([this.items.read(runtime.endpoint), this.projects.list(runtime.endpoint)]);
        const byProject = new Map(projects.map(project => [project.id, project]));
        const callerScene = request.headers.get('X-Work-Scene');
        const blockers = new Map(this.openBlockers(data).filter(row => canReadWorkScene(callerScene, row.sceneId)).map(row => [row.itemId, row.reason]));
        const entries = workAttentionItems(data.items).map(item => ({
          ...workTaskSummary(item, byProject.get(item.projectId)?.rules),
          projectId: item.projectId, project: byProject.get(item.projectId)?.name,
          sourceSceneId: item.launches?.at(-1)?.sceneId || item.sourceSceneId,
          latestResultId: workReviewExecution(item)?.resultId, reason: blockers.get(item.id), questions: item.questions?.filter(q => q.status !== 'answered'),
          deliveryVersion: item.executions?.filter(run => run.deliveryVersion).at(-1)?.deliveryVersion,
        }));
        if (overview) return Response.json(entries.map(({ id, title, stage, projectId, project, reason, deliveryVersion, questions }): PluginWorkAttention => ({
          id, title, stage, projectId, project, reason, deliveryVersion,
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
        if (request.method === 'GET') {
          const scene = request.headers.get('X-Work-Scene');
          return Response.json(this.openBlockers(await this.items.read(runtime.endpoint)).filter(row => canReadWorkScene(scene, row.sceneId)), { headers });
        }
        if (request.method === 'POST') return await this.answerBlocker(runtime.endpoint, request, headers);
        return new Response(null, { status: 405, headers });
      }
      if (agent) {
        const [, id, connect] = agent;
        if (!id && request.method === 'GET') {
          this.bridge?.invalidate();
          const [snapshot, external] = await Promise.all([this.readTasks(), this.bridge?.connections()]);
          const ready = !!snapshot.subagentReady;
          const internal: WorkAgentConnection = { id: 'internal', name: '内置 Subagent', available: ready, canExecute: ready,
            ...(ready ? {} : { diagnostic: 'unavailable', message: '请在模型设置中检查 Subagent 配置和 Portal 运行状态。' }) };
          return Response.json([internal, ...(external || [])], { headers });
        }
        if (!this.bridge) throw new AgentError('执行器连接服务尚未就绪。', 503);
        if (id && connect && request.method === 'POST') {
          await this.bridge.connect(id);
          this.onChanged?.(runtime.endpoint);
          return Response.json({ restartRequired: true }, { headers });
        }
        if (id && !connect && request.method === 'PATCH') {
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
        if (request.method !== 'PATCH') return new Response(null, { status: 405, headers });
        const [, id] = session;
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
        const rules = (await request.json()) as (WorkProjectRules & { directory?: unknown; goalId?: unknown; expectedGoalId?: unknown }) | null;
        if (rules && Object.hasOwn(rules, 'directory')) {
          return Response.json(await this.projects.attachDirectory(runtime.endpoint, id, rules.directory), { headers });
        }
        if (rules && Object.hasOwn(rules, 'goalId')) {
          if (typeof rules.goalId !== 'string' || (rules.expectedGoalId !== undefined && typeof rules.expectedGoalId !== 'string'))
            throw new AgentError('请选择有效的所属目标。', 400);
          const goalId = await this.projectGoal(runtime.endpoint, rules.goalId);
          const project = (await (overview ? this.projects.registered(runtime.endpoint) : this.projects.list(runtime.endpoint))).find(row => row.id === id)
            || (!overview && (await this.snapshot()).projects.find(row => row.id === id));
          if (!project) throw new AgentError('此项目尚未同步到事项。', 404);
          const saved = await this.projects.setGoal(runtime.endpoint, project, goalId || '', rules.expectedGoalId);
          return Response.json(overview ? { id: saved.id, goalId: saved.goalId } : saved, { headers });
        }
        const { agents, projects, portalWorkflowCallbacks } = await this.snapshot();
        if (!rules || typeof rules.executor !== 'string' || (rules.executor && !agents?.some(agent => agent.id === rules.executor)) ||
          (rules.instruction !== undefined && (typeof rules.instruction !== 'string' || rules.instruction.length > 1000)) ||
          (rules.portalCallback !== undefined && typeof rules.portalCallback !== 'boolean') || (rules.portalCallback && !rules.handoff) ||
          (rules.handoff !== undefined && (!rules.handoff || (rules.handoff.executor !== 'being' && !agents?.some(agent => agent.id === rules.handoff?.executor)) ||
            typeof rules.handoff.instruction !== 'string' || !rules.handoff.instruction.trim() || rules.handoff.instruction.length > 1000)))
          throw new AgentError('请选择可用的项目执行器，并填写审核指令。', 400);
        if ((rules.portalCallback || rules.handoff?.executor === 'being') && !portalWorkflowCallbacks) throw new AgentError('当前 Portal 版本不支持编排回执。', 503);
        const project = projects.find(row => row.id === id);
        if (!project) throw new AgentError('此项目尚未同步到事项。', 404);
        const saved = await this.projects.setRules(runtime.endpoint, project, {
          executor: rules.executor, instruction: rules.instruction?.trim() || undefined, handoff: rules.handoff && { executor: rules.handoff.executor, instruction: rules.handoff.instruction.trim() },
          portalCallback: rules.portalCallback || undefined,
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
            const catalog = (await this.bridge?.snapshot(selection.taskIds))?.projects || [];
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
        const projects = external?.projects || [];
        const removedDirs = new Set(data.removedProjects?.filter(row => row.directory).map(row => workDirectoryKey(row.directory)));
        const removedIds = new Set(projects.filter(project => removedDirs.has(workDirectoryKey(project.directory))).map(project => project.id));
        const projectIds = (await this.imports.reconcileProjects(runtime.endpoint, selection, codexProjectAliases(projects))).filter(id => !removedIds.has(id));
        const tasks = external?.tasks.filter(task => !managed.has(task.id)) || [];
        if (overview) return Response.json({ projectIds, taskIds, projects: projects.map(({ id, name, executor }) => ({ id, name, executor })),
          sessions: tasks.map(pluginWorkSession) } satisfies PluginWorkImports, { headers });
        return Response.json({ projectIds, taskIds, projects, tasks, agents: external?.agents || [] }, { headers });
      }
      if (!['GET', 'POST'].includes(request.method)) return new Response(null, { status: 405, headers });
      const resultPath = workResultPath.exec(url.pathname);
      if (resultPath) {
        if (request.method !== 'GET') return new Response(null, { status: 405, headers });
        const data = await this.items.read(runtime.endpoint);
        const scene = request.headers.get('X-Work-Scene');
        const result = data.results.find(row => row.id === decodeURIComponent(resultPath[1]) && (canReadWorkScene(scene, row.sceneId)));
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
        return Response.json(pluginWorkResult(result, data.items), { headers });
      }
      if (url.pathname === '/api/work/results' && request.method === 'GET') {
        const data = await this.items.read(runtime.endpoint);
        const scene = request.headers.get('X-Work-Scene');
        const results = data.results.filter(row => canReadWorkScene(scene, row.sceneId));
        if (view === 'summary') {
          const item = url.searchParams.get('item_id');
          if (item !== null && !data.items.some(row => row.id === item)) throw new AgentError('工作不存在。', 404);
          const rows = results.filter(row => row.deliveryVersion !== undefined && (item !== null ? row.workItemId === item : canReadWorkScene(scene, row.sceneId)))
            .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id)).map(workReadDelivery);
          return Response.json(workReadPage(rows, url.searchParams.get('cursor')), { headers });
        }
        const page = this.resultPage(results, url.searchParams.get('before'));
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
          return Response.json(overview ? projects.map(({ id, name, goalId, directory }): PluginWorkProject =>
            ({ id, name, goalId, hasDirectory: !!directory })) : projects, { headers });
        }
        const input = await request.json();
        const goalId = await this.projectGoal(runtime.endpoint, input?.goalId);
        try { return Response.json(await this.projects.add(runtime.endpoint, input, goalId), { status: 201, headers }); }
        catch (error) { if (error instanceof AgentError) throw error; return Response.json({ error: (error as Error).message }, { status: 400, headers }); }
      }
      const [, , , , id, action] = url.pathname.split('/');
      const readScene = request.method === 'GET' ? request.headers.get('X-Work-Scene') : null;
      // History reads must not wait for every executor's project/session discovery.
      if (id && request.method === 'GET' && !action) {
        const source = url.searchParams.get('view') === 'source';
        if (id.startsWith('agent_')) {
          const [selection, data] = await Promise.all([this.imports.read(runtime.endpoint), this.items.read(runtime.endpoint)]);
          if (!selection.taskIds.includes(id) && !managedNativeSessions(data).has(id))
            return Response.json({ error: '会话尚未导入。' }, { status: 404, headers });
          if (readScene != null) {
            const source = nativeSourceScenes(data).get(id) || (await this.bridge?.snapshot([id]))?.tasks.find(task => task.id === id)?.sceneId;
            if (!canReadWorkScene(readScene, source)) return Response.json({ error: '任务不存在。' }, { status: 404, headers });
          }
          if (source) return workSourceResponse(nativeSourceScenes(data).get(id), undefined, headers);
          const [, executor, nativeId] = /^agent_([^_]+)_(.+)$/.exec(id)!;
          const detail = await this.bridge!.adapter(executor).read(nativeId);
          if (view === 'log') return Response.json(workRunLogPage(detail, url.searchParams), { headers });
          if (overview) return pluginWorkHistory(detail, headers);
          const { records: _records, ...conversation } = detail;
          return Response.json(conversation, { headers });
        }
        const internal = await this.readTasks();
        const task = internal.tasks.find(task => task.id === id);
        if (internal.endpoint !== runtime.endpoint || !task || !canReadWorkScene(readScene, task.sceneId)) return Response.json({ error: '任务不存在。' }, { status: 404, headers });
        if (source) return workSourceResponse(task.sceneId, undefined, headers);
        const [detail] = await this.readDetails(runtime.endpoint, [id]);
        if (view === 'log') return Response.json(workRunLogPage(detail, url.searchParams), { headers });
        return overview ? pluginWorkHistory(detail, headers) : Response.json(detail, { headers });
      }
      if (!id && request.method === 'GET' && request.headers.get('Cache-Control') === 'no-cache') this.bridge?.invalidate();
      const snapshot = await this.snapshot(readScene);
      if (!id && request.method === 'GET') return Response.json(overview ? snapshot.tasks.map(pluginWorkSession) : snapshot, { headers });
      if (!id && request.method === 'POST') {
        const input = await request.clone().json();
        if (!input || typeof input.brief !== 'string' || !input.brief.trim() || input.brief.length > 16000 || typeof input.workdir !== 'string' || !path.isAbsolute(input.workdir) || typeof input.scene_id !== 'string' || !this.sceneIds().includes(input.scene_id) || Object.keys(input).some(key => !['brief', 'workdir', 'scene_id', 'executor', 'modelSelection', 'attachments', 'stop_on_error', 'ui_target'].includes(key))) return Response.json({ error: '请提供任务说明、项目目录和当前客户端对话。' }, { status: 400, headers });
        if (input.executor !== undefined && typeof input.executor !== 'string') return Response.json({ error: '执行器无效。' }, { status: 400, headers });
        if (input.stop_on_error !== undefined && (typeof input.stop_on_error !== 'boolean' || (input.executor && input.executor !== 'internal')))
          return Response.json({ error: 'stop_on_error 仅适用于内置执行器，值须为布尔值。' }, { status: 400, headers });
        if (input.ui_target !== undefined && (!['arco','none'].includes(input.ui_target) || (input.executor && input.executor !== 'internal')))
          return Response.json({ error: 'ui_target 仅适用于内置执行器，值须为 arco 或 none。' }, { status: 400, headers });
        const modelSelection = workModelSelection(input.modelSelection, input.executor);
        const workdir = await realpath(input.workdir).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new AgentError('工作目录不存在，请恢复项目目录后重试。', 404);
          if (error.code === 'EACCES' || error.code === 'EPERM') throw new AgentError('执行器无法访问工作目录，请检查目录权限。', 403);
          throw error;
        });
        if (!directoryProject(snapshot.projects, workdir)) return Response.json({ error: '请先添加此项目目录。' }, { status: 403, headers });
        if (input.executor && input.executor !== 'internal') {
          if (input.attachments !== undefined) return Response.json({ error: '请使用该执行器的原生接口发送附件。' }, { status: 400, headers });
          const submittedAt = Date.now();
          const receipt = await this.bridge!.start(input.executor, workdir, input.brief, modelSelection ?? undefined, launch?.onCreated).catch(error => {
            if (error instanceof JsonRpcError) launch?.onRejected?.();
            throw error;
          });
          await this.items.rememberNative(runtime.endpoint, receipt.task_id, { sceneId: input.scene_id, submittedAt, message: input.brief,
            planVersion: launch?.planVersion, goalRevision: launch?.goalRevision, deferCallback: launch?.deferCallback });
          return Response.json(receipt, { status: 201, headers });
        }
        // Explicit submission authorizes the imported directory for the internal runtime.
        const directoryKey = workDirectoryKey(workdir);
        const workspaceOwner = snapshot.items?.find(item => item.workspace && workDirectoryKey(item.workspace.directory) === directoryKey);
        const ownerProject = workspaceOwner ? snapshot.projects.find(row => row.id === workspaceOwner.projectId)
          : snapshot.projects.find(row => row.directory && workDirectoryKey(row.directory) === directoryKey);
        await this.projects.add(runtime.endpoint, { directory: ownerProject?.directory || workdir }, undefined, ownerProject?.id);
      }
      const task = snapshot.tasks.find(task => task.id === id);
      if (id && !task) return Response.json({ error: '任务不存在。' }, { status: 404, headers });
      const previewItem = url.searchParams.get('recoveryItem');
      if (previewItem !== null && (!fromDesktopView || !task || task.executor || request.method !== 'POST' || action !== 'messages'))
        throw new AgentError('这一轮已不能直接恢复，请在事项中查看。', 409);
      if (task && request.method === 'GET' && !action) return Response.json(await this.detail(task, runtime.endpoint), { headers });
      if (task && request.method === 'POST' && action === 'messages' && ['unknown', 'queued'].includes(task.status))
        throw new AgentError('请等执行状态明确后再续聊。', 409);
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
          if (input?.ui_target !== undefined) throw new AgentError('ui_target 仅适用于内置执行器。', 400);
          if (input?.attachments !== undefined) throw new AgentError('请使用执行器原生附件接口或事项的选文件命令。', 400);
          if (typeof input?.message !== 'string' || !input.message.trim() || input.message.length > 16000) return Response.json({ error: '请提供续聊内容。' }, { status: 400, headers });
          if (action === 'steer') {
            if (task.status !== 'running') throw new AgentError('这次运行已经结束，请改用续聊。', 409);
            await this.bridge!.steer(task, input.message);
          } else {
            await this.continueNative(runtime.endpoint, task, task.sceneId || request.headers.get('X-Work-Scene') || '', input.message, request);
          }
        }
        return Response.json({ task_id: id }, { headers });
      }
      if (request.method !== 'POST' || (id && !action)) return new Response(null, { status: 405, headers });
      const input = await request.json();
      delete input.executor;
      delete input.modelSelection;
      // Only the desktop Retry action or an explicit desktop continuation authorizes a window handoff.
      delete input.resume_window;
      if (fromDesktopView && process.platform === 'win32' && (action === 'retry' ||
          (action === 'messages' && typeof input.message === 'string' && /^(?:请?继续|continue)[。.!！]?$/iu.test(input.message.trim())))) {
        input.resume_window = true;
      }
      if (launch?.deferCallback) input.defer_callback = true;
      const continuing = task && (action === 'messages' || action === 'retry')
        ? rootTaskId(task.id, new Map(snapshot.tasks.map(row => [row.id, row]))) : undefined;
      if (!continuing) return await this.portalRequest(runtime, url.pathname, input, request.signal, headers, launch);
      return await this.withContinuation(runtime.endpoint, continuing, async (owner, goal) => {
        if (previewItem !== null) {
          const [state, latest] = await Promise.all([this.items.read(runtime.endpoint), this.readTasks()]);
          const item = state.items.find(row => row.id === previewItem);
          if (!input.resume_window || !item || owner?.id !== item.id || latest.endpoint !== runtime.endpoint ||
              windowRecoveryFor(item, request.headers.get('X-Work-Scene'), windowRecoveryRuns(latest.tasks)) !== id)
            throw new AgentError('这一轮已不能直接恢复，请在事项中查看。', 409);
        }
        const versions = action === 'retry' ? { planVersion: owner?.runPlans?.[task!.id], goalRevision: owner?.runGoals?.[task!.id] }
          : this.continuationVersions(owner, goal, request);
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
      });
    } catch (error) {
      if (error instanceof AgentError) return new Response(error.body, { status: error.status, headers: { ...headers, 'Content-Type': error.contentType } });
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
      return Response.json({ error: missing ? '当前 Portal 不支持事项续聊，请更新并重启 Portal。' : '事项请求失败，请检查 Portal 状态后重试。' }, { status: missing ? 503 : 502, headers });
    }
  }
}
