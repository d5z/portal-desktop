import { inputQuestion } from './input-question';
import local from './blocker-dialog.module.scss';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import * as RadioGroup from '@radix-ui/react-radio-group';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { shouldPromptWorkBlocker, type WorkBlocker } from '../../../shared/work/domain';
import { externalExecutorNames } from '../../../shared/work/executor';
import { useModel } from '../../shared/hooks/use-model';
import { workDraftLink } from '../../shared/lib/navigation';
import { beingTaskActions } from '../../../shared/work/view';
import { Dialog } from '../../shared/components/dialog';
import { WorkInputForm } from '../../shared/components/work-input-form';
import { WorkExecutorMark } from '../sessions/executor-mark';
import { revealRunSettings } from '../tasks/reveal-run-settings';
import { WorkIcon } from '../../shared/icons/work-icon';
import type { WorkModel } from '../models/work';
import type { AppModel } from '../../app/models/app';
import styles from '../../shared/components/permissions.module.scss';

export function WorkBlockerDialog({ app }: { app: AppModel }) {
  const work = useModel(app.work);
  const [requests, setRequests] = useState<WorkBlocker[]>([]);
  const dismissed = useRef(new Set<string>());
  const pending = requests.filter(
    (row) => shouldPromptWorkBlocker(row) && !dismissed.current.has(row.id),
  );
  // An older result can outlive its blocker. Never offer another run's actions over it.
  const pinned = app.view === 'work' && work.resultTurnId;
  const dispatch = app.view === 'work' && !work.blockerItemId && work.dispatchFailure;
  const matchesResult = (row: Pick<WorkBlocker, 'taskId' | 'inputTurnId'>) =>
    row.taskId === work.selectedId && (row.inputTurnId ?? row.taskId) === work.resultTurnId;
  const request = dispatch
    ? pending.find(
        (row) =>
          row.itemId === dispatch.itemId &&
          row.launchId === dispatch.launchId &&
          row.id === dispatch.blockerId,
      )
    : pinned
      ? pending.find(matchesResult)
      : (requests.find((row) => row.itemId && row.itemId === work.blockerItemId) ?? pending[0]);
  const questionId = request?.inputRequest?.id;
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++revision.current;
    try {
      const rows = await app.work.workRequest<WorkBlocker[]>('blockers');
      if (current !== revision.current) return;
      const open = new Set(rows.map((row) => row.id));
      for (const id of dismissed.current) if (!open.has(id)) dismissed.current.delete(id);
      setRequests(rows);
    } catch {
      /* Keep an outstanding decision available during a reconnect. */
    }
  }, [app]);
  useEffect(() => {
    const stop = app.api.onWorkBlockersChanged?.(refresh);
    // A task or goal edit leaves the blocker ID unchanged.
    const stopPlan = questionId
      ? app.api.onWorkChanged?.((endpoint) => {
          if (endpoint === app.work.endpoint) void refresh();
        })
      : undefined;
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      revision.current += 1;
      stop?.();
      stopPlan?.();
      window.removeEventListener('focus', refresh);
    };
  }, [app, questionId, refresh]);
  const issue = work.submissionIssue;
  if (!request && !dispatch && issue && (!pinned || matchesResult(issue))) {
    const close = () => {
      if (work.submissionIssue?.id === issue.id) {
        work.submissionIssue = undefined;
        work.changed();
      }
    };
    return (
      <Decision
        key={issue.id}
        app={app}
        request={{ ...issue, sceneId: '', checkOnly: !issue.retry }}
        submission={issue}
        close={close}
      />
    );
  }
  return request ? (
    <Decision
      key={request.id}
      app={app}
      request={request}
      refresh={refresh}
      close={() => {
        dismissed.current.add(request.id);
        work.blockerItemId = '';
        work.dispatchFailure = undefined;
        work.changed();
      }}
    />
  ) : null;
}

function InputReason({ reason }: { reason: string }) {
  const question = inputQuestion(reason);
  if (!question) {
    return <p className={local.reason}>{reason}</p>;
  }
  return (
    <>
      <p className={local.reason}>{question}</p>
      <details className={local.details}>
        <summary>{t('runDetails')}</summary>
        <p>{reason}</p>
      </details>
    </>
  );
}

function Decision({
  app,
  request,
  refresh,
  close,
  submission,
}: {
  app: AppModel;
  request: WorkBlocker;
  refresh?: () => Promise<void>;
  close: () => void;
  submission?: WorkModel['submissionIssue'];
}) {
  const editSubmission = request.sizeFailure === 'submission';
  const narrowScope = request.sizeFailure === 'model' || request.sizeFailure === 'afterRead';
  const requiresReply = request.needsInput || narrowScope;
  const retryUnavailable =
    !submission &&
    !request.checkOnly &&
    !request.launchId &&
    !request.rule &&
    !!request.taskId &&
    !app.work.canRetryTurn(
      app.work.snapshot?.tasks.find((task) => task.id === request.taskId),
      request.executor,
    );
  const retryBlocked = retryUnavailable || (submission?.canRetry && !submission.canRetry());
  const [choice, choose] = useState<'retry' | 'abandon' | undefined>(
    requiresReply ? 'retry' : undefined,
  );
  const [note, setNote] = useState('');
  const [addingNote, setAddingNote] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const title = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    title.current?.focus({ preventScroll: true });
  }, []);
  async function answer(action: 'retry' | 'abandon' | 'ignore' | 'discuss') {
    if (busy || (action === 'retry' && retryBlocked)) return;
    setBusy(true);
    setError('');
    try {
      if (action === 'discuss') {
        const id = request.itemId || request.taskId;
        const task = id ? workDraftLink(request.title, id) : request.title;
        const draft = beingTaskActions().blocked.draft(task, request.reason, note.trim());
        await app.draftWorkMessage(draft, request.sceneId);
        close();
        return;
      }
      if (submission) {
        if (action === 'retry') await submission.retry?.();
      } else
        await app.work.workRequest('blockers', 'POST', {
          id: request.id,
          action,
          note: note.trim(),
        });
      close();
      if (!submission && app.view === 'work') void app.work.refresh({ changed: true });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  const executor =
    app.work.agents.find((row) => row.id === request.executor)?.name ||
    (
      {
        internal: t('builtInSubagent'),
        ...externalExecutorNames,
        deepseek: 'DeepSeek',
      } as Record<string, string>
    )[request.executor] ||
    request.executor ||
    commonText('executor');
  const input = request.inputRequest;
  if (input) {
    return (
      <Dialog
        open
        busy={busy}
        dismissOnBackdrop={false}
        className={local.replyDialog}
        aria-labelledby="work-input-title"
        onClose={close}
      >
        <header className={local.replyHeader}>
          <WorkExecutorMark executor={request.executor} showName />
          <WorkIcon name="chevron-right" width="13" aria-hidden="true" />
          <h2 id="work-input-title" ref={title} tabIndex={-1} title={request.title}>
            {request.title}
          </h2>
          <button type="button" aria-label={commonText('close')} disabled={busy} onClick={close}>
            <WorkIcon name="close" width="16" />
          </button>
        </header>
        <WorkInputForm
          key={input.id}
          request={input}
          {...(request.itemId && app.work.choiceProps(request.itemId, input.id))}
          drafts={app.work.items.answerDrafts}
          later={close}
          submit={async (answers) => {
            setBusy(true);
            try {
              await app.work.answerInput(input, answers, refresh);
              close();
            } finally {
              setBusy(false);
            }
          }}
        />
      </Dialog>
    );
  }
  return (
    <Dialog
      open
      busy={busy}
      dismissOnBackdrop={false}
      className={styles.dialog}
      aria-labelledby="work-blocker-title"
      onClose={request.itemId && !submission ? close : () => void answer('ignore')}
    >
      <header className={styles.header}>
        <div>
          <h2 id="work-blocker-title" ref={title} tabIndex={-1}>
            {request.title}
          </h2>
          <p>
            {request.progressOnly
              ? t('progressOnly')
              : t(editSubmission ? 'submissionRejected' : 'executorTaskBlocked', { executor })}
          </p>
        </div>
      </header>
      <div className={styles.body}>
        <div className={styles.blockReason}>
          <div>
            <strong>
              {request.progressOnly
                ? t('runDetails')
                : request.sizeFailure === 'afterRead'
                  ? t('afterFileRead')
                  : request.needsInput
                    ? t('requestedDetails')
                    : t('reasonForBlocker')}
            </strong>
            <button
              type="button"
              disabled={busy}
              title={t('addToChatDraftWithBeing')}
              onClick={() => void answer('discuss')}
            >
              {beingTaskActions().blocked.label}
            </button>
          </div>
          {request.needsInput ? <InputReason reason={request.reason} /> : <p>{request.reason}</p>}
        </div>
        {editSubmission ? null : request.checkOnly ? (
          <p>{t('noRunResult')}</p>
        ) : (
          <RadioGroup.Root
            className={styles.decisions}
            aria-labelledby="work-decision-heading"
            orientation="vertical"
            disabled={busy}
            value={choice ?? ''}
            onValueChange={(value) => choose(value as 'retry' | 'abandon')}
          >
            <h3 id="work-decision-heading">{t('howWouldYouLikeToProceed')}</h3>
            <RadioGroup.Item value="retry" disabled={retryBlocked}>
              <span className={styles.decisionMark}>
                <RadioGroup.Indicator />
              </span>
              {request.progressOnly
                ? t('continueOriginalRun')
                : narrowScope
                  ? t('narrowScope')
                  : request.needsInput
                    ? t('provideDetailsAndContinue')
                    : t('retryThisTask')}
            </RadioGroup.Item>
            <RadioGroup.Item value="abandon">
              <span className={styles.decisionMark}>
                <RadioGroup.Indicator />
              </span>
              {submission ? t('discardThisSubmission') : t('abandonThisTask')}
            </RadioGroup.Item>
          </RadioGroup.Root>
        )}
        {(requiresReply || addingNote) && (
          <label className={styles.blockNote}>
            {narrowScope
              ? t('revisedScope')
              : request.needsInput
                ? t('replyToExecutor')
                : commonText('additionalNotes')}
            <textarea
              autoFocus
              placeholder={t(narrowScope ? 'scopeExample' : 'notesForTheExecutorOrBeing')}
              maxLength={2000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              disabled={busy}
            />
          </label>
        )}
        {retryBlocked && !busy && (
          <p role="status">{t(retryUnavailable ? 'retryUnavailable' : 'retryNeedsCheck')}</p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
      </div>
      <footer className={styles.footer}>
        <button className={styles.manage} disabled={busy} onClick={() => void answer('ignore')}>
          {t('ignore')}
        </button>
        {submission && retryBlocked && app.work.runs.statusUnconfirmed && (
          <button
            type="button"
            disabled={busy || app.work.refreshingSession}
            onClick={() => {
              setError('');
              void app.work.refresh({ session: true }).catch((e) => setError(e.message));
            }}
          >
            {t('checkAgain')}
          </button>
        )}
        {request.itemId && !submission && (
          <button disabled={busy} onClick={close}>
            {t('decideLater')}
          </button>
        )}
        {!requiresReply && !editSubmission && !request.checkOnly && !submission && !addingNote && (
          <button disabled={busy} onClick={() => setAddingNote(true)}>
            {t('addNote')}
          </button>
        )}
        {editSubmission ? (
          <button
            className="primary"
            disabled={busy}
            onClick={() => {
              if (request.itemId) {
                app.openWork(request.itemId);
                if (request.rule && app.work.itemId === request.itemId)
                  revealRunSettings(app.work, request.rule);
              }
              close();
            }}
          >
            {t('editSubmission')}
          </button>
        ) : request.checkOnly ? (
          <button
            disabled={busy}
            onClick={() => {
              if (request.itemId || request.taskId) app.openWork(request.itemId || request.taskId);
              else app.navigate('work');
              if (request.itemId && !submission) close();
              else void answer('ignore');
            }}
          >
            {t('viewTask')}
          </button>
        ) : (
          <button
            className="primary"
            disabled={
              !choice ||
              busy ||
              (choice === 'retry' && (retryBlocked || (requiresReply && !note.trim())))
            }
            onClick={() => choice && void answer(choice)}
          >
            {requiresReply && choice === 'retry'
              ? t(narrowScope ? 'narrowScope' : 'provideDetailsAndContinue')
              : t('ok')}
          </button>
        )}
      </footer>
    </Dialog>
  );
}
