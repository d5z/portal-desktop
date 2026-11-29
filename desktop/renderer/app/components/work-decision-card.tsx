import { useState } from 'react';
import { workClock, workStartButton, type WorkTold } from '../models/work-board';
import { workDecisionWithdrawn, type WorkDecision, type WorkDecisionOption } from '../models/work-view';
import styles from './work-board.module.scss';

const letter = (index: number) => String.fromCharCode(65 + index);

/**
 * A decision is a first-class object: the question, each option with what follows from it, and a
 * recommendation. Every option is the button that chooses it, with one sentence beside it that says what pressing it
 * does. Once decided it folds into one line that says whether the Being has been told, and when, and still says how to
 * change it.
 *
 * The three answers to a question about a dispatch are named as they are; the options of any other decision are lettered.
 */
export function WorkDecisionCard({ decision, busy, told, startedWith = workStartButton(false), initialMode = 'view', initialDefer, onDecide, onDefer }: {
  decision: WorkDecision; busy: boolean; initialMode?: 'view' | 'defer' | 'change';
  /** The button the person started the task with, by its name on the page, when that is what withdrew this decision. Unless told, the one a task that never ran has. */
  startedWith?: string;
  /** Whether the Being was told of the answer. Absent while the answer has no update to read it from. */
  told?: WorkTold;
  initialDefer?: { reason: string; reviewAt: string };
  onDecide: (choice: string) => void; onDefer: (reason: string, reviewAt: number) => void;
}) {
  const [mode, setMode] = useState(initialMode);
  const [reason, setReason] = useState(initialDefer?.reason || '');
  const [reviewAt, setReviewAt] = useState(initialDefer?.reviewAt || '');
  const chosen = decision.options.findIndex(option => option.id === decision.choice);
  const titleId = `work-decision-${decision.id}`;
  const name = (option: WorkDecisionOption, index: number) => decision.threshold ? option.label : `${letter(index)}. ${option.label}`;

  // Nobody answered, and it is no longer a question: its task was put back, or the person started the task themselves. There is nothing left to choose.
  if (decision.status === 'withdrawn') return <div className={styles.decisionLine}>
    <div className={styles.decisionSaid}>
      <p><strong>已作废</strong>：{decision.question}</p>
      <p className={styles.meta}>{decision.withdrawnBy === 'started' ? workDecisionWithdrawn.started(startedWith) : workDecisionWithdrawn.putback}</p>
    </div>
  </div>;
  // The question on one line and what came of it on the next, here and above, so a long question never pushes the answer to the end of a
  // line and breaks it in the middle of a name.
  if (decision.status === 'decided' && mode !== 'change') return <div className={styles.decisionLine}>
    <div className={styles.decisionSaid}>
      <p><strong>已定</strong>：{decision.question}</p>
      <p>→ <strong>{chosen < 0 ? '选项已不在' : name(decision.options[chosen], chosen)}</strong>
        <span className={styles.meta}> · {decision.decidedBy}{decision.decidedAt ? ` · ${workClock(decision.decidedAt)}` : ''}</span>
        {told && <span className={styles.told} role="status"> · {told.at ? `已告诉 Being · ${workClock(told.at)}`
          : told.error ? `还没有告诉到 Being：${told.error.replace(/[。.！!\s]+$/, '')}。${told.retrying ? '过一会儿会自动再试。' : ''}` : '正在告诉 Being…'}</span>}</p>
    </div>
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
        {mode === 'defer' ? <strong>{name(option, index)}</strong>
          : <button type="button" className={styles.primary} disabled={busy} onClick={() => { setMode('view'); onDecide(option.id); }}>{name(option, index)}</button>}
        <span>{option.consequence}</span>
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
      {decision.status === 'decided'
        ? <button type="button" disabled={busy} onClick={() => setMode('view')}>不改了</button>
        : <><button type="button" disabled={busy} onClick={() => setMode('defer')}>先不决定</button>
          <span>现在不选。要写一句为什么、定一个再看的时间；到那之前这件事停在这里，不会接着做。</span></>}
    </div>}
  </article>;
}
