import { t } from '../locales/subagent';
import {
  codexPolicy,
  verifyCodexPolicy,
  type CodexThreadPolicy,
  type CodexTurnPermission,
} from './codex-policy';
import {
  isUnsupportedCodexMethod,
  type ExecutorPermission,
  type WorkRunPolicy,
  type WorkAgentRuntime,
} from '../../shared/work/executor';
import type { PermissionMode } from '../../shared/security';
import {
  externalApprovalNotice,
  externalExecNotice,
  followsPortal,
  requireExternalExecution,
} from './permissions';
import { access, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type {
  NativeQuestion,
  NativeWait,
  SceneTask,
  SubagentStep,
  SubagentTaskDetail,
} from '../../shared/subagent/tasks';
import type { NativeRequests } from './native-requests';
import type { WorkProject } from '../../shared/work/types';
import {
  workDirectoryKey,
  workPreparationIdHeader,
  workTurnIdHeader,
  type WorkModelSelection,
} from '../../shared/work/domain';
import { workRequestId } from '../../shared/work/location';
import type { WorkAttachment } from '../../shared/work/attachments';
import { withoutWorkReceiptInstructions } from '../../shared/work/prompts';
import { codexDirectoryProjectId, directoryProject } from './project-identity';
import { localFileReference } from '../../shared/files/local';
import { JsonRpcError, JsonRpcProcess } from './json-rpc';
import {
  AgentError,
  agentTaskId,
  checkedReplayTurn,
  TurnNotSubmitted,
  workTurnChanged,
} from './protocol';
import type {
  AdmitTurn,
  AgentAdapter,
  AgentFile,
  AgentNativeLifecycle,
  AgentTurnTarget,
} from './types';
import { probeWorkCLI, workCLILoginCommand, workCLIPath } from './cli';
import { ManagedCLI } from './managed-cli';
import { managedRuntimeEnvironment } from '../platform/runtime-environment';

type Item = {
  id: string;
  type: string;
  text?: string;
  delivery?: string | null;
  questions?: unknown;
  phase?: SubagentStep['phase'];
  content?: { type: string; text?: string; path?: string; url?: string }[];
  summary?: string[];
  command?: string;
  query?: string;
  aggregatedOutput?: string;
  exitCode?: number | null;
  success?: boolean | null;
  status?: string;
  tool?: string;
  arguments?: unknown;
  result?: unknown;
  changes?: unknown;
  startedAtMs?: number;
  completedAtMs?: number | null;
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
  status: { type: string; activeFlags?: string[] };
  turns: Turn[];
};
type Project = { id: string; name: string; roots: { path: string }[]; createdAt: number };

function fileChangePreview(changes: unknown) {
  if (!Array.isArray(changes)) return;
  const files: string[] = [];
  for (const change of changes) {
    const kind = change?.kind;
    if (
      !kind ||
      typeof change.path !== 'string' ||
      typeof change.diff !== 'string' ||
      !['add', 'delete', 'update'].includes(kind.type) ||
      kind.movePath ||
      kind.move_path
    )
      return;
    const label =
      kind.type === 'add'
        ? 'codexAddFile'
        : kind.type === 'delete'
          ? 'codexDeleteFile'
          : 'codexUpdateFile';
    files.push(
      [
        t(label, { name: path.basename(change.path) }),
        JSON.stringify(change.path),
        '',
        change.diff,
      ].join('\n'),
    );
  }
  return files.join('\n\n');
}

function codexQuestions(input: unknown): NativeQuestion[] {
  if (!Array.isArray(input)) return [];
  const questions: NativeQuestion[] = [];
  for (const q of input) {
    // Never route password requests through a persisted Work question.
    if (
      q?.isSecret ||
      typeof q?.id !== 'string' ||
      !q.id ||
      typeof q.question !== 'string' ||
      !q.question.trim()
    )
      return [];
    const choices = q.options ?? [];
    if (
      !Array.isArray(choices) ||
      choices.some((o) => typeof o?.label !== 'string' || !o.label.trim())
    )
      return [];
    const options = choices.map((o) => o.label.trim());
    questions.push({
      id: q.id,
      prompt: q.question.trim(),
      options,
      descriptions: choices.map((o) => (typeof o.description === 'string' ? o.description : '')),
      ...(options.length && q.isOther === false ? { optionsOnly: true } : {}),
    });
  }
  return questions;
}

// request_user_input_async is delivered as a completed agent message, not an RPC request.
function asyncQuestions(item: Item): NativeQuestion[] {
  if (item.type !== 'agentMessage' || item.delivery !== 'async' || !Array.isArray(item.questions))
    return [];
  const questions: NativeQuestion[] = [];
  for (const [index, field] of item.questions.entries()) {
    const options = field?.options ?? [];
    if (
      field?.isSecret ||
      typeof field?.title !== 'string' ||
      !field.title.trim() ||
      !Array.isArray(options) ||
      options.some((option) => typeof option !== 'string' || !option.trim())
    )
      return [];
    questions.push({
      id: String(index),
      prompt: field.title.trim(),
      options: options.map((option) => option.trim()),
    });
  }
  // An async message can continue without a reply. Only surface an explicit choice.
  return questions.some((question) => question.options.length) ? questions : [];
}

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
  if (turn?.error || threadStatus === 'systemError') return 'failed';
  return turn?.status === 'completed' ? 'done' : 'unknown';
}

export function codexDetail(thread: Thread): SubagentTaskDetail {
  const taskId = agentTaskId('codex', thread.id);
  return {
    taskId,
    records: thread.turns,
    steps: [],
    turns: thread.turns.map((turn) => {
      const at = (turn.startedAt || thread.createdAt) * 1000;
      // A steer appears as another userMessage in the same turn. If the turn closed
      // first, keep the unanswered form for Work's normal same-thread follow-up.
      const lastInput =
        turn.status === 'completed' &&
        turn.items.findLast(
          (item) =>
            item.type === 'userMessage' ||
            (item.type === 'agentMessage' &&
              item.delivery === 'async' &&
              Array.isArray(item.questions) &&
              item.questions.length > 0),
        );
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
          if (item === lastInput) {
            const questions = asyncQuestions(item);
            if (questions.length)
              return [
                {
                  at: time,
                  kind: 'tool',
                  callId: item.id,
                  name: 'request_user_input_async',
                  input: JSON.stringify({ questions }),
                },
              ];
          }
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
              at: item.completedAtMs ?? time,
              kind: 'tool-result',
              callId: item.id,
              output: item.aggregatedOutput || JSON.stringify(item.result || item.changes || ''),
              failed:
                item.status !== 'completed' ||
                item.success === false ||
                (item.exitCode != null && item.exitCode !== 0),
              ...(item.status === 'declined' && { denied: true }),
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

async function initializeCodex(rpc: JsonRpcProcess) {
  await rpc.request('initialize', {
    clientInfo: { name: 'town_work', title: 'Town Work', version: '1.0.0' },
    capabilities: { experimentalApi: true },
  });
  rpc.notify('initialized');
}

export class CodexAdapter implements AgentAdapter {
  // Only renderer submissions split thread preparation and turn submission across requests.
  readonly permissionOptions = ['follow', 'ask', 'auto-review', 'full-access'] as const;
  permission: () => ExecutorPermission = () => 'follow';
  private prepared = new Map<
    string,
    { permission: CodexTurnPermission; preparationId: string | null; endpoint: string | null }
  >();
  allowExec: () => boolean = () => true;
  executionEnabled: () => boolean = () => true;
  permissionMode: () => PermissionMode = () => 'supervised';
  confirmApproval?: AgentAdapter['confirmApproval'];
  nativeRequests?: NativeRequests;
  readonly id = 'codex';
  readonly name = 'Codex';
  readonly admitsTurn = true;
  private rpc = new JsonRpcProcess();
  private connecting?: Promise<void>;
  private active = new Map<
    string,
    Turn & {
      choice: ExecutorPermission;
      runPolicy: WorkRunPolicy;
      lastActivityAt?: number;
      child?: NativeWait;
    }
  >();
  private submitting = new Map<string, Promise<{ turn: Turn }>>();
  private starting = new Set<string>();
  readonly cli: ManagedCLI;
  private binary = '';
  private standalone = false;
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
    this.env = managedRuntimeEnvironment({
      ...process.env,
      PATH: workCLIPath(nodeDirectory).join(path.delimiter),
    });
    this.cli = new ManagedCLI(
      managedDirectory,
      (directory) => this.findBinary(directory),
      () => !!(this.active.size || this.starting.size || this.prepared.size),
      {
        command: 'app-server',
        initialize: initializeCodex,
        changed: () => {
          this.close();
          this.binary = '';
          this.summaries.clear();
        },
      },
      this.env,
    );
    // Item IDs belong to a turn. Concurrent threads can reuse the same local ID.
    const itemKey = (thread: string, turn: string, item: string) =>
      JSON.stringify([thread, turn, item]);
    const fileChanges = new Map<string, unknown>();
    const pending = new Map<
      string | number,
      { thread: string; turn: string; controller: AbortController }
    >();
    const check = () =>
      requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
    this.rpc.closed = () => {
      for (const request of pending.values()) request.controller.abort();
      pending.clear();
      fileChanges.clear();
      this.connecting = undefined;
      this.projectAPI = undefined;
      this.prepared.clear();
      this.active.clear();
    };
    this.rpc.notification = async (method, params) => {
      const threadId = params?.threadId;
      const active = this.active.get(threadId);
      if (threadId && method.startsWith('item/')) {
        const now = Date.now();
        if (active && active.id === params.turnId) {
          active.lastActivityAt = now;
          const item = params.item;
          if (method === 'item/completed' && item?.id && this.nativeRequests) {
            const questions = asyncQuestions(item);
            const key = 'async:' + itemKey(threadId, active.id, item.id);
            if (questions.length && !pending.has(key)) {
              const controller = new AbortController();
              pending.set(key, { thread: threadId, turn: active.id, controller });
              const taskId = agentTaskId(this.id, threadId);
              void this.nativeRequests
                .ask(
                  taskId,
                  taskId + ':' + active.id,
                  'async:' + item.id,
                  questions,
                  controller.signal,
                  check,
                  async (answers) => {
                    if (this.active.get(threadId) !== active)
                      throw new AgentError(t('runChanged'), 409);
                    await this.steer(
                      threadId,
                      questions.map((q) => q.prompt + '\n' + answers.get(q.id)).join('\n\n'),
                      taskId + ':' + active.id,
                    );
                  },
                )
                .finally(() => {
                  if (pending.get(key)?.controller === controller) pending.delete(key);
                })
                .catch(() => controller.abort());
            }
          }
          if (
            method === 'item/started' &&
            item?.type === 'collabAgentToolCall' &&
            item.tool === 'wait' &&
            item.senderThreadId === threadId &&
            Array.isArray(item.receiverThreadIds)
          ) {
            active.child = {
              kind: 'child',
              turnId: `${agentTaskId(this.id, threadId)}:${active.id}`,
              requestId: item.id,
              since: now,
              childIds: item.receiverThreadIds.map((id: string) => agentTaskId(this.id, id)),
            };
          }
          if (method === 'item/completed' && item?.id === active.child?.requestId)
            delete active.child;
        }
        for (const parent of this.active.values())
          if (parent.child?.childIds?.includes(agentTaskId(this.id, threadId)))
            parent.lastActivityAt = now;
      }
      if (
        method === 'item/started' &&
        params.item.type === 'fileChange' &&
        (this.active.get(params.threadId)?.id === params.turnId ||
          this.starting.has(params.threadId))
      )
        fileChanges.set(itemKey(threadId, params.turnId, params.item.id), params.item.changes);
      if (method === 'item/completed')
        fileChanges.delete(itemKey(threadId, params.turnId, params.item.id));
      if (method === 'serverRequest/resolved') {
        const request = pending.get(params.requestId);
        if (request && (!threadId || request.thread === threadId)) request.controller.abort();
      }
      if (method === 'turn/completed') {
        for (const request of pending.values())
          if (request.thread === threadId && request.turn === params.turn.id)
            request.controller.abort();
        // A fast turn can finish before the turn/start receipt installs its active entry.
        const starting = this.submitting.get(threadId);
        if (starting) await starting.catch(() => undefined);
        if (this.active.get(threadId)?.id !== params.turn.id) return;
        this.active.delete(threadId);
        this.summaries.delete(threadId);
        // Release the native thread after each turn so the other client can resume it.
        void this.rpc.request('thread/unsubscribe', { threadId }).catch(() => {});
      }
    };
    this.rpc.serverRequest = async (method, params, id) => {
      const input = method === 'item/tool/requestUserInput';
      const permissions = method === 'item/permissions/requestApproval';
      const fileChange = method === 'item/fileChange/requestApproval';
      if (
        !input &&
        !permissions &&
        !fileChange &&
        method !== 'item/commandExecution/requestApproval'
      )
        throw new AgentError(t('respondInCodex', { method }), 409);
      const denied = permissions ? { permissions: {}, scope: 'turn' } : { decision: 'decline' };
      // Other clients can own a turn on the shared socket. Leave their decisions to them.
      if (!params?.turnId || !params.threadId || pending.has(id)) return;
      const taskId = agentTaskId(this.id, params.threadId);
      const turnId = `${taskId}:${params.turnId}`;
      const controller = new AbortController();
      pending.set(id, { thread: params.threadId, turn: params.turnId, controller });
      let release: (() => void) | undefined;
      try {
        const starting = this.submitting.get(params.threadId);
        if (starting) await starting.catch(() => undefined);
        const active = this.active.get(params.threadId);
        if (controller.signal.aborted || !active || active.id !== params.turnId) return;
        check();
        if (input) {
          const answers = await this.nativeRequests?.ask(
            taskId,
            turnId,
            id,
            codexQuestions(params.questions),
            controller.signal,
            check,
          );
          if (controller.signal.aborted) return;
          return {
            answers: Object.fromEntries(
              Array.from(answers ?? [], ([key, answer]) => [key, { answers: [answer] }]),
            ),
          };
        }
        if (!this.confirmApproval || active.choice !== this.permission()) return denied;
        if (
          params.availableDecisions != null &&
          (!Array.isArray(params.availableDecisions) ||
            !params.availableDecisions.includes('accept'))
        )
          return { decision: 'cancel' };
        release = this.nativeRequests?.approval(taskId, turnId, id, controller.signal);
        const changes = fileChange
          ? fileChanges.get(itemKey(params.threadId, params.turnId, params.itemId))
          : undefined;
        const allowed = await this.confirmApproval(
          {
            taskId,
            turnId,
            reason: typeof params.reason === 'string' ? params.reason : undefined,
            title: t('codexExecutor'),
            message: permissions
              ? t('codexPermissions')
              : fileChange
                ? t('codexFileChange')
                : t('codexAction'),
            preview: !params.grantRoot && !params.reason ? fileChangePreview(changes) : undefined,
            detail: JSON.stringify({ ...params, changes }, null, 2),
            scope: permissions ? 'turn' : undefined,
            signal: controller.signal,
          },
          followsPortal(active.choice) &&
            !permissions &&
            !params.grantRoot &&
            !params.additionalPermissions,
        );
        if (controller.signal.aborted) return;
        if (
          !allowed ||
          active.choice !== this.permission() ||
          this.active.get(params.threadId) !== active
        )
          return denied;
        check();
        return permissions
          ? {
              permissions: Object.fromEntries(
                Object.entries(params.permissions).filter(([, value]) => value != null),
              ),
              scope: 'turn',
            }
          : { decision: 'accept' };
      } catch {
        if (input) return controller.signal.aborted ? undefined : { answers: {} };
        return controller.signal.aborted
          ? undefined
          : permissions
            ? { permissions: {}, scope: 'turn' }
            : { decision: 'cancel' };
      } finally {
        release?.();
        if (pending.get(id)?.controller === controller) pending.delete(id);
      }
    };
  }
  private env: NodeJS.ProcessEnv;
  private async findBinary(directory?: string) {
    const candidates = directory
      ? [
          path.join(
            directory,
            'node_modules/.bin',
            process.platform === 'win32' ? 'codex.cmd' : 'codex',
          ),
          // Older desktop releases installed a standalone launcher.
          path.join(directory, process.platform === 'win32' ? 'codex.cmd' : 'bin/codex'),
        ]
      : this.candidates;
    for (const candidate of candidates) {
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
            return { program: binary, args: [], env: this.env };
          }
        }
      } else return { program: candidate, args: [], env: this.env };
    }
  }
  async status() {
    if (!this.binary || this.standalone) {
      const { command, source, executable } = await this.cli.lookup();
      this.binary = command?.program ?? '';
      // A user-selected binary must not silently connect to a different running CLI.
      this.standalone = source === 'managed' || !!executable;
    }
    return {
      id: this.id,
      name: this.name,
      available: !!this.binary,
      canExecute: !!this.binary && this.allowExec() && this.permissionMode() === 'full-access',
      capabilities: {
        attachments: 'image' as const,
        models: true,
        steer: true,
        steerAttachments: true,
      },
      message: this.binary
        ? !this.allowExec()
          ? externalExecNotice()
          : this.permissionMode() === 'full-access'
            ? undefined
            : externalApprovalNotice()
        : t('installCodex'),
    };
  }
  async probe(): Promise<WorkAgentRuntime> {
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
        this.standalone || owner === undefined
          ? undefined
          : await realpath(socket).catch(() => undefined);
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
      await initializeCodex(this.rpc);
    })().catch((error) => {
      this.connecting = undefined;
      this.rpc.close();
      throw error;
    }));
  }
  private async prepareThread(
    method: 'thread/start' | 'thread/resume',
    params: {
      cwd?: string;
      threadId?: string;
      projectId?: string;
      ephemeral?: boolean;
      model?: string;
    },
  ) {
    if (params.threadId) this.prepared.delete(params.threadId);
    requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
    const choice = this.permission();
    const expected = codexPolicy(choice);
    const result = await this.rpc.request<{ thread: Thread } & CodexThreadPolicy>(method, {
      ...params,
      ...expected,
    });
    const permission = verifyCodexPolicy(choice, expected, result);
    if (
      !permission ||
      !result?.thread?.id ||
      (params.threadId && result.thread.id !== params.threadId)
    ) {
      if (result?.thread?.id)
        await this.rpc
          .request('thread/unsubscribe', { threadId: result.thread.id })
          .catch(() => {});
      throw new AgentError(t('codexApprovalUnavailable'), 409);
    }
    return { result, permission };
  }
  private releaseThread(threadId: string) {
    this.prepared.delete(threadId);
    this.summaries.delete(threadId);
    return this.rpc.request('thread/unsubscribe', { threadId });
  }
  async native(request: Request, lifecycle?: AgentNativeLifecycle) {
    const method = new URL(request.url).pathname.slice(1);
    const params = await request.json();
    const allowed: Record<string, string[]> = {
      'model/list': ['limit', 'cursor'],
      'project/list': ['limit', 'cursor'],
      'project/create': ['name', 'roots', 'idempotencyKey'],
      'thread/start': ['cwd', 'projectId', 'ephemeral', 'model'],
      'thread/resume': ['threadId'],
      'thread/unsubscribe': ['threadId'],
      'turn/start': ['threadId', 'input'],
      'turn/steer': ['threadId', 'expectedTurnId', 'input'],
      'turn/interrupt': ['threadId', 'turnId'],
      'thread/backgroundTerminals/clean': ['threadId'],
    };
    if (
      !Object.hasOwn(allowed, method) ||
      Object.keys(params).some((key) => !allowed[method].includes(key))
    )
      throw new AgentError(t('invalidCodexRequest'), 400);
    if (method === 'thread/start' && params.ephemeral !== false)
      throw new AgentError(t('invalidCodexPermissions'), 400);
    const id = params.threadId;
    if (
      ['thread/resume', 'thread/unsubscribe', 'turn/start'].includes(method) &&
      (typeof id !== 'string' || !id)
    )
      throw new AgentError(t('invalidCodexLaunch'), 400);
    const preparationId = request.headers.get(workPreparationIdHeader);
    const endpoint = request.headers.get('X-Being-Endpoint');
    if (preparationId !== null && !workRequestId.test(preparationId))
      throw new AgentError(t('invalidCodexRequest'), 400);
    const checkRequest = () => {
      if (lifecycle) lifecycle.checkRequest();
      else request.signal.throwIfAborted();
    };
    if (method === 'turn/start' || method === 'thread/unsubscribe') {
      const prepared = this.prepared.get(id);
      if (
        !prepared ||
        prepared.preparationId !== preparationId ||
        prepared.endpoint !== endpoint ||
        (method === 'thread/unsubscribe' && !preparationId)
      )
        throw new AgentError(t('codexApprovalUnavailable'), 409);
      if (this.active.has(id) || this.starting.has(id))
        throw new AgentError(t('waitForSession'), 409);
      this.starting.add(id);
      try {
        if (method === 'thread/unsubscribe') return Response.json(await this.releaseThread(id));
        requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
        const submit = async () => {
          const expected = request.headers.get(workTurnIdHeader);
          if (expected !== null) await this.checkPredecessor(id, expected);
          checkRequest();
          if (this.prepared.get(id) !== prepared)
            throw new AgentError(t('codexApprovalUnavailable'), 409);
          const { result, runPolicy } = await this.submitTurn(
            id,
            params.input,
            prepared.permission,
          );
          return {
            response: Response.json(result),
            receipt: { turnId: result.turn.id, runPolicy },
          };
        };
        return lifecycle
          ? await lifecycle.turn(id, params.input, submit)
          : (await submit()).response;
      } finally {
        if (this.prepared.get(id) === prepared) await this.releaseThread(id).catch(() => {});
        this.starting.delete(id);
      }
    }
    const executes = ['project/create', 'thread/start', 'thread/resume', 'turn/steer'].includes(
      method,
    );
    if (executes)
      requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
    await this.connectRPC();
    if (executes)
      requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
    if (
      method === 'turn/steer' &&
      (!params.expectedTurnId || this.active.get(params.threadId)?.id !== params.expectedTurnId)
    )
      throw workTurnChanged();
    if (method === 'thread/backgroundTerminals/clean' || method === 'turn/interrupt') {
      const turn = this.active.get(params.threadId)?.id;
      if (!turn || (method === 'turn/interrupt' && params.turnId !== turn))
        throw new AgentError(t('stopInCodex'), 409);
    }
    if (method === 'thread/start' || method === 'thread/resume') {
      if (id && (this.starting.has(id) || this.prepared.get(id)?.preparationId))
        throw new AgentError(t('waitForSession'), 409);
      if (id) this.starting.add(id);
      try {
        if (method === 'thread/resume') {
          const { status } = await this.latestForResume(id);
          if (status === 'running') throw new AgentError(t('sessionBusy'), 409);
        }
        checkRequest();
        const { result, permission } = await this.prepareThread(method, params);
        const threadId = result.thread.id;
        try {
          if (method === 'thread/start') await lifecycle?.created(threadId);
          checkRequest();
        } catch (error) {
          await this.releaseThread(threadId).catch(() => {});
          throw error;
        }
        this.prepared.set(threadId, { permission, preparationId, endpoint });
        return Response.json(result);
      } finally {
        if (id) this.starting.delete(id);
      }
    }
    return Response.json(await this.rpc.request(method, params));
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
    const tasks = await Promise.all(
      threads.map((thread) => {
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
        return this.threadTask(
          thread,
          selectedIds.has(thread.id) ? 'summary' : 'listed',
          projectId,
        );
      }),
    );
    return { projects, tasks };
  }
  async selectedTasks(ids: Set<string>) {
    await this.connectRPC();
    const tasks = await Promise.allSettled(
      [...ids].map(async (threadId) => {
        const { thread } = await this.rpc.request<{ thread: Thread }>('thread/read', { threadId });
        if (thread.id === threadId) return this.threadTask(thread, 'direct');
      }),
    );
    return tasks.flatMap((task) => (task.status === 'fulfilled' && task.value ? [task.value] : []));
  }
  private async threadTask(
    thread: Thread,
    mode: 'listed' | 'summary' | 'direct',
    projectId?: string,
  ): Promise<SceneTask> {
    const previous = this.summaries.get(thread.id);
    if (
      mode !== 'listed' &&
      !this.active.has(thread.id) &&
      (!previous ||
        previous.updatedAt !== thread.updatedAt ||
        previous.status === 'running' ||
        previous.status === 'unknown')
    ) {
      const turns = await this.readTurns(thread, 'summary').catch((error) => {
        // An unreadable journal affects one row. Direct checks must still report failure.
        if (mode === 'direct') throw error;
        return [];
      });
      const turn = turns.at(-1);
      this.summaries.set(thread.id, {
        updatedAt: thread.updatedAt,
        status: codexTurnStatus(turn, thread.status.type),
        turnId: turn?.id,
      });
    }
    const id = agentTaskId(this.id, thread.id);
    const summary = this.summaries.get(thread.id);
    const active =
      this.active.get(thread.id)?.id ||
      (summary?.status === 'running' ? summary.turnId : undefined);
    const latest = active ?? summary?.turnId;
    const local = this.active.get(thread.id);
    const activeTurnId = active ? `${id}:${active}` : undefined;
    let waiting = activeTurnId
      ? (this.nativeRequests?.waiting(id, activeTurnId) ?? local?.child)
      : undefined;
    // A request owned by another client is observable, but has no local answer channel.
    const flag = thread.status.activeFlags?.find(
      (flag) => flag === 'waitingOnApproval' || flag === 'waitingOnUserInput',
    );
    if (!waiting && activeTurnId && flag)
      waiting = {
        kind: flag === 'waitingOnApproval' ? 'approval' : 'input',
        turnId: activeTurnId,
        requestId: flag,
        since: thread.updatedAt * 1000,
      };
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
      activeTurnId,
      waiting,
      lastActivityAt: local?.lastActivityAt,
      runPolicy: local?.runPolicy,
      latestTurnId: latest ? `${id}:${latest}` : undefined,
      status:
        this.active.has(thread.id) || thread.status.type === 'active'
          ? 'running'
          : thread.status.type === 'systemError'
            ? 'failed'
            : summary?.status || 'unknown',
    };
  }
  async nativeSessionLaunch(threadId: string) {
    return { kind: 'codex' as const, threadId };
  }
  private async readTurns(
    { id, turns: fallback = [] }: { id: string; turns?: Turn[] },
    view: 'history' | 'latest' | 'summary',
  ) {
    const latestOnly = view !== 'history';
    const turns: Turn[] = [];
    let cursor: string | null = null;
    do {
      const page: { data: Turn[]; nextCursor: string | null } = await this.rpc
        .request<{ data: Turn[]; nextCursor: string | null }>('thread/turns/list', {
          threadId: id,
          limit: latestOnly ? 1 : 100,
          sortDirection: latestOnly ? 'desc' : 'asc',
          ...(!latestOnly && { cursor }),
          ...(this.projectAPI !== false && {
            itemsView: view === 'summary' ? 'notLoaded' : 'full',
          }),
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
                return { thread: { turns: fallback } };
              throw readError;
            });
          // Legacy thread/read returns the complete journal in chronological order.
          return {
            data: latestOnly ? live.thread.turns.slice(-1) : live.thread.turns,
            nextCursor: null,
          };
        });
      // If the server ignored limit: 1, the last row of a descending page is older.
      if (latestOnly && page.data.length > 1) throw workTurnChanged(t('runChanged'));
      turns.push(...page.data);
      cursor = page.nextCursor;
    } while (!latestOnly && cursor);
    return turns;
  }
  private async latestForResume(id: string, replay = false) {
    const { thread } = await this.rpc.request<{ thread: Thread }>('thread/read', { threadId: id });
    const last = (await this.readTurns(thread, replay ? 'latest' : 'summary')).at(-1);
    const status = this.active.has(id) ? 'running' : codexTurnStatus(last, thread.status.type);
    if (this.summaries.get(id)?.turnId !== last?.id) this.summaries.delete(id);
    return { last, status };
  }
  async read(id: string) {
    await this.connectRPC();
    const { thread } = await this.rpc.request<{ thread: Thread }>('thread/read', { threadId: id });
    const turns = await this.readTurns(thread, 'history');
    const active = this.active.get(id);
    const summary = this.summaries.get(id);
    // Two external turns may share updatedAt. Recheck a stale list entry on the next scan.
    if (
      !active &&
      summary &&
      summary.updatedAt === thread.updatedAt &&
      summary.turnId !== turns.at(-1)?.id
    )
      this.summaries.delete(id);
    if (active) {
      const latest = turns.at(-1);
      if (latest?.id !== active.id) turns.push(active);
      else if (latest.status === 'interrupted' && latest.completedAt == null && !latest.error)
        latest.status = 'inProgress';
    }
    const detail = codexDetail({ ...thread, turns });
    if (active) {
      const task = detail.turns!.at(-1)!.task;
      task.runPolicy = active.runPolicy;
      task.waiting = this.nativeRequests?.waiting(detail.taskId, task.id) ?? active.child;
      task.lastActivityAt = active.lastActivityAt;
    }
    return detail;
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
      if (!this.active.has(id) && !this.starting.has(id) && !this.prepared.has(id))
        await this.rpc.request('thread/unsubscribe', { threadId: id });
    }
  }
  async start(
    directory: string,
    message: string,
    modelSelection?: WorkModelSelection,
    onCreated?: (nativeId: string, policy?: WorkRunPolicy) => Promise<void>,
    managedWorkspace = false,
  ) {
    requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
    await this.connectRPC();
    const projects = managedWorkspace ? [] : await this.listProjects();
    const key = workDirectoryKey(directory);
    let projectId = projects.find((project) =>
      project.roots.some((root) => workDirectoryKey(root.path) === key),
    )?.id;
    requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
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
    requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
    const {
      result: { thread },
      permission,
    } = await this.prepareThread('thread/start', {
      cwd: directory,
      ...(projectId && { projectId }),
      ephemeral: false,
      model: modelSelection?.model,
    });
    await this.turn(thread.id, message, { permission, onCreated });
    return thread.id;
  }
  send(
    id: string,
    message: string,
    target?: AgentTurnTarget,
    _files?: AgentFile[],
    admit?: AdmitTurn,
  ) {
    return this.turn(id, message, undefined, target, admit);
  }
  async steer(id: string, message: string, expectedTurnId: string) {
    requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
    const prefix = agentTaskId(this.id, id) + ':';
    const turn = expectedTurnId.slice(prefix.length);
    if (!expectedTurnId.startsWith(prefix) || !turn || this.active.get(id)?.id !== turn)
      throw workTurnChanged();
    await this.rpc.request('turn/steer', {
      threadId: id,
      expectedTurnId: turn,
      input: [{ type: 'text', text: message }],
    });
  }
  // Another client can finish a turn before thread/resume grants us the writer.
  // Check the journal while the caller owns the writer.
  private async checkPredecessor(id: string, encodedTurnId: string, retry = false) {
    const last = (await this.readTurns({ id }, 'summary')).at(-1);
    const status = codexTurnStatus(last);
    if (
      !last ||
      status === 'unknown' ||
      status === 'running' ||
      (retry && status === 'done') ||
      encodeURIComponent(agentTaskId(this.id, id) + ':' + last.id) !== encodedTurnId
    )
      throw workTurnChanged(t('runChanged'));
  }
  private async turn(
    id: string,
    message: string,
    created?: {
      permission: CodexTurnPermission;
      onCreated?: (nativeId: string, policy?: WorkRunPolicy) => Promise<void>;
    },
    target?: AgentTurnTarget,
    admit?: AdmitTurn,
  ) {
    if (!created)
      requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
    if (this.active.has(id) || this.starting.has(id) || this.prepared.get(id)?.preparationId)
      throw new AgentError(t('waitForSession'), 409);
    this.starting.add(id);
    let permission: CodexTurnPermission | undefined;
    let submitted = false;
    try {
      let input: Item['content'] = [{ type: 'text', text: message }];
      if (created) {
        permission = created.permission;
        await created.onCreated?.(id, permission.runPolicy);
      } else {
        await this.connectRPC();
        const retry = typeof target === 'string';
        const { last, status } = await this.latestForResume(id, retry);
        if (status === 'running') throw new AgentError(t('nativeSessionBusy'), 409);
        if (checkedReplayTurn(target, last && agentTaskId(this.id, id) + ':' + last.id)) {
          if (!last?.items) throw new AgentError(t('originalMissing'), 409);
          input = last.items
            .filter((item) => item.type === 'userMessage')
            .flatMap((item) => item.content || [])
            .map((part) =>
              part.type === 'text' && part.text
                ? { ...part, text: withoutWorkReceiptInstructions(part.text) }
                : part,
            );
          if (!input.length) throw new AgentError(t('originalMissing'), 409);
        }
        // Keep this mapping before turn/start so ambiguous submissions retain their receipts.
        try {
          permission = (await this.prepareThread('thread/resume', { threadId: id })).permission;
        } catch (error) {
          if (
            error instanceof JsonRpcError &&
            error.message.includes('already has an active writer')
          )
            throw new AgentError(t('codexWriterConflict'), 409);
          throw error;
        }
        if (target !== undefined)
          await this.checkPredecessor(
            id,
            encodeURIComponent(retry ? target : target.inputTurnId),
            retry,
          );
        // Returning a pending receipt ends the caller's signal. Admit only after preflight.
        const admission = admit?.();
        if (admission) await admission;
      }
      const { result, runPolicy } = await this.submitTurn(id, input, permission, () => {
        submitted = true;
      });
      return { turnId: result.turn.id, runPolicy };
    } catch (error) {
      if (submitted) throw error;
      if (permission) await this.releaseThread(id).catch(() => {});
      if (created) throw error;
      throw new TurnNotSubmitted(error);
    } finally {
      this.starting.delete(id);
    }
  }
  private async submitTurn(
    threadId: string,
    input: Item['content'],
    permission: CodexTurnPermission,
    onSubmit?: () => void,
  ) {
    if (permission.choice !== this.permission())
      throw new AgentError(t('codexApprovalUnavailable'), 409);
    const { approvalPolicy, approvalsReviewer, sandboxPolicy, runPolicy } = permission;
    requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
    const submission = this.rpc.request<{ turn: Turn }>('turn/start', {
      threadId,
      input,
      approvalPolicy,
      approvalsReviewer,
      sandboxPolicy,
    });
    // Once the RPC is sent, a missing receipt no longer proves the writer is unused.
    this.prepared.delete(threadId);
    onSubmit?.();
    this.submitting.set(threadId, submission);
    try {
      const result = await submission;
      if (typeof result?.turn?.id !== 'string' || !result.turn.id.trim())
        throw new AgentError(t('codexTurnUnconfirmed'));
      if (result.turn.status === 'inProgress')
        this.active.set(threadId, { ...result.turn, choice: permission.choice, runPolicy });
      return { result, runPolicy };
    } finally {
      this.submitting.delete(threadId);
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
