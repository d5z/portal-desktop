import { t } from '../../locales/work';
import { workAcceptedDelivery, type WorkItem } from '../../../shared/work/domain';
import { workSessionStages, workStatus } from '../../../shared/work/view';
import type { WorkModel } from '../models/work';
import { WorkIcon } from '../../shared/icons/work-icon';
import { IconButton } from '../../shared/components/icon-button';
import { WorkExecutorMark } from '../sessions/executor-mark';
import { WorkStageMark } from './stage-mark';
import type { TaskExecutionSession } from './task-execution';
import styles from '../work.module.scss';

export function WorkTaskCheckpoints({
  work,
  item,
  runs,
  pendingReview,
}: {
  work: WorkModel;
  item: WorkItem;
  runs: TaskExecutionSession[];
  pendingReview: boolean;
}) {
  const workflow = item.workflow;
  if (!workflow) return null;
  const checkpoints = [
    { kind: 'worker', id: workflow.workerTaskId, label: t('run') },
    { kind: 'review', id: workflow.reviewTaskId, label: t('automaticReview') },
  ].map((step) => {
    const execution = item.executions?.findLast((run) => run.taskId === step.id);
    const task = runs.find((run) => run.id === step.id || run.task?.id === step.id)?.task;
    return {
      ...step,
      status: execution?.status || task?.status,
      executor: execution?.executor || task?.executor,
      canOpen: !!task,
      resultId: execution?.resultId,
    };
  });
  const workerStatus = checkpoints[0].status;
  const reviewStatus = checkpoints[1].status;
  const workerFailed =
    !!workerStatus && !['queued', 'running', 'unknown', 'done'].includes(workerStatus);
  const showCallback = !!(
    workerFailed ||
    workflow.callback ||
    workflow.reviewError ||
    (reviewStatus && !['queued', 'running', 'unknown'].includes(reviewStatus))
  );
  return (
    <details
      className={styles.executionHistory}
      key={workflow.workerTaskId}
      {...work.disclosure('checkpoints:' + workflow.workerTaskId)}
    >
      <summary className={styles.detailDisclosure}>
        <WorkIcon name="run" width="14" height="14" />
        <span>{t('runCheckpoints')}</span>
        <WorkIcon name="chevron-right" width="14" height="14" />
      </summary>
      <ol className={styles.runCheckpoints} role="list" aria-label={t('runCheckpoints')}>
        {checkpoints.map(({ kind, id, label, executor, status, canOpen, resultId }) => (
          <li
            key={kind}
            aria-current={
              !showCallback && kind === (workerStatus === 'done' ? 'review' : 'worker')
                ? 'step'
                : undefined
            }
          >
            <WorkStageMark
              stage={
                kind === 'review' && workerFailed
                  ? 'cancelled'
                  : kind === 'review' && workflow.reviewError
                    ? 'blocked'
                    : status
                      ? workSessionStages[status]
                      : 'todo'
              }
            />
            <div>
              <strong>{label}</strong>
              <small>{executor && <WorkExecutorMark executor={executor} showName />}</small>
            </div>
            <span>
              {kind === 'review' && workerFailed
                ? t('skipped')
                : kind === 'review' && workflow.reviewError
                  ? t('dispatchFailed')
                  : status || id
                    ? workStatus[status ?? 'unknown']
                    : t('waitingForDispatch')}
            </span>
            {canOpen && id && (
              <IconButton
                label={t('viewLabelHistory', { label })}
                onClick={() => work.select(id, resultId)}
              >
                <WorkIcon name="chevron-right" width="14" height="14" />
              </IconButton>
            )}
          </li>
        ))}
        <li aria-current={showCallback && !workflow.callback?.delivered ? 'step' : undefined}>
          <WorkStageMark
            stage={
              workflow.callback?.delivered
                ? 'done'
                : workflow.callback?.retryAt
                  ? 'in_progress'
                  : workflow.callback?.error
                    ? 'blocked'
                    : 'todo'
            }
          />
          <div>
            <strong>{t('portalReceipt')}</strong>
          </div>
          <span>
            {workflow.callback?.delivered
              ? t('receiptDelivered')
              : workflow.callback?.unconfirmed
                ? t('receiptUnconfirmed')
                : workflow.callback?.retryAt
                  ? t('retrying')
                  : workflow.callback?.error
                    ? t('deliveryFailed')
                    : t('waitingToSend')}
          </span>
        </li>
        {pendingReview || workAcceptedDelivery(item) ? (
          <li aria-current={pendingReview && workflow.callback?.delivered ? 'step' : undefined}>
            <WorkStageMark stage={item.stage} />
            <div>
              <strong>{t('reviewResults')}</strong>
            </div>
            <span>{pendingReview ? t('awaitingReview') : t('accepted')}</span>
          </li>
        ) : null}
      </ol>
    </details>
  );
}
