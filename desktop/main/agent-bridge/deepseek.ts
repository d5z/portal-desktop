import type { ExecutorPermission } from '../../shared/work/executor';
import { t } from '../locales/subagent';
import type { PermissionMode } from '../../shared/security';
import {
  externalApprovalNotice,
  externalExecNotice,
  followsPortal,
  requireExternalExecution,
} from './permissions';
import { readFile, access } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import type { SceneTask, SubagentTaskDetail } from '../../shared/subagent/tasks';
import { workTurnIdHeader, type WorkModelSelection } from '../../shared/work/domain';
import { appendWorkOutputDirectory } from '../../shared/work/prompts';
import {
  deepseekUploadPath,
  type DeepSeekImageRef,
  type WorkAttachment,
} from '../../shared/work/attachments';
import { AgentError, agentTaskId, workTurnUnsupported } from './protocol';
import type { AgentAdapter, AgentNativeLifecycle, AgentTurnTarget } from './types';
import { installDeepSeekDiscovery } from './deepseek-discovery';

type Workspace = {
  workspaceId: string;
  title: string;
  path: string;
  createdAt: string;
  sessionIds: string[];
};
type Session = {
  sessionId: string;
  cwd?: string;
  updatedAt: number;
  running: boolean;
  blank: boolean;
  origin?: string;
  parentSessionId?: string;
  projections?: { values: Record<string, any> };
};
type RecordEntry = { event: { type: string; seq: number; time: number; data: any } };

function deepseekTurnStatus(reason: {
  kind: string;
  error?: { message: string };
}): SceneTask['status'] {
  if (reason.kind === 'error' || reason.error) return 'failed';
  return reason.kind === 'completed' ? 'done' : 'interrupted';
}

export function deepseekDetail(id: string, records: RecordEntry[]): SubagentTaskDetail {
  const taskId = agentTaskId('deepseek', id);
  const turns: NonNullable<SubagentTaskDetail['turns']> = [];
  const approvals = new Map<string, string>();
  const deniedCalls = new Set<string>();
  for (const { event } of records) {
    const { type, time: at, data, seq } = event;
    if (type === 'turn/start' || (!turns.length && type === 'user/message')) {
      approvals.clear();
      deniedCalls.clear();
      turns.push({
        task: {
          id: `${taskId}:${seq}`,
          executor: 'deepseek',
          nativeId: id,
          sceneId: '',
          createdAt: at,
          status: 'running',
        },
        steps: [],
      });
    }
    const turn = turns.at(-1);
    if (!turn) continue;
    const text = (content: { type: string; text?: string }[] = []) =>
      content
        .filter((c) => c.type === 'text')
        .map((c) => c.text || '')
        .join('\n');
    if (
      type === 'user/message' &&
      (data.source?.kind === 'user' || data.source?.kind === 'retry')
    ) {
      const input = text(data.content);
      const content: { type: string; attachment?: DeepSeekImageRef }[] = data.content || [];
      const attachments = content.flatMap<WorkAttachment>((part) => {
        if (part.type === 'image' && part.attachment)
          return [
            {
              type: 'executorImage',
              reference: part.attachment,
              name: part.attachment.name || t('image'),
            },
          ];
        if (part.type === 'file' && part.attachment?.name)
          return [{ type: 'file', name: part.attachment.name }];
        return [];
      });
      turn.task.userMessage = [turn.task.userMessage, input].filter(Boolean).join('\n');
      turn.steps.push({
        at,
        kind: 'started',
        input,
        requestId: data.source.rpcId,
        ...(attachments.length ? { attachments } : {}),
      });
    }
    if (type === 'assistant/message') {
      for (const part of data.message.content) {
        if (part.type === 'text') turn.steps.push({ at, kind: 'message', output: part.text });
        if (part.type === 'thinking' || part.type === 'reasoning')
          turn.steps.push({ at, kind: 'thinking', output: part.text || part.thinking });
      }
    }
    if (type === 'tool/call')
      turn.steps.push({
        at,
        kind: 'tool',
        callId: data.callId,
        name: data.name,
        input: typeof data.arguments === 'string' ? data.arguments : JSON.stringify(data.arguments),
      });
    if (type === 'approval/asked' && typeof data.id === 'string' && typeof data.callId === 'string')
      approvals.set(data.id, data.callId);
    if (type === 'approval/decided') {
      const callId = approvals.get(data.id);
      if (callId && ['rejected', 'unavailable', 'cancelled'].includes(data.outcome))
        deniedCalls.add(callId);
      approvals.delete(data.id);
    }
    if (type === 'tool/result')
      turn.steps.push({
        at,
        kind: 'tool-result',
        callId: data.message.toolCallId,
        output: text(data.message.content),
        failed: data.message.isError,
        ...(deniedCalls.has(data.message.toolCallId) && { denied: true, failed: true }),
      });
    if (type === 'turn/end') {
      turn.task.endedAt = at;
      turn.task.status = deepseekTurnStatus(data.reason);
      turn.task.error = data.reason.error?.message;
    }
  }
  return {
    taskId,
    steps: [],
    turns,
    records: records.filter(({ event }) =>
      event.type === 'user/message'
        ? ['user', 'retry'].includes(event.data.source?.kind)
        : [
            'assistant/message',
            'tool/call',
            'tool/result',
            'turn/start',
            'turn/end',
            'command/run',
            'command/done',
            'sandbox/mode',
            'approval/policy',
          ].includes(event.type),
    ),
  };
}

/** Connects to the existing native Harness host, never through the Codex adapter. */
export class DeepSeekAdapter implements AgentAdapter {
  allowExec: () => boolean = () => true;
  executionEnabled: () => boolean = () => true;
  permissionMode: () => PermissionMode = () => 'supervised';
  confirmApproval?: AgentAdapter['confirmApproval'];
  nativeRequests?: AgentAdapter['nativeRequests'];
  // session/prompt addresses a session. A page read cannot lock out another writer.
  readonly supportsTurnTarget = false;
  readonly id = 'deepseek';
  readonly name = 'DeepSeek Harness';
  private auth?: { pid: number; origin: string; cookie: string };
  private workspaces: Workspace[] = [];
  private archived: string[] = [];
  private socket?: WebSocket;
  private opening?: Promise<void>;
  private approvalsReady?: Promise<void>;
  private summaries = new Map<string, { revision: number; status: SceneTask['status'] }>();
  private starting = new Set<string>();
  private workSessions = new Map<string, Map<string, ExecutorPermission>>();
  readonly permissionOptions = ['follow', 'ask', 'workspace-write', 'full-access'] as const;
  permission: () => ExecutorPermission = () => 'follow';
  constructor(readonly home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')) {}
  async status() {
    const available = await access(path.join(this.home, 'town-bridge/host.json')).then(
      () => true,
      () => false,
    );
    return {
      id: this.id,
      name: this.name,
      available,
      canExecute: this.allowExec() && this.permissionMode() === 'full-access',
      capabilities: {
        attachments: 'file' as const,
        models: true,
        steer: this.supportsTurnTarget,
        steerAttachments: this.supportsTurnTarget,
        retry: this.supportsTurnTarget,
        connect: true,
      },
      message: available
        ? !this.allowExec()
          ? externalExecNotice()
          : this.permissionMode() === 'full-access'
            ? undefined
            : externalApprovalNotice()
        : t('restartDeepSeek'),
    };
  }
  async connect() {
    await installDeepSeekDiscovery(this.home);
  }
  async probe() {
    await this.call('session/modelCatalog');
    return { name: t('deepSeekHost') };
  }
  private async connection() {
    const discovery = JSON.parse(
      await readFile(path.join(this.home, 'town-bridge/host.json'), 'utf8'),
    );
    const url = new URL(discovery.url);
    if (
      discovery.version !== 1 ||
      !Number.isInteger(discovery.pid) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      url.protocol !== 'http:'
    )
      throw new AgentError(t('invalidDeepSeekConnection'), 503);
    process.kill(discovery.pid, 0);
    if (!this.auth || this.auth.pid !== discovery.pid || this.auth.origin !== url.origin) {
      const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(10000) });
      const cookie = response.headers.get('set-cookie')?.split(';', 1)[0];
      if (response.status !== 303 || !cookie)
        throw new AgentError(
          t('deepSeekUnauthorized'),
          response.status,
          await response.text(),
          response.headers.get('content-type') || 'text/plain',
        );
      this.socket?.close();
      this.opening = undefined;
      this.approvalsReady = undefined;
      this.summaries.clear();
      this.workSessions.clear();
      this.auth = { pid: discovery.pid, origin: url.origin, cookie };
    }
    return this.auth!;
  }
  async native(request: Request, lifecycle?: AgentNativeLifecycle) {
    const url = new URL(request.url);
    if (request.headers.has(workTurnIdHeader)) throw workTurnUnsupported();
    if (url.pathname === deepseekUploadPath) {
      requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
      const auth = await this.connection();
      requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
      const upload: RequestInit & { duplex: 'half' } = {
        method: 'POST',
        body: request.body,
        duplex: 'half',
        signal: request.signal,
        redirect: 'error',
        headers: { 'Content-Type': request.headers.get('Content-Type') || '', Cookie: auth.cookie },
      };
      return fetch(auth.origin + url.pathname + url.search, upload);
    }
    const method = url.pathname.slice('/api/'.length);
    const input = await request.json();
    const catalog = method === 'session/modelCatalog';
    const readOnly = catalog || method === 'session/attachment';
    const args = input.payload?.args;
    const keys: Record<string, string[]> = {
      'workspace/create': ['path'],
      'session/create': ['workspaceId'],
      'session/modelCatalog': [],
      'session/selectModel': ['sessionId', 'provider', 'model'],
      'session/prompt': ['sessionId', 'requestId', 'mode', 'content'],
      'session/attachment': ['sessionId', 'attachment'],
      'session/cancel': ['sessionId'],
    };
    if (
      !Object.hasOwn(keys, method) ||
      input.method !== method ||
      input.type !== 'client-request' ||
      !args ||
      (!catalog && !args.request)
    )
      throw new AgentError(t('invalidDeepSeekRequest'), 400);
    const value = catalog ? args : args.request;
    if (Object.keys(value).some((key) => !keys[method].includes(key)))
      throw new AgentError(t('invalidDeepSeekFields'), 400);
    if (!readOnly && method !== 'session/cancel')
      requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
    if (
      method === 'session/prompt' &&
      (typeof value.sessionId !== 'string' ||
        !value.sessionId ||
        typeof value.requestId !== 'string' ||
        !value.requestId)
    )
      throw new AgentError(t('invalidDeepSeekResume'), 400);
    // Empty content asks Harness to replay the latest input, including its attachments.
    if (method === 'session/prompt') {
      if (value.mode === 'steer' || (Array.isArray(value.content) && !value.content.length))
        throw workTurnUnsupported();
      if (value.mode !== 'queue' || !Array.isArray(value.content))
        throw new AgentError(t('invalidDeepSeekResume'), 400);
    }
    const submit = async (deliveryDirectory?: string) => {
      appendWorkOutputDirectory(value.content, deliveryDirectory);
      const auth = await this.connection();
      if (!readOnly && method !== 'session/cancel')
        requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
      const send = async () => {
        if (method === 'session/prompt' && this.auth !== auth)
          throw new AgentError(t('syncPermissions'), 409);
        const response = await fetch(`${auth.origin}/api/${method}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: auth.cookie },
          body: JSON.stringify(input),
          signal: request.signal,
          redirect: 'error',
        });
        if (response.ok && (method === 'session/create' || method === 'session/prompt')) {
          const { result } = await response.clone().json();
          if (result?.ok) {
            if (method === 'session/create' && result.value?.sessionId)
              await lifecycle?.created(result.value.sessionId);
            if (method === 'session/prompt')
              return { response, receipt: { requestId: value.requestId } };
          }
        }
        if (method === 'session/prompt')
          this.workSessions.get(value.sessionId)?.delete(value.requestId);
        return { response };
      };
      return method === 'session/prompt'
        ? this.withWorkSession(value.sessionId, value.requestId, send)
        : send();
    };
    return method === 'session/prompt' && lifecycle
      ? lifecycle.turn(value.sessionId, submit)
      : (await submit()).response;
  }

  async call<T>(method: string, request?: object): Promise<T> {
    const auth = method === 'session/prompt' && this.auth ? this.auth : await this.connection();
    const response = await fetch(`${auth.origin}/api/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: auth.cookie },
      body: JSON.stringify({
        type: 'client-request',
        rpcId: randomUUID(),
        method,
        payload: {
          args:
            method === 'commands/execute' || method === '$events/result'
              ? request
              : method === 'session/list'
                ? { _request: request }
                : { request },
        },
      }),
      signal: AbortSignal.timeout(30000),
    });
    const body = await response.text();
    if (!response.ok)
      throw new AgentError(
        t('deepSeekRequestFailed'),
        response.status,
        body,
        response.headers.get('content-type') || 'application/json',
      );
    const data = JSON.parse(body);
    if (!data.result?.ok)
      throw new AgentError(data.result?.error?.message || 'DeepSeek RPC failed.', 502, body);
    return data.result.value;
  }
  private async followWorkspaces() {
    const auth = await this.connection();
    return (this.opening ??= new Promise<void>((resolve, reject) => {
      const socket = (this.socket = new WebSocket(
        `${auth.origin.replace('http:', 'ws:')}/api/remote.mux`,
        { headers: { Cookie: auth.cookie } },
      ));
      const timer = setTimeout(() => {
        socket.close();
        reject(new AgentError(t('deepSeekSyncTimeout'), 504));
      }, 10000);
      socket.on('open', () =>
        socket.send(
          JSON.stringify({
            type: 'open',
            streamId: 'town-workspaces',
            endpoint: 'workspace/follow',
            payload: { args: {} },
          }),
        ),
      );
      socket.on('message', (bytes) => {
        const envelope = JSON.parse(bytes.toString());
        if (envelope.streamId !== 'town-workspaces') return;
        const frame = envelope.value;
        if (!frame) return;
        if (frame.type === 'baseline' || frame.type === 'replace') {
          this.workspaces = frame.value.items;
          this.archived = frame.value.archivedSessionIds;
          clearTimeout(timer);
          resolve();
        }
        if (frame.type === 'upsert')
          this.workspaces = [
            ...this.workspaces.filter((p) => p.workspaceId !== frame.workspace.workspaceId),
            frame.workspace,
          ];
        if (frame.type === 'remove')
          this.workspaces = this.workspaces.filter((p) => p.workspaceId !== frame.workspaceId);
        if (frame.type === 'archived') this.archived = frame.archivedSessionIds;
      });
      socket.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      socket.on('close', () => {
        clearTimeout(timer);
        if (this.socket === socket) {
          this.socket = undefined;
          this.opening = undefined;
          this.approvalsReady = undefined;
        }
        reject(new AgentError(t('deepSeekDisconnected'), 503));
      });
    }));
  }
  private async followApprovals() {
    await this.followWorkspaces();
    const socket = this.socket!;
    return (this.approvalsReady ??= new Promise<void>((resolve, reject) => {
      const pending = new Map<string, AbortController>();
      let clientId: string | undefined;
      const stop = () => {
        clearTimeout(timer);
        socket.off('message', receive);
        socket.off('close', stop);
        for (const request of pending.values()) request.abort();
        if (this.socket === socket) this.approvalsReady = undefined;
        reject(new AgentError(t('deepSeekApprovalUnavailable'), 503));
      };
      const timer = setTimeout(() => socket.close(), 10000);
      const receive = (bytes: WebSocket.RawData) => {
        const envelope = JSON.parse(bytes.toString());
        if (envelope.streamId !== 'town-events') return;
        if (envelope.type === 'error' || envelope.type === 'end') {
          stop();
          return;
        }
        const frame = envelope.value;
        if (!frame) return;
        if (frame.type === 'ready') {
          clientId = frame.clientId;
          clearTimeout(timer);
          resolve();
        }
        if (frame.type === 'cancel') pending.get(frame.eventId)?.abort();
        if (
          frame.type === 'emit' &&
          frame.event === 'api-session/status' &&
          frame.args[1] === false
        )
          this.workSessions.delete(frame.args[0]);
        if (frame.type === 'waterfall' && clientId) {
          const controller = new AbortController();
          pending.set(frame.eventId, controller);
          const handled =
            frame.event === 'approval/request' && this.workSessions.has(frame.agentId);
          const outcome = handled
            ? this.answerApproval(frame.agentId, frame.eventId, frame.request, controller.signal)
            : Promise.resolve({ kind: 'next' });
          void outcome
            .then((value) => {
              if (!controller.signal.aborted && this.socket === socket)
                return this.call('$events/result', {
                  clientId,
                  eventId: frame.eventId,
                  outcome: value,
                });
            })
            .catch(() => socket.close())
            .finally(() => pending.delete(frame.eventId));
        }
      };
      socket.on('message', receive);
      socket.once('close', stop);
      socket.send(
        JSON.stringify({
          type: 'open',
          streamId: 'town-events',
          endpoint: '$events',
          payload: { args: {} },
        }),
      );
    }));
  }

  private async answerApproval(
    sessionId: string,
    eventId: string,
    request: { toolName: string; callId?: string; reason?: string },
    signal: AbortSignal,
  ) {
    const rejected = { kind: 'result', value: 'rejected' };
    let release: (() => void) | undefined;
    try {
      let confirmed: { turn: string; detail: string } | undefined;
      while (!signal.aborted) {
        requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
        // Arguments live in the journal, so re-read them after the user returns.
        const turn = (await this.read(sessionId)).turns?.at(-1);
        const requests = this.workSessions.get(sessionId);
        const requestId = turn?.steps.find(
          (step) => step.kind === 'started' && step.requestId && requests?.has(step.requestId),
        )?.requestId;
        if (!turn || !requestId) return confirmed ? rejected : { kind: 'next' };
        const choice = requests?.get(requestId);
        if (turn.task.status !== 'running' || !choice || choice !== this.permission())
          return rejected;
        const call = turn.steps.find(
          (step) => step.kind === 'tool' && step.callId === request.callId,
        );
        if (
          !this.confirmApproval ||
          !request.toolName ||
          !request.callId ||
          call?.name !== request.toolName ||
          call.input === undefined ||
          signal.aborted
        )
          return rejected;
        if (confirmed && confirmed.turn !== turn.task.id) return rejected;
        const detail = JSON.stringify({ sessionId, ...request, arguments: call.input }, null, 2);
        if (confirmed?.detail === detail) {
          requireExternalExecution(
            this.permissionMode(),
            this.allowExec(),
            this.executionEnabled(),
          );
          return { kind: 'result', value: 'allowed-once' };
        }
        const taskId = agentTaskId(this.id, sessionId);
        release ??= this.nativeRequests?.approval(taskId, turn.task.id, eventId, signal);
        const allowed = await this.confirmApproval(
          {
            title: this.name,
            taskId,
            turnId: turn.task.id,
            reason: request.reason,
            message: t('deepSeekTool', { toolName: request.toolName }),
            detail,
            signal,
          },
          followsPortal(choice),
        );
        if (!allowed) return rejected;
        confirmed = { turn: turn.task.id, detail };
      }
      return rejected;
    } catch {
      return rejected;
    } finally {
      release?.();
    }
  }

  private async withWorkSession<T>(id: string, requestId: string, submit: () => Promise<T>) {
    await this.followApprovals();
    requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
    const requests = this.workSessions.get(id) ?? new Map<string, ExecutorPermission>();
    this.workSessions.set(id, requests);
    const choice = this.permission();
    const auth = this.auth;
    requests.set(requestId, choice);
    try {
      const preset = followsPortal(choice)
        ? 'danger-full-access'
        : choice === 'workspace-write'
          ? 'workspace-write'
          : 'read-only';
      const permission = await this.call<{ result: { kind: string; text?: string } } | null>(
        'commands/execute',
        { agentId: id, line: '/permission ' + preset, submittedAttachments: [] },
      );
      if (permission?.result.kind !== 'success')
        throw new AgentError(permission?.result.text || t('deepSeekSyncFailed'), 409);
      if (choice !== this.permission() || this.auth !== auth)
        throw new AgentError(t('syncPermissions'), 409);
      requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
      return await submit();
    } catch (error) {
      requests.delete(requestId);
      throw error;
    }
  }

  async list(selectedIds = new Set<string>()) {
    await this.followWorkspaces();
    if (this.workSessions.size && !this.approvalsReady) void this.followApprovals().catch(() => {});
    const { items } = await this.call<{ items: Session[] }>('session/list', {});
    await Promise.all(
      items
        .filter(
          (s) =>
            selectedIds.has(s.sessionId) &&
            !s.running &&
            !s.blank &&
            !s.parentSessionId &&
            s.origin !== 'subagent',
        )
        .map(async (session) => {
          const revision =
            session.projections?.values.sessionListMetadata?.lastPromptAt || session.updatedAt;
          const previous = this.summaries.get(session.sessionId);
          if (previous?.revision === revision) return;
          const page = await this.call<{ records: RecordEntry[] }>('session/page', {
            address: { kind: 'session', sessionId: session.sessionId },
            maxMessages: 1,
          });
          const end = [...page.records]
            .reverse()
            .find((record) => record.event.type === 'turn/end');
          const reason = end?.event.data.reason;
          if (reason)
            this.summaries.set(session.sessionId, {
              revision,
              status: deepseekTurnStatus(reason),
            });
          else this.summaries.delete(session.sessionId);
        }),
    );
    return {
      projects: this.workspaces.map((p) => ({
        id: `deepseek_project_${p.workspaceId}`,
        executor: this.id,
        nativeId: p.workspaceId,
        name: p.title,
        directory: p.path,
        createdAt: Date.parse(p.createdAt),
      })),
      tasks: items
        .filter(
          (s) =>
            !s.parentSessionId && s.origin !== 'subagent' && !this.archived.includes(s.sessionId),
        )
        .map<SceneTask>((session) => ({
          id: agentTaskId(this.id, session.sessionId),
          executor: this.id,
          nativeId: session.sessionId,
          session: session.sessionId,
          sceneId: '',
          projectId: this.workspaces.find((p) => p.sessionIds.includes(session.sessionId))
            ? `deepseek_project_${this.workspaces.find((p) => p.sessionIds.includes(session.sessionId))!.workspaceId}`
            : undefined,
          workdir: session.cwd,
          createdAt: session.updatedAt,
          waiting: session.running
            ? this.nativeRequests?.waiting(agentTaskId(this.id, session.sessionId))
            : undefined,
          nativeOpen: { label: t('openDeepSeekSession'), target: 'work' },
          status: session.running
            ? 'running'
            : this.summaries.get(session.sessionId)?.status || 'unknown',
          brief:
            session.projections?.values.title?.text ||
            session.projections?.values.title ||
            t('deepSeekChat'),
        })),
    };
  }
  async nativeSessionLaunch() {
    return { kind: 'work' as const };
  }
  async read(id: string) {
    const records: RecordEntry[] = [];
    let beforeSeq: number | undefined;
    let throughSeq: number | undefined;
    let more = true;
    while (more) {
      const page: { records: RecordEntry[]; hasMore: boolean; cursor: number } = await this.call(
        'session/page',
        { address: { kind: 'session', sessionId: id }, maxMessages: 100, beforeSeq, throughSeq },
      );
      records.unshift(...page.records);
      more = page.hasMore;
      throughSeq = page.cursor;
      beforeSeq = page.records[0]?.event.seq;
    }
    const detail = deepseekDetail(id, records);
    const task = detail.turns?.at(-1)?.task;
    if (task?.status === 'running')
      task.waiting = this.nativeRequests?.waiting(detail.taskId, task.id);
    return detail;
  }
  async start(
    directory: string,
    message: string,
    modelSelection?: WorkModelSelection,
    onCreated?: (nativeId: string) => Promise<void>,
  ) {
    requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
    const { workspace } = await this.call<{ workspace: Workspace }>('workspace/create', {
      path: directory,
    });
    const { sessionId } = await this.call<{ sessionId: string }>('session/create', {
      workspaceId: workspace.workspaceId,
    });
    await onCreated?.(sessionId);
    if (modelSelection) await this.call('session/selectModel', { sessionId, ...modelSelection });
    await this.send(sessionId, message);
    return sessionId;
  }
  async steer(_id: string, _message: string, _expectedTurnId: string): Promise<void> {
    throw workTurnUnsupported();
  }
  async send(id: string, message: string, target?: AgentTurnTarget) {
    requireExternalExecution(this.permissionMode(), this.allowExec(), this.executionEnabled());
    if (target !== undefined || !message.trim()) throw workTurnUnsupported();
    if (this.starting.has(id)) throw new AgentError(t('submitting'), 409);
    this.starting.add(id);
    try {
      const requestId = randomUUID();
      await this.withWorkSession(id, requestId, () =>
        this.call('session/prompt', {
          sessionId: id,
          requestId,
          mode: 'queue',
          content: [{ type: 'text', text: message }],
        }),
      );
      return { requestId };
    } finally {
      this.starting.delete(id);
    }
  }
  async cancel(id: string) {
    await this.call('session/cancel', { sessionId: id });
  }
  close() {
    this.workSessions.clear();
    this.socket?.close();
    this.opening = undefined;
    this.approvalsReady = undefined;
    this.auth = undefined;
  }
}
