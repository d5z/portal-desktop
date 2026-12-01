import { useState } from 'react';
import { Icon } from '../../shared/icons/icon';
import { workClock, workRecommended, workStartButton, workToldText, type WorkTold } from '../models/work-board';
import { workDecisionWithdrawn, type WorkDecision, type WorkDecisionOption } from '../models/work-view';
import styles from './work-board.module.scss';

const letter = (index: number) => String.fromCharCode(65 + index);

/**
 * A decision is a first-class object: the question, each option with what follows from it, and a
 * recommendation. Every option is the button that chooses it, with one sentence beside it that says what pressing it
 * does. Once decided it folds into one line that says whether the Being has been told, and when, and still says how to
 * change it.
 *
 * What is recommended and what was chosen do not look alike (SPEC-UX4 2). While nothing is chosen every option is an
 * outlined button, and the one that is recommended carries a small 「建议」 after its name, with why after what follows
 * from it. Only the option that was chosen is filled, with a tick before its name.
 *
 * The three answers to a question about a dispatch are named as they are; the options of any other decision are lettered.
 */
export function WorkDecisionCard({ decision, busy, told, toldName, anchor, startedWith = workStartButton(false), initialMode = 'view', initialDefer, onDecide, onDefer }: {
  decision: WorkDecision; busy: boolean; initialMode?: 'view' | 'defer' | 'change';
  /** The button the person started the task with, by its name on the page, when that is what withdrew this decision. Unless told, the one a task that never ran has. */
  startedWith?: string;
  /** Whether the Being was told of the answer. Absent while the answer has no update to read it from. */
  told?: WorkTold;
  /** The Being's name, when the one responsible for the task is a Being. Absent, the line says Being (SPEC-UX5 2). */
  toldName?: string;
  /** Set on the one open card the page lands on. Its first option takes focus (SPEC-UX5 1). */
  anchor?: string;
  initialDefer?: { reason: string; reviewAt: string };
  onDecide: (choice: string) => void; onDefer: (reason: string, reviewAt: number) => void;
}) {
  const [mode, setMode] = useState(initialMode);
  const [reason, setReason] = useState(initialDefer?.reason || '');
  const [reviewAt, setReviewAt] = useState(initialDefer?.reviewAt || '');
  const chosen = decision.options.findIndex(option => option.id === decision.choice);
  const titleId = `work-decision-${decision.id}`;
  const name = (option: WorkDecisionOption, index: number) => decision.threshold ? option.label : `${letter(index)}. ${option.label}`;
  const advice = workRecommended(decision);
  const tick = <Icon name="chat-check" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" />;

  // Nobody answered, and it is no longer a question: its task was put back, or the person started the task themselves. There is nothing left to choose.
  if (decision.status === 'withdrawn') return <div className={styles.decisionLine} data-screen="decision">
    <div className={styles.decisionSaid}>
      <p><strong>已作废</strong>：{decision.question}</p>
      <p className={styles.meta}>{decision.withdrawnBy === 'started' ? workDecisionWithdrawn.started(startedWith) : workDecisionWithdrawn.putback}</p>
    </div>
  </div>;
  // The question on one line and what came of it on the next, here and above, so a long question never pushes the answer to the end of a
  // line and breaks it in the middle of a name.
  if (decision.status === 'decided' && mode !== 'change') return <div className={styles.decisionLine} data-screen="decision">
    <div className={styles.decisionSaid}>
      <p><strong>已定</strong>：{decision.question}</p>
      <p className={styles.decisionAnswer}>
        {/* What was chosen is the one filled thing on the card. Pressing it is the way to change it, like the words at the far end. */}
        {chosen < 0 ? <strong>选项已不在</strong>
          : <button type="button" className={`${styles.primary} ${styles.chosen}`} data-chosen aria-label={`已选：${name(decision.options[chosen], chosen)}。点开改主意`}
            onClick={() => setMode('change')}>{tick}{name(decision.options[chosen], chosen)}</button>}
        <span className={styles.meta}>{decision.decidedBy}{decision.decidedAt ? ` · ${workClock(decision.decidedAt)}` : ''}</span>
        {/* The same 「 · 」 the other fact lines use, so the clock does not run into 「已告诉」. */}
        {told && <>{' · '}<span className={styles.told} role="status">{workToldText(told, toldName)}</span></>}</p>
    </div>
    <button type="button" className={styles.link} onClick={() => setMode('change')}>怎么改主意</button>
  </div>;
  if (decision.status === 'deferred' && mode === 'view') return <div className={styles.decisionLine} data-screen="decision">
    <p><strong>先不决定</strong>：{decision.question}
      <span className={styles.meta}> · {decision.deferReason}{decision.reviewAt ? ` · ${workClock(decision.reviewAt)} 再看` : ''}</span></p>
    <button type="button" onClick={() => setMode('change')}>现在决定</button>
  </div>;

  return <article className={styles.decision} aria-labelledby={titleId} data-screen="decision" id={anchor}>
    <h4 id={titleId}>{decision.question}</h4>
    {decision.status === 'decided' && <p className={styles.hint}>重新选一个就行。之前选的「{chosen < 0 ? '已不在的选项' : decision.options[chosen].label}」会留在动态里。</p>}
    <ol className={styles.options}>
      {decision.options.map((option, index) => {
        const picked = decision.status === 'decided' && option.id === decision.choice, advised = advice.id === option.id;
        const badge = advised && <span className={styles.recommended} data-recommended>建议</span>;
        return <li key={option.id}>
          {mode === 'defer' ? <strong>{name(option, index)}{badge}</strong>
            : <button type="button" className={picked ? `${styles.primary} ${styles.chosen}` : undefined} data-chosen={picked || undefined} disabled={busy}
              onClick={() => { setMode('view'); onDecide(option.id); }}>{picked && tick}{name(option, index)}{badge}</button>}
          <span>{option.consequence}{advised && advice.reason && <span className={styles.recommendedWhy}> 建议的理由：{advice.reason}</span>}</span>
        </li>;
      })}
    </ol>
    {/* A recommendation that names none of the options is said as it was written, in the same quiet words. */}
    {!advice.id && advice.reason && <p className={styles.recommendedWhy}>建议：{advice.reason}</p>}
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
        ? <button type="button" className={styles.link} disabled={busy} onClick={() => setMode('view')}>不改了</button>
        : <><button type="button" className={styles.link} disabled={busy} onClick={() => setMode('defer')}>先不决定</button>
          <span>现在不选。要写一句为什么、定一个再看的时间；到那之前这件事停在这里，不会接着做。</span></>}
    </div>}
  </article>;
}
