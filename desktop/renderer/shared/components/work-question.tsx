import { t } from '../locales/common';
import { useState } from 'react';
import { canDelegateWorkChoice, type WorkQuestion } from '../../../shared/work/domain';
import { WorkAnswerField } from './work-answer-field';
import styles from './work-question.module.scss';

export type QuestionAction = 'answer' | 'defer' | 'reopen';

export function BeingChoiceButton({
  choose,
  delegated,
  busy,
  setBusy,
  setError,
}: {
  choose: () => Promise<void>;
  delegated: boolean;
  busy: boolean;
  setBusy: (busy: boolean) => void;
  setError: (error: string) => void;
}) {
  const [requested, setRequested] = useState(false);
  if (delegated || requested)
    return (
      <small className={styles.beingChoice} role="status">
        {t('askedBeingToChoose')}
      </small>
    );
  async function ask() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await choose();
      setRequested(true);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <button
      type="button"
      className={styles.beingChoice}
      disabled={busy}
      aria-description={t('askBeingToChooseHint')}
      data-warm-tooltip={t('askBeingToChooseHint')}
      onClick={() => void ask()}
    >
      {t('askBeingToChoose')}
    </button>
  );
}

export function WorkQuestionCard({
  question,
  closed,
  drafts,
  showPrompt = true,
  inline,
  readOnly,
  choose,
  delegated = false,
  submit,
}: {
  question: WorkQuestion;
  closed?: boolean;
  drafts?: Map<string, string>;
  showPrompt?: boolean;
  inline?: boolean;
  readOnly?: boolean;
  choose?: () => Promise<void>;
  delegated?: boolean;
  submit: (action: QuestionAction, answer?: string) => Promise<unknown>;
}) {
  const [answer, setAnswer] = useState(() => drafts?.get(question.id) || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const disabled = busy || readOnly;
  const native = question.resume?.native;
  const canAnswer = native?.optionsOnly ? question.options.includes(answer) : !!answer.trim();
  const update = (value: string) => {
    setAnswer(value);
    if (value) drafts?.set(question.id, value);
    else drafts?.delete(question.id);
  };
  const save = async (action: QuestionAction) => {
    setBusy(true);
    setError('');
    try {
      await submit(action, action === 'answer' ? answer.trim() : undefined);
      if (action === 'answer' && drafts?.get(question.id) === answer) drafts?.delete(question.id);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section
      className={styles.question}
      aria-label={question.prompt}
      data-inline={inline || undefined}
    >
      {showPrompt && <strong>{question.prompt}</strong>}
      {native && !closed && !native.expired && (
        <small>
          {question.status === 'answered' ? t('nativeAnswered') : t('nativeAnswerHint')}
        </small>
      )}
      {question.resume && !native && !closed && (
        <small>
          {question.status !== 'answered'
            ? t('blockedResumeHint')
            : question.resume.resumedTaskId
              ? t('originalRunResumed')
              : question.resume.callback?.delivered
                ? t('beingNotified')
                : question.resume.callback?.retryAt
                  ? t('waitingToNotifyBeingAgain')
                  : question.resume.callback?.error || t('waitingToNotifyBeing')}
        </small>
      )}
      {question.status === 'answered' ? (
        <p>
          {t('answeredHeading')} {question.answer}
        </p>
      ) : closed ? (
        <small>{t('taskEndedUnanswered')}</small>
      ) : native?.expired ? (
        <small role="status">{t('nativeRequestExpired')}</small>
      ) : question.status === 'deferred' ? (
        <div className={styles.actions}>
          {!inline && <small>{t('deferred')}</small>}
          <button type="button" disabled={disabled} onClick={() => void save('reopen')}>
            {t('resume')}
          </button>
        </div>
      ) : (
        <div className={styles.answer}>
          <WorkAnswerField
            options={question.options}
            descriptions={native?.descriptions}
            optionsOnly={native?.optionsOnly}
            label={t('yourAnswer')}
            value={answer}
            onChange={update}
            onEnter={() => void save('answer')}
            busy={busy}
            readOnly={readOnly}
          />
          <div className={styles.actions}>
            {choose && !readOnly && canDelegateWorkChoice(question) && (
              <BeingChoiceButton
                choose={choose}
                delegated={delegated}
                busy={busy}
                setBusy={setBusy}
                setError={setError}
              />
            )}
            <button type="button" disabled={disabled} onClick={() => void save('defer')}>
              {t('defer')}
            </button>
            <button
              type="button"
              className={styles.submitAnswer}
              disabled={disabled || !canAnswer}
              onClick={() => void save('answer')}
            >
              {t('submitAnswer')}
            </button>
          </div>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
