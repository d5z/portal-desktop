import { useId, useState } from 'react';
import { canDelegateWorkChoice, type WorkInputRequest } from '../../../shared/work/domain';
import { WorkAnswerField, answerLimit } from './work-answer-field';
import { BeingChoiceButton } from './work-question';
import { t } from '../locales/common';
import card from './work-question.module.scss';
import styles from './work-input-form.module.scss';

export function WorkInputForm({
  request,
  submit,
  readOnly,
  choose,
  delegated = false,
  later,
  drafts,
}: {
  request: WorkInputRequest;
  submit: (answers: string[]) => Promise<unknown>;
  readOnly?: boolean;
  choose?: () => Promise<void>;
  delegated?: boolean;
  later?: () => void;
  drafts?: Map<string, string>;
}) {
  const prefix = useId();
  const draftKey = (index: number) => request.id + ':' + index;
  const [localAnswers, setLocalAnswers] = useState<string[]>([]);
  // The task detail may already be mounted behind the same question in a dialog.
  const answers = request.questions.map(
    (_, index) => (drafts ? drafts.get(draftKey(index)) : localAnswers[index]) ?? '',
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const disabled = busy || readOnly;
  const tooLong = answers.some((answer) => answer.length > answerLimit);
  const complete = answers.length > 0 && !tooLong && answers.every((answer) => answer.trim());

  function update(index: number, value: string) {
    setLocalAnswers(answers.map((answer, i) => (i === index ? value : answer)));
    if (value) drafts?.set(draftKey(index), value);
    else drafts?.delete(draftKey(index));
    setError('');
  }

  async function send() {
    if (disabled || !complete) return;
    setBusy(true);
    setError('');
    try {
      await submit(answers.map((answer) => answer.trim()));
      answers.forEach((answer, index) => {
        const key = draftKey(index);
        if (drafts?.get(key) === answer) drafts.delete(key);
      });
    } catch (failure) {
      setError((failure as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className={`${card.question} ${styles.form}`} data-inline>
      {request.questions.map(({ prompt, options, descriptions, multiSelect }, index) => {
        const id = prefix + '-' + index;
        return (
          <section key={draftKey(index)} className={card.answer} aria-labelledby={id}>
            <div className={styles.heading}>
              <strong id={id}>{prompt}</strong>
              {multiSelect && options.length > 0 && <small>{t('chooseMultiple')}</small>}
            </div>
            <WorkAnswerField
              options={options}
              descriptions={descriptions}
              multiSelect={multiSelect}
              label={
                answers.length === 1
                  ? t('replyToExecutor')
                  : t('replyToExecutorForQuestion', { number: index + 1 })
              }
              value={answers[index]}
              onChange={(value) => update(index, value)}
              busy={busy}
              readOnly={readOnly}
            />
          </section>
        );
      })}
      {(tooLong || error) && <p role="alert">{error || t('answerTooLong')}</p>}
      <div className={card.actions}>
        {choose && !readOnly && canDelegateWorkChoice(request) && (
          <BeingChoiceButton
            choose={choose}
            delegated={delegated}
            busy={busy}
            setBusy={setBusy}
            setError={setError}
          />
        )}
        {later && (
          <button type="button" disabled={busy} onClick={later}>
            {t('decideLater')}
          </button>
        )}
        <button
          type="button"
          className={card.submitAnswer}
          disabled={disabled || !complete}
          onClick={() => void send()}
        >
          {t('answerAndContinue')}
        </button>
      </div>
    </div>
  );
}
