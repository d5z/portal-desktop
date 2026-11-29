import type { ReactNode } from 'react';
import { workCatchUpText, workClock, type WorkCatchUp, type WorkEventWords, type WorkProblem } from '../models/work-board';
import { WorkMore } from './work-task-card';
import styles from './work-board.module.scss';

/** 发生了什么（为什么）。下一步点哪里. */
export function WorkProblemNote({ problem, tone = 'error', children }: { problem: WorkProblem; tone?: 'error' | 'sample'; children?: ReactNode }) {
  return <div className={styles.problem} data-tone={tone} role={tone === 'error' ? 'alert' : 'status'}>
    <p><strong>{problem.what}</strong>（{problem.why.replace(/[。.！!\s]+$/, '')}）。{problem.next}</p>
    {children && <span className={styles.problemActions}>{children}</span>}
  </div>;
}

/** One line at the top of the task view that counts the updates the reader has not read. Never a dialog, never one notice per update. */
export function WorkCatchUpBanner({ catchUp, titleOf, wordsOf, onToggle, onDismiss, onRetry, onOpen }: {
  catchUp: WorkCatchUp; titleOf: (workId?: string) => string | undefined;
  /** An update in the reader's words, the same as 动态 says it. */
  wordsOf: (event: WorkCatchUp['events'][number]) => WorkEventWords;
  onToggle: () => void; onDismiss: () => void; onRetry: () => void; onOpen: (workId: string) => void;
}) {
  return <section className={styles.catchUp} aria-label="新动态" data-failed={!!catchUp.problem || undefined}>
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
      {catchUp.events.map(event => {
        const words = wordsOf(event);
        return <li key={event.id}>
          <time dateTime={new Date(event.at).toISOString()}>{workClock(event.at)}</time>
          {event.workId && titleOf(event.workId)
            ? <button type="button" onClick={() => onOpen(event.workId!)}>{titleOf(event.workId)}</button> : <span>没有挂在任务上</span>}
          {words.more ? <div><span>{words.who}：{words.title}</span><WorkMore text={words.more} /></div> : <span>{words.who}：{words.title}</span>}
        </li>;
      })}
    </ol>
  </section>;
}
