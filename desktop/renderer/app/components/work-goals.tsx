import * as Collapsible from '@radix-ui/react-collapsible';
import { WorkSplit } from '../../shared/components/work-split';
import { Dialog } from '../../shared/components/dialog';
import { LocalFileAction } from '../../shared/components/local-file-link';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import { cleanContent } from '../../shared/lib/clean-content';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from 'react';
import { WorkIcon, type WorkIconName } from '../../shared/icons/work-icon';
import { workCompletion, workProjectProgress, workStages, workVerdicts, type WorkStage, type WorkAttentionEntry, type WorkGoal, type WorkGoalFields, type WorkItem, type WorkTaskDelivery } from '../../../shared/work';
import type { SceneTask, WorkProject } from '../../../shared/types';
import type { WorkModel } from '../models/work';
import { goalStateLabel, goalWork } from '../models/work-goal-view';
import { WorkProgress } from './work-progress';
import { WorkCriteria, WorkCriteriaList } from './work-criteria';
import { WorkViewSwitch } from './work-view-switch';
import { WorkTaskRow, type WorkTaskMenu } from './work-task-row';
import { WorkGoalProperties } from './work-object-properties';
import { WorkStageMark } from './work-stage-mark';
import { WorkTaskGroups } from './work-task-board';
import { WorkAutomation } from './work-automation';
import { taskFilterOptions, taskGroups } from '../models/work-task-view';
import { WorkArtifactFile } from '../../shared/components/work-artifact-file';
import { WorkMaterialLink } from './work-artifacts';
import { WorkButton } from './work-button';
import styles from './work.module.scss';
import detail from './work-goal-details.module.scss';

function GoalSection({ work, title, summary, icon, defaultOpen, children }: {
  work: WorkModel; title: string; summary?: string; icon: WorkIconName; defaultOpen?: boolean; children: ReactNode;
}) {
  return <Collapsible.Root asChild {...work.collapsible(title, defaultOpen)}>
    <section aria-label={title} className={detail.section}>
      <h3><Collapsible.Trigger className={detail.trigger} type="button">
        <WorkIcon name={icon} width="16" height="16" />
        <span>{title}</span>{summary && <small>{summary}</small>}
        <WorkIcon name="chevron-right" width="14" height="14" />
      </Collapsible.Trigger></h3>
      <Collapsible.Content className={detail.body}>{children}</Collapsible.Content>
    </section>
  </Collapsible.Root>;
}

function GoalTaskDelivery({ delivery, openArtifact, onPlace }: {
  delivery: WorkTaskDelivery;
  openArtifact: (url: string) => void;
  onPlace: (target: PlaceTarget) => void;
}) {
  const { files, artifacts, acceptance } = delivery;
  const summary = cleanContent(delivery.summary).trim();
  if (!files.length && !artifacts.length && !acceptance && !summary) return null;
  return <div className={detail.taskDelivery}>
    {!!files.length && <div className={detail.resultFiles}>
      <strong>交付文件</strong>
      <ul aria-label="交付文件">{files.map(file => <li key={file.path}><WorkArtifactFile file={file} /></li>)}</ul>
    </div>}
    {!!artifacts.length && <div className={detail.resultFiles}>
      <strong>任务资料</strong>
      <ul aria-label="任务资料">{artifacts.map(value => <li key={value}><WorkMaterialLink value={value} openLink={openArtifact} /></li>)}</ul>
    </div>}
    {acceptance && <details className={detail.resultDetail}>
      <summary className={styles.detailDisclosure}>
        <WorkIcon name="task" width="14" height="14" />
        <span>验收详情</span>
        <small data-accepted={acceptance.accepted || undefined}>
          {acceptance.accepted ? '已验收' : '未确认'}{acceptance.deliveryVersion ? ' · v' + acceptance.deliveryVersion : ''}
        </small>
        <WorkIcon name="chevron-right" width="14" height="14" />
      </summary>
      <div className={`${styles.deliveryChecks} ${detail.resultDetailBody}`}>
        {acceptance.checks.length ? <ol aria-label="分项验收">{acceptance.checks.map(({ criterion, review }, index) =>
          <li key={index} data-verdict={review?.verdict}>
            <div className={styles.reviewCriterion}><span>{criterion}</span>
              <small>{review ? workVerdicts[review.verdict] : '未记录'}</small></div>
            {review && <p>{review.evidence}</p>}
          </li>)}</ol> : <p className={styles.hint}>暂无分项验收记录。</p>}
      </div>
    </details>}
    {summary && <details className={detail.resultDetail} open={!files.length}>
      <summary className={styles.detailDisclosure}>
        <WorkIcon name="file" width="14" height="14" /><span>执行说明</span>
        <WorkIcon name="chevron-right" width="14" height="14" />
      </summary>
      <div className={detail.resultDetailBody}>
        <LocalFileAction.Provider value={undefined}>
          <ChatMessageMarkdown content={summary} className={styles.resultBody} onPlace={onPlace} />
        </LocalFileAction.Provider>
      </div>
    </details>}
  </div>;
}

type MenuProps = Pick<ComponentProps<'button'>, 'onContextMenu' | 'onKeyDown' | 'aria-haspopup' | 'aria-keyshortcuts'>;

export function WorkGoalDetail({ openSource, work, goal, sceneId, projects, addProject, discuss, plan, openCanvas, delegate,
  onPlace, openArtifact, toastError, projectMenu, taskMenu, rowRuns, attentionById }: {
  openSource: (scene: string, seq?: number) => void;
  work: WorkModel;
  goal: WorkGoal;
  sceneId: string;
  projects: Array<WorkProject & { items: WorkItem[] }>;
  addProject: (goalId: string) => void;
  discuss: (goal: WorkGoal, stage?: WorkStage) => void;
  plan: (goal: WorkGoal) => void;
  openCanvas: () => void;
  delegate: (project: WorkProject) => void;
  onPlace: (target: PlaceTarget) => void;
  openArtifact: (url: string) => void;
  toastError: (error: unknown) => void;
  projectMenu: (project: WorkProject) => MenuProps;
  taskMenu: WorkTaskMenu;
  rowRuns: ReadonlyMap<string, SceneTask>;
  attentionById: ReadonlyMap<string, WorkAttentionEntry>;
}) {
  const goalProjects = projects.filter(project => project.goalId === goal.id);
  const allItems = work.snapshot?.items || [];
  const { tasks: goalTasks, directTasks, progress: completion } = goalWork(goal.id, work.projects, allItems);
  const [taskId, setTaskId] = useState('');
  const selectedTask = goalTasks.find(item => item.id === taskId) ?? goalTasks[0];
  const deliveries = work.snapshot?.goalTaskDeliveries;
  const splits = work.snapshot?.splits?.filter(record => record.targets.some(target => target.id === goal.id));
  const list = work.taskLayout === 'list';
  const stage = work.goalTaskStages.get(work.goalId);
  const boardDisplay = { ...work.taskView.display, showDone: true, showCancelled: true };
  const setStage = (value?: WorkStage) => {
    if (value) work.goalTaskStages.set(work.goalId, value);
    else work.goalTaskStages.delete(work.goalId);
    work.changed();
  };
  const visibleProjects = list ? goalProjects.flatMap(project => {
    const items = project.items.filter(item => !stage || item.stage === stage || deliveries?.[item.id]);
    return items.length || !stage ? [{ project, items }] : [];
  }) : [];
  const visibleDirect = directTasks.filter(item => !stage || item.stage === stage || deliveries?.[item.id]);
  const viewDeliveries = list ? [] : goalTasks.flatMap(item => {
    const delivery = deliveries?.[item.id];
    const project = work.projects.find(row => row.id === item.projectId);
    return delivery && (delivery.summary || delivery.files.length || delivery.acceptance?.accepted) ? [{ item, project, delivery }] : [];
  });
  const deliveryHeading = useRef<HTMLHeadingElement>(null);
  const counts = new Map<WorkStage, number>();
  for (const item of goalTasks) counts.set(item.stage, (counts.get(item.stage) || 0) + 1);
  const stages = (Object.keys(workStages) as WorkStage[]).filter(key => counts.has(key) || key === stage);
  const [projectId, setProjectId] = useState('');
  const [busy, setBusy] = useState(false);

  const perform = async (operation: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try { await operation(); }
    catch (error) { toastError(error); }
    finally { setBusy(false); }
  };
  const available = work.projects.filter(project => !project.goalId);
  const selectedProject = available.find(project => project.id === projectId);
  const projectNames = new Map(work.projects.map(project => [project.id, project.name]));
  const titles = new Map(allItems.map(item => [item.id, item.title]));
  const children = new Map<string, WorkItem[]>();
  for (const item of allItems) {
    if (!item.parentId) continue;
    const siblings = children.get(item.parentId);
    if (siblings) siblings.push(item);
    else children.set(item.parentId, [item]);
  }
  const goalColumns = { project: false, parent: goalTasks.some(item => !!item.parentId) };
  const showChildren = goalTasks.some(item => children.has(item.id));
  const renderTask = (item: WorkItem, showProject = false) => {
    const delivery = deliveries?.[item.id];
    return <WorkTaskRow key={item.id} item={item} work={work}
      columns={showProject ? { ...goalColumns, project: true } : goalColumns}
      showChildren={showChildren} childProgress={children.has(item.id) ? workCompletion(children.get(item.id)!) : undefined} projectName={showProject ? projectNames.get(item.projectId) : undefined}
      parentTitle={titles.get(item.parentId)} run={rowRuns.get(item.activeRun?.taskId || item.runIds.at(-1) || '')}
      attention={attentionById.get(item.id)} menu={taskMenu(item)} open={() => work.select(item.id)} reportError={toastError}>
      {!showProject && item.goalIds?.includes(goal.id) && <span className={detail.directLink}>同时直接支持此目标</span>}
      {delivery && <GoalTaskDelivery delivery={delivery} onPlace={onPlace} openArtifact={openArtifact} />}
    </WorkTaskRow>;
  };
  return <section data-work-scroll="page" className={`${styles.itemsPanel} ${styles.goalPanel}`} aria-label="事项目标">
    <div className={styles.goalContent}>
      <section className={styles.goalOverview} aria-label="目标总览">
        <header className={styles.objectIdentity}>
          <WorkIcon name="goal" width="24" height="24" />
          <h2>{goal.title}</h2>
          {goal.outcome && <section aria-label="预期结果"><p>{goal.outcome}</p></section>}
        </header>
        <WorkGoalProperties goal={goal} work={work} />
        <div className={detail.status} role="group" aria-label="目标进度">
          <WorkProgress completion={completion} scope="goal" size={20} />
          {goal.status === 'done' && goalTasks.some(task => task.stage !== 'done' && task.stage !== 'cancelled') && <span>目标已结项，仍有未完成任务</span>}
        </div>
        <div className={`${styles.goalActions} ${detail.actions}`}>
          <WorkButton variant="primary" onClick={() => plan(goal)}>让 Being 编排</WorkButton>
          <WorkButton onClick={() => discuss(goal, stage)}>与 Being 一起看</WorkButton>
          {(goal.chatSource || goal.sourceSceneId) && <button type="button" className={styles.goalSource} onClick={() => openSource(goal.chatSource?.sceneId || goal.sourceSceneId!, goal.chatSource?.seq)}>
            {goal.chatSource ? '查看原消息' : '打开来源对话'}
          </button>}
        </div>
      </section>
      <div className={detail.sections}>
        <section className={detail.section} aria-label="目标编排">
          <h3>目标编排</h3>
          <div className={detail.body}>
            <div className={styles.goalAttach}>
              {selectedTask && <>
                <select aria-label="编排任务" value={selectedTask.id} onChange={event => setTaskId(event.target.value)}>
                  {goalTasks.map(item => <option key={item.id} value={item.id}>{item.title} · {workStages[item.stage]}</option>)}
                </select>
                <button type="button" onClick={() => work.select(selectedTask.id)}>查看任务</button>
              </>}
              <button type="button" aria-haspopup="dialog" onClick={() => work.createItem({ projectId: '', goalIds: [goal.id] })}>
                新建任务
              </button>
            </div>
            {selectedTask && <>
              <WorkAutomation key={selectedTask.id + ':wakeup'} item={selectedTask} work={work} sceneId={sceneId} kind="wakeup" />
              <WorkAutomation key={selectedTask.id + ':handoff'} item={selectedTask} work={work} sceneId={sceneId} kind="handoff" />
            </>}
          </div>
        </section>
        <GoalSection work={work} title={directTasks.length ? '关联工作' : '项目进展'} defaultOpen
          summary={goalProjects.length + ' 个项目'} icon="project">
          <div className={detail.projectTools} role="group" aria-label="项目进展工具栏">
            {!!stages.length && <div className={styles.stageOverview} role="group" aria-label="按任务状态筛选">
              <button type="button" aria-pressed={!stage} onClick={() => setStage(undefined)}>全部</button>
              {stages.map(key => <button key={key} type="button" aria-pressed={stage === key} onClick={() => setStage(key)}>
                <WorkStageMark stage={key} />{workStages[key]} <span>{counts.get(key) || 0}</span>
              </button>)}
            </div>}
            <div className={detail.projectActions}>
              <div className={styles.goalActions}>
                {!!viewDeliveries.length && <button type="button" onClick={() => deliveryHeading.current?.focus()}>查看交付</button>}
                {!!goalProjects.length && <button type="button" onClick={openCanvas}>编排画布</button>}
                <button type="button" aria-haspopup="dialog" onClick={() => addProject(goal.id)}>
                  <WorkIcon name="add" width="14" height="14" />新建项目
                </button>
              </div>
              {!!goalTasks.length && <WorkViewSwitch value={work.taskLayout} onChange={value => work.setTaskLayout(value)} />}
            </div>
          </div>
          {visibleProjects.length > 0 && <ul className={styles.goalRows}>
            {visibleProjects.map(({ project, items }) => {
              const progress = workProjectProgress(allItems, project.id);
              return <li key={project.id} className={styles.goalProjectRow}>
                <button type="button" className={styles.goalRowTitle} {...projectMenu(project)} onClick={() => work.openProject(project.id)}>
                  <WorkIcon name="project" width="20" height="20" /><span>{project.name}</span>
                </button>
                {progress.total > 0 && <WorkProgress completion={progress} scope="project" />}
                <button type="button" aria-label={`让 Being 在 ${project.name} 中安排任务`} onClick={() => delegate(project)}>让 Being 安排</button>
                {!!items.length && <ul aria-label={`${project.name}的任务`} className={styles.taskList}>
                  {items.map(item => renderTask(item))}
                </ul>}
              </li>;
            })}
          </ul>}
          {list && !!visibleDirect.length && <section className={detail.directTasks} aria-label="直接支持的任务">
            <h4>直接支持的任务</h4>
            <ul className={styles.taskList}>{visibleDirect.map(item => renderTask(item, true))}</ul>
          </section>}
          {!goalProjects.length && !directTasks.length && <p className={styles.hint}>暂无关联项目或任务。</p>}
          {stage && !counts.has(stage) && <p role="status" className={styles.hint}>当前没有「{workStages[stage]}」的任务。</p>}
          {!list && !!goalTasks.length && <WorkTaskGroups work={work} grouping="stage" display={boardDisplay}
            groups={taskGroups(goalTasks.filter(item => !stage || item.stage === stage), 'stage', work.projects,
              taskFilterOptions(goalTasks, work.projects, ''), '', stage ? { stage: [stage] } : {}, boardDisplay)}
            showEmptyGroups filtering={!!stage} projectContext={false} busy={busy} open={row => work.select(row.id)}
            menu={taskMenu} rowRuns={rowRuns} attentionById={attentionById} reportError={toastError} />}
          {!!viewDeliveries.length && <section aria-label="交付成果" className={detail.viewDeliveries}>
            <h4 ref={deliveryHeading} tabIndex={-1}>交付成果</h4>
            <ul>{viewDeliveries.map(({ item, project, delivery }) => <li key={item.id}>
              <header><h5>{item.title}</h5>{project && <small>{project.name}</small>}</header>
              <GoalTaskDelivery delivery={delivery} onPlace={onPlace} openArtifact={openArtifact} />
            </li>)}</ul>
          </section>}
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
        </GoalSection>
        {!!goal.acceptanceCriteria.length && <GoalSection work={work} title="验收条件" summary={goal.acceptanceCriteria.length + ' 项'} icon="task">
          <WorkCriteriaList label="验收条件" values={goal.acceptanceCriteria} />
        </GoalSection>}
        {!!goal.history.length && <GoalSection work={work} title="目标版本记录" summary={'当前 v' + goal.version} icon="time">
          {goal.history.slice().reverse().map(version => <details key={version.version} className={styles.planHistory} {...work.disclosure('goal-version:' + version.version)}>
            <summary>v{version.version} · {version.title}</summary>
            {version.outcome && <p className={styles.itemDescription}>{version.outcome}</p>}
            {!!version.acceptanceCriteria.length && <WorkCriteria label="验收条件" values={version.acceptanceCriteria} />}
          </details>)}
        </GoalSection>}
        {!!splits?.length && <GoalSection work={work} title="拆分记录" summary={splits.length + ' 条'} icon="workflow">
          {splits.map(record => <WorkSplit key={record.id} record={record} open={id => id.startsWith('goal_') ? work.openGoals(id) : work.select(id)} />)}
        </GoalSection>}
      </div>
    </div>
  </section>;
}

export function WorkGoalEditor({ work }: { work: WorkModel }) {
  const editor = work.goalEditor;
  const visible = !!editor && work.panel === 'goals' && (!work.goalId || editor.id === work.goalId) && !work.importing;
  const creating = !editor?.id;
  const title = creating ? '新建目标' : '编辑目标';
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const close = () => {
    work.goalEditor = undefined;
    work.changed();
    setError('');
  };
  const update = (fields: Partial<WorkGoalFields>) => {
    if (!editor) return;
    work.goalEditor = { ...editor, fields: { ...editor.fields, ...fields } };
    work.changed();
  };
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!editor || saving.current) return;
    saving.current = true;
    setBusy(true);
    setError('');
    try {
      await work.saveGoal(editor.id, editor.fields, editor.version);
      if (work.goalEditor === editor) close();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  const fields = editor?.fields;
  return <Dialog open={visible} busy={busy} onClose={close} data-ui-dialog-motion="none"
    className={`${styles.itemDialog} ${styles.standardDialog}`} aria-labelledby="work-goal-editor-title">
    {fields && <form className={`dialog-form ${styles.itemEditor}`} onKeyDown={event => {
      if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
    }} onSubmit={save}>
      <header className="dialog-heading"><h2 id="work-goal-editor-title">{title}</h2></header>
      <div className={`dialog-body ${styles.itemEditorBody}`} inert={busy}>
        <label>{creating ? '目标名称' : '标题'}<input className={styles.textField} autoFocus required maxLength={200} value={fields.title} onChange={event => update({ title: event.target.value })} /></label>
        {!creating && <>
          <label>预期结果<textarea className={styles.textField} aria-label="预期结果" rows={3} value={fields.outcome} onChange={event => update({ outcome: event.target.value })} /></label>
          <label>验收条件<textarea className={styles.textField} aria-label="验收条件" rows={3} placeholder="每行一项" value={fields.acceptanceCriteria.join('\n')}
            onChange={event => update({ acceptanceCriteria: event.target.value.split('\n') })} /></label>
          <label>状态<select value={fields.status} onChange={event => update({ status: event.target.value as WorkGoalFields['status'] })}>
            <option value="active">{goalStateLabel.active}</option><option value="done">{goalStateLabel.done}</option>
          </select></label>
        </>}
      </div>
      {error && <p role="alert" className={styles.itemError}>{error}</p>}
      <footer className="dialog-footer">
        <div className={styles.itemActions}>
          <WorkButton variant="secondary" disabled={busy} onClick={close}>取消</WorkButton>
          <WorkButton type="submit" variant="primary" icon={creating ? 'add' : 'edit'} pending={busy} disabled={!fields.title.trim()} disabledReason="请输入目标名称">
            {creating ? '创建目标' : '保存修改'}
          </WorkButton>
        </div>
      </footer>
    </form>}
  </Dialog>;
}
