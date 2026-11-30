import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Icon } from '../../shared/icons/icon';
import type { WorkGoal, WorkGoalFields } from '../../../shared/work';
import type { WorkProject } from '../../../shared/types';
import type { WorkModel } from '../models/work';
import type { WorkTaskView } from '../models/work-board';
import { workUiStates } from '../models/work-view';
import styles from './work.module.scss';

const goalSummaryStates = ['doing', 'waiting_you', 'waiting_check'] as const;

const blank = (): { id: string; fields: WorkGoalFields; version?: number } => ({ id: '', fields: { title: '', outcome: '', acceptanceCriteria: [], status: 'active' } });

export function WorkGoalsPanel({ work, creating = false, projects, tasks, openProject, openTask, addDirectory, discuss, toastError }: {
  work: WorkModel;
  /** Open with a blank goal to fill in: the reader came here to make one. */
  creating?: boolean;
  openProject: (id: string) => void;
  openTask: (id: string) => void;
  projects: Array<WorkProject & { total: number; completed: number }>;
  tasks: readonly WorkTaskView[];
  addDirectory: (goalId: string) => void;
  discuss: (goal?: WorkGoal) => void;
  toastError: (error: unknown) => void;
}) {
  const goal = work.goal || (!work.goalId ? work.goals[0] : undefined);
  const dialog = useRef<HTMLDialogElement>(null);
  const [editor, setEditor] = useState(creating ? blank : undefined);
  const [projectId, setProjectId] = useState('');
  const [busy, setBusy] = useState(false);
  const editing = !!editor;
  useEffect(() => {
    if (editing) dialog.current?.showModal();
    else dialog.current?.close();
  }, [editing]);

  const begin = (existing?: WorkGoal) => {
    setEditor(existing ? { id: existing.id, version: existing.version, fields: {
      title: existing.title, outcome: existing.outcome, acceptanceCriteria: existing.acceptanceCriteria, status: existing.status,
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
      await work.saveGoal(editor.id, editor.fields, editor.version);
      setEditor(undefined);
    });
  };
  const available = work.projects.filter(project => !project.goalId);
  const selectedProject = available.find(project => project.id === projectId);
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
  const selectedCounts = goal ? counts(goal.id) : undefined;
  const actions = <div className={styles.goalActions}>
    <button type="button" className={styles.secondaryButton} onClick={() => discuss(goal)}>{goal ? '让 Being 一起看' : '让 Being 建目标'}</button>
    <button type="button" className={styles.primaryButton} aria-haspopup="dialog" onClick={() => begin(goal)}>
      {goal ? '编辑目标' : '新建目标'}
    </button>
  </div>;
  return <section className={`${styles.itemsPanel} ${styles.goalPanel}`} aria-label="长期目标">
    {!!work.goals.length && <label className={styles.goalPicker}>目标
      <select value={goal?.id || ''} aria-label="切换目标" onChange={event => { setProjectId(''); work.openGoals(event.target.value); }}>
        {work.goals.map(row => <option key={row.id} value={row.id}>{row.title}</option>)}
      </select>
    </label>}
    <div className={styles.goalSplit}>
      {!!work.goals.length && <nav className={styles.goalRail} aria-label="目标列表">
        <h2>目标</h2>
        <ul>{work.goals.map(row => {
          const rowCounts = counts(row.id);
          return <li key={row.id}>
            <button type="button" className={styles.goalRailRow} aria-current={goal?.id === row.id ? 'page' : undefined}
              aria-label={`${row.title}，在做 ${rowCounts.doing} 个，等你 ${rowCounts.waiting_you} 个，等你检查 ${rowCounts.waiting_check} 个`}
              onClick={() => { setProjectId(''); work.openGoals(row.id); }}>
              <strong>{row.title}</strong>
              {row.outcome && <small>{row.outcome}</small>}
              <span className={styles.goalRailCounts} aria-hidden="true">
                {goalSummaryStates.map(state => <span key={state} data-state={state}>
                  {workUiStates[state]} <b>{rowCounts[state]}</b>
                </span>)}
              </span>
            </button>
          </li>;
        })}</ul>
      </nav>}
      <div className={styles.goalContent}>
        {!goal && (work.goalId
          ? <p role="alert" className={styles.itemError}>找不到这个目标：它可能已被删除。点左上角的返回，回到目标列表。</p>
          : work.goals.length ? null
            : <><p className={styles.hint}>还没有长期目标。点「新建目标」写第一个；不需要的话，直接回任务列表派任务。</p>{actions}</>)}
        {goal ? <>
          <section className={styles.goalOverview} aria-label="目标总览">
            <header className={styles.goalToolbar}>
              <div className={styles.goalMeta}><span>{goal.status === 'done' ? '已做完' : '在做'}</span><span>第 {goal.version} 版</span>
                <span className={styles.goalHeadlineCounts} aria-label={`在做 ${selectedCounts!.doing} 个，等你 ${selectedCounts!.waiting_you} 个，等你检查 ${selectedCounts!.waiting_check} 个`}>
                  {goalSummaryStates.map(state => <span key={state} data-state={state}>{workUiStates[state]} {selectedCounts![state]}</span>)}
                </span>
              </div>
              {actions}
            </header>
            {goal.outcome && <p className={styles.itemDescription}>{goal.outcome}</p>}
            {!!goal.acceptanceCriteria.length && <><h3>怎么算达成</h3><ul>{goal.acceptanceCriteria.map((value, index) => <li key={index}>{value}</li>)}</ul></>}
            {goal.history.length > 1 && <details className={styles.planHistory}>
              <summary>之前的版本</summary>
              {goal.history.slice(0, -1).reverse().map(version => <details key={version.version}>
                <summary>第 {version.version} 版 · {version.title}</summary>
                {version.outcome && <p className={styles.itemDescription}>{version.outcome}</p>}
                {!!version.acceptanceCriteria.length && <ul>{version.acceptanceCriteria.map((value, index) => <li key={index}>{value}</li>)}</ul>}
              </details>)}
            </details>}
          </section>
          <section className={styles.goalProjects} aria-label="目标下的项目和任务">
            <header><h2>项目与任务</h2><button type="button" disabled={work.addingProject} onClick={() => addDirectory(goal.id)}>
              <Icon name="chat-plus" width="14" height="14" />{work.addingProject ? '正在添加…' : '添加项目目录'}
            </button></header>
            {projects.length ? <ul className={styles.goalRows}>{projects.map(project => {
              const projectTasks = selectedTasks.filter(task => task.item.projectId === project.id);
              return <li key={project.id} className={styles.goalProjectGroup}>
                <div className={styles.goalProjectRow}>
                  <button type="button" className={styles.goalRowTitle} title={project.directory} onClick={() => openProject(project.id)}>
                    <Icon name="lucide-folder" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" /><span>{project.name}</span>
                  </button>
                  <span>{project.total ? `${project.total} 个任务，${project.completed} 个已做完` : '还没有任务'}</span>
                  <button type="button" aria-label={`在 ${project.name} 里直接开一次执行`} onClick={() => work.startNew(project.id)}>直接开一次执行</button>
                </div>
                {!!projectTasks.length && <ul className={styles.goalTaskRows} aria-label={`${project.name} 的任务`}>{projectTasks.map(task =>
                  <li key={task.item.id}>
                    <button type="button" className={styles.goalTaskTitle} onClick={() => openTask(task.item.id)}>{task.item.title}</button>
                    <span className={styles.goalTaskState} data-state={task.state}>{task.label}</span>
                  </li>)}</ul>}
              </li>;
            })}</ul> : <p className={styles.hint}>这个目标下还没有项目。</p>}
            {!!available.length && <form className={styles.goalAttach} onSubmit={event => {
              event.preventDefault();
              if (selectedProject) void perform(async () => { await work.linkProject(selectedProject.id, goal.id); setProjectId(''); });
            }}>
              <select aria-label="已有项目" value={selectedProject?.id || ''} onChange={event => setProjectId(event.target.value)}>
                <option value="">选择已有项目</option>
                {available.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
              </select>
              <button type="submit" disabled={busy || !selectedProject}>关联项目</button>
            </form>}
          </section>
        </> : null}
      </div>
    </div>
    <dialog ref={dialog} className={styles.itemDialog} aria-labelledby="work-goal-editor-title"
      onCancel={event => { event.preventDefault(); if (!busy) setEditor(undefined); }}>
      {fields && <form className={`dialog-form ${styles.itemEditor}`} onSubmit={save}>
        <header className="dialog-heading"><h2 id="work-goal-editor-title">{editor.id ? '编辑目标' : '新建目标'}</h2></header>
        <div className={`dialog-body ${styles.itemEditorBody}`}>
          <label>标题<input autoFocus required maxLength={200} value={fields.title} onChange={event => update({ title: event.target.value })} /></label>
          <label>预期结果<textarea rows={3} value={fields.outcome} onChange={event => update({ outcome: event.target.value })} /></label>
          <label>怎么算达成<textarea rows={3} placeholder="每行一条" value={fields.acceptanceCriteria.join('\n')}
            onChange={event => update({ acceptanceCriteria: event.target.value.split('\n') })} /></label>
          {!!editor.id && <label>状态<select value={fields.status} onChange={event => update({ status: event.target.value as WorkGoalFields['status'] })}>
            <option value="active">在做</option><option value="done">已做完</option>
          </select></label>}
        </div>
        <footer className="dialog-footer">
          <div className={styles.itemActions}>
            <button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => setEditor(undefined)}>取消</button>
            <button type="submit" className={styles.primaryButton} disabled={busy || !fields.title.trim()}>{editor.id ? '保存修改' : '创建目标'}</button>
          </div>
        </footer>
      </form>}
    </dialog>
  </section>;
}
