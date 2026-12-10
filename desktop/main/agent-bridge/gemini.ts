import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { PermissionMode } from '../../shared/security';
import type { SceneTask, SubagentStep, SubagentTaskDetail } from '../../shared/types';
import type { WorkModelSelection } from '../../shared/work';
import { agvExecutor } from '../../shared/work-executor';
import { windowsExecutable } from '../portal/windows';
import { requireExternalExecution } from './permissions';
import { AgentError, agentTaskId, type AgentAdapter } from './types';
import { probeWorkCLI, workCLILoginCommand, workCLIPath } from './cli';

type GeminiEvent = { timestamp: string } & (
  | { type: 'init'; session_id: string }
  | { type: 'message'; role: 'user' | 'assistant'; content: string; delta?: boolean }
  | { type: 'tool_use'; tool_id: string; tool_name: string; parameters: unknown }
  | { type: 'tool_result'; tool_id: string; status: string; output?: string; error?: { message: string } }
  | { type: 'error'; severity: string; message: string }
  | { type: 'result'; status: string; error?: { message: string } }
);
type AgyEvent = { event: 'init'; conversation_id: string }
  | { event: 'step_update'; step_update: { step_index: number; state: string; step_type: string; text_delta?: string;
    tool_name?: string; tool_info?: { parameters?: unknown; output?: unknown } } }
  | { event: 'result'; result: { status: string; response: string; error?: string } };
type Cli = 'agy' | 'gemini';
type Session = { cli?: Cli; geminiId?: string; turns: NonNullable<SubagentTaskDetail['turns']> };
type ActiveRun = { session?: Session; stop?: () => void; done?: Promise<void> };

export class GeminiAdapter implements AgentAdapter {
  readonly id = agvExecutor.id;
  readonly name = agvExecutor.name;
  allowExec: () => boolean = () => true;
  executionEnabled: () => boolean = () => true;
  permissionMode: () => PermissionMode = () => 'supervised';
  private active = new Map<string, ActiveRun>();
  constructor(private directory: string, private bundledAgy = process.platform === 'darwin'
    ? '/Applications/Gemini.app/Contents/Helpers/agy' : '', private managedDirectory?: string, private cliPath = workCLIPath()) {}

  private async command(preferred?: Cli) {
    const directories = this.cliPath;
    if (preferred !== 'gemini') {
      const candidates = directories.map(dir => path.join(dir, process.platform === 'win32' ? 'agy.exe' : 'agy'));
      if (this.bundledAgy) candidates.push(this.bundledAgy);
      if (this.managedDirectory) candidates.push(path.join(this.managedDirectory, process.platform === 'win32' ? 'agy.exe' : 'agy'));
      for (const program of candidates) {
        if (await access(program, constants.X_OK).then(() => true, () => false)) return { cli: 'agy' as const, program, args: [] };
      }
      if (preferred === 'agy') return;
    }
    for (const directory of directories) {
      const executable = path.join(directory, process.platform === 'win32' ? 'gemini.exe' : 'gemini');
      if (await access(executable, constants.X_OK).then(() => true, () => false)) return { cli: 'gemini' as const, program: executable, args: [] };
      if (process.platform === 'win32') {
        // Run the npm entry point directly so prompts never pass through cmd.exe.
        const script = path.join(directory, 'node_modules/@google/gemini-cli/dist/index.js');
        if (await access(script).then(() => true, () => false)) return { cli: 'gemini' as const, program: 'node.exe', args: [script] };
      }
    }
  }

  async status() {
    const available = !!await this.command();
    const canExecute = available && this.allowExec() && this.permissionMode() === 'full-access';
    return { id: this.id, name: this.name, available, canExecute, capabilities: { steer: false, historyImport: false },
      message: !available ? `请安装 ${this.name}（agy）或 Gemini CLI（gemini）。`
        : !this.allowExec() ? '客户端已关闭命令执行。' : canExecute ? undefined : `请在「完整访问」模式下运行 ${this.name}。` };
  }

  async probe() {
    const command = await this.command();
    if (!command) throw new AgentError(`${this.name} 未安装。`, 503);
    const { program, args } = command;
    const version = await probeWorkCLI(program, args, { ...process.env, PATH: this.cliPath.join(path.delimiter) });
    return { name: command.cli === 'agy' ? `${this.name} · agy` : 'Gemini CLI · gemini', version,
      loginCommand: workCLILoginCommand(program, args) };
  }

  private async load(id: string): Promise<Session> {
    const active = this.active.get(id)?.session;
    if (active) return active;
    const raw = await readFile(path.join(this.directory, id + '.json'), 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') throw new AgentError(`找不到 ${this.name} 执行会话。`, 404);
      throw error;
    });
    const session = JSON.parse(raw) as Session;
    const last = session.turns.at(-1)!;
    if (last.task.status === 'running') {
      last.task.status = 'interrupted';
      last.task.error = '客户端退出时执行尚未完成。';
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
    const sessions = await Promise.all([...selectedIds].map(id => this.load(id).catch(error => {
      if (!(error instanceof AgentError) || error.status !== 404) throw error;
    })));
    const tasks = sessions.flatMap(session => {
      if (!session) return [];
      const { turns } = session;
      const first = turns[0].task;
      const { task: last, steps } = turns.at(-1)!;
      return [{ ...last, id: agentTaskId(this.id, first.nativeId!), brief: first.brief, userMessage: first.userMessage,
        createdAt: first.createdAt, turns: turns.length, activeTurnId: last.status === 'running' ? last.id : undefined,
        resultPreview: steps.findLast(step => step.kind === 'message')?.output }];
    });
    return { projects: [], tasks };
  }

  async read(id: string): Promise<SubagentTaskDetail> {
    return { taskId: agentTaskId(this.id, id), steps: [], turns: (await this.load(id)).turns };
  }

  async start(directory: string, message: string, _modelSelection?: WorkModelSelection, onCreated?: (id: string) => Promise<void>) {
    const id = randomUUID();
    await this.submit(id, message, directory, undefined, onCreated);
    return id;
  }

  send(id: string, message: string, replayTurnId?: string) {
    return this.submit(id, message, undefined, replayTurnId);
  }

  private async submit(id: string, message: string, directory?: string, replayTurnId?: string, onCreated?: (id: string) => Promise<void>) {
    requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
    if (this.active.has(id)) throw new AgentError(`此 ${this.name} 会话正在运行。`, 409);
    const active: ActiveRun = {};
    this.active.set(id, active);
    try {
      const session: Session = directory ? { turns: [] } : await this.load(id);
      const last = session.turns.at(-1)?.task;
      if (replayTurnId && last?.id !== replayTurnId) throw new AgentError('原运行已变化，请刷新后重试。', 409);
      const command = await this.command(session.geminiId ? session.cli ?? 'gemini' : undefined);
      if (!command) throw new AgentError('找不到此会话使用的 CLI。', 503);
      const { cli, program, args } = command;
      const cliName = cli === 'agy' ? this.name : 'Gemini CLI';
      session.cli = cli;
      const workdir = directory ?? last!.workdir!;
      const turnId = randomUUID();
      const createdAt = Date.now();
      const task: SceneTask = { id: `${agentTaskId(this.id, id)}:${turnId}`, executor: this.id, nativeId: id, session: id,
        sceneId: '', workdir, createdAt, status: 'running', brief: message.split('\n', 1)[0], userMessage: message };
      const steps: SubagentStep[] = [{ at: createdAt, kind: 'started', input: message }];
      session.turns.push({ task, steps });
      if (directory) await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await this.save(id, session);
      await onCreated?.(id);

      const flags = cli === 'agy' ? ['--input-format', 'stream-json', '--dangerously-skip-permissions'] : ['--approval-mode', 'yolo'];
      if (session.geminiId) flags.push(cli === 'agy' ? '--conversation' : '--resume', session.geminiId);
      const child = spawn(program, [...args, '--output-format', 'stream-json', ...flags], {
        cwd: workdir, env: { ...process.env, PATH: this.cliPath.join(path.delimiter) }, windowsHide: true,
        detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'],
      });
      active.session = session;
      let cancelled = false;
      let success = false;
      let failure: string | undefined;
      let authenticationRequired = false;
      let sessionSaved: Promise<void> | undefined;
      active.stop = () => {
        if (!child.pid || child.exitCode !== null || child.signalCode !== null || cancelled) return;
        cancelled = true;
        if (process.platform === 'win32') {
          const killer = spawn(windowsExecutable('taskkill'), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          killer.once('error', () => child.kill());
        } else {
          // Gemini starts shell tools in their own process groups.
          const children = new Map<number, number[]>();
          const { stdout } = spawnSync('/bin/ps', ['-ax', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 1000 });
          for (const [, pid, parent] of (stdout || '').matchAll(/^\s*(\d+)\s+(\d+)$/gm)) {
            const siblings = children.get(Number(parent)) ?? [];
            siblings.push(Number(pid));
            children.set(Number(parent), siblings);
          }
          const tree = [child.pid];
          for (const pid of tree) tree.push(...(children.get(pid) ?? []));
          for (const pid of tree.reverse()) {
            try { process.kill(pid, 'SIGKILL'); } catch { /* The process already exited. */ }
          }
        }
      };
      createInterface({ input: child.stdout }).on('line', line => {
        // Some CLI versions print plain-text startup notices alongside their JSON events.
        let event: GeminiEvent | AgyEvent;
        try { event = JSON.parse(line); } catch { return; }
        const at = ('timestamp' in event && Date.parse(event.timestamp)) || Date.now();
        let sessionId: string | undefined;
        if ('event' in event) {
          switch (event.event) {
            case 'init': sessionId = event.conversation_id; break;
            case 'step_update': {
              const step = event.step_update;
              const callId = String(step.step_index);
              const previous = steps.at(-1);
              if (step.step_type === 'agent_response' && step.text_delta) {
                if (previous?.itemId === callId) previous.output += step.text_delta;
                else steps.push({ at, kind: 'message', itemId: callId, output: step.text_delta });
              } else if (step.step_type === 'tool') {
                if (!steps.some(row => row.kind === 'tool' && row.callId === callId)) steps.push({ at, kind: 'tool', callId,
                  name: step.tool_name, input: JSON.stringify(step.tool_info?.parameters) });
                if (step.state === 'DONE') steps.push({ at, kind: 'tool-result', callId, output: JSON.stringify(step.tool_info?.output) });
              }
              break;
            }
            case 'result': {
              const result = event.result;
              success = result.status === 'SUCCESS';
              failure = result.error;
              if (result.response) {
                const lastMessage = steps.findLast(step => step.kind === 'message');
                if (lastMessage) lastMessage.output = result.response;
                else steps.push({ at, kind: 'message', output: result.response });
              }
              break;
            }
          }
        } else switch (event.type) {
          case 'init': sessionId = event.session_id; break;
          case 'message': {
            if (event.role !== 'assistant') break;
            const previous = steps.at(-1);
            if (event.delta && previous?.kind === 'message') previous.output += event.content;
            else steps.push({ at, kind: 'message', output: event.content });
            break;
          }
          case 'tool_use': steps.push({ at, kind: 'tool', callId: event.tool_id, name: event.tool_name, input: JSON.stringify(event.parameters) }); break;
          case 'tool_result': steps.push({ at, kind: 'tool-result', callId: event.tool_id,
            output: event.output ?? event.error?.message, failed: event.status === 'error' }); break;
          case 'error': if (event.severity === 'error') failure = event.message; break;
          case 'result': success = event.status === 'success'; failure = event.error?.message ?? failure; break;
        }
        if (sessionId && !session.geminiId) {
          session.geminiId = sessionId;
          sessionSaved = this.save(id, session).catch(() => {});
        }
      });
      createInterface({ input: child.stderr }).on('line', line => {
        // CLI startup diagnostics may contain credentials. Match the auth error without exposing stderr.
        if (/Please set an Auth method|authentication required|not authenticated/i.test(line)) authenticationRequired = true;
      });
      child.once('error', () => { failure = `无法启动 ${cliName}，请检查安装和项目目录。`; });
      child.stdin.on('error', () => {});
      child.stdin.end(cli === 'agy' ? JSON.stringify({ event: 'user', message: { content: message } }) + '\n' : message);
      active.done = new Promise<number | null>(resolve => child.once('close', resolve)).then(async code => {
        task.status = cancelled ? 'cancelled' : code === 0 && success ? 'done' : 'failed';
        if (task.status === 'failed') task.error = failure || (authenticationRequired
          ? `请在终端先登录 ${cli}，再重试此事项。` : `${cliName} 未完成，请在终端检查登录和项目授权后重试。`);
        task.endedAt = Date.now();
        const answer = steps.findLast(step => step.kind === 'message');
        if (answer) answer.phase = 'final_answer';
        await sessionSaved;
        await this.save(id, session);
      }).finally(() => { this.active.delete(id); });
      void active.done.catch(() => {});
      return { turnId };
    } finally {
      if (!active.done) this.active.delete(id);
    }
  }

  async cancel(id: string) {
    const active = this.active.get(id);
    active?.stop?.();
    await active?.done;
  }

  close() { for (const active of this.active.values()) active.stop?.(); }
}
