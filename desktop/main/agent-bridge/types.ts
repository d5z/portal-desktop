import type { SceneTask, SubagentTaskDetail, WorkProject } from '../../shared/types';
import { workUnreachable, type WorkFailure, type WorkModelSelection } from '../../shared/work';
import type { WorkAgentDescriptor } from '../../shared/work-executor';

export type AgentDescriptor = WorkAgentDescriptor;
export interface AgentSnapshot { projects: WorkProject[]; tasks: SceneTask[] }
export type AgentTurn = { turnId: string } | { requestId: string };
export interface AgentNativeLifecycle {
  created(nativeId: string): Promise<void>;
  turn(nativeId: string, submit: () => Promise<{ response: Response; receipt?: AgentTurn }>): Promise<Response>;
}
/** Native IDs are adapter-owned; the bridge only namespaces them and routes operations. */
export interface AgentAdapter {
  readonly id: string;
  readonly name: string;
  status(): Promise<AgentDescriptor>;
  probe?(): Promise<void>;
  list(selectedIds?: Set<string>): Promise<AgentSnapshot>;
  read(id: string): Promise<SubagentTaskDetail>;
  start(directory: string, message: string, modelSelection?: WorkModelSelection, onCreated?: (nativeId: string) => Promise<void>): Promise<string>;
  send(id: string, message: string): Promise<AgentTurn | void>;
  steer?(id: string, message: string): Promise<void>;
  cancel(id: string): Promise<void>;
  /**
   * The process group that was started for this one run and serves nothing else. When the run is lost, the whole group
   * is killed. An executor whose process serves more than one run leaves this out, and nothing of it is ever killed.
   */
  runGroup?(id: string): number | undefined;
  connect?(): Promise<void>;
  native?(request: Request, lifecycle: AgentNativeLifecycle): Promise<Response>;
  close(): void;
}
/** What a refused caller can do about it: one sentence it can act on, and whether the same request can succeed later. */
export interface ErrorNext { next_action?: string; retryable?: boolean;
  /** A refused dispatch: the keywords that were found with the entry each stands for, or the decision a person now has to make. */
  hits?: { touch: string; word: string }[]; decision_id?: string }
/** `body` is the whole answer as text, or what the default answer `{ error }` says to do next. */
export class AgentError extends Error {
  readonly body: string;
  /**
   * What the client knows of this failure for itself (`WorkFailure`). `executor_unreachable`: it could not reach the
   * executor, which did not start, did not get through the handshake, or whose connection was gone; set only by
   * `agentUnreachable`. `executor_no_reply`: the executor was reached and did not answer a request in time; set only by
   * `agentNoReply`. An answer the executor gave, whatever it says, is never one of these.
   */
  failure?: WorkFailure;
  constructor(message: string, readonly status = 502, body?: string | ErrorNext, readonly contentType = 'application/json',
    readonly next = typeof body === 'object' ? body : undefined) {
    super(message);
    this.body = typeof body === 'string' ? body : JSON.stringify({ error: message, ...body });
  }
}
/**
 * The failure of the client's own connection to an executor, as the error a caller gets (S7c 1). Whatever failed, a
 * process that did not start, a handshake that did not finish, a socket that closed, is kept as it was said and marked.
 */
export function agentUnreachable(error: unknown, status = 503): AgentError {
  const failure = error instanceof AgentError ? error : new AgentError((error as Error)?.message || String(error), status);
  failure.failure = workUnreachable;
  return failure;
}
/** A request the client sent to an executor it had reached, and that was not answered in time (S7d 9). The executor is slow or stuck, not gone. */
export function agentNoReply(message: string): AgentError {
  const failure = new AgentError(message, 504);
  failure.failure = { kind: 'executor_no_reply' };
  return failure;
}
export const agentTaskId = (agent: string, id: string) => `agent_${agent}_${id}`;
