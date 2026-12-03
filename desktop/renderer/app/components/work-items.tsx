import { EmptyResults } from '../../shared/components/empty-results';
import { WorkDelegations } from '../../shared/components/work-delegation';
import { WorkDeliveryReview } from './work-delivery-review';
import { TaskCollaboration } from '../../shared/components/work-collaboration';
import { useReducedMotion } from 'motion/react';
import { WorkSplit } from '../../shared/components/work-split';
import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { workActionStage, workDependencyWait, workEditableFields, workLifecycle, workLifecycles, workStages, type WorkChatSource, type WorkExecutionVersion, type WorkItem, type WorkPlanFields, type WorkResult, type WorkResultPage, type WorkStage } from '../../../shared/work';
import { workActive, workSessionStages, workStatus, type WorkModel } from '../models/work';
import { Icon, type IconName } from '../../shared/icons/icon';
import { IconButton } from '../../shared/components/icon-button';
import { LocalFileAction, LocalFileDirectory } from '../../shared/components/local-file-link';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { cleanContent } from '../../shared/lib/clean-content';
import { WorkspaceDrawer } from '../../shared/components/workspace-drawer';
import { WorkAutomation, workRuleStatus } from './work-automation';
import { WorkExecutorMark } from './work-executor-mark';
import { WorkCriteria } from './work-criteria';
import { WorkDescription } from './work-description';
import { WorkTaskRow } from './work-task-row';
import { WorkStageMark } from './work-stage-mark';
import { WorkTopology } from './work-topology';
import { WorkFileHistory } from './work-file-history';
import { WorkArtifactFile } from './work-artifacts';
import { WorkViewSwitch } from './work-view-switch';
import { WorkTaskNumber, WorkTaskPhase, WorkTaskProperty, WorkTaskState, WorkTaskTextEditor, focusWorkPicker, workPickerKeys, workPropertyText } from './work-task-properties';
import { WorkTaskList, type WorkTaskMenu } from './work-task-list';
import { WorkOwnershipPicker, WorkRelationPicker, WorkTaskTree } from './work-relations';
import { WorkRecordCreate } from './work-record-fields';
import { WorkChatSources, WorkDecisions, WorkProjectMaterials } from './work-project-materials';
import { SourceAddTag } from './plan-source/exported-controls';
import arcMenu from './plan-source/dropdown-menu.module.scss';
import { menuGlide } from '../../shared/components/react-bits/GlideSelectMotion';
import styles from './work.module.scss';

const taskListStages: WorkStage[] = ['review', 'blocked', 'in_progress', 'todo', 'backlog', 'done', 'cancelled'];

const date = (value: number) => new Date(value).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const taskHistoryLabels = { lifecycle: '生命周期', phase: '阶段', archived: '归档' };
function taskHistoryText(field: keyof typeof taskHistoryLabels, value: string) {
  if (field === 'lifecycle') return workLifecycles[value as keyof typeof workLifecycles];
  if (field === 'archived') return value === 'true' ? '已归档' : '未归档';
  return value || '无阶段';
}
const arranging = (item: WorkItem) => item.launches?.at(-1)?.status === 'starting' || (!!item.dispatch && !item.dispatch.error && item.dispatch.expiresAt > Date.now());
const dispatchStatus = (item: WorkItem) => item.launches?.at(-1)?.status === 'starting' ? '正在等待执行器启动'
  : item.launches?.at(-1)?.status === 'unconfirmed' ? '启动回执尚未确认，请先核对已有运行'
  : item.dispatch?.error || (item.dispatch
  ? arranging(item) ? item.dispatch.queued ? 'Being 正在安排' : '正在确认接管请求' : '接管请求已过期，可重新准备安排'
  : '');


function WorkPlanContent({ plan }: { plan: WorkPlanFields }) {
  if (!plan.confirmedExcerpt && !plan.goal && !plan.specification && !plan.acceptanceCriteria?.length)
    return <p className={styles.hint}>尚未填写规格和验收标准。</p>;
  return <>
    {plan.confirmedExcerpt && <blockquote className={styles.confirmedExcerpt}>
      <strong>确认方案原文</strong>
      <WorkDescription text={plan.confirmedExcerpt.text} label="查看完整方案摘录" />
    </blockquote>}
    {(plan.goal || plan.specification) && <dl className={styles.planContent}>
      {plan.goal && <div><dt>任务目标</dt><dd>{plan.goal}</dd></div>}
      {plan.specification && <div><dt>规格</dt><dd>{plan.specification.length > 220 ? <details className={styles.fullSpec}><summary>查看完整规格</summary>{plan.specification}</details> : plan.specification}</dd></div>}
    </dl>}
    {!!plan.acceptanceCriteria?.length && <WorkCriteria label="验收标准" values={plan.acceptanceCriteria} />}
  </>;
}

function WorkDeliveryRow({ run, review, open }: { run: WorkExecutionVersion; review: boolean; open?: () => void }) {
  return <>
    <div className={styles.deliveryHeading}>
      <WorkExecutorMark executor={run.executor} />
      <div>
        <strong>{run.deliveryVersion ? `交付 v${run.deliveryVersion}` : review ? '审核结果' : workStatus[run.status]}</strong>
        <span className={styles.deliveryMeta}>
          {run.goalRevision && <span>{`目标 v${run.goalRevision.version} · `}</span>}
          {run.planVersion && <span>{`要求 v${run.planVersion} · `}</span>}
          {(run.deliveryVersion || review) && <span>{`${workStatus[run.status]} · `}</span>}
          <time>{date(run.at)}</time>
        </span>
      </div>
      <IconButton className={styles.deliveryOpen} label="查看执行记录" disabled={!open} onClick={open}>
        <Icon name="lucide-chevron-right" width="16" height="16" strokeWidth="1.5" />
      </IconButton>
    </div>
    {!!run.files?.length && <ul>{run.files.map(file => <li key={file.source} title={`SHA-256 ${file.sha256}`}>
      <WorkArtifactFile file={file} />
    </li>)}</ul>}
  </>;
}

export function WorkItemsPanel({ work, sceneId, openArtifact, copyDirectory, shareStatus, plan, draft, openSource, openCanvas, beingAction, inConversation, showDetails, closeDetails, onPlace, sendResult, taskMenuProps, compactProperties, askBeingToRecord }: {
  work: WorkModel; sceneId: string; copyDirectory: (directory: string) => void; openArtifact: (url: string) => void;
  shareStatus: (item: WorkItem) => void;
  plan: (item: WorkItem) => void;
  draft: (title: string, id: string) => void;
  openSource: (source: WorkChatSource) => void;
  openCanvas: () => void;
  beingAction?: { label: string; open: () => Promise<void> };
  inConversation: boolean; showDetails: boolean; closeDetails: () => void;
  compactProperties: boolean;
  askBeingToRecord: () => void;
  onPlace: (target: PlaceTarget) => void;
  sendResult: (result: WorkResult, title: string) => Promise<unknown>;
  taskMenuProps: WorkTaskMenu;
}) {
  const reduceMotion = useReducedMotion();
  const items = work.snapshot?.items || [];
  const item = work.item;
  const panelRef = useRef<HTMLElement>(null);
  const listOrigin = useRef<{ id: string; project: string; top: number } | undefined>(undefined);
  const [propertiesOpen, setPropertiesOpen] = useState(false);
  const recordMenu = useId();
  const propertyMenu = useId();
  const query = work.query;
  const project = work.projectId;
  const taskListPanel = work.panel === 'items' || work.panel === 'projects' && work.projectPage === 'tasks';
  const allTasks = work.panel === 'items' && !work.itemId && !project;
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel || !taskListPanel) return;
    if (work.itemId) {
      panel.scrollTop = 0;
      return;
    }
    const origin = listOrigin.current;
    listOrigin.current = undefined;
    if (allTasks) panel.scrollTop = work.allTasksScrollTop;
    if (!allTasks && origin?.project !== project) return;
    if (!allTasks && origin) panel.scrollTop = origin.top;
    const targetId = allTasks ? work.taskViewSettings.focusedId : origin?.id;
    if (!targetId) return;
    const row = panel.querySelector<HTMLButtonElement>(`[data-work-item="${CSS.escape(targetId)}"]`);
    const target = row?.closest('ul')?.hidden ? row.closest('section')?.querySelector<HTMLButtonElement>('h3 button') : row;
    target?.focus({ preventScroll: true });
  }, [work, taskListPanel, work.itemId, project, allTasks, work.taskView, Boolean(work.snapshot)]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [topology, setTopology] = useState(false);
  const [link, setLink] = useState('');
  const [note, setNote] = useState('');
  const [historyItemId, setHistoryItemId] = useState('');
  const [defineDeliveryFor, setDefineDeliveryFor] = useState('');
  const [launchCheck, setLaunchCheck] = useState<{ itemId: string; text: string }>();
  const [launchChoice, setLaunchChoice] = useState<{ itemId: string; executor: string }>();
  const editRule = (button: HTMLButtonElement, kind: 'handoff' | 'wakeup') => {
    const form = button.closest('#work-item-details')?.querySelector<HTMLFormElement>(`form[data-work-rule="${kind}"]`);
    if (!form) return;
    for (let section = form.closest('details'); section; section = section.parentElement?.closest('details') ?? null) section.open = true;
    form.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'instant' : 'smooth' });
    form.querySelector('select')?.focus({ preventScroll: true });
  };

  const threads = work.threads;
  const runs = item?.runIds.slice().reverse().map(id => ({ id, task: threads.find(thread => thread.id === id)?.tasks.at(-1) }));
  const currentRun = runs?.find(row => row.task && workActive(row.task))?.task || runs?.[0]?.task;
  const workflow = item?.workflow;
  const executions = item?.executions || [];
  const formalDelivery = !!item && !!work.snapshot?.formalDeliveryTaskIds?.includes(item.id);
  const latestDelivery = ((workflow || item?.handoff?.runId) && executions.filter(run => run.deliveryVersion).at(-1)) || executions.at(-1);
  const previousExecutions = executions.filter(run => run !== latestDelivery).reverse();
  const checkpoints = workflow && [
    { id: workflow.workerTaskId, label: '执行', executor: item?.executor },
    { id: workflow.reviewTaskId, label: '审核', executor: item?.handoff?.executor },
  ].map(step => {
    const execution = executions.find(run => run.taskId === step.id);
    const task = runs?.find(run => run.id === step.id)?.task;
    return { ...step, status: execution?.status || task?.status, executor: execution?.executor || task?.executor || step.executor,
      canOpen: !!task, resultId: execution?.resultId };
  });
  const workerStatus = checkpoints?.[0].status;
  const reviewStatus = checkpoints?.[1].status;
  const workerFailed = !!workerStatus && !['queued', 'running', 'unknown', 'done'].includes(workerStatus);
  const showCallback = !!(workerFailed || workflow?.callback || workflow?.reviewError || (reviewStatus && !['queued', 'running', 'unknown'].includes(reviewStatus)));
  const showPlan = Boolean(item?.confirmedExcerpt || item?.goal || item?.specification || item?.acceptanceCriteria?.length ||
    item?.planHistory?.some(version => version.confirmedExcerpt || version.goal || version.specification || version.acceptanceCriteria?.length));
  const [earlierResults, setEarlierResults] = useState<WorkResultPage>();
  const [expandedResult, setExpandedResult] = useState('');
  const resultPage = work.snapshot?.results;
  const resultItems = [...new Map([...(earlierResults?.entries || []), ...(resultPage?.entries || [])].map(row => [row.id, row])).values()];
  const latestResult = latestDelivery && resultItems.find(result => result.id === latestDelivery.resultId);
  const latestSummary = latestResult && cleanContent(latestResult.summary).trim();
  const moreResults = earlierResults ? earlierResults.next : resultPage?.next;
  const itemProject = item && work.projects.find(project => project.id === item.projectId);
  const itemGoals = item?.goalIds?.length ? work.goals.filter(goal => item.goalIds?.includes(goal.id)) : [];
  const children = item ? items.filter(row => row.parentId === item.id && !row.archived) : [];
  const hasWorkContent = Boolean(item?.materials?.length || item?.decisions?.length || item?.acceptanceCriteria?.length);
  const hasExecution = Boolean(workflow || item?.runIds.length || item?.launches?.length || item?.handoff || item?.wakeup ||
    item?.workspace || item?.executor || item?.modelSelection || item?.isolated);
  const simpleTask = !(children.length || hasWorkContent || showPlan || formalDelivery || hasExecution || item?.artifacts.length);
  const reviewer = item?.handoff?.executor || (!item?.projectHandoffDisabled && itemProject?.rules?.handoff?.executor);
  const wakeup = item?.wakeup;
  const dependency = wakeup?.kind === 'task_done' ? items.find(row => row.id === wakeup.itemId) : undefined;
  const launchNotice = item && dispatchStatus(item);
  const assignedExecutor = item?.executor || item?.wakeup?.executor || itemProject?.rules?.executor;
  const availableExecutors = work.executorChoices.filter(agent => agent.available && agent.canExecute !== false);
  const launchExecutor = assignedExecutor || availableExecutors.find(agent => launchChoice?.itemId === item?.id && agent.id === launchChoice?.executor)?.id || availableExecutors[0]?.id;
  const ready = work.canExecute(launchExecutor);
  const showDirectStart = item && (workActionStage(item) === 'todo' || workActionStage(item) === 'blocked');
  const executor = showDirectStart ? assignedExecutor : currentRun?.executor || assignedExecutor;
  const waitingForDependency = showDirectStart && !item.runIds.length && workDependencyWait(item, items);
  const canStart = showDirectStart && !waitingForDependency && !busy && !arranging(item) && item.launches?.at(-1)?.status !== 'unconfirmed' &&
    sceneId && itemProject?.directory && !runs?.some(row => row.task && workActive(row.task));
  const pendingDecisions = item && work.snapshot?.workBlockers?.filter(row => row.itemId === item.id);
  const adopted = item?.acceptedResultId ? item.executions?.find(row => row.resultId === item.acceptedResultId) : undefined;
  const setupNotice = waitingForDependency || showDirectStart && (itemProject?.directory || item.runIds.length || item.executor || item.wakeup || item.handoff) && (!itemProject?.directory ? '选择项目目录后即可开始执行。' : !ready
    ? assignedExecutor ? '已指定的执行器当前不可用，可在任务设置中更换。' : '暂无可用执行器，请先连接执行器。' : '');
  const timeline: { key: string; at: number; text: string; icon: IconName; result?: WorkResult }[] = item ? [
    { key: 'created', at: item.createdAt, text: '创建任务', icon: 'lucide-plus' as const },
    ...(item.stageHistory || []).map((entry, idx) => ({ key: `stage-${idx}`, at: entry.at, text: `${workStages[entry.from]} → ${workStages[entry.to]}`, icon: 'lucide-refresh-cw' as const })),
    ...(item.taskHistory || []).map((entry, idx) => ({
      key: `task-change-${idx}`, at: entry.at, icon: 'lucide-pencil' as const,
      text: `${entry.actor === 'being' ? 'Being' : '用户'} · ${taskHistoryLabels[entry.field]} · ${taskHistoryText(entry.field, entry.before)} → ${taskHistoryText(entry.field, entry.after)}`,
    })),
    ...(item.propertyHistory || []).map((entry, idx) => ({
      key: `field-${idx}`, at: entry.at, icon: 'lucide-pencil' as const,
      text: `${entry.actor === 'being' ? 'Being' : '用户'} · ${workEditableFields[entry.field]} · ${workPropertyText(entry.field, entry.before)} → ${workPropertyText(entry.field, entry.after)}`,
    })),
    ...item.notes.map((entry, idx) => ({ key: `note-${idx}`, at: entry.at, text: entry.text, icon: 'lucide-message-circle' as const })),
    ...resultItems.filter(result => item.runIds.includes(result.taskId) || runs?.some(run => threads.find(thread => thread.id === run.id)?.tasks.some(task => task.id === result.taskId)))
      .map(result => ({ key: result.id, at: result.at, text: result.summary || workStatus[result.status], icon: 'lucide-file-text' as const, result })),
  ].sort((a, b) => b.at - a.at) : [];
  const projects = new Map(work.projects.map(value => [value.id, value]));
  const titles = new Map(items.map(row => [row.id, row.title]));
  const search = query.trim().toLocaleLowerCase('zh-CN');
  const rows = !item && taskListPanel && !allTasks ? items.filter(row => !row.archived &&
    (!project || (row.projectId || 'unassigned') === project) &&
    (topology || [row.title, row.description, ...row.labels].some(value => value.toLocaleLowerCase('zh-CN').includes(search)))
  ) : [];

  const byProject = new Map<string, WorkItem[]>();
  for (const row of rows) {
    const id = row.projectId || 'unassigned';
    if (!byProject.has(id)) byProject.set(id, []);
    byProject.get(id)!.push(row);
  }
  const projectLabel = (id: string) => projects.get(id)?.name || (id === 'unassigned' ? '未分配项目' : '未同步项目');

  async function perform(operation: () => Promise<unknown>) {
    if (busy) return;
    setError('');
    setBusy(true);
    try { await operation(); }
    catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  const openItem = (row: WorkItem) => {
    setNote('');
    setLink('');
    setError('');
    work.select(row.id);
  };
  const executionActions = item && <div className={styles.planActions}>
    <button type="button" onClick={() => plan(item)}>让 Being 编排</button>
    {itemProject && <button type="button" onClick={openCanvas}>编排画布</button>}
  </div>;
  const executionFacts = item && <dl className={styles.routeFacts}>
      <div><dt>{showDirectStart ? '本次执行' : currentRun ? '最近运行' : '执行'}</dt><dd>{showDirectStart && !assignedExecutor && availableExecutors.length
        ? <select aria-label="本次执行器" value={launchExecutor} disabled={!canStart} onChange={e => setLaunchChoice({ itemId: item.id, executor: e.target.value })}>
          {availableExecutors.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
        </select> : executor ? <WorkExecutorMark executor={executor} showName /> : '由 Being 选择'}{!showDirectStart && currentRun && <small>{workStatus[currentRun.status]}</small>}</dd></div>
      {item.isolated && <div><dt>工作树</dt><dd><span className={styles.branchName} title={item.workspace?.directory}>{item.workspace?.branch || '首次执行时创建'}</span>
        {item.workspace && <button type="button" onClick={() => copyDirectory(item.workspace!.directory)}>复制目录</button>}</dd></div>}
      <div><dt>审核</dt><dd>{reviewer ? <><WorkExecutorMark executor={reviewer} showName />{reviewer === 'being' && item.stage === 'review' && <small>{item.handoff?.callback?.delivered && item.handoff.callback.resultId === latestDelivery?.resultId ? ' · 已送审' : item.handoff?.callback?.error || ' · 等待送审'}</small>}</> : '人工验收'} <button type="button" onClick={e => editRule(e.currentTarget, 'handoff')}>设置审核</button></dd></div>
      {wakeup && <div><dt>触发条件</dt><dd>{dependency
        ? <button type="button" onClick={() => openItem(dependency)}>{dependency.title} · {workStages[dependency.stage]}</button>
        : wakeup.kind === 'at' ? date(wakeup.at) : wakeup.kind === 'children_done' ? '全部子任务完成' : '前置任务已移除'}
        <small>{workRuleStatus[wakeup.status]}</small>{wakeup.status === 'paused' && <button type="button" onClick={e => editRule(e.currentTarget, 'wakeup')}>设置自动接续</button>}</dd></div>}
  </dl>;
  const listRow = (row: WorkItem) => <WorkTaskRow key={row.id} item={row} showStage={!project} parentTitle={titles.get(row.parentId)}
    leading={project === 'unassigned' && <WorkTaskState work={work} item={row} compact />}
    rules={projects.get(row.projectId)?.rules} notice={dispatchStatus(row)}
    {...taskMenuProps(row)} onClick={() => {
      listOrigin.current = { id: row.id, project, top: panelRef.current!.scrollTop };
      openItem(row);
    }} />;
  const start = async (target: WorkItem) => {
    const launch = target.launches?.at(-1);
    const requestId = launch?.status === 'starting' || launch?.status === 'unconfirmed'
      ? launch.id : target.runIds.length ? crypto.randomUUID() : undefined;
    try {
      await work.workRequest(`items/${target.id}/runs`, 'POST', {
        scene_id: sceneId, request_id: requestId, executor: target.executor ? undefined : launchExecutor,
      });
    } finally {
      await work.refresh();
    }
  };
  const add = (event: FormEvent, action: 'notes' | 'artifacts') => {
    event.preventDefault();
    void perform(async () => {
      await work.workRequest(`items/${item!.id}/${action}`, 'POST', { value: action === 'notes' ? note : link });
      if (action === 'notes') setNote('');
      else setLink('');
      await work.refresh();
    });
  };
  const artifactForm = (label: string) => <details className={styles.addArtifact} key={item?.id}>
    <summary className={styles.detailDisclosure}>
      <Icon name="lucide-plus" width="14" height="14" /><span>{label}</span><Icon name="lucide-chevron-right" width="14" height="14" strokeWidth="1.5" />
    </summary>
    <form className={styles.inlineItemForm} onSubmit={event => add(event, 'artifacts')}>
      <input aria-label="产物链接或路径" placeholder="链接或项目内文件路径" value={link} onChange={event => setLink(event.target.value)} required />
      <button type="submit" disabled={busy}>{label}</button>
    </form>
  </details>;
  const markResultRead = async ({ id, read }: WorkResult) => {
    if (!read) {
      await work.workRequest('results/read', 'POST', { id });
      setEarlierResults(page => page && { ...page, entries: page.entries.map(entry => entry.id === id ? { ...entry, read: true } : entry) });
    }
  };
  const openResult = (result: WorkResult) => void perform(async () => {
    await markResultRead(result);
    work.select(result.taskId, result.id);
    await work.refresh();
  });
  const content = <>
    {error && !work.itemEditor && <p role="alert" className={styles.itemError}>{error}</p>}
    {work.panel === 'results' ? <div className={styles.resultInbox}>

      {!resultItems.length && <p className={styles.hint}>暂无新的完成或失败结果。</p>}
      {[...resultItems].sort((a, b) => b.at - a.at).map(result => {
        const title = items.find(row => row.runIds.includes(result.taskId))?.title || result.title.split('\n')[0];
        const expanded = expandedResult === result.id;
        const summary = expanded ? cleanContent(result.summary) : '';
        const detailsId = 'work-result-' + result.id;
        return <article className={styles.inboxResult} key={result.id} data-expanded={expanded}>
          <button className={styles.resultTitle} type="button" data-unread={!result.read} title={title}
            aria-expanded={expanded} aria-controls={detailsId} onClick={() => {
              setExpandedResult(expanded ? '' : result.id);
              if (!expanded && !result.read) void markResultRead(result).then(() => work.refresh()).catch(error => setError((error as Error).message));
            }}>
            <WorkExecutorMark executor={result.executor} />
            <span className={styles.resultName}>
              <span className={styles.resultText}>{!result.read && <span className={styles.srOnly}>未读 · </span>}{title}</span>
              <span className={styles.resultMeta}>
                <span>{workStatus[result.status]}</span>
                <time dateTime={new Date(result.at).toISOString()}>{date(result.at)}</time>
              </span>
            </span>
            <Icon className={styles.resultChevron} name={expanded ? 'lucide-chevron-down' : 'lucide-chevron-right'} width="14" height="14" />
          </button>
          <div id={detailsId} className={styles.resultPreview} hidden={!expanded}>
            {expanded && <>
              {summary ? <LocalFileDirectory.Provider value={work.snapshot?.tasks.find(task => task.id === result.taskId)?.workdir}>
                <ChatMessageMarkdown content={summary} className={styles.resultBody} onPlace={onPlace} />
              </LocalFileDirectory.Provider> : <p className={styles.hint}>这次执行没有结果正文。</p>}
              <div className={styles.resultActions}>
                <button type="button" disabled={busy} onClick={() => openResult(result)}>查看执行记录</button>
                <button className={styles.primaryButton} type="button" disabled={busy} title="将结果填入 Being 对话，确认后发送"
                  onClick={() => void perform(() => sendResult(result, title))}>
                  <Icon name="lucide-message-circle" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" />与 Being 一起看
                </button>
              </div>

            </>}
          </div>
        </article>;
      })}
      {moreResults && <button className={styles.moreResults} type="button" disabled={busy} onClick={() => void perform(async () => {
        const page = await work.workRequest<WorkResultPage>('results?before=' + encodeURIComponent(moreResults));
        setEarlierResults(previous => ({ ...page, entries: [...(previous?.entries || []), ...page.entries] }));
      })}>加载更早的结果</button>}
    </div> : <>
      {allTasks && <WorkTaskList key={work.endpoint + ':' + work.taskView} work={work} taskMenuProps={taskMenuProps} askBeingToRecord={askBeingToRecord} open={row => {
        work.updateTaskView({ focusedId: row.id, scrollTop: panelRef.current!.scrollTop });
        openItem(row);
      }} />}
      {!item && !allTasks && <>
        {work.itemId && !item && !work.loading && <p role="alert" className={styles.itemError}>此任务不存在或属于其他 Being。</p>}
        <div className={styles.taskListHeading}><h2>{project ? projectLabel(project) : '全部任务'}</h2>
          <span>{rows.length} 项任务</span>
          <WorkViewSwitch topology={topology} onChange={setTopology} />
        </div>
        <div className={styles.taskListToolbar}>
          <select aria-label="筛选项目" value={project} onChange={event => work.selectProject(event.target.value)}>
            <option value="">全部项目</option>
            {[...new Set([...projects.keys(), ...items.map(row => row.projectId || 'unassigned')])].map(id =>
              <option key={id} value={id}>{projectLabel(id)}</option>)}
          </select>
          {!topology && <label className={styles.searchField}>
            <Icon name="lucide-search" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <input type="search" aria-label="搜索任务" placeholder="搜索任务" value={query} onChange={event => { work.query = event.target.value; work.changed(); }} />
          </label>}
        </div>
        {topology && rows.length ? <WorkTopology items={rows} projects={work.projects} open={id => work.select(id)} /> : rows.length ? <div className={styles.taskGroups} role="region" aria-label="任务列表">
          {!project ? Array.from(byProject, ([id, group]) => {
            const goal = work.goalForProject(id);
            return <section key={id} className={styles.projectTaskGroup} aria-label={projectLabel(id)}>
              <h3><button type="button" onClick={() => work.selectProject(id)}>
                <Icon name="lucide-folder" width="16" height="16" strokeWidth="1.5" />
                <span className={styles.projectIdentity}><strong>{projectLabel(id)}</strong>
                  {goal && <small title={goal.title}>{goal.title}</small>}
                </span>
                <small>{group.length} 项</small>
                <Icon name="lucide-chevron-right" width="14" height="14" strokeWidth="1.5" />
              </button></h3>
              <ul className={styles.taskList}>{group.map(listRow)}</ul>
            </section>;
          }) : taskListStages.map(stage => {
            const group = rows.filter(row => row.stage === stage);
            const expanded = !!search || (work.taskStageExpansion.get(stage) ?? (stage !== 'done' && stage !== 'cancelled'));
            const groupId = 'work-task-group-' + stage;
            return group.length > 0 && <section key={stage} aria-label={workStages[stage]}>
              <h3><button type="button" aria-expanded={expanded} aria-controls={groupId} disabled={!!search} onClick={() => {
                work.taskStageExpansion.set(stage, !expanded);
                work.changed();
              }}>
                <WorkStageMark stage={stage} /><span>{workStages[stage]}</span><small>{group.length}</small>
                <Icon name={expanded ? 'lucide-chevron-down' : 'lucide-chevron-right'} width="14" height="14" strokeWidth="1.5" />
              </button></h3>
              <ul className={styles.taskList} id={groupId} hidden={!expanded}>{group.map(listRow)}</ul>
            </section>;
          })}
        </div> : (search && !topology ? <EmptyResults title="没有匹配的任务" description="试试任务标题、描述或标签。"
          action={{ label: '清除搜索', onClick: () => { work.query = ''; work.changed(); } }} />
          : <EmptyResults title="暂无任务" description="可以让 Being 安排第一项工作。" />)}
      </>}
      {item && <div key={item.id} id="work-item-details" className={styles.itemDetail}
        data-plan-task data-simple-task={simpleTask || undefined} data-compact-properties={compactProperties || undefined} role="region" aria-label="任务详情">
        <div className={styles.taskHeading}>
        <div className={styles.taskSummary}>
          <header className={styles.itemDetailHeader}>
            <div className={styles.taskTitleRow}>
              <WorkTaskState work={work} item={item} compact />
              <WorkTaskTextEditor work={work} item={item} field="title" onPlace={onPlace} />
            </div>
            <div className={styles.itemHeaderActions}>
              <IconButton label="更多任务操作" popoverTarget={recordMenu} aria-haspopup="dialog">
                <Icon name="lucide-ellipsis" width="18" height="18" />
              </IconButton>
              {inConversation && <IconButton label="关闭任务详情" onClick={() => { closeDetails(); setError(''); }}><Icon name="lucide-x" width="16" height="16" /></IconButton>}
            </div>
            <div id={recordMenu} popover="auto" role="dialog" aria-label="更多任务操作"
              className={`${styles.taskPropertyPopover} ${styles.taskActionMenu}`} {...menuGlide} data-plan-glide
              onClick={event => {
                if ((event.target as HTMLElement).closest('button:enabled')) event.currentTarget.hidePopover();
              }}>
              <span className="glide-select__pill" aria-hidden="true" />
              <button type="button" onClick={() => draft(item.title, item.id)}>
                <Icon name="lucide-message-circle" width="16" height="16" />和 Being 一起处理
              </button>
              <button type="button" disabled={busy} autoFocus onClick={() => {
                setError(''); work.itemEditor = { id: item.id, fields: item, original: item, expectedVersion: item.planHistory?.at(-1)?.version || 1 }; work.changed();
              }}><Icon name="lucide-pencil" width="16" height="16" />编辑任务</button>
              <button type="button" onClick={() => shareStatus(item)}>
                <Icon name="lucide-share-2" width="16" height="16" strokeWidth="1.55" />分享状态给其他 Being
              </button>
              {beingAction && (item.runIds.length > 0 || !!itemProject?.directory || item.handoff || item.wakeup) && <button type="button"
                disabled={busy} title="加入 Being 对话草稿" onClick={() => void perform(beingAction.open)}>
                <Icon name="lucide-user-round" width="16" height="16" />{beingAction.label}
              </button>}
              {showDirectStart && itemProject?.directory && <button type="button" disabled={!canStart || !ready} onClick={() => void perform(() => start(item))}>
                <Icon name={item.runIds.length ? 'lucide-refresh-cw' : 'play-20'} width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />
                {item.runIds.length ? '重新执行' : '开始执行'}
              </button>}
            </div>
          </header>
          {(item.acceptedResultId || pendingDecisions?.length || item.wakeup?.status === 'armed' || item.selfStartedAt || item.chatSources?.length) &&
            <div className={styles.taskFacts}>
              {pendingDecisions?.map((row, index) => <p className={styles.itemError} key={index}>需要你的决定 · {row.reason}</p>)}
              {item.wakeup?.status === 'armed' && <p>下一步 · {item.wakeup.instruction}</p>}
              {adopted ? <button type="button" className={styles.factLink} onClick={() => work.select(adopted.taskId, adopted.resultId)}>
                当前采用成果{item.acceptedDeliveryVersion ? ` · v${item.acceptedDeliveryVersion}` : ''}
              </button> : item.acceptedResultId && <p>当前采用成果{item.acceptedDeliveryVersion ? ` · v${item.acceptedDeliveryVersion}` : ''} · 原回执暂不可查看</p>}
              <WorkChatSources sources={item.chatSources} open={openSource} />
              {!!item.chatSources?.length && <TaskCollaboration endpoint={work.endpoint} taskId={item.id} openSource={openSource} />}
              {!!item.chatSources?.length && <WorkDelegations endpoint={work.endpoint} taskId={item.id} openSource={openSource} openPlace={onPlace} />}
              {item.selfStartedAt && <p>本人已开工 · {date(item.selfStartedAt)}</p>}
            </div>}
          <section className={styles.taskBrief} aria-label="任务说明"><WorkTaskTextEditor work={work} item={item} field="description" onPlace={onPlace} /></section>
          {currentRun && <span className={styles.runFact}>{workStatus[currentRun.status]}</span>}
        </div>
        {(launchNotice || setupNotice || launchCheck?.itemId === item.id) && <div className={styles.itemRunNotice}>
          {(launchNotice || setupNotice) && <p role="status">{launchNotice || setupNotice}</p>}
          {['starting', 'unconfirmed'].includes(item.launches?.at(-1)?.status || '') && <button type="button" disabled={busy} onClick={() => void perform(async () => {
            const reply = await work.workRequest<{ status: string }>(`items/${item.id}/dispatch`);
            setLaunchCheck({ itemId: item.id, text: reply.status === 'started' ? '已找到原执行会话。' : reply.status === 'starting' ? '原派发正在启动。'
              : reply.status === 'failed' ? '已确认原派发未启动，可以重试。' : '暂未查到原执行会话。' });
            await work.refresh();
          })}>查询原派发</button>}
          {launchCheck?.itemId === item.id && <p role="status">{launchCheck.text}</p>}
        </div>}
        </div>
        <details className={styles.taskProperties} aria-label="属性" open={simpleTask || !compactProperties || propertiesOpen}
          onToggle={event => {
            if (compactProperties && !simpleTask) setPropertiesOpen(event.currentTarget.open);
            else if (!event.currentTarget.open) event.currentTarget.open = true;
          }}
          onFocusCapture={event => {
            if (!compactProperties && event.target instanceof Element && event.target.closest('[popover]')) setPropertiesOpen(true);
          }}>
          <summary className={compactProperties && !simpleTask ? styles.detailDisclosure : undefined} tabIndex={compactProperties && !simpleTask ? undefined : -1}
            onClick={event => { if (!compactProperties || simpleTask) event.preventDefault(); }}>
            {compactProperties && !simpleTask && <Icon name="lucide-sliders-horizontal" width="14" height="14" />}
            <span>属性</span>
            {compactProperties && !simpleTask && <Icon name="lucide-chevron-right" width="14" height="14" />}
          </summary>
          <div className={styles.taskPropertyStack}>
            {(['planDate', 'dueDate', 'assignee', 'priority', 'labels'] as const).map(field => {
              const populated = field === 'labels' ? item.labelIds?.length || item.labels.length
                : field === 'priority' ? item.priority !== 'none' : Boolean(item[field]);
              return populated ? <WorkTaskProperty key={field} work={work} item={item} field={field} compact={simpleTask} /> : null;
            })}
            {item.phaseId && <WorkTaskPhase work={work} item={item} compact={simpleTask} />}
            {work.snapshot?.taskSettings?.numericFields?.filter(field => item.numericValues?.[field.id] !== undefined)
              .map(field => <WorkTaskNumber key={item.id + field.id} work={work} item={item} field={field} />)}
            <SourceAddTag popoverTarget={propertyMenu} aria-haspopup="dialog" />
            <div id={propertyMenu} popover="auto" role="dialog" aria-label="添加属性"
              className={`${arcMenu.menu} ${styles.taskPropertyPopover} ${styles.propertyPicker}`} {...menuGlide} data-plan-glide
              onKeyDown={workPickerKeys} onToggle={focusWorkPicker}>
              <span className="glide-select__pill" aria-hidden="true" />
              {(['planDate', 'dueDate', 'priority', 'assignee', 'labels'] as const).map(field =>
                <WorkTaskProperty key={field} work={work} item={item} field={field} option />)}
              <div className={arcMenu.separator} role="separator" />
              <details className={styles.extraProperties} data-glide-ignore>
                <summary className={arcMenu.item}>
                  <span className={arcMenu.icon}><Icon name="lucide-ellipsis" width="16" height="16" /></span>更多属性
                  <Icon name="lucide-chevron-right" width="14" height="14" />
                </summary>
                <WorkTaskState work={work} item={item} />
                <WorkTaskPhase work={work} item={item} />
                {work.snapshot?.taskSettings?.numericFields?.map(field => <WorkTaskNumber key={field.id} work={work} item={item} field={field} />)}
                <WorkOwnershipPicker work={work} item={item} />
                <WorkRelationPicker label="关联目标" keepOpen selected={item.goalIds || []}
                  choices={work.goals.filter(row => !row.archived || item.goalIds?.includes(row.id)).map(row => ({ id: row.id, name: row.title, context: row.id.slice(-6) }))}
                  choose={async (targetId, add) => { await work.workRequest(`items/${item.id}/goals`, 'PATCH', { targetId, add }); await work.refresh(); }} />
                <WorkRecordCreate secondary label="新建关联目标" field="希望达到的结果" create={async (title, creationId) => {
                  const goal = await work.saveRecord('goals', '', { title, creationId, taskId: item.id });
                  work.openGoals(goal.id);
                }} />
                {!!item.referenceProjectIds?.length && <WorkRelationPicker label="引用此任务的项目" keepOpen selected={item.referenceProjectIds}
                  choices={work.projects.filter(row => item.referenceProjectIds?.includes(row.id)).map(row => ({ id: row.id, name: row.name, context: row.id.slice(-6) }))}
                  choose={async (targetId, add) => { await work.workRequest(`items/${item.id}/references`, 'PATCH', { targetId, add }); await work.refresh(); }} />}
              </details>
            </div>
            {(item.parentId || itemProject) && <section className={styles.taskRelations}>
              <h3>{item.parentId ? '上级任务' : '项目'}</h3>
              {item.parentId ? <button type="button" onClick={() => work.select(item.parentId)}>
                <Icon name="lucide-chevron-right" width="14" height="14" strokeWidth="1.6" />{items.find(row => row.id === item.parentId)?.title || '原上级不可用'}
              </button> : <button type="button" onClick={() => work.openProjects(itemProject!.id, 'tasks')}>
                <Icon name="lucide-folder" width="14" height="14" strokeWidth="1.6" />{itemProject!.name}
              </button>}
            </section>}
            {!!itemGoals.length && <section className={styles.taskRelations}>
              <h3>关联目标</h3>
              {itemGoals.map(goal => <button type="button" key={goal.id} onClick={() => work.openGoals(goal.id)}>
                <Icon name="lucide-target" width="14" height="14" strokeWidth="1.6" />{goal.title}
              </button>)}
            </section>}
          </div>
        </details>
        <div className={styles.itemDetailLayout}>
          {!!children.length && <section aria-label="子任务关系">
            <h3 className={styles.detailSectionTitle}>子任务 <small>{children.filter(row => workLifecycle(row) === 'done').length} / {children.length}</small>
              <IconButton label="添加子任务" onClick={() => work.openQuickTask({ kind: 'parentId', id: item.id })}>
                <Icon name="lucide-plus" width="14" height="14" strokeWidth="1.6" />
              </IconButton>
            </h3>
            <WorkTaskTree work={work} items={items.filter(row => !row.archived)} parentId={item.id} />
          </section>}
          {itemProject && (itemProject.sharedRules || itemProject.materials?.length || itemProject.decisions?.length) ? <details>
            <summary>项目资料与规则 · {itemProject.name}</summary>
            <button type="button" onClick={() => work.openProjects(itemProject.id)}>打开原项目</button>
            <WorkDecisions work={work} kind="projects" record={itemProject} openUrl={openArtifact} />
            {itemProject.sharedRules && <p>{itemProject.sharedRules}</p>}
            <WorkProjectMaterials work={work} project={itemProject} openUrl={openArtifact} />
          </details> : null}
          {showPlan && <section className={styles.itemPlan} aria-label="任务总览">
            <header><h3 className={styles.detailSectionTitle}><Icon name="lucide-list-todo" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />任务总览</h3><span>要求 v{item.planHistory?.at(-1)?.version || 1}</span></header>
            <WorkPlanContent plan={item} />
            {(item.planHistory?.length || 0) > 1 && <details className={styles.planHistory}>
              <summary>要求版本记录</summary>
              {item.planHistory!.slice().reverse().map(version => <details key={version.version}>
                <summary>v{version.version} · {version.source === 'being' ? 'Being' : '用户'} · {date(version.at)}</summary>
                {version.title !== item.title && <strong>{version.title}</strong>}
                {version.description && version.description !== item.description && <p className={styles.itemDescription}>{version.description}</p>}
                <WorkPlanContent plan={version} />
              </details>)}
            </details>}
          </section>}
          {item.completionJudgement && workLifecycle(item) === 'done' && <p>完成依据 · {item.completionJudgement.basis}{item.completionJudgement.exception && ` · 例外：${item.completionJudgement.exception}`}</p>}
          <details className={styles.taskContent} data-has-content={hasWorkContent || undefined} open={hasWorkContent || undefined}>
            <summary><Icon name={hasWorkContent ? 'lucide-chevron-right' : 'lucide-plus'} width="15" height="15" />
              {hasWorkContent ? '资料、决定与完成条件' : '添加工作内容'}</summary>
            <WorkProjectMaterials work={work} project={item} kind="items" edit openUrl={openArtifact} />
            <WorkDecisions work={work} kind="items" record={item} edit openUrl={openArtifact} />
            <div className={styles.taskWorkActions}>
              <WorkTaskTextEditor work={work} item={item} field="acceptanceCriteria" onPlace={onPlace} />
              {!formalDelivery && !item.archived && defineDeliveryFor !== item.id && <button type="button" onClick={() => setDefineDeliveryFor(item.id)}>
                <Icon name="lucide-file-text" width="14" height="14" strokeWidth="1.6" />约定交付
              </button>}
              {!item.artifacts.length && !item.runIds.length && !itemProject?.directory && artifactForm('登记已有成果')}
            </div>
          </details>
          {(formalDelivery || defineDeliveryFor === item.id || !!work.focusCheck || !!work.deliveryVersion) ? <WorkDeliveryReview key={item.id + ':review'} task={item}
            work={work} requested={defineDeliveryFor === item.id} openCheck={work.focusCheck || undefined} openVersion={work.deliveryVersion || undefined} openUrl={openArtifact} openSource={openSource} /> : null}
          {hasExecution && <section className={styles.itemPlan} aria-label="执行编排">
            <header><h3 className={styles.detailSectionTitle}>执行编排</h3>{executionActions}</header>
            {executionFacts}
          </section>}
        {work.snapshot?.splits?.filter(record => record.targets.some(target => target.id === item.id)).map(record =>
          <WorkSplit key={record.id} record={record} open={id => id.startsWith('goal_') ? work.openGoals(id) : work.select(id)} />)}
          {(latestDelivery || workflow) && <section className={styles.itemPlan} aria-label="执行与交付版本">
            <header><h3 className={styles.detailSectionTitle}><Icon name="lucide-workflow" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />执行与交付版本</h3>{item.acceptedDeliveryVersion && <span className={styles.deliveryAccepted}><Icon name="chat-check" width="13" height="13" strokeWidth="1.7" />原采用 v{item.acceptedDeliveryVersion}</span>}</header>
            {workflow && checkpoints && <ol className={styles.runCheckpoints} role="list" aria-label="执行检查点">
              {checkpoints.map(({ id, label, executor, status, canOpen, resultId }, index) => <li key={label}
                aria-current={!showCallback && (workerStatus === 'done' ? index === 1 : index === 0) ? 'step' : undefined}>
                <WorkStageMark stage={index === 1 && workerFailed ? 'cancelled' : index === 1 && workflow.reviewError ? 'blocked' : status ? workSessionStages[status] : 'todo'} />
                <div><strong>{label}</strong><small>{executor && <WorkExecutorMark executor={executor} showName />}</small></div>
                <span>{index === 1 && workerFailed ? '已跳过' : index === 1 && workflow.reviewError ? '派发失败' : status || id ? workStatus[status ?? 'unknown'] : '等待派发'}</span>
                {canOpen && id && <IconButton label={`查看${label}记录`} onClick={() => work.select(id, resultId)}>
                  <Icon name="lucide-chevron-right" width="14" height="14" strokeWidth="1.5" />
                </IconButton>}
              </li>)}
              <li aria-current={showCallback && !workflow.callback?.delivered ? 'step' : undefined}>
                <WorkStageMark stage={workflow.callback?.delivered ? 'done' : workflow.callback?.retryAt ? 'in_progress' : workflow.callback?.error ? 'blocked' : 'todo'} />
                <div><strong>Portal 回执</strong></div>
                <span>{workflow.callback?.delivered ? '已送达' : workflow.callback?.retryAt ? '重试中' : workflow.callback?.error ? '送达失败' : '等待发送'}</span>
              </li>
              {item.stage === 'review' || item.stage === 'done' ? <li aria-current={item.stage === 'review' && workflow.callback?.delivered ? 'step' : undefined}>
                <WorkStageMark stage={item.stage} />
                <div><strong>人工验收</strong></div>
                <span>{item.stage === 'done' ? '已结案' : '待确认'}</span>
              </li> : null}
            </ol>}
            {(workflow?.reviewError || workflow?.callback?.error) && <p className={styles.hint}>{[workflow.reviewError, workflow.callback?.error].filter(Boolean).join(' · ')}</p>}
            {latestDelivery && <div className={styles.latestDelivery}>
              <WorkDeliveryRow run={latestDelivery} review={latestDelivery.taskId === workflow?.reviewTaskId}
                open={threads.some(thread => thread.id === latestDelivery.taskId || thread.tasks.some(task => task.id === latestDelivery.taskId))
                  ? () => work.select(latestDelivery.taskId, latestDelivery.resultId) : undefined} />
              {!formalDelivery && item.executionFact === 'review' && workLifecycle(item) === 'open' && latestResult?.status === 'done' &&
                <><button type="button" disabled={busy} onClick={() => void perform(async () => {
                  await work.workRequest(`items/${item.id}/acceptance`, 'POST', {
                    resultId: latestResult.id, expectedVersion: item.planHistory?.at(-1)?.version || 1,
                  });
                  await work.refresh();
                })}>采用此版并完成任务</button></>}
              {latestSummary && <details className={styles.deliverySummary} key={latestResult.id}>
                <summary className={styles.detailDisclosure}>
                  <Icon name="lucide-file-text" width="14" height="14" strokeWidth="1.5" />
                  <span>结果摘要</span><Icon name="lucide-chevron-right" width="14" height="14" />
                </summary>
                <LocalFileAction.Provider value={undefined}>
                  <ChatMessageMarkdown content={latestSummary} className={styles.resultBody} onPlace={onPlace} />
                </LocalFileAction.Provider>
              </details>}
            </div>}
            {!!previousExecutions.length && <details className={styles.executionHistory} key={item.id}>
              <summary className={styles.detailDisclosure}>
                <Icon name="chat-clock" width="14" height="14" strokeWidth="1.5" />
                <span>其他执行记录 <small>{previousExecutions.length}</small></span>
                <Icon name="lucide-chevron-right" width="14" height="14" strokeWidth="1.5" />
              </summary>
              <ol className={styles.deliveryHistory}>{previousExecutions.map(run => <li key={run.resultId}>
                <WorkDeliveryRow run={run} review={run.taskId === workflow?.reviewTaskId}
                  open={threads.some(thread => thread.id === run.taskId || thread.tasks.some(task => task.id === run.taskId))
                    ? () => work.select(run.taskId, run.resultId) : undefined} />
              </li>)}</ol>
            </details>}
          </section>}
          {!!runs?.length && <details className={styles.executionHistory} key={item.id + ':runs'}>
            <summary className={styles.detailDisclosure}>
              <Icon name="chat-clock" width="14" height="14" strokeWidth="1.5" />
              <span>执行记录 <small>{runs.length}</small></span>
              <Icon name="lucide-chevron-right" width="14" height="14" />
            </summary>
            {runs.map(({ id, task }) => {
              return <div key={id}>
                <div className={styles.resultRow}>
                  <button type="button" disabled={!task} aria-current={inConversation && work.selected?.id === id ? 'true' : undefined} onClick={() => work.select(id)}>
                    {task ? <span className={styles.executorTitle}><WorkExecutorMark executor={task.executor || 'internal'} showName /> 查看运行</span> : '等待同步'}
                  </button>
                  {task && <span>{workStatus[task.status]} · {date(task.createdAt)}</span>}
                </div>
              </div>;
            })}
          </details>}
          {!!item.runEnvironments && Object.keys(item.runEnvironments).length > 0 && <details className={styles.executionHistory}>
            <summary className={styles.detailDisclosure}>历史运行的项目上下文</summary>
            {Object.entries(item.runEnvironments).reverse().map(([id, environment]) => {
              const originalProject = work.projects.find(row => row.id === environment.projectId);
              const task = runs?.find(row => row.id === id)?.task;
              return <details key={id} data-work-environment={id}>
                <summary>这次运行的项目上下文{task && ' · ' + date(task.createdAt)}</summary>
                {originalProject && <button type="button" className={styles.factLink} onClick={() => work.openProjects(originalProject.id)}>{originalProject.name}</button>}
                {environment.branch && <p>工作树 · {environment.branch}</p>}
                {environment.sharedRules && <p>{environment.sharedRules}</p>}
                {!!environment.materialVersions?.length && <ul>{environment.materialVersions.map(row =>
                  <li key={row.id}>{row.title} · {date(row.at)}</li>)}</ul>}
              </details>;
            })}
          </details>}
          <WorkFileHistory key={item.id} work={work} item={item} directory={item.workspace?.directory || itemProject?.directory} />
          {(item.artifacts.length > 0 || item.runIds.length > 0 || itemProject?.directory) && <section className={styles.itemPlan} aria-label="产物">
            {item.artifacts.length > 0 && <header><h3 className={styles.detailSectionTitle}><Icon name="lucide-folder" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />产物</h3></header>}
            {item.artifacts.map(url => <div className={styles.resultRow} key={url}>{url.startsWith('https://')
              ? <button className={styles.inlineMark} type="button" onClick={() => openArtifact(url)}>
                <Icon name="chat-external-link" width="14" height="14" strokeWidth="1.5" />{url}
              </button>
              : <WorkArtifactFile file={{ path: url, name: url.split(/[\\/]/).at(-1) || url }} />}</div>)}
            {artifactForm('添加产物')}
          </section>}
          <details className={styles.itemPlan} key={item.id + ':activity'} open={!simpleTask || undefined}>
            <summary className={styles.detailDisclosure}>
              <Icon name="lucide-history" width="14" height="14" strokeWidth="1.55" />
              <span>任务动态</span><Icon name="lucide-chevron-right" width="14" height="14" />
            </summary>
            <ol className={styles.itemTimeline}>{(historyItemId === item.id ? timeline : timeline.slice(0, 4)).map(entry => <li key={entry.key}>
              <span className={styles.timelineIcon}><Icon name={entry.icon} width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.5" /></span>
              {entry.result ? <button type="button" onClick={() => openResult(entry.result!)}>{workStatus[entry.result.status]} · 查看执行结果</button> : <p>{entry.text}</p>}
              <time>{date(entry.at)}</time>
            </li>)}</ol>
            {timeline.length > 4 && <button className={styles.factLink} type="button" aria-expanded={historyItemId === item.id}
              onClick={() => setHistoryItemId(historyItemId === item.id ? '' : item.id)}>{historyItemId === item.id ? '收起较早动态' : `显示较早的 ${timeline.length - 4} 条动态`}</button>}
            <form className={styles.inlineItemForm} onSubmit={event => add(event, 'notes')}>
              <input aria-label="工作备注" placeholder="添加备注" value={note} onChange={event => setNote(event.target.value)} required />
              <button type="submit" disabled={busy}>保存备注</button>
            </form>
          </details>
          <details className={styles.itemProperties} aria-label="任务设置" key={item.id + ':settings'}>
            <summary className={styles.detailDisclosure}>
              <Icon name="lucide-sliders-horizontal" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <span>任务设置</span><Icon name="lucide-chevron-right" width="14" height="14" />
            </summary>
            <section>
              {item.modelSelection && <dl className={styles.itemFacts}><div><dt>模型</dt><dd>{item.modelSelection.model}</dd></div></dl>}
              <button className={styles.factLink} type="button" onClick={() => work.openQuickTask({ kind: 'parentId', id: item.id })}>
                <Icon name="lucide-plus" width="14" height="14" />添加子任务
              </button>
            </section>
            {!hasExecution && itemProject?.directory && <details>
              <summary className={styles.detailDisclosure}>
                <Icon name="lucide-workflow" width="14" height="14" />
                <span>执行设置</span><Icon name="lucide-chevron-right" width="14" height="14" />
              </summary>
              {executionActions}
              {executionFacts}
            </details>}
            <details className={styles.itemAutomation} key={item.id + ':automation'}>
              <summary className={styles.detailDisclosure}>
                <Icon name="lucide-zap" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" />
                <span>自动化</span><Icon name="lucide-chevron-right" width="14" height="14" />
              </summary>
              <WorkAutomation key={item.id + ':handoff'} item={item} work={work} sceneId={sceneId} kind="handoff" />
              <WorkAutomation key={item.id + ':wakeup'} item={item} work={work} sceneId={sceneId} kind="wakeup" />
            </details>
          </details>
        </div>
      </div>}
    </>}
  </>;
  if (inConversation) return <WorkspaceDrawer as="section" className={styles.itemsPanel} aria-label="工作任务" aria-busy={busy}
    data-conversation="true" open={showDetails}>{content}</WorkspaceDrawer>;
  return <section ref={panelRef} className={styles.itemsPanel} data-plan-list={allTasks || undefined} aria-label={work.panel === 'results' ? '工作结果' : '工作任务'} aria-busy={busy}
    onScroll={allTasks ? event => { work.allTasksScrollTop = event.currentTarget.scrollTop; } : undefined}>{content}</section>;
}
