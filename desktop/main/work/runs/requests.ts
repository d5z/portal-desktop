import type { WorkAdmission } from '../requests';
import { createHash } from 'node:crypto';
import { AgentError, TurnNotSubmitted } from '../../agent-bridge/protocol';
import { t } from '../../locales/work';
import { workRequestId } from '../../../shared/work/location';
import type { WorkData } from '../items';
import type { WorkState } from '../runtime';

export type RunOperation = 'run.send' | 'run.start-session';
export interface RunReceipt {
  fingerprint: string;
  taskId?: string;
  turnId?: string;
  submitted?: true;
}

export interface RunSubmission {
  admit(): Promise<void>;
  record(data: WorkData, taskId: string, submitted: boolean, turnId?: string): void;
}

export function runRequestKey(operation: unknown, scene: string | undefined, requestId: unknown) {
  if (operation !== 'run.send' && operation !== 'run.start-session')
    throw new AgentError(t('runRequestOperation'), 400);
  if (typeof requestId !== 'string' || !workRequestId.test(requestId))
    throw new AgentError(t('runRequestId'), 400);
  return JSON.stringify([operation, scene || '', requestId]);
}

export async function runRequestStatus(
  ctx: WorkState,
  endpoint: string,
  scene: string | undefined,
  operation: unknown,
  requestId: unknown,
) {
  const key = runRequestKey(operation, scene, requestId);
  if (ctx.current().endpoint !== endpoint) throw new AgentError(t('beingChanged'), 409);
  if (ctx.runRequests.get(endpoint, key))
    return { operation, request_id: requestId, status: 'pending' };
  const data = await ctx.items.read(endpoint);
  if (ctx.current().endpoint !== endpoint) throw new AgentError(t('beingChanged'), 409);
  const receipt = data.runRequests?.[key];
  return {
    operation,
    request_id: requestId,
    status: receipt?.submitted ? 'submitted' : receipt ? 'unconfirmed' : 'unknown',
    task_id: receipt?.taskId,
    turn_id: receipt?.turnId,
  };
}

// A client command can lose its reply after the executor has accepted it. Persist
// the intent before crossing that boundary, then confirm it in the turn's own write.
export async function submitRunRequest(
  ctx: WorkState,
  endpoint: string,
  request: Request,
  headers: Record<string, string>,
  operation: RunOperation,
  taskId: string | undefined,
  input: Record<string, unknown>,
  submit: (submission?: RunSubmission) => Promise<Response>,
) {
  const requestId = input.request_id;
  if (requestId === undefined) return submit();
  const scene =
    request.headers.get('X-Work-Scene') ||
    (typeof input.scene_id === 'string' ? input.scene_id : undefined);
  const key = runRequestKey(operation, scene, requestId);
  delete input.request_id;
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([taskId, input], (_, value) =>
        value && typeof value === 'object' && !Array.isArray(value)
          ? Object.fromEntries(
              Object.keys(value)
                .sort()
                .map((name) => [name, value[name]]),
            )
          : value,
      ),
    )
    .digest('hex');
  const run = async (admission: WorkAdmission) => {
    const saved = (await ctx.items.read(endpoint)).runRequests?.[key];
    ctx.checkRequest(endpoint, request.signal);
    if (saved) {
      if (saved.fingerprint !== fingerprint) throw new AgentError(t('runRequestConflict'), 409);
      if (!saved.submitted)
        throw new AgentError(t('runRequestUnconfirmed', { id: requestId }), 409);
      return Response.json(
        { task_id: saved.taskId },
        { status: operation === 'run.send' ? 200 : 201, headers },
      );
    }
    let reserved = false;
    let sent = false;
    let created = false;
    const clear = () =>
      ctx.items.update(
        endpoint,
        (data) => {
          delete data.runRequests?.[key];
        },
        false,
      );
    const submission: RunSubmission = {
      async admit() {
        await ctx.items.update(
          endpoint,
          (data) => {
            ctx.checkRequest(endpoint, request.signal);
            admission.beginCommit();
            (data.runRequests ??= {})[key] = { fingerprint, taskId };
          },
          false,
        );
        reserved = true;
        ctx.checkRequest(endpoint, request.signal);
        sent = true;
        admission.admit();
      },
      record(data, id, submitted, turnId) {
        created = true;
        data.runRequests![key] = {
          fingerprint,
          taskId: id,
          turnId,
          ...(submitted && { submitted: true as const }),
        };
      },
    };
    let response: Response;
    try {
      response = await submit(submission);
    } catch (error) {
      if (!reserved) throw error;
      if (
        !sent ||
        (!created &&
          (error instanceof TurnNotSubmitted ||
            (error instanceof AgentError && error.status < 500 && error.status !== 408)))
      ) {
        await clear();
        throw error;
      }
      throw new AgentError(t('runRequestUnconfirmed', { id: requestId }), 409);
    }
    if (reserved && !response.ok && response.status < 500 && response.status !== 408) await clear();
    if (ctx.current().endpoint !== endpoint) throw new AgentError(t('beingChanged'), 409);
    return response;
  };
  return ctx.runRequests.submit(endpoint, { key, fingerprint }, request.signal, run, (response) => {
    if (ctx.current().endpoint !== endpoint) throw new AgentError(t('beingChanged'), 409);
    return response.clone();
  });
}
