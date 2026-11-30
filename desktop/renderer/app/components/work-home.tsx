import { useState, type ReactNode } from 'react';
import { workAgo, workCatchUpText, type WorkBoardModel, type WorkLens } from '../models/work-board';
import { workHomeWords as words, workPeek, type WorkHome, type WorkHomeRow, type WorkHomeRows } from '../models/work-home';
import { workFirstSentence } from '../models/work-view';
import { WorkFailureLine } from './work-task-card';
import styles from './work-board.module.scss';

const lenses: WorkLens[] = ['progress', 'goals'];
const flip = (list: readonly string[], id: string) => list.includes(id) ? list.filter(row => row !== id) : [...list, id];
const some = (rows: WorkHomeRows) => rows.waiting.length + rows.doing.length + rows.done.length;

const Fold = ({ open }: { open: boolean }) => <svg className={styles.foldMark} data-open={open || undefined} width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
  <path d="M4 2.2 8.6 6 4 9.8Z" />
</svg>;

/**
 * The one line over the home. On the left, what is on the reader and what is under way, in a sentence. On the right,
 * what else there is to know, each as a few small words that open what they stand for under the line: the updates the
 * reader has not read, and that the tasks on screen are sample ones (`sample`). Last, the two ways to look at the list.
 */
export function WorkHomeBar({ board, home, sample }: {
  board: WorkBoardModel; home: WorkHome;
  /** The tasks on screen are sample ones: whether the note that says why is open, and what opens it. */
  sample?: { open: boolean; toggle: () => void };
}) {
  const { catchUp } = board;
  return <div className={styles.homeBar}>
    <p className={styles.homeStatus} role="status">{words.status(home.waiting.length, home.doing.length)}</p>
    {catchUp && <button type="button" className={styles.barNote} data-failed={!!catchUp.problem || undefined} aria-expanded={catchUp.open}
      onClick={() => board.toggleCatchUp()}>{workCatchUpText(catchUp)}</button>}
    {sample && <button type="button" className={styles.barNote} data-tone="sample" aria-expanded={sample.open} onClick={sample.toggle}>{words.sample}</button>}
    <div className={styles.lens} role="group" aria-label={words.lensLabel}>
      {lenses.map(lens => <button key={lens} type="button" aria-pressed={board.lens === lens} onClick={() => board.setLens(lens)}>{words.lens[lens]}</button>)}
    </div>
  </div>;
}

/** What a preview says of its task: the newest report of an execution, how many checks passed, and the way into the task. */
function WorkPeek({ board, row, id }: { board: WorkBoardModel; row: WorkHomeRow; id: string }) {
  const { item } = row.task, peek = workPeek(board.data, row.task);
  return <div id={id} className={styles.peek} role="group" aria-label={words.peek(item.title)}>
    <p className={styles.peekSaid}>{peek.lines.join('\n') || words.noReport}</p>
    <p className={styles.peekFoot}>
      <span>{words.checks(peek.passed, peek.total)}</span>
      <button type="button" className={styles.link} onClick={() => board.open(item.id)}>{words.openDetail}</button>
    </p>
  </div>;
}

/**
 * The list of the home, under the box (SPEC-UX3). There is one list and one kind of row, whichever way it is looked at
 * (`board.lens`): the tasks are the same ones, and what changes is what they are grouped by and what the second line of
 * a row names, the goal of the task or the project it is done in.
 *
 * A row is two lines and never a third: the title, and under it why the task is where it is, what it is for and when
 * it last moved, as one run of words. The whole row opens the task. Its one control at the far end is the reader's
 * word, where that is all the task still needs, and otherwise a mark that opens a preview under the row.
 */
export function WorkHomeList({ board, home, now, fresh, initial, onGoal, onAdd }: {
  board: WorkBoardModel; home: WorkHome; now: number;
  /** The task that was sent a moment ago: its row is marked for the reader to find. */
  fresh?: string;
  /** What is open when the list is first drawn: the rows with tasks below them (`expanded`), every 「还有 N 件」, 做完的目标. */
  initial?: { expanded?: string[]; more?: boolean; doneGoals?: boolean };
  /** Open the page of a goal. Absent where there is none to open. */
  onGoal?: (id: string) => void;
  /** Start a task under a goal: the box that sends a task takes it from here. */
  onAdd?: (goalId: string) => void;
}) {
  const [expanded, setExpanded] = useState<readonly string[]>(initial?.expanded || []);
  const [folded, setFolded] = useState<readonly string[]>([]);
  const [more, setMore] = useState<readonly string[]>([]);
  const [doneGoals, setDoneGoals] = useState(!!initial?.doneGoals);
  const { lens } = board;

  // `key` is where the row is on the page: a task can be listed twice, in 等你 and under the task it is below, and a
  // preview opens under the one that was asked for. `depth` is how many rows it is listed under.
  const line = (row: WorkHomeRow, key: string, depth = 0): ReactNode[] => {
    const { task } = row, id = task.item.id, open = expanded.includes(id), peeked = board.peekId === key;
    // What the task is for. By progress that is its goal, or the project it is done in when it has none. By goal the
    // name of the goal is over the group already, so it is the project.
    const place = lens === 'progress' ? task.goal?.title || task.project?.name : task.project?.name;
    const ago = workAgo(task.lastActionAt, now), below = row.below.length ? words.below(row.below.length) : '';
    const why = `${task.why}${task.plain || (task.first ? `「${task.first}」` : '')}${task.closedBy}`;
    const parts = [
      why && <span key="why" className={styles.rowWhy} data-yours={task.nextActor === 'you' || undefined}
        data-stalled={(task.stalled && task.nextActor !== 'you') || undefined}>{task.why}<WorkFailureLine words={task} />{task.closedBy}</span>,
      place && <span key="place" className={styles.rowPlace}>{place}</span>,
      <span key="time" className={styles.rowFact}>{ago}</span>,
      below && <span key="below" className={styles.rowFact}>{below}</span>,
    ].filter(Boolean);
    return [
      <li key={key} className={fresh === id ? `${styles.row} ${styles.fresh}` : styles.row} data-task={id} data-state={task.state} data-rail={row.rail}
        data-depth={depth || undefined} onKeyDown={event => { if (event.key === 'Escape' && peeked) { event.stopPropagation(); board.peek(key); } }}>
        {!!row.below.length && <button type="button" className={styles.rowFold} aria-expanded={open} aria-label={words.unfold(task.item.title)}
          onClick={() => setExpanded(flip(expanded, id))}><Fold open={open} /></button>}
        <button type="button" className={styles.rowMain} title={`${task.item.title}\n${[why, place, ago, below].filter(Boolean).join(' · ')}`}
          onClick={() => board.open(id)}
          onKeyDown={event => { if (event.key === ' ') { event.preventDefault(); board.peek(key); } }}
          onKeyUp={event => { if (event.key === ' ') event.preventDefault(); }}>
          <span className={styles.rowTitle}>{task.item.title}</span>
          <span className={styles.rowMeta}>{parts.flatMap((part, index) => index ? [<span key={index} className={styles.rowDot}> · </span>, part] : [part])}</span>
        </button>
        {row.ready ? <button type="button" className={`${styles.primary} ${styles.rowConfirm}`} disabled={board.busy} onClick={() => void board.complete(task)}>{words.confirm}</button>
          : <button type="button" className={styles.rowPeek} aria-expanded={peeked} aria-controls={`work-peek-${key}`} aria-label={words.peek(task.item.title)} onClick={() => board.peek(key)}>
            <span aria-hidden="true">›</span>
          </button>}
        {peeked && <WorkPeek board={board} row={row} id={`work-peek-${key}`} />}
      </li>,
      ...(open ? row.below.flatMap(child => line(child, `${key}:${child.task.item.id}`, depth + 1)) : []),
    ];
  };
  const list = (rows: WorkHomeRow[], key: string, depth = 0) => rows.flatMap(row => line(row, `${key}:${row.task.item.id}`, depth));
  // What was done lately is three rows, and one line that says how many more there are and shows them.
  const recent = (rows: WorkHomeRow[], key: string) => {
    const all = initial?.more || more.includes(key) || rows.length <= 3;
    return [
      ...list(all ? rows : rows.slice(0, 3), key),
      ...(all ? [] : [<li key={`${key}:more`} className={styles.rowMore}>
        <button type="button" className={styles.link} onClick={() => setMore([...more, key])}>{words.more(rows.length - 3)}</button>
      </li>]),
    ];
  };
  const group = (key: string, title: string, count: number, rows: ReactNode[]) => <section className={styles.group} data-group={key} aria-labelledby={`work-group-${key}`}>
    <h2 id={`work-group-${key}`} className={styles.groupTitle}>{title}<span className={styles.groupCount}>{words.count(count)}</span></h2>
    <ul className={styles.rows}>{rows}</ul>
  </section>;

  if (lens === 'progress') return <>
    {home.waiting.length ? group('waiting', words.waiting, home.waiting.length, list(home.waiting, 'waiting'))
      : <p className={styles.quiet} role="status">{words.nothingWaiting}</p>}
    {!!home.doing.length && group('doing', words.doing, home.doing.length, list(home.doing, 'doing'))}
    {!!home.done.length && group('done', words.done, home.done.length, recent(home.done, 'done'))}
  </>;

  return <>
    {home.goals.map(rows => {
      const { goal } = rows, id = goal.id, shut = folded.includes(id), count = words.goal(rows.waiting.length, rows.finished, rows.total);
      // A goal that is done takes no new task: it is opened again first, on its page.
      const add = onAdd && goal.status === 'active';
      return <section key={id} className={styles.group} data-group="goal" data-goal={id} aria-labelledby={`work-group-${id}`}>
        <h2 className={styles.goalTitle} data-rail={rows.waiting.length ? 'waiting' : 'doing'}>
          <button type="button" className={styles.rowFold} aria-expanded={!shut} aria-label={words.fold(goal.title)} onClick={() => setFolded(flip(folded, id))}><Fold open={!shut} /></button>
          {onGoal ? <button type="button" id={`work-group-${id}`} className={styles.goalName} onClick={() => onGoal(id)}>{goal.title}</button>
            : <span id={`work-group-${id}`} className={styles.goalName}>{goal.title}</span>}
          {count && <span className={styles.groupCount}>{count}</span>}
        </h2>
        {!shut && !!some(rows) && <ul className={styles.rows}>{[...list(rows.waiting, id), ...list(rows.doing, id), ...recent(rows.done, id)]}</ul>}
        {!shut && (!some(rows) || add) && <p className={styles.groupFoot}>
          {!some(rows) && <span>{rows.under ? words.allOver : words.noTask}</span>}
          {add && <button type="button" className={styles.link} onClick={() => onAdd(id)}>{words.add}</button>}
        </p>}
      </section>;
    })}
    {!!some(home.loose) && group('loose', words.loose, some(home.loose),
      [...list(home.loose.waiting, 'loose'), ...list(home.loose.doing, 'loose'), ...recent(home.loose.done, 'loose')])}
    {!!home.doneGoals.length && <section className={styles.group} data-group="doneGoals" aria-labelledby="work-group-doneGoals">
      <h2 id="work-group-doneGoals" className={styles.groupTitle}>
        <button type="button" className={styles.groupToggle} aria-expanded={doneGoals} onClick={() => setDoneGoals(!doneGoals)}><Fold open={doneGoals} />{words.doneGoals}</button>
        <span className={styles.groupCount}>{words.count(home.doneGoals.length)}</span>
      </h2>
      {/* The row of a goal that is done: its name, and what came of it. The tasks of the home that are under it open in place, like the tasks below a task. */}
      {doneGoals && <ul className={styles.rows}>{home.doneGoals.flatMap(({ goal, done }) => {
        const open = expanded.includes(goal.id), said = goal.conclusion ? workFirstSentence(goal.conclusion) : '';
        const lines = <><span className={styles.rowTitle}>{goal.title}</span>{said && <span className={styles.rowMeta}><span className={styles.rowWhy}>{said}</span></span>}</>;
        return [
          <li key={goal.id} className={styles.row} data-goal={goal.id} data-rail="done">
            {!!done.length && <button type="button" className={styles.rowFold} aria-expanded={open} aria-label={words.fold(goal.title)}
              onClick={() => setExpanded(flip(expanded, goal.id))}><Fold open={open} /></button>}
            {onGoal ? <button type="button" className={styles.rowMain} title={`${goal.title}\n${said}`} onClick={() => onGoal(goal.id)}>{lines}</button>
              : <div className={styles.rowMain} title={`${goal.title}\n${said}`}>{lines}</div>}
          </li>,
          ...(open ? list(done, goal.id, 1) : []),
        ];
      })}</ul>}
    </section>}
  </>;
}
