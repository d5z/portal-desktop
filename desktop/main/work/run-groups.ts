import { resumeGroupHint } from './prompts';
import { t } from '../locales/work';
import { workRunGroupLimit } from '../../shared/work/executor';
import { AgentError } from '../agent-bridge/protocol';
import {
  workAwaitingContinuation,
  workQuestionMatchesRun,
  workRunCheckReason,
  type WorkItem,
  type WorkRunGroup,
  type WorkRunGroupView,
} from '../../shared/work/domain';
import type { WorkData } from './items';
import { workDispatchBytes } from './runtime';
import { executorAttention, workReadExcerpt } from './reads';

export function workRunGroupRuns(input: unknown): WorkRunGroup['runs'] {
  if (!Array.isArray(input) || input.length < 2 || input.length > workRunGroupLimit)
    throw new AgentError(t('subtaskRange', { workRunGroupLimit }), 400);
  const runs = input.map((row) => {
    if (
      typeof row?.item_id !== 'string' ||
      !/^work_[0-9a-f-]+$/.test(row.item_id) ||
      [row.executor, row.fallback_executor].some(
        (value) =>
          value !== undefined && (typeof value !== 'string' || !/^[a-z][a-z0-9-]*$/.test(value)),
      ) ||
      (row.instruction !== undefined &&
        (typeof row.instruction !== 'string' ||
          Buffer.byteLength(row.instruction) > workDispatchBytes))
    )
      throw new AgentError(t('invalidSubtask'), 400);
    return {
      itemId: row.item_id,
      executor: row.executor,
      fallbackExecutor: row.fallback_executor,
      instruction: row.instruction?.trim(),
    };
  });
  if (new Set(runs.map((row) => row.itemId)).size !== runs.length)
    throw new AgentError(t('duplicateSubtask'), 400);
  return runs;
}

export function workRunGroupSummary(
  data: WorkData,
  itemId: string,
  group: WorkRunGroup,
  dispatching: boolean,
  receipt: (item: WorkItem) => {
    status: string;
    task_id?: string;
    executor?: string;
    error?: string;
  },
): WorkRunGroupView {
  const runs = group.runs.map<WorkRunGroupView['runs'][number]>((member) => {
    const item = data.items.find((row) => row.id === member.itemId);
    const launch = item && receipt(item);
    // Older ledgers with just one internal session have unambiguous ownership.
    const onlyRoot =
      item?.runIds.length === 1 && item.runIds[0].startsWith('sub_') ? item.runIds[0] : undefined;
    const rootFor = (taskId: string) =>
      item?.runRoots?.[taskId] ?? (taskId.startsWith('sub_') ? onlyRoot : undefined) ?? taskId;
    const root = launch?.task_id;
    const executions = item?.executions?.filter(
      (row) => !row.supplementOf && rootFor(row.taskId) === root,
    );
    // Only the first delivery or cancellation closes this dispatch. Later follow-ups
    // in the same session must not replace its receipt or reopen it for questions.
    const terminal = executions?.find(
      (row) =>
        row.status === 'cancelled' ||
        (row.status === 'done' && row.deliveryVersion && !workAwaitingContinuation(row)),
    );
    const active = item?.activeRun;
    const ownsActive = !!active && rootFor(active.taskId) === root;
    // A late parent receipt must not hide an active Pi child. Native sessions
    // reuse their task ID, so keep the latest turn by finish time, not arrival.
    const execution =
      terminal ??
      executions
        ?.filter((row) => !ownsActive || row.taskId === active.taskId)
        .sort((a, b) => a.at - b.at)
        .at(-1);
    const collecting = terminal
      ? undefined
      : data.pending.findLast(
          (row) =>
            row.taskId === root &&
            (!execution ||
              row.submittedAt === active?.submittedAt ||
              row.submittedAt >= execution.at) &&
            (!row.expectedTurn || !executions?.some((run) => run.resultId === row.expectedTurn)),
        );
    const current = collecting ? undefined : execution;
    const currentId = current?.taskId ?? (ownsActive ? active.taskId : root);
    const result = current ? data.results.find((row) => row.id === current.resultId) : undefined;
    const question =
      !terminal && item && (ownsActive || (!active && item.runIds.at(-1) === root))
        ? item.questions?.find(
            (row) =>
              row.status === 'open' && (!row.resume || workQuestionMatchesRun(item, row.resume)),
          )
        : undefined;
    const blocker =
      !terminal && currentId
        ? data.blockers?.find((row) => row.itemId === member.itemId && row.taskId === currentId)
        : undefined;
    const reason = workReadExcerpt(
      question?.prompt ||
        blocker?.reason ||
        current?.deliveryError ||
        result?.deliveryError ||
        result?.summary,
      200,
    );
    const check = !terminal && ownsActive && item?.stage === 'in_progress' && active.check;
    const attention = question
      ? { kind: 'answer_question' as const, id: question.id, reason }
      : blocker?.inputRequest
        ? executorAttention(blocker.inputRequest)
        : check
          ? { kind: 'check_run' as const, id: currentId, reason: workRunCheckReason(check) }
          : current?.progressOnly
            ? { kind: 'continue_run' as const, id: currentId, reason }
            : blocker || workAwaitingContinuation(current)
              ? { kind: 'inspect_blocker' as const, id: blocker?.id, reason }
              : !terminal && current?.status === 'done'
                ? {
                    kind: 'check_delivery' as const,
                    id:
                      current.deliveryError || result?.deliveryError ? current.resultId : currentId,
                    reason,
                  }
                : undefined;
    const error =
      result && result.status !== 'done'
        ? result.summary
        : launch?.status === 'started'
          ? undefined
          : launch?.error || member.error;
    const status = !item
      ? 'removed'
      : item.stage === 'cancelled' && !launch?.task_id && !member.error
        ? 'cancelled'
        : current
          ? current.status
          : collecting?.offlineNotified
            ? 'unknown'
            : launch?.status === 'started'
              ? 'running'
              : launch && launch.status !== 'not_started'
                ? launch.status
                : member.error
                  ? 'failed'
                  : dispatching
                    ? 'starting'
                    : 'pending';
    return {
      item_id: member.itemId,
      work_url: `beings://work/${member.itemId}`,
      title: item?.title,
      executor: execution
        ? execution.executor
        : launch?.executor || member.executor || item?.executor || undefined,
      status,
      run_id: root,
      current_run_id: currentId,
      check_kind: check ? check.kind : undefined,
      expected_turn_id: collecting?.expectedTurn || (check ? check.turnId : undefined),
      result_id: current?.resultId,
      delivery_version: current?.deliveryVersion,
      progress_only: current?.progressOnly,
      needs_input: current?.needsInput,
      no_output: current?.noOutput,
      attention,
      output: workReadExcerpt(result?.summary, 500),
      error: workReadExcerpt(error, 300),
      question: question && { id: question.id, prompt: workReadExcerpt(question.prompt, 400) },
    };
  });
  const active = runs.some((run) =>
    ['queued', 'starting', 'running', 'unconfirmed'].includes(run.status),
  );
  const attention = runs.some(
    (run) =>
      run.attention ||
      [
        'pending',
        'unconfirmed',
        'unknown',
        'failed',
        'removed',
        'cancelled',
        'interrupted',
        'timeout',
        'budget_exhausted',
      ].includes(run.status),
  );
  return {
    request_id: group.id,
    work_id: itemId,
    work_url: `beings://work/${itemId}`,
    status: active ? 'running' : attention ? 'attention' : 'done',
    attention,
    ...(runs.some((run) => run.status === 'pending') && { next_step: resumeGroupHint }),
    runs,
  };
}
