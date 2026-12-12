import { useState } from 'react';
import type { WorkQuestion } from '../../../shared/work/domain';
import { WorkIcon } from '../icons/work-icon';
import styles from './work-question.module.scss';

export type QuestionAction = 'answer' | 'defer' | 'reopen';
export function WorkQuestionCard({ question, closed, drafts, showPrompt = true, inline, readOnly, submit }: {
  question: WorkQuestion; closed?: boolean; drafts?: Map<string, string>; showPrompt?: boolean; inline?: boolean; readOnly?: boolean;
  submit: (action: QuestionAction, answer?: string) => Promise<unknown>;
}) {
  const [answer, setAnswer] = useState(() => drafts?.get(question.id) || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const disabled = busy || readOnly;
  const update = (value: string) => {
    setAnswer(value);
    if (value) drafts?.set(question.id, value);
    else drafts?.delete(question.id);
  };
  const save = async (action: QuestionAction) => {
    setBusy(true); setError('');
    try {
      await submit(action, action === 'answer' ? answer.trim() : undefined);
      if (action === 'answer' && drafts?.get(question.id) === answer) drafts?.delete(question.id);
    }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  };
  return <section className={styles.question} aria-label={question.prompt} data-inline={inline || undefined}>
    {showPrompt && <strong>{question.prompt}</strong>}
    {question.resume && !closed && <small>{question.status !== 'answered' ? '阻塞问题 · 答复后通知 Being 继续原执行'
      : question.resume.callback?.delivered ? '已通知 Being'
        : question.resume.callback?.retryAt ? '等待重试通知 Being'
          : question.resume.callback?.error || '等待通知 Being'}</small>}
    {question.status === 'answered' ? <p>已答复 · {question.answer}</p>
      : closed ? <small>任务已结束 · 未答复</small> : question.status === 'deferred' ? <div className={styles.actions}>{!inline && <small>已暂缓</small>}<button type="button" disabled={disabled} onClick={() => void save('reopen')}>继续处理</button></div>
      : <div className={styles.answer}>
        {!!question.options.length && <div className={styles.options} role="group" aria-label="答复选项">{question.options.map(option => <button key={option} type="button" className={styles.option} disabled={disabled}
          aria-pressed={answer === option} onClick={() => update(option)}>
          <span aria-hidden="true">{answer === option && <WorkIcon name="check" width="14" height="14" />}</span>
          {option}
        </button>)}</div>}
        <label><span>你的答复</span><input maxLength={2000} value={answer} disabled={busy} readOnly={readOnly} onChange={e => update(e.target.value)} onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229 && answer.trim() && !disabled) { e.preventDefault(); void save('answer'); }
        }} /></label>
        <div className={styles.actions}><button type="button" className={styles.submitAnswer} disabled={disabled || !answer.trim()} onClick={() => void save('answer')}>提交答复</button><button type="button" disabled={disabled} onClick={() => void save('defer')}>暂缓</button></div>
      </div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
