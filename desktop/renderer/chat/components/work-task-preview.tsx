import { WorkRunPolicyDetails } from '../../shared/components/work-run-policy-details';
import { localized } from '../../../shared/i18n';
import { t } from '../../locales/chat';
import { t as commonText } from '../../shared/locales/common';
import { useContext, useState } from 'react';
import { LocalFileAction, LocalFilePreviewOpen } from '../../shared/components/local-file-link';
import { workTaskProgress } from '../models/work-progress';
import { workStages, type WorkStage } from '../../../shared/work/domain';
import { beingTaskActions } from '../../../shared/work/view';
import { agvExecutor } from '../../../shared/work/executor';
import type { WorkTaskOverview } from '../../../shared/work/split';
import { WorkQuestionCard, type QuestionAction } from '../../shared/components/work-question';
import { Markdown } from '../../shared/components/markdown';
import { WorkArtifactFile } from '../../shared/components/work-artifact-file';
import { Dialog } from '../../shared/components/dialog';
import { TaskFileReview } from '../../shared/components/task-file-review';
import { Icon } from '../../shared/icons/icon';
import styles from '../../shared/components/work-plan.module.scss';

const nextAction = localized((): Record<WorkStage, string> => ({
  backlog: t('clarifyRequirements'),
  todo: t('startWork'),
  in_progress: t('viewProgress'),
  review: t('checkDelivery'),
  blocked: t('investigateBlocker'),
  done: t('summarizeResults'),
  cancelled: t('viewCancellationReason'),
}));

export function WorkTaskPreview({
  task,
  answerQuestion,
  acceptDelivery,
  close,
  openWork,
  send,
  openDelivery,
  discuss,
  openSource,
  unavailable,
}: {
  openDelivery?: (id: string) => void;
  discuss?: (note: string) => void;
  openSource?: () => Promise<void>;
  unavailable?: boolean;
  answerQuestion: (id: string, action: QuestionAction, answer?: string) => Promise<void>;
  acceptDelivery: (resultId: string) => Promise<void>;
  task: WorkTaskOverview;
  close: () => void;
  openWork: (id: string) => void;
  send: (message: string, admitted: (ok: boolean) => void) => void;
}) {
  // Native modals make the sibling preview drawer inert. Retain the task while
  // the file is open, then restore its dialog and any unsent review notes.
  const previewOpen = useContext(LocalFilePreviewOpen);
  const isGoal = task.id.startsWith('goal_');
  const { result, prerequisiteId } = task;
  const [note, setNote] = useState('');
  const [pending, setPending] = useState<'send' | 'accept'>();
  const [error, setError] = useState('');
  const sending = !!pending;
  const message = note.trim();
  const progress = workTaskProgress(task);
  const { state } = progress;
  const blocked = state?.kind === 'blocked';
  const action = isGoal
    ? t('viewGoalProgress')
    : blocked
      ? nextAction().blocked
      : nextAction()[task.stage];
  const review = state?.kind === 'review' && result?.status === 'done';
  const inspect =
    state?.kind === 'check' || state?.kind === 'reviewing' || state?.kind === 'starting';
  const canAskBeing =
    isGoal ||
    blocked ||
    (!state &&
      progress.signal !== 'unknown' &&
      progress.signal !== 'running' &&
      !progress.runStatus);
  const outdated = review && task.deliveryPlanVersion !== task.currentPlanVersion;
  const submit = () => {
    setPending('send');
    setError('');
    const reason = blocked && progress.detail;
    const request = message || action;
    send(reason ? `${request}\n\n${reason.replace(/^/gm, '> ')}` : request, (ok) => {
      setPending(undefined);
      if (ok) close();
      else setError(t('sendFailedYourNotesWereKept'));
    });
  };
  const accept = async (resultId: string) => {
    setPending('accept');
    setError('');
    try {
      await acceptDelivery(resultId);
      close();
    } catch (reason) {
      setError((reason as Error).message);
    } finally {
      setPending(undefined);
    }
  };
  return (
    <Dialog
      open={!previewOpen}
      busy={sending}
      onClose={close}
      className={styles.preview}
      aria-label={isGoal ? t('goalPreview') : t('taskPreview')}
    >
      <header className={styles.previewHeader}>
        <div className={styles.previewIdentity}>
          <span className={styles.state} data-stage={task.stage}>
            {isGoal ? workStages[task.stage] : progress.status}
          </span>
          <h2>{task.title}</h2>
          {(task.project || task.parent || task.executor) && (
            <div className={styles.previewMeta}>
              {(task.project || task.parent) && (
                <span>{[task.project, task.parent].filter(Boolean).join(' / ')}</span>
              )}
              {task.executor && (
                <span>
                  {commonText('executor')}{' '}
                  {{
                    internal: t('builtInSubagent'),
                    codex: 'Codex',
                    deepseek: 'DeepSeek Harness',
                    [agvExecutor.id]: agvExecutor.name,
                  }[task.executor] || task.executor}
                </span>
              )}
            </div>
          )}
        </div>
        <button
          className={styles.previewButton}
          type="button"
          aria-label={isGoal ? t('closeGoalPreview') : t('closeTaskPreview')}
          disabled={sending}
          onClick={close}
        >
          <Icon name="chat-close" width="16" height="16" />
        </button>
      </header>
      <div className={styles.previewBody}>
        {unavailable && <p role="status">{t('cachedTasks')}</p>}
        {(state?.kind === 'queued' || (state?.kind === 'check' && !task.decision)) && (
          <p role="status">{state.detail}</p>
        )}
        {task.execution?.runPolicy && <WorkRunPolicyDetails policy={task.execution.runPolicy} />}
        {task.waitingFor && <p>{task.waitingFor}</p>}
        {task.questions?.map((question) => (
          <WorkQuestionCard
            key={question.id}
            question={question}
            closed={unavailable || task.stage === 'done' || task.stage === 'cancelled'}
            submit={(action, answer) => answerQuestion(question.id, action, answer)}
          />
        ))}
        {task.decision && (
          <section>
            <h3 className={styles.previewLabel}>{t('decisionNeeded')}</h3>
            <p>{task.decision}</p>
          </section>
        )}
        {(result || !!task.criteria?.length) && (
          <section className={styles.previewReview}>
            {result && (
              <>
                <h3 className={styles.previewLabel}>
                  {result.status === 'done' && (task.stage === 'review' || task.stage === 'done')
                    ? t('currentDelivery')
                    : t('latestRunResult')}
                </h3>
                {!!result.files.length && (
                  <ul
                    className={styles.deliveryFiles}
                    aria-label={commonText('deliveredFiles')}
                    role="list"
                  >
                    {result.files.map((file) => (
                      <li key={file.source || file.path}>
                        <WorkArtifactFile file={file} />
                      </li>
                    ))}
                  </ul>
                )}
                {result.summary && (
                  // Only the delivery manifest pairs originals with their snapshots.
                  <LocalFileAction.Provider value={undefined}>
                    {result.files.length ? (
                      <details className={styles.previewDetails}>
                        <summary>{t('runDetails')}</summary>
                        <Markdown className={styles.previewMarkdown} content={result.summary} />
                      </details>
                    ) : (
                      <Markdown className={styles.previewMarkdown} content={result.summary} />
                    )}
                  </LocalFileAction.Provider>
                )}
              </>
            )}
            {!!task.criteria?.length && (
              <details className={styles.previewDetails}>
                <summary>{t('acceptanceCriteria')}</summary>
                <ul>
                  {task.criteria.map((criterion, i) => (
                    <li key={i}>{criterion}</li>
                  ))}
                </ul>
              </details>
            )}
            {task.stage === 'review' && !!task.unresolvedChecks && (
              <p className={styles.previewHint}>
                {task.unresolvedChecks} {t('returnedOrUnverifiedReviewInWork')}
              </p>
            )}
            {task.upstreamChanged && <p className={styles.previewHint}>{t('upstreamChanged')}</p>}
            {outdated && <p className={styles.previewHint}>{t('deliveryChanged')}</p>}
            {!review &&
              !inspect &&
              task.stage !== 'blocked' &&
              openDelivery &&
              result?.status === 'done' && (
                <button
                  className={styles.previewButton}
                  type="button"
                  onClick={() => openDelivery(result.id)}
                >
                  {t('openDeliveryAndReview')}
                </button>
              )}
          </section>
        )}
        {task.description && (
          <details className={styles.previewDetails}>
            <summary>{isGoal ? t('goalDescription') : commonText('taskDescription')}</summary>
            <p>{task.description}</p>
          </details>
        )}
        {!unavailable && task.execution?.waitingApproval && task.execution.taskId && (
          <TaskFileReview
            key={task.execution.taskId}
            task={{ id: task.execution.taskId, waitingApproval: true }}
            placement="composer"
          />
        )}
        <div className={styles.followUp}>
          <div className={styles.previewLinks}>
            <label htmlFor="work-preview-note">
              {isGoal ? t('addGoalRequirements') : commonText('additionalNotes')}
            </label>
            {discuss && (
              <button
                className={styles.previewButton}
                type="button"
                disabled={sending}
                onClick={() => discuss(message)}
              >
                {t('continueDiscussion')}
              </button>
            )}
            {openSource && (
              <button
                className={styles.previewButton}
                type="button"
                disabled={sending}
                onClick={() =>
                  void openSource().catch((reason) => setError((reason as Error).message))
                }
              >
                {t('viewOriginalMessage')}
              </button>
            )}
          </div>
          <textarea
            id="work-preview-note"
            aria-label={t('notesForBeing')}
            rows={2}
            placeholder={t('tellBeingWhatToDoNext')}
            value={note}
            disabled={sending}
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      <footer className={styles.previewActions}>
        {review && openDelivery && !outdated ? (
          <button
            className={
              task.upstreamChanged && !message
                ? `${styles.previewButton} ${styles.previewPrimary}`
                : styles.previewButton
            }
            type="button"
            disabled={sending}
            onClick={() => openDelivery(result.id)}
          >
            {t('openDeliveryAndReview')}
          </button>
        ) : (
          <button
            className={
              inspect && !message
                ? `${styles.previewButton} ${styles.previewPrimary}`
                : styles.previewButton
            }
            type="button"
            disabled={sending}
            onClick={() => openWork(task.id)}
          >
            {inspect
              ? progress.action
              : outdated
                ? t('reviewAgainstCurrentRequirements')
                : t('openInWork')}
          </button>
        )}
        {!message && (blocked || state?.kind === 'waiting') && prerequisiteId && (
          <button
            className={`${styles.previewButton} ${styles.previewPrimary}`}
            type="button"
            disabled={sending}
            onClick={() => openWork(prerequisiteId)}
          >
            {t('viewPrerequisite')}
          </button>
        )}
        {!message && review && !outdated && !task.upstreamChanged && (
          <button
            className={`${styles.previewButton} ${styles.previewPrimary}`}
            type="button"
            disabled={sending || unavailable || !!task.unresolvedChecks}
            onClick={() => void accept(result.id)}
          >
            {pending === 'accept' ? t('accepting') : t('accept')}
          </button>
        )}
        {(message || canAskBeing) && (
          <button
            className={
              prerequisiteId && !message
                ? styles.previewButton
                : `${styles.previewButton} ${styles.previewPrimary}`
            }
            type="button"
            disabled={sending || unavailable}
            onClick={submit}
          >
            {pending === 'send'
              ? t('sendingMessage')
              : message
                ? t('sendToBeing')
                : blocked
                  ? beingTaskActions().blocked.label
                  : action}
          </button>
        )}
      </footer>
    </Dialog>
  );
}
