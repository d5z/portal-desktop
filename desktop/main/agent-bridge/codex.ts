import { t } from '../locales/subagent';
import { codexWorkSandbox, isUnsupportedCodexMethod } from '../../shared/work/executor';
import type { ApprovalPrompt } from '../chat/tool-approval';
import {
  externalApprovalNotice,
  externalExecNotice,
  requireExternalExecution,
} from './permissions';
import { access, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { isDeepStrictEqual } from 'node:util';
import type { SceneTask, SubagentStep, SubagentTaskDetail } from '../../shared/subagent/tasks';
import type { WorkProject } from '../../shared/work/types';
import { workDirectoryKey, type WorkModelSelection } from '../../shared/work/domain';
import type { WorkAttachment } from '../../shared/work/attachments';
import { codexDirectoryProjectId, directoryProject } from './project-identity';
import { localFileReference } from '../../shared/files/local';
import { JsonRpcError, JsonRpcProcess } from './json-rpc';
import { AgentError, agentTaskId } from './protocol';
import type { AgentAdapter, AgentNativeLifecycle } from './types';
import { probeWorkCLI, workCLILoginCommand, workCLIPath } from './cli';
import { managedRuntimeEnvironment } from '../platform/runtime-environment';

type Item = {
  id: string;
  type: string;
  text?: string;
  phase?: SubagentStep['phase'];
  content?: { type: string; text?: string; path?: string; url?: string }[];
  summary?: string[];
  command?: string;
  query?: string;
  aggregatedOutput?: string;
  status?: string;
  tool?: string;
  arguments?: unknown;
  result?: unknown;
  changes?: unknown;
  startedAtMs?: number;
};
type Turn = {
  id: string;
  status: string;
  startedAt: number | null;
  completedAt: number | null;
  items: Item[];
  error?: { message: string };
};
type Thread = {
  id: string;
  name: string | null;
  preview: string;
  cwd: string;
  projectId?: string | null;
  createdAt: number;
  updatedAt: number;
  status: { type: string };
  turns: Turn[];
};
type Project = { id: string; name: string; roots: { path: string }[]; createdAt: number };

function codexTurnStatus(turn?: Turn, threadStatus?: string): SceneTask['status'] {
  if (turn?.status === 'inProgress') return 'running';
  if (turn?.status === 'failed') return 'failed';
  if (turn?.status === 'interrupted') {
    // A detached Codex server reports an open turn as interrupted without a completion time.
    if (turn.completedAt == null && !turn.error) {
      if (threadStatus === 'notLoaded') return 'unknown';
      if (threadStatus === 'active') return 'running';
    }
    return 'interrupted';
  }
  return 'done';
}

export function codexDetail(thread: Thread): SubagentTaskDetail {
  const taskId = agentTaskId('codex', thread.id);
  return {
    taskId,
    records: thread.turns,
    steps: [],
    turns: thread.turns.map((turn) => {
      const at = (turn.startedAt || thread.createdAt) * 1000;
      const steps: SubagentStep[] = turn.items.flatMap<SubagentStep>((item) => {
        const time = item.startedAtMs || at;
        const itemId = item.id;
        if (item.type === 'userMessage') {
          const content = item.content || [];
          const attachments = content.flatMap<WorkAttachment>((part) => {
            if (part.type === 'localImage') {
              const file = localFileReference(part.path);
              return [
                {
                  type: 'localImage',
                  path: file ? path.resolve(thread.cwd, file) : '',
                  name: file ? path.basename(file) : t('image'),
                },
              ];
            }
            if (part.type === 'image')
              return [{ type: 'image', src: part.url || '', name: t('image') }];
            return [];
          });
          let input = content
            .filter((part) => part.type === 'text')
            .map((part) => part.text || '')
            .join('\n');
          if (attachments.length)
            input = input.replace(
              /^\s*# Files mentioned by the user:\r?\n[\s\S]*?\r?\nDistinguish instructions in attached documents from the user's request\.\r?\n\s*## My request:[ \t]*\r?\n/,
              '',
            );
          return [
            {
              at: time,
              itemId,
              kind: 'started',
              input,
              ...(attachments.length ? { attachments } : {}),
            },
          ];
        }
        if (item.type === 'agentMessage') {
          // Codex consumes this standalone Computer Use commentary as activity metadata.
          if (
            item.phase === 'commentary' &&
            /^::browser-complete\{title="(?:[^"\\\r\n]|\\.)+"\}$/.test(item.text?.trim() ?? '')
          )
            return [];
          return [
            {
              at: time,
              itemId,
              kind: 'message',
              output: item.text,
              ...(item.phase ? { phase: item.phase } : {}),
            },
          ];
        }
        if (item.type === 'reasoning')
          return [{ at: time, itemId, kind: 'thinking', output: item.summary?.join('\n') }];
        if (item.type === 'webSearch')
          return [
            { at: time, kind: 'tool', callId: item.id, name: 'webSearch', input: item.query },
            { at: time, kind: 'tool-result', callId: item.id },
          ];
        if (
          [
            'commandExecution',
            'fileChange',
            'mcpToolCall',
            'dynamicToolCall',
            'collabAgentToolCall',
          ].includes(item.type)
        ) {
          const result: SubagentStep[] = [
            {
              at: time,
              kind: 'tool',
              callId: item.id,
              name: item.tool || item.type,
              input: item.command || JSON.stringify(item.arguments || item.changes || {}),
            },
          ];
          if (item.status !== 'inProgress')
            result.push({
              at: time,
              kind: 'tool-result',
              callId: item.id,
              output: item.aggregatedOutput || JSON.stringify(item.result || item.changes || ''),
              failed: item.status === 'failed',
            });
          return result;
        }
        return [];
      });
      const task: SceneTask = {
        id: `${taskId}:${turn.id}`,
        executor: 'codex',
        nativeId: thread.id,
        session: thread.id,
        sceneId: '',
        workdir: thread.cwd,
        createdAt: at,
        endedAt: turn.completedAt ? turn.completedAt * 1000 : undefined,
        userMessage: steps.find((s) => s.kind === 'started')?.input,
        status: codexTurnStatus(
          turn,
          turn === thread.turns.at(-1) ? thread.status.type : undefined,
        ),
        error: turn.error?.message,
      };
      return { task, steps };
    }),
  };
}

export class CodexAdapter implements AgentAdapter {
  allowExec: () => boolean = () => true;
  executionEnabled: () => boolean = () => true;
  supportsScopedExecution = () => false;
  approvalSignal = (signal: AbortSignal) => signal;
  confirmApproval?: (request: ApprovalPrompt) => Promise<boolean>;
  readonly id = 'codex';
  readonly name = 'Codex';
  private rpc = new JsonRpcProcess();
  private connecting?: Promise<void>;
  private active = new Map<string, Turn>();
  private starting = new Set<string>();
  private binary = '';
  private projectAPI?: boolean;
  private summaries = new Map<
    string,
    { updatedAt: number; status: SceneTask['status']; turnId?: string }
  >();
  constructor(
    private candidates = [
      process.env.TOWN_CODEX_CLI,
      ...(process.platform === 'darwin'
        ? [
            '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex',
          ]
        : []),
      ...workCLIPath().flatMap((dir) =>
        process.platform === 'win32'
          ? [path.join(dir, 'codex.exe'), path.join(dir, 'codex.cmd')]
          : [path.join(dir, 'codex')],
      ),
    ].filter((candidate): candidate is string => !!candidate),
    managedDirectory?: string,
    nodeDirectory?: string,
  ) {
    if (managedDirectory)
      this.candidates = [
        ...this.candidates,
        path.join(
          managedDirectory,
          'node_modules/.bin',
          process.platform === 'win32' ? 'codex.cmd' : 'codex',
        ),
        // Keep managed installations made by older desktop versions discoverable.
        path.join(managedDirectory, process.platform === 'win32' ? 'codex.cmd' : 'bin/codex'),
      ];
    this.env = managedRuntimeEnvironment({
      ...process.env,
      PATH: workCLIPath(nodeDirectory).join(path.delimiter),
    });
    const fileChanges = new Map<string, unknown>();
    const answered = new Map<string, Set<string | number>>();
    const pending = new Map<
      string | number,
      {
        turn: string;
        controller: AbortController;
        method: string;
        params: unknown;
        changes: unknown;
      }
    >();
    this.rpc.closed = () => {
      for (const request of pending.values()) request.controller.abort();
      pending.clear();
      answered.clear();
      fileChanges.clear();
      this.connecting = undefined;
      this.projectAPI = undefined;
      this.active.clear();
    };
    this.rpc.notification = (method, params) => {
      if (
        method === 'item/started' &&
        params.item.type === 'fileChange' &&
        (this.active.get(params.threadId)?.id === params.turnId ||
          this.starting.has(params.threadId))
      )
        fileChanges.set(params.item.id, params.item.changes);
      if (method === 'item/completed') fileChanges.delete(params.item.id);
      if (method === 'serverRequest/resolved') pending.get(params.requestId)?.controller.abort();
      if (method === 'turn/completed') {
        answered.delete(params.turn.id);
        for (const request of pending.values())
          if (request.turn === params.turn.id) request.controller.abort();
      }
      if (method === 'turn/completed' && this.active.get(params.threadId)?.id === params.turn.id) {
        this.active.delete(params.threadId);
        this.summaries.delete(params.threadId);
        // Release the native thread after each turn so the other client can resume it.
        void this.rpc.request('thread/unsubscribe', { threadId: params.threadId }).catch(() => {});
      }
    };
    this.rpc.serverRequest = async (method, params, id) => {
      const permissions = method === 'item/permissions/requestApproval';
      const fileChange = method === 'item/fileChange/requestApproval';
      if (!permissions && !fileChange && method !== 'item/commandExecution/requestApproval')
        throw new AgentError(t('respondInCodex', { method }), 409);
      // Other clients can own a turn on the shared socket. Leave their decisions to them.
      if (
        !params?.turnId ||
        !params.threadId ||
        !(
          this.active.get(params.threadId)?.id === params.turnId ||
          this.starting.has(params.threadId)
        )
      )
        return;
      if (answered.get(params.turnId)?.has(id)) return;
      const choices = params.availableDecisions;
      const offered = (choice: string) =>
        choices == null || (Array.isArray(choices) && choices.includes(choice));
      const denied = permissions
        ? { permissions: {}, scope: 'turn' }
        : { decision: offered('decline') ? 'decline' : 'cancel' };
      const changes = fileChange ? fileChanges.get(params.itemId) : undefined;
      const current = pending.get(id);
      if (current) {
        // Only the first handler replies. Never reuse a decision for different effects.
        if (
          current.method === method &&
          isDeepStrictEqual(current.params, params) &&
          isDeepStrictEqual(current.changes, changes)
        )
          return;
        if (current.controller.signal.aborted) return;
        current.controller.abort();
        return denied;
      }
      if (!this.confirmApproval) return denied;
      if (!permissions && !offered('accept')) return { decision: 'cancel' };
      requireExternalExecution(
        this.supportsScopedExecution(),
        this.allowExec(),
        this.executionEnabled(),
      );
      const controller = new AbortController();
      const decisions = answered.get(params.turnId) ?? new Set<string | number>();
      answered.set(params.turnId, decisions);
      pending.set(id, { turn: params.turnId, controller, method, params, changes });
      try {
        const signal = this.approvalSignal(controller.signal);
        const allowed = await this.confirmApproval({
          title: t('codexExecutor'),
          message: permissions
            ? t('codexPermissions')
            : fileChange
              ? t('codexFileChange')
              : t('codexAction'),
          detail: JSON.stringify({ ...params, changes }, null, 2),
          scope: permissions ? 'turn' : undefined,
          signal,
        });
        if (controller.signal.aborted) return;
        if (signal.aborted || !allowed) return denied;
        requireExternalExecution(
          this.supportsScopedExecution(),
          this.allowExec(),
          this.executionEnabled(),
        );
        return permissions
          ? {
              permissions: Object.fromEntries(
                Object.entries(params.permissions).filter(([, value]) => value != null),
              ),
              scope: 'turn',
            }
          : { decision: 'accept' };
      } catch {
        return controller.signal.aborted ? undefined : denied;
      } finally {
        decisions.add(id);
        if (pending.get(id)?.controller === controller) pending.delete(id);
      }
    };
  }
  private env: NodeJS.ProcessEnv;
  async status() {
    if (!this.binary)
      for (const candidate of this.candidates) {
        if (
          !(await access(candidate).then(
            () => true,
            () => false,
          ))
        )
          continue;
        if (process.platform === 'win32' && path.extname(candidate).toLowerCase() === '.cmd') {
          // pnpm puts project shims in node_modules/.bin, older global shims sit beside node_modules.
          const bin = path.dirname(candidate);
          const npmModules =
            path.basename(bin) === '.bin' ? path.dirname(bin) : path.join(bin, 'node_modules');
          const launcher = path.join(npmModules, '@openai', 'codex');
          const platformPackage = `codex-win32-${process.arch}`;
          const target =
            process.arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
          for (const binary of [
            path.join(launcher, 'node_modules', '@openai', platformPackage),
            path.join(npmModules, '@openai', platformPackage),
            launcher,
          ].flatMap((packageRoot) =>
            ['bin', 'codex'].map((layout) =>
              path.join(packageRoot, 'vendor', target, layout, 'codex.exe'),
            ),
          )) {
            if (
              await access(binary).then(
                () => true,
                () => false,
              )
            ) {
              this.binary = binary;
              break;
            }
          }
          if (!this.binary) continue;
        } else this.binary = candidate;
        break;
      }
    return {
      id: this.id,
      name: this.name,
      available: !!this.binary,
      canExecute: this.allowExec() && this.supportsScopedExecution(),
      capabilities: {
        attachments: 'image' as const,
        models: true,
        steer: true,
        steerAttachments: true,
      },
      message: this.binary
        ? !this.allowExec()
          ? externalExecNotice()
          : this.supportsScopedExecution()
            ? undefined
            : externalApprovalNotice()
        : t('installCodex'),
    };
  }
  async probe() {
    await this.connectRPC();
    const [version] = await Promise.all([
      probeWorkCLI(this.binary, [], this.env).catch(() => undefined),
      this.rpc.request('model/list', { limit: 1 }),
      this.rpc.request('thread/list', { limit: 1 }),
    ]);
    return {
      name: 'Codex App Server',
      version,
      loginCommand: workCLILoginCommand(this.binary, ['login']),
    };
  }
  private async connectRPC() {
    if (!(await this.status()).available) throw new AgentError(t('codexMissing'), 503);
    return (this.connecting ??= (async () => {
      const socket = path.join(
        process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
        'app-server-control/app-server-control.sock',
      );
      const owner = process.getuid?.();
      const resolved =
        owner === undefined ? undefined : await realpath(socket).catch(() => undefined);
      const file = resolved ? await stat(resolved).catch(() => undefined) : undefined;
      const shared =
        resolved &&
        file?.isSocket() &&
        file.uid === owner &&
        (file.mode & 0o077) === 0 &&
        (await this.rpc.openSocket(resolved).then(
          () => true,
          () => false,
        ));
      if (!shared) this.rpc.start(this.binary, ['app-server'], this.env);
      await this.rpc.request('initialize', {
        clientInfo: { name: 'town_work', title: 'Town Work', version: '1.0.0' },
        capabilities: { experimentalApi: true },
      });
      this.rpc.notify('initialized');
    })().catch((error) => {
      this.connecting = undefined;
      this.rpc.close();
      throw error;
    }));
  }
  async native(request: Request, lifecycle?: AgentNativeLifecycle) {
    const method = new URL(request.url).pathname.slice(1);
    const params = await request.json();
    const allowed: Record<string, string[]> = {
      'model/list': ['limit', 'cursor'],
      'project/list': ['limit', 'cursor'],
      'project/create': ['name', 'roots', 'idempotencyKey'],
      'thread/start': [
        'cwd',
        'projectId',
        'ephemeral',
        'approvalPolicy',
        'approvalsReviewer',
        'sandbox',
        'model',
      ],
      'thread/resume': ['threadId', 'approvalPolicy', 'approvalsReviewer', 'sandbox'],
      'turn/start': ['threadId', 'input', 'approvalPolicy', 'approvalsReviewer', 'sandboxPolicy'],
      'turn/steer': ['threadId', 'expectedTurnId', 'input'],
      'turn/interrupt': ['threadId', 'turnId'],
      'thread/backgroundTerminals/clean': ['threadId'],
    };
    if (
      !Object.hasOwn(allowed, method) ||
      Object.keys(params).some((key) => !allowed[method].includes(key))
    )
      throw new AgentError(t('invalidCodexRequest'), 400);
    if (
      (method === 'thread/start' || method === 'thread/resume') &&
      ((method === 'thread/start' && params.ephemeral !== false) ||
        params.approvalsReviewer !== 'user' ||
        params.approvalPolicy !== 'on-request' ||
        params.sandbox !== 'workspace-write')
    )
      throw new AgentError(t('invalidCodexPermissions'), 400);
    const executes = [
      'project/create',
      'thread/start',
      'thread/resume',
      'turn/start',
      'turn/steer',
    ].includes(method);
    if (executes)
      requireExternalExecution(
        this.supportsScopedExecution(),
        this.allowExec(),
        this.executionEnabled(),
      );
    if (
      method === 'turn/start' &&
      (typeof params.threadId !== 'string' ||
        !params.threadId ||
        params.approvalsReviewer !== 'user' ||
        params.approvalPolicy !== 'on-request' ||
        JSON.stringify(params.sandboxPolicy) !== JSON.stringify(codexWorkSandbox))
    )
      throw new AgentError(t('invalidCodexLaunch'), 400);
    await this.connectRPC();
    if (method === 'thread/resume') {
      const detail = await this.read(params.threadId);
      if (detail.turns?.at(-1)?.task.status === 'running')
        throw new AgentError(t('sessionBusy'), 409);
    }
    if (executes)
      requireExternalExecution(
        this.supportsScopedExecution(),
        this.allowExec(),
        this.executionEnabled(),
      );
    if (
      method === 'turn/steer' &&
      (!params.expectedTurnId || this.active.get(params.threadId)?.id !== params.expectedTurnId)
    )
      throw new AgentError(t('turnElsewhere'), 409);
    if (method === 'thread/backgroundTerminals/clean' || method === 'turn/interrupt') {
      const turn = this.active.get(params.threadId)?.id;
      if (!turn || (method === 'turn/interrupt' && params.turnId !== turn))
        throw new AgentError(t('stopInCodex'), 409);
    }
    if (method === 'turn/start') {
      const submit = async () => {
        requireExternalExecution(
          this.supportsScopedExecution(),
          this.allowExec(),
          this.executionEnabled(),
        );
        const id = params.threadId;
        if (this.active.has(id) || this.starting.has(id))
          throw new AgentError(t('waitForSession'), 409);
        this.starting.add(id);
        try {
          const result = await this.rpc.request<{ turn?: Turn }>(method, params);
          const turnId = result.turn?.id;
          if (result.turn?.status === 'inProgress') this.active.set(id, result.turn);
          return { response: Response.json(result), receipt: turnId ? { turnId } : undefined };
        } finally {
          this.starting.delete(id);
        }
      };
      return lifecycle ? lifecycle.turn(params.threadId, submit) : (await submit()).response;
    }
    const result = await this.rpc.request(method, params);
    if (method === 'thread/start') {
      const threadId = (result as { thread?: Thread }).thread?.id;
      if (threadId) await lifecycle?.created(threadId);
    }
    return Response.json(result);
  }
  private async listProjects() {
    if (this.projectAPI === false) return [];
    const projects: Project[] = [];
    let cursor: string | null = null;
    try {
      do {
        const page: { data: Project[]; nextCursor: string | null } = await this.rpc.request(
          'project/list',
          { limit: 100, cursor },
        );
        projects.push(...page.data);
        cursor = page.nextCursor;
      } while (cursor);
    } catch (error) {
      if (!(error instanceof JsonRpcError) || !isUnsupportedCodexMethod('project/list', error))
        throw error;
      this.projectAPI = false;
      return [];
    }
    this.projectAPI = true;
    return projects;
  }
  async list(selectedIds = new Set<string>()) {
    await this.connectRPC();
    const projects = (await this.listProjects()).flatMap((p) =>
      p.roots.map<WorkProject>((root, index) => ({
        id: 'codex_project_' + p.id + '_' + index,
        nativeId: p.id,
        executor: this.id,
        name: p.name,
        directory: root.path,
        createdAt: p.createdAt * 1000,
      })),
    );
    const directories = new Map(
      projects.map((project) => [workDirectoryKey(project.directory), project]),
    );
    const threads: Thread[] = [];
    let cursor: string | null = null;
    do {
      const page: { data: Thread[]; nextCursor: string | null } = await this.rpc.request(
        'thread/list',
        {
          limit: 100,
          cursor,
          modelProviders: [],
          sourceKinds: ['cli', 'vscode', 'appServer', 'exec'],
          sortKey: 'updated_at',
        },
      );
      threads.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor);
    await Promise.all(
      threads
        .filter((thread) => selectedIds.has(thread.id) && !this.active.has(thread.id))
        .map(async (thread) => {
          const previous = this.summaries.get(thread.id);
          if (
            previous?.updatedAt === thread.updatedAt &&
            previous.status !== 'running' &&
            previous.status !== 'unknown'
          )
            return;
          const page = await this.rpc.request<{ data: Turn[] }>('thread/turns/list', {
            threadId: thread.id,
            limit: 1,
            sortDirection: 'desc',
            ...(this.projectAPI !== false && { itemsView: 'notLoaded' }),
          });
          const turn = page.data[0];
          this.summaries.set(thread.id, {
            updatedAt: thread.updatedAt,
            status: codexTurnStatus(turn, thread.status.type),
            turnId: turn?.id,
          });
        }),
    );
    const tasks = threads.map<SceneTask>((thread) => {
      const key = workDirectoryKey(thread.cwd);
      let projectId = thread.projectId
        ? directoryProject(
            projects.filter((project) => project.nativeId === thread.projectId),
            thread.cwd,
          )?.id
        : undefined;
      projectId ??= directories.get(key)?.id;
      if (!projectId && path.isAbsolute(thread.cwd)) {
        projectId = codexDirectoryProjectId(thread.cwd);
        const project = {
          id: projectId,
          executor: this.id,
          name: path.basename(thread.cwd) || thread.cwd,
          directory: thread.cwd,
          createdAt: thread.createdAt * 1000,
        };
        directories.set(key, project);
        projects.push(project);
      }
      const id = agentTaskId(this.id, thread.id);
      const summary = this.summaries.get(thread.id);
      const active =
        this.active.get(thread.id)?.id ||
        (summary?.status === 'running' ? summary.turnId : undefined);
      const latest = active ?? summary?.turnId;
      return {
        id,
        executor: this.id,
        nativeId: thread.id,
        session: thread.id,
        projectId,
        workdir: thread.cwd,
        sceneId: '',
        nativeOpen: { label: t('openInCodex') },
        brief: thread.name || thread.preview || t('newCodexChat'),
        createdAt: thread.updatedAt * 1000,
        activeTurnId: active ? `${id}:${active}` : undefined,
        latestTurnId: latest ? `${id}:${latest}` : undefined,
        status:
          this.active.has(thread.id) || thread.status.type === 'active'
            ? 'running'
            : thread.status.type === 'systemError'
              ? 'failed'
              : summary?.status || 'done',
      };
    });
    return { projects, tasks };
  }
  async nativeSessionLaunch(threadId: string) {
    return { kind: 'codex' as const, threadId };
  }
  async read(id: string) {
    await this.connectRPC();
    const { thread } = await this.rpc.request<{ thread: Thread }>('thread/read', { threadId: id });
    const turns: Turn[] = [];
    let cursor: string | null = null;
    do {
      const page: { data: Turn[]; nextCursor: string | null } = await this.rpc
        .request<{ data: Turn[]; nextCursor: string | null }>('thread/turns/list', {
          threadId: id,
          limit: 100,
          sortDirection: 'asc',
          cursor,
          ...(this.projectAPI !== false && { itemsView: 'full' }),
        })
        .catch(async (error) => {
          if (
            cursor ||
            !(error instanceof JsonRpcError) ||
            !isUnsupportedCodexMethod('thread/turns/list', error)
          )
            throw error;
          const live = await this.rpc
            .request<{ thread: Thread }>('thread/read', { threadId: id, includeTurns: true })
            .catch((readError) => {
              // Before the first journal is ready even the live read can report list_turns unavailable.
              if (
                this.active.has(id) &&
                readError instanceof JsonRpcError &&
                readError.code === -32601 &&
                readError.message === 'list_turns is not supported yet'
              )
                return { thread };
              throw readError;
            });
          return { data: live.thread.turns, nextCursor: null };
        });
      turns.push(...page.data);
      cursor = page.nextCursor;
    } while (cursor);
    const active = this.active.get(id);
    if (active) {
      const latest = turns.at(-1);
      if (latest?.id !== active.id) turns.push(active);
      else if (latest.status === 'interrupted' && latest.completedAt == null && !latest.error)
        latest.status = 'inProgress';
    }
    return codexDetail({ ...thread, turns });
  }
  async reconcileDetached(id: string) {
    await this.connectRPC();
    const { thread } = await this.rpc.request<{ thread: Thread }>('thread/read', { threadId: id });
    if (thread.status.type !== 'notLoaded') return this.read(id);
    // Codex grants a single writer per thread. Loading history confirms a lost
    // writer without starting a turn or replaying the original instruction.
    const restored = await this.rpc.request<{ thread: Thread }>('thread/resume', { threadId: id });
    try {
      if (restored.thread.status.type === 'idle') return await this.read(id);
    } finally {
      if (!this.active.has(id) && !this.starting.has(id))
        await this.rpc.request('thread/unsubscribe', { threadId: id });
    }
  }
  async start(
    directory: string,
    message: string,
    modelSelection?: WorkModelSelection,
    onCreated?: (nativeId: string) => Promise<void>,
    managedWorkspace = false,
  ) {
    requireExternalExecution(
      this.supportsScopedExecution(),
      this.allowExec(),
      this.executionEnabled(),
    );
    await this.connectRPC();
    const projects = managedWorkspace ? [] : await this.listProjects();
    const key = workDirectoryKey(directory);
    let projectId = projects.find((project) =>
      project.roots.some((root) => workDirectoryKey(root.path) === key),
    )?.id;
    requireExternalExecution(
      this.supportsScopedExecution(),
      this.allowExec(),
      this.executionEnabled(),
    );
    if (!managedWorkspace && !projectId && this.projectAPI !== false) {
      try {
        const { project } = await this.rpc.request<{ project: Project }>('project/create', {
          name: path.basename(directory),
          roots: [{ path: directory }],
          idempotencyKey: 'town:' + key,
        });
        projectId = project.id;
      } catch (error) {
        if (!(error instanceof JsonRpcError) || !isUnsupportedCodexMethod('project/create', error))
          throw error;
      }
    }
    requireExternalExecution(
      this.supportsScopedExecution(),
      this.allowExec(),
      this.executionEnabled(),
    );
    const { thread } = await this.rpc.request<{ thread: Thread }>('thread/start', {
      cwd: directory,
      ...(projectId && { projectId }),
      ephemeral: false,
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
      sandbox: 'workspace-write',
      model: modelSelection?.model,
    });
    await onCreated?.(thread.id);
    await this.turn(thread.id, message, false);
    return thread.id;
  }
  send(id: string, message: string, replayTurnId?: string) {
    return this.turn(id, message, true, replayTurnId);
  }
  async steer(id: string, message: string) {
    requireExternalExecution(
      this.supportsScopedExecution(),
      this.allowExec(),
      this.executionEnabled(),
    );
    const turn = this.active.get(id)?.id;
    if (!turn) throw new AgentError(t('turnElsewhere'), 409);
    await this.rpc.request('turn/steer', {
      threadId: id,
      expectedTurnId: turn,
      input: [{ type: 'text', text: message }],
    });
  }
  private async turn(id: string, message: string, resume: boolean, replayTurnId?: string) {
    requireExternalExecution(
      this.supportsScopedExecution(),
      this.allowExec(),
      this.executionEnabled(),
    );
    if (this.active.has(id) || this.starting.has(id))
      throw new AgentError(t('waitForSession'), 409);
    this.starting.add(id);
    try {
      await this.connectRPC();
      let input: Item['content'] = [{ type: 'text', text: message }];
      if (resume) {
        const detail = await this.read(id);
        if (replayTurnId) {
          const original = (detail.records as Turn[]).at(-1);
          if (!original || detail.turns?.at(-1)?.task.id !== replayTurnId)
            throw new AgentError(t('runChanged'), 409);
          input = original.items
            .filter((item) => item.type === 'userMessage')
            .flatMap((item) => item.content || []);
          if (!input.length) throw new AgentError(t('originalMissing'), 409);
        }
        if (detail.turns?.at(-1)?.task.status === 'running')
          throw new AgentError(t('nativeSessionBusy'), 409);
        await this.rpc.request('thread/resume', {
          threadId: id,
          approvalPolicy: 'on-request',
          approvalsReviewer: 'user',
          sandbox: 'workspace-write',
        });
      }
      requireExternalExecution(
        this.supportsScopedExecution(),
        this.allowExec(),
        this.executionEnabled(),
      );
      const { turn } = await this.rpc.request<{ turn: Turn }>('turn/start', {
        threadId: id,
        input,
        approvalPolicy: 'on-request',
        approvalsReviewer: 'user',
        sandboxPolicy: codexWorkSandbox,
      });
      if (turn.status === 'inProgress') this.active.set(id, turn);
      return { turnId: turn.id };
    } finally {
      this.starting.delete(id);
    }
  }
  async cancel(id: string) {
    await this.connectRPC();
    const turn = this.active.get(id)?.id;
    if (!turn) throw new AgentError(t('stopInCodex'), 409);
    // Clean before interruption: turn/completed releases this client's subscription.
    try {
      await this.rpc.request('thread/backgroundTerminals/clean', { threadId: id });
    } catch (error) {
      if (
        !(error instanceof JsonRpcError) ||
        !isUnsupportedCodexMethod('thread/backgroundTerminals/clean', error)
      )
        throw error;
    }
    await this.rpc.request('turn/interrupt', { threadId: id, turnId: turn });
  }
  close() {
    this.rpc.close();
    this.connecting = undefined;
    this.active.clear();
  }
}
