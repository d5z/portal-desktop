import { useState } from 'react';
import { workClock } from '../models/work-board';
import type { WorkDecision } from '../models/work-view';
import styles from './work-board.module.scss';

const letter = (index: number) => String.fromCharCode(65 + index);

/**
 * A decision is a first-class object: the question, each option with what follows from it, and a
 * recommendation. Once decided it folds into one line that still says how to change it.
 */
export function WorkDecisionCard({ decision, busy, initialMode = 'view', initialDefer, onDecide, onDefer }: {
  decision: WorkDecision; busy: boolean; initialMode?: 'view' | 'defer' | 'change';
  initialDefer?: { reason: string; reviewAt: string };
  onDecide: (choice: string) => void; onDefer: (reason: string, reviewAt: number) => void;
}) {
  const [mode, setMode] = useState(initialMode);
  const [reason, setReason] = useState(initialDefer?.reason || '');
  const [reviewAt, setReviewAt] = useState(initialDefer?.reviewAt || '');
  const chosen = decision.options.findIndex(option => option.id === decision.choice);
  const titleId = `work-decision-${decision.id}`;

  // Its task was put back before anyone answered. There is nothing left to choose.
  if (decision.status === 'withdrawn') return <div className={styles.decisionLine}>
    <p><strong>已作废</strong>：{decision.question}<span className={styles.meta}> · 任务被放回，这个问题跟着撤回了</span></p>
  </div>;
  if (decision.status === 'decided' && mode !== 'change') return <div className={styles.decisionLine}>
    <p><strong>已定</strong>：{decision.question} → {chosen < 0 ? '选项已不在' : `${letter(chosen)}. ${decision.options[chosen].label}`}
      <span className={styles.meta}> · {decision.decidedBy}{decision.decidedAt ? ` · ${workClock(decision.decidedAt)}` : ''}</span></p>
    <button type="button" onClick={() => setMode('change')}>怎么改主意</button>
  </div>;
  if (decision.status === 'deferred' && mode === 'view') return <div className={styles.decisionLine}>
    <p><strong>先不决定</strong>：{decision.question}
      <span className={styles.meta}> · {decision.deferReason}{decision.reviewAt ? ` · ${workClock(decision.reviewAt)} 再看` : ''}</span></p>
    <button type="button" onClick={() => setMode('change')}>现在决定</button>
  </div>;

  return <article className={styles.decision} aria-labelledby={titleId}>
    <h4 id={titleId}>{decision.question}</h4>
    {decision.status === 'decided' && <p className={styles.hint}>重新选一个就行。之前选的「{chosen < 0 ? '已不在的选项' : decision.options[chosen].label}」会留在动态里。</p>}
    <ol className={styles.options}>
      {decision.options.map((option, index) => <li key={option.id} data-chosen={option.id === decision.choice || undefined}>
        <strong>{letter(index)}. {option.label}</strong><span>{option.consequence}</span>
      </li>)}
    </ol>
    {decision.recommendation && <p className={styles.recommendation}><span aria-hidden="true">↳ </span>建议：{decision.recommendation}</p>}
    {decision.rule && <p className={styles.hint}>以后同类的事：{decision.rule}</p>}
    {mode === 'defer' ? <form className={styles.deferForm} onSubmit={event => {
      event.preventDefault();
      if (reason.trim() && reviewAt && !busy) onDefer(reason.trim(), Date.parse(reviewAt));
    }}>
      <label>为什么先不决定（必填）
        <input autoFocus value={reason} maxLength={200} disabled={busy} onChange={event => setReason(event.target.value)} />
      </label>
      <label>什么时候再看（必填）
        <input type="datetime-local" value={reviewAt} disabled={busy} onChange={event => setReviewAt(event.target.value)} />
      </label>
      <div className={styles.panelActions}>
        <button type="button" disabled={busy} onClick={() => setMode('view')}>返回选项</button>
        <button type="submit" className={styles.primary} disabled={busy || !reason.trim() || !reviewAt}>先放着</button>
      </div>
    </form> : <div className={styles.decisionActions}>
      {decision.options.map((option, index) => <button key={option.id} type="button" className={styles.primary} disabled={busy}
        aria-label={`选 ${letter(index)}：${option.label}`} onClick={() => { setMode('view'); onDecide(option.id); }}>选 {letter(index)}</button>)}
      {decision.status === 'decided'
        ? <button type="button" disabled={busy} onClick={() => setMode('view')}>不改了</button>
        : <button type="button" disabled={busy} onClick={() => setMode('defer')}>先不决定</button>}
    </div>}
  </article>;
}
