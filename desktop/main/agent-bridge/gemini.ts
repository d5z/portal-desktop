import { t } from '../locales/subagent';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import type { PermissionMode } from '../../shared/security';
import type { SceneTask, SubagentStep, SubagentTaskDetail } from '../../shared/subagent/tasks';
import type { WorkModelSelection } from '../../shared/work/domain';
import type { WorkModelGroup } from '../../shared/work/types';
import type { ApprovalPrompt } from '../chat/tool-approval';
import { agvExecutor, type ExecutorPermission } from '../../shared/work/executor';
import { windowsExecutable } from '../platform/windows';
import { requireExternalExecution } from './permissions';
import { AgentError, agentTaskId } from './protocol';
import {
  cliAttachments,
  cliPrompt,
  stageCliFiles,
  verifyReplayFiles,
  type CliFile,
} from './attachments';
import type { AgentAdapter, AgentCliTurn, AgentFile } from './types';
import {
  antigravityProcessEnvironment,
  probeWorkCLI,
  workCLILoginCommand,
  workCLIPath,
} from './cli';
import {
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
      error?: { message: string };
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
type ActiveRun = { session?: Session; stop?: () => void; done?: Promise<void> };

export class GeminiAdapter implements AgentAdapter {
  readonly id = agvExecutor.id;
  readonly name = agvExecutor.name;
  readonly permissionOptions = ['follow', 'ask', 'full-access'] as const;
  permission: () => ExecutorPermission = () => 'follow';
  confirmApproval?: (request: ApprovalPrompt) => Promise<boolean>;
  allowExec: () => boolean = () => true;
  executionEnabled: () => boolean = () => true;
  permissionMode: () => PermissionMode = () => 'supervised';
  private active = new Map<string, ActiveRun>();
  constructor(
    private directory: string,
    private bundledAgy = process.platform === 'darwin'
      ? '/Applications/Gemini.app/Contents/Helpers/agy'
      : '',
    private managedDirectory?: string,
    private cliPath = workCLIPath(),
  ) {}

  private environment(cli: Cli) {
    const env = { ...process.env, PATH: this.cliPath.join(path.delimiter) };
    return cli === 'agy' ? antigravityProcessEnvironment(env) : env;
  }

  private async command(preferred?: Cli) {
    const directories = this.cliPath;
    if (preferred !== 'gemini') {
      const candidates = directories.map((dir) =>
        path.join(dir, process.platform === 'win32' ? 'agy.exe' : 'agy'),
      );
      if (this.bundledAgy) candidates.push(this.bundledAgy);
      if (this.managedDirectory)
        candidates.push(
          path.join(this.managedDirectory, process.platform === 'win32' ? 'agy.exe' : 'agy'),
        );
      for (const program of candidates) {
        if (
          await access(program, constants.X_OK).then(
            () => true,
            () => false,
          )
        )
          return { cli: 'agy' as const, program, args: [] };
      }
      if (preferred === 'agy') return;
    }
    for (const directory of directories) {
      const executable = path.join(
        directory,
        process.platform === 'win32' ? 'gemini.exe' : 'gemini',
      );
      if (
        await access(executable, constants.X_OK).then(
          () => true,
          () => false,
        )
      )
        return { cli: 'gemini' as const, program: executable, args: [] };
      if (process.platform === 'win32') {
        // Run the npm entry point directly so prompts never pass through cmd.exe.
        const script = path.join(directory, 'node_modules/@google/gemini-cli/dist/index.js');
        if (
          await access(script).then(
            () => true,
            () => false,
          )
        )
          return { cli: 'gemini' as const, program: 'node.exe', args: [script] };
      }
    }
  }

  async status() {
    const command = await this.command();
    const available = !!command;
    const unsupported = command?.cli === 'gemini' && this.permission() === 'ask';
    const canExecute =
      available && !unsupported && this.allowExec() && this.permissionMode() === 'full-access';
    return {
      id: this.id,
      name: this.name,
      available,
      canExecute,
      capabilities: {
        attachments: 'file' as const,
        steer: false,
        historyImport: false,
        ...(command?.cli === 'agy' && { models: true }),
      },
      message: !available
        ? t('installGemini', { name: this.name })
        : !this.allowExec()
          ? t('executionDisabled')
          : unsupported
            ? t('approvalRequiresAgy')
            : canExecute
              ? undefined
              : t('fullAccessRequired', { name: this.name }),
    };
  }

  async models(signal: AbortSignal): Promise<WorkModelGroup[]> {
    const command = await this.command('agy');
    if (!command) throw new AgentError(t('catalogUnavailable', { name: this.name }), 503);
    const { stdout } = await promisify(execFile)(command.program, [...command.args, 'models'], {
      env: this.environment(command.cli),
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
    const command = await this.command();
    if (!command) throw new AgentError(t('notInstalled', { name: this.name }), 503);
    const { program, args } = command;
    const version = await probeWorkCLI(program, args, this.environment(command.cli));
    return {
      name: command.cli === 'agy' ? `${this.name} · agy` : 'Gemini CLI · gemini',
      version,
      loginCommand: workCLILoginCommand(program, args),
    };
  }

  private async load(id: string): Promise<Session> {
    const active = this.active.get(id)?.session;
    if (active) return active;
    const raw = await readFile(path.join(this.directory, id + '.json'), 'utf8').catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT')
          throw new AgentError(t('sessionMissing', { name: this.name }), 404);
        throw error;
      },
    );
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
    return session;
  }

  private async save(id: string, session: Session) {
    const file = path.join(this.directory, id + '.json');
    await writeFile(file + '.tmp', JSON.stringify(session), { mode: 0o600 });
    await rename(file + '.tmp', file);
  }

  async list(selectedIds = new Set<string>()) {
    const sessions = await Promise.all(
      [...selectedIds].map((id) =>
        this.load(id).catch((error) => {
          if (!(error instanceof AgentError) || error.status !== 404) throw error;
        }),
      ),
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
          id: agentTaskId(this.id, first.nativeId!),
          brief: first.brief,
          userMessage: first.userMessage,
          createdAt: first.createdAt,
          turns: turns.length,
          activeTurnId: last.status === 'running' ? last.id : undefined,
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
    return { projects: [], tasks };
  }

  async read(id: string): Promise<SubagentTaskDetail> {
    return { taskId: agentTaskId(this.id, id), steps: [], turns: (await this.load(id)).turns };
  }

  async nativeSessionLaunch(id: string) {
    const session = await this.load(id);
    if (session.cli !== 'agy' || !session.geminiId || this.active.has(id))
      return { kind: 'work' as const };
    const command = await this.command('agy');
    if (!command) throw new AgentError(t('checkCli'), 503);
    const taskId = agentTaskId(this.id, id);
    const last = session.turns.at(-1)!.task;
    const history = await loadAntigravityHistory(
      command.program,
      command.args,
      last.workdir!,
      session.geminiId,
      this.environment('agy'),
    );
    const turns: Session['turns'] = [];
    let next = 0;
    for (const [index, steps] of history.entries()) {
      const message = steps[0]?.input;
      const matched = session.turns.findIndex(
        ({ task }, position) =>
          position >= next &&
          cliPrompt(task.userMessage ?? '', session.files?.[task.id] ?? []) === message,
      );
      const error = takeAntigravityFailure(steps);
      const answer = steps.findLast((step) => step.kind === 'message');
      const saved = session.turns[matched];
      const task: SceneTask = saved?.task ?? {
        id: `${taskId}:history-${index}`,
        executor: this.id,
        nativeId: id,
        sceneId: last.sceneId,
        workdir: last.workdir,
        createdAt: steps[0]?.at ?? last.createdAt,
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

  send(id: string, message: string, replayTurnId?: string, files?: AgentFile[]) {
    return this.submit(id, message, { replayTurnId, uploads: files });
  }

  private async submit(
    id: string,
    message: string,
    input: {
      directory?: string;
      replayTurnId?: string;
      onCreated?: (id: string) => Promise<void>;
      model?: string;
      uploads?: AgentFile[];
    },
  ) {
    const { directory, replayTurnId, onCreated, model, uploads } = input;
    requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
    if (this.active.has(id)) throw new AgentError(t('sessionRunning', { name: this.name }), 409);
    const active: ActiveRun = {};
    this.active.set(id, active);
    let discardFiles: (() => Promise<void>) | undefined;
    try {
      const session: Session = directory ? { turns: [], model } : await this.load(id);
      const last = session.turns.at(-1)?.task;
      if (replayTurnId && last?.id !== replayTurnId) throw new AgentError(t('runChanged'), 409);
      const command = await this.command(session.geminiId ? (session.cli ?? 'gemini') : undefined);
      if (!command) throw new AgentError(t('cliMissing'), 503);
      const { cli, program, args } = command;
      const permission = this.permission();
      const ask = permission !== 'follow' && permission !== 'full-access';
      if (ask && cli !== 'agy') throw new AgentError(t('approvalRequiresAgy'), 409);
      const checkPermission = () => {
        requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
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
      active.session = session;
      if (directory) await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const recordRun = async () => {
        checkPermission();
        await this.save(id, session);
        discardFiles = undefined;
        await onCreated?.(id);
      };
      if (!session.model) await recordRun();

      const options = {
        program,
        args,
        cwd: workdir,
        env: this.environment(cli),
        existingId: session.geminiId,
        message: cliPrompt(message, files),
        steps,
        onSession: async (nativeId: string) => {
          const changed = session.geminiId !== nativeId;
          session.geminiId = nativeId;
          if (session.model) await recordRun();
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
              ask: ask
                ? async (detail, signal) => {
                    checkPermission();
                    const approved = await this.confirmApproval?.({
                      title: this.name,
                      message: t('agentToolPermission'),
                      taskId: agentTaskId(this.id, id),
                      turnId: task.id,
                      detail,
                      signal,
                    });
                    checkPermission();
                    return approved === true;
                  }
                : undefined,
            })
          : this.startGeminiTurn(options);
      active.stop = transport.stop;
      if (session.model && 'ready' in transport) await transport.ready;
      active.done = transport.done
        .then(async ({ status, error }) => {
          const finished = { task: { ...task, status, error, endedAt: Date.now() }, steps };
          const answer = steps.findLast((step) => step.kind === 'message');
          if (answer && status === 'done') answer.phase = 'final_answer';
          // Publish completion when the next turn can resume the saved session.
          await this.save(id, { ...session, turns: [...session.turns.slice(0, -1), finished] });
        })
        .finally(() => {
          this.active.delete(id);
        });
      void active.done.catch(() => {});
      return { turnId };
    } finally {
      if (!active.done) this.active.delete(id);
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
        case 'tool_result':
          steps.push({
            at,
            kind: 'tool-result',
            callId: event.tool_id,
            output: event.output ?? event.error?.message,
            failed: event.status === 'error',
          });
          break;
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
    active?.stop?.();
    await active?.done;
  }

  close() {
    for (const active of this.active.values()) active.stop?.();
  }
}
