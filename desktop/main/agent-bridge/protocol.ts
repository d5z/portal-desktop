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
export const agentTaskId = (agent: string, id: string) => `agent_${agent}_${id}`;

// Classify provider diagnostics before rendering any localized guidance.
export const executorFailure =
  /\b(?:insufficient[_ ]quota|quota[_ ]exceeded|rate[_ ]limit|usage limit|too many requests|econnrefused|econnreset|connection (?:refused|reset|failed)|unable to connect|model (?:not found|unavailable)|model[^\n]{0,100}(?:does not exist|not supported))\b|额度(?:已用尽|耗尽|不足)|执行器连接失败|限流/i;
