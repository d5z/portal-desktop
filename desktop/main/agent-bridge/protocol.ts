export class AgentError extends Error {
  constructor(message: string, readonly status = 502, readonly body = JSON.stringify({ error: message }), readonly contentType = 'application/json') { super(message); }
}
export const agentTaskId = (agent: string, id: string) => `agent_${agent}_${id}`;
