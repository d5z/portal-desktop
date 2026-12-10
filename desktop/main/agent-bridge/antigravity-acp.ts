import type { SceneTask, SubagentStep } from '../../shared/types';
import { JsonRpcProcess } from './json-rpc';
import { AgentError, type AgentCliTurn } from './types';

type Update =
  | { sessionUpdate: 'user_message_chunk' | 'agent_message_chunk' | 'agent_thought_chunk'; content: { type: string; text?: string } }
  | { sessionUpdate: 'tool_call' | 'tool_call_update'; toolCallId: string; title?: string; rawInput?: unknown; rawOutput?: unknown;
    status?: 'pending' | 'in_progress' | 'completed' | 'failed'; content?: unknown[] };

function appendUpdate(steps: SubagentStep[], update: Update) {
  const at = Date.now();
  switch (update.sessionUpdate) {
    case 'user_message_chunk':
    case 'agent_message_chunk':
    case 'agent_thought_chunk': {
      if (update.content.type !== 'text' || !update.content.text) return;
      const last = steps.at(-1);
      if (update.sessionUpdate === 'user_message_chunk') {
        if (last?.kind === 'started') last.input += update.content.text;
        else steps.push({ at, kind: 'started', input: update.content.text });
      } else {
        const kind = update.sessionUpdate === 'agent_message_chunk' ? 'message' : 'thinking';
        if (last?.kind === kind) last.output += update.content.text;
        else steps.push({ at, kind, output: update.content.text });
      }
      break;
    }
    case 'tool_call':
    case 'tool_call_update': {
      const callId = update.toolCallId;
      const call = steps.find(step => step.kind === 'tool' && step.callId === callId);
      if (call) {
        if (update.title) call.name = update.title;
        if (update.rawInput !== undefined) call.input = JSON.stringify(update.rawInput);
      } else steps.push({ at, kind: 'tool', callId, name: update.title, input: JSON.stringify(update.rawInput) });
      if (update.status === 'completed' || update.status === 'failed') {
        const output = JSON.stringify(update.rawOutput ?? update.content);
        const previous = steps.find(step => step.kind === 'tool-result' && step.callId === callId);
        if (previous) previous.output = output ?? previous.output;
        else steps.push({ at, kind: 'tool-result', callId, output, failed: update.status === 'failed' });
      }
      break;
    }
  }
}

export async function loadAntigravityHistory(program: string, args: string[], cwd: string, sessionId: string, env: NodeJS.ProcessEnv) {
  const rpc = new JsonRpcProcess();
  const turns: SubagentStep[][] = [];
  rpc.notification = (method, params: { sessionId: string; update: Update }) => {
    if (method !== 'session/update' || params.sessionId !== sessionId) return;
    const { update } = params;
    const last = turns.at(-1);
    if (update.sessionUpdate === 'user_message_chunk' && last?.at(-1)?.kind !== 'started')
      turns.push([]);
    const steps = turns.at(-1);
    if (steps) appendUpdate(steps, update);
  };
  rpc.start(program, [...args, 'acp'], env, cwd);
  try {
    const { protocolVersion } = await rpc.request<{ protocolVersion: number }>('initialize', { protocolVersion: 1, clientCapabilities: {} });
    if (protocolVersion !== 1) throw new AgentError('Antigravity CLI 返回了不支持的 ACP 版本。');
    const loaded = await rpc.request<{ sessionId?: string }>('session/load', { cwd, mcpServers: [], sessionId });
    if (loaded.sessionId && loaded.sessionId !== sessionId) throw new AgentError('Antigravity CLI 未恢复到原会话。');
    return turns;
  } finally { rpc.close(); }
}

export function startAntigravityTurn(options: AgentCliTurn) {
  const { program, args, cwd, env, existingId, message, onSession, steps } = options;
  const rpc = new JsonRpcProcess();
  let sessionId: string | undefined;
  let cancelled = false;
  let cancelTimeout: NodeJS.Timeout | undefined;
  rpc.serverRequest = async method => {
    if (method === 'session/request_permission' || method === '_antigravity/session/request_permission')
      return { outcome: { outcome: 'cancelled' } };
    if (method === '_antigravity/elicitation/create') return { action: 'cancel' };
    throw new AgentError(`Unsupported Antigravity ACP request: ${method}`);
  };
  rpc.notification = (method, params: { sessionId: string; update: Update }) => {
    if (method !== 'session/update' || !sessionId || params.sessionId !== sessionId || params.update.sessionUpdate === 'user_message_chunk') return;
    const update = params.update;
    appendUpdate(steps, update);
  };
  rpc.start(program, [...args, 'acp', '--dangerously-skip-permissions'], env, cwd);
  const done = (async (): Promise<{ status: SceneTask['status']; error?: string }> => {
    try {
      const initialized = await rpc.request<{ protocolVersion: number }>('initialize', { protocolVersion: 1, clientCapabilities: {} });
      if (initialized.protocolVersion !== 1) throw new AgentError('Antigravity CLI 返回了不支持的 ACP 版本。');
      const opened = await rpc.request<{ sessionId?: string }>(existingId ? 'session/resume' : 'session/new', {
        cwd, mcpServers: [], ...(existingId && { sessionId: existingId }),
      });
      sessionId = opened.sessionId ?? existingId;
      if (!sessionId || (existingId && sessionId !== existingId)) throw new AgentError('Antigravity CLI 未恢复到原会话。');
      await onSession(sessionId);
      if (cancelled) return { status: 'cancelled' };
      const { stopReason } = await rpc.request<{ stopReason: string }>('session/prompt', {
        sessionId, prompt: [{ type: 'text', text: message }],
      }, 0);
      if (cancelled || stopReason === 'cancelled') return { status: 'cancelled' };
      if (stopReason === 'end_turn') return { status: 'done' };
      if (stopReason === 'max_tokens' || stopReason === 'max_turn_requests') return { status: 'budget_exhausted' };
      return { status: 'failed', error: 'Antigravity CLI 未完成本轮执行。' };
    } catch (error) {
      return cancelled ? { status: 'cancelled' } : { status: 'failed', error: (error as Error).message };
    } finally {
      clearTimeout(cancelTimeout);
      rpc.close();
    }
  })();
  return {
    done,
    stop() {
      if (cancelled) return;
      cancelled = true;
      if (!sessionId) return rpc.close();
      rpc.notify('session/cancel', { sessionId });
      cancelTimeout = setTimeout(() => rpc.close(), 5000);
    },
  };
}
