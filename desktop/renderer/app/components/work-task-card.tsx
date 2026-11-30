import type { ReactNode } from 'react';
import { workAgo, type WorkTaskView } from '../models/work-board';
import type { WorkUiState } from '../models/work-view';
import styles from './work-board.module.scss';

/** Each state has its own shape as well as its own word, so it never depends on colour. */
const shapes: Record<WorkUiState, ReactNode> = {
  waiting_you: <circle cx="6" cy="6" r="4.5" fill="currentColor" stroke="none" />,
  doing: <circle cx="6" cy="6" r="4" />,
  queued: <path d="M2.5 6h.01M6 6h.01M9.5 6h.01" />,
  done: <path d="M2.3 6.4 5 9l4.7-5.6" />,
  waiting_check: <path d="M6 1.2 10.8 6 6 10.8 1.2 6Z" fill="currentColor" stroke="none" />,
  waiting_others: <path d="M4 2.5v7M8 2.5v7" />,
  cancelled: <path d="M2.5 6h7" />,
};

/** `label` is the word the task contract gave the state; this only draws it. */
export function WorkStateMark({ state, label }: { state: WorkUiState; label: string }) {
  return <span className={styles.state} data-state={state}>
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{shapes[state]}</svg>
    {label}
  </span>;
}

export function WorkOwnerButton({ owner, onClick }: { owner: string; onClick: () => void }) {
  return <button type="button" className={styles.owner} aria-haspopup="dialog" aria-label={`负责人：${owner}。点开交接`} title="点开交接" onClick={onClick}>
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><circle cx="8" cy="5.4" r="2.6" /><path d="M3 13.5c.6-2.4 2.5-3.6 5-3.6s4.4 1.2 5 3.6" /></svg>
    {owner}
  </button>;
}

/** What an executor said, word for word, folded under 「详细」. It follows a sentence of ours that says what it comes to, or its own first sentence when it says more than that. */
export function WorkSaid({ said }: { said: string }) {
  return <details className={styles.saidMore}><summary>详细</summary><q className={styles.said}>{said}</q></details>;
}

/**
 * What a sentence left out to stay short, folded under 「详细」: the whole path of a directory, or what the client itself
 * saw fail when it could not reach an executor. It is no executor's words, so it has no quotation marks.
 */
export function WorkMore({ text }: { text: string }) {
  return <details className={styles.saidMore}><summary>详细</summary><span className={styles.said}>{text}</span></details>;
}

/** What follows a line about a failure: a sentence of ours, or the first sentence of the executor's as a quotation. */
export function WorkFailureLine({ words }: { words: Pick<WorkTaskView, 'plain' | 'first'> }) {
  return <>{words.plain || (words.first && <q className={styles.said}>{words.first}</q>)}</>;
}

/**
 * Why the task is where it is, in one sentence. It is drawn as the reader's own move only when it is theirs. What the
 * executor said is not our wording: the line shows its first sentence, set apart as a quotation, and the whole of it is
 * folded under 「详细」 when it says more than that. Where there is a sentence of ours that says what it comes to and
 * what to do, the line says that, and what is folded is the executor's words or the client's own account.
 *
 * A start that never got to a run and that is not the reader's to try again, a Being's dispatch, is drawn in a colour
 * of its own (S7d 1): its state word stays what it is, and so does the view it is listed in.
 *
 * `origin` is the goal the task counts for, where the task is listed away from it: it closes the line, after a dot, in
 * the colour of what is beside the point. The line stays one line, and where the task is done stays the word on the row.
 */
export function WorkWhy({ task, origin }: { task: Pick<WorkTaskView, 'why' | 'said' | 'more' | 'plain' | 'first' | 'nextActor' | 'stalled'>; origin?: string }) {
  return <>
    <p className={styles.why} data-yours={task.nextActor === 'you' || undefined} data-stalled={(task.stalled && task.nextActor !== 'you') || undefined}>{task.why}<WorkFailureLine words={task} />
      {origin && <span className={styles.whyGoal}> · {origin}</span>}</p>
    {task.said && <WorkSaid said={task.said} />}
    {task.more && <WorkMore text={task.more} />}
  </>;
}

/**
 * One line that can be read in full; a second line says why the task is in its state, whatever the state, for every task that is not over.
 *
 * The project is where the task is done, and on the row it is one small word: pressing it lists the tasks of that
 * project (`onProject`). Where a task is listed away from what it is kept under, the second line ends with the goal it
 * counts for (`origin`): a task that is not over always has that line, and only such a task is listed away from its goal.
 */
export function WorkTaskCard({ task, now, origin, below, fresh, onOpen, onOwner, onClaim, onNote, onReopen, onProject, children }: {
  task: WorkTaskView; now: number; origin?: string;
  /** The row is listed under the row of a goal or of the task above it. */
  below?: boolean;
  /** The task was sent a moment ago: its row is marked for the reader to find. */
  fresh?: boolean;
  onOpen: () => void; onOwner: () => void; onClaim: () => void; onNote: () => void;
  /** Given for a closed task: the reader takes the close back. */
  onReopen?: () => void; onProject?: () => void; children?: ReactNode;
}) {
  return <li className={[styles.card, below && styles.below, fresh && styles.fresh].filter(Boolean).join(' ')} data-state={task.state}>
    <div className={styles.cardRow}>
      <button type="button" className={styles.cardMain} onClick={onOpen}>
        <WorkStateMark state={task.state} label={task.label} />
        <span className={styles.cardTitle}>{task.item.title}</span>
      </button>
      {task.project && onProject && <button type="button" className={styles.address} title={task.project.directory}
        aria-label={`在「${task.project.name}」里做。点开看这个项目的任务`} onClick={onProject}>{task.project.name}</button>}
      <WorkOwnerButton owner={task.owner} onClick={onOwner} />
      <span className={styles.cardEnd}>
        <span className={styles.cardTime}>最后动作 {workAgo(task.lastActionAt, now)}</span>
        <span className={styles.quick} role="group" aria-label={`「${task.item.title}」的快捷动作`}>
          <button type="button" onClick={onClaim}>接手</button>
          <button type="button" onClick={onNote}>留言</button>
          <button type="button" onClick={onOpen}>打开</button>
          {onReopen && task.item.closed && <button type="button" onClick={onReopen}>重新打开</button>}
        </span>
      </span>
    </div>
    {task.why && <WorkWhy task={task} origin={origin} />}
    {task.closedBy && <p className={styles.why}>{task.closedBy}</p>}
    {children}
  </li>;
}
