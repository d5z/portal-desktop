import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Icon } from '../../shared/icons/icon';
import { Dialog } from '../../shared/components/dialog';
import { workGoalNeedsConclusion, type WorkGoal, type WorkGoalFields, type WorkGoalOwnerDraft } from '../../../shared/work';
import type { WorkModel } from '../models/work';
import { workBeingName, workGoalTold, workLookTogether, workOwnerLabel, workToldText, workToldWhy, type WorkTaskView } from '../models/work-board';
import type { WorkEvent } from '../models/work-view';
import styles from './work.module.scss';

/**
 * How far a goal's tasks are, in one sentence. A count of nothing is left out. With every count at nothing, a goal that
 * has tasks is done with them, and a goal that has none says so (SPEC-UX4 8).
 */
export function workGoalPace(counts: { doing: number; waiting_you: number; waiting_check: number }, tasks: number) {
  const parts = [
    counts.doing ? `${counts.doing} 件在做` : '',
    counts.waiting_you ? `${counts.waiting_you} 件等你` : '',
    counts.waiting_check ? `${counts.waiting_check} 件等你检查` : '',
  ].filter(Boolean);
  return parts.join(' · ') || (tasks ? '这个目标下的事都做完了' : '还没有任务');
}

const blank = (): { id: string; fields: WorkGoalFields; version?: number } => ({ id: '', fields: { title: '', outcome: '', acceptanceCriteria: [], status: 'active' } });
const said = ({ title, outcome, acceptanceCriteria }: WorkGoal) => ({ title, outcome, acceptanceCriteria });

/** The three lists use the latest action on the goal or one of its tasks, newest first. */
export function workGoalSections(goals: readonly WorkGoal[], tasks: readonly WorkTaskView[]) {
  const lastAction = (goal: WorkGoal) => Math.max(goal.updatedAt, ...tasks.filter(task => task.goal?.id === goal.id).map(task => task.lastActionAt));
  const newest = (a: WorkGoal, b: WorkGoal) => lastAction(b) - lastAction(a);
  return {
    advancing: goals.filter(goal => goal.status === 'active' && !goal.archivedAt).sort(newest),
    completed: goals.filter(goal => goal.status === 'done' && !goal.archivedAt).sort(newest),
    archived: goals.filter(goal => !!goal.archivedAt).sort(newest),
  };
}

/**
 * The goals, one at a time: what it is for, what came of it, and the tasks under it.
 *
 * A task is under a goal because it names it, wherever it is done. So the tasks are listed by the directory they are
 * done in only to be found, with the ones that have none in a list of their own. A directory can give a goal to the
 * tasks that are made in it, and is listed for that before it has any.
 *
 * A goal is marked done with one sentence on what came of it, and not without: that sentence is what the goal leaves.
 */
export function WorkGoalsPanel({ work, creating = false, being, tasks, events = [], openProject, openTask, addDirectory, discuss, toastError }: {
  work: WorkModel;
  /** Open with a blank goal to fill in: the reader came here to make one. */
  creating?: boolean;
  /** This page's Being, so the handoff and the new-goal choice say the display name. */
  being?: { id?: string; display?: string };
  openProject: (id: string) => void;
  openTask: (id: string) => void;
  tasks: readonly WorkTaskView[];
  /** Updates the page can read a 「已告诉 Being」 line from. */
  events?: readonly WorkEvent[];
  addDirectory: (goalId: string) => void;
  discuss: (goal?: WorkGoal) => void;
  toastError: (error: unknown) => void;
}) {
  const sections = useMemo(() => workGoalSections(work.goals, tasks), [work.goals, tasks]);
  const goal = work.goal || (!work.goalId ? sections.advancing[0] || sections.completed[0] || sections.archived[0] : undefined);
  const dialog = useRef<HTMLDialogElement>(null);
  const [editor, setEditor] = useState(creating ? blank : undefined);
  /** The conclusion being written to mark the goal done. */
  const [closing, setClosing] = useState<string>();
  const [projectId, setProjectId] = useState('');
  const [busy, setBusy] = useState(false);
  const [handing, setHanding] = useState(false);
  const [who, setWho] = useState<WorkGoalOwnerDraft['kind']>('unclaimed');
  const [archivedNotice, setArchivedNotice] = useState('');
  const [deleting, setDeleting] = useState<{ goal: WorkGoal; refused?: string }>();
  const asking = !!editor || closing !== undefined;
  const beingLabel = workBeingName(being?.display);
  const beingOwner: WorkGoalOwnerDraft = { kind: 'being', ...(being?.id ? { id: being.id } : {}), display: beingLabel };
  useEffect(() => {
    if (asking) dialog.current?.showModal();
    else dialog.current?.close();
  }, [asking]);

  const begin = (existing?: WorkGoal) => {
    setEditor(existing ? { id: existing.id, version: existing.version, fields: {
      ...said(existing), status: existing.status, ...(existing.conclusion ? { conclusion: existing.conclusion } : {}),
    } } : blank());
  };
  const update = (fields: Partial<WorkGoalFields>) => setEditor(current => current && { ...current, fields: { ...current.fields, ...fields } });
  const perform = async (operation: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try { await operation(); }
    catch (error) { toastError(error); }
    finally { setBusy(false); }
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (editor) void perform(async () => {
      const owner: WorkGoalOwnerDraft | undefined = editor.id ? undefined : who === 'being' ? beingOwner : who === 'human' ? { kind: 'human', display: '你' } : { kind: 'unclaimed' };
      await work.saveGoal(editor.id, { ...editor.fields, ...(owner ? { owner } : {}) }, editor.version);
      setEditor(undefined);
    });
  };
  const close = (event: FormEvent) => {
    event.preventDefault();
    if (goal && closing?.trim()) void perform(async () => {
      await work.saveGoal(goal.id, { ...said(goal), status: 'done', conclusion: closing.trim() }, goal.version);
      setClosing(undefined);
    });
  };
  const archive = (row: WorkGoal, archived: boolean) => void perform(async () => {
    await work.archiveGoal(row.id, archived);
    setArchivedNotice(archived ? row.id : '');
    setDeleting(undefined);
  });
  const askDelete = (row: WorkGoal) => {
    if (!tasks.some(task => task.goal?.id === row.id)) { setDeleting({ goal: row }); return; }
    void perform(async () => {
      try { await work.deleteGoal(row.id); }
      catch (error) { setDeleting({ goal: row, refused: (error as Error).message }); }
    });
  };
  const confirmDelete = () => deleting && void perform(async () => {
    await work.deleteGoal(deleting.goal.id);
    setDeleting(undefined);
  });
  const fields = editor?.fields;
  const counts = (goalId: string) => {
    const rows = tasks.filter(task => task.goal?.id === goalId);
    return {
      doing: rows.filter(task => task.state === 'doing').length,
      waiting_you: rows.filter(task => task.state === 'waiting_you').length,
      waiting_check: rows.filter(task => task.state === 'waiting_check').length,
    };
  };
  const selectedTasks = goal ? tasks.filter(task => task.goal?.id === goal.id) : [];
  // The directories the tasks of the goal are done in, and the ones that give new tasks this goal.
  const places = goal ? work.projects.filter(project => project.goalId === goal.id || selectedTasks.some(task => task.item.projectId === project.id)) : [];
  const nowhere = selectedTasks.filter(task => !places.some(project => project.id === task.item.projectId));
  const available = goal ? work.projects.filter(project => project.goalId !== goal.id) : [];
  const selectedProject = available.find(project => project.id === projectId);
  const rows = (label: string, list: readonly WorkTaskView[]) => !!list.length && <ul className={styles.goalTaskRows} aria-label={label}>{list.map(task =>
    <li key={task.item.id}>
      <button type="button" className={styles.goalTaskTitle} onClick={() => openTask(task.item.id)}>{task.item.title}</button>
      <span className={styles.goalTaskState} data-state={task.state}>{task.label}</span>
    </li>)}</ul>;
  const count = (list: readonly WorkTaskView[]) => list.length ? `${list.length} 个任务，${list.filter(task => task.state === 'done').length} 个已做完` : '';
  const paceOf = (goalId: string) => workGoalPace(counts(goalId), tasks.filter(task => task.goal?.id === goalId && task.state !== 'cancelled').length);
  // One solid button, the step this goal waits for. Every other change is the same text link, and it says 改一改 (SPEC-UX5 3, 4).
  const look = goal ? workLookTogether(goal.owner) : '';
  const told = goal ? workGoalTold(events, goal) : undefined;
  const toldName = goal?.owner.kind === 'being' ? goal.owner.display?.trim() || undefined : undefined;
  const toldWhy = told?.error && toldName ? workToldWhy(told.error, toldName, told.retrying) : undefined;
  const goalMenuId = goal && `work-goal-menu-${goal.id}`;
  const actions = <div className={styles.goalActions}>
    {!goal && <>
      <button type="button" className={styles.primaryButton} aria-haspopup="dialog" onClick={() => { setWho('unclaimed'); begin(); }}>新建目标</button>
      <button type="button" className={styles.secondaryButton} onClick={() => discuss()}>让 Being 建目标</button>
    </>}
    {goal?.archivedAt && <>
      <button type="button" className={styles.primaryButton} disabled={busy} onClick={() => archive(goal, false)}>取消归档</button>
      <button type="button" className={styles.textButton} onClick={() => discuss(goal)}>{look}</button>
    </>}
    {goal?.status === 'active' && !goal.archivedAt && <>
      <button type="button" className={styles.primaryButton} aria-haspopup="dialog" onClick={() => setClosing('')}>标记完成</button>
      <button type="button" className={styles.textButton} aria-haspopup="dialog" onClick={() => begin(goal)}>改一改</button>
      <button type="button" className={styles.textButton} onClick={() => discuss(goal)}>{look}</button>
    </>}
    {goal?.status === 'done' && !goal.archivedAt && <>
      <button type="button" className={styles.primaryButton} onClick={() => discuss(goal)}>{look}</button>
      <button type="button" className={styles.textButton} disabled={busy}
        onClick={() => void perform(() => work.saveGoal(goal.id, { ...said(goal), status: 'active' }, goal.version))}>重新打开</button>
      <button type="button" className={styles.textButton} aria-haspopup="dialog" onClick={() => begin(goal)}>改一改</button>
    </>}
    {goal && !goal.archivedAt && <>
      <button type="button" className={styles.goalMore} popoverTarget={goalMenuId} aria-haspopup="menu" aria-label="更多目标操作">⋯</button>
      <div id={goalMenuId} className={styles.goalMenu} popover="auto" role="menu" aria-label="更多目标操作"
        onClick={event => { if ((event.target as HTMLElement).closest('button')) event.currentTarget.hidePopover(); }}>
        <button type="button" role="menuitem" disabled={busy} onClick={() => archive(goal, true)}>归档</button>
        <button type="button" role="menuitem" disabled={busy} data-danger onClick={() => askDelete(goal)}>删除</button>
      </div>
    </>}
  </div>;
  const options = (rows: readonly WorkGoal[]) => rows.map(row => <option key={row.id} value={row.id}>{row.title}</option>);
  const railRows = (rows: readonly WorkGoal[], archived = false) => <ul>{rows.map(row => {
    const state = archived ? '已归档' : row.status === 'done' ? '已做完' : paceOf(row.id);
    return <li key={row.id}>
      <button type="button" className={styles.goalRailRow} aria-current={goal?.id === row.id ? 'page' : undefined}
        aria-label={`${row.title}，${state}`}
        onClick={() => { setProjectId(''); setHanding(false); work.openGoals(row.id); }}>
        <strong>{row.title}</strong>
        {row.outcome && <small>{row.outcome}</small>}
        <span className={styles.goalRailCounts} aria-hidden="true">{state}</span>
      </button>
    </li>;
  })}</ul>;
  return <section className={`${styles.itemsPanel} ${styles.goalPanel}`} aria-label="目标">
    {!!work.goals.length && <label className={styles.goalPicker}>目标
      <select value={goal?.id || ''} aria-label="切换目标" onChange={event => { setProjectId(''); work.openGoals(event.target.value); }}>
        {!!sections.advancing.length && <optgroup label="在推进的">{options(sections.advancing)}</optgroup>}
        {!!sections.completed.length && <optgroup label={`已做完（${sections.completed.length}）`}>{options(sections.completed)}</optgroup>}
        {!!sections.archived.length && <optgroup label={`已归档（${sections.archived.length}）`}>{options(sections.archived)}</optgroup>}
      </select>
    </label>}
    <div className={styles.goalSplit}>
      {!!work.goals.length && <nav className={styles.goalRail} aria-label="目标列表">
        {!!sections.advancing.length && <section className={styles.goalRailSection}><h2>在推进的</h2>{railRows(sections.advancing)}</section>}
        {!!sections.completed.length && <details className={styles.goalRailSection}>
          <summary>已做完（{sections.completed.length}）</summary>{railRows(sections.completed)}
        </details>}
        {!!sections.archived.length && <details className={styles.goalRailSection}>
          <summary>已归档（{sections.archived.length}）</summary>{railRows(sections.archived, true)}
        </details>}
      </nav>}
      <div className={styles.goalContent}>
        {!goal && (work.goalId
          ? <p role="alert" className={styles.itemError}>找不到这个目标：它可能已被删除。点左上角的返回，回到目标列表。</p>
          : work.goals.length ? null
            : <><p className={styles.hint}>还没有目标。点「新建目标」写第一个；不需要的话，直接回任务列表派任务。</p>{actions}</>)}
        {goal ? <>
          {archivedNotice === goal.id && <p className={styles.goalArchivedNotice} role="status">已归档。<button type="button" className={styles.textButton} disabled={busy} onClick={() => archive(goal, false)}>撤销</button></p>}
          <section className={styles.goalOverview} aria-label="目标总览">
            {/* What came of it is the first thing a done goal says, in the size of the text and never folded. */}
            {goal.conclusion && <p className={styles.goalConclusion}><strong>结论</strong>{goal.conclusion}</p>}
            <header className={styles.goalToolbar} data-screen="goal">
              <h2 className={styles.goalHeading}>{goal.title}{goal.archivedAt && <small className={styles.goalArchivedTag}>已归档</small>}</h2>
              {!handing && actions}
              <p className={styles.goalFacts}>
                <span>{goal.status === 'done' ? '已做完' : '在推进'}{goal.version > 1 ? `第 ${goal.version} 版` : ''}</span>
                {' · '}
                <span>负责人 {workOwnerLabel(goal.owner)}{!goal.archivedAt && <>（<button type="button" className={styles.textButton} aria-expanded={handing} onClick={() => setHanding(open => !open)}>{handing ? '不改了' : '改'}</button>）</>}</span>
                {' · '}
                <span>{paceOf(goal.id)}</span>
                {told && <>{' · '}<span role="status">{workToldText(told, toldName)}</span></>}
              </p>
              {handing && <form className={styles.goalAttach} aria-label={`交接「${goal.title}」`} onSubmit={event => {
                event.preventDefault();
                const owner: WorkGoalOwnerDraft = who === 'being' ? beingOwner : who === 'human' ? { kind: 'human', display: '你' } : { kind: 'unclaimed' };
                void perform(async () => {
                  await work.saveGoal(goal.id, { ...said(goal), status: goal.status, ...(goal.conclusion ? { conclusion: goal.conclusion } : {}), owner }, goal.version);
                  setHanding(false);
                });
              }}>
                <label>交给谁
                  <select value={who} disabled={busy} onChange={event => setWho(event.target.value as WorkGoalOwnerDraft['kind'])}>
                    <option value="human">我自己</option>
                    <option value="being">{beingLabel}</option>
                    <option value="unclaimed">先放着</option>
                  </select>
                </label>
                <button type="submit" className={styles.primaryButton} disabled={busy || who === goal.owner.kind}>交接</button>
              </form>}
            </header>
            {toldWhy && <details>
              <summary>{toldWhy.summary}</summary>
              <p>{toldWhy.text}</p>
              {toldWhy.action && <p>{toldWhy.action}</p>}
            </details>}
            {goal.outcome && <p className={styles.itemDescription}>{goal.outcome}</p>}
            {!!goal.acceptanceCriteria.length && <><h3>怎么算达成</h3><ul>{goal.acceptanceCriteria.map((value, index) => <li key={index}>{value}</li>)}</ul></>}
            {goal.history.length > 1 && <details className={styles.planHistory}>
              <summary>之前的版本</summary>
              {goal.history.slice(0, -1).reverse().map(version => <details key={version.version}>
                <summary>第 {version.version} 版 · {version.title}</summary>
                {version.conclusion && <p className={styles.itemDescription}>当时的结论：{version.conclusion}</p>}
                {version.outcome && <p className={styles.itemDescription}>{version.outcome}</p>}
                {!!version.acceptanceCriteria.length && <ul>{version.acceptanceCriteria.map((value, index) => <li key={index}>{value}</li>)}</ul>}
              </details>)}
            </details>}
          </section>
          <section className={styles.goalProjects} aria-label="目标下的项目和任务">
            <header><h2>项目与任务</h2>{goal.status === 'active' && !goal.archivedAt && <button type="button" disabled={work.addingProject} onClick={() => addDirectory(goal.id)}>
              <Icon name="chat-plus" width="14" height="14" />{work.addingProject ? '正在添加…' : '添加项目目录'}
            </button>}</header>
            {places.length || nowhere.length ? <ul className={styles.goalRows}>
              {places.map(project => {
                const projectTasks = selectedTasks.filter(task => task.item.projectId === project.id);
                return <li key={project.id} className={styles.goalProjectGroup}>
                  <div className={styles.goalProjectRow}>
                    <button type="button" className={styles.goalRowTitle} title={project.directory} onClick={() => openProject(project.id)}>
                      <Icon name="lucide-folder" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" /><span>{project.name}</span>
                    </button>
                    {count(projectTasks) && <span>{count(projectTasks)}</span>}
                  </div>
                  {project.goalId === goal.id && goal.status === 'active' && !goal.archivedAt && <p className={styles.goalDefault}>在这个目录里新建的任务，默认归到这个目标。</p>}
                  {rows(`${project.name} 的任务`, projectTasks)}
                </li>;
              })}
              {!!nowhere.length && <li className={styles.goalProjectGroup}>
                <div className={styles.goalProjectRow}><div className={styles.goalRowTitle}>不在项目目录里做的</div><span>{count(nowhere)}</span></div>
                {rows('不在项目目录里做的任务', nowhere)}
              </li>}
            </ul> : <p className={styles.hint}>{goal.status === 'active' && !goal.archivedAt ? '还没有任务。在对话里跟 Being 说要做什么，或点『在这件事下加一项』。' : '还没有任务。'}</p>}
            {goal.status === 'active' && !goal.archivedAt && !!available.length && <form className={styles.goalAttach} onSubmit={event => {
              event.preventDefault();
              if (selectedProject) void perform(async () => { await work.linkProject(selectedProject.id, goal.id); setProjectId(''); });
            }}>
              <select aria-label="已有项目" value={selectedProject?.id || ''} onChange={event => setProjectId(event.target.value)}>
                <option value="">选择已有项目</option>
                {available.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
              </select>
              <button type="submit" disabled={busy || !selectedProject}>关联项目</button>
              <small>关联以后，这个目录里新建的任务默认归到这个目标；目录里没结束、还不属于任何目标的任务也一起归进来，已经在别的目标下的不动。</small>
            </form>}
          </section>
        </> : null}
      </div>
    </div>
    <dialog ref={dialog} className={styles.itemDialog} aria-labelledby={fields ? 'work-goal-editor-title' : 'work-goal-close-title'}
      onCancel={event => { event.preventDefault(); if (!busy) { setEditor(undefined); setClosing(undefined); } }}>
      {fields && <form className={`dialog-form ${styles.itemEditor}`} onSubmit={save}>
        <header className="dialog-heading"><h2 id="work-goal-editor-title">{editor.id ? '改一改' : '新建目标'}</h2></header>
        <div className={`dialog-body ${styles.itemEditorBody}`}>
          <label>标题<input autoFocus required maxLength={200} value={fields.title} onChange={event => update({ title: event.target.value })} /></label>
          <label>预期结果<textarea rows={3} value={fields.outcome} onChange={event => update({ outcome: event.target.value })} /></label>
          <label>怎么算达成<textarea rows={3} placeholder="每行一条" value={fields.acceptanceCriteria.join('\n')}
            onChange={event => update({ acceptanceCriteria: event.target.value.split('\n') })} /></label>
          {!editor.id && <fieldset className={styles.who}>
            <legend>谁来推进</legend>
            <label><input type="radio" name="goal-who" checked={who === 'human'} onChange={() => setWho('human')} />我</label>
            <label><input type="radio" name="goal-who" checked={who === 'being'} onChange={() => setWho('being')} />{beingLabel}</label>
            <label><input type="radio" name="goal-who" checked={who === 'unclaimed'} onChange={() => setWho('unclaimed')} />先放着</label>
          </fieldset>}
          {fields.status === 'done' && <label>结论<textarea rows={3} required value={fields.conclusion || ''} onChange={event => update({ conclusion: event.target.value })} /></label>}
        </div>
        <footer className="dialog-footer">
          <div className={styles.itemActions}>
            <button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => setEditor(undefined)}>取消</button>
            <button type="submit" className={styles.primaryButton} disabled={busy || !fields.title.trim() || (fields.status === 'done' && !fields.conclusion?.trim())}>{editor.id ? '保存修改' : '创建目标'}</button>
          </div>
        </footer>
      </form>}
      {closing !== undefined && goal && <form className={`dialog-form ${styles.itemEditor}`} onSubmit={close}>
        <header className="dialog-heading"><h2 id="work-goal-close-title">标记「{goal.title}」做完</h2></header>
        <div className={`dialog-body ${styles.itemEditorBody}`}>
          <label>结论（必填）<textarea autoFocus required rows={3} maxLength={800} placeholder="成了什么，或者查明了什么" value={closing} onChange={event => setClosing(event.target.value)} /></label>
          <p className={styles.hint}>{workGoalNeedsConclusion}。{selectedTasks.some(task => task.state !== 'done' && task.state !== 'cancelled') && '它下面还有没结束的任务：目标做完以后它们照常进行，但不能再往这个目标下加任务。'}</p>
        </div>
        <footer className="dialog-footer">
          <div className={styles.itemActions}>
            <button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => setClosing(undefined)}>先不标</button>
            <button type="submit" className={styles.primaryButton} disabled={busy || !closing.trim()}>标记完成</button>
          </div>
        </footer>
      </form>}
    </dialog>
    <Dialog className={`utility-dialog ${styles.goalDeleteDialog}`} open={!!deleting} busy={busy}
      aria-labelledby="work-goal-delete-title" onClose={() => setDeleting(undefined)} dismissOnBackdrop>
      {deleting?.refused ? <>
        <h2 id="work-goal-delete-title">这个目标不能删除</h2>
        <p className="utility-subtitle" role="alert">{deleting.refused}</p>
        <div className={styles.deleteActions}>
          <button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => setDeleting(undefined)}>知道了</button>
          <button type="button" className={styles.primaryButton} disabled={busy} onClick={() => archive(deleting.goal, true)}>改为归档</button>
        </div>
      </> : <>
        <h2 id="work-goal-delete-title">删掉「{deleting?.goal.title}」？</h2>
        <p className="utility-subtitle">这个目标没有任务，删了不能恢复。</p>
        <div className={styles.deleteActions}>
          <button type="button" className={styles.secondaryButton} autoFocus disabled={busy} onClick={() => setDeleting(undefined)}>先不删</button>
          <button type="button" className={`${styles.secondaryButton} ${styles.deleteTask}`} disabled={busy} onClick={confirmDelete}>删掉</button>
        </div>
      </>}
    </Dialog>
  </section>;
}
