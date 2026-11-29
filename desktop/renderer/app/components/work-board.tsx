import { useEffect, useState, type ReactNode } from 'react';
import { useModel } from '../../shared/hooks/use-model';
import {
  workBoardViews, workClock, workEventWords, workRunOutcome, workViewTasks,
  type WorkBoardModel, type WorkBoardViewId, type WorkTaskView,
} from '../models/work-board';
import { workUiStates, type WorkUiState } from '../models/work-view';
import { WorkDispatch, type WorkDispatched } from './work-dispatch';
import { WorkHandoffPanel } from './work-handoff';
import { WorkCatchUpBanner, WorkProblemNote } from './work-notices';
import { WorkRulesPanel, type WorkRulesInitial } from './work-rules';
import { WorkTaskCard } from './work-task-card';
import { WorkTaskDetail, type WorkBoardHost } from './work-task-detail';
import styles from './work-board.module.scss';

const states = Object.keys(workUiStates) as WorkUiState[];
/** Every empty list says why it is empty and what to do next. */
const empty: Record<WorkBoardViewId, [string, string]> = {
  mine: ['现在没有需要你动手的事。', '别人做完、或有事要你定的时候，会回到这里。要开新的事，在上面用一句话派出去。'],
  doing: ['现在没有正在执行的任务。', '派出去的任务开始执行后会出现在这里。'],
  unclaimed: ['现在没有等人认领的任务。', '没写谁负责的任务，和被放回来的任务，会停在这里等人接手。'],
  all: ['还没有任务。', '在上面用一句话派第一个。'],
};

export interface WorkBoardInitial {
  panel?: { kind: 'handoff' | 'claim' | 'note'; id: string };
  sentence?: string;
  sent?: WorkDispatched;
  detail?: 'handoff' | 'claim' | 'cancel' | 'edit';
  rules?: WorkRulesInitial;
}

/** The Work board, subscribed to its model. */
export function WorkBoard({ board, host, aside }: { board: WorkBoardModel; host: WorkBoardHost; aside?: ReactNode }) {
  useModel(board);
  useModel(board.work);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);
  const openId = board.openId, updates = board.data.events.length;
  useEffect(() => { if (openId) void board.markRead(openId); }, [board, openId, updates]);
  return <WorkBoardView board={board} host={host} now={now} aside={aside} />;
}

/** Renders the board from the model's current values; states and next actors arrive already derived. */
export function WorkBoardView({ board, host, now, aside, initial }: {
  board: WorkBoardModel; host: WorkBoardHost; now: number; aside?: ReactNode; initial?: WorkBoardInitial;
}) {
  const [panel, setPanel] = useState(initial?.panel);
  const [note, setNote] = useState('');
  const data = board.data;
  const tasks = board.tasks;
  const counts: Record<WorkBoardViewId, number> = {
    mine: workViewTasks(tasks, 'mine', board.filter).length, doing: workViewTasks(tasks, 'doing', board.filter).length,
    unclaimed: workViewTasks(tasks, 'unclaimed', board.filter).length, all: tasks.length,
  };
  const rows = workViewTasks(tasks, board.view, board.filter);
  const filtered = board.filter.state !== 'open' || !!board.filter.owner || !!board.filter.project;
  const owners = [...new Set(tasks.map(task => task.owner))];
  const loose = board.view === 'all' ? board.looseRuns : [];
  const task = board.task;
  const setFilter = (fields: Partial<WorkBoardModel['filter']>) => { board.filter = { ...board.filter, ...fields }; board.changed(); };
  const card = (row: WorkTaskView) => {
    const open = panel?.id === row.item.id ? panel.kind : undefined;
    const toggle = (kind: 'handoff' | 'claim' | 'note') => { setNote(''); setPanel(open === kind ? undefined : { kind, id: row.item.id }); };
    return <WorkTaskCard key={row.item.id} task={row} now={now} onOpen={() => board.open(row.item.id)}
      onOwner={() => toggle('handoff')} onClaim={() => toggle('claim')} onNote={() => toggle('note')}
      onReopen={row.item.closed ? () => void board.reopen(row.item.id) : undefined}>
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

  return <div className={styles.board} data-mode={board.mode}><div className={styles.layout}>
    <nav className={styles.views} aria-label="任务视图">
      {workBoardViews.map(([id, label]) => <button key={id} type="button" aria-current={board.view === id && !task && !board.rulesOpen ? 'page' : undefined}
        aria-label={`${label}，${counts[id]} 个任务`} onClick={() => board.show(id)}>
        <span>{label}</span>
        <span className={styles.count} data-badge={id === 'unclaimed' && counts[id] > 0 || undefined} aria-hidden="true">{counts[id]}</span>
      </button>)}
      {aside}
    </nav>
    <div className={styles.main}>
      {board.catchUp && <WorkCatchUpBanner catchUp={board.catchUp} titleOf={id => tasks.find(row => row.item.id === id)?.item.title} wordsOf={event => workEventWords(event, data)}
        onToggle={() => board.toggleCatchUp()} onDismiss={() => board.dismissCatchUp()} onRetry={() => void board.sync(true)} onOpen={id => board.open(id)} />}
      {board.sampleWhy && board.mode === 'sample' && <WorkProblemNote problem={board.sampleWhy} tone="sample">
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
        : board.openId ? <WorkProblemNote problem={{ what: '打不开这个任务', why: '它不在当前读到的任务里，可能已被删除，或属于另一个 Being', next: '从左边选一个视图，回到任务列表。' }} />
        : <>
          <WorkDispatch data={data} projectId={board.filter.project === 'unassigned' ? '' : board.filter.project} busy={board.busy}
            initialSentence={initial?.sentence} initialSent={initial?.sent} onDispatch={draft => board.dispatch(draft)} onOpen={id => board.open(id)} />
          {/* The number beside 全部 on the left counts every task; this list leaves out what the filters leave out, and says both when they differ. */}
          <h2 className={styles.listTitle}>{workBoardViews.find(([id]) => id === board.view)![1]}
            <span className={styles.meta}>{rows.length === counts[board.view] ? `${rows.length} 个` : `筛选后 ${rows.length} 个，共 ${counts[board.view]} 个`}</span></h2>
          {board.view === 'all' && <div className={styles.filters} role="group" aria-label="筛选">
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
            {filtered && <button type="button" onClick={() => setFilter({ state: 'open', owner: '', project: '' })}>清掉筛选</button>}
          </div>}
          {board.view === 'all' && board.filter.project && host.projectSettings?.(board.filter.project)}
          {rows.length ? <ul className={styles.cards} aria-label={`${workBoardViews.find(([id]) => id === board.view)![1]}的任务`}>{rows.map(card)}</ul>
            : <div className={styles.empty} role="status">
              <p>{board.view === 'all' && (filtered || tasks.length) ? '没有符合筛选的任务。' : empty[board.view][0]}</p>
              <p>{board.view === 'all' && (filtered || tasks.length) ? '做完和取消的任务在「状态」筛选里；或点「清掉筛选」。' : empty[board.view][1]}</p>
            </div>}
          {!!loose.length && <details className={styles.loose}>
            <summary>还没归到任务下的记录（{loose.length}）</summary>
            <ul>{loose.map(run => <li key={run.id}>
              {host.openRun ? <button type="button" className={styles.link} onClick={() => host.openRun!(run.id)}>{run.title || '没有标题的执行'}</button> : <span>{run.title || '没有标题的执行'}</span>}
              <span className={styles.meta}>{workClock(run.createdAt)} 开始 · {workRunOutcome(run)}</span>
            </li>)}</ul>
          </details>}
        </>}
    </div>
  </div></div>;
}
