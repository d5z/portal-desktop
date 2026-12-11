import { workResultTitle } from '../../../shared/work-view';
import { EmptyResults } from '../../shared/components/empty-results';
import * as Collapsible from '@radix-ui/react-collapsible';
import { WorkSplit } from '../../shared/components/work-split';
import { Dialog } from '../../shared/components/dialog';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { SceneTask } from '../../../shared/types';
import { workProjectProgress, workReviewExecution, workDependencyWait, workPriorities, workStages, type WorkAttentionEntry, type WorkExecutionVersion, type WorkItem, type WorkItemFields, type WorkRunGroupView, type WorkResult, type WorkResultPage } from '../../../shared/work';
import { workActive, workSessionStages, workStatus, type WorkModel } from '../models/work';
import { WorkIcon } from '../../shared/icons/work-icon';
import { IconButton } from '../../shared/components/icon-button';
import { WorkButton, WorkIconButton } from './work-button';
import { LocalFileAction, LocalFileDirectory } from '../../shared/components/local-file-link';
import { ChatMessageMarkdown, markdownText } from '../../shared/components/markdown';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { cleanContent } from '../../shared/lib/clean-content';
import { WorkAutomation } from './work-automation';
import { WorkExecutorMark } from './work-executor-mark';
import { WorkModelPicker } from './work-model-picker';
import { hasWorkRequirements } from '../models/work-requirements';
import { WorkTaskRow, workStageChoices, type WorkTaskMenu } from './work-task-row';
import { WorkSubtasks } from './work-subtasks';
import { RequirementReading, WorkTaskRequirements } from './work-task-requirements';
import { WorkTaskExecution } from './work-task-execution';
import { WorkTaskActivity } from './work-task-activity';
import { WorkProjectProperties, WorkTaskProperties } from './work-object-properties';
import { WorkPriorityMark, WorkStageMark } from './work-stage-mark';
import { WorkQuestionCard } from '../../shared/components/work-question';
import { WorkDeliveryChecks } from './work-delivery-checks';
import { WorkFileHistory } from './work-file-history';
import { WorkArtifactFile } from '../../shared/components/work-artifact-file';
import { WorkProjectMaterials, WorkTaskMaterials } from './work-artifacts';
import { WorkTaskGroups } from './work-task-board';
import { WorkTaskToolbar } from './work-task-toolbar';
import { WorkFieldPicker } from './work-picker';
import { orderTaskView, taskFilterOptions, taskGroups, taskStageVisible, taskViewPresentation } from '../models/work-task-view';
import { WorkProgress } from './work-progress';
import { WorkTaskAdd, WorkTaskDocument } from './work-task-document';
import styles from './work.module.scss';
import detailStyles from './work-item-details.module.scss';

const priorities = Object.keys(workPriorities) as WorkItemFields['priority'][];
const date = (value: number) => new Date(value).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const arranging = (item: WorkItem) => item.launches?.at(-1)?.status === 'starting' || (!!item.dispatch && !item.dispatch.error && item.dispatch.expiresAt > Date.now());
const dispatchStatus = (item: WorkItem) => item.launches?.at(-1)?.status === 'starting' ? '正在等待执行器启动'
  : item.launches?.at(-1)?.status === 'unconfirmed' ? '启动回执尚未确认，请先核对已有运行'
  : item.dispatch?.error || (item.dispatch
  ? arranging(item) ? item.dispatch.queued ? 'Being 正在安排' : '正在确认接管请求' : '接管请求已过期，可重新准备安排'
  : item.stage === 'in_progress' && !item.runIds.length ? '尚未启动运行' : '');

function WorkDeliveryRow({ run, review, accepted, pending, open, lead, children }: {
  run: WorkExecutionVersion; review: boolean; accepted?: boolean; pending?: boolean; open?: () => void; lead?: string; children?: ReactNode;
}) {
  const Files = (run.files?.length || 0) > 1 ? 'details' : 'div';
  return <div className={styles.deliveryReceipt} data-delivery-result={run.resultId} tabIndex={-1}>
    {lead && <p className={detailStyles.resultLead}>{lead}</p>}
    <div className={styles.deliveryHeading}>
      <WorkExecutorMark executor={run.executor} />
      <div>
        <strong>{run.deliveryVersion ? `交付 v${run.deliveryVersion}` : review ? '审核结果' : workStatus[run.status]}</strong>
        <span className={styles.deliveryMeta}>
          {run.goalRevision && <span>{`目标 v${run.goalRevision.version} · `}</span>}
          {run.planVersion && <span>{`要求 v${run.planVersion} · `}</span>}
          {run.deliveryVersion ? <span>{accepted ? '已采纳 · ' : pending ? '待审阅 · ' : '已交付 · '}</span>
            : review && <span>{workStatus[run.status]} · </span>}
          <time>{date(run.at)}</time>
        </span>
      </div>
      {open && <IconButton className={styles.deliveryOpen} label="查看执行记录" onClick={open}>
        <WorkIcon name="chevron-right" width="14" height="14" />
      </IconButton>}
    </div>
    {children}
    {!!run.files?.length && <Files>
      {Files === 'details' && <summary className={styles.detailDisclosure}>
        <WorkIcon name="file" width="14" height="14" /><span>交付文件 <small>{run.files.length}</small></span><WorkIcon name="chevron-right" width="14" height="14" />
      </summary>}
      <ul className={styles.deliveryFiles}>{run.files.map(file => <li key={file.source}>
        <WorkArtifactFile file={file} />
      </li>)}</ul>
    </Files>}
  </div>;
}

const groupRunStatus: Record<string, string> = { ...workStatus, unknown: '执行状态待核对', pending: '待恢复派发', starting: '正在派发', unconfirmed: '待确认派发', removed: '已移除' };

function WorkGroupRuns({ work, item }: { work: WorkModel; item: WorkItem }) {
  const groups = item.runGroups || [];
  const [selected, setSelected] = useState('');
  const [resuming, setResuming] = useState(false);
  const groupId = groups.find(group => group.id === selected)?.id || groups.at(-1)?.id;
  const snapshot = work.snapshot;
  const [state, setState] = useState<{ groupId?: string; result?: WorkRunGroupView; error?: string }>();
  useEffect(() => {
    let current = true;
    if (groupId) void work.workRequest<WorkRunGroupView>(`items/${item.id}/run-groups/${groupId}`).then(result => {
      if (current) setState({ groupId, result });
    }, (error: Error) => { if (current) setState({ groupId, error: error.message }); });
    return () => { current = false; };
  }, [work, item.id, groupId, snapshot]);
  const view = state?.groupId === groupId ? state?.result : undefined;
  const error = state?.groupId === groupId ? state?.error : undefined;
  return <section className={styles.itemPlan} aria-label="并行协作">
    <header><h3 className={styles.detailSectionTitle}>并行协作</h3>
      {view && <span>{view.attention ? '有任务待处理' : view.status === 'done' ? '执行已全部完成' : '执行中'}</span>}
      {view?.runs.some(run => run.status === 'pending') && <button type="button" disabled={resuming} onClick={async () => {
        setResuming(true);
        try {
          const group = groups.find(row => row.id === groupId)!;
          await work.workRequest(`items/${item.id}/run-groups/${group.id}`, 'POST', { scene_id: group.sceneId });
          await work.refresh();
        } catch (failure) { setState({ groupId, result: view, error: (failure as Error).message }); }
        finally { setResuming(false); }
      }}>继续未派发任务</button>}
      {groups.length > 1 && <select aria-label="并行派发记录" value={groupId} onChange={event => setSelected(event.target.value)}>
        {groups.slice().reverse().map(group => <option key={group.id}>{group.id}</option>)}
      </select>}
    </header>
    {error ? <p className={styles.itemError} role="alert">{error}</p> : !view
      ? <p className={styles.hint} role="status">正在读取子任务执行记录…</p>
      : view.runs.map(run => <div key={run.item_id} className={styles.resultRow}>
        <button type="button" disabled={run.status === 'removed'} onClick={() => {
          if (run.run_id && run.result_id) work.select(run.run_id, run.result_id);
          else work.select(run.item_id);
        }}>
          <span className={styles.executorTitle}>{run.executor && <WorkExecutorMark executor={run.executor} />}{run.title || '已移除的子任务'}</span>
        </button>
        <span title={run.error || run.question?.prompt}>{groupRunStatus[run.status] || run.status}
          {run.delivery_version !== undefined && ` · 交付 v${run.delivery_version}`}</span>
      </div>)}
  </section>;
}

export function WorkItemsPanel({ openSource, work, scopedTasks, matchingTasks, sceneId, openArtifact, copyDirectory, plan, openCanvas, beingAction, viewingConversation, draftRework, onPlace, sendResult, taskMenuProps, attachProjectDirectory, rowRuns, attentionById, reportError, toolbarHost, peek, onPeek, expandPeek, closePeek, inspector, editProperty }: {
  openSource: (scene: string, seq?: number) => void;
  work: WorkModel; scopedTasks: WorkItem[]; matchingTasks: WorkItem[]; sceneId: string; copyDirectory: (directory: string) => void; openArtifact: (url: string) => void;
  plan: (item: WorkItem) => void;
  openCanvas: () => void;
  beingAction?: { label: string; open: () => Promise<void> };
  viewingConversation: boolean;
  draftRework: (threadId: string, message: string) => void;
  onPlace: (target: PlaceTarget) => void;
  sendResult: (result: WorkResult, title: string) => Promise<unknown>;
  taskMenuProps: WorkTaskMenu;
  rowRuns: ReadonlyMap<string, SceneTask>;
  attentionById: ReadonlyMap<string, WorkAttentionEntry>;
  reportError: (error: unknown) => void;
  attachProjectDirectory: (id: string) => void;
  toolbarHost: HTMLDivElement | null;
  peek: boolean; onPeek: (id: string) => void; expandPeek: () => void; closePeek: () => void;
  inspector?: { open: boolean; toggle: () => void };
  editProperty?: { itemId: string; field: 'goals' | 'assignee' | 'projectId' };
}) {
  const items = work.snapshot?.items || [];
  const item = work.item;
  const showList = work.panel === 'items' && (!work.itemId || peek);
  const editor = work.itemEditor;
  const editing = editor?.fields;
  const editedItem = editor?.id ? items.find(row => row.id === editor.id) : undefined;
  const workspaceLocked = !!(editedItem?.workspace || editedItem?.runIds.length);
  const editorOpen = !!editor;
  const creatingItem = !!editor && !editor.id;
  const editingExecution = !!editor?.id;
  const titleInput = useRef<HTMLInputElement>(null);
  const executorInput = useRef<HTMLSelectElement>(null);
  useLayoutEffect(() => {
    if (editorOpen) (editingExecution ? executorInput : titleInput).current?.focus();
  }, [editorOpen, editingExecution]);
  const panelRef = useRef<HTMLElement>(null);
  const peekTitle = useRef<HTMLDivElement>(null);
  const listOrigin = useRef<{ id: string; project: string; groupId?: string } | undefined>(undefined);
  const subtaskOrigins = useRef(new Map<string, string>());
  const [created, setCreated] = useState<{ scope: string; item: WorkItem }>();
  const project = work.projectId;
  const [selecting, setSelecting] = useState(false);
  useEffect(() => { setSelecting(false); }, [project, work.activeSavedTaskView]);
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel || work.panel !== 'items') return;
    if (work.itemId) {
      if (peek) peekTitle.current?.focus({ preventScroll: true });
      const returned = subtaskOrigins.current.get(work.itemId);
      if (returned) {
        subtaskOrigins.current.delete(work.itemId);
        const row = panel.querySelector<HTMLButtonElement>(`[data-work-subtasks] [data-work-item="${CSS.escape(returned)}"]`);
        const target = row?.offsetWidth ? row : panel.querySelector<HTMLButtonElement>('[data-work-subtask-toggle]');
        target?.focus({ preventScroll: true });
      }
      return;
    }
    const origin = listOrigin.current;
    listOrigin.current = undefined;
    if (origin?.project !== project) return;
    const selector = `[data-work-item="${CSS.escape(origin.id)}"]`;
    const group = origin.groupId === undefined ? panel : panel.querySelector(`[data-task-group="${CSS.escape(origin.groupId)}"]`);
    const row = group?.querySelector<HTMLButtonElement>(selector) ?? panel.querySelector<HTMLButtonElement>(selector);
    const target = row?.closest('ul')?.hidden ? row.closest('section')?.querySelector<HTMLButtonElement>('h3 button') : row;
    target?.focus({ preventScroll: true });
  }, [work.panel, work.itemId, project, peek]);
  const operationPending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [launchCheck, setLaunchCheck] = useState<{ itemId: string; text: string }>();
  const [launchChoice, setLaunchChoice] = useState<{ itemId: string; executor: string }>();

  const closeEditor = () => {
    work.itemEditor = undefined;
    setError('');
    if (editor?.originGoal) work.openGoals(editor.originGoal);
    else work.changed();
  };
  const threads = work.threads;
  const runs = item?.runIds.slice().reverse().map(id => {
    const thread = threads.find(row => row.id === id);
    const task = thread?.tasks.at(-1);
    return { id, task, initial: thread?.tasks[0], directory: task?.workdir || thread?.tasks[0]?.workdir,
      result: item.executions?.findLast(row => row.taskId === id || row.taskId === task?.id) };
  }) || [];
  const liveSession = runs?.find(row => row.task && (workActive(row.task) || row.task.status === 'unknown'));
  const activeSession = liveSession || (item?.stage === 'in_progress' ? runs?.[0] : undefined);
  const activeInputId = (item?.stage === 'in_progress' ? item.activeRun?.taskId : undefined) || liveSession?.id;
  const activeInput = activeInputId ? { version: item?.runPlans?.[activeInputId] } : undefined;
  const workflow = item?.workflow;
  const executions = item?.executions || [];
  const liveDelivery = workReviewExecution(item);
  const requestedDelivery = executions.find(run => run.resultId === work.deliveryResultId);
  const latestDelivery = requestedDelivery || liveDelivery;
  const sentForReview = item?.handoff?.callback;
  const reviewReceipt = latestDelivery && sentForReview?.resultId === latestDelivery.resultId ? sentForReview : undefined;
  const pendingReview = item?.stage === 'review' && latestDelivery === liveDelivery && latestDelivery?.status === 'done' &&
    executions.at(-1)?.status === 'done' ? latestDelivery : undefined;
  const deliveryLabel = latestDelivery?.status === 'done' || item?.acceptedDeliveryVersion ? '交付与验收' : '运行结果';
  const deliveryCriteria = item?.planHistory?.find(plan => plan.version === latestDelivery?.planVersion)?.acceptanceCriteria;
  const currentPlan = item?.planHistory?.at(-1);
  const changedPlan = pendingReview && currentPlan && currentPlan.version !== (pendingReview.planVersion ?? 1) ? currentPlan : undefined;
  const acceptWithoutCriteria = pendingReview && !deliveryCriteria?.length && !changedPlan;
  const deliveryThread = latestDelivery && threads.find(thread => thread.tasks.some(task => task.id === latestDelivery.taskId));
  const previousExecutions = executions.filter(run => run !== latestDelivery).reverse();
  const checkpoints = workflow && [
    { id: workflow.workerTaskId, label: '执行' },
    { id: workflow.reviewTaskId, label: '自动审核' },
  ].map(step => {
    const execution = executions.find(run => run.taskId === step.id);
    const task = runs?.find(run => run.id === step.id)?.task;
    return { ...step, status: execution?.status || task?.status, executor: execution?.executor || task?.executor,
      canOpen: !!task, resultId: execution?.resultId };
  });
  const workerStatus = checkpoints?.[0].status;
  const reviewStatus = checkpoints?.[1].status;
  const workerFailed = !!workerStatus && !['queued', 'running', 'unknown', 'done'].includes(workerStatus);
  const showCallback = !!(workerFailed || workflow?.callback || workflow?.reviewError || (reviewStatus && !['queued', 'running', 'unknown'].includes(reviewStatus)));
  const splits = item ? work.snapshot?.splits?.filter(record => record.targets.some(target => target.id === item.id)) : undefined;
  const { earlierResults, expandedResult } = work;
  const resultPage = work.snapshot?.results;
  const resultItems = [...new Map([...(earlierResults?.entries || []), ...(resultPage?.entries || [])].map(row => [row.id, row])).values()];
  const latestResult = latestDelivery && resultItems.find(result => result.id === latestDelivery.resultId);
  const latestSummary = latestResult && cleanContent(latestResult.summary).trim();
  const resultLead = useMemo(() => {
    if (!latestSummary) return '';
    const first = markdownText(latestSummary.split(/\n\s*\n/, 1)[0]);
    return first.length > 160 ? first.slice(0, 160) + '…' : first;
  }, [latestSummary]);
  const moreResults = earlierResults ? earlierResults.next : resultPage?.next;
  const itemProject = item && work.projects.find(project => project.id === item.projectId);
  const directory = item?.workspace?.directory || itemProject?.directory;
  const wakeup = item?.wakeup;
  const dependency = wakeup?.kind === 'task_done' ? items.find(row => row.id === wakeup.itemId) : undefined;
  const launchNotice = item && (dispatchStatus(item) || item.reason);
  const awaitingDispatch = !!item && (arranging(item) || item.launches?.at(-1)?.status === 'unconfirmed');
  const lastCheck = launchCheck?.itemId === item?.id ? launchCheck?.text : undefined;
  const editingGoal = work.goalForProject(editing?.projectId);
  const editingAgent = work.executorChoices.find(agent => agent.id === editing?.executor);
  const projectExecutor = itemProject?.rules?.executor;
  const assignedExecutor = item?.executor || item?.wakeup?.executor || projectExecutor;
  const availableExecutors = work.executorChoices.filter(agent => agent.available && agent.canExecute !== false);
  const launchExecutor = assignedExecutor || availableExecutors.find(agent => launchChoice?.itemId === item?.id && agent.id === launchChoice?.executor)?.id || availableExecutors[0]?.id;
  const ready = work.canExecute(launchExecutor);
  const showDirectStart = item && (item.stage === 'todo' || item.stage === 'blocked' || (item.stage === 'in_progress' && !item.runIds.length));
  const waitingForDependency = showDirectStart && !item.runIds.length && workDependencyWait(item, items);
  const canStart = showDirectStart && !waitingForDependency && !busy && !awaitingDispatch && sceneId && (!item.isolated || itemProject?.directory) && !runs?.some(row => row.task && workActive(row.task));
  const setupNotice = waitingForDependency || showDirectStart && (item.isolated && !itemProject?.directory ? '独立 Git 工作树需要项目文件夹。' : !ready
    ? item.executor ? '任务指定的执行器当前不可用。'
      : availableExecutors.length ? '当前执行器不可用，可另选本次执行器。' : '暂无可用执行器。' : '');
  const projects = new Map(work.projects.map(value => [value.id, value]));
  const currentProject = projects.get(project);
  const projectProgress = showList && currentProject ? workProjectProgress(items, project) : undefined;
  const showInspector = showList && !!currentProject && inspector?.open && !peek;
  const subtasks = item ? items.filter(row => row.parentId === item.id) : [];
  const workflowDisclosure = work.disclosure('task-workflow');
  const defaultExecutor = editing && projects.get(editing.projectId)?.rules?.executor;
  const titles = new Map(items.map(row => [row.id, row.title]));
  const { search, filters, display } = work.taskView;
  const filtered = Object.keys(filters).length > 0;
  const filtering = !!search.trim() || filtered;
  const rows = showList
    ? orderTaskView(matchingTasks.filter(row => !row.id.startsWith('work_') || taskStageVisible(row.stage, display)), display.sort, display.direction) : [];
  const sessionCount = matchingTasks.filter(row => !row.id.startsWith('work_')).length;
  const shownSessions = rows.filter(row => !row.id.startsWith('work_')).length;
  const hiddenCount = matchingTasks.length - rows.length;
  const { grouping, showEmptyGroups } = taskViewPresentation(display, project, filtering);
  const filterOptions = taskFilterOptions(scopedTasks, work.projects, project, work.goals);

  const projectLabel = project ? projects.get(project)?.name || (project === 'unassigned' ? '未分配项目' : '未同步项目') : '全部任务';
  const groups = showList ? taskGroups(rows, grouping, work.projects, filterOptions, project, filters, display) : [];
  const hasVisibleGroups = showEmptyGroups && grouping !== 'none' && groups.length > 0;

  async function perform(operation: () => Promise<unknown>) {
    if (operationPending.current) return;
    operationPending.current = true;
    setError('');
    setBusy(true);
    try { await operation(); }
    catch (failure) { setError((failure as Error).message); }
    finally {
      operationPending.current = false;
      setBusy(false);
    }
  }
  function checkDispatch(target: WorkItem) {
    void perform(async () => {
      const reply = await work.workRequest<{ status: string }>('items/' + target.id + '/dispatch');
      setLaunchCheck({ itemId: target.id, text: reply.status === 'started' ? '已找到原执行会话。' : reply.status === 'starting' ? '原派发正在启动。'
        : reply.status === 'failed' ? '已确认原派发未启动，可以重试。' : '暂未查到原执行会话。' });
      await work.refresh();
    });
  }
  const openItem = (row: WorkItem) => {
    setError('');
    work.select(row.id);
  };
  const openFromList = (row: WorkItem, groupId?: string) => {
    listOrigin.current = { id: row.id, project, groupId };
    if (row.id.startsWith('work_')) {
      setError('');
      onPeek(row.id);
      work.select(row.id, '', !peek);
    } else openItem(row);
  };
  const update = (fields: Partial<WorkItemFields>) => {
    work.itemEditor = { ...editor!, fields: { ...editing!, ...fields } };
    if (editor?.draftKey) work.storeItemDraft(editor.draftKey, work.itemEditor.fields);
    work.changed();
  };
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
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!editor || !editing) return;
    void perform(async () => {
      const original = editor.original;
      const changes = original ? Object.fromEntries(Object.entries(editing).filter(([key, value]) =>
        value !== original[key as keyof WorkItemFields])) : editing;
      const saved = await work.saveItem(editor.id, changes, editor.expectedVersion);
      if (!editor.id) setCreated({ scope: project, item: saved });
    });
  };
  const markResultRead = async ({ id, read }: WorkResult) => {
    if (!read) {
      await work.workRequest('results/read', 'POST', { id });
      if (work.earlierResults) work.earlierResults = { ...work.earlierResults, entries: work.earlierResults.entries.map(entry => entry.id === id ? { ...entry, read: true } : entry) };
    }
  };
  const openResult = (result: WorkResult) => void perform(async () => {
    await markResultRead(result);
    work.select(result.taskId, result.id);
    await work.refresh();
  });
  const acceptDelivery = item && pendingReview && <button type="button" className={styles.primaryButton}
    disabled={busy || pendingReview.reviews?.some(check => check.verdict !== 'pass')}
    onClick={() => void perform(() => work.acceptDelivery(item, pendingReview.resultId, changedPlan ? pendingReview.planVersion ?? 1 : undefined))}>
    {changedPlan && `已按要求 v${changedPlan.version} 复核，`}验收{pendingReview.deliveryVersion ? ' v' + pendingReview.deliveryVersion : '这次交付'}
  </button>;
  if (viewingConversation) return null;
  const executionFields = editing && <div className={styles.itemFields}>
    <label>执行器<select ref={executorInput} aria-label="执行器" value={editing.executor && !editingAgent ? '__unavailable' : editing.executor}
      onChange={event => update({ executor: event.target.value, modelSelection: null })}>
      {editing.executor && !editingAgent && <option value="__unavailable" disabled>
        {work.agents.find(agent => agent.id === editing.executor)?.name || editing.executor}（当前不可用）
      </option>}
      <option value="">{defaultExecutor ? `${work.agents.find(agent => agent.id === defaultExecutor)?.name || defaultExecutor}（项目默认）` : '由 Being 选择'}</option>
      {work.executorChoices.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</select></label>
    {editingAgent?.capabilities?.models && <label>模型
      <WorkModelPicker key={editing.executor} endpoint={work.endpoint} executor={editing.executor} value={editing.modelSelection}
        disabled={busy} onChange={modelSelection => update({ modelSelection })} />
    </label>}
    <label>工作区<select aria-label="工作区" value={editing.isolated ? 'isolated' : 'shared'} disabled={workspaceLocked}
      onChange={event => update({ isolated: event.target.value === 'isolated' })}>
      <option value="shared">共享项目目录</option><option value="isolated">独立 Git 工作树</option></select>
      {editing.isolated && <small>从项目当前提交开始，执行和审核共用此分支。</small>}</label>
  </div>;

  const taskProperties = item && <WorkTaskProperties item={item} work={work} className={detailStyles.documentProperties} layout={peek ? undefined : 'facts'}
            editRequest={!peek && item.id === editProperty?.itemId ? editProperty : undefined}
            leading={<div className={detailStyles.taskStage}>
              {!peek && <span>状态</span>}
              <WorkFieldPicker label="任务状态" className={styles.itemStageControl} value={item.stage} options={workStageChoices}
                disabled={busy} onChange={stage => work.moveItems([item.id], stage)}>
                <WorkStageMark stage={item.stage} />
              </WorkFieldPicker>
            </div>}
            trailing={(item.chatSource || item.sourceSceneId) && <button type="button" className={detailStyles.textAction}
              onClick={() => openSource(item.chatSource?.sceneId || item.sourceSceneId!, item.chatSource?.seq)}>
              <WorkIcon name="open" width="14" height="14" />
              {item.chatSource ? '查看原消息' : '打开来源对话'}
            </button>} />;
  const taskDecision = item && (!!item.questions?.length || pendingReview || item.stage === 'blocked' || item.reason !== undefined) && <div className={detailStyles.taskDecision}>
    {item.reason !== undefined && <div className={detailStyles.blocked}>
      <p><WorkIcon name="error" width="14" height="14" />{item.reason}</p>
      <button type="button" onClick={() => { work.blockerItemId = item.id; work.changed(); }}>处理阻塞</button>
    </div>}
    {pendingReview && <p><WorkIcon name="file" width="14" height="14" />待审核{pendingReview.deliveryVersion ? ' · 交付 v' + pendingReview.deliveryVersion : ''}</p>}
    {item.stage === 'blocked' && item.reason === undefined && <p><WorkIcon name="error" width="14" height="14" />{attentionById.get(item.id)?.reason || workStages.blocked}</p>}
    {item.questions?.map(question => <WorkQuestionCard key={question.id} question={question} drafts={work.answerDrafts} closed={item.stage === 'done' || item.stage === 'cancelled'} submit={async (action, answer) => {
            await work.workRequest(`items/${item.id}/questions`, 'POST', { id: question.id, action, answer });
            await work.refresh();
          }} />)}
  </div>;
  const content = <>
    {error && !editorOpen && <p role="alert" className={styles.itemError}>{error}</p>}
    {work.panel === 'results' ? <div className={styles.resultInbox}>
      <div className={styles.resultViewTabs} role="group" aria-label="成果视图">
        <span aria-current="page">工作结果</span>
        <button type="button" onClick={() => work.openPanel('artifacts', '', true)}>最近交付文件</button>
      </div>
      {!resultItems.length && <EmptyResults quiet title="暂无执行结果" description="执行完成或失败后，结果会显示在这里。" />}
      {[...resultItems].sort((a, b) => b.at - a.at).map(result => {
        const title = workResultTitle(result, items);
        const expanded = expandedResult === result.id;
        const summary = expanded ? cleanContent(result.summary) : '';
        const detailsId = 'work-result-' + result.id;
        return <article className={styles.inboxResult} key={result.id} data-expanded={expanded}>
          <button className={styles.resultTitle} type="button" data-unread={!result.read} title={title}
            aria-expanded={expanded} aria-controls={detailsId} onClick={() => {
              work.expandedResult = expanded ? '' : result.id; work.changed();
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
            <WorkIcon className={styles.resultChevron} name={expanded ? 'chevron-down' : 'chevron-right'} width="14" height="14" />
          </button>
          <div id={detailsId} className={styles.resultPreview} hidden={!expanded}>
            {expanded && <>
              <div className={styles.resultActions}>
                {result.workItemId && items.some(task => task.id === result.workItemId && task.executions?.some(run => run.resultId === result.id)) &&
                  <button type="button" onClick={() => work.openDelivery(result.workItemId!, result.id)}>查看交付{result.deliveryVersion ? ' v' + result.deliveryVersion : ''}</button>}
                <button type="button" disabled={busy} onClick={() => openResult(result)}>查看执行记录</button>
                <button className={styles.primaryButton} type="button" disabled={busy} title="将结果填入 Being 对话，确认后发送"
                  onClick={() => void perform(() => sendResult(result, title))}>
                  <WorkIcon name="conversation" width="14" height="14" />与 Being 一起看
                </button>
              </div>
              {summary ? <LocalFileDirectory.Provider value={work.snapshot?.tasks.find(task => task.id === result.taskId)?.workdir}>
                <ChatMessageMarkdown content={summary} className={styles.resultBody} onPlace={onPlace} />
              </LocalFileDirectory.Provider> : <p className={styles.hint}>这次执行没有结果正文。</p>}
            </>}
          </div>
        </article>;
      })}
      {moreResults && <button className={styles.moreResults} type="button" disabled={busy} onClick={() => void perform(async () => {
        const page = await work.workRequest<WorkResultPage>('results?before=' + encodeURIComponent(moreResults));
        work.earlierResults = { ...page, entries: [...(work.earlierResults?.entries || []), ...page.entries] }; work.changed();
      })}>加载更早的结果</button>}
    </div> : <>
      {!item && <>
        {work.itemId && !item && !work.loading && <p role="alert" className={styles.itemError}>此任务不存在或属于其他 Being。</p>}
      </>}
      {showList && <div className={styles.taskCollection} data-work-scroll="page" data-work-under-peek={peek || undefined}>
          <WorkTaskToolbar key={'toolbar:' + project} work={work} options={filterOptions} host={toolbarHost}
            inspector={currentProject ? inspector : undefined}
            selection={rows.length > shownSessions ? { active: selecting, toggle: () => setSelecting(!selecting) } : undefined}
            scopeName={projectLabel} taskCount={matchingTasks.length - sessionCount}
            sessionCount={sessionCount} shownTasks={rows.length - shownSessions} shownSessions={shownSessions} />
          {created?.scope === project && <div className={styles.itemReceipt} role="status"><span>已创建「{created.item.title}」</span>
            <button type="button" onClick={() => { openItem(created.item); setCreated(undefined); }}>查看任务</button>
            <WorkIconButton icon="close" compact label="关闭创建提示" onClick={() => setCreated(undefined)} />
          </div>}
          {rows.length || hasVisibleGroups ? <WorkTaskGroups key={'groups:' + project} work={work} groups={groups} grouping={grouping} display={display}
            busy={busy} showEmptyGroups={showEmptyGroups} filtering={filtering} projectContext={!!project}
            open={openFromList} preview menu={taskMenuProps} create={defaults => work.createItem(defaults)}
            selecting={selecting} exitSelection={() => setSelecting(false)}
            reportError={reportError} rowRuns={rowRuns} attentionById={attentionById} />
            : hiddenCount > 0 ? <EmptyResults quiet compact title="匹配任务已隐藏" description="当前显示设置隐藏了这些任务。"
              action={{ label: '显示全部匹配任务', onClick: () => work.setTaskDisplay({ showDone: true, showCancelled: true }) }} />
            : filtering ? <EmptyResults quiet compact title="没有匹配的任务"
              action={!filtered ? { label: '清除搜索', onClick: () => work.setTaskView({ search: '' }) } : undefined} />
              : <EmptyResults quiet title="暂无任务" />}
          {currentProject && <WorkProjectMaterials key={'materials:' + currentProject.id} project={currentProject}
            items={items.filter(row => row.projectId === currentProject.id)} work={work} openLink={openArtifact} directory={currentProject.directory} />}
      </div>}
      {showInspector && currentProject && <aside className={styles.projectInspector} aria-label="项目检视栏" data-work-scroll="inspector">
        <header><h2>属性与进度</h2><WorkIconButton icon="close" compact label="关闭项目检视栏" onClick={inspector?.toggle} /></header>
        <WorkProjectProperties project={currentProject} work={work} facts />
        {projectProgress && <WorkProgress completion={projectProgress} scope="project" size={20} />}
        <dl className={styles.projectDirectory}>
          <dt>项目目录</dt><dd>{currentProject.directory
            ? <button type="button" title={currentProject.directory} onClick={() => copyDirectory(currentProject.directory)}>{currentProject.directory}</button>
            : <button type="button" onClick={() => attachProjectDirectory(currentProject.id)}>关联文件夹</button>}</dd>
        </dl>
      </aside>}
      {item && <section key={item.id} id="work-item-details" className={styles.itemDetail} data-peek={peek || undefined}
        data-work-scroll={peek ? 'peek' : undefined} role="region" aria-label="任务详情">
        {peek && <div className={detailStyles.peekHead} ref={peekTitle} tabIndex={-1} aria-label={'任务预览 · ' + item.title}>
          <span><WorkIcon name={itemProject ? 'project' : 'task'} width="14" height="14" />{itemProject?.name || '任务预览'}</span>
          <WorkIconButton icon="expand" compact label="打开完整任务" onClick={expandPeek} />
          <WorkIconButton icon="close" compact label="关闭任务预览" onClick={closePeek} />
        </div>}
        <div className={detailStyles.taskLayout}>
          <div className={detailStyles.taskMain}>
        <LocalFileDirectory.Provider value={directory}><WorkTaskDocument item={item} work={work} busy={busy} onPlace={onPlace}
          complete={() => void perform(() => work.moveItems([item.id], 'done'))}
          properties={peek ? taskProperties : undefined} decision={taskDecision}
          actions={<div className={detailStyles.documentActions} role="group" aria-label="任务操作">
            {['starting', 'unconfirmed'].includes(item.launches?.at(-1)?.status || '') &&
              <WorkButton icon="refresh" variant="secondary" disabled={busy} onClick={() => checkDispatch(item)}>查询原派发</WorkButton>}
            {pendingReview && <WorkButton variant="secondary" onClick={event => {
              const heading = event.currentTarget.closest('#work-item-details')?.querySelector<HTMLElement>('#task-delivery-heading');
              heading?.scrollIntoView({ block: 'nearest' });
              heading?.focus({ preventScroll: true });
            }}>查看交付</WorkButton>}
            {beingAction && <WorkButton icon="conversation" disabled={busy}
              title="加入 Being 对话草稿" onClick={() => void perform(beingAction.open)}>
              {beingAction.label}
            </WorkButton>}
            <WorkTaskAdd item={item} work={work} canAddRequirements={!hasWorkRequirements(item) && !work.taskRequirementsDrafts.has(item.id)}
              addRequirements={() => work.editTaskRequirements(item)} />
          </div>} /></LocalFileDirectory.Provider>
        <div className={styles.itemDetailLayout}>
          <WorkSubtasks item={item} tasks={subtasks} work={work} renderRow={child =>
            <WorkTaskRow key={child.id} item={child} work={work} subtask open={() => {
              subtaskOrigins.current.set(item.id, child.id);
              openItem(child);
            }} menu={taskMenuProps(child)} attention={attentionById.get(child.id)}
              run={rowRuns.get(child.activeRun?.taskId || child.runIds.at(-1) || '')} reportError={reportError} />} />
          <LocalFileDirectory.Provider value={directory}>
            <WorkTaskRequirements item={item} work={work} input={activeInput} onPlace={onPlace} />
          </LocalFileDirectory.Provider>
          <LocalFileDirectory.Provider value={directory}>
            <WorkTaskMaterials item={item} openLink={openArtifact} />
          </LocalFileDirectory.Provider>
          {splits?.map(record => <WorkSplit key={record.id} record={record}
            open={id => id.startsWith('goal_') ? work.openGoals(id) : work.select(id)} />)}
          {!!item.runGroups?.length && <WorkGroupRuns key={item.id} work={work} item={item} />}
          {(latestDelivery || workflow) && <section className={`${styles.itemPlan} ${styles.deliverySection}`} aria-labelledby="task-delivery-heading">
            <header>
              <h3 className={styles.detailSectionTitle} id="task-delivery-heading" tabIndex={-1}>{deliveryLabel}</h3>
              {requestedDelivery?.deliveryVersion && <span>交付 v{requestedDelivery.deliveryVersion}</span>}
              {requestedDelivery && requestedDelivery !== liveDelivery && liveDelivery && <>
                <small>历史版本 · 只读</small>
                <WorkButton onClick={() => work.openDelivery(item.id, liveDelivery.resultId)}>查看最新交付</WorkButton>
              </>}
              {item.acceptedDeliveryVersion && <span className={styles.deliveryAccepted}><WorkIcon name="check" width="14" height="14" />{item.stage === 'done' ? '已验收' : '上次验收'} v{item.acceptedDeliveryVersion}</span>}
              {acceptWithoutCriteria && acceptDelivery}
            </header>
            {(workflow?.reviewError || workflow?.callback?.error || item.handoff?.callback?.error) && <p role="alert" className={styles.itemError}>{[workflow?.reviewError, workflow?.callback?.error, item.handoff?.callback?.error].filter(Boolean).join(' · ')}</p>}
            {latestDelivery && <div className={styles.latestDelivery}>
              <WorkDeliveryRow lead={resultLead} run={latestDelivery} accepted={!!item.acceptedDeliveryVersion && item.acceptedDeliveryVersion === latestDelivery.deliveryVersion}
                pending={pendingReview?.resultId === latestDelivery.resultId} review={latestDelivery.taskId === workflow?.reviewTaskId}>
                {latestSummary && latestSummary !== resultLead && <details className={`${styles.deliverySummary} ${detailStyles.fullResult}`} key={latestResult.id} {...work.disclosure('summary:' + latestResult.id)}>
                  <summary className={styles.detailDisclosure}>
                    <WorkIcon name="file" width="14" height="14" />
                    <span>完整结果</span><WorkIcon name="chevron-right" width="14" height="14" />
                  </summary>
                  <LocalFileAction.Provider value={undefined}>
                    <ChatMessageMarkdown content={latestSummary} className={styles.resultBody} onPlace={onPlace} />
                  </LocalFileAction.Provider>
                </details>}
              </WorkDeliveryRow>
              {changedPlan && <section aria-label="当前验收要求">
                <h4>本次交付按要求 v{latestDelivery.planVersion ?? 1} 执行，请按当前要求 v{changedPlan.version} 复核</h4>
                <strong>{changedPlan.title}</strong>
                {changedPlan.description && <p className={styles.itemDescription}>{changedPlan.description}</p>}
                <RequirementReading plan={changedPlan} description={changedPlan.description} onPlace={onPlace} />
              </section>}
              <WorkDeliveryChecks key={latestDelivery.resultId} item={item} run={latestDelivery} work={work} editable={!!pendingReview}
                draftRework={deliveryThread?.tasks.at(-1)?.status === 'done' ? message => draftRework(deliveryThread.id, message) : undefined}>
                {!acceptWithoutCriteria && acceptDelivery}
              </WorkDeliveryChecks>
            </div>}
            {workflow && checkpoints && <details className={styles.executionHistory} key={workflow.workerTaskId} {...work.disclosure('checkpoints:' + workflow.workerTaskId)}>
              <summary className={styles.detailDisclosure}>
                <WorkIcon name="run" width="14" height="14" />
                <span>执行检查点</span><WorkIcon name="chevron-right" width="14" height="14" />
              </summary>
              <ol className={styles.runCheckpoints} role="list" aria-label="执行检查点">
                {checkpoints.map(({ id, label, executor, status, canOpen, resultId }, index) => <li key={label}
                  aria-current={!showCallback && (workerStatus === 'done' ? index === 1 : index === 0) ? 'step' : undefined}>
                  <WorkStageMark stage={index === 1 && workerFailed ? 'cancelled' : index === 1 && workflow.reviewError ? 'blocked' : status ? workSessionStages[status] : 'todo'} />
                  <div><strong>{label}</strong><small>{executor && <WorkExecutorMark executor={executor} showName />}</small></div>
                  <span>{index === 1 && workerFailed ? '已跳过' : index === 1 && workflow.reviewError ? '派发失败' : status || id ? workStatus[status ?? 'unknown'] : '等待派发'}</span>
                  {canOpen && id && <IconButton label={`查看${label}记录`} onClick={() => work.select(id, resultId)}>
                    <WorkIcon name="chevron-right" width="14" height="14" />
                  </IconButton>}
                </li>)}
                <li aria-current={showCallback && !workflow.callback?.delivered ? 'step' : undefined}>
                  <WorkStageMark stage={workflow.callback?.delivered ? 'done' : workflow.callback?.retryAt ? 'in_progress' : workflow.callback?.error ? 'blocked' : 'todo'} />
                  <div><strong>Portal 回执</strong></div>
                  <span>{workflow.callback?.delivered ? '已送达' : workflow.callback?.retryAt ? '重试中' : workflow.callback?.error ? '送达失败' : '等待发送'}</span>
                </li>
                {pendingReview || item.acceptedDeliveryVersion ? <li aria-current={pendingReview && workflow.callback?.delivered ? 'step' : undefined}>
                  <WorkStageMark stage={item.stage} />
                  <div><strong>成果审阅</strong></div>
                  <span>{pendingReview ? '待审阅' : '已验收'}</span>
                </li> : null}
              </ol>
            </details>}
            {!!previousExecutions.length && <details className={styles.executionHistory} key={item.id} {...work.disclosure('previous-executions')}>
              <summary className={styles.detailDisclosure}>
                <WorkIcon name="time" width="14" height="14" />
                <span>往次运行结果 <small>{previousExecutions.length}</small></span>
                <WorkIcon name="chevron-right" width="14" height="14" />
              </summary>
              <ol className={styles.deliveryHistory}>{previousExecutions.map(run => <li key={run.resultId}>
                <WorkDeliveryRow run={run} accepted={!!item.acceptedDeliveryVersion && item.acceptedDeliveryVersion === run.deliveryVersion} review={run.taskId === workflow?.reviewTaskId}
                  open={threads.some(thread => thread.id === run.taskId || thread.tasks.some(task => task.id === run.taskId))
                    ? () => work.select(run.taskId, run.resultId) : undefined} />
                <WorkDeliveryChecks item={item} run={run} work={work} editable={false} />
              </li>)}</ol>
            </details>}
          </section>}
          <WorkTaskExecution sessions={runs} activeId={activeSession?.id} work={work} copyDirectory={copyDirectory}
            showPreview={!latestSummary || !!liveSession} notice={lastCheck || launchNotice}
            openDispatch={item.dispatch && (() => openSource(item.dispatch!.sceneId))}
            reviewNotice={reviewReceipt && (reviewReceipt.delivered ? '交付已送给 Being 核验'
              : reviewReceipt.error ? '核验请求送达失败' : '核验请求等待送达')} />
          <div className={styles.detailTools}>
            {workflowDisclosure.open !== undefined && <Collapsible.Root asChild open={workflowDisclosure.open}
              onOpenChange={open => work.setTaskDetailSection('task-workflow', open)}>
              <section className={`${styles.itemPlan} ${styles.executionSettings}`} aria-label="高级执行设置" data-task-section="task-workflow">
                <h3 className={styles.planHeading}><Collapsible.Trigger type="button">
                  高级执行设置<WorkIcon className={detailStyles.trailingChevron} name="chevron-right" width="12" height="12" />
                </Collapsible.Trigger></h3>
                <Collapsible.Content>
                  <div className={detailStyles.executionActions}>
                    <button type="button" disabled={busy} onClick={() => work.editItemExecution(item)}>
                      <WorkIcon name="settings" width="14" height="14" />配置执行器与环境
                    </button>
                  </div>
                  <dl className={`${styles.routeFacts} ${detailStyles.advancedFacts}`}>
                    {item.executor && <div><dt>任务指定执行器</dt><dd><WorkExecutorMark executor={item.executor} showName /></dd></div>}
                    {projectExecutor && <div><dt>项目默认执行器</dt><dd><WorkExecutorMark executor={projectExecutor} showName /></dd></div>}
                    {item.modelSelection && <div><dt>任务指定模型</dt><dd>{item.modelSelection.model}</dd></div>}
                    {itemProject && <div>
                      <dt>项目默认目录</dt>
                      <dd>{itemProject.directory || '未关联文件夹'}</dd>
                      <dd className={styles.routeAction}>{itemProject.directory
                        ? <button type="button" onClick={() => copyDirectory(itemProject.directory!)}>复制项目路径</button>
                        : <button type="button" onClick={() => attachProjectDirectory(itemProject.id)}>关联文件夹</button>}</dd>
                    </div>}
                    {item.isolated && <div>
                      <dt>任务工作树</dt>
                      <dd><span className={styles.branchName} title={item.workspace?.directory}>{item.workspace?.branch || '首次执行时创建'}</span></dd>
                      {item.workspace && <dd className={styles.routeAction}><button type="button" onClick={() => copyDirectory(item.workspace!.directory)}>复制工作树路径</button></dd>}
                    </div>}
                    {wakeup && <div>
                      <dt>自动启动条件</dt>
                      <dd>{dependency
                        ? <button className={styles.dependencyLink} type="button" onClick={() => openItem(dependency)}>{dependency.title} · {workStages[dependency.stage]}</button>
                        : wakeup.kind === 'at' ? date(wakeup.at) : wakeup.kind === 'children_done' ? '全部子任务完成' : '前置任务已移除'}
                      </dd>
                    </div>}
                  </dl>
                  {showDirectStart && <div className={detailStyles.executionActions}>
                    {!assignedExecutor && availableExecutors.length > 0 && <label>
                      本次执行器
                      <select aria-label="本次执行器" value={launchExecutor} disabled={busy || awaitingDispatch || !!activeSession}
                        onChange={event => setLaunchChoice({ itemId: item.id, executor: event.target.value })}>
                        {launchExecutor && !ready && <option value={launchExecutor} disabled>{work.agents.find(agent => agent.id === launchExecutor)?.name || launchExecutor}（不可用）</option>}
                        {availableExecutors.map(agent => <option key={agent.id} value={agent.id}>{agent.name}{agent.id === projectExecutor ? '（项目默认）' : ''}</option>)}
                      </select>
                    </label>}
                    <button type="button" disabled={!canStart || !ready} onClick={() => void perform(() => start(item))}>
                      <WorkIcon name={item.runIds.length ? 'refresh' : 'play'} width="14" height="14" />
                      {item.runIds.length ? '直接重新执行' : '直接启动执行'}
                    </button>
                  </div>}
                  {setupNotice && <p className={detailStyles.executionPreview} role="status">{setupNotice}</p>}
                  <WorkAutomation key={item.id + ':handoff'} item={item} work={work} sceneId={sceneId} kind="handoff" />
                  <WorkAutomation key={item.id + ':wakeup'} item={item} work={work} sceneId={sceneId} kind="wakeup" />
                  <div className={styles.planActions} role="group" aria-label="编排操作">
                    <button type="button" title="在主对话准备方案草稿，发送后请 Being 起草方案" onClick={() => plan(item)}><WorkIcon name="delegate" width="14" height="14" />起草办理方案</button>
                    {itemProject && <button type="button" title="编辑办理步骤并准备对话草稿" onClick={openCanvas}><WorkIcon name="workflow" width="14" height="14" />编排画布</button>}
                  </div>
                </Collapsible.Content>
              </section>
            </Collapsible.Root>}
            <WorkFileHistory key={item.id} work={work} item={item} directory={item.workspace?.directory || itemProject?.directory} />
            <WorkTaskActivity item={item} work={work} sessions={runs.flatMap(run => run.initial ? [run.initial] : [])} />
          </div>
        </div>
          </div>
          {!peek && <aside className={detailStyles.taskProperties} aria-label="任务属性与来源">
            <h3>属性</h3>
            {taskProperties}
          </aside>}
        </div>
      </section>}
      <Dialog open={editorOpen} busy={busy} onClose={closeEditor} data-ui-dialog-motion="none"
        aria-labelledby="work-item-editor-title" className={creatingItem ? styles.itemDialog : `${styles.itemDialog} ${styles.standardDialog}`}>
        {editing && <form className={`dialog-form ${styles.itemEditor}`} onSubmit={save} data-create={creatingItem || undefined}>
          <header className="dialog-heading">
            <h2 id="work-item-editor-title">{creatingItem && <WorkIcon name="task" width="14" height="14" />}{creatingItem ? '新建任务' : '配置执行器与环境'}</h2>
            {creatingItem && <WorkIconButton icon="close" label="关闭新建任务" nativeTooltip disabled={busy} onClick={() => {
              work.storeItemDraft(editor.draftKey!);
              closeEditor();
            }} />}
          </header>
          <div className={`dialog-body ${styles.itemEditorBody}`} role="region" aria-label="任务字段" inert={busy} tabIndex={creatingItem ? -1 : 0}>
            {editingExecution ? executionFields : <>
            <label className={styles.taskTitle}><span className={styles.srOnly}>标题</span><input ref={titleInput} required maxLength={200} placeholder="任务标题"
              value={editing.title} onChange={event => update({ title: event.target.value })}
              onKeyDown={event => {
                if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
              }} /></label>
            <label className={styles.taskDescription}><span className={styles.srOnly}>描述</span><textarea aria-label="描述" rows={1}
              placeholder="添加说明…"
              value={editing.description} onChange={event => update({ description: event.target.value })} /></label>
            {editingGoal && <p className={styles.editorGoal}>所属目标 · {editingGoal.title}</p>}
            {work.goals.filter(goal => editing.goalIds?.includes(goal.id)).map(goal =>
              <p className={styles.editorGoal} key={goal.id}>直接关联目标 · {goal.title}</p>)}
            {editing.parentId && <p className={styles.editorGoal}>父任务 · {titles.get(editing.parentId)}</p>}
            <div className={styles.taskChips} role="group" aria-label="常用属性">
              <WorkFieldPicker className={styles.taskChip} width={168} label="状态" value={editing.stage} options={workStageChoices}
                onChange={stage => update({ stage })}><WorkStageMark stage={editing.stage} /></WorkFieldPicker>
              <WorkFieldPicker className={styles.taskChip} label="项目" value={editing.projectId} disabled={!!editing.parentId} searchLabel="搜索项目"
                options={[{ value: '', label: '未分配项目' }, ...work.projects.map(row => ({ value: row.id, label: row.name }))]}
                onChange={projectId => update({ projectId })}><WorkIcon name="project" width="14" height="14" /></WorkFieldPicker>
              <WorkFieldPicker className={styles.taskChip} width={168} label="优先级" value={editing.priority}
                options={priorities.map(value => ({ value, label: value === 'none' ? '优先级' : `${workPriorities[value]}优先级` }))}
                onChange={priority => update({ priority })}><WorkPriorityMark priority={editing.priority} /></WorkFieldPicker>
            </div>
            <details className={styles.taskExtraFields} open={editing.dueDate || editing.labels.some(Boolean) ? true : undefined}>
              <summary>更多属性<WorkIcon name="chevron-down" width="14" height="14" /></summary>
              <div className={styles.itemFields}>
                <label>截止日期<input type="date" value={editing.dueDate} onChange={event => update({ dueDate: event.target.value })} /></label>
                <div className={styles.taskParentField}>父任务
                  <WorkFieldPicker className={styles.taskChip} label="父任务" value={editing.parentId} searchLabel="搜索父任务"
                    options={[{ value: '', label: '无' }, ...items.filter(row => row.projectId === editing.projectId).map(row => ({ value: row.id, label: row.title }))]}
                    onChange={parentId => update({ parentId })} />
                </div>
              </div>
              <details open={!!(editing.specification || editing.acceptanceCriteria?.some(Boolean)) || undefined}>
                <summary>要求与验收条件</summary>
                <label>要求正文<textarea className={styles.textField} aria-label="要求正文" rows={3} value={editing.specification || ''} onChange={event => update({ specification: event.target.value })} /></label>
                <label>验收条件<textarea className={styles.textField} aria-label="验收条件" rows={3} placeholder="每行一项" value={editing.acceptanceCriteria?.join('\n') || ''}
                  onChange={event => update({ acceptanceCriteria: event.target.value.split('\n') })} /></label>
              </details>
              <label>标签（逗号分隔）<input className={styles.textField} value={editing.labels.join(',')} onChange={event => update({ labels: event.target.value.split(/[,，]/) })} /></label>
              {executionFields}
            </details>
            </>}
          </div>
          <footer className="dialog-footer">
            {error && <p role="alert" className={styles.itemError}>{error}</p>}
            <div className={styles.itemActions}>
              {creatingItem && <WorkButton className={styles.keepTaskDraft} disabled={busy}
                title="保存在本机，下次可从同一入口继续填写" onClick={() => { setError(''); work.keepItemDraft(); }}>暂存草稿</WorkButton>}
              <WorkButton variant="secondary" disabled={busy} onClick={() => {
                if (creatingItem) work.storeItemDraft(editor.draftKey!);
                closeEditor();
              }}>取消</WorkButton>
              <WorkButton type="submit" variant="primary" icon={creatingItem ? 'add' : 'edit'} pending={busy} disabled={!editing.title.trim()} disabledReason="请输入任务标题">
                {creatingItem ? '创建任务' : '保存修改'}
                {creatingItem && <kbd aria-hidden="true">↵</kbd>}
              </WorkButton>
            </div>
          </footer>
        </form>}
      </Dialog>
    </>}
  </>;
  return <section ref={panelRef} data-work-scroll={showList ? undefined : 'page'} className={styles.itemsPanel}
    data-layout={showList ? work.taskLayout : undefined} data-task-collection={showList || undefined}
    aria-label={work.panel === 'results' ? '工作结果' : '工作任务'} aria-busy={busy}>{content}</section>;
}
