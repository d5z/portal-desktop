import * as Collapsible from '@radix-ui/react-collapsible';
import { WorkSplit } from '../../shared/components/work-split';
import { Dialog } from '../../shared/components/dialog';
import { LocalFileAction, LocalFileLink } from '../../shared/components/local-file-link';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import { cleanContent } from '../../shared/lib/clean-content';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { useId, useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from 'react';
import { WorkIcon, type WorkIconName } from '../../shared/icons/work-icon';
import { workCompletion, workNeedsAttention, workProjectProgress, workStages, workVerdicts, type WorkStage, type WorkAttentionEntry, type WorkGoal, type WorkGoalFields, type WorkItem, type WorkTaskDelivery } from '../../../shared/work/domain';
import type { SceneTask } from '../../../shared/subagent';
import type { WorkProject } from '../../../shared/work/types';
import type { WorkModel } from '../models/work';
import { goalStateLabel, goalWork } from '../models/goal-view';
import { WorkDescription } from '../components/description';
import { WorkProgress } from '../components/progress';
import { WorkCriteriaList } from '../tasks/criteria';
import { WorkViewSwitch } from '../components/view-switch';
import { WorkTaskRow, type WorkTaskMenu } from '../tasks/task-row';
import { relationChoices } from '../components/object-properties';
import { WorkTaskGroups } from '../tasks/task-board';
import { WorkAutomation } from '../projects/automation';
import { taskFilterOptions, taskGroups } from '../models/task-view';
import { WorkMaterialLink } from '../components/artifacts';
import { WorkButton, WorkIconButton } from '../components/button';
import { WorkChoiceList, WorkFieldPicker, WorkPopover } from '../components/picker';
import styles from '../work.module.scss';
import { GoalStatusPicker } from './goal-list';
import detail from './goal-details.module.scss';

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
      <ul aria-label="交付文件">{files.map(file => <li key={file.path}><LocalFileLink path={file.path} listCard={{ name: file.name }} /></li>)}</ul>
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
    {summary && <details className={detail.resultDetail}>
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
  onPlace, openArtifact, toastError, goalMenu, projectMenu, taskMenu, rowRuns, attentionById }: {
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
  goalMenu: MenuProps;
  projectMenu: (project: WorkProject, actions?: { label: string; icon: WorkIconName; run: () => void }[]) => MenuProps;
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
  const previousVersions = goal.history.filter(version => version.version < goal.version).reverse();
  const [selectedVersion, setSelectedVersion] = useState<number>();
  const previousVersion = previousVersions.find(version => version.version === selectedVersion) ?? previousVersions[0];
  const list = work.taskLayout === 'list';
  const stage = work.goalTaskStages.get(work.goalId);
  const boardDisplay = { ...work.taskView.display, showDone: true, showCancelled: true };
  const setStage = (value: WorkStage | 'all') => {
    if (value === 'all') work.goalTaskStages.delete(work.goalId);
    else work.goalTaskStages.set(work.goalId, value);
    work.changed();
  };
  const stages = (Object.keys(workStages) as WorkStage[]).filter(value => value === stage || goalTasks.some(item => item.stage === value));
  const attention = goalTasks.filter(item => workNeedsAttention(attentionById.get(item.id) || item));
  const visibleDirect = directTasks.filter(item => !stage || item.stage === stage);
  const deliveredTasks = goalTasks.filter(item => {
    const delivery = deliveries?.[item.id];
    return delivery && (delivery.summary.trim() || delivery.files.length || delivery.artifacts.length || delivery.acceptance);
  });
  const addId = useId();
  const displayId = useId();
  const [projectId, setProjectId] = useState('');
  const [linking, setLinking] = useState<'project' | 'task'>();
  const [busy, setBusy] = useState(false);
  const available = work.projects.filter(project => !project.goalId);
  const linkedTasks = allItems.filter(item => item.goalIds?.includes(goal.id)).map(item => item.id);
  const closeAdd = () => document.getElementById(addId)?.hidePopover();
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
  const hasWork = goalProjects.length > 0 || goalTasks.length > 0;
  const taskTools = !!goalTasks.length && <>
    <WorkFieldPicker filterButton label="按任务状态筛选" active={!!stage} value={stage || 'all'}
      options={[{ value: 'all' as const, label: '全部' }, ...stages.map(value => ({ value, label: workStages[value] }))]} onChange={setStage} />
    <WorkIconButton icon="display" compact label="显示目标任务" aria-haspopup="dialog" popoverTarget={displayId} />
    <WorkPopover id={displayId} label="显示目标任务" width={172} align="end" initialFocus="button[aria-checked='true']">
      <WorkViewSwitch value={work.taskLayout} onChange={value => {
        work.setTaskLayout(value);
        document.getElementById(displayId)?.hidePopover();
      }} />
    </WorkPopover>
  </>;
  const renderTask = (item: WorkItem, showProject = false) => <WorkTaskRow sceneId={sceneId} key={item.id} item={item} work={work}
    columns={showProject ? { ...goalColumns, project: true } : goalColumns}
    showChildren={showChildren} childProgress={children.has(item.id) ? workCompletion(children.get(item.id)!) : undefined}
    projectName={showProject ? projectNames.get(item.projectId) : undefined} parentTitle={titles.get(item.parentId)}
    run={rowRuns.get(item.activeRun?.taskId || item.runIds.at(-1) || '')} attention={attentionById.get(item.id)}
    menu={taskMenu(item)} open={() => work.select(item.id)} reportError={toastError} />;

  return <section data-work-scroll="page" className={`${styles.itemsPanel} ${styles.goalPanel}`} aria-label="事项目标">
    <div className={styles.goalContent}>
      <section className={detail.overview} aria-label="目标总览">
        <header className={detail.identity}>
          <GoalStatusPicker work={work} goal={goal} description={completion.label} className={detail.status}>
            <WorkIcon name={goal.status === 'done' ? 'check' : 'goal'} width="20" height="20" role="img" aria-hidden={false} aria-label={goalStateLabel[goal.status]} />
          </GoalStatusPicker>
          <h2>{goal.title}</h2>
          <WorkIconButton icon="edit" compact label="编辑目标" aria-haspopup="dialog" onClick={() => work.editGoal(goal)} />
          <WorkIconButton icon="more" compact label="目标操作" {...goalMenu} onClick={goalMenu.onContextMenu} />
        </header>
        {goal.outcome && <div className={detail.outcome}>
          <WorkDescription label="预期结果" limit={96} work={work}>
            <section aria-label="预期结果"><p>{goal.outcome}</p></section>
          </WorkDescription>
        </div>}
        {!!goal.acceptanceCriteria.length && <section className={detail.criteria} aria-label="验收条件">
          <h3>验收条件</h3>
          <WorkDescription label="验收条件" limit={112} work={work}>
            <WorkCriteriaList label="验收条件" values={goal.acceptanceCriteria} />
          </WorkDescription>
        </section>}
      </section>

      <div className={detail.sections}>
        <section className={detail.linkedWork} aria-label="关联工作">
          <header className={detail.workHeader}>
            <h3>关联工作</h3>
            {completion.total > 0 && <div role="group" aria-label="任务进度">
              <WorkProgress completion={completion} scope="goal" size={20} />
            </div>}
            <div className={detail.projectTools} aria-label="目标任务工具栏" role="group">
              {goal.status === 'active' && <WorkButton compact variant="secondary" icon="add"
                onClick={() => work.createItem({ projectId: '', goalIds: [goal.id] })}>添加任务</WorkButton>}
              {taskTools}
              <WorkIconButton icon="link" compact variant="secondary" label="添加关联工作" aria-haspopup="dialog" popoverTarget={addId} />
            </div>
          </header>
          <WorkPopover id={addId} label={linking === 'task' ? '直接支持的任务' : '添加关联工作'} align="end" initialFocus="[role='listbox']" onOpenChange={open => {
            if (!open) { setLinking(undefined); setProjectId(''); }
          }}>
            {linking === 'task' ? <>
              <WorkChoiceList key="link-tasks" label="直接支持的任务" searchLabel="搜索任务" multiple autoFocus selected={linkedTasks} busy={busy}
                options={relationChoices(allItems.map(item => ({
                  value: item.id, label: item.title, detail: projectNames.get(item.projectId) || '无项目',
                  action: linkedTasks.includes(item.id) ? '解除关联' : '关联',
                })), 'task')}
                onSelect={async itemId => {
                  setBusy(true);
                  try { await work.linkTaskGoal(itemId, goal.id, !linkedTasks.includes(itemId)); }
                  catch (error) { toastError(error); }
                  finally { setBusy(false); }
                }} />
              <div className={detail.linkActions}><WorkButton disabled={busy} onClick={closeAdd}>完成</WorkButton></div>
            </> : linking === 'project' ? <form className={styles.goalAttach} onSubmit={async event => {
              event.preventDefault();
              if (!projectId || busy) return;
              setBusy(true);
              try { await work.linkProject(projectId, goal.id); closeAdd(); }
              catch (error) { toastError(error); }
              finally { setBusy(false); }
            }}>
              <select aria-label="已有项目" autoFocus value={projectId} onChange={event => setProjectId(event.target.value)}>
                <option value="">选择已有项目</option>
                {available.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
              </select>
              <WorkButton type="submit" variant="secondary" disabled={busy || !projectId}>关联项目</WorkButton>
            </form> : <WorkChoiceList label="添加关联工作" options={[
              { value: 'project', label: '新建项目', icon: <WorkIcon name="project" width="14" height="14" /> },
              ...available.length ? [{ value: 'link', label: '关联已有项目', icon: <WorkIcon name="link" width="14" height="14" /> }] : [],
              ...allItems.length ? [{ value: 'task', label: '关联任务', icon: <WorkIcon name="task" width="14" height="14" /> }] : [],
            ]} onSelect={value => {
              if (value === 'project') { closeAdd(); addProject(goal.id); }
              else setLinking(value === 'task' ? 'task' : 'project');
            }} />}
          </WorkPopover>
          {!hasWork && goal.status === 'active' && <div className={detail.emptyWork}>
            <p>还没有关联项目或任务</p>
            <WorkButton icon="workflow" variant="primary" onClick={() => plan(goal)}>让 Being 编排</WorkButton>
            <WorkButton variant="secondary" onClick={() => addProject(goal.id)}>新建项目</WorkButton>
          </div>}
          {goal.status === 'active' && completion.completed > 0 && goalTasks.every(item => item.stage === 'done' || item.stage === 'cancelled') && <div className={detail.emptyWork}>
            <p>关联任务已完成，请核对目标的预期结果和验收条件。</p>
            <WorkButton variant="primary" icon="check" disabled={busy} onClick={async () => {
              setBusy(true);
              try { await work.saveGoal(goal.id, { status: 'done' }, goal.version); }
              catch (error) { toastError(error); }
              finally { setBusy(false); }
            }}>确认结项</WorkButton>
          </div>}
          {goal.status === 'done' && completion.remaining > 0 && <p className={detail.goalNotice}>目标已结项，仍有未完成任务</p>}
          {!!attention.length && <GoalSection work={work} title="需要关注" icon="question" summary={attention.length + ' 项'}>
            <ul className={styles.taskList}>{attention.map(item => renderTask(item, true))}</ul>
          </GoalSection>}
          {!!goalProjects.length && <section className={detail.contentSection} aria-label="关联项目">
            <h3 className={detail.workSubheading}>项目 <small>{goalProjects.length}</small></h3>
            <ul className={detail.projectRows}>{goalProjects.map(project => {
              const items = project.items.filter(item => !stage || item.stage === stage);
              const progress = workProjectProgress(allItems, project.id);
              const actions = projectMenu(project, [
                { label: '让 Being 安排', icon: 'conversation', run: () => delegate(project) },
              ]);
              return <Collapsible.Root asChild key={project.id + ':' + (stage ?? '')}
                {...work.collapsible('goal-project:' + project.id + ':' + (stage ?? ''), !!stage)}>
                <li className={detail.projectRow}>
                  <button type="button" className={detail.projectName} title={project.name} {...actions}
                    aria-description={progress.total && !progress.denominator ? progress.label : undefined} onClick={() => work.selectProject(project.id)}>
                    <WorkIcon name="project" width="16" height="16" /><span>{project.name}</span>
                    {progress.total > 0 && <small aria-hidden="true">{progress.total} 项任务</small>}
                  </button>
                  <WorkProgress completion={progress} scope="project" iconOnly />
                  {list && !!items.length && <Collapsible.Trigger asChild>
                    <WorkIconButton className={detail.projectToggle} icon="chevron-right" compact label={`展开 ${project.name} 的任务`} />
                  </Collapsible.Trigger>}
                  <WorkIconButton className={detail.projectMore} icon="more" compact label={`「${project.name}」的项目操作`}
                    {...actions} onClick={actions.onContextMenu} />
                  {list && <Collapsible.Content className={detail.projectTasks}>
                    <ul className={styles.taskList} aria-label={`${project.name}的任务`}>{items.map(item => renderTask(item))}</ul>
                  </Collapsible.Content>}
                </li>
              </Collapsible.Root>;
            })}</ul>
          </section>}
          {list && (visibleDirect.length > 0 || (goalProjects.length === 0 && directTasks.length > 0)) && <section className={detail.contentSection} aria-label="直接支持的任务">
            <h3 className={detail.workSubheading}>直接关联的任务</h3>
            {!!visibleDirect.length && <ul className={styles.taskList}>{visibleDirect.map(item => renderTask(item, true))}</ul>}
          </section>}
          {!list && !!goalTasks.length && <section className={detail.contentSection} aria-label="关联任务看板">
            <h3 className={detail.workSubheading}>任务看板</h3>
            <WorkTaskGroups sceneId={sceneId} work={work} grouping="stage" display={boardDisplay}
              groups={taskGroups(goalTasks.filter(item => !stage || item.stage === stage), 'stage', work.projects,
                taskFilterOptions(goalTasks, work.projects, ''), '', stage ? { stage: [stage] } : {}, boardDisplay)}
              showEmptyGroups filtering={!!stage} projectContext={false} busy={busy} open={row => work.select(row.id)}
              menu={taskMenu} rowRuns={rowRuns} attentionById={attentionById} reportError={toastError} />
          </section>}
          {stage && !goalTasks.some(item => item.stage === stage) && <p role="status" className={styles.hint}>当前没有「{workStages[stage]}」的任务。</p>}
        </section>
        {!!deliveredTasks.length && <section className={detail.contentSection} aria-label="相关成果">
          <h3>相关成果</h3>
          <ul className={detail.deliveries}>{deliveredTasks.map(item => <li key={item.id}>
            <details {...work.disclosure('goal-delivery:' + item.id)}>
              <summary title={item.title}>
                <WorkIcon name="file" width="16" height="16" /><span>{item.title}</span>
                <WorkIcon name="chevron-right" width="14" height="14" />
              </summary>
              <GoalTaskDelivery delivery={deliveries![item.id]} onPlace={onPlace} openArtifact={openArtifact} />
            </details>
          </li>)}</ul>
        </section>}
        <GoalSection work={work} title="历史与高级操作" icon="time">
          <div className={detail.actions}>
            {hasWork && <WorkButton compact variant="secondary" icon="workflow" onClick={() => plan(goal)}>让 Being 编排</WorkButton>}
            {!!goalProjects.length && <WorkButton compact variant="secondary" onClick={openCanvas}>编辑执行计划</WorkButton>}
            <WorkButton compact variant="secondary" icon="conversation" onClick={() => discuss(goal, stage)}>与 Being 一起看</WorkButton>
            {(goal.chatSource || goal.sourceSceneId) && <WorkButton compact variant="secondary" onClick={() => openSource(goal.chatSource?.sceneId || goal.sourceSceneId!, goal.chatSource?.seq)}>
              {goal.chatSource ? '查看原消息' : '打开来源对话'}
            </WorkButton>}
          </div>
          {selectedTask && <section className={detail.historyRecord} aria-label="目标编排">
            <h4>目标编排</h4>
            <div className={detail.historyControls}>
              <select aria-label="编排任务" value={selectedTask.id} onChange={event => setTaskId(event.target.value)}>
                {goalTasks.map(item => <option key={item.id} value={item.id}>{item.title} · {workStages[item.stage]}</option>)}
              </select>
              <WorkButton compact variant="secondary" onClick={() => work.select(selectedTask.id)}>查看任务</WorkButton>
            </div>
            <WorkAutomation key={selectedTask.id + ':wakeup'} item={selectedTask} work={work} sceneId={sceneId} kind="wakeup" />
            <WorkAutomation key={selectedTask.id + ':handoff'} item={selectedTask} work={work} sceneId={sceneId} kind="handoff" />
          </section>}
          {previousVersion && <section className={detail.historyRecord} aria-label="目标版本记录">
            <header><h4>目标版本记录</h4>
              {previousVersions.length > 1 ? <select aria-label="查看目标历史版本" value={previousVersion.version}
                onChange={event => setSelectedVersion(Number(event.target.value))}>
                {previousVersions.map(version => <option key={version.version} value={version.version}>v{version.version}</option>)}
              </select> : <small>v{previousVersion.version}</small>}
            </header>
            <h5>{previousVersion.title}</h5>
            {previousVersion.outcome && <p className={styles.itemDescription}>{previousVersion.outcome}</p>}
            {!!previousVersion.acceptanceCriteria.length && <section aria-label="历史版本验收条件">
              <h6>验收条件</h6>
              <WorkCriteriaList label="历史版本验收条件" values={previousVersion.acceptanceCriteria} />
            </section>}
          </section>}
          {!!splits?.length && <section className={detail.historyRecord} aria-label="拆分记录">
            <h4>拆分记录</h4>
            {splits.map(record => <WorkSplit key={record.id} record={record} open={id => id.startsWith('goal_') ? work.openGoals(id) : work.select(id)} />)}
          </section>}
        </GoalSection>
      </div>
    </div>
  </section>;
}

export function WorkGoalEditor({ work }: { work: WorkModel }) {
  const editor = work.goalEditor;
  const visible = !!editor && work.panel === 'goals' && (!work.goalId || editor.id === work.goalId) && !work.importing;
  const creating = !editor?.id;
  const title = creating ? '新建目标' : '编辑目标';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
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
    if (!editor || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      await work.saveGoal(editor.id, editor.fields, editor.version);
      if (work.goalEditor === editor) close();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const fields = editor?.fields;
  const requirements = fields && <>
    <label>预期结果<textarea className={styles.textField} aria-label="预期结果" rows={3} placeholder="描述完成后要交付的成果" value={fields.outcome} onChange={event => update({ outcome: event.target.value })} /></label>
    <label>验收条件<textarea className={styles.textField} aria-label="验收条件" rows={3} placeholder="写明如何判断目标已完成，每行一项" value={fields.acceptanceCriteria.join('\n')}
      onChange={event => update({ acceptanceCriteria: event.target.value.split('\n') })} /></label>
  </>;
  return <Dialog open={visible} busy={busy} onClose={close}
    className={`${styles.itemDialog} ${styles.standardDialog}`} aria-labelledby="work-goal-editor-title">
    {fields && <form className={`dialog-form ${styles.itemEditor}`} onKeyDown={event => {
      if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
    }} onSubmit={save}>
      <header className="dialog-heading"><h2 id="work-goal-editor-title">{title}</h2></header>
      <div className={`dialog-body ${styles.itemEditorBody}`} inert={busy}>
        <label>{creating ? '目标名称' : '标题'}<input className={styles.textField} autoFocus required maxLength={200} placeholder="例如，发布产品官网首版" value={fields.title} onChange={event => update({ title: event.target.value })} /></label>
        {creating ? <details className={detail.optionalRequirements}>
          <summary>
            <WorkIcon name="chevron-right" width="14" height="14" />
            <span>预期结果与验收条件</span>
            <small>选填</small>
          </summary>
          <div>{requirements}</div>
        </details> : requirements}
        {!creating && <label>状态<select value={fields.status} onChange={event => update({ status: event.target.value as WorkGoalFields['status'] })}>
            <option value="active">{goalStateLabel.active}</option><option value="done">{goalStateLabel.done}</option>
        </select></label>}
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
