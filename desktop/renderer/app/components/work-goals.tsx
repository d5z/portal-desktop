import { WorkStateText } from '../../shared/components/work-state-text';
import { WorkSplit } from '../../shared/components/work-split';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Icon } from '../../shared/icons/icon';
import { type WorkAttentionEntry, workCompletion, workStages, type WorkStage, type WorkGoal, type WorkGoalFields, type WorkItem } from '../../../shared/work';
import type { DesktopAPI, WorkProject } from '../../../shared/types';
import type { WorkModel } from '../models/work';
import { beingMonogram } from '../lib/being-monogram';
import { WorkTopology } from './work-topology';
import { WorkCriteria } from './work-criteria';
import { WorkDescription } from './work-description';
import { WorkTaskRow } from './work-task-row';
import { WorkStageMark } from './work-stage-mark';
import { WorkViewSwitch } from './work-view-switch';
import styles from './work.module.scss';

export function WorkGoalsPanel({ work, api, beingName, beingId, discussDecision, projects, addDirectory, discuss, discussDecisions, plan, openCanvas, delegate, toastError }: {
  work: WorkModel;
  api: DesktopAPI;
  beingName: string;
  beingId: string;
  discussDecision: (item: WorkAttentionEntry) => void;
  projects: Array<WorkProject & { total: number; items: WorkItem[] }>;
  addDirectory: (goalId: string) => void;
  discuss: (goal?: WorkGoal, stage?: WorkStage) => void;
  discussDecisions: () => void;
  plan: (goal: WorkGoal) => void;
  openCanvas: () => void;
  delegate: (project: WorkProject) => void;
  toastError: (error: unknown) => void;
}) {
  const goal = work.goal;
  const [allDecisions, setAllDecisions] = useState(false);
  const [decisions, setDecisions] = useState<WorkAttentionEntry[]>();
  const [queryError, setQueryError] = useState('');
  const [retry, setRetry] = useState(0);
  const home = !work.goalId;
  const endpoint = work.endpoint;
  const avatar = beingMonogram(beingName, beingId);
  useEffect(() => {
    if (!home || !endpoint) return;
    let revision = 0;
    const load = async () => {
      const request = ++revision;
      try {
        const entries = await work.workRequest<WorkAttentionEntry[]>('attention');
        if (request === revision) { setDecisions(entries); setQueryError(''); }
      } catch (error) {
        if (request === revision) setQueryError((error as Error).message);
      }
    };
    const unsubscribe = api.onWorkChanged?.(changed => { if (changed === endpoint) void load(); });
    void load();
    return () => { revision++; unsubscribe?.(); };
  }, [api, work, endpoint, home, retry]);
  const goalProjects = goal ? projects.filter(project => project.goalId === goal.id) : [];
  const [topology, setTopology] = useState(false);
  const [stage, setStage] = useState<WorkStage>();
  const counts = new Map<WorkStage, number>();
  for (const project of goalProjects) {
    for (const item of project.items) counts.set(item.stage, (counts.get(item.stage) || 0) + 1);
  }
  const stages = (Object.keys(workStages) as WorkStage[]).filter(key => counts.has(key) || key === stage);
  const progress = (linked: typeof projects) => workCompletion(linked.flatMap(project => project.items));
  const dialog = useRef<HTMLDialogElement>(null);
  const [editor, setEditor] = useState<{ id: string; fields: WorkGoalFields; version?: number }>();
  const [projectId, setProjectId] = useState('');
  const [busy, setBusy] = useState(false);
  const editing = !!editor;
  useEffect(() => {
    if (editing) dialog.current?.showModal();
    else dialog.current?.close();
  }, [editing]);

  const begin = (existing: WorkGoal) => {
    setEditor({ id: existing.id, version: existing.version, fields: {
      title: existing.title, outcome: existing.outcome, acceptanceCriteria: existing.acceptanceCriteria, status: existing.status,
    } });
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
  return <section className={`${styles.itemsPanel} ${styles.goalPanel}`} aria-label="Work 目标">
    <div className={styles.goalContent} data-home={home || undefined}>
      {home && <>
        <header className={styles.workHomeHeader}>
          <span className={`being-avatar ${styles.homeAvatar}`} data-palette={avatar.palette} aria-hidden="true">{avatar.initial}</span>
          <h2>{beingName} 的工作台</h2>
          <button type="button" className={styles.primaryButton} onClick={() => discuss()}>
            <Icon name="rail-chat" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" />{work.goals.length ? '让 Being 创建目标' : '去主对话创建'}
          </button>
        </header>
        <section className={styles.decisionQueue} aria-label="跨项目待处理">
          <header className={styles.collectionHeading}><h2>待处理 {decisions && <small>{decisions.length} 项</small>}</h2>
            {!!decisions?.length && <button type="button" onClick={discussDecisions}>与 Being 一起看</button>}
          </header>
          {queryError ? <p role="alert">{queryError} <button type="button" onClick={() => setRetry(value => value + 1)}>重试</button></p>
            : !decisions?.length ? <p className={styles.hint}>{decisions ? '当前没有待审核或已阻塞的任务。' : '正在读取待处理任务…'}</p>
            : <ul className={styles.attentionList}>{(allDecisions ? decisions : decisions.slice(0, 5)).map(item =>
              <li key={item.id}>
                <button type="button" data-work-item={item.id} onClick={() => work.select(item.id)}>
                  <strong>{item.title}</strong>
                  <small className={styles.attentionMeta}><WorkStageMark stage={item.stage} />{workStages[item.stage]} · {item.project || (item.projectId ? '未同步项目' : '未分配项目')}</small>
                  {item.reason && <small className={styles.attentionReason} title={item.reason}>{item.reason}</small>}
                </button>
                <button type="button" aria-label={`${item.stage === 'review' ? '让 Being 核对' : '让 Being 排查'}「${item.title}」`}
                  onClick={() => discussDecision(item)}>{item.stage === 'review' ? '请 Being 核对' : '请 Being 排查'}</button>
              </li>)}</ul>}
          {!!decisions && decisions.length > 5 && <button type="button" className={styles.factLink} aria-expanded={allDecisions}
            onClick={() => setAllDecisions(value => !value)}>{allDecisions ? '收起' : `查看全部 ${decisions.length} 项`}</button>}
        </section>
      </>}
      {goal ? <>
        <section className={styles.goalOverview} aria-label="目标总览">
          <header className={styles.goalIdentity}>
            <span className={styles.goalGlyph}><Icon name="rail-goal" fill="none" stroke="currentColor" width="22" height="22" strokeWidth="1.6" /></span>
            <h2>{goal.title}</h2>
            <button type="button" className={styles.goalEdit} aria-label="编辑目标" title="编辑目标" aria-haspopup="dialog" onClick={() => begin(goal)}>
              <Icon name="chat-edit" width="16" height="16" />
            </button>
          </header>
          {goal.outcome && <WorkDescription text={goal.outcome} label="查看完整预期结果" />}
          <div className={styles.goalToolbar}>
            <div className={styles.goalMeta}>
              <span className={styles.goalPill}><WorkStageMark stage={goal.status === 'done' ? 'done' : 'in_progress'} />{goal.status === 'done' ? (stages.some(key => counts.has(key) && key !== 'done' && key !== 'cancelled') ? '目标已结项，仍有未完成任务' : '已完成') : '进行中'}</span>
              <WorkStateText value={progress(goalProjects).label} /><span>目标 v{goal.version}</span>
            </div>
            <div className={styles.goalActions}>
              <button type="button" className={styles.primaryButton} onClick={() => plan(goal)}>让 Being 编排</button>
              <button type="button" onClick={() => discuss(goal, stage)}>与 Being 一起看</button>
            </div>
          </div>
          {!!goal.acceptanceCriteria.length && <WorkCriteria label="验收条件" values={goal.acceptanceCriteria} />}
          {goal.history.length > 1 && <details className={styles.planHistory}>
            <summary>目标版本记录</summary>
            {goal.history.slice(0, -1).reverse().map(version => <details key={version.version}>
              <summary>v{version.version} · {version.title}</summary>
              {version.outcome && <p className={styles.itemDescription}>{version.outcome}</p>}
              {!!version.acceptanceCriteria.length && <WorkCriteria label="验收条件" values={version.acceptanceCriteria} />}
            </details>)}
          </details>}
        </section>
        <section className={styles.goalProjects} aria-label="目标下的项目">
          <header><h2 className={styles.detailSectionTitle}><Icon name="lucide-folder" width="17" height="17" strokeWidth="1.5" />项目与任务</h2><div className={styles.goalActions}>
            {!!goalProjects.length && <WorkViewSwitch topology={topology} onChange={setTopology} />}
            {!!goalProjects.length && <button type="button" onClick={openCanvas}>编排画布</button>}
            <button type="button" disabled={work.addingProject} onClick={() => addDirectory(goal.id)}>
            <Icon name="chat-plus" width="14" height="14" />{work.addingProject ? '正在添加…' : '添加项目目录'}
          </button></div></header>
          {!topology && !!stages.length && <div className={styles.stageOverview} role="group" aria-label="按任务状态筛选">
            <div className={styles.stageBar} aria-hidden="true">{stages.map(key => counts.has(key) &&
              <i key={key} data-stage={key} style={{ flexGrow: counts.get(key) }} />)}</div>
            <button type="button" aria-pressed={!stage} onClick={() => setStage(undefined)}>全部</button>
            {stages.map(key => <button key={key} type="button" aria-pressed={stage === key} onClick={() => setStage(key)}>
              <WorkStageMark stage={key} />{workStages[key]} <span>{counts.get(key) || 0}</span>
            </button>)}
          </div>}
          {topology && goalProjects.length ? <WorkTopology items={goalProjects.flatMap(project => project.items)} projects={goalProjects} open={id => work.select(id)} /> : goalProjects.length ? <ul className={styles.goalRows}>{goalProjects.map(project => {
            const visible = stage ? project.items.filter(item => item.stage === stage) : project.items;
            if (stage && !visible.length) return null;
            return <li key={project.id} className={styles.goalProjectRow}>
              <button type="button" className={styles.goalRowTitle} title={project.directory} onClick={() => work.selectProject(project.id)}>
                <Icon name="lucide-folder" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" /><span>{project.name}</span>
              </button>
              <span>{workCompletion(project.items).label}</span>
              <button type="button" aria-label={`让 Being 在 ${project.name} 中安排任务`} onClick={() => delegate(project)}>让 Being 安排</button>
              {!!visible.length && <ul aria-label={`${project.name}的任务`} className={styles.taskList}>
                {visible.map(item => <WorkTaskRow key={item.id} item={item} rules={project.rules}
                  parentTitle={item.parentId ? project.items.find(parent => parent.id === item.parentId)?.title : undefined}
                  onClick={() => work.select(item.id)} />)}
              </ul>}
            </li>;
          })}</ul> : <p className={styles.hint}>这个目标下还没有项目。</p>}
          {!topology && stage && !counts.has(stage) && <p role="status" className={styles.hint}>当前没有「{workStages[stage]}」的任务。</p>}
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
        {work.snapshot?.splits?.filter(record => record.targets.some(target => target.id === goal.id)).map(record =>
          <WorkSplit key={record.id} record={record} open={id => id.startsWith('goal_') ? work.openGoals(id) : work.select(id)} />)}
      </> : work.goalId ? <p role="alert" className={styles.itemError}>找不到这个 Work 目标。</p>
        : !work.snapshot && work.loading ? <p role="status" className={styles.hint}>正在读取目标…</p> : work.goals.length ? <section className={styles.homeGoals} aria-label="全部目标">
          <header className={styles.collectionHeading}><h2>全部目标 <small>{work.goals.length} 项</small></h2>
          </header>
          <ul className={styles.goalIndex}>{work.goals.map(row => {
            const linked = projects.filter(project => project.goalId === row.id);
            const { total, completed, label } = progress(linked);
            const projectNames = linked.map(project => project.name).join('、');
            const decisions = linked.flatMap(project => project.items).filter(item => item.stage === 'review' || item.stage === 'blocked');
            return <li key={row.id}>
              <button type="button" className={styles.goalListRow} onClick={() => { setProjectId(''); work.openGoals(row.id); }}>
                <span className={styles.goalGlyph}><Icon name="rail-goal" fill="none" stroke="currentColor" width="18" height="18" strokeWidth="1.5" /></span>
                <span className={styles.goalListName}><strong>{row.title}</strong>
                  {row.outcome && <small>{row.outcome}</small>}
                  {!!linked.length && <small className={styles.goalProjectNames} title={projectNames}><Icon name="lucide-folder" width="13" height="13" /><span>{projectNames}</span></small>}
                </span>
                <span className={styles.goalListProgress}>
                  <span>{label}</span>
                  {total > 0 && <progress aria-label="已完成任务" value={completed} max={total} />}
                  {(['review', 'blocked'] as const).map(stage => {
                    const count = decisions.filter(item => item.stage === stage).length;
                    return count > 0 && <span className={styles.goalDecision} key={stage}><WorkStageMark stage={stage} />{count} 项{workStages[stage]}</span>;
                  })}
                </span>
                <span className={styles.goalPill}><WorkStageMark stage={row.status === 'done' ? 'done' : 'in_progress'} />{row.status === 'done' ? '已完成' : '进行中'}</span>
              </button>
            </li>;
          })}</ul>
        </section> : <div className={styles.goalEmpty}>
          <Icon name="rail-goal" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <h2>先定一个目标</h2>
          <p>和 Being 说说你想达成的结果、怎样才算完成，再一起整理要做的任务。</p>
        </div>}
    </div>
    <dialog ref={dialog} className={styles.itemDialog} aria-labelledby="work-goal-editor-title"
      onCancel={event => { event.preventDefault(); if (!busy) setEditor(undefined); }}>
      {fields && <form className={`dialog-form ${styles.itemEditor}`} onSubmit={save}>
        <header className="dialog-heading"><h2 id="work-goal-editor-title">编辑目标</h2></header>
        <div className={`dialog-body ${styles.itemEditorBody}`}>
          <label>标题<input autoFocus required maxLength={200} value={fields.title} onChange={event => update({ title: event.target.value })} /></label>
          <label>预期结果<textarea rows={3} value={fields.outcome} onChange={event => update({ outcome: event.target.value })} /></label>
          <label>验收条件<textarea rows={3} placeholder="每行一项" value={fields.acceptanceCriteria.join('\n')}
            onChange={event => update({ acceptanceCriteria: event.target.value.split('\n') })} /></label>
          {!!editor.id && <label>状态<select value={fields.status} onChange={event => update({ status: event.target.value as WorkGoalFields['status'] })}>
            <option value="active">进行中</option><option value="done">已完成</option>
          </select></label>}
        </div>
        <footer className="dialog-footer">
          <div className={styles.itemActions}>
            <button type="button" className={styles.secondaryButton} disabled={busy} onClick={() => setEditor(undefined)}>取消</button>
            <button type="submit" className={styles.primaryButton} disabled={busy || !fields.title.trim()}>保存修改</button>
          </div>
        </footer>
      </form>}
    </dialog>
  </section>;
}
