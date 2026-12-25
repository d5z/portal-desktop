import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { PermissionMode } from '../../shared/security';
import type { SceneTask, SubagentStep, SubagentTaskDetail } from '../../shared/subagent/tasks';
import type { WorkModelSelection } from '../../shared/work/domain';
import { claudeExecutor } from '../../shared/work/executor';
import { t } from '../locales/subagent';
import { windowsExecutable } from '../platform/windows';
import {
  cliAttachments,
  cliPrompt,
  stageCliFiles,
  verifyReplayFiles,
  type CliFile,
} from './attachments';
import { probeWorkCLI, workCLILoginCommand } from './cli';
import { ClaudeHistory } from './claude-history';
import { unresolvedToolDenial } from './denial';
import type { CLICommand, ManagedCLI } from './managed-cli';
import { requireExternalExecution } from './permissions';
import { AgentError, agentTaskId } from './protocol';
import type { AgentAdapter, AgentFile } from './types';

type Session = {
  turns: NonNullable<SubagentTaskDetail['turns']>;
  files?: Record<string, CliFile[]>;
};
type ActiveRun = {
  session?: Session;
  controller: AbortController;
  done?: Promise<void>;
};

function recordClaudeLine(line: string, id: string, steps: SubagentStep[]) {
  let event;
  try {
    event = JSON.parse(line);
  } catch {
    // The executable may also print non-JSON startup notices.
    return;
  }
  if (!event?.session_id || event.parent_tool_use_id) return;
  if (event.session_id !== id) return { error: t('claudeSessionMismatch') };
  const at = Date.now();
  const content = event.message?.content;
  if (
    event.type === 'assistant' &&
    Array.isArray(content) &&
    event.message.model !== '<synthetic>'
  ) {
    for (const block of content) {
      if (block?.type === 'text' && typeof block.text === 'string')
        steps.push({ at, kind: 'message', phase: 'commentary', output: block.text });
      if (
        block?.type === 'tool_use' &&
        typeof block.name === 'string' &&
        typeof block.id === 'string'
      )
        steps.push({
          at,
          kind: 'tool',
          name: block.name,
          callId: block.id,
          input: JSON.stringify(block.input),
        });
    }
  } else if (event.type === 'user' && Array.isArray(content)) {
    for (const block of content) {
      if (block?.type !== 'tool_result' || typeof block.tool_use_id !== 'string') continue;
      const output = Array.isArray(block.content)
        ? block.content
            .filter((part: { type?: string }) => part?.type === 'text')
            .map((part: { text: string }) => part.text)
            .join('\n')
        : block.content;
      steps.push({
        at,
        kind: 'tool-result',
        callId: block.tool_use_id,
        output: typeof output === 'string' ? output : undefined,
        failed: block.is_error === true,
      });
    }
  } else if (event.type === 'result') {
    // Even an API error or interrupted stream can have subtype "success".
    if (
      event.subtype !== 'success' ||
      event.is_error ||
      (event.terminal_reason && event.terminal_reason !== 'completed')
    )
      return { error: t('claudeIncomplete') };
    const answer = typeof event.result === 'string' ? event.result : '';
    if (Array.isArray(event.permission_denials)) {
      for (const denial of event.permission_denials) {
        const callId = denial?.tool_use_id;
        const call = steps.findLast((step) => step.kind === 'tool' && step.callId === callId);
        // Headless Claude cannot prompt the user. Keep the question for Work to resume.
        if (call?.name === 'AskUserQuestion' || denial?.tool_name === 'AskUserQuestion') {
          if (!call)
            steps.push({
              at,
              kind: 'tool',
              name: 'AskUserQuestion',
              callId,
              input: JSON.stringify(denial.tool_input),
            });
          continue;
        }
        const denied = steps.findLast(
          (step) => step.kind === 'tool-result' && step.callId === callId,
        );
        if (!denied) return { error: t('claudePermissionDenied') };
        denied.denied = denied.failed = true;
      }
      if (unresolvedToolDenial(steps, answer)) return { error: t('claudePermissionDenied') };
    }
    return { answer };
  }
}

function runClaudeTurn(
  { program, args, env }: CLICommand,
  task: SceneTask,
  steps: SubagentStep[],
  prompt: string,
  resume: boolean,
  signal: AbortSignal,
): Promise<Pick<SceneTask, 'status' | 'error'>> {
  const id = task.nativeId!;
  const child = spawn(
    program,
    [
      ...args,
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--permission-mode',
      'default',
      resume ? '--resume' : '--session-id',
      id,
    ],
    {
      env,
      cwd: task.workdir,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'ignore'],
    },
  );
  signal.addEventListener(
    'abort',
    () => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
      if (process.platform === 'win32') {
        const killer = spawn(
          windowsExecutable('taskkill'),
          ['/PID', String(child.pid), '/T', '/F'],
          { windowsHide: true, stdio: 'ignore' },
        );
        killer.once('error', () => child.kill());
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          // Process group already exited.
        }
      }
    },
    { once: true },
  );
  let result: ReturnType<typeof recordClaudeLine>;
  createInterface({ input: child.stdout }).on('line', (line) => {
    result ??= recordClaudeLine(line, id, steps);
  });
  child.once('error', () => {
    result = { error: t('claudeIncomplete') };
  });
  child.stdin.on('error', () => {});
  child.stdin.end(prompt);
  return new Promise<number | null>((resolve) => child.once('close', resolve)).then((code) => {
    if (signal.aborted) return { status: 'cancelled' };
    if (code !== 0 || !result || result.error)
      return { status: 'failed', error: result?.error ?? t('claudeIncomplete') };
    if (result.answer) {
      const lastStep = steps.at(-1)!;
      if (lastStep.kind === 'message' && lastStep.output === result.answer)
        lastStep.phase = 'final_answer';
      else
        steps.push({
          at: Date.now(),
          kind: 'message',
          phase: 'final_answer',
          output: result.answer,
        });
    }
    return { status: 'done' };
  });
}

export class ClaudeAdapter implements AgentAdapter {
  readonly id = claudeExecutor.id;
  readonly name = claudeExecutor.name;
  readonly localHistory = true;
  permissionMode: () => PermissionMode = () => 'supervised';
  allowExec = () => true;
  executionEnabled = () => true;
  private active = new Map<string, ActiveRun>();
  private readonly history: ClaudeHistory;

  constructor(
    private directory: string,
    readonly cli: ManagedCLI,
  ) {
    this.history = new ClaudeHistory(directory);
  }

  busy() {
    return this.active.size > 0;
  }

  async status() {
    const { command } = await this.cli.lookup();
    const available = !!command;
    const canExecute =
      available &&
      this.allowExec() &&
      this.executionEnabled() &&
      this.permissionMode() === 'full-access';
    return {
      id: this.id,
      name: this.name,
      available,
      canExecute,
      capabilities: { attachments: 'file' as const, steer: false, historyImport: true },
      message: !available
        ? t('notInstalled', { name: this.name })
        : !this.allowExec() || !this.executionEnabled()
          ? t('executionDisabled')
          : canExecute
            ? undefined
            : t('fullAccessRequired', { name: this.name }),
    };
  }

  async probe() {
    const { command } = await this.cli.lookup();
    if (!command) throw new AgentError(t('notInstalled', { name: this.name }), 503);
    const { program, args, env } = command;
    return {
      name: this.name,
      version: await probeWorkCLI(program, args, env),
      loginCommand: workCLILoginCommand(program, [...args, 'auth', 'login']),
    };
  }

  private async load(id: string): Promise<Session> {
    if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id))
      throw new AgentError(t('sessionMissing', { name: this.name }), 404);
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

  discover() {
    return this.history.list();
  }

  async list(selectedIds = new Set<string>()) {
    const external = await this.history.list(
      new Set([...selectedIds].filter((id) => id.startsWith('history_'))),
    );
    const sessions = await Promise.all(
      [...selectedIds]
        .filter((id) => !id.startsWith('history_'))
        .map((id) =>
          this.load(id).catch((error) => {
            if (!(error instanceof AgentError) || error.status !== 404) throw error;
          }),
        ),
    );
    const tasks = sessions.flatMap((session) => {
      if (!session) return [];
      const first = session.turns[0].task;
      const { task: last, steps } = session.turns.at(-1)!;
      return [
        {
          ...last,
          id: agentTaskId(this.id, first.nativeId!),
          brief: first.brief,
          userMessage: first.userMessage,
          createdAt: first.createdAt,
          turns: session.turns.length,
          activeTurnId: last.status === 'running' ? last.id : undefined,
          latestTurnId: last.id,
          nativeOpen: { label: t('openExecutionChat'), target: 'work' as const },
          resultPreview:
            last.status === 'done'
              ? steps.findLast((step) => step.phase === 'final_answer')?.output
              : undefined,
        },
      ];
    });
    return { projects: external.projects, tasks: [...tasks, ...external.tasks] };
  }

  async read(id: string): Promise<SubagentTaskDetail> {
    if (id.startsWith('history_')) return this.history.read(id);
    return { taskId: agentTaskId(this.id, id), steps: [], turns: (await this.load(id)).turns };
  }

  async nativeSessionLaunch(id: string) {
    return { kind: 'work' as const, detail: await this.read(id) };
  }

  async start(
    directory: string,
    message: string,
    _modelSelection?: WorkModelSelection,
    onCreated?: (id: string) => Promise<void>,
    _managedWorkspace?: boolean,
    files?: AgentFile[],
  ) {
    const id = randomUUID();
    await this.submit(id, message, { directory, onCreated, uploads: files });
    return id;
  }

  async send(id: string, message: string, replayTurnId?: string, files?: AgentFile[]) {
    if (id.startsWith('history_')) throw new AgentError(t('historyOnly'), 409);
    return this.submit(id, message, { replayTurnId, uploads: files });
  }

  private async submit(
    id: string,
    message: string,
    input: {
      directory?: string;
      replayTurnId?: string;
      onCreated?: (id: string) => Promise<void>;
      uploads?: AgentFile[];
    },
  ) {
    const checkPermission = () =>
      requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
    checkPermission();
    if (this.active.has(id)) throw new AgentError(t('sessionRunning', { name: this.name }), 409);
    const active: ActiveRun = { controller: new AbortController() };
    this.active.set(id, active);
    let discardFiles: (() => Promise<void>) | undefined;
    try {
      const { directory, replayTurnId, onCreated, uploads } = input;
      const session: Session = directory ? { turns: [] } : await this.load(id);
      const last = session.turns.at(-1)?.task;
      if (replayTurnId && last?.id !== replayTurnId) throw new AgentError(t('runChanged'), 409);
      const { command } = await this.cli.lookup();
      if (!command) throw new AgentError(t('cliMissing'), 503);
      const workdir = directory ?? last!.workdir!;
      const turnId = randomUUID();
      const createdAt = Date.now();
      const task: SceneTask = {
        id: `${agentTaskId(this.id, id)}:${turnId}`,
        nativeId: id,
        session: id,
        sceneId: '',
        executor: this.id,
        createdAt,
        status: 'running',
        workdir,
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
      if (directory) await mkdir(this.directory, { recursive: true, mode: 0o700 });
      checkPermission();
      await this.save(id, session);
      active.session = session;
      discardFiles = undefined;
      const finish = async (status: SceneTask['status'], error?: string) => {
        const finished = { task: { ...task, status, error, endedAt: Date.now() }, steps };
        await this.save(id, { ...session, turns: [...session.turns.slice(0, -1), finished] });
      };
      try {
        await onCreated?.(id);
        checkPermission();
      } catch (error) {
        await finish('failed', t('claudeIncomplete'));
        throw error;
      }
      const { signal } = active.controller;
      if (signal.aborted) {
        await finish('cancelled');
      } else {
        active.done = runClaudeTurn(command, task, steps, cliPrompt(message, files), !!last, signal)
          .then(({ status, error }) => finish(status, error))
          .finally(() => this.active.delete(id));
        void active.done.catch(() => {});
      }
      return { turnId };
    } finally {
      if (!active.done) this.active.delete(id);
      await discardFiles?.();
    }
  }

  async cancel(id: string) {
    const active = this.active.get(id);
    active?.controller.abort();
    await active?.done;
  }

  close() {
    for (const active of this.active.values()) active.controller.abort();
  }
}
