import { t } from '../locales/subagent';
import type { ApprovalPrompt } from '../chat/tool-approval';
import {
  externalApprovalNotice,
  externalExecNotice,
  requireExternalExecution,
} from './permissions';
import { readFile, access } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import WebSocket from 'ws';
import type { SceneTask, SubagentTaskDetail } from '../../shared/subagent/tasks';
import type { WorkModelSelection } from '../../shared/work/domain';
import {
  deepseekUploadPath,
  type DeepSeekImageRef,
  type WorkAttachment,
} from '../../shared/work/attachments';
import { AgentError, agentTaskId } from './protocol';
import type { AgentAdapter, AgentNativeLifecycle } from './types';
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
export function deepseekDetail(id: string, records: RecordEntry[]): SubagentTaskDetail {
  const taskId = agentTaskId('deepseek', id);
  const turns: NonNullable<SubagentTaskDetail['turns']> = [];
  for (const { event } of records) {
    const { type, time: at, data, seq } = event;
    if (type === 'turn/start' || (!turns.length && type === 'user/message'))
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
    if (type === 'tool/result')
      turn.steps.push({
        at,
        kind: 'tool-result',
        callId: data.message.toolCallId,
        output: text(data.message.content),
        failed: data.message.isError,
      });
    if (type === 'turn/end') {
      turn.task.endedAt = at;
      turn.task.status =
        data.reason.kind === 'completed'
          ? 'done'
          : data.reason.kind === 'error'
            ? 'failed'
            : 'interrupted';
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
  supportsScopedExecution = () => false;
  approvalSignal = (signal: AbortSignal) => signal;
  confirmApproval?: (request: ApprovalPrompt) => Promise<boolean>;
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
  private workSessions = new Map<string, { requests: Set<string>; answered: Set<string> }>();
  private prepared = new Set<string>();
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
      canExecute: this.allowExec() && this.supportsScopedExecution(),
      capabilities: {
        attachments: 'file' as const,
        models: true,
        steer: true,
        steerAttachments: true,
        connect: true,
      },
      message: available
        ? !this.allowExec()
          ? externalExecNotice()
          : this.supportsScopedExecution()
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
      this.prepared.clear();
      this.summaries.clear();
      this.workSessions.clear();
      this.auth = { pid: discovery.pid, origin: url.origin, cookie };
    }
    return this.auth!;
  }
  async native(request: Request, lifecycle?: AgentNativeLifecycle) {
    const url = new URL(request.url);
    if (url.pathname === deepseekUploadPath) {
      requireExternalExecution(
        this.supportsScopedExecution(),
        this.allowExec(),
        this.executionEnabled(),
      );
      const auth = await this.connection();
      requireExternalExecution(
        this.supportsScopedExecution(),
        this.allowExec(),
        this.executionEnabled(),
      );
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
    const command = method === 'commands/execute';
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
      'commands/execute': ['agentId', 'line', 'submittedAttachments'],
    };
    if (
      !Object.hasOwn(keys, method) ||
      input.method !== method ||
      input.type !== 'client-request' ||
      !args ||
      (!command && !catalog && !args.request)
    )
      throw new AgentError(t('invalidDeepSeekRequest'), 400);
    const value = command || catalog ? args : args.request;
    if (Object.keys(value).some((key) => !keys[method].includes(key)))
      throw new AgentError(t('invalidDeepSeekFields'), 400);
    if (!readOnly && method !== 'session/cancel')
      requireExternalExecution(
        this.supportsScopedExecution(),
        this.allowExec(),
        this.executionEnabled(),
      );
    if (
      command &&
      (typeof value.agentId !== 'string' ||
        value.line !== '/permission workspace-write' ||
        !Array.isArray(value.submittedAttachments) ||
        value.submittedAttachments.length)
    )
      throw new AgentError(t('invalidDeepSeekPermissions'), 400);
    if (
      method === 'session/prompt' &&
      (typeof value.sessionId !== 'string' ||
        !value.sessionId ||
        typeof value.requestId !== 'string' ||
        !value.requestId)
    )
      throw new AgentError(t('invalidDeepSeekResume'), 400);
    const submit = async () => {
      const auth = await this.connection();
      if (!readOnly && method !== 'session/cancel')
        requireExternalExecution(
          this.supportsScopedExecution(),
          this.allowExec(),
          this.executionEnabled(),
        );
      if (method === 'session/prompt' && !this.prepared.delete(value.sessionId))
        throw new AgentError(t('syncPermissions'), 409);
      const send = async () => {
        const response = await fetch(`${auth.origin}/api/${method}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: auth.cookie },
          body: JSON.stringify(input),
          signal: request.signal,
          redirect: 'error',
        });
        if (
          response.ok &&
          (command || method === 'session/create' || method === 'session/prompt')
        ) {
          const { result } = await response.clone().json();
          if (result?.ok) {
            if (command && this.auth === auth && result.value?.result?.kind === 'success')
              this.prepared.add(value.agentId);
            if (method === 'session/create' && result.value?.sessionId)
              await lifecycle?.created(result.value.sessionId);
            if (method === 'session/prompt')
              return { response, receipt: { requestId: value.requestId } };
          }
        }
        if (method === 'session/prompt')
          this.workSessions.get(value.sessionId)?.requests.delete(value.requestId);
        return { response };
      };
      return method === 'session/prompt'
        ? this.withWorkSession(value.sessionId, value.requestId, send)
        : send();
    };
    return method === 'session/prompt' && value.mode === 'queue' && lifecycle
      ? lifecycle.turn(value.sessionId, submit)
      : (await submit()).response;
  }

  async call<T>(method: string, request?: object): Promise<T> {
    return this.sendRpc<T>(await this.connection(), method, request);
  }
  private async sendRpc<T>(
    auth: NonNullable<DeepSeekAdapter['auth']>,
    method: string,
    request?: object,
  ): Promise<T> {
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
    const auth = this.auth!;
    return (this.approvalsReady ??= new Promise<void>((resolve, reject) => {
      const pending = new Map<
        string,
        { controller: AbortController; frame: unknown; sessionId: string }
      >();
      let clientId: string | undefined;
      const stop = () => {
        clearTimeout(timer);
        socket.off('message', receive);
        socket.off('close', stop);
        for (const request of pending.values()) request.controller.abort();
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
        if (frame.type === 'cancel') pending.get(frame.eventId)?.controller.abort();
        if (
          frame.type === 'emit' &&
          frame.event === 'api-session/status' &&
          frame.args[1] === false
        ) {
          this.workSessions.delete(frame.args[0]);
          for (const request of pending.values())
            if (request.sessionId === frame.args[0]) request.controller.abort();
        }
        if (frame.type === 'waterfall' && clientId) {
          const session =
            frame.event === 'approval/request' ? this.workSessions.get(frame.agentId) : undefined;
          if (session?.answered.has(frame.eventId)) return;
          const previous = pending.get(frame.eventId);
          if (previous) {
            if (previous.controller.signal.aborted || isDeepStrictEqual(previous.frame, frame))
              return;
            previous.controller.abort();
          }
          const controller = new AbortController();
          pending.set(frame.eventId, { controller, frame, sessionId: frame.agentId });
          const outcome = previous
            ? Promise.resolve({ kind: 'result', value: 'rejected' })
            : session
              ? this.answerApproval(frame.agentId, frame.request, controller.signal)
              : Promise.resolve({ kind: 'next' });
          void outcome
            .then((value) => {
              session?.answered.add(frame.eventId);
              if (controller.signal.aborted || this.socket !== socket || this.auth !== auth) return;
              // A response belongs to the host that issued this event. Do not rediscover another host.
              return this.sendRpc(auth, '$events/result', {
                clientId,
                eventId: frame.eventId,
                outcome: value,
              });
            })
            .catch(() => socket.close())
            .finally(() => {
              if (pending.get(frame.eventId)?.controller !== controller) return;
              pending.delete(frame.eventId);
            });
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
    request: { toolName: string; callId?: string; reason?: string },
    withdrawal: AbortSignal,
  ) {
    try {
      requireExternalExecution(
        this.supportsScopedExecution(),
        this.allowExec(),
        this.executionEnabled(),
      );
      const signal = this.approvalSignal(withdrawal);
      // The remote event identifies the tool call; its arguments live in the session journal.
      const turn = (await this.read(sessionId)).turns?.at(-1);
      signal.throwIfAborted();
      if (
        !turn?.steps.some(
          (step) =>
            step.kind === 'started' &&
            step.requestId &&
            this.workSessions.get(sessionId)?.requests.has(step.requestId),
        )
      )
        return { kind: 'next' };
      const call =
        request.callId &&
        turn?.steps.find((step) => step.kind === 'tool' && step.callId === request.callId);
      if (
        !this.confirmApproval ||
        !call ||
        !request.toolName ||
        call.name !== request.toolName ||
        !call.input
      )
        return { kind: 'result', value: 'rejected' };
      const allowed = await this.confirmApproval({
        title: this.name,
        message: t('deepSeekTool', { toolName: call.name }),
        detail: JSON.stringify({ ...request, sessionId, arguments: call.input }, null, 2),
        signal,
      });
      requireExternalExecution(
        this.supportsScopedExecution(),
        this.allowExec(),
        this.executionEnabled(),
      );
      return { kind: 'result', value: allowed && !signal.aborted ? 'allowed-once' : 'rejected' };
    } catch {
      return { kind: 'result', value: 'rejected' };
    }
  }

  private async withWorkSession<T>(id: string, requestId: string, submit: () => Promise<T>) {
    await this.followApprovals();
    requireExternalExecution(
      this.supportsScopedExecution(),
      this.allowExec(),
      this.executionEnabled(),
    );
    const session = this.workSessions.get(id) ?? {
      requests: new Set<string>(),
      answered: new Set<string>(),
    };
    this.workSessions.set(id, session);
    session.requests.add(requestId);
    try {
      return await submit();
    } catch (error) {
      session.requests.delete(requestId);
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
          const reason = end?.event.data.reason.kind;
          if (reason)
            this.summaries.set(session.sessionId, {
              revision,
              status:
                reason === 'completed' ? 'done' : reason === 'error' ? 'failed' : 'interrupted',
            });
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
          nativeOpen: { label: t('openDeepSeekSession'), target: 'work' },
          status: session.running
            ? 'running'
            : this.summaries.get(session.sessionId)?.status || 'done',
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
    return deepseekDetail(id, records);
  }
  async start(
    directory: string,
    message: string,
    modelSelection?: WorkModelSelection,
    onCreated?: (nativeId: string) => Promise<void>,
  ) {
    requireExternalExecution(
      this.supportsScopedExecution(),
      this.allowExec(),
      this.executionEnabled(),
    );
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
  async steer(id: string, message: string) {
    await this.send(id, message, undefined, 'steer');
  }
  async send(
    id: string,
    message: string,
    replayTurnId?: string,
    mode: 'queue' | 'steer' = 'queue',
  ) {
    requireExternalExecution(
      this.supportsScopedExecution(),
      this.allowExec(),
      this.executionEnabled(),
    );
    if (this.starting.has(id)) throw new AgentError(t('submitting'), 409);
    this.starting.add(id);
    try {
      let content = [{ type: 'text', text: message }];
      if (replayTurnId) {
        const last = (await this.read(id)).turns?.at(-1);
        if (last?.task.id !== replayTurnId) throw new AgentError(t('runChanged'), 409);
        // Native retry keeps attachments in the session's original input.
        if (
          !message ||
          last.steps.some((step) => step.kind === 'started' && step.attachments?.length)
        )
          content = [];
      }
      const permission = await this.call<{ result: { kind: string; text?: string } } | null>(
        'commands/execute',
        { agentId: id, line: '/permission workspace-write', submittedAttachments: [] },
      );
      if (permission?.result.kind !== 'success')
        throw new AgentError(permission?.result.text || t('deepSeekSyncFailed'), 409);
      requireExternalExecution(
        this.supportsScopedExecution(),
        this.allowExec(),
        this.executionEnabled(),
      );
      const requestId = randomUUID();
      await this.withWorkSession(id, requestId, () =>
        this.call('session/prompt', { sessionId: id, requestId, mode, content }),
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
    this.prepared.clear();
    this.socket?.close();
    this.opening = undefined;
    this.approvalsReady = undefined;
    this.auth = undefined;
  }
}
