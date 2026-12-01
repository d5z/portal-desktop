import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { workAgo, workBeingName, workCatchUpLink, type WorkBoardData, type WorkBoardModel, type WorkDispatchDraft, type WorkLens, type WorkPerson } from '../models/work-board';
import { workHomeCount, workHomeWords as words, workPeek, workReasonNamesOwner, workRove, workRoveStop, type WorkHome, type WorkHomeRow, type WorkHomeRows } from '../models/work-home';
import { workFirstSentence } from '../models/work-view';
import { WorkDispatch, type WorkDispatched } from './work-dispatch';
import { WorkFailureLine, workWith } from './work-task-card';
import styles from './work-board.module.scss';

const lenses: WorkLens[] = ['progress', 'goals'];
const flip = (list: readonly string[], id: string) => list.includes(id) ? list.filter(row => row !== id) : [...list, id];
const some = (rows: WorkHomeRows) => rows.waiting.length + rows.doing.length + rows.done.length;

const Fold = ({ open }: { open: boolean }) => <svg className={styles.foldMark} data-open={open || undefined} width="12" height="12" viewBox="0 0 12 12" fill="currentColor" aria-hidden="true">
  <path d="M4 2.2 8.6 6 4 9.8Z" />
</svg>;

/** The things worth knowing that stop nothing: how many there are, and whether what they say is open under the line. */
export interface WorkBarNotes { count: number; open: boolean; toggle: () => void }

/**
 * What else there is to know, as a few words that read like links and open what they stand for under the line
 * (SPEC-UX4 5): the updates the reader has not read, and the reminders (that the tasks on screen are sample ones, that
 * 动态 could not be read). Neither takes a line of its own, on the home or on any other page of the board.
 */
export function WorkBarLinks({ board, notes }: { board: WorkBoardModel; notes: WorkBarNotes }) {
  const { catchUp } = board;
  return <>
    {catchUp && <button type="button" className={`${styles.link} ${styles.barNote}`} data-failed={!!catchUp.problem || undefined} aria-expanded={catchUp.open}
      aria-controls="work-catch-up" onClick={() => board.toggleCatchUp()}>{workCatchUpLink(catchUp)}</button>}
    {!!notes.count && <button type="button" className={`${styles.link} ${styles.barNote}`} data-tone="note" aria-expanded={notes.open}
      aria-controls="work-notes" onClick={notes.toggle}>{words.notes(notes.count)}</button>}
  </>;
}

/**
 * The one line over the home. On the left, what is on the reader and what is under way, in a sentence that is never
 * cut short, and after it what else there is to know (`WorkBarLinks`). On the right, the one way to make a task or a
 * goal, and the two ways to look at the list. In a narrow pane the sentence has the first line to itself and the rest
 * goes to a second (SPEC-UX4 12b 4).
 */
export function WorkHomeBar({ board, home, notes }: { board: WorkBoardModel; home: WorkHome; notes: WorkBarNotes }) {
  return <div className={styles.homeBar}>
    <p className={styles.homeStatus} role="status">{words.status(home.waiting.length, home.moving)}</p>
    <div className={styles.barRest}>
      <WorkBarLinks board={board} notes={notes} />
      <span className={styles.barEnd}>
        <button type="button" className={`${styles.link} ${styles.barCreate}`} aria-expanded={!!board.adding} aria-controls="work-create"
          onClick={() => board.setAdding(board.adding ? undefined : 'task')}>{words.create}</button>
        <div className={styles.lens} role="group" aria-label={words.lensLabel}>
          {lenses.map(lens => <button key={lens} type="button" aria-pressed={board.lens === lens} onClick={() => board.setLens(lens)}>{words.lens[lens]}</button>)}
        </div>
      </span>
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
      <button type="button" className={styles.link} tabIndex={-1} onClick={() => board.open(item.id)}>{words.openDetail}</button>
    </p>
  </div>;
}

/**
 * The list of the home (SPEC-UX3). There is one list and one kind of row, whichever way it is looked at
 * (`board.lens`): the tasks are the same ones, and what changes is what they are grouped by and what the second line of
 * a row names, the goal of the task or the project it is done in.
 *
 * A row is two lines and never a third: the title, and under it why the task is where it is, who it is with when that
 * is not the reader, what it is for and when it last moved, as one run of words. The whole row opens the task. Its one
 * control at the far end is the reader's word, where that is all the task still needs, and otherwise a mark that opens
 * a preview under the row.
 *
 * The keyboard is on one row at a time (SPEC-UX4 12): the whole list is one stop for Tab, ↑ ↓ or k j move between the
 * rows, Enter opens the task, Space its preview, → and ← what is under the row. The controls inside a row are reached
 * by those keys and not by Tab.
 *
 * Only one button of the list is filled: the 「确认完成」 of the first row that waits for nothing but the reader's word.
 * The same button on a later row is outlined, and so are all of them while something is being made over the list
 * (`plain`): a page has one filled button (SPEC-UX4 总规则).
 */
export function WorkHomeList({ board, home, now, fresh, initial, plain = false, problem, onGoal, onAdd }: {
  board: WorkBoardModel; home: WorkHome; now: number;
  /** The task that was sent a moment ago: its row is marked for the reader to find. */
  fresh?: string;
  /** What is open when the list is first drawn: the rows with tasks below them (`expanded`), every 「还有 N 件」, 做完的目标. */
  initial?: { expanded?: string[]; more?: boolean; doneGoals?: boolean };
  /** No button of the list is filled: the one filled button of the page is somewhere else. */
  plain?: boolean;
  /** What went wrong with the last thing done to a task, said under the first row of that task and nowhere else (SPEC-UX4 5). */
  problem?: { taskId: string; note: ReactNode };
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
  const list = useRef<HTMLDivElement>(null);
  const main = (key: string) => list.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(key)}"]`);
  // A task that was opened from a row and closed with Esc gives focus back to that row.
  useEffect(() => {
    if (!board.rowReturn) return;
    board.rowReturn = false;
    main(board.rowKey)?.focus();
  });

  /**
   * Draws the list. `stop` is the row a Tab stops at. `keys` collects the rows in the order they are on the page: the
   * list is drawn once to learn that order and which row the stop is, and once more to be shown.
   */
  const draw = (stop: string | undefined, keys: string[]) => {
    let filled = plain, told = false;
    const roving = (key: string) => { keys.push(key); return { 'data-row': key, tabIndex: key === stop ? 0 : -1, onFocus: () => board.setRow(key) }; };
    // `key` is where the row is on the page: a task can be listed twice, in 等你 and under the task it is below, and a
    // preview opens under the one that was asked for. `depth` is how many rows it is listed under.
    const line = (row: WorkHomeRow, key: string, depth = 0): ReactNode[] => {
      const { task } = row, id = task.item.id, open = expanded.includes(id), peeked = board.peekId === key;
      // What the task is for. By progress that is its goal, or the project it is done in when it has none. By goal the
      // name of the goal is over the group already, so it is the project.
      const place = lens === 'progress' ? task.goal?.title || task.project?.name : task.project?.name;
      const ago = workAgo(task.lastActionAt, now), below = row.below.length ? words.below(row.below.length) : '';
      const why = `${task.why}${task.plain || ''}${task.closedBy}`;
      // Who it is with, when that is not the reader and the reason has not already said their name (SPEC-UX6 1).
      const owner = task.state === 'done' || !task.item.owner || task.item.owner.kind === 'unclaimed' || workReasonNamesOwner(why, task.owner) ? '' : workWith(task);
      const parts = [
        why && <span key="why" className={styles.rowWhy} data-yours={task.nextActor === 'you' || undefined}
          data-stalled={(task.stalled && task.nextActor !== 'you') || undefined}>{task.why}<WorkFailureLine words={task} />{task.closedBy}</span>,
        owner && <span key="owner" className={styles.rowFact}>{owner}</span>,
        place && <span key="place" className={styles.rowPlace}>{place}</span>,
        <span key="time" className={styles.rowFact}>{ago}</span>,
        below && <span key="below" className={styles.rowFact}>{below}</span>,
      ].filter(Boolean);
      const confirm = row.ready && !filled;
      if (confirm) filled = true;
      const wrong = problem && !told && problem.taskId === id;
      if (wrong) told = true;
      return [
        <li key={key} className={fresh === id ? `${styles.row} ${styles.fresh}` : styles.row} data-task={id} data-state={task.state} data-rail={row.rail}
          data-depth={depth || undefined} onKeyDown={event => { if (event.key === 'Escape' && peeked) { event.stopPropagation(); board.peek(key); } }}>
          {!!row.below.length && <button type="button" className={styles.rowFold} tabIndex={-1} aria-expanded={open} aria-label={words.unfold(task.item.title)}
            onClick={() => setExpanded(flip(expanded, id))}><Fold open={open} /></button>}
          <button type="button" className={styles.rowMain} title={`${task.item.title}\n${[why, owner, place, ago, below].filter(Boolean).join(' · ')}`}
            {...roving(key)} onClick={() => board.open(id)}
            onKeyDown={event => {
              if (event.key === ' ') { event.preventDefault(); board.peek(key); }
              else if (row.below.length && (event.key === 'ArrowRight' || event.key === 'ArrowLeft') && open !== (event.key === 'ArrowRight')) setExpanded(flip(expanded, id));
            }}
            onKeyUp={event => { if (event.key === ' ') event.preventDefault(); }}>
            <span className={styles.rowTitle}>{task.item.title}</span>
            <span className={styles.rowMeta}>{parts.flatMap((part, index) => index ? [<span key={index} className={styles.rowDot}> · </span>, part] : [part])}</span>
          </button>
          {row.ready ? <button type="button" className={confirm ? `${styles.primary} ${styles.rowConfirm}` : styles.rowConfirm} tabIndex={-1} disabled={board.busy} onClick={() => void board.complete(task)}>{words.confirm}</button>
            : <button type="button" className={styles.rowPeek} tabIndex={-1} aria-expanded={peeked} aria-controls={`work-peek-${key}`} aria-label={words.peek(task.item.title)} onClick={() => board.peek(key)}>
              <span aria-hidden="true">›</span>
            </button>}
          {peeked && <WorkPeek board={board} row={row} id={`work-peek-${key}`} />}
        </li>,
        ...(wrong ? [<li key={`${key}:problem`} className={styles.rowProblem}>{problem.note}</li>] : []),
        ...(open ? row.below.flatMap(child => line(child, `${key}:${child.task.item.id}`, depth + 1)) : []),
      ];
    };
    const rows = (group: WorkHomeRow[], key: string, depth = 0) => group.flatMap(row => line(row, `${key}:${row.task.item.id}`, depth));
    // What was done lately is three rows, and one line that says how many more there are and shows them.
    const recent = (group: WorkHomeRow[], key: string) => {
      const all = initial?.more || more.includes(key) || group.length <= 3;
      return [
        ...rows(all ? group : group.slice(0, 3), key),
        ...(all ? [] : [<li key={`${key}:more`} className={styles.rowMore}>
          <button type="button" className={styles.link} onClick={() => setMore([...more, key])}>{words.more(group.length - 3)}</button>
        </li>]),
      ];
    };
    // The number beside the name of a group counts tasks. Under 正在做 that is more than its rows, when a task is listed under the one it is below.
    const group = (key: string, title: string, count: number, lines: ReactNode[], foot?: ReactNode) => <section className={styles.group} data-group={key} aria-labelledby={`work-group-${key}`}>
      <h2 id={`work-group-${key}`} className={styles.groupTitle}>{title}<span className={styles.groupCount}>{words.count(count)}</span></h2>
      {!!lines.length && <ul className={styles.rows}>{lines}</ul>}
      {foot}
    </section>;

    if (lens === 'progress') {
      // The goals that are being worked on and have no task yet are in no group of tasks: 正在做 names them at its end, each the way to its page.
      const bare = !!home.bare.length && <p className={styles.groupBare} data-bare>
        {words.bare}{home.bare.map((goal, index) => <span key={goal.id}>{index > 0 && words.sep}
          {onGoal ? <button type="button" className={styles.link} onClick={() => onGoal(goal.id)}>{goal.title}</button> : goal.title}</span>)}
        <span aria-hidden="true"> ›</span>
      </p>;
      return <>
        {home.waiting.length ? group('waiting', words.waiting, home.waiting.length, rows(home.waiting, 'waiting'))
          : home.moving ? <p className={styles.quiet} role="status">{words.nothingWaiting}</p> : null}
        {(!!home.doing.length || !!bare) && group('doing', words.doing, home.moving, rows(home.doing, 'doing'), bare)}
        {!!home.done.length && group('done', words.done, home.done.length, recent(home.done, 'done'))}
      </>;
    }

    return <>
      {home.goals.map(under => {
        const { goal } = under, id = goal.id, shut = folded.includes(id), count = words.goal(under.waiting.length, under.finished, under.total);
        // A goal that is done takes no new task: it is opened again first, on its page.
        const add = onAdd && goal.status === 'active';
        return <section key={id} className={styles.group} data-group="goal" data-goal={id} aria-labelledby={`work-group-${id}`}>
          <h2 className={styles.goalTitle} data-rail={under.waiting.length ? 'waiting' : 'doing'}>
            <button type="button" className={styles.rowFold} aria-expanded={!shut} aria-label={words.fold(goal.title)} onClick={() => setFolded(flip(folded, id))}><Fold open={!shut} /></button>
            {onGoal ? <button type="button" id={`work-group-${id}`} className={styles.goalName} onClick={() => onGoal(id)}>{goal.title}</button>
              : <span id={`work-group-${id}`} className={styles.goalName}>{goal.title}</span>}
            {count && <span className={styles.groupCount}>{count}</span>}
          </h2>
          {!shut && !!some(under) && <ul className={styles.rows}>{[...rows(under.waiting, id), ...rows(under.doing, id), ...recent(under.done, id)]}</ul>}
          {!shut && (!some(under) || add) && <p className={styles.groupFoot}>
            {!some(under) && <span>{under.under ? words.allOver : words.noTask}</span>}
            {add && <button type="button" className={styles.link} onClick={() => onAdd(id)}>{words.add}</button>}
          </p>}
        </section>;
      })}
      {!!some(home.loose) && group('loose', words.loose, workHomeCount(home.loose),
        [...rows(home.loose.waiting, 'loose'), ...rows(home.loose.doing, 'loose'), ...recent(home.loose.done, 'loose')])}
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
              {!!done.length && <button type="button" className={styles.rowFold} tabIndex={-1} aria-expanded={open} aria-label={words.fold(goal.title)}
                onClick={() => setExpanded(flip(expanded, goal.id))}><Fold open={open} /></button>}
              {onGoal ? <button type="button" className={styles.rowMain} title={`${goal.title}\n${said}`} {...roving(`goal:${goal.id}`)} onClick={() => onGoal(goal.id)}
                onKeyDown={event => { if (done.length && (event.key === 'ArrowRight' || event.key === 'ArrowLeft') && open !== (event.key === 'ArrowRight')) setExpanded(flip(expanded, goal.id)); }}>{lines}</button>
                : <div className={styles.rowMain} title={`${goal.title}\n${said}`}>{lines}</div>}
            </li>,
            ...(open ? rows(done, goal.id, 1) : []),
          ];
        })}</ul>}
      </section>}
    </>;
  };

  const keys: string[] = [];
  draw(undefined, keys);
  const stop = workRoveStop(keys, board.rowKey);
  // ↑ ↓, k j, Home and End move between the rows. They are read on a row and nowhere else: a letter typed into a box is a letter.
  const rove = (event: KeyboardEvent) => {
    const at = (event.target as HTMLElement).dataset?.row;
    if (at === undefined || event.metaKey || event.ctrlKey || event.altKey) return;
    const next = workRove(keys, at, event.key);
    if (next === undefined) return;
    event.preventDefault();
    main(next)?.focus();
  };
  return <div ref={list} className={styles.homeList} role="group" aria-label={words.list} onKeyDown={rove}>{draw(stop, [])}<p className={styles.homeEnd}><button type="button" className={styles.link} onClick={() => board.show('all')}>{words.all}<span aria-hidden="true"> ›</span></button></p></div>;
}

/** Who a new goal is given to. 「我」 is the reader, the Being of this page by `workBeingName`, 「先放着」 nobody yet. */
export function workCreateOwner(who: 'human' | 'being' | 'unclaimed', people: readonly WorkPerson[]) {
  if (who === 'human') return { kind: 'human' as const, display: words.goalDraft.reader };
  if (who === 'unclaimed') return { kind: 'unclaimed' as const };
  const being = people.find(person => person.kind === 'being');
  return { kind: 'being' as const, ...(being?.id ? { id: being.id } : {}), display: workBeingName(being?.display) };
}

/**
 * What 「+ 新建」 opens under the line: one row that makes a task or a goal (SPEC-UX4 1, 1b). Esc puts it away.
 * A task is the box that already sends one. A goal asks for a title, what it is for, any number of checks, and who pushes it.
 */
export function WorkCreate({ board, data, projectId, goal, busy, placeholder, initialSentence, initialSent, onDispatch, onOpen, onDropGoal }: {
  board: WorkBoardModel;
  data: Pick<WorkBoardData, 'people' | 'projects'>;
  projectId: string;
  goal?: { id: string; title: string };
  busy: boolean;
  placeholder?: string;
  initialSentence?: string;
  initialSent?: WorkDispatched;
  onDispatch: (draft: WorkDispatchDraft) => Promise<string | undefined>;
  onOpen: (id: string) => void;
  onDropGoal?: () => void;
}) {
  const kind = board.adding === 'goal' ? 'goal' : 'task';
  const close = () => { board.setAdding(undefined); onDropGoal?.(); };
  return <div id="work-create" className={styles.create} onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); close(); } }}>
    <div className={styles.kinds} role="group" aria-label={words.kindLabel}>
      {(['task', 'goal'] as const).map(value => <button key={value} type="button" aria-pressed={kind === value} onClick={() => board.setAdding(value)}>{words.kinds[value]}</button>)}
    </div>
    {kind === 'task'
      ? <>
        <WorkDispatch data={data} projectId={projectId} goal={goal} busy={busy} placeholder={placeholder} initialSentence={initialSentence} initialSent={initialSent}
          onDropGoal={onDropGoal} onOpen={onOpen}
          onDispatch={async draft => { const id = await onDispatch(draft); if (id) board.setAdding(undefined); return id; }} />
        {placeholder && <p>{words.takenApart}</p>}
      </>
      : <WorkGoalDraft board={board} people={data.people} busy={busy} onSaved={close} />}
  </div>;
}

function WorkGoalDraft({ board, people, busy, onSaved }: { board: WorkBoardModel; people: readonly WorkPerson[]; busy: boolean; onSaved: () => void }) {
  const [title, setTitle] = useState('');
  const [outcome, setOutcome] = useState('');
  const [criteria, setCriteria] = useState<string[]>([]);
  const [who, setWho] = useState<'human' | 'being' | 'unclaimed'>('unclaimed');
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim() || !outcome.trim() || busy) return;
    void board.saveGoal('', {
      title: title.trim(), outcome: outcome.trim(), acceptanceCriteria: criteria.map(value => value.trim()).filter(Boolean), status: 'active',
      owner: workCreateOwner(who, people),
    }).then(saved => { if (saved) onSaved(); });
  };
  const draft = words.goalDraft;
  return <form className={styles.goalDraft} aria-label={draft.label} onSubmit={save}>
    <label>{draft.title}
      <input autoFocus required maxLength={200} value={title} disabled={busy} onChange={event => setTitle(event.target.value)} />
    </label>
    <label>{draft.outcome}
      <input required maxLength={400} value={outcome} disabled={busy} onChange={event => setOutcome(event.target.value)} />
    </label>
    <fieldset className={styles.criteria}>
      <legend>{draft.criteria}</legend>
      {criteria.map((value, index) => <input key={index} aria-label={draft.criterion(index + 1)} maxLength={300} value={value} disabled={busy}
        onChange={event => setCriteria(criteria.map((row, at) => at === index ? event.target.value : row))} />)}
      <button type="button" className={styles.link} disabled={busy} onClick={() => setCriteria([...criteria, ''])}>{draft.another(criteria.length)}</button>
    </fieldset>
    <fieldset className={styles.who}>
      <legend>{draft.who}</legend>
      {(['human', 'being', 'unclaimed'] as const).map(value => <label key={value}>
        <input type="radio" name="work-create-who" checked={who === value} disabled={busy} onChange={() => setWho(value)} />
        {value === 'human' ? draft.mine : value === 'being' ? workBeingName(people.find(person => person.kind === 'being')?.display) : draft.later}
      </label>)}
    </fieldset>
    <div className={styles.panelActions}>
      <button type="button" disabled={busy} onClick={onSaved}>{draft.cancel}</button>
      <button type="submit" className={styles.primary} disabled={busy || !title.trim() || !outcome.trim()}>{draft.save}</button>
    </div>
  </form>;
}
