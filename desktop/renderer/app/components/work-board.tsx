import { useEffect, useState } from 'react';
import { useModel } from '../../shared/hooks/use-model';
import {
  workClock, workEventWords, workHomeEmpty, workRunOutcome, workViewTasks,
  type WorkBoardModel, type WorkTaskView,
} from '../models/work-board';
import { workHome, workHomeWords } from '../models/work-home';
import { workUiStates, type WorkUiState } from '../models/work-view';
import { WorkDispatch, type WorkDispatched } from './work-dispatch';
import { WorkHandoffPanel } from './work-handoff';
import { WorkHomeBar, WorkHomeList } from './work-home';
import { WorkCatchUpBanner, WorkProblemNote } from './work-notices';
import { WorkRulesPanel, type WorkRulesInitial } from './work-rules';
import { WorkTaskCard } from './work-task-card';
import { WorkTaskDetail, type WorkBoardHost } from './work-task-detail';
import styles from './work-board.module.scss';

const states = Object.keys(workUiStates) as WorkUiState[];

export interface WorkBoardInitial {
  panel?: { kind: 'handoff' | 'claim' | 'note'; id: string };
  sentence?: string;
  sent?: WorkDispatched;
  detail?: 'handoff' | 'claim' | 'cancel' | 'edit' | 'goal';
  rules?: WorkRulesInitial;
  /** The rows of the home that are open onto what is under them: the ID of a task with tasks below it, or of a goal that is done. */
  expanded?: string[];
  /** Every 「还有 N 件」 of the home was pressed: all that was done lately is listed. */
  more?: boolean;
  /** 做完的目标 is open. */
  doneGoals?: boolean;
  /** The note that says why sample tasks are on screen is open under the line over the home. */
  note?: boolean;
  /** The task whose row is marked as sent a moment ago. */
  fresh?: string;
  /** The goal the box sends the next task under. */
  under?: string;
}

/** The Work board, subscribed to its model. */
export function WorkBoard({ board, host }: { board: WorkBoardModel; host: WorkBoardHost }) {
  useModel(board);
  useModel(board.work);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const openId = board.openId, updates = board.data.events.length;
  useEffect(() => { if (openId) void board.markRead(openId); }, [board, openId, updates]);
  return <WorkBoardView board={board} host={host} now={now} />;
}

/**
 * Renders the board from the model's current values; states and next actors arrive already derived.
 *
 * There are two pages and no menu between them. The home is one column: one line that says where things stand, the
 * box that sends a task, and the list, grouped by progress or by goal as the reader left it (SPEC-UX3). 全部 is every
 * task behind its filters, reached from one text entry under the list. With no task and no goal yet, the home is the
 * box alone and one line on what a sentence is taken apart into.
 */
export function WorkBoardView({ board, host, now, initial }: {
  board: WorkBoardModel; host: WorkBoardHost; now: number; initial?: WorkBoardInitial;
}) {
  const [panel, setPanel] = useState(initial?.panel);
  const [note, setNote] = useState('');
  const [fresh, setFresh] = useState(initial?.fresh || '');
  // The goal whose row 「在这件事下加一项」 was pressed on: the next task the box sends is under it.
  const [under, setUnder] = useState(initial?.under || '');
  const [noteOpen, setNoteOpen] = useState(!!initial?.note);
  useEffect(() => {
    if (!fresh) return;
    const timer = setTimeout(() => setFresh(''), 2000);
    return () => clearTimeout(timer);
  }, [fresh]);
  const data = board.data;
  const tasks = board.tasks;
  const home = board.page === 'home', zero = workHomeEmpty(data);
  const rows = workViewTasks(tasks, 'all', board.filter);
  const filtered = board.filter.state !== 'open' || !!board.filter.owner || !!board.filter.project || !!board.filter.goal;
  const owners = [...new Set(tasks.map(task => task.owner))];
  const loose = board.looseRuns;
  const task = board.task;
  const underGoal = data.goals.find(goal => goal.id === under && goal.status === 'active');
  const setFilter = (fields: Partial<WorkBoardModel['filter']>) => { board.filter = { ...board.filter, ...fields }; board.changed(); };
  // The line over the home is there once there is a home to read: a task or a goal, and nothing open over the list.
  const bar = board.loaded && home && !zero && !board.openId && !board.rulesOpen;
  const view = bar ? workHome(tasks, data) : undefined;
  const sample = board.sampleWhy && board.mode === 'sample' ? board.sampleWhy : undefined;
  // The row of a task in 全部.
  const card = (row: WorkTaskView) => {
    const open = panel?.id === row.item.id ? panel.kind : undefined;
    const toggle = (kind: 'handoff' | 'claim' | 'note') => { setNote(''); setPanel(open === kind ? undefined : { kind, id: row.item.id }); };
    const project = row.project;
    return <WorkTaskCard key={row.item.id} task={row} now={now} fresh={fresh === row.item.id} onOpen={() => board.open(row.item.id)}
      onOwner={() => toggle('handoff')} onClaim={() => toggle('claim')} onNote={() => toggle('note')}
      onReopen={row.item.closed ? () => void board.reopen(row.item.id) : undefined}
      onProject={project && board.filter.project !== project.id ? () => board.showProject(project.id) : undefined}>
      {(open === 'handoff' || open === 'claim') && <WorkHandoffPanel key={open} task={row} people={data.people} busy={board.busy} claim={open === 'claim'}
        onClose={() => setPanel(undefined)}
        onSubmit={(person, reason) => void board.setOwner(row.item.id, person, reason).then(done => { if (done) setPanel(undefined); })} />}
      {open === 'note' && <form className={styles.panel} role="dialog" aria-label={`给「${row.item.title}」留言`}
        onKeyDown={event => { if (event.key === 'Escape') setPanel(undefined); }}
        onSubmit={event => {
          event.preventDefault();
          if (note.trim() && !board.busy) void board.addNote(row.item.id, note.trim()).then(sent => { if (sent) { setNote(''); setPanel(undefined); } });
        }}>
        <label>留言
          <input autoFocus value={note} maxLength={2000} disabled={board.busy} placeholder="留一句话给接手的人" onChange={event => setNote(event.target.value)} />
        </label>
        <div className={styles.panelActions}>
          <button type="button" disabled={board.busy} onClick={() => setPanel(undefined)}>不留了</button>
          <button type="submit" className={styles.primary} disabled={board.busy || !note.trim()}>留言</button>
        </div>
      </form>}
    </WorkTaskCard>;
  };

  return <div className={styles.board} data-mode={board.mode} data-page={board.page}>
    <div className={styles.main}>
      {/* On the home the updates the reader has not read and the note on sample tasks are a few words on its one line, and open under it. */}
      {view && <WorkHomeBar board={board} home={view} sample={sample && { open: noteOpen, toggle: () => setNoteOpen(!noteOpen) }} />}
      {board.catchUp && (!view || board.catchUp.open) && <WorkCatchUpBanner catchUp={board.catchUp} titleOf={id => tasks.find(row => row.item.id === id)?.item.title} wordsOf={event => workEventWords(event, data)}
        onToggle={() => board.toggleCatchUp()} onDismiss={() => board.dismissCatchUp()} onRetry={() => void board.sync(true)} onOpen={id => board.open(id)} />}
      {sample && (!view || noteOpen) && <WorkProblemNote problem={sample} tone="sample">
        <button type="button" disabled={board.busy} onClick={() => void board.retry()}>{board.work.snapshot ? '回到真实任务' : '再试一次'}</button>
      </WorkProblemNote>}
      {board.partial && <WorkProblemNote problem={board.partial}>
        <button type="button" onClick={() => void board.retry()}>再试一次</button>
        <button type="button" onClick={() => board.showSample()}>看样例</button>
      </WorkProblemNote>}
      {board.problem && <WorkProblemNote problem={board.problem} />}
      {!board.loaded ? <p className={styles.empty} role="status">正在读任务…</p>
        : board.rulesOpen ? <WorkRulesPanel board={board} now={now} initial={initial?.rules} />
        : task ? <WorkTaskDetail key={task.item.id} board={board} task={task} host={host} initialPanel={initial?.detail} />
        : board.openId ? <WorkProblemNote problem={{ what: '打不开这个任务', why: '它不在当前读到的任务里，可能已被删除，或属于另一个 Being', next: '回到任务列表，从那里再找。' }}>
          <button type="button" onClick={() => board.show(board.page)}>回到任务列表</button>
        </WorkProblemNote>
        : <>
          {/* Before there is a task or a goal, the way to 全部 is offered only when 全部 has something to show: a project's settings, or records under no task. */}
          {home && zero && <div className={styles.homeTop}>
            <h2 className={styles.welcome}>交给 Being 做一件事</h2>
            {(!!data.projects.length || !!loose.length) && <button type="button" className={styles.link} onClick={() => board.show('all')}>{workHomeWords.all}<span aria-hidden="true"> ›</span></button>}
          </div>}
          <WorkDispatch data={data} projectId={home || board.filter.project === 'unassigned' ? '' : board.filter.project} busy={board.busy}
            goal={underGoal} onDropGoal={() => setUnder('')}
            placeholder={home && zero ? '把发票邮件换成中文模板，Codex 来做，标题正文都是中文就算完' : undefined}
            initialSentence={initial?.sentence} initialSent={initial?.sent}
            onDispatch={async draft => { const id = await board.dispatch(draft); if (id) setFresh(id); return id; }} onOpen={id => board.open(id)} />
          {home && zero && <div className={styles.start}>
            <p>这句话会被拆成三样：谁来做、怎么算做完、在哪个目录里做。缺的可以之后补。</p>
            <button type="button" className={styles.link} onClick={() => board.showSample()}>先看看样例</button>
          </div>}
          {view && <>
            <WorkHomeList board={board} home={view} now={now} fresh={fresh} initial={initial} onGoal={host.openGoal} onAdd={setUnder} />
            {/* The one way to 全部, after the list: nothing is between the box and the first row. */}
            <p className={styles.homeEnd}><button type="button" className={styles.link} onClick={() => board.show('all')}>{workHomeWords.all}<span aria-hidden="true"> ›</span></button></p>
          </>}
          {!home && <>
            {/* This list leaves out what the filters leave out, and says both numbers when they differ. */}
            <div className={styles.listHead}>
              <h2 className={styles.listTitle}>全部
                <span className={styles.meta}>{rows.length === tasks.length ? `${rows.length} 个` : `筛选后 ${rows.length} 个，共 ${tasks.length} 个`}</span></h2>
              {host.newGoal && <button type="button" className={styles.link} onClick={host.newGoal}>＋目标</button>}
            </div>
            <div className={styles.filters} role="group" aria-label="筛选">
              <label>状态<select value={board.filter.state} onChange={event => setFilter({ state: event.target.value as WorkBoardModel['filter']['state'] })}>
                <option value="open">没做完的</option>
                {states.map(state => <option key={state} value={state}>{workUiStates[state]}</option>)}
              </select></label>
              <label>负责人<select value={board.filter.owner} onChange={event => setFilter({ owner: event.target.value })}>
                <option value="">所有人</option>
                {owners.map(owner => <option key={owner} value={owner}>{owner}</option>)}
              </select></label>
              <label>项目<select value={board.filter.project} onChange={event => setFilter({ project: event.target.value })}>
                <option value="">所有项目</option>
                {data.projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
                <option value="unassigned">没有项目的</option>
              </select></label>
              {!!data.goals.length && <label>目标<select value={board.filter.goal} onChange={event => setFilter({ goal: event.target.value })}>
                <option value="">所有目标</option>
                {data.goals.map(goal => <option key={goal.id} value={goal.id}>{goal.title}</option>)}
                <option value="unassigned">不在目标下的</option>
              </select></label>}
              {filtered && <button type="button" onClick={() => setFilter({ state: 'open', owner: '', project: '', goal: '' })}>清掉筛选</button>}
            </div>
            {board.filter.project && host.projectSettings?.(board.filter.project)}
            {rows.length ? <ul className={styles.cards} aria-label="全部的任务">{rows.map(card)}</ul>
              : <div className={styles.empty} role="status">
                <p>{filtered || tasks.length ? '没有符合筛选的任务。' : '还没有任务。'}</p>
                <p>{filtered || tasks.length ? '做完和取消的任务在「状态」筛选里；或点「清掉筛选」。' : '在上面用一句话派第一个。'}</p>
              </div>}
            {!!loose.length && <details className={styles.loose}>
              <summary>还没归到任务下的记录（{loose.length}）</summary>
              <ul>{loose.map(run => <li key={run.id}>
                {host.openRun ? <button type="button" className={styles.link} onClick={() => host.openRun!(run.id)}>{run.title || '没有标题的执行'}</button> : <span>{run.title || '没有标题的执行'}</span>}
                <span className={styles.meta}>{workClock(run.createdAt)} 开始 · {workRunOutcome(run)}</span>
              </li>)}</ul>
            </details>}
          </>}
        </>}
    </div>
  </div>;
}
