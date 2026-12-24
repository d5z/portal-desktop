import { resumeGroupHint } from './prompts';
import { t } from '../locales/work';
import { workRunGroupLimit } from '../../shared/work/executor';
import { AgentError } from '../agent-bridge/protocol';
import type { WorkItem, WorkRunGroup, WorkRunGroupView } from '../../shared/work/domain';
import type { WorkData } from './items';
import { launchStatus } from './queries/tasks';
import { workDispatchBytes, type WorkState } from './runtime';
import { workReadExcerpt } from './reads';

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

export function pendingGroupRuns(
  ctx: WorkState,
  endpoint: string,
  children: Map<string, WorkItem>,
  group: WorkRunGroup,
  resume: boolean,
) {
  return group.runs.filter((run) => {
    const child = children.get(run.itemId);
    const status = child && launchStatus(ctx, endpoint, child, group.launchId).status;
    return resume
      ? status === 'not_started' && !run.error
      : status !== 'started' && status !== 'starting' && status !== 'queued';
  });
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
  const runs = group.runs.map((member) => {
    const item = data.items.find((row) => row.id === member.itemId);
    const launch = item && receipt(item);
    // Older ledgers with just one internal session have unambiguous ownership.
    const onlyRoot =
      item?.runIds.length === 1 && item.runIds[0].startsWith('sub_') ? item.runIds[0] : undefined;
    const rootFor = (taskId: string) =>
      item?.runRoots?.[taskId] ?? (taskId.startsWith('sub_') ? onlyRoot : undefined) ?? taskId;
    const executions = item?.executions?.filter((row) => rootFor(row.taskId) === launch?.task_id);
    // Pin a delivered or cancelled member. Failed turns can resume in the same session.
    const terminal = executions?.find((row) => row.status === 'done' || row.status === 'cancelled');
    const execution = terminal || executions?.at(-1);
    const question = item?.questions?.find((row) => row.status === 'open');
    const collecting = terminal
      ? undefined
      : data.pending.find(
          (row) => row.taskId === launch?.task_id && (!execution || row.submittedAt > execution.at),
        );
    const activeId = item?.stage === 'in_progress' && item.activeRun?.taskId;
    const resuming =
      !terminal &&
      activeId &&
      activeId !== execution?.taskId &&
      rootFor(activeId) === launch?.task_id;
    const current = collecting || resuming ? undefined : execution;
    const result = current ? data.results.find((row) => row.id === current.resultId) : undefined;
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
      run_id: launch?.task_id,
      result_id: result?.id,
      delivery_version: result?.deliveryVersion,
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
      run.question ||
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
