import { EmptyResults } from '../../shared/components/empty-results';
import * as Collapsible from '@radix-ui/react-collapsible';
import { WorkSplit } from '../../shared/components/work-split';
import { Dialog } from '../../shared/components/dialog';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { isActiveTaskStatus, type SceneTask } from '../../../shared/subagent';
import { workQueueNotice, workPrerequisites, workDispatchStatus, workReviewing, workAcceptedDelivery, workNeedsAttention, workProjectProgress, workReviewExecution, workPendingDependency, workPriorities, workRunQuestions, workStages, type WorkAttentionEntry, type WorkExecutionVersion, type WorkItem, type WorkItemFields, type WorkRunGroupView } from '../../../shared/work/domain';
import { workSessionStages, workStatus } from '../../../shared/work/view';
import type { WorkModel } from '../models/work';
import { WorkIcon } from '../../shared/icons/work-icon';
import { IconButton } from '../../shared/components/icon-button';
import { WorkButton, WorkIconButton } from './button';
import { LocalFileAction, LocalFileDirectory } from '../../shared/components/local-file-link';
import { ChatMessageMarkdown, markdownText } from '../../shared/components/markdown';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { cleanContent } from '../../shared/lib/clean-content';
import { WorkAutomation } from '../projects/automation';
import { WorkExecutorMark } from '../sessions/executor-mark';
import { WorkModelPicker } from '../sessions/model-picker';
import { hasWorkRequirements } from '../models/requirements';
import { WorkTaskAssignment, WorkTaskRow, workStageChoices, type WorkTaskMenu } from '../tasks/task-row';
import { WorkSubtasks } from '../tasks/subtasks';
import { RequirementReading, WorkTaskRequirementHistory, WorkTaskRequirements } from '../tasks/task-requirements';
import { WorkTaskExecution, WorkTaskExecutionDetails } from '../tasks/task-execution';
import { WorkTaskActivity } from '../tasks/task-activity';
import { WorkProjectProperties, WorkTaskProperties } from './object-properties';
import { WorkPriorityMark, WorkStageMark } from '../tasks/stage-mark';
import { WorkQuestionCard } from '../../shared/components/work-question';
import { WorkDeliveryChecks } from './delivery-checks';
import { WorkFileHistory } from './file-history';
import { WorkArtifactFile } from '../../shared/components/work-artifact-file';
import { WorkProjectMaterials, WorkTaskMaterials } from './artifacts';
import { WorkTaskGroups } from '../tasks/task-board';
import { WorkTaskToolbar, WorkTaskViewEditor } from '../tasks/task-toolbar';
import { WorkFieldPicker } from './picker';
import { WorkTaskLabelPicker } from '../tasks/task-labels';
import { combineTaskFilters, orderTaskView, taskFilterOptions, taskGroups, taskStageVisible, taskViewPresentation } from '../models/task-view';
import { WorkProgress } from './progress';
import { WorkSessionTaskDocument, WorkTaskAdd, WorkTaskDocument } from '../tasks/task-document';
import styles from '../work.module.scss';
import detailStyles from './item-details.module.scss';

const priorities = Object.keys(workPriorities) as WorkItemFields['priority'][];
const date = (value: number) => new Date(value).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
function dispatchStatus(item: WorkItem) {
  const status = workDispatchStatus(item);
  if (status === 'queued') return workQueueNotice;
  if (status === 'starting') return '正在等待执行器启动';
  if (status === 'unconfirmed') return '启动回执尚未确认，请先核对已有运行';
  if (status === 'pending') return item.dispatch?.queued ? 'Being 正在安排' : '正在确认接管请求';
  return item.dispatch?.error || (item.dispatch ? '接管请求已过期，可重新准备安排'
    : item.stage === 'in_progress' && !item.runIds.length ? '尚未启动运行' : '');
}

function WorkDeliveryRow({ run, review, accepted, open, lead, current, children }: {
  run: WorkExecutionVersion; review: boolean; accepted?: boolean; open?: () => void; lead?: string; current?: boolean; children?: ReactNode;
}) {
  const Files = !current && (run.files?.length || 0) > 1 ? 'details' : 'div';
  const state = accepted ? '已验收' : run.status === 'done' && run.deliveryVersion ? '已交付' : workStatus[run.status];
  const title = run.deliveryVersion ? '交付 v' + run.deliveryVersion : review ? '审核结果' : '运行结果';
  const versions = [run.goalRevision && '目标 v' + run.goalRevision.version, run.planVersion && '要求 v' + run.planVersion].filter(Boolean).join(' · ');
  const time = <time dateTime={new Date(run.at).toISOString()} title={versions}>{date(run.at)}</time>;
  return <div className={styles.deliveryReceipt} data-current-delivery={current || undefined} data-delivery-result={run.resultId} tabIndex={-1}>
    {current ? <header className={detailStyles.deliveryTitle}>
      <h3><strong>{title}</strong></h3>
      {accepted && <span className={detailStyles.accepted}><WorkIcon name="check" width="12" height="12" />已验收</span>}
      {time}
      {open && <button type="button" className={detailStyles.textAction} aria-label="查看执行记录" onClick={open}>
        <WorkIcon name="open" width="14" height="14" />执行记录
      </button>}
    </header> : <div className={styles.deliveryHeading}>
      <WorkExecutorMark executor={run.executor} />
      <div>
        <strong>{title}</strong>
        <span className={styles.deliveryMeta}>
          {versions && <span>{versions} · </span>}
          <span>{state} · </span>{time}
        </span>
      </div>
      {open && <IconButton className={styles.deliveryOpen} label="查看执行记录" onClick={open}>
        <WorkIcon name="chevron-right" width="14" height="14" />
      </IconButton>}
    </div>}
    {lead && <p className={detailStyles.resultLead}>{lead}</p>}
    {!!run.files?.length && <Files>
      {Files === 'details' && <summary className={styles.detailDisclosure}>
        <WorkIcon name="file" width="14" height="14" /><span>交付文件 <small>{run.files.length}</small></span><WorkIcon name="chevron-right" width="14" height="14" />
      </summary>}
      <ul className={styles.deliveryFiles}>{run.files.map(file => <li key={file.source}>
        <WorkArtifactFile file={file} />
      </li>)}</ul>
    </Files>}
    {children}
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
          await work.refresh({ changed: true });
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

export function WorkItemsPanel({ openSource, work, scopedTasks, matchingTasks, sceneId, openArtifact, copyDirectory, plan, openCanvas, beingAction, viewingConversation, sessionTask, draftRework, onPlace, taskMenuProps, attachProjectDirectory, rowRuns, attentionById, reportError, toolbarHost, peek, onPeek, expandPeek, closePeek, inspector, editProperty }: {
  openSource: (scene: string, seq?: number) => void;
  work: WorkModel; scopedTasks: WorkItem[]; matchingTasks: WorkItem[]; sceneId: string; copyDirectory: (directory: string) => void; openArtifact: (url: string) => void;
  plan: (item: WorkItem) => void;
  openCanvas: () => void;
  beingAction?: { label: string; open: () => Promise<void> };
  viewingConversation: boolean;
  sessionTask?: WorkItem;
  draftRework: (threadId: string, message: string) => void;
  onPlace: (target: PlaceTarget) => void;
  taskMenuProps: WorkTaskMenu;
  rowRuns: ReadonlyMap<string, SceneTask>;
  attentionById: ReadonlyMap<string, WorkAttentionEntry>;
  reportError: (error: unknown) => void;
  attachProjectDirectory: (id: string) => void;
  toolbarHost: HTMLDivElement | null;
  peek: boolean; onPeek: (id: string) => void; expandPeek: () => void; closePeek: () => void;
  inspector?: { open: boolean; toggle: () => void };
  editProperty?: { itemId: string; field: 'goals' | 'projectId' };
}) {
  const items = work.snapshot?.items || [];
  const item = work.item;
  const detailTask = item || sessionTask;
  const sessionRun = sessionTask && rowRuns.get(sessionTask.id);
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
  const listOrigin = useRef<{ id: string; project: string; groupId?: string; opener?: HTMLButtonElement } | undefined>(undefined);
  const subtaskOrigins = useRef(new Map<string, string>());
  const [created, setCreated] = useState<{ scope: string; item: WorkItem }>();
  const project = work.taskScopeId;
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
    if (origin.opener?.isConnected) {
      origin.opener.focus({ preventScroll: true });
      return;
    }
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
  const liveSession = runs?.find(row => row.task && (isActiveTaskStatus(row.task.status) || row.task.status === 'unknown'));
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
  const runQuestions = item ? workRunQuestions(item) : [];
  const dispatch = item && workDispatchStatus(item);
  const awaitingDispatch = dispatch && dispatch !== 'failed';
  const checkReceipt = dispatch === 'unconfirmed' || item?.launches?.at(-1)?.status === 'starting';
  const pendingReview = item?.stage === 'review' && !awaitingDispatch && !runQuestions.length && latestDelivery === liveDelivery && latestDelivery?.status === 'done' &&
    executions.at(-1)?.status === 'done' ? latestDelivery : undefined;
  const acceptedDelivery = workAcceptedDelivery(item);
  const currentDelivery = liveDelivery?.status === 'done' ? liveDelivery : undefined;
  const shownDelivery = requestedDelivery || currentDelivery;
  const currentPlan = item?.planHistory?.at(-1);
  const changedPlan = pendingReview && currentPlan && currentPlan.version !== (pendingReview.planVersion ?? 1) ? currentPlan : undefined;
  const deliveryThread = shownDelivery && threads.find(thread => thread.tasks.some(task => task.id === shownDelivery.taskId));
  const previousExecutions = executions.filter(run => run !== shownDelivery).reverse();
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
  const deliveryId = shownDelivery?.resultId;
  const latestResult = deliveryId ? work.resultEntries.find(result => result.id === deliveryId) : undefined;
  const missingResultId = viewingConversation || latestResult ? undefined : deliveryId;
  const endpoint = work.endpoint;
  const [archivedResult, setArchivedResult] = useState<{ endpoint: string; id: string; summary?: string; failed?: boolean }>();
  useEffect(() => {
    if (!endpoint || !missingResultId) return;
    let active = true;
    void work.workRequest<{ summary: string }>('results/' + encodeURIComponent(missingResultId)).then(({ summary }) => {
      if (active) setArchivedResult({ endpoint, id: missingResultId, summary });
    }, () => {
      if (active) setArchivedResult({ endpoint, id: missingResultId, failed: true });
    });
    return () => { active = false; };
  }, [endpoint, missingResultId, work]);
  const archived = archivedResult?.endpoint === endpoint && archivedResult.id === missingResultId ? archivedResult : undefined;
  const latestSummary = cleanContent((latestResult || archived)?.summary || '').trim();
  const resultLead = useMemo(() => {
    if (!latestSummary) return '';
    const body = latestSummary.replace(/^(?:#{1,6}\s*)?(?:result|执行结果|结果|交付文件)[:：]?(?:\s*\n|$)/i, '').trim();
    const first = markdownText(body.split(/\n\s*\n/, 1)[0]).trim();
    const singleLink = /^\[[^\]]+\]\(([^\n]+)\)$/.exec(latestSummary)?.[1];
    if (shownDelivery?.files?.some(file => [file.source, file.path, file.name].some(name =>
      name === singleLink || first.startsWith(name) && /^\s+[\d,.]+\s*(?:字节|bytes?)$/i.test(first.slice(name.length))))) return '';
    return first.length > 160 ? first.slice(0, 160) + '…' : first;
  }, [latestSummary, shownDelivery]);
  const itemProject = detailTask && work.projects.find(project => project.id === detailTask.projectId);
  const directory = item?.workspace?.directory || itemProject?.directory || latestResult?.workdir || runs.find(run => run.directory)?.directory;
  const wakeup = item?.wakeup;
  const prerequisites = item ? workPrerequisites(item, items) : [];
  const launchNotice = item && dispatchStatus(item);
  const lastCheck = launchCheck?.itemId === item?.id ? launchCheck?.text : undefined;
  const editingGoal = work.goalForProject(editing?.projectId);
  const editingAgent = work.executorChoices.find(agent => agent.id === editing?.executor);
  const projectExecutor = itemProject?.rules?.executor;
  const availableExecutors = work.executorChoices.filter(agent => agent.available && agent.canExecute !== false);
  const selectedExecutor = launchChoice && launchChoice.itemId === item?.id && work.canExecute(launchChoice.executor)
    ? launchChoice.executor : undefined;
  const launchExecutor = item?.executor || selectedExecutor || item?.wakeup?.executor || projectExecutor || availableExecutors[0]?.id;
  const ready = work.canExecute(launchExecutor);
  const showDirectStart = item && (item.stage === 'todo' || item.stage === 'blocked' || (item.stage === 'in_progress' && !item.runIds.length));
  const progressWait = item && workPendingDependency(item, items);
  const waitingForDependency = showDirectStart && progressWait;
  const canStart = showDirectStart && !waitingForDependency && !runQuestions.length && !busy && !awaitingDispatch && sceneId && (!item.isolated || itemProject?.directory) && !runs?.some(row => row.task && isActiveTaskStatus(row.task.status));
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
  const editingProjectDirectory = editing && projects.get(editing.projectId)?.directory;
  const titles = new Map(items.map(row => [row.id, row.title]));
  const { search, filters, display } = work.taskView;
  const saved = work.savedTaskSettings;
  const filtered = Object.keys(filters).length > 0 || !!Object.keys(saved?.filters ?? {}).length;
  const filtering = !!search.trim() || !!saved?.search || filtered;
  const groupFilters = combineTaskFilters(saved?.filters ?? {}, filters) ?? saved?.filters ?? filters;
  const rows = showList
    ? orderTaskView(matchingTasks.filter(row => !row.id.startsWith('work_') || taskStageVisible(row.stage, display, filters, saved?.filters)), display.sort, display.direction) : [];
  const allHidden = showList && !rows.length && matchingTasks.length > 0;
  const hiddenDone = allHidden ? matchingTasks.filter(row => row.stage === 'done').length : 0;
  const hiddenCancelled = allHidden ? matchingTasks.length - hiddenDone : 0;
  const { grouping, showEmptyGroups } = taskViewPresentation(display, project, filtering);
  const filterOptions = taskFilterOptions(scopedTasks, work.projects, project, work.goals);

  const groups = showList ? taskGroups(rows, grouping, work.projects, filterOptions, project, groupFilters, display) : [];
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
      setLaunchCheck({ itemId: target.id, text: reply.status === 'queued' ? workQueueNotice : reply.status === 'started' ? '已找到原执行会话。' : reply.status === 'starting' ? '原派发正在启动。'
        : reply.status === 'failed' ? '已确认原派发未启动，可以重试。' : '暂未查到原执行会话。' });
      await work.refresh({ changed: true });
    });
  }
  const openItem = (row: WorkItem) => {
    setError('');
    work.select(row.id);
  };
  const openFromList = (row: WorkItem, groupId?: string, opener?: HTMLButtonElement) => {
    listOrigin.current = { id: row.id, project, groupId, opener };
    setError('');
    onPeek(row.id);
  };
  const update = (fields: Partial<WorkItemFields>) => {
    work.itemEditor = { ...editor!, fields: { ...editing!, ...fields } };
    if (editor?.draftKey) work.storeItemDraft(editor.draftKey, work.itemEditor.fields);
    work.changed();
  };
  const save = (event: FormEvent) => {
    event.preventDefault();
    if (!editor || !editing) return;
    const launch = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'launch';
    const endpoint = work.endpoint;
    void perform(async () => {
      const original = editor.original;
      const changes = original ? Object.fromEntries(Object.entries(editing).filter(([key, value]) =>
        value !== original[key as keyof WorkItemFields])) : editing;
      const saved = await work.saveItem(editor.id, changes, editor.expectedVersion, launch ? { sceneId, executor: createExecutor } : undefined);
      if (endpoint === work.endpoint && !launch && !editor.id && showList && !peek && !editor.originGoal) setCreated({ scope: project, item: saved });
    });
  };
  const acceptDelivery = item && pendingReview && <WorkButton variant="primary" icon="check"
    aria-label={!changedPlan && pendingReview.deliveryVersion ? '验收 v' + pendingReview.deliveryVersion : undefined}
    disabled={busy || pendingReview.reviews?.some(check => check.verdict !== 'pass')}
    onClick={() => void perform(() => work.acceptDelivery(item.id, pendingReview.resultId, currentPlan?.version ?? 1, changedPlan ? pendingReview.planVersion ?? 1 : undefined))}>
    {changedPlan && `已按要求 v${changedPlan.version} 复核，`}验收{changedPlan && pendingReview.deliveryVersion ? ' v' + pendingReview.deliveryVersion : '通过'}
  </WorkButton>;
  if (viewingConversation) return null;
  const createExecutor = editing?.executor || defaultExecutor || '';
  const offerLaunch = creatingItem && editing?.stage === 'todo' && !!createExecutor;
  const launchIssue = !work.canExecute(createExecutor) ? '执行器当前不可用' : !sceneId ? '请先打开对话'
    : editing?.isolated && !editingProjectDirectory ? '独立工作树需要项目文件夹' : '';
  const executorSelect = editing && (
    <label className={creatingItem ? styles.createExecutor : undefined}>{editingExecution && '执行器'}<select ref={executorInput} aria-label="执行器" value={editing.executor && !editingAgent ? '__unavailable' : editing.executor}
      onChange={event => update({ executor: event.target.value, modelSelection: null })}>
      {editing.executor && !editingAgent && <option value="__unavailable" disabled>
        {work.agents.find(agent => agent.id === editing.executor)?.name || editing.executor}（当前不可用）
      </option>}
      <option value="">{defaultExecutor ? `${work.agents.find(agent => agent.id === defaultExecutor)?.name || defaultExecutor}（项目默认）` : '选择执行器'}</option>
      {work.executorChoices.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</select></label>
  );
  const executionFields = editing && <div className={styles.itemFields}>
    {editingExecution && executorSelect}
    {editingAgent?.capabilities?.models && <label>模型
      <WorkModelPicker key={editing.executor} endpoint={work.endpoint} executor={editing.executor} value={editing.modelSelection}
        disabled={busy} onChange={modelSelection => update({ modelSelection })} />
    </label>}
    <label>工作区<select aria-label="工作区" value={editing.isolated ? 'isolated' : 'shared'} disabled={workspaceLocked}
      onChange={event => update({ isolated: event.target.value === 'isolated' })}>
      <option value="shared">{editingProjectDirectory ? '共享项目目录' : '任务工作目录'}</option>
      <option value="isolated" disabled={!editingProjectDirectory}>独立 Git 工作树</option></select>
      {editing.isolated && <small>从项目当前提交开始，执行和审核共用此分支。</small>}</label>
  </div>;

  const taskProperties = item && <WorkTaskProperties item={item} work={work} className={detailStyles.documentProperties} contextFields={false}
    editRequest={!peek && item.id === editProperty?.itemId ? editProperty : undefined}
    leading={<WorkFieldPicker label="任务状态" className={detailStyles.documentStage} value={item.stage} options={workStageChoices}
      disabled={busy} onChange={stage => work.moveItems([item.id], stage)}>
      <WorkStageMark stage={item.stage} />
    </WorkFieldPicker>}
    trailing={(item.chatSource || item.sourceSceneId) && <button type="button" className={detailStyles.textAction}
      onClick={() => openSource(item.chatSource?.sceneId || item.sourceSceneId!, item.chatSource?.seq)}>
      <WorkIcon name="open" width="14" height="14" />
      {item.chatSource ? '查看原消息' : '打开来源对话'}
    </button>} />;
  const taskAttention = item && workNeedsAttention(item);
  const attentionQuestions = item?.questions?.filter(question =>
    (question.status === 'open' && taskAttention) || (item.stage === 'blocked' && runQuestions.includes(question))) ?? [];
  const otherQuestions = item?.questions?.filter(question => !attentionQuestions.includes(question)) ?? [];
  const blocked = item && taskAttention && (item.reason !== undefined || item.stage === 'blocked' && !runQuestions.length);
  const attentionReason = item && (item.reason || attentionById.get(item.id)?.reason);
  const automaticReview = item && workReviewing(item);
  const taskMenu = detailTask && taskMenuProps(detailTask);
  const titleAction = !peek && taskMenu && <WorkIconButton icon="more" compact label="任务操作"
    className={detailStyles.documentMenu} {...taskMenu} onClick={taskMenu.onContextMenu} />;
  const renderQuestion = (question: NonNullable<WorkItem['questions']>[number]) => item && <WorkQuestionCard key={question.id}
    question={question} drafts={work.answerDrafts} closed={item.stage === 'done' || item.stage === 'cancelled'} submit={async (action, answer) => {
      await work.workRequest(`items/${item.id}/questions`, 'POST', { id: question.id, action, answer });
      await work.refresh({ changed: true });
    }} />;
  const taskDecision = item && (attentionQuestions.length > 0 || blocked) && <section className={detailStyles.taskDecision} aria-labelledby="task-attention-heading">
    <h3 id="task-attention-heading">需要你处理</h3>
    {attentionQuestions.map(renderQuestion)}
    {blocked && <div className={detailStyles.blocked}>
      <p><WorkIcon name="error" width="14" height="14" />{attentionReason || workStages.blocked}</p>
      {item.reason !== undefined && !checkReceipt && <WorkButton variant="secondary"
        onClick={() => { work.blockerItemId = item.id; work.changed(); }}>处理阻塞</WorkButton>}
    </div>}
  </section>;
  const discuss = beingAction && <WorkButton icon="conversation" disabled={busy} className={detailStyles.discuss}
    title="加入 Being 对话草稿" onClick={() => void perform(beingAction.open)}>{beingAction.label}</WorkButton>;
  const quickStart = item?.stage === 'todo' && !item.runIds.length && !awaitingDispatch &&
    !progressWait && !attentionQuestions.length && !blocked && item.wakeup?.status !== 'armed';
  const primaryAction = item && (checkReceipt
    ? <WorkButton icon="refresh" variant="primary" disabled={busy} onClick={() => checkDispatch(item)}>查询原派发</WorkButton>
    : quickStart ? <WorkTaskAssignment key={item.id} work={work} item={item} sceneId={sceneId} reportError={reportError} fallback={discuss} />
    : progressWait ? prerequisites.filter(row => row.stage !== 'done').map(row =>
      <WorkButton key={row.id} icon="open" variant="secondary" onClick={() => openItem(row)}>查看前置任务「{row.title}」</WorkButton>)
    : !awaitingDispatch && !automaticReview && !attentionQuestions.length && (!blocked || item.stage === 'blocked') && discuss);
  const taskDelivery = item && shownDelivery && <section className={styles.itemPlan} aria-label={shownDelivery.status === 'done' ? '成果' : '运行结果'} data-task-content="results">
    {requestedDelivery && requestedDelivery !== currentDelivery && <header>
      <small>历史版本 · 只读</small>
      {currentDelivery && <WorkButton onClick={() => work.openDelivery(item.id, currentDelivery.resultId)}>查看最新交付</WorkButton>}
    </header>}
    <div className={styles.latestDelivery}>
      <WorkDeliveryRow current lead={resultLead} run={shownDelivery} accepted={shownDelivery === acceptedDelivery}
        review={shownDelivery.taskId === workflow?.reviewTaskId}
        open={deliveryThread && (() => work.select(shownDelivery.taskId, shownDelivery.resultId))}>
        {missingResultId && (!archived || archived.failed) && <p role="status" className={styles.hint}>
          {archived?.failed ? '暂时无法读取结果摘要。' : '正在读取结果摘要…'}
        </p>}
        {latestSummary && latestSummary !== resultLead && <details className={`${styles.deliverySummary} ${detailStyles.fullResult}`} key={shownDelivery.resultId} {...work.disclosure('summary:' + shownDelivery.resultId)}>
          <summary className={styles.detailDisclosure}>完整结果<WorkIcon name="chevron-right" width="14" height="14" /></summary>
          <LocalFileAction.Provider value={undefined}>
            <ChatMessageMarkdown content={latestSummary} className={styles.resultBody} onPlace={onPlace} />
          </LocalFileAction.Provider>
        </details>}
      </WorkDeliveryRow>
      {changedPlan && <section aria-label="当前验收要求">
        <h4>本次交付按要求 v{shownDelivery.planVersion ?? 1} 执行，请按当前要求 v{changedPlan.version} 复核</h4>
        <strong>{changedPlan.title}</strong>
        {changedPlan.description && <p className={styles.itemDescription}>{changedPlan.description}</p>}
        <RequirementReading plan={changedPlan} description={changedPlan.description} onPlace={onPlace} />
      </section>}
      {automaticReview && shownDelivery === currentDelivery && <p className={styles.hint} role="status">自动审核中，可在下方查看进展。</p>}
      <WorkDeliveryChecks key={shownDelivery.resultId} item={item} run={shownDelivery} work={work} editable={!!pendingReview} discuss={pendingReview && !automaticReview && discuss}
        draftRework={deliveryThread?.tasks.at(-1)?.status === 'done' ? message => draftRework(deliveryThread.id, message) : undefined}>
        {automaticReview && acceptDelivery ? <details><summary className={styles.detailDisclosure}>手动验收</summary>{acceptDelivery}</details> : acceptDelivery}
      </WorkDeliveryChecks>
    </div>
  </section>;
  const content = <>
    {error && !editorOpen && <p role="alert" className={styles.itemError}>{error}</p>}
      {work.itemId && !detailTask && !work.loading && <p role="alert" className={styles.itemError}>此任务不存在或属于其他 Being。</p>}
      {showList && <div className={styles.taskCollection} data-work-scroll="page" data-work-under-peek={peek || undefined}
        data-project-page={!!currentProject && !work.taskViewDraft && !work.savedTaskView || undefined}>
          <WorkTaskViewEditor work={work} />
          <WorkTaskToolbar key={work.taskViewDraft ? 'editor' : 'toolbar:' + (work.activeSavedTaskView || project)} work={work} options={filterOptions} host={toolbarHost} />
          {created?.scope === project && <div className={styles.itemReceipt} role="status"><span>已创建「{created.item.title}」</span>
            <button type="button" onClick={() => { openItem(created.item); setCreated(undefined); }}>查看任务</button>
            <WorkIconButton icon="close" compact label="关闭创建提示" onClick={() => setCreated(undefined)} />
          </div>}
          {allHidden ? <div className={styles.hiddenTasks}>
            <span role="status">已隐藏{[hiddenDone && ` ${hiddenDone} 项已完成`, hiddenCancelled && ` ${hiddenCancelled} 项已取消`].filter(Boolean).join('、')}任务</span>
            <WorkButton variant="secondary" onClick={() => {
              if (grouping === 'stage') {
                if (hiddenDone) work.setTaskGroupOpen(grouping, 'done', true);
                if (hiddenCancelled) work.setTaskGroupOpen(grouping, 'cancelled', true);
              }
              work.setTaskDisplay({ showDone: !!hiddenDone || display.showDone, showCancelled: !!hiddenCancelled || display.showCancelled });
            }}>显示任务</WorkButton>
          </div> : rows.length || hasVisibleGroups ? <WorkTaskGroups sceneId={sceneId} key={work.taskViewDraft ? 'draft-groups' : 'groups:' + (work.activeSavedTaskView || project)} work={work} groups={groups} grouping={grouping} display={display} collection
            busy={busy} showEmptyGroups={showEmptyGroups} filtering={filtering} projectContext={!!project}
            open={openFromList} menu={(row, actions = []) => taskMenuProps(row,
              !selecting && !work.taskViewDraft && row.id.startsWith('work_')
                ? [...actions, { label: '选择任务', icon: 'check', run: () => setSelecting(true) }] : actions)}
            selecting={selecting} exitSelection={() => setSelecting(false)}
            reportError={reportError} rowRuns={rowRuns} attentionById={attentionById} />
            : filtering ? <EmptyResults quiet compact title="没有匹配的任务"
              action={!filtered && search.trim() ? { label: '清除搜索', onClick: () => work.setTaskView({ search: '' }) } : undefined} />
              : <EmptyResults quiet title="暂无任务" />}
          {currentProject && !work.taskViewDraft && !work.savedTaskView && <WorkProjectMaterials key={'materials:' + currentProject.id} project={currentProject}
            items={items.filter(row => row.projectId === currentProject.id)} work={work} openLink={openArtifact}
            openTask={(owner, opener) => openFromList(owner, undefined, opener)} directory={currentProject.directory} />}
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
      {detailTask && <section key={detailTask.id} id="work-item-details" className={styles.itemDetail} data-peek={peek || undefined}
        role="region" aria-label="任务详情">
        {peek && <div className={detailStyles.peekHead} ref={peekTitle} tabIndex={-1} aria-label={'任务预览 · ' + detailTask.title}>
          <nav aria-label="任务位置">
            {itemProject && <button type="button" title={itemProject.name} onClick={() => work.openAncestor({ kind: 'project', id: itemProject.id, title: itemProject.name })}>
              <WorkIcon name="project" width="14" height="14" /><span>{itemProject.name}</span>
            </button>}
            {detailTask.parentId && <button type="button" title={titles.get(detailTask.parentId)} onClick={() => work.openAncestor({ kind: 'task', id: detailTask.parentId, title: titles.get(detailTask.parentId) || '父任务' })}>
              {itemProject && <WorkIcon name="chevron-right" width="12" height="12" />}<span>{titles.get(detailTask.parentId) || '父任务'}</span>
            </button>}
            {!itemProject && !detailTask.parentId && <span>任务预览</span>}
          </nav>
          {taskMenu && <WorkIconButton icon="more" compact variant="secondary" label="任务操作"
            {...taskMenu} onClick={taskMenu.onContextMenu} />}
          <WorkIconButton icon="expand" compact label="打开完整任务" onClick={expandPeek} />
          <WorkIconButton icon="close" compact label="关闭任务预览" onClick={closePeek} />
        </div>}
        <div className={styles.itemDetailScroll} data-work-scroll="task-document">
          <div className={detailStyles.taskLayout}>
            {item ? <LocalFileDirectory.Provider value={directory}>
              <WorkTaskDocument item={item} work={work} busy={busy} onPlace={onPlace}
                complete={() => void perform(() => work.moveItems([item.id], 'done'))}
                titleAction={<div className={detailStyles.titleTools}>
                  <WorkTaskAdd item={item} work={work}
                    canAddRequirements={!hasWorkRequirements(item) && !work.taskRequirementsDrafts.has(item.id)}
                    addRequirements={() => work.editTaskRequirements(item)} />
                  {titleAction}
                </div>}
                properties={taskProperties} decision={taskDecision} delivery={taskDelivery}
                actions={!pendingReview && primaryAction && <div className={detailStyles.documentActions} role="group" aria-label="任务操作">{primaryAction}</div>} />
              <div className={styles.itemDetailLayout}>
                <WorkTaskExecution deliveryVisible={shownDelivery?.taskId} sessions={runs} activeId={activeSession?.id} stage={item.stage} work={work}
                  showPreview={!latestSummary || !!liveSession} notice={progressWait || lastCheck || launchNotice || undefined}
                  openDispatch={item.dispatch && (() => openSource(item.dispatch!.sceneId))}
                  reviewNotice={reviewReceipt ? (reviewReceipt.delivered ? '交付已送给 Being 核验'
                    : reviewReceipt.error ? '核验请求送达失败' : '核验请求等待送达')
                    : item.stage === 'review' && automaticReview ? '等待自动审核' : undefined}
                  syncError={[workflow?.reviewError, workflow?.callback?.error, item.handoff?.callback?.error].filter(Boolean).join(' · ')}
                  attentionReason={blocked ? attentionReason : undefined}>
                  {!!subtasks.length && <WorkSubtasks item={item} tasks={subtasks} work={work} renderRow={child =>
                    <WorkTaskRow sceneId={sceneId} key={child.id} item={child} work={work} subtask open={() => {
                      subtaskOrigins.current.set(item.id, child.id);
                      openItem(child);
                    }} menu={taskMenuProps(child)} attention={attentionById.get(child.id)}
                      run={rowRuns.get(child.activeRun?.taskId || child.runIds.at(-1) || '')} reportError={reportError} />} />}
                </WorkTaskExecution>
                <WorkTaskRequirements item={item} work={work} input={activeInput} onPlace={onPlace}
                  criteriaShown={!!shownDelivery?.deliveryVersion && (pendingReview || !!shownDelivery.reviews?.length) && shownDelivery.planVersion === currentPlan?.version} />
                <WorkTaskMaterials item={item} openLink={openArtifact} />
                <div className={styles.detailTools}>
                  <Collapsible.Root asChild open={workflowDisclosure.open ?? false}
                    onOpenChange={open => work.setTaskDetailSection('task-workflow', open)}>
                    <section className={styles.itemPlan} aria-labelledby="task-workflow-heading" data-task-section="task-workflow">
                      <h3 id="task-workflow-heading" className={detailStyles.sectionToggle}><Collapsible.Trigger type="button">
                        执行设置<WorkIcon name="chevron-right" width="14" height="14" />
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
                          {prerequisites.length > 0 && <div>
                            <dt>前置任务</dt>
                            {prerequisites.map(row => <dd key={row.id}>
                              <button className={styles.dependencyLink} type="button" onClick={() => openItem(row)}>{row.title} · {workStages[row.stage]}</button>
                            </dd>)}
                          </div>}
                          {wakeup && <div>
                            <dt>自动启动条件</dt>
                            <dd>{wakeup.kind === 'at' ? date(wakeup.at) : wakeup.kind === 'children_done' ? '全部子任务完成' : '前置任务全部验收'}</dd>
                          </div>}
                        </dl>
                        {showDirectStart && !quickStart && <div className={detailStyles.executionActions}>
                          {!item.executor && availableExecutors.length > 0 && <label>
                            本次执行器
                            <select aria-label="本次执行器" value={launchExecutor} disabled={busy || awaitingDispatch || !!activeSession}
                              onChange={event => setLaunchChoice({ itemId: item.id, executor: event.target.value })}>
                              {launchExecutor && !ready && <option value={launchExecutor} disabled>{work.agents.find(agent => agent.id === launchExecutor)?.name || launchExecutor}（不可用）</option>}
                              {availableExecutors.map(agent => <option key={agent.id} value={agent.id}>{agent.name}{agent.id === projectExecutor ? '（项目默认）' : ''}</option>)}
                            </select>
                          </label>}
                          <button type="button" disabled={!canStart || !ready} onClick={() => void perform(() => work.startItem(item, sceneId, launchExecutor))}>
                            <WorkIcon name={item.runIds.length ? 'refresh' : 'play'} width="14" height="14" />
                            {item.runIds.length ? '直接重新执行' : '直接启动执行'}
                          </button>
                        </div>}
                        {!quickStart && setupNotice && <p className={detailStyles.executionPreview} role="status">{setupNotice}</p>}
                        <WorkAutomation key={item.id + ':handoff'} item={item} work={work} sceneId={sceneId} kind="handoff" />
                        <WorkAutomation key={item.id + ':wakeup'} item={item} work={work} sceneId={sceneId} kind="wakeup" />
                        <div className={styles.planActions} role="group" aria-label="编排操作">
                          <button type="button" title="在主对话准备方案草稿，发送后请 Being 起草方案" onClick={() => plan(item)}><WorkIcon name="delegate" width="14" height="14" />起草办理方案</button>
                          <button type="button" title="编辑办理步骤并准备对话草稿" onClick={openCanvas}><WorkIcon name="workflow" width="14" height="14" />编辑执行计划</button>
                        </div>
                        {!!item.runGroups?.length && <WorkGroupRuns key={item.id} work={work} item={item} />}
                        <WorkTaskExecutionDetails sessions={runs} activeId={activeSession?.id} work={work} copyDirectory={copyDirectory} />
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
                      </Collapsible.Content>
                    </section>
                  </Collapsible.Root>
                  <details className={detailStyles.sectionToggle} data-task-history {...work.disclosure('task-history')}>
                    <summary>活动与历史<WorkIcon name="chevron-right" width="14" height="14" /></summary>
                    <WorkTaskActivity item={item} work={work} sessions={runs.flatMap(run => run.initial ? [run.initial] : [])} />
                    <WorkTaskRequirementHistory item={item} onPlace={onPlace} />
                    <WorkFileHistory key={item.id} work={work} item={item} directory={directory} />
                    {!!previousExecutions.length && <details className={styles.executionHistory} {...work.disclosure('previous-executions')}>
                      <summary className={styles.detailDisclosure}>
                        <WorkIcon name="time" width="14" height="14" />
                        <span>往次运行结果 <small>{previousExecutions.length}</small></span>
                        <WorkIcon name="chevron-right" width="14" height="14" />
                      </summary>
                      <ol className={styles.deliveryHistory}>{previousExecutions.map(run => <li key={run.resultId}>
                        <WorkDeliveryRow run={run} accepted={run === acceptedDelivery} review={run.taskId === workflow?.reviewTaskId}
                          open={threads.some(thread => thread.id === run.taskId || thread.tasks.some(task => task.id === run.taskId))
                            ? () => work.select(run.taskId, run.resultId) : undefined} />
                        <WorkDeliveryChecks item={item} run={run} work={work} editable={false} />
                      </li>)}</ol>
                    </details>}
                    {otherQuestions.map(renderQuestion)}
                    {splits?.map(record => <WorkSplit key={record.id} record={record}
                      open={id => id.startsWith('goal_') ? work.openGoals(id) : work.select(id)} />)}
                  </details>
                </div>
              </div>
            </LocalFileDirectory.Provider> : sessionTask && sessionRun &&
              <WorkSessionTaskDocument item={sessionTask} run={sessionRun} work={work} titleAction={titleAction} onPlace={onPlace} />}
          </div>
        </div>
      </section>}
      <Dialog open={editorOpen} busy={busy} onClose={closeEditor}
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
            <div className={styles.taskEssentials}>
              <label className={styles.taskTitle}><span className={styles.srOnly}>标题</span><input ref={titleInput} required maxLength={200} placeholder="任务标题"
                value={editing.title} onChange={event => update({ title: event.target.value })}
                onKeyDown={event => {
                  if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
                }} /></label>
              <label className={styles.taskDescription}><span className={styles.srOnly}>描述</span><textarea rows={1}
                placeholder="添加说明…"
                value={editing.description} onChange={event => update({ description: event.target.value })} /></label>
            </div>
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
              {executorSelect}
              <WorkFieldPicker className={styles.taskChip} width={168} label="优先级" value={editing.priority}
                options={priorities.map(value => ({ value, label: value === 'none' ? '优先级' : `${workPriorities[value]}优先级` }))}
                onChange={priority => update({ priority })}><WorkPriorityMark priority={editing.priority} /></WorkFieldPicker>
              <WorkTaskLabelPicker className={styles.taskChip} label="标签" items={items} labels={editing.labels}
                onSelect={(_name, labels) => update({ labels })} />
            </div>
            <details className={styles.taskExtraFields} open={editing.dueDate ? true : undefined}>
              <summary>更多属性<WorkIcon name="chevron-right" width="14" height="14" /></summary>
              <div className={`${styles.itemFields} ${styles.taskScheduling}`}>
                <label>截止日期<input type="date" value={editing.dueDate} onChange={event => update({ dueDate: event.target.value })} /></label>
                <div className={styles.taskParentField}>父任务
                  <WorkFieldPicker className={styles.taskChip} label="父任务" value={editing.parentId} searchLabel="搜索父任务"
                    options={[{ value: '', label: '无' }, ...items.filter(row => row.projectId === editing.projectId).map(row => ({ value: row.id, label: row.title }))]}
                    onChange={parentId => update({ parentId })} />
                </div>
              </div>
              <details className={styles.taskRequirements} open={!!(editing.specification || editing.acceptanceCriteria?.some(Boolean)) || undefined}>
                <summary>要求与验收条件<WorkIcon name="chevron-right" width="14" height="14" /></summary>
                <div className={styles.itemFields}>
                  <label>要求正文<textarea className={styles.textField} aria-label="要求正文" rows={3} value={editing.specification || ''} onChange={event => update({ specification: event.target.value })} /></label>
                  <label>验收条件<textarea className={styles.textField} aria-label="验收条件" rows={3} placeholder="每行一项" value={editing.acceptanceCriteria?.join('\n') || ''}
                    onChange={event => update({ acceptanceCriteria: event.target.value.split('\n') })} /></label>
                </div>
              </details>
              <section className={styles.taskExecution} aria-labelledby="work-item-execution-title">
                <h3 id="work-item-execution-title">执行设置</h3>
                {executionFields}
              </section>
            </details>
            </>}
          </div>
          <footer className="dialog-footer">
            {error && <p role="alert" className={styles.itemError}>{error}</p>}
            <div className={styles.itemActions}>
              {creatingItem && <WorkButton variant="secondary" className={styles.keepTaskDraft} disabled={busy}
                title="保存在本机，下次可从同一入口继续填写" onClick={() => { setError(''); work.keepItemDraft(); }}>暂存草稿</WorkButton>}
              <WorkButton variant="secondary" disabled={busy} onClick={() => {
                if (creatingItem) work.storeItemDraft(editor.draftKey!);
                closeEditor();
              }}>取消</WorkButton>
              <WorkButton type="submit" variant={offerLaunch ? "secondary" : "primary"} icon={creatingItem ? 'add' : 'edit'} pending={busy} disabled={!editing.title.trim()} disabledReason="请输入任务标题">
                {creatingItem ? '创建任务' : '保存修改'}
                {creatingItem && <kbd aria-hidden="true">↵</kbd>}
              </WorkButton>
              {offerLaunch && <WorkButton type="submit" value="launch" variant="primary" icon="play"
                disabled={busy || !editing.title.trim() || !!launchIssue} disabledReason={launchIssue || '请输入任务标题'}>创建并启动</WorkButton>}
            </div>
          </footer>
        </form>}
      </Dialog>
  </>;
  return <section ref={panelRef} data-work-scroll={showList || item ? undefined : 'page'} className={styles.itemsPanel}
    data-layout={showList ? work.taskLayout : undefined} data-task-collection={showList || undefined}
    aria-label="工作任务" aria-busy={busy}>{content}</section>;
}
