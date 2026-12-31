import { localized } from '../../../shared/i18n';
import { t } from '../../locales/chat';
import { t as workText } from '../../../shared/locales/work';
import { t as commonText } from '../../shared/locales/common';
import { useContext, useState } from 'react';
import { LocalFileAction, LocalFilePreviewOpen } from '../../shared/components/local-file-link';
import { openWorkQuestion, workTaskProgress } from '../models/work-progress';
import { workStages, type WorkStage } from '../../../shared/work/domain';
import { beingTaskActions } from '../../../shared/work/view';
import type { WorkTaskOverview } from '../../../shared/work/split';
import { WorkQuestionCard, type QuestionAction } from '../../shared/components/work-question';
import { WorkInputForm } from '../../shared/components/work-input-form';
import { Markdown } from '../../shared/components/markdown';
import { WorkArtifactFile } from '../../shared/components/work-artifact-file';
import { Dialog } from '../../shared/components/dialog';
import { IconButton } from '../../shared/components/icon-button';
import { Icon } from '../../shared/icons/icon';
import styles from '../../shared/components/work-plan.module.scss';

const nextAction = localized((): Record<WorkStage, string> => ({
  backlog: t('clarifyRequirements'),
  todo: t('startWork'),
  in_progress: t('viewProgress'),
  review: t('checkDelivery'),
  delivery_failed: beingTaskActions().delivery_failed.label,
  blocked: t('investigateBlocker'),
  done: t('summarizeResults'),
  cancelled: t('viewCancellationReason'),
}));

export function WorkTaskPreview({
  task,
  answerInput,
  answerQuestion,
  delegateChoice,
  workChoiceSent,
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
  answerInput: (requestId: string, answers: string[]) => Promise<void>;
  delegateChoice: (requestId: string) => Promise<void>;
  workChoiceSent?: (id: string) => boolean;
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
  const { inputRequest, result, prerequisiteId } = task;
  const partial = result?.status === 'timeout' && !!result.files.length;
  const showSummary =
    result?.summary && (result.status !== 'timeout' || result.summary !== task.decision);
  const showResult = result && (result.status !== 'timeout' || partial || showSummary);
  const asking = !!openWorkQuestion(task);
  const context = [task.project, task.parent].filter(Boolean).join(' / ');
  const [note, setNote] = useState<string>();
  const noteCollapsed = asking && note === undefined;
  const [pending, setPending] = useState<'send' | 'accept'>();
  const [error, setError] = useState('');
  const sending = !!pending;
  const message = note?.trim() ?? '';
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
    state?.kind === 'check' ||
    state?.kind === 'reviewing' ||
    state?.kind === 'starting' ||
    state?.kind === 'delivery_failed';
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
          <h2 title={task.title}>{task.title}</h2>
          <div className={styles.previewMeta}>
            <span className={styles.state} data-stage={asking ? undefined : task.stage}>
              {isGoal ? workStages[task.stage] : progress.status}
            </span>
            {progress.executor && (
              <span title={commonText('executor') + ' ' + progress.executor}>
                {progress.executor}
              </span>
            )}
            {context && <span title={context}>{context}</span>}
          </div>
        </div>
        <IconButton
          className={styles.previewButton}
          label={isGoal ? t('closeGoalPreview') : t('closeTaskPreview')}
          disabled={sending}
          onClick={close}
        >
          <Icon name="chat-close" width="16" height="16" />
        </IconButton>
      </header>
      <div className={styles.previewBody}>
        {unavailable && <p role="status">{t('cachedTasks')}</p>}
        {task.chatSource && !openSource && (
          <p role="status">{commonText('sourceUnavailableOnDevice')}</p>
        )}
        {state?.kind === 'delivery_failed' && <p role="status">{state.detail}</p>}
        {(state?.kind === 'queued' || (state?.kind === 'check' && !task.decision)) && (
          <p role="status">{state.detail}</p>
        )}
        {task.execution?.check && state?.kind === 'waiting' && (
          <p role="status">{task.execution.check}</p>
        )}
        {task.waitingFor && <p>{task.waitingFor}</p>}
        {inputRequest && (
          <WorkInputForm
            key={inputRequest.id}
            request={inputRequest}
            choose={() => delegateChoice(inputRequest.id)}
            delegated={workChoiceSent?.(inputRequest.id)}
            readOnly={unavailable || task.stage !== 'blocked'}
            submit={(answers) => answerInput(inputRequest.id, answers)}
          />
        )}
        {task.questions?.map((question) => (
          <WorkQuestionCard
            key={question.id}
            question={question}
            choose={() => delegateChoice(question.id)}
            delegated={workChoiceSent?.(question.id)}
            inline={question.status === 'open'}
            readOnly={unavailable}
            closed={task.stage === 'done' || task.stage === 'cancelled'}
            submit={(action, answer) => answerQuestion(question.id, action, answer)}
          />
        ))}
        {!inputRequest && task.decision && (
          <section>
            <h3 className={styles.previewLabel}>{t('decisionNeeded')}</h3>
            <p>{task.decision}</p>
          </section>
        )}
        {(showResult || !!task.criteria?.length) && (
          <section className={styles.previewReview}>
            {result && showResult && (
              <>
                <h3 className={styles.previewLabel}>
                  {partial
                    ? workText('partialFiles')
                    : result.status === 'done' && (task.stage === 'review' || task.stage === 'done')
                      ? t('currentDelivery')
                      : t('latestRunResult')}
                </h3>
                {!!result.files.length && (
                  <ul
                    className={styles.deliveryFiles}
                    aria-label={partial ? workText('partialFiles') : commonText('deliveredFiles')}
                    role="list"
                  >
                    {result.files.map((file) => (
                      <li key={file.source || file.path}>
                        <WorkArtifactFile file={file} historical={partial} />
                      </li>
                    ))}
                  </ul>
                )}
                {showSummary && (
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
              task.stage !== 'delivery_failed' &&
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
        {!noteCollapsed && (
          <div className={styles.followUp}>
            <label htmlFor="work-preview-note">
              {asking
                ? t('notesForBeing')
                : isGoal
                  ? t('addGoalRequirements')
                  : commonText('additionalNotes')}
            </label>
            <textarea
              id="work-preview-note"
              aria-label={t('notesForBeing')}
              autoFocus={asking && note === ''}
              rows={2}
              placeholder={t('tellBeingWhatToDoNext')}
              value={note ?? ''}
              disabled={sending}
              onChange={(event) => setNote(event.target.value)}
            />
          </div>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      <footer className={styles.previewActions} data-question={asking || undefined}>
        {(noteCollapsed || discuss || openSource) && (
          <div className={styles.previewLinks}>
            {noteCollapsed && (
              <IconButton
                className={styles.previewButton}
                label={t('notesForBeing')}
                disabled={sending}
                onClick={() => setNote('')}
              >
                <Icon name="chat-edit" width="16" height="16" />
              </IconButton>
            )}
            {discuss && (
              <IconButton
                className={styles.previewButton}
                label={t('continueDiscussion')}
                disabled={sending}
                onClick={() => discuss(message)}
              >
                <Icon name="lucide-message-circle" width="16" height="16" />
              </IconButton>
            )}
            {openSource && (
              <IconButton
                className={styles.previewButton}
                label={t('viewOriginalMessage')}
                disabled={sending}
                onClick={() =>
                  void openSource().catch((reason) => setError((reason as Error).message))
                }
              >
                <Icon name="chat-history" width="16" height="16" />
              </IconButton>
            )}
          </div>
        )}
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
            {asking && <Icon name="chat-external-link" width="13" height="13" />}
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
