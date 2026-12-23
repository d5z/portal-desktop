import { t } from '../locales/work';
import { pluginWorkGoals, pluginWorkTasks } from './plugin-views';
import path from 'node:path';
import { realpath } from 'node:fs/promises';
import type { SceneTask, SceneTaskSnapshot, SubagentTaskDetail } from '../../shared/subagent/tasks';
import type { LocalFileRevealResult } from '../../shared/files/local';
import type { WorkModelGroup } from '../../shared/work/types';
import {
  workReviewing,
  workDirectoryKey,
  workAttentionItems,
  workPlanVersionHeader,
  workReviewExecution,
  type WorkChatSource,
  type WorkResult,
} from '../../shared/work/domain';
import { subagentUploadPath } from '../../shared/work/attachments';
import type { WorkItems } from './items';
import type { AgentBridge } from '../agent-bridge/registry';
import { AgentError, agentTaskId } from '../agent-bridge/protocol';
import type { AgentSessionLaunch } from '../agent-bridge/types';
import type { PluginWorkAttention } from '../../../plugins/sdk';
import { pluginWorkAccessHeader } from '../../shared/plugins/manifest';
import { workSnapshot, taskDetail } from './queries/snapshot';
import { workTaskSummary, taskReadPage, sceneProgress, openBlockers } from './queries/tasks';
import { runResultPhase } from './runs/collection';
import { recordContinuation, withContinuation, continuationVersions } from './runs/continuation';
import { itemRequest } from './routes/items';
import { goalRequest, projectRequest, projectListRequest } from './routes/projects';
import { answerBlocker } from './routes/blockers';
import { portalRequest } from './portal';
import { workContext } from './context';
import { WorkPermissions, type WorkReview, type SandboxRequest } from './permissions';
import { executionDirectory } from './runs/sessions';
import { sessionRequest, subagentRequest } from './routes/sessions';
import { type WorkEndpoint, workErrorResponse, WorkState } from './runtime';
import { agentRequest, importRequest } from './routes/agents';
import { workResultPath, resultRequest } from './routes/results';

const workSessionPath =
  /^\/api\/work\/sessions\/((?:sub_|agent_)[a-zA-Z0-9_-]{1,160})(?:\/(open))?$/;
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
  /^\/api\/work\/(?:items(?:\/(?:batch|order)|\/work_[0-9a-f-]+(?:\/(?:run-groups(?:\/[a-zA-Z0-9-]{1,80})?|dispatch|runs|results|notes|artifacts|automation|assignee|goals|acceptance|criteria|questions|file-diff|file-copy))?)?|results(?:\/read)?)$/,
  /^\/api\/subagent\/tasks(?:\/(?:sub_|agent_)[a-zA-Z0-9_-]{1,160}(?:\/(?:messages|cancel|steer|retry|pause))?)?$/,
];

/** Work reads the existing ledger; writes go to the selected Portal's bounded HTTP API. */
export class WorkNetwork {
  bridge?: AgentBridge;
  internalExecutionEnabled?: () => Promise<boolean>;
  setInternalExecution?: (endpoint: string, enabled: boolean) => Promise<void>;
  subagentModels?: () => Promise<WorkModelGroup[]>;
  resolveChatSource?: (
    endpoint: string,
    sceneId: string,
    reference: string,
    signal: AbortSignal,
  ) => Promise<WorkChatSource | undefined>;
  onChanged?: (endpoint: string) => void;
  onBlockersChanged?: (endpoint: string, newRequest: boolean) => void;
  takeTaskWorkspace?: (
    taskId: string,
    key: string,
  ) => { path: string; object: string; revision: number; subject: string } | undefined;
  readTasks!: () => Promise<SceneTaskSnapshot>;
  readDetails!: (endpoint: string, ids: string[]) => Promise<SubagentTaskDetail[]>;
  contactDirectory!: (signal: AbortSignal) => Promise<Response>;
  openNativeSession?: (launch: Extract<AgentSessionLaunch, { kind: 'codex' }>) => Promise<void>;
  revealFile!: (file: string) => Promise<LocalFileRevealResult>;
  chooseFiles!: (mode: 'file' | 'image', title: string) => Promise<File[]>;
  confirmCommand!: (
    title: string,
    detail: string,
    signal: AbortSignal,
    deleteCount?: number,
  ) => Promise<boolean>;
  chooseProject!: () => Promise<string | null>;
  sceneIds: () => string[] = () => [];
  chatSending: () => boolean = () => false;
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

  detail(
    task: Pick<SceneTask, 'id' | 'executor' | 'nativeId'>,
    endpoint: string,
    results?: WorkResult[],
  ) {
    return taskDetail(this.state, task, endpoint, results);
  }

  async context(id: string, signal?: AbortSignal, sceneId?: string) {
    const ctx = this.state;
    const result = await workContext(ctx, id, signal, sceneId);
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
      (id, confirmation) => workContext(ctx, id, signal, scene, confirmation),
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

  async prepareSessionDirectory(endpoint: string, sceneId: string, executor: string) {
    const ctx = this.state;
    if (!endpoint || endpoint !== ctx.current().endpoint || !this.sceneIds().includes(sceneId))
      throw new AgentError(t('sourceChanged'), 409);
    if (
      !(await this.snapshot()).agents?.some(
        (agent) => agent.id === executor && agent.available && agent.canExecute !== false,
      )
    )
      throw new AgentError(t('executorUnavailable'), 409);
    if (endpoint !== ctx.current().endpoint) throw new AgentError(t('beingChanged'), 409);
    return ctx.projects.allocateExecutionDirectory(endpoint);
  }

  saveSplit(...args: Parameters<WorkItems['saveSplit']>) {
    return this.state.items.saveSplit(...args);
  }

  async collectResults() {
    const ctx = this.state;
    const runtime = ctx.current();
    if (!runtime.endpoint) return;
    await runResultPhase(ctx, runtime, 'collect');
    if (ctx === this.state) await runResultPhase(ctx, runtime, 'publishResults');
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
              const turn =
                'turnId' in receipt ? { expectedTurn: root + ':' + receipt.turnId } : receipt;
              await recordContinuation(ctx, endpoint, root, root, versions, {
                taskId: root,
                sceneId,
                submittedAt,
                message: '',
                ...turn,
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
    try {
      if (url.pathname === subagentUploadPath) {
        if (request.method !== 'POST') return new Response(null, { status: 405, headers });
        if (!this.sceneIds().includes(url.searchParams.get('scene_id') || ''))
          throw new AgentError(t('currentConversationRequired'), 400);
        if (request.headers.get('Content-Type') !== 'application/octet-stream' || !request.body)
          throw new AgentError(t('uploadAttachmentsAsBinaryData'), 415);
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
        const entries = workAttentionItems(
          data.items.map((item) =>
            blockers.has(item.id) ? { ...item, reason: blockers.get(item.id) } : item,
          ),
        ).map((item) => {
          const delivery = workReviewExecution(item);
          return {
            ...workTaskSummary(item, byProject.get(item.projectId)?.rules),
            project: byProject.get(item.projectId)?.name,
            sourceSceneId: item.launches?.at(-1)?.sceneId || item.sourceSceneId,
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
    }
  }
}
