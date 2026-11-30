import { useState, type ReactNode } from 'react';
import { workAgo, type WorkGoalRow, type WorkHome, type WorkHomeRow, type WorkTaskView } from '../models/work-board';
import { workFirstSentence } from '../models/work-view';
import styles from './work-board.module.scss';

/**
 * Draws the row of one task. `place` is the block the row is in. A task is in one block of the home, but for a task
 * that waits for the reader while a task below it is under way: it is in 等你, and in 在进行 as the row those are under.
 */
export type WorkCardOf = (task: WorkTaskView, place: 'waiting' | 'flight' | 'done' | 'all', show?: {
  /** Say the goal the task counts for, at the end of the line that says why it is where it is. */
  origin?: boolean;
  /** Leave the project off the row: the rows around it are under its name already. */
  plain?: boolean;
  below?: boolean; more?: ReactNode;
}) => ReactNode;

const Fold = ({ open }: { open: boolean }) => <svg className={styles.foldMark} data-open={open || undefined} width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
  <path d="M4 2.2 8.6 6 4 9.8Z" />
</svg>;

/**
 * The home under the box: 等你, 在进行, 最近做完. There is one kind of row, a thing to be done. A goal is such a thing
 * with more things under it: its row is in the same list as the row of a single task, as tall and in the same frame,
 * and opens in place. Nothing here is a place to go to.
 */
export function WorkHomeBlocks({ home, now, card, fresh, initial, onProject, onGoal, onAdd }: {
  home: WorkHome; now: number; card: WorkCardOf;
  /** The task that was sent a moment ago. Under a goal that is folded, the row of the goal is marked for it. */
  fresh?: string;
  initial?: { expanded?: string[]; done?: boolean };
  onProject: (id: string) => void;
  /** Open the page of a goal. Absent where there is none to open. */
  onGoal?: (id: string) => void;
  /** Start a task under a goal: the box that sends a task takes it from here. */
  onAdd?: (goalId: string) => void;
}) {
  const [expanded, setExpanded] = useState<readonly string[]>(initial?.expanded || []);
  const toggle = (id: string) => setExpanded(expanded.includes(id) ? expanded.filter(row => row !== id) : [...expanded, id]);

  // The row of a goal is the same thing in 在进行 and in 最近做完: one button that opens it in place, onto the tasks it
  // lists and, after them, what can be done with the goal. What differs is its second line and what its time is of.
  const goal = (row: WorkGoalRow, place: 'flight' | 'done') => {
    const open = expanded.includes(row.goal.id), over = place === 'done';
    // Under way, the second line is what the goal is for, and then what the reader finds when it is opened: how many of
    // its tasks are in 等你 instead, or, with nothing left under it, what there is to do about the goal itself.
    // Done, it is what came of the goal.
    const first = over ? row.goal.conclusion && workFirstSentence(row.goal.conclusion) : row.goal.outcome;
    const second = over ? '' : row.waiting ? `${row.waiting} 件等你（在上面）` : row.tasks.length ? ''
      : row.under ? '下面的事都结束了，写个结论就能标记完成' : '还没有任务，点开加第一件';
    // What opens are the tasks that do not wait for the reader: the ones that do are in 等你, and the row says how many.
    // Where the tasks are done, when that is more than one place: a short list for each.
    const places = [...new Set(row.tasks.map(task => task.project?.id || ''))];
    return [
      <li key={row.goal.id} className={!open && row.tasks.some(task => task.item.id === fresh) ? `${styles.group} ${styles.fresh}` : styles.group}>
        <button type="button" className={styles.groupMain} aria-expanded={open} onClick={() => toggle(row.goal.id)}>
          <span className={styles.groupLine}>
            <span className={styles.fold}><Fold open={open} />目标</span>
            <span className={styles.cardTitle}>{row.goal.title}</span>
            {/* A goal with nothing under it that counts has no 0/0 to say. */}
            {!!row.total && <span className={styles.progress}>做完 {row.done}/{row.total}</span>}
            <span className={styles.cardTime}>{!over && '最后动作 '}{workAgo(row.lastActionAt, now)}</span>
          </span>
          {(first || second) && <span className={styles.groupNote}>
            {first && <span className={styles.outcome}>{first}</span>}
            {second && <span>{first && '· '}{second}</span>}
          </span>}
        </button>
      </li>,
      ...(open ? places.flatMap(id => {
        const tasks = row.tasks.filter(task => (task.project?.id || '') === id), project = tasks[0].project;
        return [
          ...(places.length > 1 ? [<li key={`${row.goal.id}:${id}`} className={styles.segment}>
            {project ? <button type="button" className={styles.address} title={project.directory} aria-label={`在「${project.name}」里做。点开看这个项目的任务`}
              onClick={() => onProject(project.id)}>{project.name}</button> : '没有项目目录'}
          </li>] : []),
          ...tasks.map(task => card(task, place, { below: true, plain: places.length > 1 })),
        ];
      }) : []),
      // A goal that is done takes no new task: it is opened again first, on its page.
      ...(open && (onGoal || (onAdd && row.goal.status === 'active')) ? [<li key={`${row.goal.id}:page`} className={styles.groupEnd}>
        {onAdd && row.goal.status === 'active' && <button type="button" className={styles.link} onClick={() => onAdd(row.goal.id)}>在这件事下加一项</button>}
        {onGoal && <button type="button" className={styles.link} onClick={() => onGoal(row.goal.id)}>打开目标页</button>}
      </li>] : []),
    ];
  };

  const task = (row: WorkHomeRow & { kind: 'task' }) => {
    if (!row.children.length) return [card(row.task, 'flight')];
    const id = row.task.item.id, open = expanded.includes(id);
    const left = row.children.filter(child => child.state !== 'done' && child.state !== 'cancelled');
    // The ones that wait for the reader are in 等你 and are counted here, like under a goal: a task is on the home once.
    const listed = left.filter(child => child.nextActor !== 'you'), waiting = left.length - listed.length;
    const count = `含 ${row.children.length} 件子任务${!left.length ? '，都结束了' : left.length < row.children.length ? `，还有 ${left.length} 件没完` : ''}${waiting ? `，${waiting} 件等你（在上面）` : ''}`;
    return [
      card(row.task, 'flight', {
        more: listed.length ? <button type="button" className={styles.foldLine} aria-expanded={open} onClick={() => toggle(id)}>
          <Fold open={open} />{count}
        </button> : <p className={styles.origin}>{count}</p>,
      }),
      ...(open ? listed.map(child => card(child, 'flight', { below: true })) : []),
    ];
  };

  // 最近做完 counts its rows: a goal that is done is one, whatever was done under it, and opens onto those.
  const over = home.doneGoals.length + home.recentDone.length;

  return <>
    {home.waiting.length ? <section className={styles.block} data-block="waiting" aria-labelledby="work-block-waiting">
      <h2 id="work-block-waiting" className={styles.blockTitle}>等你 <span className={styles.meta}>{home.waiting.length}</span></h2>
      <ul className={styles.cards}>{home.waiting.map(row => card(row, 'waiting', { origin: true }))}</ul>
    </section> : <p className={styles.quiet} role="status">现在没有等你的事。</p>}
    {!!home.inFlight.length && <section className={styles.block} data-block="flight" aria-labelledby="work-block-flight">
      <h2 id="work-block-flight" className={styles.blockTitle}>在进行 <span className={styles.meta}>{home.inFlight.length}</span></h2>
      <ul className={styles.cards}>{home.inFlight.flatMap(row => row.kind === 'goal' ? goal(row, 'flight') : task(row))}</ul>
    </section>}
    {!!over && <section className={styles.block} data-block="done" aria-label="最近做完">
      <details className={styles.recent} open={initial?.done}>
        <summary>最近做完 {over} 件<span aria-hidden="true"> ›</span></summary>
        <ul className={styles.cards}>{home.doneGoals.flatMap(row => goal(row, 'done'))}{home.recentDone.map(row => card(row, 'done'))}</ul>
      </details>
    </section>}
  </>;
}
