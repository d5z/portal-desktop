import { t } from '../locales/work';
import { AgentError } from '../agent-bridge/protocol';
import { workPageLimit } from '../../shared/work/location';
import type { SceneTask, SubagentStep, SubagentTaskDetail } from '../../shared/subagent/tasks';
import {
  beingReviewState,
  workReviewFollowUpAt,
  workItemSignal,
  workAttentionCheck,
  workInputs,
  workDispatchStatus,
  workRunExecution,
  workRunQuestions,
  workAcceptedDelivery,
  workLatestDelivery,
  type WorkBlocker,
  type WorkInputRequest,
  type WorkItem,
  type WorkResult,
} from '../../shared/work/domain';

const pageBytes = 8192;

export function workReadPage<T extends { id: string }>(
  rows: T[],
  after: string | null,
  limit = workPageLimit,
  metadata?: Record<string, string>,
) {
  const offset = after === null ? 0 : rows.findIndex((row) => row.id === after) + 1;
  if (after !== null && !offset) throw new AgentError(t('cursorExpired'), 400);
  const entries: T[] = [];
  for (const row of rows.slice(offset, offset + limit)) {
    const next = [...entries, row];
    if (
      Buffer.byteLength(JSON.stringify({ ...metadata, entries: next, next_cursor: row.id })) >
      pageBytes
    )
      break;
    entries.push(row);
  }
  if (!entries.length && offset < rows.length) throw new AgentError(t('recordTooLarge'), 413);
  return {
    ...metadata,
    entries,
    next_cursor: offset + entries.length < rows.length ? entries.at(-1)!.id : null,
  };
}

export function workReadExcerpt(text: string | undefined, limit: number) {
  if (!text) return undefined;
  const chars = Array.from(text.slice(0, limit * 2));
  return chars.length > limit || text.length > limit * 2
    ? chars.slice(0, limit).join('') + '…'
    : text;
}

// Split the text field, never serialized JSON. Each piece can stand alone in
// the page, including escaped text, CJK characters and surrogate pairs.
export function workReadText(id: string, field: string, value: string | undefined) {
  const rows: { id: string; field: string; part: number; text: string }[] = [];
  if (!value) return rows;
  let start = 0;
  while (start < value.length) {
    let low = start,
      high = Math.min(start + 3000, value.length);
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (Buffer.byteLength(JSON.stringify(value.slice(start, mid))) <= 3000) low = mid;
      else high = mid - 1;
    }
    const end = low < value.length && /[\uD800-\uDBFF]/.test(value[low - 1]) ? low - 1 : low;
    const part = rows.length;
    rows.push({ id: `${id}:${part}`, field, part, text: value.slice(start, end) });
    start = end;
  }
  return rows;
}

export function workReadLog(steps: SubagentStep[]) {
  return steps.flatMap((step, index) => {
    const id = String(index);
    const meta = {
      step: index,
      kind: step.kind,
      at: step.at,
      name: workReadExcerpt(step.name, 100),
      call_id: step.callId,
      failed: step.failed,
    };
    const fields = [
      ...workReadText(`${id}:input`, 'input', step.input),
      ...workReadText(`${id}:output`, 'output', step.output),
    ];
    return fields.length ? fields.map((field) => ({ ...meta, ...field })) : [{ id, ...meta }];
  });
}

export function executorAttention(input: WorkInputRequest) {
  const { prompt, options } = input.questions[0];
  return {
    kind: 'answer_executor' as const,
    id: input.id,
    reason: workReadExcerpt([prompt, ...options].join('\n'), 200),
  };
}

export function workReadTask(
  item: WorkItem,
  tasks: Map<string, SceneTask>,
  blocker?: WorkBlocker,
  items: WorkItem[] = [item],
) {
  const runId = item.activeRun?.taskId || item.runIds.at(-1) || item.executions?.at(-1)?.taskId;
  const session = runId ? tasks.get(runId) : undefined;
  const recorded = workRunExecution(item, runId);
  const active = item.stage === 'in_progress' && item.activeRun;
  const dispatch = workDispatchStatus(item);
  const queued = dispatch === 'queued';
  const signal = workItemSignal(
    blocker ? { ...item, reason: blocker.reason, inputRequest: blocker.inputRequest } : item,
    items,
  );
  const review = beingReviewState(item, items);
  const answered = workRunQuestions(item).find((q) => q.status === 'answered');
  const awaitingDispatch = dispatch && dispatch !== 'failed';
  const latestStatus = awaitingDispatch
    ? dispatch
    : active
      ? active.check?.kind === 'offline'
        ? 'unknown'
        : session?.status || 'submitted'
      : recorded?.status || session?.status || (runId ? 'unknown' : 'not_started');
  const accepted = workAcceptedDelivery(item);
  const failed = item.stage === 'delivery_failed' ? item.executions?.at(-1) : undefined;
  const delivery = accepted ?? workLatestDelivery(item);
  const inputs = workInputs(
    item,
    active && item.handoff?.runId !== runId ? runId : (delivery?.taskId ?? runId),
    items,
  );
  const collecting =
    item.stage === 'in_progress' && latestStatus === 'done' && !recorded && !!session;
  const pendingDelivery =
    collecting || (latestStatus === 'done' && !delivery && item.stage === 'review');
  const question = item.questions?.find((question) => question.status === 'open');
  const closed = item.stage === 'done' || item.stage === 'cancelled';
  const dependency =
    signal?.kind === 'waiting' && !active ? workAttentionCheck(item, items) : undefined;
  const attention =
    closed || queued
      ? null
      : question
        ? {
            kind: 'answer_question' as const,
            id: question.id,
            reason: workReadExcerpt(question.prompt, 200),
          }
        : blocker?.inputRequest
          ? executorAttention(blocker.inputRequest)
          : active && active.check
            ? {
                kind: 'check_run' as const,
                id: active.taskId,
                reason: workReadExcerpt(signal?.detail, 200),
              }
            : signal?.kind === 'check'
              ? {
                  kind: 'check_dispatch' as const,
                  id: item.launches?.at(-1)?.id,
                  reason: workReadExcerpt(signal.detail, 200),
                }
              : signal?.kind === 'waiting' && recorded?.progressOnly && item.stage === 'blocked'
                ? {
                    kind: 'continue_run' as const,
                    id: recorded.taskId,
                    reason: workReadExcerpt(signal.detail, 200),
                  }
                : blocker || item.stage === 'blocked'
                  ? {
                      kind: 'inspect_blocker' as const,
                      id: blocker?.id,
                      reason: workReadExcerpt(blocker?.reason || session?.error, 200),
                    }
                  : dependency?.prerequisiteId
                    ? {
                        kind: 'check_dependency' as const,
                        id: dependency.prerequisiteId,
                        reason: workReadExcerpt(dependency.reason, 200),
                      }
                    : review === 'sent' && delivery
                      ? { kind: 'start_review' as const, id: delivery.resultId }
                      : signal?.kind === 'reviewing'
                        ? null
                        : item.stage === 'review' && delivery
                          ? { kind: 'review_delivery' as const, id: delivery.resultId }
                          : failed
                            ? {
                                kind: 'check_delivery' as const,
                                id: failed.resultId,
                                reason: workReadExcerpt(failed.deliveryError, 200),
                              }
                            : pendingDelivery
                              ? { kind: 'check_delivery' as const, id: runId }
                              : null;
  return {
    id: item.id,
    title: workReadExcerpt(item.title, 120),
    goal: workReadExcerpt(item.goal || item.description, 180),
    stage: item.stage,
    dispatch,
    inputs: inputs.length
      ? { count: inputs.length, changed: inputs.filter((input) => input.changed).length }
      : undefined,
    signal: signal && { ...signal, detail: workReadExcerpt(signal.detail, 200) },
    being_review: review && {
      status: review,
      ...(review !== 'pending' && {
        delivered_at: item.handoff?.callback?.deliveredAt,
        started_at: item.handoff?.callback?.startedAt,
        follow_up_at: workReviewFollowUpAt(item),
        reminder_delivered_at: item.handoff?.callback?.followUp?.receipt?.deliveredAt,
      }),
    },
    pending_resume: answered && {
      question_id: answered.id,
      run_id: answered.resume?.taskId,
      notification: answered.resume?.callback?.delivered
        ? 'sent'
        : answered.resume?.callback?.error
          ? 'failed'
          : 'pending',
    },
    source: item.chatSource,
    latest_update: item.chatUpdates?.at(-1),
    project_id: item.projectId,
    depends_on: item.dependsOn,
    parent_id: item.parentId || undefined,
    goal_ids: item.goalIds || [],
    executor: item.executor || undefined,
    notifyBeing: item.notifyBeing !== false,
    modelSelection: item.modelSelection,
    plan_version: item.planHistory?.at(-1)?.version || 1,
    updated_at: item.updatedAt,
    work_url: `beings://work/${item.id}`,
    ...(item.runGroups?.length && {
      run_groups: item.runGroups
        .slice(-5)
        .reverse()
        .map((group) => ({ request_id: group.id, count: group.runs.length })),
    }),
    latest_run: {
      id: awaitingDispatch ? undefined : runId,
      check:
        active && active.check
          ? {
              kind: active.check.kind,
              since: active.check.since,
              turn_id: active.check.turnId,
              child_ids: active.check.childIds,
            }
          : undefined,
      progress_only: !awaitingDispatch && !active ? recorded?.progressOnly : undefined,
      no_output: !awaitingDispatch && !active ? recorded?.noOutput : undefined,
      needs_input: !awaitingDispatch && !active ? recorded?.needsInput : undefined,
      status: latestStatus,
      partial_files: latestStatus === 'timeout' ? (recorded?.files?.length ?? 0) : undefined,
      executor: queued
        ? 'internal'
        : session?.runtimeExecutor ||
          session?.executor ||
          recorded?.executor ||
          item.executor ||
          undefined,
      ...(recorded && !active && !dispatch && { result_id: recorded.resultId }),
    },
    delivery: failed
      ? {
          status: 'failed',
          id: failed.resultId,
          run_id: failed.taskId,
          error: workReadExcerpt(failed.deliveryError, 500),
          directory: failed.deliveryDirectory,
        }
      : delivery
        ? {
            status: accepted ? 'accepted' : 'available',
            id: delivery.resultId,
            run_id: delivery.taskId,
            version: delivery.deliveryVersion,
            plan_version: delivery.planVersion,
          }
        : { status: pendingDelivery ? 'pending' : 'none' },
    attention,
  };
}

export function hasWorkOutput(result: WorkResult) {
  return (
    result.deliveryVersion !== undefined || (result.status === 'timeout' && !!result.files?.length)
  );
}

export function workReadDelivery(result: WorkResult) {
  return {
    id: result.id,
    run_id: result.taskId,
    item_id: result.workItemId,
    status: result.status,
    partial: result.status === 'timeout' && result.files?.length ? true : undefined,
    delivery_error: workReadExcerpt(result.deliveryError, 500),
    delivery_directory: result.deliveryDirectory,
    needs_input: result.needsInput,
    progress_only: result.progressOnly,
    no_output: result.noOutput,
    at: result.at,
    collected_at: result.collectedAt,
    callback_ack_at: result.callbackAckAt,
    version: result.deliveryVersion,
    plan_version: result.planVersion,
    files: result.files?.length || 0,
    preview: workReadExcerpt(result.summary, 240),
  };
}

export function workRunLogPage(detail: SubagentTaskDetail | undefined, query: URLSearchParams) {
  if (!detail) throw new AgentError(t('runHistoryNotFound'), 404);
  const turnId = query.get('turn_id');
  const turn = turnId ? detail.turns?.find((row) => row.task.id === turnId) : detail.turns?.at(-1);
  if (turnId && !turn && turnId !== detail.taskId) throw new AgentError(t('runTurnNotFound'), 404);
  // Standalone sessions have no item for run.list. Bind each page to the turn it actually read.
  return workReadPage(
    workReadLog(turn?.steps ?? detail.steps),
    query.get('cursor'),
    workPageLimit,
    turn ? { run_id: detail.taskId, turn_id: turn.task.id, status: turn.task.status } : undefined,
  );
}
