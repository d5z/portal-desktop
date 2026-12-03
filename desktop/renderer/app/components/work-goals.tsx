import { WorkSplit } from '../../shared/components/work-split';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../../shared/icons/icon';
import { IconButton } from '../../shared/components/icon-button';
import { latestGoalObservations, type WorkAttentionEntry, workCompletion, workLifecycle, workProjectGoals, workStages, type WorkStage, type WorkGoal, type WorkItem } from '../../../shared/work';
import type { DesktopAPI, WorkProject } from '../../../shared/types';
import type { WorkModel } from '../models/work';
import { WorkTopology } from './work-topology';
import { WorkCriteria } from './work-criteria';
import { WorkDescription } from './work-description';
import { WorkTaskRow } from './work-task-row';
import { WorkStageMark } from './work-stage-mark';
import { WorkViewSwitch } from './work-view-switch';
import { WorkCollaborationButton, WorkCreationReceipt, WorkRecordCreate, WorkRecordListRow, WorkRecordFilter, WorkRecordSearch, workRecordLabels } from './work-record-fields';
import { WorkGoalFacts } from './work-goal-facts';
import { WorkRelationPicker } from './work-relations';
import { WorkTaskList, type WorkTaskMenu } from './work-task-list';
import { WorkChatSources } from './work-project-materials';
import type { WorkChatSource } from '../../../shared/work';
import { focusWorkPicker, workCompactTaskDate, workPickerKeys } from './work-task-properties';
import styles from './work.module.scss';
import { WorkDeliverySummaryList } from './work-delivery-review';

export function WorkGoalsPanel({ work, taskMenuProps, api, discussDecision, projects, addDirectory, discuss, discussDecisions, plan, draft, openSource, openCanvas, delegate }: {
  taskMenuProps: WorkTaskMenu;
  work: WorkModel;
  api: DesktopAPI;
  discussDecision: (item: WorkAttentionEntry) => void;
  projects: Array<WorkProject & { total: number; items: WorkItem[] }>;
  addDirectory: (goalId: string) => void;
  discuss: (goal?: WorkGoal, stage?: WorkStage) => void;
  discussDecisions: () => void;
  plan: (goal: WorkGoal) => void;
  draft: (title: string, id: string) => void;
  openSource: (source: WorkChatSource) => void;
  openCanvas: () => void;
  delegate: (project: WorkProject) => void;
}) {
  const goal = work.goal;
  const projectControlsId = useId();
  const [createdGoal, setCreatedGoal] = useState<{ id: string; title: string }>();
  const [allDecisions, setAllDecisions] = useState(false);
  const [decisions, setDecisions] = useState<WorkAttentionEntry[]>();
  const [queryError, setQueryError] = useState('');
  const [retry, setRetry] = useState(0);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('active');
  const [ownerFilter, setOwnerFilter] = useState('all');
  const panel = useRef<HTMLElement>(null);
  const directSection = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!work.goalId || !panel.current) return;
    const view = work.taskSettingsFor(work.goalId);
    panel.current.scrollTop = view.scrollTop;
    if (view.focusedId) panel.current.querySelector<HTMLButtonElement>(
      `button[data-work-item="${CSS.escape(view.focusedId)}"]`,
    )?.focus({ preventScroll: true });
  }, [work, work.goalId]);
  const home = !work.goalId;
  const endpoint = work.endpoint;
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
  const goalProjects = goal ? projects.filter(project => workProjectGoals(project).includes(goal.id)) : [];
  const tasks = work.snapshot?.items || [];
  const direct = goal ? tasks.filter(row => row.goalIds?.includes(goal.id)) : [];
  const remainingTasks = goal?.status === 'done' ? tasks.filter(item => workLifecycle(item) === 'open' &&
    (item.goalIds?.includes(goal.id) || goalProjects.some(project => project.id === item.projectId))).length : 0;
  const [topology, setTopology] = useState(false);
  const [stage, setStage] = useState<WorkStage>();
  const counts = new Map<WorkStage, number>();
  for (const project of goalProjects) {
    for (const item of project.items) counts.set(item.stage, (counts.get(item.stage) || 0) + 1);
  }
  const stages = (Object.keys(workStages) as WorkStage[]).filter(key => counts.has(key) || key === stage);
  const [expandedProjects, setExpandedProjects] = useState<string[]>([]);
  const owners = new Map(work.goals.flatMap(row => row.assignee ? ['role' in row.assignee
    ? [row.assignee.role, row.assignee.role === 'self' ? '本人' : 'Being'] as const
    : [row.assignee.townId, row.assignee.display || row.assignee.townId] as const] : []));
  const visibleGoals = work.goals.filter(row => (filter === 'archived' ? row.archived : !row.archived && row.status === filter) &&
    (ownerFilter === 'all' || (row.assignee ? ('role' in row.assignee ? row.assignee.role : row.assignee.townId) : '') === ownerFilter) &&
    [row.title, row.outcome].some(text => text.toLowerCase().includes(query.trim().toLowerCase())));
  const taskActions = goal && <>
    <WorkRelationPicker label="管理任务关联" icon="lucide-link-horizontal" keepOpen linkActions selected={direct.map(row => row.id)}
      choices={tasks.filter(row => !row.archived || row.goalIds?.includes(goal.id)).map(row => ({ id: row.id, name: row.title,
        context: work.projects.find(project => project.id === row.projectId)?.name || '无项目' }))}
      choose={async (id, add) => { await work.workRequest(`items/${id}/goals`, 'PATCH', { targetId: goal.id, add }); await work.refresh(); }} />
    <IconButton className={styles.goalIconAction} label="新建任务" onClick={() => work.openQuickTask({ kind: 'goalId', id: goal.id })}>
      <Icon name="lucide-plus" width="16" height="16" />
    </IconButton>
  </>;
  return <section ref={panel} className={`${styles.itemsPanel} ${styles.recordPanel} ${styles.goalPanel}`} aria-label="目标"
    onScroll={work.goalId ? event => work.rememberTaskScroll(event.currentTarget.scrollTop, work.goalId) : undefined}>
    <div className={goal ? styles.goalDetail : styles.goalContent}>
      {home && <>
        <header className={`${styles.recordListToolbar} ${styles.recordIndexToolbar}`}>
          <WorkRecordSearch aria-label="搜索目标" placeholder="搜索目标" value={query} onChange={event => setQuery(event.target.value)} />
          <WorkRecordFilter icon="lucide-circle-dot" aria-label="筛选目标生命周期" value={filter} onChange={event => setFilter(event.target.value)}>
            {Object.entries(workRecordLabels).map(([state, label]) => <option key={state} value={state}>{state === 'done' ? '达成' : label}</option>)}
          </WorkRecordFilter>
          <WorkRecordFilter icon="lucide-user-round" aria-label="筛选目标负责人" value={ownerFilter} onChange={event => setOwnerFilter(event.target.value)}>
            <option value="all">全部负责人</option><option value="">未指定</option>
            {[...owners].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </WorkRecordFilter>
          <WorkRecordCreate label="新建目标" field="希望达到的结果" draftKey={`plan-goal-draft:${work.endpoint}`}
            verify={async id => {
              setCreatedGoal(await work.workRequest<{ id: string; title: string }>('goals/goal_' + id));
              await work.refresh();
            }}
            create={async (title, creationId) => {
              const created = await work.saveRecord('goals', '', { title, creationId });
              setCreatedGoal({ id: created.id, title });
            }} />
          <WorkCollaborationButton onClick={() => discuss()} label={work.goals.length ? '让 Being 创建目标' : '去主对话创建'} />
        </header>
        {createdGoal && <WorkCreationReceipt title={createdGoal.title} label="查看目标"
          open={() => work.openGoals(createdGoal.id)} dismiss={() => setCreatedGoal(undefined)} />}
      </>}
      {goal ? <>
        <section className={styles.recordOverview} aria-label="目标总览">
          <WorkGoalFacts key={goal.id} work={work} goal={goal} remainingTasks={remainingTasks} linkedCount={goalProjects.length + direct.length}
            draft={() => draft(goal.title, goal.id)} plan={() => plan(goal)} discuss={() => discuss(goal, stage)}>
            <WorkChatSources sources={goal.chatSources} open={openSource} />
            {goal.outcome && <WorkDescription text={goal.outcome} label="查看完整预期结果" />}
          {!!goal.acceptanceCriteria.length && <WorkCriteria label="验收条件" values={goal.acceptanceCriteria} />}
          {goal.history.length > 1 && <details className={styles.planHistory}>
            <summary>目标版本记录</summary>
            {goal.history.slice(0, -1).reverse().map(version => <details key={version.version}>
              <summary>v{version.version} · {version.title}</summary>
              {version.outcome && <p className={styles.itemDescription}>{version.outcome}</p>}
              {!!version.acceptanceCriteria.length && <WorkCriteria label="验收条件" values={version.acceptanceCriteria} />}
            </details>)}
          </details>}
          </WorkGoalFacts>
        </section>
        <section className={styles.goalSection} aria-label="目标下的项目">
          <header className={styles.goalSectionHeader}>
            <h2>关联项目</h2>
            <div className={styles.goalTools}>
              {!!goalProjects.length && <>
                <IconButton className={styles.goalIconAction} label="项目显示选项" popoverTarget={projectControlsId + '-display'} aria-haspopup="dialog">
                  <Icon name="lucide-sliders-horizontal" width="16" height="16" strokeWidth="1.55" />
                </IconButton>
                <div id={projectControlsId + '-display'} popover="auto" role="dialog" aria-label="项目显示选项" onToggle={focusWorkPicker} onKeyDown={workPickerKeys}
                  className={`${styles.taskPropertyPopover} ${styles.taskActionMenu} ${styles.goalMenu}`}>
                  <WorkViewSwitch topology={topology} onChange={setTopology} />
                  {!topology && !!stages.length && <div className={styles.stageOverview} role="group" aria-label="按任务状态筛选">
                    <button type="button" aria-pressed={!stage} onClick={() => setStage(undefined)}>全部阶段</button>
                    {stages.map(key => <button key={key} type="button" aria-pressed={stage === key} onClick={() => setStage(key)}>
                      <WorkStageMark stage={key} />{workStages[key]} <span>{counts.get(key) || 0}</span>
                    </button>)}
                  </div>}
                  <button type="button" onClick={event => { event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover(); openCanvas(); }}>编排画布</button>
                </div>
              </>}
              <WorkRelationPicker label="管理项目关联" icon="lucide-link-horizontal" keepOpen linkActions selected={goalProjects.map(row => row.id)}
                choices={work.projects.filter(row => !row.archived || workProjectGoals(row).includes(goal.id)).map(row => ({
                  id: row.id, name: row.name, context: work.projects.some(other => other.id !== row.id && other.name === row.name) ? row.id.slice(-6) : undefined,
                }))}
                choose={async (id, add) => { await work.saveRecord('projects', id, { targetId: goal.id, add }, '/goals'); }} />
              <IconButton className={styles.goalIconAction} label="添加项目" popoverTarget={projectControlsId + '-add'} aria-haspopup="dialog">
                <Icon name="lucide-plus" width="16" height="16" />
              </IconButton>
              <div id={projectControlsId + '-add'} popover="auto" role="dialog" aria-label="添加项目" onToggle={focusWorkPicker} onKeyDown={workPickerKeys} className={`${styles.taskPropertyPopover} ${styles.taskActionMenu} ${styles.goalMenu}`}>
                <WorkRecordCreate secondary label="新建关联项目" field="项目名称" initialGoal={goal.id} goals={work.goals} create={async (name, creationId, goalId) => {
                  const created = await work.saveRecord('projects', '', { name, creationId, goalId });
                  work.followRecord('projects', created.id);
                }} />
                <button type="button" disabled={work.addingProject} onClick={event => {
                  event.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover();
                  addDirectory(goal.id);
                }}>{work.addingProject ? '正在添加…' : '添加项目目录'}</button>
              </div>
            </div>
          </header>
          {!topology && stage && <button type="button" className={styles.goalTextAction} onClick={() => setStage(undefined)}
            aria-label={`清除项目阶段筛选 · ${workStages[stage]}`}><WorkStageMark stage={stage} />{workStages[stage]}<Icon name="lucide-x" width="12" height="12" /></button>}
          {topology && goalProjects.length ? <WorkTopology items={goalProjects.flatMap(project => project.items)} projects={goalProjects} open={id => work.select(id)} />
            : goalProjects.length ? <ul className={styles.goalRows}>{goalProjects.map(project => {
              const visible = stage ? project.items.filter(item => item.stage === stage) : project.items;
              if (stage && !visible.length) return null;
              const progress = workCompletion(project.items);
              const expanded = expandedProjects.includes(project.id);
              const taskListId = projectControlsId + '-' + project.id;
              const alsoDirect = visible.filter(item => item.goalIds?.includes(goal.id));
              return <li key={project.id} className={styles.goalProjectEntry}>
                <div className={styles.goalProjectRow}>
                  <IconButton className={styles.goalIconAction} label={`${expanded ? '收起' : '展开'} ${project.name} 的任务`}
                    aria-expanded={expanded} aria-controls={taskListId} disabled={!visible.length} onClick={() => {
                      setExpandedProjects(current => expanded ? current.filter(id => id !== project.id) : [...current, project.id]);
                    }}>
                    <Icon name={expanded ? 'lucide-chevron-down' : 'lucide-chevron-right'} width="14" height="14" />
                  </IconButton>
                  <button type="button" className={styles.goalRowTitle} onClick={() => work.followRecord('projects', project.id, 'tasks')}>
                    <Icon name="lucide-folder" width="16" height="16" strokeWidth="1.55" /><span>{project.name}</span>
                  </button>
                  {progress.total > 0 && <span className={styles.goalProjectCount} title={progress.label} aria-label={progress.label}>{progress.completed}/{progress.total}</span>}
                  <IconButton className={styles.goalIconAction} label={`让 Being 在 ${project.name} 中安排任务`} onClick={() => delegate(project)}>
                    <Icon name="lucide-message-circle" width="15" height="15" strokeWidth="1.55" />
                  </IconButton>
                </div>
                <ul id={taskListId} hidden={!expanded} aria-label={`${project.name}的任务`} className={styles.taskList}>
                  {expanded && visible.filter(item => !item.goalIds?.includes(goal.id)).map(item => <WorkTaskRow key={item.id} item={item} rules={project.rules} {...taskMenuProps(item)}
                    parentTitle={item.parentId ? project.items.find(parent => parent.id === item.parentId)?.title : undefined}
                    onClick={() => work.select(item.id)} />)}
                  {expanded && alsoDirect.length > 0 && <li><button type="button" className={styles.goalTextAction} onClick={() => {
                    if (alsoDirect.length === 1) {
                      const id = alsoDirect[0].id;
                      const row = directSection.current?.querySelector<HTMLButtonElement>(`button[data-work-item="${CSS.escape(id)}"]`);
                      if (row?.checkVisibility()) row.focus();
                      else work.select(id);
                    } else {
                      directSection.current?.focus();
                    }
                  }}><Icon name="lucide-link-horizontal" width="14" height="14" />查看 {alsoDirect.length} 项直接关联的任务</button></li>}
                </ul>
              </li>;
            })}</ul> : <p className={styles.hint}>暂无关联项目</p>}
          {!topology && stage && !counts.has(stage) && <p role="status" className={styles.hint}>暂无此阶段的任务</p>}
        </section>
        <section ref={directSection} tabIndex={-1} className={styles.goalSection} aria-label="直接关联的任务">
          <WorkTaskList key={goal.id} work={work} taskMenuProps={taskMenuProps} scope={goal.id} scopedItems={direct}
            embeddedHeader={{ title: '关联任务', actions: taskActions, emptyMessage: '暂无关联任务' }} open={row => work.select(row.id)} />
        </section>
        <WorkDeliverySummaryList rows={work.snapshot?.formalDeliveries?.filter(row => direct.some(item => item.id === row.taskId) ||
          goalProjects.some(project => project.items.some(item => item.id === row.taskId)))} open={id => work.select(id)} />
        {work.snapshot?.splits?.filter(record => record.targets.some(target => target.id === goal.id)).map(record =>
          <WorkSplit key={record.id} record={record} open={id => id.startsWith('goal_') ? work.openGoals(id) : work.select(id)} />)}
      </> : work.goalId ? <p role="alert" className={styles.itemError}>找不到这个目标。</p>
        : !work.snapshot && work.loading ? <p role="status" className={styles.hint}>正在读取目标…</p> : <section aria-label="全部目标">
          {visibleGoals.length ? <ul className={styles.recordList}>{visibleGoals.map(row => {
            const observation = latestGoalObservations(row)[0];
            return <WorkRecordListRow key={row.id} icon="lucide-target" title={row.title} onOpen={() => work.openGoals(row.id)}
              description={observation ? undefined : '尚无进展记录'}
              detail={<>{row.outcome && <small>{row.outcome}</small>}
                {observation && <small><time dateTime={observation.date}>{workCompactTaskDate(observation.date)}</time>
                  {' · '}{observation.note || [observation.value, observation.metric?.unit].join(' ')}</small>}</>}
              state={row.archived ? 'archived' : row.status} status={row.archived ? '已归档' : row.status === 'done' ? '已达成' : workRecordLabels[row.status]} />;
          })}</ul> : <div className={styles.empty}>
            <h3>{work.goals.length ? '没有符合条件的目标' : '还没有目标'}</h3>
            {work.goals.length ? <button className={styles.secondaryButton} type="button" onClick={() => {
              setQuery(''); setFilter('active'); setOwnerFilter('all');
            }}>重置筛选</button> : <p>创建一个目标，记下你想达成什么。</p>}
          </div>}
        {(!!decisions?.length || queryError) && <details className={styles.goalAttention} aria-label="跨项目待处理">
          <summary className={styles.detailDisclosure}>
            <Icon name="lucide-message-circle-question-mark" width="14" height="14" />
            <span>跨项目待处理{decisions?.length ? ` · ${decisions.length}` : ''}</span><Icon name="lucide-chevron-right" width="14" height="14" />
          </summary>
          <div className={styles.goalActions}>
            {!!decisions?.length && <button type="button" onClick={discussDecisions}>与 Being 一起看</button>}
          </div>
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
        </details>}
        </section>}
    </div>
  </section>;
}
