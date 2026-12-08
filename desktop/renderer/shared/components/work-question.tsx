import { useState } from 'react';
import type { WorkQuestion } from '../../../shared/work';
import styles from './work-question.module.scss';

export type QuestionAction = 'answer' | 'defer' | 'reopen';
export function WorkQuestionCard({ question, closed, submit }: {
  question: WorkQuestion; closed?: boolean; submit: (action: QuestionAction, answer?: string) => Promise<unknown>;
}) {
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async (action: QuestionAction) => {
    setBusy(true); setError('');
    try { await submit(action, action === 'answer' ? answer.trim() : undefined); }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  };
  return <section className={styles.question} aria-label={question.prompt}>
    <strong>{question.prompt}</strong>
    {question.status === 'answered' ? <p>已答复 · {question.answer}</p>
      : closed ? <small>任务已结束 · 未答复</small> : question.status === 'deferred' ? <div><small>已暂缓</small><button type="button" disabled={busy} onClick={() => void save('reopen')}>继续处理</button></div>
      : <div className={styles.answer}>
        {!!question.options.length && <div>{question.options.map(option => <button key={option} type="button" disabled={busy}
          aria-pressed={answer === option} onClick={() => setAnswer(option)}>{option}</button>)}</div>}
        <label><span>你的答复</span><input maxLength={2000} value={answer} disabled={busy} onChange={e => setAnswer(e.target.value)} onKeyDown={e => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229 && answer.trim() && !busy) { e.preventDefault(); void save('answer'); }
        }} /></label>
        <div><button type="button" className={styles.submitAnswer} disabled={busy || !answer.trim()} onClick={() => void save('answer')}>提交答复</button><button type="button" disabled={busy} onClick={() => void save('defer')}>暂缓</button></div>
      </div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
