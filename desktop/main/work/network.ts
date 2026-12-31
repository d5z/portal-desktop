import { TOWN_ENABLED } from '../../shared/environment';
import { t } from '../locales/work';
import { pluginWorkGoals, pluginWorkTasks } from './plugin-views';
import path from 'node:path';
import { isActiveTaskStatus } from '../../shared/subagent/tasks';
import type { SceneTask, SceneTaskSnapshot, SubagentTaskDetail } from '../../shared/subagent/tasks';
import type { LocalFileRevealResult } from '../../shared/files/local';
import type { WorkModelGroup } from '../../shared/work/types';
import {
  workRunOwner,
  workRunScene,
  workReviewing,
  workAttentionItems,
  workPlanVersionHeader,
  workPreparationIdHeader,
  workTurnIdHeader,
  workReviewExecution,
  type WorkChatSource,
  type WorkFailureTarget,
  type WorkResult,
} from '../../shared/work/domain';
import { subagentUploadPath } from '../../shared/work/attachments';
import { workItemId, workRequestIdPattern, workResultPath } from '../../shared/work/location';
import type { WorkItems } from './items';
import { migrateWorkDirectories } from './migration';
import type { AgentBridge } from '../agent-bridge/registry';
import { AgentError, agentTaskId } from '../agent-bridge/protocol';
import type { AgentSessionLaunch } from '../agent-bridge/types';
import type { PluginWorkAttention } from '../../../plugins/sdk';
import { pluginWorkAccessHeader } from '../../shared/plugins/manifest';
import { workSnapshot, taskDetail } from './queries/snapshot';
import {
  withCurrentLaunch,
  workTaskSummary,
  taskReadPage,
  sceneProgress,
  openBlockers,
} from './queries/tasks';
import { runResultPhase } from './runs/collection';
import {
  pendingTurn,
  recordContinuation,
  withContinuation,
  followUpMessage,
  continuationVersions,
} from './runs/continuation';
import { itemRequest } from './routes/items';
import { goalRequest, projectRequest, projectListRequest } from './routes/projects';
import { answerBlocker } from './routes/blockers';
import { portalRequest } from './portal';
import { workContext } from './context';
import { executionDirectory } from './runs/sessions';
import { sessionRequest, subagentRequest } from './routes/sessions';
import { type WorkEndpoint, workErrorResponse, WorkState } from './runtime';
import { agentRequest, importRequest } from './routes/agents';
import { resultRequest } from './routes/results';

const workSessionPath =
  /^\/api\/work\/sessions\/((?:sub_|agent_)[a-zA-Z0-9_-]{1,160})(?:\/(open|track))?$/;
const workGoalPath = /^\/api\/work\/goals(?:\/(goal_[0-9a-f-]{36}))?$/;
const workProjectPath = /^\/api\/subagent\/projects(?:\/[a-zA-Z0-9_-]{1,160})?$/;
const workAgentPath =
  /^\/api\/work\/agents(?:\/([a-z][a-z0-9-]*)(?:\/(connect|install|upgrade|source|models|login|choose-executable|reset-executable))?)?$/;

const workPaths = new Set([
  subagentUploadPath,
  '/api/work/attention',
  '/api/work/progress',
  '/api/work/blockers',
  '/api/work/imports',
]);
const workResources = [
  workAgentPath,
  workSessionPath,
  workGoalPath,
  workProjectPath,
  workResultPath,
  ...(TOWN_ENABLED ? [/^\/api\/work\/items\/work_[0-9a-f-]+\/assignee$/] : []),
  new RegExp(`^/api/work/items/work_[0-9a-f-]+/run-groups(?:/${workRequestIdPattern})?$`),
  /^\/api\/work\/(?:items(?:\/(?:batch|order|plan)|\/work_[0-9a-f-]+(?:\/(?:dispatch|runs|results|notes|artifacts|artifact-source|automation|goals|acceptance|retry-archive|review-start|criteria|questions|file-diff|file-copy))?)?|results(?:\/read)?)$/,
  /^\/api\/subagent\/tasks(?:\/(?:sub_|agent_)[a-zA-Z0-9_-]{1,160}(?:\/(?:messages|cancel|steer|retry))?)?$/,
];

/** Work reads the existing ledger; writes go to the selected Portal's bounded HTTP API. */
export class WorkNetwork {
  private agents?: AgentBridge;
  get bridge() {
    return this.agents;
  }
  set bridge(bridge: AgentBridge | undefined) {
    if (this.agents?.nativeRequests) this.agents.nativeRequests.owner = undefined;
    this.agents = bridge;
    if (!bridge?.nativeRequests) return;
    bridge.nativeRequests.owner = async (taskId) => {
      const { endpoint } = this.state.current();
      if (!endpoint) return;
      const { items } = await this.state.items.read(endpoint);
      if (this.state.current().endpoint !== endpoint) return;
      // A native process can ask before start() has returned its first turn receipt.
      const owner = items.find(
        (item) =>
          item.stage !== 'done' &&
          item.stage !== 'cancelled' &&
          (item.activeRun?.taskId === taskId ||
            item.launches?.some(
              ({ status, recovery }) =>
                status === 'starting' &&
                recovery?.nativeId &&
                agentTaskId(recovery.executor, recovery.nativeId) === taskId,
            )),
      );
      if (owner) return { endpoint, itemId: owner.id };
    };
  }
  subagentModels?: (purpose: 'list' | 'validate') => Promise<WorkModelGroup[]>;
  useGatewayDefault?: () => boolean;
  resolveChatSource?: (
    endpoint: string,
    sceneId: string,
    reference: string | undefined,
    signal: AbortSignal,
  ) => Promise<WorkChatSource | undefined>;
  onChanged?: (endpoint: string) => void;
  onRunFailed?: (endpoint: string, sceneId: string, target: WorkFailureTarget) => void;
  onBlockersChanged?: (endpoint: string, newRequest: boolean) => void;
  readTasks!: () => Promise<SceneTaskSnapshot>;
  onAccessTaskEnded?: (endpoint: string, id: string) => void;
  approvalWaitSince?: (endpoint: string, taskId: string) => number | undefined;
  readDetails!: (endpoint: string, ids: string[]) => Promise<SubagentTaskDetail[]>;
  contactDirectory?: (signal: AbortSignal) => Promise<Response>;
  openNativeSession?: (launch: Extract<AgentSessionLaunch, { kind: 'codex' }>) => Promise<void>;
  revealFile!: (file: string) => Promise<LocalFileRevealResult>;
  chooseFiles!: (mode: 'file' | 'image', title: string) => Promise<File[]>;
  confirmCommand!: (
    title: string,
    detail: string,
    signal: AbortSignal,
    followsPortal: boolean,
    sceneId?: string,
  ) => Promise<boolean>;
  chooseProject!: () => Promise<string | null>;
  chooseAgentExecutable?: (name: string) => Promise<string | null>;
  sceneIds: () => string[] = () => [];
  chatSending: () => boolean = () => false;
  private readonly state: WorkState;
  private mutations = 0;
  private workspacePaused = false;

  async pauseForWorkspaceChange() {
    const ctx = this.state;
    if (this.workspacePaused || this.mutations || ctx.startingItems.size || ctx.runRequests.busy)
      throw new AgentError(t('workspaceBusy'), 409);
    this.workspacePaused = true;
    const release = () => {
      this.workspacePaused = false;
    };
    try {
      await Promise.all(ctx.resultJobs.values());
      const { endpoint } = ctx.current();
      const data = await ctx.items.readAfterWrites(endpoint);
      const internal = await this.readTasks();
      const native = data.pending.length
        ? await this.bridge?.selectedTasks(
            data.pending.map((entry) => entry.taskId),
            { strict: true },
          )
        : [];
      const active = [...internal.tasks, ...(native || [])].filter((task) =>
        isActiveTaskStatus(task.status),
      );
      if (active.length) throw new AgentError(t('workspaceActive', { count: active.length }), 409);
      if (
        ctx.startingItems.size ||
        ctx.runRequests.busy ||
        (internal.endpoint && internal.endpoint !== endpoint)
      )
        throw new AgentError(t('workspaceBusy'), 409);
      // Collect finished files while the old paths and executor are still available.
      // Publishing is separate because it can dispatch queued tasks.
      if (endpoint) await runResultPhase(ctx, ctx.current(), 'collect');
      ctx.checkRequest(endpoint);
      return release;
    } catch (error) {
      release();
      throw error;
    }
  }

  async migrateWorkspace(endpoint: string, from: string, to: string) {
    const { items, projects } = this.state;
    const previous = projects.managedRoot(endpoint, from);
    const next = projects.managedRoot(endpoint, to);
    await items.update(
      endpoint,
      async (data) => {
        await migrateWorkDirectories(data, previous, next);
        await projects.rememberMigration(endpoint, from, to);
      },
      false,
    );
  }

  constructor(
    private shellURL: () => string,
    current: () => WorkEndpoint,
    fetcher: typeof fetch = fetch,
    projectDirectory = path.join(current().directory, 'work-projects'),
  ) {
    this.state = new WorkState(this, current, fetcher, projectDirectory);
  }

  snapshot() {
    return workSnapshot(this.state);
  }

  async approvalData(endpoint: string, includeProjects: boolean) {
    const data = await this.state.items.read(endpoint);
    const projects = includeProjects ? await this.state.projects.list(endpoint, data) : undefined;
    return { items: data.items, goals: data.goals, results: data.results, projects };
  }

  async approvalContext(endpoint: string, taskId: string) {
    const { items, pending } = await this.state.items.read(endpoint);
    if (workItemId.test(taskId))
      return { taskTitle: items.find((item) => item.id === taskId)?.title };
    const owner = workRunOwner(items, taskId);
    return {
      accessTask:
        owner && owner.stage !== 'done' && owner.stage !== 'cancelled' ? owner.id : taskId,
      taskTitle: owner?.title,
      sceneId:
        pending.findLast((run) => run.taskId === taskId)?.sceneId ??
        (owner && workRunScene(owner, taskId)),
    };
  }

  detail(
    task: Pick<SceneTask, 'id' | 'executor' | 'nativeId'>,
    endpoint: string,
    results?: WorkResult[],
  ) {
    return taskDetail(this.state, task, endpoint, results);
  }

  async checkWorkdir(endpoint: string, args: string) {
    const { projects, current } = this.state;
    if (!endpoint || current().endpoint !== endpoint) throw new AgentError(t('beingChanged'), 409);
    return JSON.stringify(await projects.checkWorkdir(endpoint, JSON.parse(args)));
  }

  context(id: string, signal?: AbortSignal, sceneId?: string, workInput?: Record<string, unknown>) {
    return workContext(this.state, id, signal, sceneId, workInput);
  }

  async prepareSessionDirectory(
    endpoint: string,
    sceneId: string,
    executor: string,
    projectId?: string,
  ) {
    if (
      !endpoint ||
      endpoint !== this.state.current().endpoint ||
      !this.sceneIds().includes(sceneId)
    )
      throw new AgentError(t('sourceChanged'), 409);
    if (this.workspacePaused) throw new AgentError(t('workspaceBusy'), 409);
    this.mutations++;
    try {
      const snapshot = await this.snapshot();
      if (
        !snapshot.agents?.some(
          (agent) => agent.id === executor && agent.available && agent.canExecute !== false,
        )
      )
        throw new AgentError(t('executorUnavailable'), 409);
      if (endpoint !== this.state.current().endpoint) throw new AgentError(t('beingChanged'), 409);
      if (projectId !== undefined) {
        const project = snapshot.projects.find((row) => row.id === projectId);
        if (!project || project.directory || !/^proj_[0-9a-f-]{36}$/.test(project.id))
          throw new AgentError(t('projectMissing'), 409);
      }
      return await this.state.projects.allocateExecutionDirectory(endpoint, projectId);
    } finally {
      this.mutations--;
    }
  }

  saveSplit(...args: Parameters<WorkItems['saveSplit']>) {
    return this.state.items.saveSplit(...args);
  }

  async collectResults() {
    const runtime = this.state.current();
    if (!runtime.endpoint || this.workspacePaused) return;
    await runResultPhase(this.state, runtime, 'collect');
    if (!this.workspacePaused) await runResultPhase(this.state, runtime, 'publishResults');
  }

  matches(pathname: string) {
    return workPaths.has(pathname) || workResources.some((resource) => resource.test(pathname));
  }

  private responseHeaders(request: Request) {
    const shell = new URL(this.shellURL());
    const origin = `${shell.protocol}//${shell.host}`;
    const source = request.headers.get('Origin');
    if (source && source !== origin) return;
    return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin', 'Cache-Control': 'no-store' };
  }

  nativeHost(host: string) {
    return this.bridge?.hasNative(host) || false;
  }
  async native(request: Request): Promise<Response> {
    const ctx = this.state;
    const headers = this.responseHeaders(request);
    if (!headers) return new Response(null, { status: 403 });
    if (request.method === 'OPTIONS')
      return new Response(null, {
        status: 204,
        headers: {
          ...headers,
          'Access-Control-Allow-Methods': 'POST',
          'Access-Control-Allow-Headers': `Content-Type, X-Being-Endpoint, X-Work-Scene, ${workPlanVersionHeader}, ${workTurnIdHeader}, ${workPreparationIdHeader}`,
        },
      });
    const url = new URL(request.url);
    const resource = url.hostname + url.pathname;
    // A departed Being can only return its own unconsumed Codex writer.
    const release = resource === 'codex/thread/unsubscribe';
    const endpoint = request.headers.get('X-Being-Endpoint');
    if (!endpoint || (!release && endpoint !== ctx.current().endpoint))
      return new Response(null, { status: 409, headers });
    if (request.method !== 'POST') return new Response(null, { status: 405, headers });
    if (this.workspacePaused && !release)
      return Response.json({ error: t('workspaceBusy') }, { status: 409, headers });
    this.mutations++;
    try {
      const sceneId = request.headers.get('X-Work-Scene');
      const adapter = this.bridge!.adapter(url.hostname);
      if (
        resource === 'codex/thread/start' ||
        resource === 'deepseek/api/workspace/create' ||
        resource === 'codex/project/create'
      ) {
        const input = await request.clone().json();
        const directories =
          resource === 'codex/project/create' && Array.isArray(input?.roots)
            ? input.roots.map((root: { path?: unknown }) => root?.path)
            : [
                resource === 'codex/thread/start'
                  ? input?.cwd
                  : input?.payload?.args?.request?.path,
              ];
        if (
          !directories.length ||
          directories.some(
            (folder: unknown) => typeof folder !== 'string' || !path.isAbsolute(folder),
          )
        )
          throw new AgentError(t('absoluteWorkdirRequired'), 400);
        for (const folder of directories) {
          const resolved = await executionDirectory(ctx, endpoint, folder);
          if (resource === 'codex/project/create' && ctx.projects.isManagedDirectory(resolved))
            throw new AgentError(t('defaultFolderNotProject'), 403);
        }
      }
      if (!release && ctx.current().endpoint !== endpoint)
        throw new AgentError(t('beingChanged'), 409);
      const response = await adapter.native!(request, {
        checkRequest: () => ctx.checkRequest(endpoint, request.signal),
        created: async (nativeId) => {
          await ctx.items.rememberNative(endpoint, agentTaskId(adapter.id, nativeId));
        },
        turn: async (nativeId, content, submit) => {
          const root = agentTaskId(adapter.id, nativeId);
          return withContinuation(ctx, endpoint, root, async (continuation) => {
            const { owner } = continuation;
            const versions = continuationVersions(continuation, request);
            // Removing a chat does not detach its native session from the task.
            const localScene = sceneId && this.sceneIds().includes(sceneId) ? sceneId : '';
            if (!owner && !localScene) return (await submit()).response;
            if (owner) {
              if (!Array.isArray(content) || !content.length)
                throw new AgentError(t('enterAFollowUpMessage'), 400);
              const prompt = await followUpMessage(ctx, endpoint, continuation, root, content);
              versions.deliveryDirectory = prompt.deliveryDirectory;
            }
            ctx.checkRequest(endpoint, request.signal);
            const submittedAt = Date.now();
            const { response, receipt } = await submit();
            if (receipt && response.ok) {
              await recordContinuation(ctx, endpoint, root, root, versions, {
                taskId: root,
                sceneId: localScene || (owner && workRunScene(owner, root)) || '',
                submittedAt,
                message: '',
                ...pendingTurn(root, receipt),
              });
            }
            return response;
          });
        },
      });
      this.bridge!.invalidate();
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: {
          ...headers,
          'Content-Type': response.headers.get('content-type') || 'application/json',
        },
      });
    } catch (error) {
      return error instanceof AgentError
        ? new Response(error.body, {
            status: error.status,
            headers: { ...headers, 'Content-Type': error.contentType },
          })
        : Response.json({ error: (error as Error).message }, { status: 502, headers });
    } finally {
      this.mutations--;
    }
  }

  async handle(request: Request, source?: 'desktop'): Promise<Response> {
    const ctx = this.state;
    const headers = this.responseHeaders(request);
    if (!headers) return new Response(null, { status: 403 });
    const url = new URL(request.url);
    if (!this.matches(url.pathname)) return new Response(null, { status: 404, headers });
    if (request.method === 'OPTIONS')
      return new Response(null, {
        status: 204,
        headers: {
          ...headers,
          'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE',
          'Access-Control-Allow-Headers': `Cache-Control, Content-Type, X-Being-Endpoint, X-Work-Scene, ${workPlanVersionHeader}, ${pluginWorkAccessHeader}`,
        },
      });
    const runtime = ctx.current();
    const agent = workAgentPath.exec(url.pathname);
    if (
      (!runtime.endpoint && !agent) ||
      request.headers.get('X-Being-Endpoint') !== runtime.endpoint
    )
      return Response.json({ error: t('connectionChanged') }, { status: 409, headers });
    const mutation = request.method !== 'GET';
    if (mutation && this.workspacePaused)
      return Response.json({ error: t('workspaceBusy') }, { status: 409, headers });
    if (mutation) this.mutations++;
    try {
      if (url.pathname === subagentUploadPath) {
        if (request.method !== 'POST') return new Response(null, { status: 405, headers });
        const scene = url.searchParams.get('scene_id') || '';
        if (!this.sceneIds().includes(scene))
          throw new AgentError(t('currentConversationRequired'), 400);
        if (request.headers.get('Content-Type') !== 'application/octet-stream' || !request.body)
          throw new AgentError(t('uploadAttachmentsAsBinaryData'), 415);
        const executor = url.searchParams.get('executor');
        if (executor !== null) {
          const agent = await this.bridge?.descriptor(executor);
          if (
            !agent?.available ||
            agent.canExecute === false ||
            this.bridge?.hasNative(executor) ||
            !agent.capabilities?.attachments ||
            (agent.capabilities.attachments === 'image' && !url.searchParams.has('mediaType'))
          )
            throw new AgentError(t('executorAttachmentsUnsupported'), 409);
          const receipt = await ctx.uploads.upload(
            runtime.endpoint,
            scene,
            executor,
            url.searchParams,
            request,
          );
          ctx.checkRequest(runtime.endpoint, request.signal);
          return Response.json(receipt, { headers });
        }
        return await portalRequest(
          ctx,
          runtime,
          url.pathname + url.search,
          request.body,
          request.signal,
          headers,
        );
      }
      const view = url.searchParams.get('view');
      const overview = view === 'overview';
      if (
        view === 'summary' &&
        request.method === 'GET' &&
        ['/api/work/items', '/api/work/attention'].includes(url.pathname)
      ) {
        return Response.json(
          await taskReadPage(
            ctx,
            request,
            runtime.endpoint,
            url.searchParams,
            url.pathname.endsWith('/attention'),
          ),
          { headers },
        );
      }
      if (
        overview &&
        request.method === 'GET' &&
        (url.pathname === '/api/work/goals' || url.pathname === '/api/work/items')
      ) {
        const snapshot = await workSnapshot(ctx);
        if (snapshot.endpoint !== runtime.endpoint || ctx.current().endpoint !== runtime.endpoint)
          throw new AgentError(t('connectionChanged'), 409);
        const rows =
          url.pathname === '/api/work/goals'
            ? pluginWorkGoals(snapshot)
            : pluginWorkTasks(snapshot);
        return Response.json(rows, { headers });
      }
      if (url.pathname === '/api/work/attention') {
        if (request.method !== 'GET') return new Response(null, { status: 405, headers });
        const [data, projects] = await Promise.all([
          ctx.items.read(runtime.endpoint),
          ctx.projects.list(runtime.endpoint),
        ]);
        const byProject = new Map(projects.map((project) => [project.id, project]));
        const blockers = new Map(openBlockers(data, projects).map((row) => [row.itemId, row]));
        const entries = workAttentionItems(
          data.items.map((item) => {
            const row = withCurrentLaunch(ctx, runtime.endpoint, item);
            const issue = blockers.get(item.id);
            if (!issue) return row;
            return issue.checkOnly
              ? { ...row, check: { reason: issue.reason } }
              : { ...row, reason: issue.reason, inputRequest: issue.inputRequest };
          }),
        ).map((item) => {
          const delivery = workReviewExecution(item);
          return {
            ...workTaskSummary(item, byProject.get(item.projectId)?.rules),
            project: byProject.get(item.projectId)?.name,
            sourceSceneId: workRunScene(item),
            latestResultId: delivery?.resultId,
            reviewing: workReviewing(item, data.items) || undefined,
            reason: item.reason,
            inputRequest: item.inputRequest,
            check: item.check,
            questions: item.questions?.filter(
              (q): q is typeof q & { status: 'open' | 'deferred' } =>
                q.status !== 'answered' && !q.resume?.native?.expired,
            ),
            deliveryVersion: delivery?.deliveryVersion,
          };
        });
        if (overview)
          return Response.json(
            entries.map(
              ({
                id,
                title,
                stage,
                projectId,
                goalIds,
                project,
                reason,
                check,
                deliveryVersion,
                questions,
              }): PluginWorkAttention => ({
                id,
                title,
                stage,
                projectId,
                goalIds,
                project,
                reason: reason ?? check?.reason,
                deliveryVersion,
                questions: questions?.map(({ id, prompt, options, status }) => ({
                  id,
                  prompt,
                  options,
                  status,
                })),
              }),
            ),
            { headers },
          );
        return Response.json(entries, { headers });
      }
      const local =
        source === 'desktop' ||
        request.headers.get('Origin') === headers['Access-Control-Allow-Origin'];
      if (url.pathname === '/api/work/progress') {
        if (request.method !== 'GET') return new Response(null, { status: 405, headers });
        const scene = request.headers.get('X-Work-Scene');
        return Response.json(await sceneProgress(ctx, runtime.endpoint, scene, local), { headers });
      }
      if (url.pathname === '/api/work/blockers') {
        if (request.method === 'GET') {
          const scene = request.headers.get('X-Work-Scene');
          const data = await ctx.items.read(runtime.endpoint);
          const projects = data.goals?.length
            ? await ctx.projects.list(runtime.endpoint, data)
            : [];
          const rows = openBlockers(data, projects);
          return Response.json(
            scene === null ? rows : rows.filter((row) => row.sceneId === scene),
            { headers },
          );
        }
        if (request.method === 'POST')
          return await answerBlocker(ctx, runtime.endpoint, request, headers);
        return new Response(null, { status: 405, headers });
      }
      if (agent) {
        return await agentRequest(ctx, request, runtime, headers, agent, local);
      }
      const goal = workGoalPath.exec(url.pathname);
      if (goal) return await goalRequest(ctx, request, runtime.endpoint, goal[1], headers);
      if (url.pathname.startsWith('/api/work/items'))
        return await itemRequest(ctx, request, url.pathname, runtime.endpoint, headers, local);
      const session = workSessionPath.exec(url.pathname);
      if (session) return await sessionRequest(ctx, request, runtime, headers, session);
      if (url.pathname.startsWith('/api/subagent/projects/'))
        return await projectRequest(ctx, request, runtime, headers, url);
      if (url.pathname === '/api/work/imports')
        return await importRequest(ctx, request, runtime, headers, overview);
      if (!['GET', 'POST'].includes(request.method))
        return new Response(null, { status: 405, headers });
      if (url.pathname.startsWith('/api/work/results'))
        return await resultRequest(ctx, request, runtime, headers, url, view);
      if (url.pathname === '/api/subagent/projects')
        return await projectListRequest(ctx, request, runtime, headers, overview);
      return await subagentRequest(ctx, request, runtime, headers, url);
    } catch (error) {
      return workErrorResponse(error, headers);
    } finally {
      if (mutation) this.mutations--;
    }
  }
}
