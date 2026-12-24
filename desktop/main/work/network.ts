import { WorkCallbacks, notificationGroup } from './callback-scope';
import { claimHistory, type ReviewHistoryLink } from './legacy';
import { realpath } from 'node:fs/promises';
import { WorkPermissions, type WorkReview, type SandboxRequest } from './permissions';
import { t } from '../locales/work';
import { t as sharedText } from '../../shared/locales/work';
import { pluginWorkGoals, pluginWorkTasks } from './plugin-views';
import path from 'node:path';
import { isActiveTaskStatus } from '../../shared/subagent/tasks';
import type { SceneTask, SceneTaskSnapshot, SubagentTaskDetail } from '../../shared/subagent/tasks';
import type { LocalFileRevealResult } from '../../shared/files/local';
import type { PermissionMode } from '../../shared/security';
import type { WorkModelGroup } from '../../shared/work/types';
import {
  workDirectoryKey,
  workRunOwner,
  workRunScene,
  workReviewing,
  workAttentionItems,
  workPlanVersionHeader,
  workReviewExecution,
  type WorkChatSource,
  type WorkResult,
} from '../../shared/work/domain';
import { subagentUploadPath } from '../../shared/work/attachments';
import { workRequestIdPattern, workResultPath } from '../../shared/work/location';
import type { WorkItems } from './items';
import { checkWorkDirectories, migrateWorkDirectories } from './migration';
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
  /^\/api\/work\/agents(?:\/([a-z][a-z0-9-]*)(?:\/(connect|install|models))?)?$/;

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
  new RegExp(`^/api/work/items/work_[0-9a-f-]+/run-groups(?:/${workRequestIdPattern})?$`),
  /^\/api\/work\/(?:items(?:\/(?:batch|order|plan)|\/work_[0-9a-f-]+(?:\/(?:dispatch|runs|results|notes|artifacts|automation|assignee|goals|acceptance|review-start|criteria|questions|file-diff|file-copy))?)?|results(?:\/read)?)$/,
  /^\/api\/subagent\/tasks(?:\/(?:sub_|agent_)[a-zA-Z0-9_-]{1,160}(?:\/(?:messages|cancel|steer|retry|pause))?)?$/,
];

/** Work reads the existing ledger; writes go to the selected Portal's bounded HTTP API. */
export class WorkNetwork {
  readonly callbacks = new WorkCallbacks();
  callbackSubmission(id: string, scene: string) {
    return this.callbacks.resolve(id, scene, (owner) => this.isCurrentRuntime(owner));
  }
  // Only the authenticated engine can supply this metadata. The ledger may
  // still be one poll behind the notification. Collect without publishing.
  async bindCompletion(id: string, scene: string, completion: { taskId: string; subject: string }) {
    const ctx = this.state;
    const owner = ctx.current();
    if (
      !owner.endpoint ||
      !owner.subject ||
      owner.subject !== completion.subject ||
      this.workspacePaused
    )
      throw new AgentError(t('connectionChanged'), 409);
    const { taskId } = completion;
    let data = await ctx.items.read(owner.endpoint);
    if (!data.results.some((row) => row.id === taskId)) {
      await runResultPhase(ctx, owner, 'collect');
      data = await ctx.items.readAfterWrites(owner.endpoint);
    }
    const result = data.results.find((row) => row.id === taskId && row.taskId === taskId);
    if (
      !result ||
      result.sceneId !== scene ||
      result.executor !== 'internal' ||
      result.status === 'cancelled' ||
      result.internalCallback === 'suppressed' ||
      result.archivedSession ||
      result.deferCallback ||
      ctx !== this.state ||
      this.workspacePaused ||
      !this.isCurrentRuntime(owner)
    )
      throw new AgentError(t('connectionChanged'), 409);
    this.callbacks.register(
      owner,
      {
        notification: true,
        scene,
        taskId,
        resultId: result.id,
        group: notificationGroup(data.items, result),
      },
      id,
    );
    const scope = this.callbackSubmission(id, scene);
    if (!scope || !('notification' in scope.event) || scope.event.taskId !== taskId)
      throw new AgentError(t('connectionChanged'), 409);
  }
  bridge?: AgentBridge;
  internalExecutionEnabled?: () => Promise<boolean>;
  setInternalExecution?: (endpoint: string, enabled: boolean) => Promise<void>;
  takeTaskWorkspace?: (
    taskId: string,
    key: string,
  ) => { path: string; object: string; revision: number; subject: string } | undefined;
  subagentModels?: () => Promise<WorkModelGroup[]>;
  resolveChatSource?: (
    endpoint: string,
    sceneId: string,
    reference: string | undefined,
    signal: AbortSignal,
  ) => Promise<WorkChatSource | undefined>;
  onChanged?: (endpoint: string) => void;
  onBlockersChanged?: (endpoint: string, newRequest: boolean) => void;
  readTasks!: () => Promise<SceneTaskSnapshot>;
  readDetails!: (endpoint: string, ids: string[]) => Promise<SubagentTaskDetail[]>;
  contactDirectory!: (signal: AbortSignal) => Promise<Response>;
  openNativeSession?: (launch: Extract<AgentSessionLaunch, { kind: 'codex' }>) => Promise<void>;
  revealFile!: (file: string) => Promise<LocalFileRevealResult>;
  chooseFiles!: (mode: 'file' | 'image', title: string) => Promise<File[]>;
  permissionMode: () => PermissionMode = () => 'supervised';
  confirmCommand!: (
    title: string,
    detail: string,
    signal: AbortSignal,
    livePermissionMode?: boolean,
    sceneId?: string,
    deleteCount?: number,
  ) => Promise<boolean>;
  chooseProject!: () => Promise<string | null>;
  sceneIds: () => string[] = () => [];
  chatSending: () => boolean = () => false;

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

  async checkWorkspaceMigration(endpoint: string, from: string, to: string) {
    const { items, projects } = this.state;
    await checkWorkDirectories(
      await items.readAfterWrites(endpoint),
      projects.managedRoot(endpoint, from),
      projects.managedRoot(endpoint, to),
    );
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

  // Retain each store's write serialization when switching back during an in-flight write.
  private readonly states = new Map<string | undefined, WorkState>();
  private get state() {
    const { subject } = this.current();
    let state = this.states.get(subject);
    if (!state) {
      state = new WorkState(
        this,
        () => {
          const current = this.current();
          if (current.subject !== subject) throw new AgentError(t('connectionChanged'), 409);
          return current;
        },
        this.fetcher,
        this.projectDirectory,
        subject,
      );
      this.states.set(subject, state);
    }
    return state;
  }
  private readonly permissions: WorkPermissions;
  constructor(
    private shellURL: () => string,
    private readonly current: () => WorkEndpoint,
    private readonly fetcher: typeof fetch = fetch,
    private readonly projectDirectory = path.join(current().directory, 'work-projects'),
  ) {
    this.permissions = new WorkPermissions(projectDirectory, (endpoint) =>
      this.onBlockersChanged?.(endpoint, false),
    );
  }

  // Compare the original instance without acquiring a different owner's stores.
  isCurrentRuntime(runtime: WorkEndpoint) {
    const owner = this.current();
    return (
      owner.endpoint === runtime.endpoint &&
      owner.subject === runtime.subject &&
      owner.pid === runtime.pid &&
      owner.directory === runtime.directory &&
      owner.connectionRevision === runtime.connectionRevision &&
      owner.workspace === runtime.workspace
    );
  }

  snapshot() {
    return workSnapshot(this.state);
  }

  async approvalContext(endpoint: string, taskId: string) {
    const { items, pending } = await this.state.items.read(endpoint);
    const owner = workRunOwner(items, taskId);
    return {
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
    const allowed = await projects.permitsWorkdir(endpoint, JSON.parse(args));
    return JSON.stringify({ allowed });
  }

  async context(
    id: string,
    signal?: AbortSignal,
    sceneId?: string,
    workInput?: Record<string, unknown>,
  ) {
    const ctx = this.state;
    const result = await workContext(ctx, id, signal, sceneId, workInput);
    if (ctx !== this.state) throw new AgentError(t('connectionChanged'), 409);
    return result;
  }

  async sandboxActive(id: string, scene: string) {
    const grants = await this.workGrants();
    return grants.some(
      (grant) => grant.id === id && grant.operation === 'sandbox' && grant.scene === scene,
    )
      ? 'active'
      : 'expired';
  }

  // A registration identifies a possible sandbox. It never grants access.
  async projectSandbox(subject: string, scene: string, target: string, signal: AbortSignal) {
    const owner = this.current();
    const current = () =>
      !signal.aborted &&
      !!owner.endpoint &&
      !!subject &&
      owner.subject === subject &&
      this.isCurrentRuntime(owner) &&
      this.sceneIds().includes(scene);
    if (!current() || !path.isAbsolute(target)) throw new AgentError(t('connectionChanged'), 409);
    const projects = await this.state.projects.list(owner.endpoint);
    const match = projects
      .map((project) => project.directory)
      .filter((directory) => {
        if (!directory || path.parse(directory).root === directory) return false;
        const relative = path.relative(
          path.toNamespacedPath(directory),
          path.toNamespacedPath(target),
        );
        return (
          relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
        );
      })
      .sort((a, b) => b.length - a.length)[0];
    const root = match && (await realpath(match));
    if (!current()) throw new AgentError(t('connectionChanged'), 409);
    return root && workDirectoryKey(root) === workDirectoryKey(match) ? root : '';
  }

  async taskSandbox(
    subject: string,
    scene: string,
    boundary: SandboxRequest['boundary'],
    signal: AbortSignal,
    prompt?: (description: string) => Promise<string>,
  ) {
    const owner = this.current();
    const current = () =>
      !signal.aborted &&
      !!owner.endpoint &&
      !!owner.subject &&
      owner.subject === subject &&
      this.isCurrentRuntime(owner) &&
      this.sceneIds().includes(scene);
    if (!current()) throw new AgentError(t('connectionChanged'), 409);
    return this.permissions.taskSandbox(owner, scene, boundary, current, prompt);
  }

  async reviewWork(
    command: string | SandboxRequest,
    scene: string,
    signal: AbortSignal,
    review: WorkReview,
  ) {
    const ctx = this.state;
    const owner = ctx.current();
    const current = () =>
      !!owner.endpoint && !signal.aborted && this.isCurrentRuntime(owner) && review.current();
    const result = await this.permissions.run(
      owner,
      scene,
      command,
      { ...review, current },
      ctx,
      (id, confirmation) => workContext(ctx, id, signal, scene, undefined, confirmation),
    );
    if (!current()) throw new AgentError(t('connectionChanged'), 409);
    return result;
  }

  async workGrants() {
    const owner = this.current();
    const grants = await this.permissions.list(owner);
    if (!this.isCurrentRuntime(owner)) throw new AgentError(t('connectionChanged'), 409);
    return grants;
  }
  invalidateDirectory(entry: { path: string; object: string }) {
    const owner = this.current();
    return this.permissions.invalidateDirectory(owner, entry, () => this.isCurrentRuntime(owner));
  }
  revokeWorkGrant(id: string) {
    const owner = this.current();
    return this.permissions.revoke(owner, id, () => this.isCurrentRuntime(owner));
  }

  async projectGrants() {
    const runtime = this.current();
    const grants = await this.state.projects.projectGrants(runtime.endpoint);
    if (!this.isCurrentRuntime(runtime)) throw new AgentError(t('connectionChanged'), 409);
    return grants;
  }

  revokeProjectGrant(id: string) {
    const runtime = this.current();
    return this.state.projects.revokeProjectGrant(runtime.endpoint, id, () => {
      if (!this.isCurrentRuntime(runtime)) throw new AgentError(t('connectionChanged'), 409);
    });
  }

  async prepareSessionDirectory(
    endpoint: string,
    sceneId: string,
    executor: string,
    projectId?: string,
  ) {
    const ctx = this.state;
    if (!endpoint || endpoint !== ctx.current().endpoint || !this.sceneIds().includes(sceneId))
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
      if (endpoint !== ctx.current().endpoint) throw new AgentError(t('beingChanged'), 409);
      if (projectId !== undefined) {
        const project = snapshot.projects.find((row) => row.id === projectId);
        if (!project || project.directory || !/^proj_[0-9a-f-]{36}$/.test(project.id))
          throw new AgentError(t('projectMissing'), 409);
      }
      return await ctx.projects.allocateExecutionDirectory(endpoint, projectId);
    } finally {
      this.mutations--;
    }
  }

  saveSplit(...args: Parameters<WorkItems['saveSplit']>) {
    return this.state.items.saveSplit(...args);
  }

  private historyChecks = new Set<string>();
  async recoverHistory(
    confirm: (ledger: boolean, rotated: boolean, position: number) => Promise<boolean>,
    legacyTasks: (
      source?: string,
    ) => Promise<{ directory: string; tasks: SceneTask[] } | undefined>,
    previousSubject?: string,
    earlierSubjects: string[] = [],
    reviewLink?: ReviewHistoryLink,
  ) {
    const ctx = this.state;
    const owner = ctx.current();
    const { endpoint, subject } = owner;
    if (!endpoint || !subject || !owner.pid || this.workspacePaused) return;
    const check = () => {
      if (this.workspacePaused || !this.isCurrentRuntime(owner))
        throw new AgentError(t('connectionChanged'), 409);
    };
    const key = JSON.stringify([subject, endpoint, owner.connectionRevision]);
    if (this.historyChecks.has(key)) return;
    this.historyChecks.add(key);
    try {
      const sources = new Set([undefined, previousSubject, ...earlierSubjects]);
      sources.delete(subject);
      let position = 0;
      for (const from of sources) {
        if (from) position++;
        check();
        await claimHistory(
          ctx,
          endpoint,
          endpoint,
          () => confirm(false, !!from, position),
          check,
          undefined,
          from,
          reviewLink,
        );
        check();
        const source = await legacyTasks(from);
        check();
        if (source?.tasks.length)
          await claimHistory(
            ctx,
            endpoint,
            JSON.stringify(['ledger', source.directory, ...(from ? [endpoint] : [])]),
            () => confirm(true, !!from, position),
            check,
            source.tasks,
            from,
          );
      }
    } catch (error) {
      if (!this.isCurrentRuntime(owner)) this.historyChecks.delete(key);
      throw error;
    }
  }

  async collectResults() {
    const ctx = this.state;
    const runtime = ctx.current();
    if (!runtime.endpoint || this.workspacePaused) return;
    await runResultPhase(ctx, runtime, 'collect');
    if (!this.workspacePaused && ctx === this.state)
      await runResultPhase(ctx, runtime, 'publishResults');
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
          'Access-Control-Allow-Headers': `Content-Type, X-Being-Endpoint, X-Work-Scene, ${workPlanVersionHeader}`,
        },
      });
    const endpoint = ctx.current().endpoint;
    if (!endpoint || request.headers.get('X-Being-Endpoint') !== endpoint)
      return new Response(null, { status: 409, headers });
    if (request.method !== 'POST') return new Response(null, { status: 405, headers });
    if (this.workspacePaused)
      return Response.json({ error: t('workspaceBusy') }, { status: 409, headers });
    this.mutations++;
    try {
      const url = new URL(request.url);
      const sceneId = request.headers.get('X-Work-Scene');
      const adapter = this.bridge!.adapter(url.hostname);
      const resource = url.hostname + url.pathname;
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
      if (ctx.current().endpoint !== endpoint) throw new AgentError(t('beingChanged'), 409);
      const response = await adapter.native!(request, {
        created: async (nativeId) => {
          await ctx.items.rememberNative(endpoint, agentTaskId(adapter.id, nativeId));
        },
        turn: async (nativeId, submit) => {
          if (!sceneId || !this.sceneIds().includes(sceneId)) return (await submit()).response;
          const root = agentTaskId(adapter.id, nativeId);
          return withContinuation(ctx, endpoint, root, async (owner, goal) => {
            const versions = request.headers.has(workPlanVersionHeader)
              ? continuationVersions(owner, goal, request)
              : {};
            const submittedAt = Date.now();
            const { response, receipt } = await submit();
            if (receipt && response.ok) {
              await recordContinuation(ctx, endpoint, root, root, versions, {
                taskId: root,
                sceneId,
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

  async handle(request: Request): Promise<Response> {
    const ctx = this.state;
    const response = await this.handleRequest(ctx, request);
    return this.state === ctx ? response : new Response(null, { status: 409 });
  }

  private async handleRequest(ctx: WorkState, request: Request): Promise<Response> {
    const headers = this.responseHeaders(request);
    if (!headers) return new Response(null, { status: 403 });
    if (request.method === 'OPTIONS')
      return new Response(null, {
        status: 204,
        headers: {
          ...headers,
          'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE',
          'Access-Control-Allow-Headers': `Cache-Control, If-Match, Content-Type, X-Being-Endpoint, X-Work-Scene, ${workPlanVersionHeader}, ${pluginWorkAccessHeader}`,
        },
      });
    const url = new URL(request.url);
    if (!this.matches(url.pathname)) return new Response(null, { status: 404, headers });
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
        const blockers = new Map(openBlockers(data).map((row) => [row.itemId, row.reason]));
        for (const item of data.items) {
          if (
            !blockers.has(item.id) &&
            withCurrentLaunch(ctx, runtime.endpoint, item).launches?.at(-1)?.status ===
              'unconfirmed'
          )
            blockers.set(item.id, sharedText('checkOriginalReceipt'));
        }
        const entries = workAttentionItems(
          data.items.map((item) =>
            blockers.has(item.id) ? { ...item, reason: blockers.get(item.id) } : item,
          ),
        ).map((item) => {
          const delivery = workReviewExecution(item);
          return {
            ...workTaskSummary(item, byProject.get(item.projectId)?.rules),
            project: byProject.get(item.projectId)?.name,
            sourceSceneId: workRunScene(item),
            latestResultId: delivery?.resultId,
            reviewing: workReviewing(item) || undefined,
            reason: blockers.get(item.id),
            questions: item.questions?.filter(
              (q): q is typeof q & { status: 'open' | 'deferred' } => q.status !== 'answered',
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
                deliveryVersion,
                questions,
              }): PluginWorkAttention => ({
                id,
                title,
                stage,
                projectId,
                goalIds,
                project,
                reason,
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
      if (url.pathname === '/api/work/progress') {
        if (request.method !== 'GET') return new Response(null, { status: 405, headers });
        const scene = request.headers.get('X-Work-Scene');
        return Response.json(await sceneProgress(ctx, runtime.endpoint, scene), { headers });
      }
      if (url.pathname === '/api/work/blockers') {
        if (request.method === 'GET')
          return Response.json(openBlockers(await ctx.items.read(runtime.endpoint)), { headers });
        if (request.method === 'POST')
          return await answerBlocker(ctx, runtime.endpoint, request, headers);
        return new Response(null, { status: 405, headers });
      }
      if (agent) return await agentRequest(ctx, request, runtime, headers, agent);
      const goal = workGoalPath.exec(url.pathname);
      if (goal) return await goalRequest(ctx, request, runtime.endpoint, goal[1], headers);
      if (url.pathname.startsWith('/api/work/items'))
        return await itemRequest(ctx, request, url.pathname, runtime.endpoint, headers);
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
