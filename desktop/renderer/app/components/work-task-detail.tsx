import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  workAllPassed, workChecks, workClock, workEventWords, workMayStillRun, workOwnerLabel, workFailureWords, workRunOutcome, workSelfRoundEnd, workSourceLabels, workStartButton, workStartedWith, workTimeline, workTold,
  type WorkBoardModel, type WorkTaskView,
} from '../models/work-board';
import { workDetailWords, workHomeWords } from '../models/work-home';
import { workSelfExecutor, workSelfRun, workWaitingKinds } from '../models/work-view';
import { WorkAccept } from './work-checks';
import { WorkDecisionCard } from './work-decision-card';
import { WorkHandoffPanel } from './work-handoff';
import { WorkFailureLine, WorkMore, WorkOwnerButton, WorkSaid, WorkStateMark, WorkWhy } from './work-task-card';
import styles from './work-board.module.scss';

export interface WorkTaskAction { label: string; run: () => void; danger?: boolean }
/** Where a task works, as one value of the 工作目录 choice: a project's directory, an empty one per execution, or none. */
const workdirChoice = (item: WorkTaskView['item']) => item.workdirPolicy === 'none' || item.workdirPolicy === 'isolated' ? item.workdirPolicy
  : item.projectId ? `project:${item.projectId}` : '';
export interface WorkBoardHost {
  /** Open the conversation of one execution. Absent where there is none to open (sample tasks). */
  openRun?: (id: string) => void;
  openGoal?: (id: string) => void;
  /** Start a new goal. Absent where none can be made (sample tasks). */
  newGoal?: () => void;
  taskActions?: (task: WorkTaskView) => WorkTaskAction[];
  /** Per-task settings that predate this layout; rendered folded, after the fixed sections. */
  taskSettings?: (task: WorkTaskView) => ReactNode;
  /** Per-project settings, rendered folded under 全部 when it is narrowed to one project. */
  projectSettings?: (projectId: string) => ReactNode;
}

/** The first option of the open decision the page keeps next to the title (SPEC-UX5 1). */
function focusOpenDecision() {
  const choice = document.getElementById('work-open-decision')?.querySelector('button');
  if (!(choice instanceof HTMLButtonElement)) return;
  choice.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  choice.focus();
}

function Section({ id, title, subtitle, action, children }: { id: string; title: string; subtitle?: string; action?: ReactNode; children: ReactNode }) {
  return <section className={styles.section} aria-labelledby={`work-section-${id}`} data-section={id}>
    <header><h3 id={`work-section-${id}`}>{title}</h3>{subtitle && <p>{subtitle}</p>}{action}</header>
    {children}
  </section>;
}

/**
 * The order is fixed: 标题/状态/负责人 → 决定（还没定的时候贴着标题）→ 验收（交过成果才有）→ 要做什么 → 决定（已经定了才在这里）→ 过程.
 * While a decision is still open, 决定 moves up to sit against the header, before 验收 (SPEC-UX5 1).
 *
 * 验收 is the one card for a delivery: the conclusion, each criterion, and one button (SPEC-UX8). 动态 and 这一路做过什么
 * are the two parts of 过程, folded. The tree under a task is still one line that counts it.
 */
export function WorkTaskDetail({ board, task, host, initialPanel }: {
  board: WorkBoardModel; task: WorkTaskView; host: WorkBoardHost; initialPanel?: 'handoff' | 'claim' | 'cancel' | 'edit' | 'goal';
}) {
  const { item } = task;
  const data = board.data;
  const [panel, setPanel] = useState(initialPanel);
  const [viewing, setViewing] = useState<{ id: string; version: number }>();
  const [note, setNote] = useState('');
  const [criterion, setCriterion] = useState('');
  const [adding, setAdding] = useState(false);
  const [processOpen, setProcessOpen] = useState(false);
  const [reason, setReason] = useState('');
  // The goals a task can be put under are the open ones. The one it is under is in the list too, also when it is done, so that the list says where the task is.
  const goals = data.goals.filter(goal => goal.status === 'active' || goal.id === item.goalId);
  const [goalId, setGoalId] = useState(task.goal?.id ?? goals[0]?.id ?? '');
  const above = item.parentId ? board.tasks.find(row => row.item.id === item.parentId) : undefined;
  const [draft, setDraft] = useState({ title: item.title, goal: item.goal || '', nonGoals: item.nonGoals?.join('\n') || '', specification: item.specification || '',
    workdir: workdirChoice(item) });
  const version = viewing?.id === item.id ? viewing.version : task.version;
  const nameOf = (executor: string) => executor === workSelfExecutor ? `${task.owner}自己`
    : data.people.find(person => person.kind === 'executor' && person.id === executor)?.display || executor || '没记是谁';
  // Deliveries made outside a run sit next to the executor's, so every version can be read and judged.
  const knownVersions = [
    ...(item.executions || []).filter(execution => execution.deliveryVersion).map(execution => ({ version: execution.deliveryVersion!, at: execution.at,
      by: nameOf(execution.executor), files: execution.files })),
    ...(item.deliveries || []).map(delivery => ({ version: delivery.version, at: delivery.at,
      by: delivery.source === 'human_confirmed' ? '你' : delivery.registeredBy, files: delivery.files, summary: delivery.summary })),
  ];
  const latest = item.latestDelivery;
  const versions = [
    ...knownVersions,
    ...(latest && !knownVersions.some(delivery => delivery.version === latest.version) ? [{
      version: latest.version, at: latest.at, files: latest.files,
      by: latest.source === 'human_confirmed' ? '你' : latest.registeredBy || nameOf(item.executor),
    }] : []),
  ].sort((a, b) => a.version - b.version);
  const shown = versions.find(delivery => delivery.version === version);
  const files = shown?.files || (item.latestDelivery?.version === version ? item.latestDelivery.files : undefined) || [];
  const settled = { open: 0, deferred: 0, decided: 1, withdrawn: 2 };
  // A decision on whether a task may be dispatched is on its top-level task, and is shown on the task it is about too.
  const decisions = data.decisions.filter(decision => decision.workId === item.id || decision.threshold?.itemId === item.id)
    .sort((a, b) => settled[a.status] - settled[b.status] || b.createdAt - a.createdAt);
  const firstOpen = decisions.find(row => row.status === 'open')?.id;
  const toldName = item.owner?.kind === 'being' ? item.owner.display?.trim() || undefined : undefined;
  useEffect(() => { if (firstOpen) focusOpenDecision(); }, [item.id, firstOpen]);
  // 动态 lists the updates of the task, without the ones that only say again what the update next to them says (`workTimeline`).
  const events = workTimeline(data.events.filter(event => event.workId === item.id).sort((a, b) => a.seq - b.seq));
  // What you wrote is read by the Being; what anyone else wrote is read by you.
  const readAt = (event: typeof events[number]) => event.actor.kind === 'human' ? event.beingReadAt : event.readAt;
  const unreadByYou = events.filter(event => event.actor.kind !== 'human' && !event.readAt);
  const newestUnread = unreadByYou.at(-1);
  const unreadLine = newestUnread ? workEventWords(newestUnread, data) : undefined;
  /** The button the person pressed that withdrew a decision. With no update of the withdrawal to read it from, it is named by the executions the task has now. */
  const startedWith = (decisionId: string) => {
    const gone = data.events.find(event => event.type === 'decision_withdrawn' && event.cause?.ref === decisionId);
    return gone ? workStartedWith(data.events, gone) : workStartButton(task.rounds > 1);
  };
  const closed = task.state === 'done' || task.state === 'cancelled';
  const children = data.items.filter(row => row.parentId === item.id);
  const below = children.length ? {
    total: children.length, open: children.filter(row => !row.closed).length,
    done: children.filter(row => row.closed?.outcome === 'done').length, cancelled: children.filter(row => row.closed?.outcome === 'cancelled').length,
  } : undefined;
  const conclusion = item.deliveries?.find(delivery => delivery.version === version)?.summary;
  const closedNote = !closed || !item.closed ? '' : task.closedBy
    ? `${task.closedBy}${item.closed.reason ? `：${item.closed.reason}` : ''} · ${workClock(item.closed.at)} · 觉得不对可以重新打开`
    : task.state === 'done' ? workDetailWords.confirmedAt(workClock(item.closed.at)) : '';
  const waitingWho = item.waiting?.on || (item.waiting && (item.waiting.kind === 'human_decision' || item.waiting.kind === 'human_check' || item.waiting.kind === 'authorization') ? '你' : '');
  const waitingAside = item.waiting && !(waitingWho && task.why.includes(waitingWho))
    ? workDetailWords.waiting(workWaitingKinds[item.waiting.kind], item.waiting.on, item.waiting.detail) : '';
  const moreBits = [item.nonGoals?.length ? workDetailWords.nonGoals(item.nonGoals.length) : '', item.specification ? workDetailWords.specification : '', workDetailWords.workdir].filter(Boolean);
  // Every check on the latest version passed and nobody has closed it: confirming is the reader's next step.
  const readyToConfirm = !closed && !!task.version && version === task.version && workAllPassed(workChecks(data, item, task.version));
  /**
   * 「更多」: what the place around the board offers, and the two things the page keeps out of the row of buttons.
   * Handing the task on is there because it is not the next step, and cancelling because it cannot be taken back by a
   * slip: what destroys something is never a button beside the one that moves the task on (SPEC-UX4 总规则, 4).
   */
  const offered = host.taskActions?.(task) || [];
  const actions: WorkTaskAction[] = [
    ...offered.filter(action => !action.danger),
    ...(closed ? [] : [{ label: '交给别人', run: () => setPanel('handoff') }, { label: '取消任务', danger: true, run: () => setPanel('cancel') }]),
    ...offered.filter(action => action.danger),
  ];
  // The one filled button of the header is the step the task waits for: the reader's word first, a run next. While a
  // form is open under the buttons, the step is in the form, and no button above it is filled.
  const canStart = !task.active && !closed && (task.failed || (!!item.executor && item.owner?.kind !== 'being' && (task.state === 'queued' || task.state === 'waiting_check')));
  const asking = panel === 'handoff' || panel === 'claim' || panel === 'goal' || panel === 'cancel';
  const lead = asking ? undefined : readyToConfirm ? 'confirm' : canStart ? 'start' : undefined;
  const menuId = `work-task-menu-${item.id}`;
  // No solid step up here: 「更多」 shares the reason's line. A filled button keeps the row it has now (SPEC-UX6 3).
  const park = !lead && !!(task.why || task.closedBy);
  const actionBar = <div className={styles.detailActions}>
    {/* The step the line above names, where it is named. The same button stays under the checks, where it is earned. */}
    {readyToConfirm && <button type="button" className={lead === 'confirm' ? styles.primary : undefined} disabled={board.busy} onClick={() => void board.complete(task)}>确认完成</button>}
    {item.closed && <button type="button" disabled={board.busy} onClick={() => void board.reopen(item.id)}>重新打开</button>}
    {canStart && <button type="button" className={lead === 'start' ? styles.primary : undefined}
      title={!item.criteria?.length ? '还没有检查项，不能开工。先在「验收标准」里加一条。' : task.rounds ? '用同一个任务再派一次执行，负责人不变。「接手」是把负责人换成你。' : undefined}
      disabled={board.busy || !item.criteria?.length || (board.mode === 'live' && !board.sceneId)} onClick={() => void board.start(task)}>{workStartButton(!!task.rounds)}</button>}
    {!closed && item.owner?.kind !== 'human' && <button type="button" onClick={() => setPanel(panel === 'claim' ? undefined : 'claim')}>接手</button>}
    {!!actions.length && <>
      <button type="button" className={`${styles.link} ${styles.menuTrigger}`} popoverTarget={menuId} aria-haspopup="menu">更多</button>
      <div id={menuId} className={styles.menu} popover="auto" role="menu" aria-label="更多任务操作"
        onClick={event => { if ((event.target as HTMLElement).closest('button')) event.currentTarget.hidePopover(); }}>
        {actions.map(action => <button key={action.label} type="button" role="menuitem" data-danger={action.danger || undefined} onClick={action.run}>{action.label}</button>)}
      </div>
    </>}
  </div>;
  const closedLine = task.closedBy ? <p className={styles.why}>{task.closedBy}{item.closed?.reason ? `：${item.closed.reason}` : ''}
    <span className={styles.meta}> · {workClock(item.closed!.at)} · 觉得不对可以重新打开</span></p> : null;
  const settings = host.taskSettings?.(task);
  const submit = (event: FormEvent, value: string, send: (text: string) => Promise<boolean>, clear: () => void) => {
    event.preventDefault();
    if (value.trim() && !board.busy) void send(value.trim()).then(sent => { if (sent) clear(); });
  };
  const decisionBlock = !!decisions.length && <Section id="decision" title="决定" subtitle="要你来定的事。选了才会接着往下做。">
    {decisions.map(decision => <WorkDecisionCard key={decision.id} decision={decision} busy={board.busy} told={workTold(data.events, decision)} toldName={toldName}
      anchor={decision.id === firstOpen ? 'work-open-decision' : undefined}
      startedWith={decision.withdrawnBy === 'started' ? startedWith(decision.id) : undefined}
      onDecide={choice => void board.decide(decision, choice)} onDefer={(why, reviewAt) => void board.defer(decision, why, reviewAt)} />)}
  </Section>;

  const eventLine = (event: typeof events[number]) => {
    const mine = event.actor.kind === 'human', read = readAt(event), words = workEventWords(event, data);
    return <li key={event.id} data-unread={!read || undefined}>
      <time dateTime={new Date(event.at).toISOString()}>{workClock(event.at)}</time>
      <div>
        <p><strong>{words.who}</strong>：{words.title}</p>
        {words.detail && <p className={styles.eventDetail}>{words.detail}</p>}
        {words.said && <WorkSaid said={words.said} />}
        {words.more && <WorkMore text={words.more} />}
        <p className={styles.eventMeta}>
          <span className={styles.source}>{workSourceLabels[event.source]}</span>
          <span className={styles.readMark} aria-hidden="true">{read ? '✓' : '○'}</span>
          <span>{mine ? (read ? `对方已读 ${workClock(read)}` : '已发出 · 未读') : read ? `你已读 ${workClock(read)}` : '未读'}</span>
        </p>
      </div>
    </li>;
  };
  const earlier = events.length > 12 ? events.slice(0, -12) : [];
  const recentEvents = earlier.length ? events.slice(-12) : events;
  return <article className={styles.detail} aria-labelledby="work-task-title">
    <header className={styles.detailHead} data-screen="task">
      <h2 id="work-task-title" tabIndex={-1}>{item.title}</h2>
      <div className={styles.detailFacts}>
        <WorkStateMark state={task.state} label={task.label} />
        <WorkOwnerButton task={task} always onClick={() => setPanel(panel === 'handoff' ? undefined : 'handoff')} />
        <span className={styles.meta}>最后动作 {workClock(task.lastActionAt)}{task.rounds > 0 ? ` · 已经跑了 ${task.rounds} 轮` : ''}</span>
        {/* The goal is the task's own, whatever project it is done in, or none. */}
        {(!!goals.length || host.newGoal) && <button type="button" className={styles.link}
          aria-expanded={panel === 'goal'} onClick={() => setPanel(panel === 'goal' ? undefined : 'goal')}>{task.goal ? '换目标…' : '归到一个目标…'}</button>}
      </div>
      {task.why && <WorkWhy task={task} page aside={park ? actionBar : undefined} onOpenDecision={firstOpen ? focusOpenDecision : undefined} />}
      {closedLine && (park && !task.why ? <div className={styles.whyRow}>{closedLine}{actionBar}</div> : closedLine)}
      {!park && actionBar}
      {(panel === 'handoff' || panel === 'claim') && <WorkHandoffPanel key={panel} task={task} people={data.people} busy={board.busy} claim={panel === 'claim'}
        onClose={() => setPanel(undefined)}
        onSubmit={(person, why) => void board.setOwner(item.id, person, why).then(done => { if (done) setPanel(undefined); })} />}
      {panel === 'goal' && <form className={styles.panel} role="dialog" aria-label={`把「${item.title}」归到一个目标`}
        onKeyDown={event => { if (event.key === 'Escape') setPanel(undefined); }}
        onSubmit={event => {
          event.preventDefault();
          if (!above && goalId !== item.goalId && !board.busy) void board.setGoal(task, goalId).then(done => { if (done) setPanel(undefined); });
        }}>
        {above ? <p className={styles.panelLead}>这是「{above.item.title}」下面的子任务，跟它同一个目标。要换目标，改上面那个任务的，这个会跟着改。</p>
          : <>
            <p className={styles.panelLead}>目标说的是为什么做这个任务，和它在哪个项目里做没有关系：项目不动。它下面没结束的子任务会跟着一起改。</p>
            {goals.length ? <label>哪个目标
              <select autoFocus value={goalId} disabled={board.busy} onChange={event => setGoalId(event.target.value)}>
                {goals.map(goal => <option key={goal.id} value={goal.id}>{goal.title}{goal.status === 'done' ? '（已做完）' : ''}</option>)}
                <option value="">不属于任何目标</option>
              </select>
            </label> : <p className={styles.hint}>还没有在做的目标。先建一个，再回到这里归进去。</p>}
          </>}
        <div className={styles.panelActions}>
          <button type="button" disabled={board.busy} onClick={() => setPanel(undefined)}>不改了</button>
          {above && <button type="button" onClick={() => board.open(above.item.id)}>打开上面那个任务</button>}
          {!above && host.newGoal && <button type="button" disabled={board.busy} onClick={host.newGoal}>新建目标</button>}
          {!above && !!goals.length && <button type="submit" className={styles.primary} disabled={board.busy || goalId === item.goalId}>{goalId ? '归进去' : '移出目标'}</button>}
        </div>
      </form>}
      {panel === 'cancel' && <form className={styles.panel} role="dialog" aria-label={`取消「${item.title}」`}
        onKeyDown={event => { if (event.key === 'Escape') setPanel(undefined); }}
        onSubmit={event => submit(event, reason, text => board.cancel(item.id, text), () => { setReason(''); setPanel(undefined); })}>
        <label>为什么取消（必填）
          <input autoFocus value={reason} maxLength={200} disabled={board.busy} onChange={event => setReason(event.target.value)} />
        </label>
        <div className={styles.panelActions}>
          <button type="button" disabled={board.busy} onClick={() => setPanel(undefined)}>不取消了</button>
          <button type="submit" data-danger disabled={board.busy || !reason.trim()}>取消这个任务</button>
        </div>
      </form>}
    </header>

    {waitingAside && <p className={styles.hint}>{waitingAside}</p>}

    {firstOpen && decisionBlock}

    {!!task.version && <WorkAccept key={`${item.id}:${version}`} task={task} checks={workChecks(data, item, version)} version={version} busy={board.busy}
      delivery={shown && { by: shown.by, at: shown.at }} files={files} links={item.artifacts} conclusion={conclusion} below={below}
      versions={versions} closedNote={closedNote} canHandBack={canStart}
      onJudge={(check, result, evidence) => board.judge(item.id, check.criterion, check.index, version, result, evidence)}
      onComplete={() => board.complete(task)} onHandBack={() => void board.start(task)}
      onVersion={next => setViewing({ id: item.id, version: next })} />}

    <Section id="what" title="要做什么" action={!closed && panel !== 'edit' &&
      <button type="button" className={styles.link} onClick={() => setPanel('edit')}>改一改</button>}>
      {panel === 'edit' && <form className={styles.panel} aria-label="改「要做什么」" onKeyDown={event => { if (event.key === 'Escape') setPanel(undefined); }}
        onSubmit={event => {
          event.preventDefault();
          if (draft.title.trim() && !board.busy) void board.edit(task, {
            title: draft.title.trim(), goal: draft.goal.trim(), specification: draft.specification.trim(),
            nonGoals: draft.nonGoals.split('\n').map(value => value.trim()).filter(Boolean),
            ...(draft.workdir !== workdirChoice(item) ? { workdir: draft.workdir } : {}),
          }).then(saved => { if (saved) setPanel(undefined); });
        }}>
        <label>标题<input autoFocus required maxLength={200} value={draft.title} disabled={board.busy} onChange={event => setDraft({ ...draft, title: event.target.value })} /></label>
        <label>目标<textarea rows={2} value={draft.goal} disabled={board.busy} onChange={event => setDraft({ ...draft, goal: event.target.value })} /></label>
        <label>非目标（每行一条）<textarea rows={2} value={draft.nonGoals} disabled={board.busy} onChange={event => setDraft({ ...draft, nonGoals: event.target.value })} /></label>
        <label>补充说明<textarea rows={3} value={draft.specification} disabled={board.busy} onChange={event => setDraft({ ...draft, specification: event.target.value })} /></label>
        <label>工作目录<select value={draft.workdir} disabled={board.busy} onChange={event => setDraft({ ...draft, workdir: event.target.value })}>
          {!draft.workdir && <option value="">没有指定</option>}
          {data.projects.map(project => <option key={project.id} value={`project:${project.id}`}>{project.name} · {project.directory}</option>)}
          <option value="isolated">每次执行单独开一个空目录</option>
          <option value="none">不需要目录</option>
        </select></label>
        {!!item.runIds.length && <p className={styles.hint}>已经执行过的任务不能换到另一个项目的目录；可以改成单独的空目录，或不需要目录。</p>}
        <p className={styles.hint}>标准不在这里改：它只能加，不能改。</p>
        <div className={styles.panelActions}>
          <button type="button" disabled={board.busy} onClick={() => setPanel(undefined)}>不改了</button>
          <button type="submit" className={styles.primary} disabled={board.busy || !draft.title.trim()}>存下来</button>
        </div>
      </form>}
      <dl className={styles.what}>
        {/* An empty field says what it is for and how to fill it, or is not there: what the task is not for needs no line when nobody wrote any (SPEC-UX4 9). */}
        <div><dt>目标</dt><dd>{item.goal || item.description || <span className={styles.unwritten}>没写这件事是为了什么。补一句，Being 判断做到哪算完时会用它。
          {!closed && panel !== 'edit' && <button type="button" className={styles.link} onClick={() => setPanel('edit')}>补一句</button>}</span>}</dd></div>
        <div><dt>{workDetailWords.doneBy}</dt><dd>
          {task.version ? <p>{workDetailWords.seeAbove(item.criteria?.length || 0)}</p>
            : item.criteria?.length ? <ol className={styles.criteria}>{item.criteria.map((row, index) => <li key={row.id}><strong>第 {index + 1} 条</strong> {row.text}</li>)}</ol>
            : item.acceptanceCriteria?.length ? <>
              <ul>{item.acceptanceCriteria.map((value, index) => <li key={index}>{value}</li>)}</ul>
              <p className={styles.hint}>这几条是旧格式，没有编号，不能逐条检查。把要检查的在下面重新加一遍。</p>
            </> : <p className={styles.empty}>还没写。没有标准，之后就没法逐条检查——在下面加第一条。</p>}
          {!closed && !adding && <button type="button" className={styles.link} onClick={() => setAdding(true)}>{workDetailWords.addCriterion}</button>}
          {!closed && adding && <form className={styles.inline} onSubmit={event => submit(event, criterion, text => board.addCriterion(item.id, text), () => { setCriterion(''); setAdding(false); })}>
            <input aria-label="加一条标准" autoFocus value={criterion} maxLength={300} disabled={board.busy} placeholder="加一条：做到什么才算完" onChange={event => setCriterion(event.target.value)} />
            <button type="submit" disabled={board.busy || !criterion.trim()}>{workHomeWords.goalDraft.another(item.criteria?.length || 0)}</button>
          </form>}
          {!closed && adding && <p className={styles.hint}>{workDetailWords.criteriaFrozen}</p>}
        </dd></div>
      </dl>
      <details className={styles.fold}>
        <summary>{workDetailWords.more(moreBits)}</summary>
        {!!item.nonGoals?.length && <div><strong>非目标</strong><ul>{item.nonGoals.map((value, index) => <li key={index}>{value}</li>)}</ul></div>}
        {item.specification && <p><strong>补充说明</strong>：{item.specification}</p>}
        <p><strong>工作目录</strong>：{item.workdirPolicy === 'none' ? '不需要目录。' : item.workdirPolicy === 'isolated' ? '每次执行单独开一个空目录。'
          : task.project ? `${task.project.name} · ${task.project.directory}` : '没有指定。'}</p>
      </details>
    </Section>

    {!firstOpen && decisionBlock}

    <details className={styles.fold} onToggle={event => setProcessOpen(event.currentTarget.open)}>
      <summary>{workDetailWords.process(events.length, task.rounds, unreadByYou.length)}</summary>
    <section className={styles.section} aria-label="动态" data-section="events">
      {events.length ? <ol className={styles.events}>
        {!!earlier.length && <li className={styles.eventEarlier}><details>
          <summary>更早的 {earlier.length} 条动态</summary>
          <ol className={styles.events}>{earlier.map(eventLine)}</ol>
        </details></li>}
        {recentEvents.map(eventLine)}
      </ol> : <p className={styles.empty}>还没有发生什么。有人动了这个任务，这里会多一行。</p>}
      {!!item.notes.length && !events.length && <details className={styles.checkHistory}>
        <summary>更早的留言（{item.notes.length}，当时没有记来源）</summary>
        {item.notes.map((entry, index) => <p key={index} className={styles.evidence}>{entry.text}<span className={styles.meta}> · {workClock(entry.at)}</span></p>)}
      </details>}
      <form className={styles.inline} onSubmit={event => submit(event, note, text => board.addNote(item.id, text), () => setNote(''))}>
        <input id="work-task-note" aria-label="留言" value={note} maxLength={2000} disabled={board.busy} placeholder="留一句话给接手的人" onChange={event => setNote(event.target.value)} />
        <button type="submit" disabled={board.busy || !note.trim()}>留言</button>
      </form>
    </section>

    <section className={styles.section} aria-label="这一路做过什么" data-section="history">
      {item.runIds.length ? <div className={styles.rounds} data-testid="work-rounds">
        {item.runIds.map((id, index) => {
          const run = data.runs.find(row => row.id === id);
          const records = (item.executions || []).filter(row => row.taskId === id);
          const execution = records.find(row => !row.late) || records[0];
          // A round the Being did itself has no executor record, and a lost one is over whatever its executor still shows.
          const outcome = workSelfRun(id) ? workSelfRoundEnd(execution)
            : execution?.lost ? '执行器失联，按没做成算' : workRunOutcome(run, execution?.deliveryVersion);
          // What the executor said when the round failed. Its own record of the run may not have it; the task service kept it with the round.
          // Why it failed is the task service's mark on the round, where it has one: nothing an executor said is read for that.
          const error = run?.error || execution?.error;
          // A round that was called lost before the mark was written (S7c) has none, and is the same thing.
          const words = workFailureWords(error, execution?.failure || (execution?.lost ? { kind: 'executor_unreachable' } : undefined));
          return <details key={id}>
            <summary><strong>第 {index + 1} 轮</strong>
              <span>{nameOf(workSelfRun(id) ? workSelfExecutor : run?.executor || execution?.executor || '')}</span>
              <span>{run ? `${workClock(run.createdAt)} 开始` : execution ? workClock(execution.at) : ''}</span>
              <span>{outcome}</span>
            </summary>
            {execution?.sideEffectsMayRemain && <p className={styles.eventDetail}>{workMayStillRun}</p>}
            {execution?.lost && records.some(row => row.late) && <p className={styles.meta}>判失联以后它又交回了结果。任务状态没有因此改变，交回的内容在「动态」里。</p>}
            {words.plain && <p className={styles.eventDetail}><WorkFailureLine words={words} page /></p>}
            {words.said && <WorkSaid said={words.said} />}
            {words.more && <WorkMore text={words.more} />}
            {run?.turns !== undefined && <p className={styles.meta}>来回了 {run.turns} 次{run.endedAt ? ` · ${workClock(run.endedAt)} 结束` : ''}</p>}
            {!!execution?.files?.length && <ul className={styles.files}>{execution.files.map(file => <li key={file.source}><strong title={file.name}>{file.name}</strong><span className={styles.meta} title={file.path}>{file.path}</span></li>)}</ul>}
            {host.openRun && run && board.mode === 'live' ? <button type="button" className={styles.link} onClick={() => host.openRun!(id)}>打开这次执行的对话</button>
              : !workSelfRun(id) && <p className={styles.meta}>{board.mode === 'sample' ? '样例任务没有对话记录可以打开。' : '这次执行的对话还没同步过来，过一会儿再点开。'}</p>}
          </details>;
        })}
      </div> : <p className={styles.empty}>还没有执行过。{item.executor ? '执行器开始做以后，每一轮会在这里留一行。'
        : item.owner && item.owner.kind !== 'unclaimed' ? `现在由${workOwnerLabel(item.owner)}负责，还没有派给执行器。`
          : '这个任务还在待认领：没有人负责，也没有派给执行器。在上面点「接手」自己来，或在「更多」里点「交给别人」。'}</p>}
      {(item.ownerHistory?.length || 0) > 1 && <p className={styles.meta}>换过 {item.ownerHistory!.length - 1} 次负责人：{item.ownerHistory!.map(owner => workOwnerLabel(owner)).join(' → ')}</p>}
    </section>
    </details>
    {!processOpen && unreadLine && <p className={styles.hint}>{unreadLine.who}：{unreadLine.title}</p>}

    {settings && <details className={styles.settings}><summary>更多设置</summary>{settings}</details>}
  </article>;
}
