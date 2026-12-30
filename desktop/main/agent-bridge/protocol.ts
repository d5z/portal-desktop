import { t } from '../locales/subagent';
import type { AgentTurnTarget } from './types';

export class AgentError extends Error {
  constructor(
    message: string,
    readonly status = 502,
    readonly body = JSON.stringify({ error: message }),
    readonly contentType = 'application/json',
  ) {
    super(message);
  }
}

export function workTurnChanged(error = t('steerTurnChanged')) {
  return new AgentError(error, 409, JSON.stringify({ code: 'work_turn_changed', error }));
}

/** Validate the predecessor and select only retries for attachment replay. */
export function checkedReplayTurn(target: AgentTurnTarget | undefined, lastId?: string) {
  if (target === undefined) return;
  const replay = typeof target === 'string';
  if (!lastId || lastId !== (replay ? target : target.inputTurnId))
    throw workTurnChanged(t('runChanged'));
  return replay ? target : undefined;
}

export function workTurnUnsupported() {
  const error = t('turnTargetUnsupported');
  return new AgentError(error, 409, JSON.stringify({ code: 'work_turn_unsupported', error }));
}

/** The adapter failed before sending the turn, regardless of the RPC status. */
export class TurnNotSubmitted extends Error {
  constructor(cause: unknown) {
    super(cause instanceof Error ? cause.message : undefined, { cause });
  }
}

export const agentTaskId = (agent: string, id: string) => `agent_${agent}_${id}`;

// Classify provider diagnostics before rendering any localized guidance.
export const executorFailure =
  /\b(?:insufficient[_ ]quota|quota[_ ]exceeded|rate[_ ]limit|usage limit|too many requests|econnrefused|econnreset|connection (?:refused|reset|failed)|unable to connect|model (?:not found|unavailable)|model[^\n]{0,100}(?:does not exist|not supported))\b|额度(?:已用尽|耗尽|不足)|执行器连接失败|限流/i;
