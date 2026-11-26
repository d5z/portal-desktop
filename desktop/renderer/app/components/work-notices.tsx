import type { ReactNode } from 'react';
import { workActorLabel, workCatchUpText, workClock, type WorkCatchUp, type WorkProblem } from '../models/work-board';
import styles from './work-board.module.scss';

/** 发生了什么（为什么）。下一步点哪里. */
export function WorkProblemNote({ problem, tone = 'error', children }: { problem: WorkProblem; tone?: 'error' | 'sample'; children?: ReactNode }) {
  return <div className={styles.problem} data-tone={tone} role={tone === 'error' ? 'alert' : 'status'}>
    <p><strong>{problem.what}</strong>（{problem.why.replace(/[。.！!\s]+$/, '')}）。{problem.next}</p>
    {children && <span className={styles.problemActions}>{children}</span>}
  </div>;
}

/** One line at the top of the task view after the reader comes back. Never a dialog, never one notice per update. */
export function WorkCatchUpBanner({ catchUp, titleOf, onToggle, onDismiss, onRetry, onOpen }: {
  catchUp: WorkCatchUp; titleOf: (workId?: string) => string | undefined;
  onToggle: () => void; onDismiss: () => void; onRetry: () => void; onOpen: (workId: string) => void;
}) {
  return <section className={styles.catchUp} aria-label="你不在期间的动态" data-failed={!!catchUp.problem || undefined}>
    <div className={styles.catchUpLine} role="status">
      <button type="button" className={styles.catchUpToggle} aria-expanded={catchUp.open} aria-controls="work-catch-up-list"
        disabled={!catchUp.events.length} onClick={onToggle}>
        <span className={styles.catchUpMark} aria-hidden="true">{catchUp.open ? '▾' : '▸'}</span>{workCatchUpText(catchUp)}
      </button>
      {catchUp.problem && <span className={styles.catchUpWhy}>（{catchUp.problem.why.replace(/[。.！!\s]+$/, '')}）。{catchUp.problem.next}</span>}
      {catchUp.problem && <button type="button" onClick={onRetry}>再试一次</button>}
      <button type="button" onClick={onDismiss}>知道了</button>
    </div>
    <ol id="work-catch-up-list" className={styles.catchUpList} hidden={!catchUp.open}>
      {catchUp.events.map(event => <li key={event.id}>
        <time dateTime={new Date(event.at).toISOString()}>{workClock(event.at)}</time>
        {event.workId && titleOf(event.workId)
          ? <button type="button" onClick={() => onOpen(event.workId!)}>{titleOf(event.workId)}</button> : <span>没有挂在任务上</span>}
        <span>{workActorLabel(event.actor)}：{event.title}</span>
      </li>)}
    </ol>
  </section>;
}
