import { t } from '../locales/subagent';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import type { PermissionMode } from '../../shared/security';
import type { SceneTask, SubagentStep, SubagentTaskDetail } from '../../shared/subagent/tasks';
import type { WorkModelSelection } from '../../shared/work/domain';
import type { WorkModelGroup } from '../../shared/work/types';
import { agvExecutor, geminiExecutor, type ExecutorPermission } from '../../shared/work/executor';
import { managedRuntimeEnvironment } from '../platform/runtime-environment';
import { windowsExecutable } from '../platform/windows';
import { followsPortal, requireExternalExecution } from './permissions';
import { ManagedCLI } from './managed-cli';
import { AgentError, agentTaskId, checkedReplayTurn, workTurnUnsupported } from './protocol';
import {
  cliAttachments,
  cliPrompt,
  matchesCliPrompt,
  stageCliFiles,
  verifyReplayFiles,
  type CliFile,
} from './attachments';
import type {
  AgentAdapter,
  AgentCliTurn,
  AgentFile,
  AgentSnapshot,
  AgentTurnTarget,
} from './types';
import {
  geminiHistory,
  geminiSessionId,
  isGeminiHistoryId,
  mergeGeminiHistory,
} from './gemini-history';
import {
  antigravityHistory,
  antigravitySessionId,
  isAntigravityHistoryId,
} from './antigravity-history';
import { historyProject } from './project-identity';
import {
  antigravityProcessEnvironment,
  probeWorkCLI,
  workCLILoginCommand,
  workCLIPath,
} from './cli';
import {
  initializeAntigravity,
  loadAntigravityHistory,
  startAntigravityTurn,
  takeAntigravityFailure,
} from './antigravity-acp';

type GeminiEvent = { timestamp: string } & (
  | { type: 'init'; session_id: string }
  | { type: 'message'; role: 'user' | 'assistant'; content: string; delta?: boolean }
  | { type: 'tool_use'; tool_id: string; tool_name: string; parameters: unknown }
  | {
      type: 'tool_result';
      tool_id: string;
      status: string;
      output?: string;
      error?: { type?: string; message: string };
    }
  | { type: 'error'; severity: string; message: string }
  | { type: 'result'; status: string; error?: { message: string } }
);
type Cli = 'agy' | 'gemini';
type Session = {
  cli?: Cli;
  geminiId?: string;
  model?: string;
  turns: NonNullable<SubagentTaskDetail['turns']>;
  files?: Record<string, CliFile[]>;
};
type ActiveRun = {
  session?: Session;
  stop?: () => void;
  stopReason?: 'cancelled' | 'interrupted';
  done?: Promise<void>;
};

function accessible(program: string, mode: number) {
  return access(program, mode).then(
    () => true,
    () => false,
  );
}

type GoogleCLI = { cli: 'agy'; gemini?: GeminiAdapter } | { cli: 'gemini'; node: string };

export function googleCLIAdapters(
  directory: string,
  agentDirectory: string,
  node: string,
  cliPath = workCLIPath(path.dirname(node)),
  bundledAgy?: string,
  historyHome?: string,
) {
  const gemini = new GeminiAdapter(
    path.join(directory, 'work-gemini-sessions'),
    '',
    path.join(agentDirectory, geminiExecutor.id),
    cliPath,
    { cli: 'gemini', node },
    historyHome,
  );
  const antigravity = new GeminiAdapter(
    path.join(directory, 'work-agv-sessions'),
    bundledAgy,
    path.join(agentDirectory, agvExecutor.id),
    cliPath,
    { cli: 'agy', gemini },
    historyHome,
  );
  return [antigravity, gemini] as const;
}

export class GeminiAdapter implements AgentAdapter {
  nativeRequests?: AgentAdapter['nativeRequests'];
  readonly id: string;
  readonly name: string;
  readonly localHistory = true;
  readonly permissionOptions: readonly ExecutorPermission[];
  readonly models?: (signal: AbortSignal) => Promise<WorkModelGroup[]>;
  permission: () => ExecutorPermission = () => 'follow';
  confirmApproval?: AgentAdapter['confirmApproval'];
  allowExec: () => boolean = () => true;
  executionEnabled: () => boolean = () => true;
  permissionMode: () => PermissionMode = () => 'supervised';
  private active = new Map<string, ActiveRun>();
  private legacyTurns = new Set<ActiveRun>();
  private readonly history:
    ReturnType<typeof geminiHistory> | ReturnType<typeof antigravityHistory>;
  readonly cli: ManagedCLI;
  constructor(
    private directory: string,
    private bundledAgy = process.platform === 'darwin'
      ? '/Applications/Gemini.app/Contents/Helpers/agy'
      : '',
    managedDirectory?: string,
    private cliPath = workCLIPath(),
    private runtime: GoogleCLI = { cli: 'agy' },
    historyHome?: string,
  ) {
    const agy = runtime.cli === 'agy';
    this.history = agy ? antigravityHistory(historyHome) : geminiHistory(historyHome);
    const executor = agy ? agvExecutor : geminiExecutor;
    this.id = executor.id;
    this.name = executor.name;
    this.permissionOptions = agy ? ['follow', 'ask', 'full-access'] : ['follow'];
    if (agy) this.models = this.antigravityModels;
    const env = managedRuntimeEnvironment({
      ...process.env,
      PATH: this.cliPath.join(path.delimiter),
    });
    const cliEnv = agy ? antigravityProcessEnvironment(env) : env;
    this.cli = new ManagedCLI(
      managedDirectory,
      async (directory) => {
        const command = await this.findCommand(directory);
        if (!command) return;
        return { ...command, env: cliEnv };
      },
      () => this.active.size > 0 || this.legacyTurns.size > 0,
      agy ? { command: 'acp', initialize: initializeAntigravity } : undefined,
      cliEnv,
    );
  }

  private async findCommand(managedDirectory?: string) {
    const windows = process.platform === 'win32';
    const { runtime } = this;
    const directories = managedDirectory ? [managedDirectory] : this.cliPath;
    for (const directory of directories) {
      if (runtime.cli === 'agy' || !managedDirectory) {
        const program = path.join(directory, runtime.cli + (windows ? '.exe' : ''));
        if (await accessible(program, constants.X_OK)) return { program, args: [] };
      }
      if (runtime.cli === 'gemini' && (managedDirectory || windows)) {
        // Invoke the npm entry directly. Windows .cmd shims would shell-parse prompts.
        for (const entry of ['bundle/gemini.js', 'dist/index.js']) {
          const script = path.join(directory, 'node_modules/@google/gemini-cli', entry);
          if (await accessible(script, constants.R_OK))
            return { program: runtime.node, args: [script] };
        }
      }
    }
    if (
      runtime.cli === 'agy' &&
      !managedDirectory &&
      this.bundledAgy &&
      (await accessible(this.bundledAgy, constants.X_OK))
    )
      return { program: this.bundledAgy, args: [] };
  }

  async status() {
    const { command } = await this.cli.lookup();
    const available = !!command;
    const canExecute = available && this.allowExec() && this.permissionMode() === 'full-access';
    return {
      id: this.id,
      name: this.name,
      available,
      canExecute,
      capabilities: {
        attachments: 'file' as const,
        steer: false,
        historyImport: true,
        ...(available && this.models && { models: true }),
      },
      message: !available
        ? t('notInstalled', { name: this.name })
        : !this.allowExec()
          ? t('executionDisabled')
          : canExecute
            ? undefined
            : t('fullAccessRequired', { name: this.name }),
    };
  }

  private async antigravityModels(signal: AbortSignal): Promise<WorkModelGroup[]> {
    const { command } = await this.cli.lookup();
    if (!command) throw new AgentError(t('catalogUnavailable', { name: this.name }), 503);
    const { stdout } = await promisify(execFile)(command.program, [...command.args, 'models'], {
      env: command.env,
      timeout: 15000,
      windowsHide: true,
      signal,
    }).catch((error) => {
      if (signal.aborted) throw error;
      throw new AgentError(
        error.killed ? t('catalogTimeout') : t('catalogFailed'),
        error.killed ? 504 : 502,
      );
    });
    const models = new Map<string, { id: string; name: string }>();
    for (const line of stdout.split(/\r?\n/)) {
      const [id, name] = line.split('\t').map((value) => value.trim());
      if (id && name) models.set(id, { id, name });
    }
    if (!models.size) throw new AgentError(t('noModels'));
    return [{ id: '', name: this.name, models: [...models.values()] }];
  }

  async probe() {
    const { command } = await this.cli.lookup();
    if (!command) throw new AgentError(t('notInstalled', { name: this.name }), 503);
    const { program, args } = command;
    const version = await probeWorkCLI(program, args, command.env);
    return {
      name: `${this.name} · ${this.runtime.cli}`,
      version,
      loginCommand: workCLILoginCommand(
        program,
        this.runtime.cli === 'agy' ? [...args, 'login'] : args,
      ),
    };
  }

  async discover() {
    // Legacy Gemini turns were saved under agv. Never offer Work's own sessions
    // again under the independent ID from the CLI's global history.
    const exclude = new Set<string>();
    const directories = [this.directory];
    if (this.runtime.cli === 'gemini')
      directories.push(path.join(path.dirname(this.directory), 'work-agv-sessions'));
    for (const directory of directories) {
      const files = await readdir(directory, { withFileTypes: true }).catch((error) => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      for (const file of files) {
        // Continuations of an existing native import keep the original selection.
        if (!file.isFile() || !file.name.endsWith('.json') || file.name.startsWith('history_'))
          continue;
        const raw = await readFile(path.join(directory, file.name), 'utf8');
        let record: Session;
        try {
          record = JSON.parse(raw);
        } catch {
          // Do not return raw fragments of a private Work record as a discovery error.
          throw new AgentError(t('historyReadFailed'));
        }
        const { cli, geminiId } = record;
        if (geminiId && (cli ?? 'gemini') === this.runtime.cli) exclude.add(geminiId);
      }
    }
    return this.history.list(undefined, exclude);
  }

  private async load(id: string): Promise<Session> {
    const active = this.active.get(id)?.session;
    if (active) return active;
    const raw = await readFile(path.join(this.directory, id + '.json'), 'utf8').catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return;
        throw error;
      },
    );
    if (raw === undefined) {
      if (this.runtime.cli === 'gemini' && isGeminiHistoryId(id)) {
        const { turns } = await this.history.read(id);
        if (!turns?.length) throw new AgentError(t('sessionMissing', { name: this.name }), 404);
        return { cli: 'gemini', geminiId: geminiSessionId(id), turns };
      }
      throw new AgentError(t('sessionMissing', { name: this.name }), 404);
    }
    const session = JSON.parse(raw) as Session;
    // Correct older ACP receipts on read without rewriting the user's history.
    if (session.cli === 'agy') {
      for (const { task, steps } of session.turns) {
        if (task.status !== 'done') continue;
        const error = takeAntigravityFailure(steps);
        if (error) {
          task.status = 'failed';
          task.error = error;
        }
      }
    }
    const last = session.turns.at(-1)!;
    if (last.task.status === 'running') {
      last.task.status = 'interrupted';
      last.task.error = t('clientExited');
      last.task.endedAt = last.steps.at(-1)?.at ?? last.task.createdAt;
    }
    if (this.runtime.cli === 'gemini' && isGeminiHistoryId(id)) {
      const native = await this.history.read(id).catch((error) => {
        if (!(error instanceof AgentError) || error.status !== 404) throw error;
      });
      const merged =
        native?.turns && session.geminiId === geminiSessionId(id)
          ? mergeGeminiHistory(session.turns, native.turns, session.files)
          : undefined;
      if (merged) session.turns = merged;
      if (!merged || native?.turns?.at(-1)?.task.historyOnly)
        session.turns.at(-1)!.task.historyOnly = true;
    }
    return session;
  }

  private async save(id: string, session: Session) {
    const file = path.join(this.directory, id + '.json');
    await writeFile(file + '.tmp', JSON.stringify(session), { mode: 0o600 });
    await rename(file + '.tmp', file);
  }

  async list(selectedIds = new Set<string>()): Promise<AgentSnapshot> {
    const external = new Set<string>();
    const sessions = await Promise.all(
      [...selectedIds].map(async (id) => {
        if (
          this.runtime.cli === 'agy'
            ? isAntigravityHistoryId(id)
            : isGeminiHistoryId(id) &&
              !this.active.has(id) &&
              !(await accessible(path.join(this.directory, id + '.json'), constants.F_OK))
        ) {
          external.add(id);
          return;
        }
        return this.load(id).catch((error) => {
          if (!(error instanceof AgentError) || error.status !== 404) throw error;
        });
      }),
    );
    const tasks = sessions.flatMap((session) => {
      if (!session) return [];
      const { turns } = session;
      const first = turns[0].task;
      const { task: last, steps } = turns.at(-1)!;
      const cli = session.cli ?? 'gemini';
      const canReplay = cli === 'agy' && !!session.geminiId && last.status !== 'running';
      return [
        {
          ...last,
          ...(this.runtime.cli === 'agy' &&
            cli === 'gemini' && { runtimeExecutor: geminiExecutor.id }),
          id: agentTaskId(this.id, first.nativeId!),
          brief: first.brief,
          userMessage: first.userMessage,
          createdAt: first.createdAt,
          turns: turns.length,
          latestTurnId: last.id,
          activeTurnId: last.status === 'running' ? last.id : undefined,
          waiting:
            last.status === 'running'
              ? this.nativeRequests?.waiting(agentTaskId(this.id, first.nativeId!), last.id)
              : undefined,
          nativeOpen: canReplay
            ? { label: t('openAntigravitySession'), target: 'history' as const }
            : { label: t('openExecutionChat'), target: 'work' as const },
          resultPreview:
            last.status === 'done'
              ? steps.findLast((step) => step.kind === 'message')?.output
              : undefined,
        },
      ];
    });
    const selected = external.size
      ? await this.history.list(external)
      : { projects: [], tasks: [] };
    if (
      this.runtime.cli === 'agy' &&
      selected.tasks.some((task) => task.nativeOpen) &&
      (!this.executionEnabled() || !(await this.cli.lookup()).command)
    ) {
      for (const task of selected.tasks) delete task.nativeOpen;
    }
    const projects = new Map(selected.projects.map((row) => [row.id, row]));
    for (const task of tasks) {
      if (task.nativeId && isGeminiHistoryId(task.nativeId)) {
        task.supportsTurnTarget = false;
        if (!task.workdir) continue;
        const project = historyProject(this.id, task.workdir, task.createdAt);
        task.projectId = project.id;
        projects.set(project.id, project);
      }
    }
    return { projects: [...projects.values()], tasks: [...tasks, ...selected.tasks] };
  }

  async read(id: string): Promise<SubagentTaskDetail> {
    if (this.runtime.cli === 'agy' && isAntigravityHistoryId(id)) return this.history.read(id);
    const taskId = agentTaskId(this.id, id);
    const { turns } = await this.load(id);
    const last = turns.at(-1);
    const waiting = last && this.nativeRequests?.waiting(taskId, last.task.id);
    return {
      taskId,
      steps: [],
      turns:
        last && waiting
          ? [...turns.slice(0, -1), { ...last, task: { ...last.task, waiting } }]
          : turns,
    };
  }

  async nativeSessionLaunch(id: string) {
    const imported = this.runtime.cli === 'agy' && isAntigravityHistoryId(id);
    let session: Session;
    let workdir: string | undefined;
    if (imported) {
      if (!this.executionEnabled()) throw new AgentError(t('historyOnly'), 409);
      const [task] = (await this.history.list(new Set([id]))).tasks;
      if (!task?.nativeOpen || !task.workdir) throw new AgentError(t('historyOnly'), 409);
      workdir = task.workdir;
      session = { cli: 'agy', geminiId: antigravitySessionId(id), turns: [] };
    } else session = await this.load(id);
    if (
      this.runtime.cli !== 'agy' ||
      session.cli !== 'agy' ||
      !session.geminiId ||
      this.active.has(id)
    )
      return { kind: 'work' as const };
    const { command } = await this.cli.lookup();
    if (!command) throw new AgentError(t('checkCli'), 503);
    const taskId = agentTaskId(this.id, id);
    const last = session.turns.at(-1)?.task;
    const history = await loadAntigravityHistory(
      command.program,
      command.args,
      workdir ?? last!.workdir!,
      session.geminiId,
      command.env,
    );
    const turns: Session['turns'] = [];
    let next = 0;
    for (const [index, steps] of history.entries()) {
      const message = steps[0]?.input;
      const matched = session.turns.findIndex(
        ({ task }, position) =>
          position >= next &&
          matchesCliPrompt(message, task.userMessage ?? '', session.files?.[task.id] ?? []),
      );
      const error = takeAntigravityFailure(steps);
      const answer = steps.findLast((step) => step.kind === 'message');
      const saved = session.turns[matched];
      const task: SceneTask = saved?.task ?? {
        id: `${taskId}:history-${index}`,
        executor: this.id,
        nativeId: id,
        sceneId: last?.sceneId ?? '',
        workdir: workdir ?? last?.workdir,
        ...(imported && { historyOnly: true as const }),
        createdAt: steps[0]?.at ?? last?.createdAt ?? 0,
        status: error ? 'failed' : answer ? 'done' : 'interrupted',
        error,
        userMessage: message,
      };
      if (saved) {
        if (saved.steps[0]?.attachments?.length) steps[0] = saved.steps[0];
        turns.push(...session.turns.slice(next, matched));
        next = matched + 1;
        if (error && task.status === 'done') {
          task.status = 'failed';
          task.error = error;
        }
      }
      if (answer && task.status === 'done') answer.phase = 'final_answer';
      turns.push({ task, steps });
    }
    if (imported && !turns.length) throw new AgentError(t('sessionNotRestored'), 409);
    turns.push(...session.turns.slice(next));
    return { kind: 'work' as const, detail: { taskId, steps: [], turns } };
  }

  async start(
    directory: string,
    message: string,
    modelSelection?: WorkModelSelection,
    onCreated?: (id: string) => Promise<void>,
    _managedWorkspace?: boolean,
    files?: AgentFile[],
  ) {
    const id = randomUUID();
    await this.submit(id, message, {
      directory,
      onCreated,
      model: modelSelection?.model,
      uploads: files,
    });
    return id;
  }

  send(id: string, message: string, target?: AgentTurnTarget, files?: AgentFile[]) {
    if (this.runtime.cli === 'agy' && isAntigravityHistoryId(id))
      return Promise.reject(new AgentError(t('historyOnly'), 409));
    // An imported journal remains writable by its CLI even after a Work continuation.
    if (target !== undefined && isGeminiHistoryId(id)) return Promise.reject(workTurnUnsupported());
    return this.submit(id, message, { target, uploads: files });
  }

  private async submit(
    id: string,
    message: string,
    input: {
      directory?: string;
      target?: AgentTurnTarget;
      onCreated?: (id: string) => Promise<void>;
      model?: string;
      uploads?: AgentFile[];
    },
  ) {
    const { directory, onCreated, model, uploads } = input;
    requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
    if (this.active.has(id)) throw new AgentError(t('sessionRunning', { name: this.name }), 409);
    const active: ActiveRun = {};
    this.active.set(id, active);
    let legacyRuntime: GeminiAdapter | undefined;
    const release = () => {
      this.active.delete(id);
      legacyRuntime?.legacyTurns.delete(active);
    };
    let discardFiles: (() => Promise<void>) | undefined;
    try {
      const session: Session = directory ? { turns: [], model } : await this.load(id);
      const last = session.turns.at(-1)?.task;
      if (last?.historyOnly) throw new AgentError(t('historyOnly'), 409);
      const replayTurnId = checkedReplayTurn(input.target, last?.id);
      // Older agv records ran Gemini CLI, including records from before the cli field.
      // Keep the original Work ID and log, but pin continuation to the actual runtime.
      const cli = directory ? this.runtime.cli : (session.cli ?? 'gemini');
      if (cli !== this.runtime.cli) {
        if (this.runtime.cli !== 'agy' || !this.runtime.gemini)
          throw new AgentError(t('cliMissing'), 503);
        legacyRuntime = this.runtime.gemini;
        legacyRuntime.legacyTurns.add(active);
      }
      const { command } = await (legacyRuntime ?? this).cli.lookup();
      if (!command) throw new AgentError(t('cliMissing'), 503);
      const { program, args, env } = command;
      const permission = this.permission();
      const ask = !followsPortal(permission);
      if (ask && cli !== 'agy') throw new AgentError(t('approvalRequiresAgy'), 409);
      const checkPermission = () => {
        requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
        if (legacyRuntime)
          requireExternalExecution(
            legacyRuntime.permissionMode(),
            legacyRuntime.allowExec(),
            legacyRuntime.executionEnabled(),
          );
        if (this.permission() !== permission) throw new AgentError(t('syncPermissions'), 409);
      };
      if (session.model && cli !== 'agy') throw new AgentError(t('antigravityRequired'), 409);
      session.cli = cli;
      const workdir = directory ?? last!.workdir!;
      const turnId = randomUUID();
      const createdAt = Date.now();
      const task: SceneTask = {
        id: `${agentTaskId(this.id, id)}:${turnId}`,
        executor: this.id,
        nativeId: id,
        session: id,
        sceneId: '',
        workdir,
        createdAt,
        status: 'running',
        brief: message.split('\n', 1)[0],
        userMessage: message,
      };
      checkPermission();
      const staged = uploads?.length
        ? await stageCliFiles(workdir, turnId, message, uploads)
        : undefined;
      discardFiles = staged?.cleanup;
      const files =
        staged?.files ?? (replayTurnId ? session.files?.[replayTurnId] : undefined) ?? [];
      if (replayTurnId && files.length) await verifyReplayFiles(workdir, files);
      const steps: SubagentStep[] = [{ at: createdAt, kind: 'started', input: message }];
      if (files.length) {
        (session.files ??= {})[task.id] = files;
        steps[0].attachments = cliAttachments(workdir, files);
      }
      session.turns.push({ task, steps });
      if (directory || isGeminiHistoryId(id))
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const recordRun = async () => {
        checkPermission();
        await this.save(id, session);
        active.session = session;
        discardFiles = undefined;
        await onCreated?.(id);
      };
      const confirmSession = ask || !!session.model;
      if (!confirmSession) await recordRun();

      const options = {
        program,
        args,
        cwd: workdir,
        env,
        existingId: session.geminiId,
        message: cliPrompt(message, files),
        steps,
        onSession: async (nativeId: string) => {
          const changed = session.geminiId !== nativeId;
          session.geminiId = nativeId;
          if (confirmSession) await recordRun();
          else if (changed) await this.save(id, session);
        },
      };
      checkPermission();
      const transport =
        cli === 'agy'
          ? startAntigravityTurn({
              ...options,
              files,
              model: session.model,
              checkPermission,
              live: this.nativeRequests && {
                requests: this.nativeRequests,
                taskId: agentTaskId(this.id, id),
                turnId: task.id,
                activity() {
                  task.lastActivityAt = Date.now();
                },
              },
              ask,
              confirmApproval: ({ detail, preview }, signal) =>
                this.confirmApproval?.(
                  {
                    title: this.name,
                    message: t('agentToolPermission'),
                    taskId: agentTaskId(this.id, id),
                    turnId: task.id,
                    detail,
                    preview,
                    signal,
                  },
                  !ask,
                ),
            })
          : this.startGeminiTurn(options);
      active.stop = transport.stop;
      if (confirmSession && 'ready' in transport) await transport.ready;
      active.done = transport.done
        .then(async ({ status, error }) => {
          if (status === 'cancelled' && active.stopReason === 'interrupted') {
            status = 'interrupted';
            error = t('clientExited');
          }
          const finished = { task: { ...task, status, error, endedAt: Date.now() }, steps };
          const answer = steps.findLast((step) => step.kind === 'message');
          if (answer && status === 'done') answer.phase = 'final_answer';
          // Publish completion when the next turn can resume the saved session.
          await this.save(id, { ...session, turns: [...session.turns.slice(0, -1), finished] });
        })
        .finally(release);
      void active.done.catch(() => {});
      return { turnId };
    } finally {
      if (!active.done) release();
      await discardFiles?.();
    }
  }

  private startGeminiTurn({
    program,
    args,
    cwd,
    env,
    existingId,
    message,
    onSession,
    steps,
  }: AgentCliTurn) {
    const flags = ['--approval-mode', 'yolo'];
    if (existingId) flags.push('--resume', existingId);
    const child = spawn(program, [...args, '--output-format', 'stream-json', ...flags], {
      cwd,
      env,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let cancelled = false;
    let success = false;
    let failure: string | undefined;
    let authenticationRequired = false;
    let sessionSaved: Promise<void> | undefined;
    const stop = () => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null || cancelled) return;
      cancelled = true;
      if (process.platform === 'win32') {
        const killer = spawn(
          windowsExecutable('taskkill'),
          ['/PID', String(child.pid), '/T', '/F'],
          { windowsHide: true, stdio: 'ignore' },
        );
        killer.once('error', () => child.kill());
      } else {
        // Gemini starts shell tools in their own process groups.
        const children = new Map<number, number[]>();
        const { stdout } = spawnSync('/bin/ps', ['-ax', '-o', 'pid=,ppid='], {
          encoding: 'utf8',
          timeout: 1000,
        });
        for (const [, pid, parent] of (stdout || '').matchAll(/^\s*(\d+)\s+(\d+)$/gm)) {
          const siblings = children.get(Number(parent)) ?? [];
          siblings.push(Number(pid));
          children.set(Number(parent), siblings);
        }
        const tree = [child.pid];
        for (const pid of tree) tree.push(...(children.get(pid) ?? []));
        for (const pid of tree.reverse()) {
          try {
            process.kill(pid, 'SIGKILL');
          } catch {
            /* The process already exited. */
          }
        }
      }
    };
    createInterface({ input: child.stdout }).on('line', (line) => {
      // Some CLI versions print plain-text startup notices alongside their JSON events.
      let event: GeminiEvent;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      const at = Date.parse(event.timestamp) || Date.now();
      switch (event.type) {
        case 'init':
          sessionSaved ??= onSession(event.session_id).catch(() => {});
          break;
        case 'message': {
          if (event.role !== 'assistant') break;
          const previous = steps.at(-1);
          if (event.delta && previous?.kind === 'message') previous.output += event.content;
          else steps.push({ at, kind: 'message', output: event.content });
          break;
        }
        case 'tool_use':
          steps.push({
            at,
            kind: 'tool',
            callId: event.tool_id,
            name: event.tool_name,
            input: JSON.stringify(event.parameters),
          });
          break;
        case 'tool_result': {
          const denied =
            event.error?.type === 'permission_denied' || event.error?.type === 'policy_violation';
          steps.push({
            at,
            kind: 'tool-result',
            callId: event.tool_id,
            output: event.output ?? event.error?.message,
            failed: event.status === 'error' || denied,
            ...(denied && { denied: true }),
          });
          break;
        }
        case 'error':
          if (event.severity === 'error') failure = event.message;
          break;
        case 'result':
          success = event.status === 'success';
          failure = event.error?.message ?? failure;
          break;
      }
    });
    createInterface({ input: child.stderr }).on('line', (line) => {
      // CLI startup diagnostics may contain credentials. Match the auth error without exposing stderr.
      if (/Please set an Auth method|authentication required|not authenticated/i.test(line))
        authenticationRequired = true;
    });
    child.once('error', () => {
      failure = t('geminiStartFailed');
    });
    child.stdin.on('error', () => {});
    child.stdin.end(message);
    const done = new Promise<number | null>((resolve) => child.once('close', resolve)).then(
      async (code) => {
        await sessionSaved;
        const status = cancelled
          ? 'cancelled'
          : code === 0 && success && !failure
            ? 'done'
            : 'failed';
        const error =
          status === 'failed'
            ? failure || (authenticationRequired ? t('signInGemini') : t('geminiIncomplete'))
            : undefined;
        return { status, error } as const;
      },
    );
    return { done, stop };
  }

  async cancel(id: string) {
    const active = this.active.get(id);
    if (!active) return;
    active.stopReason ??= 'cancelled';
    active.stop?.();
    await active.done;
  }

  close() {
    for (const active of this.active.values()) {
      active.stopReason ??= 'interrupted';
      active.stop?.();
    }
  }
}
