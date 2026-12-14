import { t } from '../../locales/common';
import { Icon } from '../../icons/icon';
import styles from '../work-plan.module.scss';
import { useState } from 'react';
import type { Plan } from '../../lib/work-plan-message';

type Answer = { value: string; custom: boolean };

export function PlanQuestions({
  questions,
  answers,
  setAnswers,
  answered,
  scopeOpen,
  setScopeOpen,
  onFinish,
}: {
  questions: Plan['questions'];
  answers: Answer[];
  setAnswers: (answers: Answer[]) => void;
  answered: number;
  scopeOpen: boolean;
  setScopeOpen: (value: boolean) => void;
  onFinish: () => void;
}) {
  const [tab, setTab] = useState(0);
  const question = questions[tab];
  const answerQuestion = (value: string, custom: boolean) =>
    setAnswers(answers.map((answer, i) => (i === tab ? { value, custom } : answer)));
  if (!question) return null;
  return (
    <section className={styles.questionnaire} aria-label={t('scope')}>
      <button
        type="button"
        className={styles.disclosure}
        aria-expanded={scopeOpen}
        onClick={() => setScopeOpen(!scopeOpen)}
      >
        <strong>{t('scope')}</strong>
        <small>
          {t('answered')} {answered}/{questions.length}
        </small>
        <Icon
          name="chat-chevron-right"
          width="14"
          height="14"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
        />
      </button>
      {scopeOpen ? (
        <>
          <nav aria-label={t('chooseQuestion')}>
            {questions.map((q, i) => (
              <button
                key={i}
                type="button"
                title={q.question}
                aria-pressed={i === tab}
                onClick={() => setTab(i)}
              >
                Q{i + 1}
                {answers[i].value.trim() && (
                  <Icon
                    name="chat-check"
                    width="11"
                    height="11"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                  />
                )}
              </button>
            ))}
          </nav>
          <div key={tab} className={styles.questionBody}>
            <h4 aria-live="polite">{question.question}</h4>
            {question.detail && <p>{question.detail}</p>}
            <div className={styles.options}>
              {question.options.map((option, i) => (
                <button
                  type="button"
                  key={i}
                  aria-pressed={!answers[tab].custom && answers[tab].value === option}
                  onClick={() => answerQuestion(option, false)}
                >
                  <span className={styles.choiceMark} aria-hidden="true">
                    {!answers[tab].custom && answers[tab].value === option && (
                      <Icon
                        name="chat-check"
                        width="12"
                        height="12"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="1.6"
                      />
                    )}
                  </span>
                  {option}
                </button>
              ))}
              <label data-custom={answers[tab].custom && !!answers[tab].value.trim()}>
                <Icon
                  name="chat-edit"
                  width="14"
                  height="14"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                />
                <input
                  aria-label={t('customAnswer')}
                  placeholder={t('orEnterYourOwn')}
                  value={answers[tab].custom ? answers[tab].value : ''}
                  onChange={(e) => answerQuestion(e.target.value, true)}
                />
              </label>
            </div>
          </div>
          <div className={styles.questionNext}>
            <button
              type="button"
              disabled={!answers[tab].value.trim()}
              onClick={() => {
                if (tab < questions.length - 1) {
                  setTab(tab + 1);
                  return;
                }
                setScopeOpen(false);
                onFinish();
              }}
            >
              {tab < questions.length - 1
                ? t('nextQ', { number: tab + 2 })
                : t('finishChoosingScope')}
              <Icon
                name="chat-chevron-right"
                width="14"
                height="14"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
              />
            </button>
          </div>
        </>
      ) : (
        answered > 0 && (
          <ul className={styles.answerList}>
            {answers.map(
              (answer, i) =>
                answer.value.trim() && (
                  <li key={i}>
                    <button
                      type="button"
                      title={questions[i].question}
                      onClick={() => {
                        setTab(i);
                        setScopeOpen(true);
                      }}
                    >
                      <small>Q{i + 1}</small>
                      {answer.value}
                    </button>
                  </li>
                ),
            )}
          </ul>
        )
      )}
    </section>
  );
}
