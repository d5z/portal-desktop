import { t } from '../../locales/work';
import { PartialFiles } from '../components/partial-files';
import { localized, localeTag } from '../../../shared/i18n';
import { useEffect, useState, type ReactNode } from 'react';
import { WorkExecutorMark } from '../sessions/executor-mark';
import type { SceneTask } from '../../../shared/subagent/tasks';
import {
  workDirectoryKey,
  workAcceptedDelivery,
  workAwaitingContinuation,
  workLatestDelivery,
  workStages,
  workRunCheckLabel,
  type WorkExecutionVersion,
  type WorkStage,
  type WorkItem,
  type WorkRunGroupView,
} from '../../../shared/work/domain';
import { WorkIcon } from '../../shared/icons/work-icon';
import { markdownText } from '../../shared/components/markdown';
import { workSessionStages, workStatus } from '../../../shared/work/view';
import type { WorkModel } from '../models/work';
import { WorkRunStatusIcon } from './stage-mark';
import detail from '../components/item-details.module.scss';
import styles from '../work.module.scss';

export type TaskExecutionSession = {
  id: string;
  task?: SceneTask;
  result?: WorkExecutionVersion;
  directory?: string;
};

export const taskDateTime = (value: number) =>
  new Date(value).toLocaleString(localeTag, {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

const runTime = localized(
  () =>
    new Intl.DateTimeFormat(localeTag, {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }),
);

export function WorkTaskExecution({
  visibleResultId,
  sessions,
  activeId,
  stage,
  notice,
  reviewNotice,
  openDispatch,
  work,
  showPreview,
  syncError,
  attentionReason,
  children,
}: {
  sessions: TaskExecutionSession[];
  activeId?: string;
  stage: WorkStage;
  notice?: string;
  reviewNotice?: string;
  openDispatch?: () => void;
  work: WorkModel;
  visibleResultId?: string;
  showPreview: boolean;
  syncError: string;
  attentionReason?: string;
  children?: ReactNode;
}) {
  const primary = sessions.find((session) => session.id === activeId) || sessions[0];
  const status = primary?.task?.status || primary?.result?.status;
  const error = primary?.task?.error;
  const preview = error === attentionReason ? '' : error;
  const summary =
    status === 'timeout' && attentionReason
      ? ''
      : preview ||
        (showPreview && primary?.task?.resultPreview
          ? markdownText(primary.task.resultPreview).trim().slice(0, 240)
          : '');
  const delivered =
    visibleResultId && primary?.result?.resultId === visibleResultId && status === 'done';
  const awaitingContinuation = status === 'done' && workAwaitingContinuation(primary?.result);
  const state =
    status && !awaitingContinuation && workSessionStages[status] !== stage
      ? workStatus[status]
      : primary && !status
        ? t('sessionAwaitingSync')
        : '';
  if ((!primary || delivered) && !notice && !reviewNotice && !syncError && !children) return null;

  return (
    <section className={styles.itemPlan} aria-label={t('progress')} data-task-content="progress">
      <header>
        <h3 className={styles.detailSectionTitle}>{t('progress')}</h3>
        {!delivered && state && (
          <span className={detail.executionStatus}>
            {status && <WorkRunStatusIcon status={status} />}
            {state}
          </span>
        )}
        {!delivered && primary?.task && (
          <button
            type="button"
            className={detail.textAction}
            onClick={() => work.select(primary.id)}
          >
            <WorkIcon name="open" width="14" height="14" />
            {status === 'timeout' && stage === 'blocked' ? t('continueOriginalRun') : t('viewRun')}
          </button>
        )}
      </header>
      {!delivered && summary && <p className={detail.executionPreview}>{summary}</p>}
      {status === 'timeout' && <PartialFiles files={primary?.result?.files} />}
      {notice && (
        <div className={detail.dispatchReceipt}>
          <span role="status">{notice}</span>
          {openDispatch && (
            <button type="button" className={detail.textAction} onClick={openDispatch}>
              {t('viewAssignmentConversation')}
            </button>
          )}
        </div>
      )}
      {reviewNotice && (
        <p className={detail.executionPreview} role="status">
          {reviewNotice}
        </p>
      )}
      {syncError && (
        <p className={styles.itemError} role="alert">
          {syncError}
        </p>
      )}
      {children}
    </section>
  );
}

export function WorkTaskExecutionDetails({
  sessions,
  activeId,
  work,
  copyDirectory,
  taskFolder,
}: {
  sessions: TaskExecutionSession[];
  activeId?: string;
  work: WorkModel;
  copyDirectory: (directory: string) => void;
  taskFolder?: string;
}) {
  if (!sessions.length) return null;
  const primary = sessions.find((session) => session.id === activeId) || sessions[0];
  const others = sessions.filter((session) => session.id !== primary.id);

  const renderSession = (session: TaskExecutionSession) => {
    const { id, task, result, directory } = session;
    const executor =
      task?.runtimeExecutor ||
      task?.executor ||
      result?.executor ||
      (task ? 'internal' : undefined);
    const name =
      executor === 'internal'
        ? t('builtInSubagent')
        : work.agents.find((agent) => agent.id === executor)?.name || executor;
    const status = task?.status || result?.status;
    const at = task ? new Date(task.endedAt ?? task.createdAt) : result && new Date(result.at);
    const title = task?.brief?.split('\n', 1)[0] || name;
    return (
      <div className={detail.executionSession} key={id}>
        <div className={detail.executionSessionHead}>
          {status && <WorkRunStatusIcon status={status} />}
          <div>
            {title && <strong title={title}>{title}</strong>}
            <small>
              {status ? workStatus[status] : t('sessionAwaitingSync')}
              {name && name !== title && <> · {name}</>}
              {at && (
                <>
                  {' '}
                  · <time dateTime={at.toISOString()}>{runTime().format(at)}</time>
                </>
              )}
            </small>
          </div>
          {task && (
            <button type="button" className={detail.textAction} onClick={() => work.select(id)}>
              <WorkIcon name="open" width="14" height="14" />
              {t('viewSession')}
            </button>
          )}
        </div>
        {task?.error && <p className={detail.executionPreview}>{task.error}</p>}
        {directory &&
          (!taskFolder || workDirectoryKey(directory) !== workDirectoryKey(taskFolder)) && (
            <details className={detail.sessionDirectory}>
              <summary className={styles.detailDisclosure}>
                <WorkIcon name="folder" width="14" height="14" />
                <span>{t('sessionWorkingFolder')}</span>
                <WorkIcon name="chevron-right" width="14" height="14" />
              </summary>
              <div>
                <span>{directory}</span>
                <button
                  type="button"
                  className={detail.textAction}
                  onClick={() => copyDirectory(directory)}
                >
                  {t('copyFolder')}
                </button>
              </div>
            </details>
          )}
      </div>
    );
  };

  return (
    <section className={detail.executionSessions}>
      <h4>{t('runSessions')}</h4>
      {renderSession(primary)}
      {!!others.length && (
        <details className={styles.executionHistory} {...work.disclosure('runs')}>
          <summary className={styles.detailDisclosure}>
            <WorkIcon name="time" width="14" height="14" />
            <span>
              {t('otherSessions')} <small>{others.length}</small>
            </span>
            <WorkIcon name="chevron-right" width="14" height="14" />
          </summary>
          {others.map((session) => renderSession(session))}
        </details>
      )}
    </section>
  );
}

const groupRunStatus = localized((): Record<string, string> => ({
  ...workStatus,
  unknown: t('verifyRunStatus'),
  pending: t('readyToResumeDispatch'),
  starting: t('dispatching'),
  unconfirmed: t('awaitingDispatchConfirmation'),
  removed: t('removed'),
}));

type GroupMember = WorkRunGroupView['runs'][number];

function groupMemberStatus(run: GroupMember, child?: WorkItem) {
  if (run.question || run.attention?.kind === 'answer_executor') return t('awaitingReply');
  if (run.attention?.kind === 'check_run') return workRunCheckLabel(run.check_kind);
  if (run.progress_only) return t('parallelAwaitingContinuation');
  if (run.needs_input) return t('requestedDetails');
  if (run.no_output) return t('noFinalOutput');
  if (
    run.attention?.kind === 'check_delivery' &&
    child?.stage === 'delivery_failed' &&
    run.result_id === child.executions?.at(-1)?.resultId
  )
    return workStages.delivery_failed;
  if (run.status === 'done' && !run.delivery_version) return t('verifyRunStatus');
  if (run.delivery_version && run.result_id) {
    const version = t('deliverySuffix', { delivery_version: run.delivery_version });
    if (workAcceptedDelivery(child)?.resultId === run.result_id) return t('accepted') + version;
    if (child?.stage === 'review' && workLatestDelivery(child)?.resultId === run.result_id)
      return t('inReview') + version;
    return t('deliveredVersion', { deliveryVersion: run.delivery_version });
  }
  return groupRunStatus()[run.status] || run.status;
}

export function WorkGroupMember({
  run,
  work,
}: {
  run: GroupMember;
  work: Pick<WorkModel, 'snapshot' | 'select'>;
}) {
  const child = work.snapshot?.items?.find((row) => row.id === run.item_id);
  return (
    <div className={styles.resultRow}>
      <button
        type="button"
        disabled={run.status === 'removed'}
        onClick={() => {
          if (
            !run.run_id ||
            run.question ||
            run.attention?.kind === 'answer_executor' ||
            run.attention?.kind === 'check_delivery'
          )
            return work.select(run.item_id);
          const turn =
            run.result_id ||
            run.expected_turn_id ||
            (run.current_run_id !== run.run_id ? run.current_run_id : undefined);
          work.select(run.run_id, turn);
        }}
      >
        <span className={styles.executorTitle}>
          {run.executor && <WorkExecutorMark executor={run.executor} />}
          {run.title || t('removedSubtask')}
        </span>
      </button>
      <span title={run.attention?.reason || run.error || run.question?.prompt}>
        {groupMemberStatus(run, child)}
      </span>
    </div>
  );
}

export function WorkGroupRuns({ work, item }: { work: WorkModel; item: WorkItem }) {
  const groups = item.runGroups || [];
  const [selected, setSelected] = useState('');
  const [resuming, setResuming] = useState(false);
  const groupId = groups.find((group) => group.id === selected)?.id || groups.at(-1)?.id;
  const snapshot = work.snapshot;
  const [state, setState] = useState<{
    groupId?: string;
    result?: WorkRunGroupView;
    error?: string;
  }>();
  useEffect(() => {
    let current = true;
    if (groupId)
      void work.workRequest<WorkRunGroupView>(`items/${item.id}/run-groups/${groupId}`).then(
        (result) => {
          if (current) setState({ groupId, result });
        },
        (error: Error) => {
          if (current) setState({ groupId, error: error.message });
        },
      );
    return () => {
      current = false;
    };
  }, [work, item.id, groupId, snapshot]);
  const view = state?.groupId === groupId ? state?.result : undefined;
  const error = state?.groupId === groupId ? state?.error : undefined;
  return (
    <section className={styles.itemPlan} aria-label={t('parallelWork')}>
      <header>
        <h3 className={styles.detailSectionTitle}>{t('parallelWork')}</h3>
        {view && (
          <span>
            {view.attention
              ? view.status === 'running'
                ? t('parallelRunningAttention')
                : t('tasksNeedAttention')
              : view.status === 'done'
                ? t('allRunsCompleted')
                : t('running')}
          </span>
        )}
        {view?.runs.some((run) => run.status === 'pending') && (
          <button
            type="button"
            disabled={resuming}
            onClick={async () => {
              setResuming(true);
              try {
                const group = groups.find((row) => row.id === groupId)!;
                await work.workRequest(`items/${item.id}/run-groups/${group.id}`, 'POST', {
                  scene_id: group.sceneId,
                });
                await work.refresh({ changed: true });
              } catch (failure) {
                setState({ groupId, result: view, error: (failure as Error).message });
              } finally {
                setResuming(false);
              }
            }}
          >
            {t('resumeUndispatchedTasks')}
          </button>
        )}
        {groups.length > 1 && (
          <select
            aria-label={t('parallelDispatchHistory')}
            value={groupId}
            onChange={(event) => setSelected(event.target.value)}
          >
            {groups
              .slice()
              .reverse()
              .map((group) => (
                <option key={group.id}>{group.id}</option>
              ))}
          </select>
        )}
      </header>
      {error ? (
        <p className={styles.itemError} role="alert">
          {error}
        </p>
      ) : !view ? (
        <p className={styles.hint} role="status">
          {t('loadingSubtaskRuns')}
        </p>
      ) : (
        view.runs.map((run) => <WorkGroupMember key={run.item_id} work={work} run={run} />)
      )}
    </section>
  );
}
