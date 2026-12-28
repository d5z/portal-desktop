import { cliImages, type CliFile } from './attachments';
import { t } from '../locales/subagent';
import type { SceneTask, SubagentStep } from '../../shared/subagent/tasks';
import { JsonRpcProcess } from './json-rpc';
import { AgentError } from './protocol';
import { antigravityQuestion } from './antigravity-question';
import type { NativeRequests } from './native-requests';
import type { AgentCliTurn } from './types';

type Update =
  | {
      sessionUpdate: 'user_message_chunk' | 'agent_message_chunk' | 'agent_thought_chunk';
      messageId?: string;
      content: { type: string; text?: string };
    }
  | {
      sessionUpdate: 'tool_call' | 'tool_call_update';
      toolCallId: string;
      title?: string;
      rawInput?: unknown;
      rawOutput?: unknown;
      status?: 'pending' | 'in_progress' | 'completed' | 'failed';
      content?: unknown[];
    };

type ConfigChoice = { value: string; name: string };
type ConfigOption = {
  id: string;
  category?: string;
  type: string;
  currentValue: string;
  options?: Array<ConfigChoice | { options: ConfigChoice[] }>;
};
type SessionOptions = { configOptions?: ConfigOption[] };
type OpenedSession = SessionOptions & {
  sessionId?: string;
  models?: { availableModels: { modelId: string }[] };
};

function supportsValue(option: ConfigOption | undefined, value: string) {
  return option?.options?.some((choice) =>
    'options' in choice
      ? choice.options.some((entry) => entry.value === value)
      : choice.value === value,
  );
}

async function configureAntigravityTurn(
  rpc: JsonRpcProcess,
  sessionId: string,
  opened: OpenedSession,
  selected: string | undefined,
  ask: boolean,
) {
  let config = opened.configOptions;
  const optionFor = (category: string) =>
    config?.find(
      (option) =>
        option.type === 'select' && (option.category === category || option.id === category),
    );
  const setOption = async (category: string, value: string) => {
    const option = optionFor(category);
    const label = category === 'mode' ? t('antigravityAskMode') : value;
    if (!option || !supportsValue(option, value))
      throw new AgentError(t('optionUnavailable', { value: label }), 409);
    if (category !== 'mode' && option.currentValue === value) return;
    const confirmed = await rpc.request<SessionOptions>('session/set_config_option', {
      sessionId,
      configId: option.id,
      value,
    });
    if (confirmed.configOptions?.find((entry) => entry.id === option.id)?.currentValue !== value)
      throw new AgentError(t('optionUnconfirmed', { value: label }));
    config = confirmed.configOptions;
  };
  if (selected) {
    // The CLI lists some models as model-and-effort IDs while ACP exposes two separate options.
    const variant =
      !supportsValue(optionFor('model'), selected) &&
      opened.models?.availableModels.some((model) => model.modelId === selected)
        ? /^(.+)-(none|low|medium|high|xhigh|max)$/.exec(selected)
        : null;
    await setOption('model', variant?.[1] ?? selected);
    if (variant) await setOption('thought_level', variant[2]);
  }
  // A resumed ACP session may carry auto or accept-edits from a different client.
  // Confirm the effective mode after model selection, even if the initial catalog said default.
  if (ask) await setOption('mode', 'default');
}

function appendUpdate(steps: SubagentStep[], update: Update, denied?: true) {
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
        if (last?.kind === kind && last.itemId === update.messageId)
          last.output += update.content.text;
        else steps.push({ at, kind, itemId: update.messageId, output: update.content.text });
      }
      break;
    }
    case 'tool_call':
    case 'tool_call_update': {
      const callId = update.toolCallId;
      const name = update.title === 'Run ask_question' ? 'ask_question' : update.title;
      const call = steps.find((step) => step.kind === 'tool' && step.callId === callId);
      if (call) {
        if (name) call.name = name;
        if (update.rawInput !== undefined) call.input = JSON.stringify(update.rawInput);
      } else
        steps.push({
          at,
          kind: 'tool',
          callId,
          name,
          input: JSON.stringify(update.rawInput),
        });
      if (update.status === 'completed' || update.status === 'failed') {
        const output = JSON.stringify(update.rawOutput ?? update.content);
        const previous = steps.find(
          (step) => step.kind === 'tool-result' && step.callId === callId,
        );
        if (previous) {
          previous.output = output ?? previous.output;
          if (denied) previous.denied = previous.failed = true;
        } else
          steps.push({
            at,
            kind: 'tool-result',
            callId,
            output,
            failed: update.status === 'failed',
            ...(denied && { denied }),
          });
      }
      break;
    }
  }
}

// agy acp emits the CLI's PERMISSION_DENIED (403) as a final warning followed
// by end_turn. Only consume the standalone diagnostic, never tool output or quoted text.
export function takeAntigravityFailure(steps: SubagentStep[]) {
  const last = steps.at(-1);
  const text = last?.kind === 'message' && last.output?.trim();
  if (!text) return;
  const warning = /^⚠️?\s+(.+)$/.exec(text)?.[1];
  if (!warning) return;
  const locationDenied =
    warning ===
    'Your current account is not eligible for Gemini Code Assist for individuals because it is not currently available in your location.';
  if (
    !locationDenied &&
    !/^(?:PERMISSION_DENIED \(code 403\)|HTTP 403 Forbidden)(?::|$)/i.test(warning)
  )
    return;
  steps.pop();
  return locationDenied ? `HTTP 403 · ${warning}` : warning;
}

export async function initializeAntigravity(rpc: JsonRpcProcess) {
  const initialized = await rpc.request<{
    protocolVersion: number;
    agentCapabilities?: { promptCapabilities?: { image?: boolean } };
  }>('initialize', {
    protocolVersion: 1,
    clientCapabilities: { elicitation: { form: {} } },
  });
  if (initialized.protocolVersion !== 1) throw new AgentError(t('unsupportedAcp'));
  return initialized;
}

export async function loadAntigravityHistory(
  program: string,
  args: string[],
  cwd: string,
  sessionId: string,
  env: NodeJS.ProcessEnv,
) {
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
    await initializeAntigravity(rpc);
    const loaded = await rpc.request<{ sessionId?: string }>('session/load', {
      cwd,
      mcpServers: [],
      sessionId,
    });
    if (loaded.sessionId && loaded.sessionId !== sessionId)
      throw new AgentError(t('sessionNotRestored'));
    return turns;
  } finally {
    rpc.close();
  }
}

export function startAntigravityTurn(
  options: AgentCliTurn & {
    model?: string;
    files: CliFile[];
    checkPermission: () => void;
    live?: { requests: NativeRequests; taskId: string; turnId: string; activity(): void };
    ask?: (input: { detail: string; preview?: string }, signal: AbortSignal) => Promise<boolean>;
  },
) {
  const { program, args, cwd, env, existingId, message, onSession, steps, model } = options;
  const rpc = new JsonRpcProcess();
  let sessionId: string | undefined;
  let cancelled = false;
  let cancelTimeout: NodeJS.Timeout | undefined;
  const approvals = new AbortController();
  let prompting = false;
  rpc.serverRequest = async (method, params, id) => {
    const permission =
      method === 'session/request_permission' ||
      method === '_antigravity/session/request_permission';
    const form = method === '_antigravity/elicitation/create' || method === 'elicitation/create';
    const call = params?.toolCall;
    const live = options.live;
    // agy can present a question as a permission request. Granting a tool is not an answer.
    if (
      form ||
      (permission &&
        typeof call?.toolCallId === 'string' &&
        call.toolCallId.startsWith('interaction_'))
    ) {
      if (
        prompting &&
        sessionId &&
        (params?.sessionId === sessionId || (form && params?.sessionId === undefined))
      ) {
        const request = antigravityQuestion(form, params);
        if (request && live) {
          const answers = await live.requests.ask(
            live.taskId,
            live.turnId,
            id,
            request.questions,
            approvals.signal,
            options.checkPermission,
          );
          if (answers && !approvals.signal.aborted) {
            live.activity();
            // agy can announce ask_question as a tool before sending the form.
            const callId = form ? params.toolCallId : call.toolCallId;
            if (
              typeof callId === 'string' &&
              steps.some(
                (step) =>
                  step.kind === 'tool' && step.callId === callId && step.name === 'ask_question',
              )
            )
              appendUpdate(steps, {
                sessionUpdate: 'tool_call_update',
                toolCallId: callId,
                status: 'completed',
                rawOutput: { answered: true },
              });
            return request.response(answers);
          }
        }
        // An unsupported form can contain a password. Never turn its titles into a text prompt.
        appendUpdate(steps, {
          sessionUpdate: 'tool_call',
          toolCallId: 'question-' + id,
          title: 'ask_question',
          rawInput: request && { questions: request.questions },
          status: 'failed',
        });
      }
      return form ? { action: 'cancel' } : { outcome: { outcome: 'cancelled' } };
    }
    if (permission) {
      const once = Array.isArray(params?.options)
        ? params.options.find((option: { kind?: string }) => option?.kind === 'allow_once')
        : undefined;
      if (
        prompting &&
        sessionId &&
        params?.sessionId === sessionId &&
        typeof call?.toolCallId === 'string' &&
        call.toolCallId &&
        typeof once?.optionId === 'string' &&
        once.optionId &&
        !approvals.signal.aborted
      ) {
        // agy can still ask for individual tools after a full-access launch.
        if (!options.ask) {
          options.checkPermission();
          return { outcome: { outcome: 'selected', optionId: once.optionId } };
        }
        const release = live?.requests.approval(live.taskId, live.turnId, id, approvals.signal);
        try {
          const command = call.rawInput?.CommandLine;
          // The title is generated text. Only summarize matching execution arguments.
          const preview =
            call.name === 'run_command' &&
            typeof command === 'string' &&
            command === call.args?.CommandLine &&
            [call.rawInput, call.args].every((input) =>
              Object.keys(input).every((key) =>
                ['CommandLine', 'WaitMsBeforeAsync', 'toolSummary'].includes(key),
              ),
            )
              ? command
              : undefined;
          const allowed = await options.ask(
            { detail: JSON.stringify(call, null, 2), preview },
            approvals.signal,
          );
          if (allowed && !approvals.signal.aborted)
            return { outcome: { outcome: 'selected', optionId: once.optionId } };
        } finally {
          release?.();
        }
      }
      if (sessionId && params?.sessionId === sessionId && typeof call?.toolCallId === 'string')
        appendUpdate(
          steps,
          {
            sessionUpdate: 'tool_call_update',
            toolCallId: call.toolCallId,
            title: call.title,
            status: 'failed',
          },
          true,
        );
      return { outcome: { outcome: 'cancelled' } };
    }
    throw new AgentError(`Unsupported Antigravity ACP request: ${method}`);
  };
  rpc.notification = (method, params: { sessionId: string; update: Update }) => {
    if (
      method !== 'session/update' ||
      !sessionId ||
      params.sessionId !== sessionId ||
      params.update.sessionUpdate === 'user_message_chunk'
    )
      return;
    const update = params.update;
    options.live?.activity();
    appendUpdate(steps, update);
  };
  rpc.start(
    program,
    [...args, 'acp', ...(options.ask ? [] : ['--dangerously-skip-permissions'])],
    env,
    cwd,
  );
  const ready = (async () => {
    const initialized = await initializeAntigravity(rpc);
    const opened = await rpc.request<OpenedSession>(existingId ? 'session/resume' : 'session/new', {
      cwd,
      mcpServers: [],
      ...(existingId && { sessionId: existingId }),
    });
    sessionId = opened.sessionId ?? existingId;
    if (!sessionId || (existingId && sessionId !== existingId))
      throw new AgentError(t('sessionNotRestored'));
    await configureAntigravityTurn(rpc, sessionId, opened, model, !!options.ask);
    if (cancelled) throw new AgentError(t('startupCanceled'), 409);
    const images = initialized.agentCapabilities?.promptCapabilities?.image
      ? await cliImages(cwd, options.files)
      : [];
    if (cancelled) throw new AgentError(t('startupCanceled'), 409);
    await onSession(sessionId);
    return { sessionId, images };
  })();
  const done = (async (): Promise<{ status: SceneTask['status']; error?: string }> => {
    try {
      const { sessionId, images } = await ready;
      if (cancelled) return { status: 'cancelled' };
      options.checkPermission();
      prompting = true;
      const { stopReason } = await rpc.request<{ stopReason: string }>(
        'session/prompt',
        {
          sessionId,
          prompt: [{ type: 'text', text: message }, ...images],
        },
        0,
      );
      if (cancelled || stopReason === 'cancelled') return { status: 'cancelled' };
      if (stopReason === 'end_turn') {
        const error = takeAntigravityFailure(steps);
        return error ? { status: 'failed', error } : { status: 'done' };
      }
      if (stopReason === 'max_tokens' || stopReason === 'max_turn_requests')
        return { status: 'budget_exhausted' };
      return { status: 'failed', error: t('runIncomplete') };
    } catch (error) {
      return cancelled
        ? { status: 'cancelled' }
        : { status: 'failed', error: (error as Error).message };
    } finally {
      approvals.abort();
      clearTimeout(cancelTimeout);
      rpc.close();
    }
  })();
  return {
    ready,
    done,
    stop() {
      if (cancelled) return;
      cancelled = true;
      approvals.abort();
      if (!sessionId) return rpc.close();
      rpc.notify('session/cancel', { sessionId });
      cancelTimeout = setTimeout(() => rpc.close(), 5000);
    },
  };
}
