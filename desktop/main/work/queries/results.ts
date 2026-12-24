import {
  workAwaitingContinuation,
  workReviewExecution,
  workReviewing,
  type WorkItem,
  type WorkResult,
  type WorkResultPage,
} from '../../../shared/work/domain';
import { compareWorkResults } from '../../../shared/work/view';

export function resultPage(
  results: WorkResult[],
  before?: string | null,
  items?: WorkItem[],
): WorkResultPage {
  const ordered = [...results].sort(compareWorkResults);
  const offset = before ? ordered.findIndex((row) => row.id === before) + 1 : 0;
  const page = ordered.slice(offset, offset + 50);
  const entries = items
    ? page.map((result) => resultWithPortalCallback(result, items, results))
    : page;
  return {
    entries,
    next: offset + entries.length < ordered.length ? entries.at(-1)!.id : '',
    unread: results.filter((row) => !row.read).length,
  };
}

export function resultWithPortalCallback(
  result: WorkResult,
  items: WorkItem[],
  results: WorkResult[],
): WorkResult {
  const owner = items.find((item) => item.id === result.workItemId);
  return { ...result, portalCallback: portalCallbackState(result, owner, results) };
}

export function portalCallbackState(
  result: WorkResult,
  owner: WorkItem | undefined,
  results: WorkResult[],
): WorkResult['portalCallback'] {
  const workflow = owner?.workflow;
  const handoff = owner?.handoff;
  const latest = owner?.executions?.at(-1);
  const combined =
    workflow &&
    (result.taskId === workflow.workerTaskId || result.taskId === workflow.reviewTaskId) &&
    result.id === results.find((row) => row.taskId === result.taskId)?.id;
  const beingReview =
    owner &&
    !workAwaitingContinuation(result) &&
    handoff?.executor === 'being' &&
    result.status !== 'cancelled' &&
    (handoff.callback?.resultId === result.id ||
      (['review', 'blocked'].includes(owner.stage) &&
        latest?.resultId === result.id &&
        (!latest.supplementOf || workReviewing(owner))));
  const receipt = combined
    ? workflow.callback
    : beingReview && handoff.callback?.resultId === result.id
      ? handoff.callback
      : undefined;
  const waitingReview =
    combined &&
    !receipt &&
    result.taskId === workflow.workerTaskId &&
    result.status === 'done' &&
    !workAwaitingContinuation(result) &&
    !workflow.reviewError &&
    !results.some((row) => row.taskId === workflow.reviewTaskId);
  const { error, retryAt } = receipt ?? result.delivery ?? {};
  let portalCallback: WorkResult['portalCallback'];
  if (receipt ? receipt.delivered : result.delivered) portalCallback = 'sent';
  else if ((receipt ?? result.delivery)?.unconfirmed) portalCallback = 'unconfirmed';
  else if (error) portalCallback = retryAt ? 'retrying' : 'failed';
  else if (waitingReview) portalCallback = 'waiting_review';
  else if (combined || beingReview) portalCallback = 'pending';
  else if (result.status === 'cancelled' || result.deferCallback) portalCallback = 'suppressed';
  else
    portalCallback =
      result.executor === 'internal' ? result.internalCallback || 'unconfirmed' : 'pending';
  return portalCallback;
}

export function latestItemResult(results: WorkResult[], itemId: string) {
  let latest: WorkResult | undefined;
  for (const result of results) {
    if (result.workItemId === itemId && (!latest || compareWorkResults(result, latest) < 0))
      latest = result;
  }
  return latest;
}

export function reviewDelivery(item: WorkItem, results: WorkResult[]) {
  const execution = workReviewExecution(item);
  return execution
    ? results.find((result) => result.workItemId === item.id && result.id === execution.resultId)
    : workAwaitingContinuation(item.executions?.at(-1))
      ? undefined
      : latestItemResult(results, item.id);
}
