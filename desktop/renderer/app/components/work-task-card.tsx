import type { ReactNode } from 'react';
import { workAgo, workWhyOnPage, type WorkTaskView } from '../models/work-board';
import { workHomeWords } from '../models/work-home';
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

/** Who a task is with, in the words a row says it in. The reader is who reads the page, so a task of theirs says nothing (SPEC-UX4 6). */
export const workWith = (task: Pick<WorkTaskView, 'owner' | 'item'>) => task.owner === '你' ? ''
  : !task.item.owner || task.item.owner.kind === 'unclaimed' ? task.owner : workHomeWords.with(task.owner);

/**
 * Who the task is with, as words that open the handoff: 「交给阿青」, 「待认领」. A task of the reader's own has none
 * on a row; on the page of the task (`always`) it says 「你负责」, because there the words are the way to hand it on.
 */
export function WorkOwnerButton({ task, always = false, onClick }: { task: Pick<WorkTaskView, 'owner' | 'item'>; always?: boolean; onClick: () => void }) {
  const words = workWith(task) || (always ? '你负责' : '');
  return words ? <button type="button" className={`${styles.link} ${styles.owner}`} aria-haspopup="dialog" aria-label={`负责人：${task.owner}。点开交接`} title="点开交接" onClick={onClick}>{words}</button> : null;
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

/**
 * What follows a line about a failure: a sentence of ours that says what it comes to. On the page of the task (`page`)
 * it goes on to what to do about it, which names buttons that are there and on no row.
 */
export function WorkFailureLine({ words, page = false }: { words: Pick<WorkTaskView, 'plain' | 'next'>; page?: boolean }) {
  return <>{words.plain}{page && words.plain && words.next && `。${words.next}`}</>;
}

/**
 * Why the task is where it is, in one sentence. It is drawn as the reader's own move only when it is theirs. What the
 * executor said is not our wording and is never on the line: the line is a sentence of ours that says what it comes
 * to, and what is folded under 「详细」 is the executor's words, whole, or the client's own account (SPEC-UX4 7).
 *
 * On the page of the task (`page`) the line also says what to do, by the names of the buttons of that page.
 *
 * A start that never got to a run and that is not the reader's to try again, a Being's dispatch, is drawn in a colour
 * of its own (S7d 1): its state word stays what it is, and so does the view it is listed in.
 */
export function WorkWhy({ task, page = false, onOpenDecision, aside }: {
  task: Pick<WorkTaskView, 'why' | 'said' | 'more' | 'plain' | 'next' | 'nextActor' | 'stalled'>;
  page?: boolean;
  /** The line is 「有一条决定等你」 and pressing it shows that decision (SPEC-UX5 1). Only on the page of the task. */
  onOpenDecision?: () => void;
  /** Sits on the reason's line, at its end. The reason's own tag is not wrapped when this is absent (SPEC-UX6 3). */
  aside?: ReactNode;
}) {
  const words = page ? workWhyOnPage(task.why) : task.why;
  const opens = !!onOpenDecision && /^(?:有一条决定等你|有 \d+ 条决定等你)$/.test(words);
  const line = <p className={styles.why} data-yours={task.nextActor === 'you' || undefined} data-stalled={(task.stalled && task.nextActor !== 'you') || undefined}>{opens
    ? <button type="button" className={styles.link} onClick={onOpenDecision}>{words}</button> : words}<WorkFailureLine words={task} page={page} /></p>;
  return <>
    {aside ? <div className={styles.whyRow}>{line}{aside}</div> : line}
    {task.said && <WorkSaid said={task.said} />}
    {task.more && <WorkMore text={task.more} />}
  </>;
}

/**
 * The row of a task in 全部. One line that can be read in full; a second line says why the task is in its state,
 * whatever the state, for every task that is not over.
 *
 * The project is where the task is done, and on the row it is one small word: pressing it lists the tasks of that
 * project (`onProject`).
 */
export function WorkTaskCard({ task, now, fresh, onOpen, onOwner, onClaim, onNote, onReopen, onProject, children }: {
  task: WorkTaskView; now: number;
  /** The task was sent a moment ago: its row is marked for the reader to find. */
  fresh?: boolean;
  onOpen: () => void; onOwner: () => void; onClaim: () => void; onNote: () => void;
  /** Given for a closed task: the reader takes the close back. */
  onReopen?: () => void; onProject?: () => void; children?: ReactNode;
}) {
  return <li className={fresh ? `${styles.card} ${styles.fresh}` : styles.card} data-state={task.state}>
    <div className={styles.cardRow}>
      <button type="button" className={styles.cardMain} onClick={onOpen}>
        <WorkStateMark state={task.state} label={task.label} />
        <span className={styles.cardTitle}>{task.item.title}</span>
      </button>
      {task.project && onProject && <button type="button" className={styles.address} title={task.project.directory}
        aria-label={`在「${task.project.name}」里做。点开看这个项目的任务`} onClick={onProject}>{task.project.name}</button>}
      <WorkOwnerButton task={task} onClick={onOwner} />
      <span className={styles.cardEnd}>
        <span className={styles.cardTime}>{workAgo(task.lastActionAt, now)}</span>
        <span className={styles.quick} role="group" aria-label={`「${task.item.title}」的快捷动作`}>
          <button type="button" onClick={onClaim}>接手</button>
          <button type="button" onClick={onNote}>留言</button>
          <button type="button" onClick={onOpen}>打开</button>
          {onReopen && task.item.closed && <button type="button" onClick={onReopen}>重新打开</button>}
        </span>
      </span>
    </div>
    {task.why && <WorkWhy task={task} />}
    {task.closedBy && <p className={styles.why}>{task.closedBy}</p>}
    {children}
  </li>;
}
