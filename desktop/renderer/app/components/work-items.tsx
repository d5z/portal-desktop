import { createPortal } from 'react-dom';
import { workResultTitle } from '../../../shared/work-view';
import { EmptyResults } from '../../shared/components/empty-results';
import { useReducedMotion } from 'motion/react';
import * as Collapsible from '@radix-ui/react-collapsible';
import { WorkSplit } from '../../shared/components/work-split';
import { Dialog } from '../../shared/components/dialog';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type FormEvent, type ReactNode } from 'react';
import { workCompletion, workReviewExecution, workTaskWait, workDependencyWait, workPriorities, workStages, type WorkExecutionVersion, type WorkItem, type WorkItemFields, type WorkPlanFields, type WorkResult, type WorkResultPage, type WorkRunGroupView, type WorkStage } from '../../../shared/work';
import { workActive, workSessionStages, workStatus, type WorkModel } from '../models/work';
import { Icon, type IconName } from '../../shared/icons/icon';
import { IconButton } from '../../shared/components/icon-button';
import { LocalFileAction, LocalFileDirectory } from '../../shared/components/local-file-link';
import { ChatMessageMarkdown, markdownText } from '../../shared/components/markdown';
import type { PlaceTarget } from '../../shared/lib/navigation';
import { cleanContent } from '../../shared/lib/clean-content';
import { WorkAutomation, workRuleStatus } from './work-automation';
import { WorkExecutorMark } from './work-executor-mark';
import { WorkModelPicker } from './work-model-picker';
import { WorkCriteria } from './work-criteria';
import { WorkDescription } from './work-description';
import { WorkTaskRow } from './work-task-row';
import { WorkStageMark } from './work-stage-mark';
import { WorkQuestionCard } from '../../shared/components/work-question';
import { WorkDeliveryChecks } from './work-delivery-checks';
import { WorkFileHistory } from './work-file-history';
import { WorkArtifactFile } from '../../shared/components/work-artifact-file';
import { WorkTaskBoard } from './work-task-board';
import { WorkViewSwitch } from './work-view-switch';
import styles from './work.module.scss';
import detailStyles from './work-item-details.module.scss';

const stageOptions = ([
  ['计划与执行', ['backlog', 'todo', 'in_progress']],
  ['需要判断', ['review', 'blocked']],
  ['已结束', ['done', 'cancelled']],
] as const).map(([label, stages]) => <optgroup key={label} label={label}>
  {stages.map(stage => <option key={stage} value={stage}><WorkStageMark stage={stage} />{workStages[stage]}</option>)}
</optgroup>);
const taskListStages: WorkStage[] = ['review', 'blocked', 'in_progress', 'todo', 'backlog', 'done', 'cancelled'];
const priorities = Object.keys(workPriorities) as WorkItemFields['priority'][];
const date = (value: number) => new Date(value).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const arranging = (item: WorkItem) => item.launches?.at(-1)?.status === 'starting' || (!!item.dispatch && !item.dispatch.error && item.dispatch.expiresAt > Date.now());
const dispatchStatus = (item: WorkItem) => item.launches?.at(-1)?.status === 'starting' ? '正在等待执行器启动'
  : item.launches?.at(-1)?.status === 'unconfirmed' ? '启动回执尚未确认，请先核对已有运行'
  : item.dispatch?.error || (item.dispatch
  ? arranging(item) ? item.dispatch.queued ? 'Being 正在安排' : '正在确认接管请求' : '接管请求已过期，可重新准备安排'
  : item.stage === 'in_progress' && !item.runIds.length ? '尚未启动运行' : '');

type TaskMenuProps = Pick<ComponentProps<'button'>, 'onContextMenu' | 'onKeyDown' | 'aria-haspopup' | 'aria-keyshortcuts'>;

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

function WorkDeliveryRow({ run, review, open, lead, children }: { run: WorkExecutionVersion; review: boolean; open?: () => void; lead?: string; children?: ReactNode }) {
  const Files = (run.files?.length || 0) > 1 ? 'details' : 'div';
  return <div className={styles.deliveryReceipt}>
    {lead && <p className={detailStyles.resultLead}>{lead}</p>}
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
      {open && <IconButton className={styles.deliveryOpen} label="查看执行记录" onClick={open}>
        <Icon name="chat-chevron-right" width="16" height="16" strokeWidth="1.5" />
      </IconButton>}
    </div>
    {children}
    {!!run.files?.length && <Files>
      {Files === 'details' && <summary className={styles.detailDisclosure}>
        <Icon name="chat-file" width="14" height="14" /><span>交付文件 <small>{run.files.length}</small></span><Icon name="chat-chevron-right" width="14" height="14" />
      </summary>}
      <ul className={styles.deliveryFiles}>{run.files.map(file => <li key={file.source} title={`SHA-256 ${file.sha256}`}>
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

export function WorkItemsPanel({ openSource, work, listedTasks, sceneId, openArtifact, copyDirectory, shareStatus, plan, openCanvas, beingAction, viewingConversation, collectionHeader, previewing, preview, closePreview, draftRework, onPlace, sendResult, taskMenuProps, deleteTask, attachProjectDirectory }: {
  openSource: (scene: string, seq?: number) => void;
  work: WorkModel; listedTasks: WorkItem[]; sceneId: string; copyDirectory: (directory: string) => void; openArtifact: (url: string) => void;
  shareStatus: (item: WorkItem) => void;
  plan: (item: WorkItem) => void;
  openCanvas: () => void;
  beingAction?: { label: string; open: () => Promise<void> };
  viewingConversation: boolean;
  collectionHeader: HTMLDivElement | null;
  previewing: boolean;
  preview: (id?: string) => void;
  closePreview: () => void;
  draftRework: (threadId: string, message: string) => void;
  onPlace: (target: PlaceTarget) => void;
  sendResult: (result: WorkResult, title: string) => Promise<unknown>;
  taskMenuProps: (item: WorkItem) => TaskMenuProps;
  deleteTask: (item: WorkItem) => void;
  attachProjectDirectory: (id: string) => void;
}) {
  const reduceMotion = useReducedMotion();
  const items = work.snapshot?.items || [];
  const item = work.item;
  const editor = work.itemEditor;
  const editing = editor?.fields;
  const editedItem = editor?.id ? items.find(row => row.id === editor.id) : undefined;
  const workspaceLocked = !!(editedItem?.workspace || editedItem?.runIds.length);
  const editorOpen = !!editor;
  const creatingItem = !!editor && !editor.id;
  const ExtraFields = creatingItem ? 'details' : 'div';
  const titleInput = useRef<HTMLInputElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (editorOpen) titleInput.current?.focus();
  }, [editorOpen]);
  const panelRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listOrigin = useRef<{ id: string; project: string; top: number } | undefined>(undefined);
  const [created, setCreated] = useState<WorkItem>();
  const query = work.query;
  const project = work.projectId;
  useLayoutEffect(() => {
    const panel = work.itemId && !previewing ? panelRef.current : listRef.current;
    if (!panel || work.panel !== 'items') return;
    if (work.itemId) {
      if (!previewing) panel.scrollTop = 0;
      return;
    }
    const origin = listOrigin.current;
    listOrigin.current = undefined;
    if (origin?.project !== project) return;
    panel.scrollTop = origin.top;
    const row = panel.querySelector<HTMLButtonElement>(`[data-work-item="${CSS.escape(origin.id)}"]`);
    const target = row?.closest('ul')?.hidden ? row.closest('section')?.querySelector<HTMLButtonElement>('h3 button') : row;
    if (target && work.taskLayout === 'board') target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    target?.focus({ preventScroll: true });
  }, [work.panel, work.itemId, project, previewing]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [link, setLink] = useState('');
  const [note, setNote] = useState('');
  const [historyItemId, setHistoryItemId] = useState('');
  const [launchCheck, setLaunchCheck] = useState<{ itemId: string; text: string }>();
  const [launchChoice, setLaunchChoice] = useState<{ itemId: string; executor: string }>();
  const editRule = (button: HTMLButtonElement, kind: 'handoff' | 'wakeup') => {
    const form = button.closest('#work-item-details')?.querySelector<HTMLFormElement>(`form[data-work-rule="${kind}"]`);
    if (!form) return;
    for (let section = form.closest('details'); section; section = section.parentElement?.closest('details') ?? null) section.open = true;
    form.scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'instant' : 'smooth' });
    form.querySelector('select')?.focus({ preventScroll: true });
  };

  const closeEditor = () => {
    work.itemEditor = undefined;
    setError('');
    work.changed();
  };
  const threads = work.threads;
  const runs = item?.runIds.slice().reverse().map(id => ({ id, task: threads.find(thread => thread.id === id)?.tasks.at(-1) }));
  const currentRun = runs?.find(row => row.task && workActive(row.task))?.task || runs?.[0]?.task;
  const workflow = item?.workflow;
  const executions = item?.executions || [];
  const latestDelivery = workReviewExecution(item);
  const canReviewDelivery = item?.stage === 'review' && latestDelivery?.status === 'done' && executions.at(-1)?.status === 'done';
  const deliveryCriteria = item?.planHistory?.find(plan => plan.version === latestDelivery?.planVersion)?.acceptanceCriteria;
  const currentPlan = item?.planHistory?.at(-1);
  const changedPlan = canReviewDelivery && currentPlan && currentPlan.version !== (latestDelivery.planVersion ?? 1) ? currentPlan : undefined;
  const acceptFromHeader = canReviewDelivery && !deliveryCriteria?.length && !changedPlan;
  const deliveryThread = latestDelivery && threads.find(thread => thread.tasks.some(task => task.id === latestDelivery.taskId));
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
  const showRequirements = !!(item?.confirmedExcerpt || item?.goal || item?.specification || item?.acceptanceCriteria?.length);
  const splits = item ? work.snapshot?.splits?.filter(record => record.targets.some(target => target.id === item.id)) : undefined;
  const [earlierResults, setEarlierResults] = useState<WorkResultPage>();
  const [expandedResult, setExpandedResult] = useState('');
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
  const reviewer = item?.handoff?.executor || (!item?.projectHandoffDisabled && itemProject?.rules?.handoff?.executor);
  const wakeup = item?.wakeup;
  const dependency = wakeup?.kind === 'task_done' ? items.find(row => row.id === wakeup.itemId) : undefined;
  const launchNotice = item && (dispatchStatus(item) || item.reason);
  const editingGoal = work.goalForProject(editing?.projectId);
  const editingAgent = work.executorChoices.find(agent => agent.id === editing?.executor);
  const assignedExecutor = item?.executor || item?.wakeup?.executor || itemProject?.rules?.executor;
  const availableExecutors = work.executorChoices.filter(agent => agent.available && agent.canExecute !== false);
  const launchExecutor = assignedExecutor || availableExecutors.find(agent => launchChoice?.itemId === item?.id && agent.id === launchChoice?.executor)?.id || availableExecutors[0]?.id;
  const ready = work.canExecute(launchExecutor);
  const showDirectStart = item && (item.stage === 'todo' || item.stage === 'blocked' || (item.stage === 'in_progress' && !item.runIds.length));
  const executor = showDirectStart ? assignedExecutor : currentRun?.executor || assignedExecutor;
  const waitingForDependency = showDirectStart && !item.runIds.length && workDependencyWait(item, items);
  const canStart = showDirectStart && !waitingForDependency && !busy && !arranging(item) && item.launches?.at(-1)?.status !== 'unconfirmed' &&
    sceneId && itemProject?.directory && !runs?.some(row => row.task && workActive(row.task));
  const setupNotice = waitingForDependency || showDirectStart && (!itemProject ? '为任务选择项目后即可安排执行。'
    : !itemProject.directory ? '关联文件夹后即可用执行器运行此任务。' : !ready
    ? assignedExecutor ? '已指定的执行器当前不可用，可在任务设置中更换。' : '暂无可用执行器，请先连接执行器。' : '');
  const timeline: { key: string; at: number; text: string; icon: IconName; result?: WorkResult }[] = item ? [
    { key: 'created', at: item.createdAt, text: '创建任务', icon: 'chat-plus' as const },
    ...(item.stageHistory || []).map((entry, idx) => ({ key: `stage-${idx}`, at: entry.at, text: `${workStages[entry.from]} → ${workStages[entry.to]}`, icon: 'lucide-refresh-cw' as const })),
    ...item.notes.map((entry, idx) => ({ key: `note-${idx}`, at: entry.at, text: entry.text, icon: 'rail-chat' as const })),
    ...resultItems.filter(result => item.runIds.includes(result.taskId) || runs?.some(run => threads.find(thread => thread.id === run.id)?.tasks.some(task => task.id === result.taskId)))
      .map(result => ({ key: result.id, at: result.at, text: result.summary || workStatus[result.status], icon: 'chat-file' as const, result })),
  ].sort((a, b) => b.at - a.at) : [];
  const projects = new Map(work.projects.map(value => [value.id, value]));
  const defaultExecutor = editing && projects.get(editing.projectId)?.rules?.executor;
  const titles = new Map(items.map(row => [row.id, row.title]));
  const search = query.trim().toLowerCase();
  const filtering = !!(search || work.taskStage);
  const rows = (!item || previewing) && work.panel === 'items' ? listedTasks.filter(row =>
    (!project || (row.projectId || 'unassigned') === project) &&
    (!work.taskStage || row.stage === work.taskStage) &&
    [row.title, row.description, ...row.labels].some(value => value.toLowerCase().includes(search))
  ) : [];
  const childrenById = new Map<string, WorkItem[]>();
  for (const row of items) {
    if (!row.parentId) continue;
    const siblings = childrenById.get(row.parentId);
    if (siblings) siblings.push(row);
    else childrenById.set(row.parentId, [row]);
  }
  const itemChildren = item && childrenById.get(item.id);
  const sessionCount = rows.filter(row => row.id.startsWith('agent_')).length;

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
  const openFromList = (row: WorkItem) => {
    listOrigin.current = { id: row.id, project, top: listRef.current!.scrollTop };
    preview(row.id.startsWith('work_') ? row.id : undefined);
    openItem(row);
  };
  const listRow = (row: WorkItem) => {
    const children = childrenById.get(row.id);
    return <WorkTaskRow key={row.id} item={row} parentTitle={titles.get(row.parentId)} aria-current={previewing && row.id === item?.id || undefined}
      childProgress={children && workCompletion(children)} rules={projects.get(row.projectId)?.rules}
      notice={row.id.startsWith('agent_') ? '执行会话' : dispatchStatus(row) || workTaskWait(row, items)}
      {...taskMenuProps(row)} onClick={() => openFromList(row)} />;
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
      if (!editor.id) setCreated(saved);
    });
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
  const acceptDelivery = canReviewDelivery && <button type="button" className={styles.primaryButton}
    disabled={busy || latestDelivery.reviews?.some(check => check.verdict !== 'pass')}
    onClick={() => void perform(() => work.acceptDelivery(item, latestDelivery.resultId, changedPlan ? latestDelivery.planVersion ?? 1 : undefined))}>
    {changedPlan && `已按要求 v${changedPlan.version} 复核，`}验收{latestDelivery.deliveryVersion ? ' v' + latestDelivery.deliveryVersion : '这次交付'}
  </button>;
  if (viewingConversation) return null;
  const content = <>
    {error && !editorOpen && <p role="alert" className={styles.itemError}>{error}</p>}
    {work.panel === 'results' ? <div className={styles.resultInbox}>
      <header className={styles.collectionHeading}><h2>工作结果</h2></header>
      {!resultItems.length && <p className={styles.hint}>暂无新的完成或失败结果。</p>}
      {[...resultItems].sort((a, b) => b.at - a.at).map(result => {
        const title = workResultTitle(result, items);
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
            <Icon className={styles.resultChevron} name={expanded ? 'chat-chevron-down' : 'chat-chevron-right'} width="14" height="14" />
          </button>
          <div id={detailsId} className={styles.resultPreview} hidden={!expanded}>
            {expanded && <>
              <div className={styles.resultActions}>
                <button type="button" disabled={busy} onClick={() => openResult(result)}>查看执行记录</button>
                <button className={styles.primaryButton} type="button" disabled={busy} title="将结果填入 Being 对话，确认后发送"
                  onClick={() => void perform(() => sendResult(result, title))}>
                  <Icon name="rail-chat" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" />与 Being 一起看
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
        setEarlierResults(previous => ({ ...page, entries: [...(previous?.entries || []), ...page.entries] }));
      })}>加载更早的结果</button>}
    </div> : <>
      {(!item || previewing) && <div ref={listRef} className={styles.taskCollection}>
        {created && <div className={styles.itemReceipt} role="status"><span>已创建「{created.title}」</span>
          <button type="button" onClick={() => { openItem(created); setCreated(undefined); }}>查看任务</button>
          <IconButton label="关闭创建提示" onClick={() => setCreated(undefined)}><Icon name="chat-close" width="14" height="14" /></IconButton>
        </div>}
        {work.itemId && !item && !work.loading && <p role="alert" className={styles.itemError}>此任务不存在或属于其他 Being。</p>}
        {collectionHeader && createPortal(<>
          <span className={styles.taskListCount}>{rows.length - sessionCount} 项任务{sessionCount > 0 && ` · ${sessionCount} 个会话`}</span>
          <label className={`${styles.searchField} ${styles.collectionSearch}`}>
            <Icon name="lucide-search" width="14" height="14" strokeWidth="1.6" />
            <input ref={searchInput} type="search" aria-label="搜索任务" placeholder="搜索任务" value={query}
              onChange={event => { work.query = event.target.value; work.changed(); }} />
          </label>
          <IconButton label="筛选" className={styles.taskFilterTrigger} popoverTarget="work-task-filters" aria-haspopup="dialog">
            <Icon name="lucide-sliders-horizontal" width="15" height="15" /><span>筛选</span>
            {work.taskStage && <span className={styles.activeFilter} aria-label="已筛选状态" />}
          </IconButton>
          <div id="work-task-filters" className={`${styles.displayMenu} ${styles.taskFilterMenu}`} popover="auto" role="dialog" aria-label="任务筛选">
            <label>项目<select aria-label="筛选项目" value={project} onChange={event => work.selectProject(event.target.value)}>
              <option value="">全部项目</option>
              {[...new Set([...projects.keys(), ...listedTasks.map(row => row.projectId || 'unassigned')])].map(id =>
                <option key={id} value={id}>{projectLabel(id)}</option>)}
            </select></label>
            <label>状态<select aria-label="筛选任务状态" value={work.taskStage} onChange={event => {
              work.taskStage = event.target.value as WorkModel['taskStage'];
              work.changed();
            }}>
              <option value="">全部状态</option>
              {taskListStages.map(stage => <option key={stage} value={stage}>{workStages[stage]}</option>)}
            </select></label>
            {work.taskStage && <button type="button" onClick={() => { work.taskStage = ''; work.changed(); }}>清除状态筛选</button>}
          </div>
          <IconButton label="显示选项" className={styles.taskDisplayTrigger} popoverTarget="work-task-display" aria-haspopup="dialog">
            <Icon name="lucide-layout-grid" width="14" height="14" /><span>显示</span>
          </IconButton>
          <div id="work-task-display" className={`${styles.displayMenu} ${styles.taskDisplayMenu}`} popover="auto" role="dialog" aria-label="任务显示">
            <WorkViewSwitch value={work.taskLayout} onChange={value => work.setTaskLayout(value)} />
          </div>
        </>, collectionHeader)}
        {work.taskLayout === 'board' && (rows.length > 0 || !filtering) ? <WorkTaskBoard key={project} rows={rows} allItems={items} projects={work.projects}
          showProject={!project} stageFilter={work.taskStage || undefined} open={openFromList} menu={taskMenuProps} create={stage => work.createItem({ stage })}
          move={(row, stage) => perform(() => work.moveItems([row.id], stage))} busy={busy} />
          : rows.length ? <div className={styles.taskGroups} role="region" aria-label="任务列表">
          {!project ? Array.from(byProject, ([id, group]) => {
            const goal = work.goalForProject(id);
            const name = projectLabel(id);
            return <Collapsible.Root key={JSON.stringify([id, search, work.taskStage])} asChild defaultOpen={filtering || !work.collapsedTaskProjects.has(id)}
              onOpenChange={open => {
                if (filtering) return;
                if (open) work.collapsedTaskProjects.delete(id);
                else work.collapsedTaskProjects.add(id);
              }}>
              <section className={styles.projectTaskGroup} aria-label={name}>
                <div className={styles.projectGroupHeading}>
                  <h3><Collapsible.Trigger type="button" title={name}>
                    <Icon name="chat-chevron-right" width="14" height="14" />
                    <Icon name="lucide-folder" width="16" height="16" strokeWidth="1.5" />
                    <span className={styles.projectIdentity}><strong>{name}</strong>
                      {goal && <small title={goal.title}>{goal.title}</small>}
                    </span>
                    <small>{group.length} 项</small>
                  </Collapsible.Trigger></h3>
                  <IconButton label={`在「${name}」中新建任务`} onClick={() => work.createItem({ projectId: id === 'unassigned' ? '' : id })}>
                    <Icon name="chat-plus" width="14" height="14" />
                  </IconButton>
                  <IconButton label={'单独查看「' + name + '」的任务'} onClick={() => work.selectProject(id)}>
                    <Icon name="chat-external-link" width="13" height="13" />
                  </IconButton>
                </div>
                <Collapsible.Content asChild><ul className={styles.taskList}>{group.map(listRow)}</ul></Collapsible.Content>
              </section>
            </Collapsible.Root>;
          }) : taskListStages.map(stage => {
            const group = rows.filter(row => row.stage === stage);
            const expanded = filtering || (work.taskStageExpansion.get(stage) ??
              (group.some(row => row.id.startsWith('agent_')) || (stage !== 'done' && stage !== 'cancelled')));
            const groupId = 'work-task-group-' + stage;
            return group.length > 0 && <section key={stage} aria-label={workStages[stage]}>
              <h3><button type="button" aria-expanded={expanded} aria-controls={groupId} disabled={filtering} onClick={() => {
                work.taskStageExpansion.set(stage, !expanded);
                work.changed();
              }}>
                <WorkStageMark stage={stage} /><span>{workStages[stage]}</span><small>{group.length}</small>
                <Icon name={expanded ? 'chat-chevron-down' : 'chat-chevron-right'} width="14" height="14" strokeWidth="1.5" />
              </button></h3>
              <ul className={styles.taskList} id={groupId} hidden={!expanded}>{group.map(listRow)}</ul>
            </section>;
          })}
        </div> : (filtering ? <EmptyResults title="没有匹配的任务" description="可以调整搜索词或状态。"
          action={{ label: work.taskStage ? '清除筛选' : '清除搜索', onClick: () => { work.query = ''; work.taskStage = ''; work.changed(); searchInput.current?.focus(); } }} />
          : <EmptyResults title="暂无任务" description="可以让 Being 安排第一项工作。" />)}
      </div>}
      {item && <div className={styles.detailViewport} data-preview={previewing || undefined}>
        {previewing && <header className={styles.peekHeader}>
          <span title={itemProject?.name || item.title}><Icon name={itemProject ? 'lucide-folder' : 'rail-work'} width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" />
            {itemProject?.name || '任务详情'}</span>
          <IconButton label="展开任务详情" onClick={() => preview(undefined)}><Icon name="lucide-maximize-2" width="15" height="15" /></IconButton>
          <IconButton label="关闭任务预览" onClick={closePreview}><Icon name="chat-close" width="15" height="15" /></IconButton>
        </header>}
        <div key={item.id} id="work-item-details" className={styles.itemDetail} role="region" aria-label="任务详情">
        <header className={styles.taskSummary} role="group" aria-label="任务操作">
          <h2 className={styles.taskDetailTitle}>{item.title}</h2>
          <div className={styles.itemDetailHeader}>
            <label className={styles.itemStageControl} data-stage={item.stage}>
              <WorkStageMark stage={item.stage} />
              <select className={styles.stageSelect} aria-label="任务状态" value={item.stage} disabled={busy} onChange={event => {
                const stage = event.target.value as WorkStage;
                void perform(() => work.moveItems([item.id], stage));
              }}>{stageOptions}</select>
            </label>
            <div className={styles.itemHeaderActions}>
              <IconButton className={styles.shareStatus} label="分享状态给其他 Being" onClick={() => shareStatus(item)}>
                <Icon name="rail-mail" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" /><span>分享状态</span>
              </IconButton>
              <IconButton label="编辑任务" disabled={busy} onClick={() => {
                setError(''); work.itemEditor = { id: item.id, fields: item, original: item, expectedVersion: item.planHistory?.at(-1)?.version || 1 }; work.changed();
              }}><Icon name="chat-edit" width="16" height="16" strokeWidth="1.5" /></IconButton>
              <IconButton label="删除任务" aria-haspopup="dialog" disabled={busy} onClick={() => deleteTask(item)}>
                <Icon name="lucide-trash" width="16" height="16" />
              </IconButton>
            </div>
          </div>
          {(item.priority !== 'none' || item.dueDate || item.labels.length > 0) && <div className={styles.detailMetadata}>
            {item.priority !== 'none' && <span>{workPriorities[item.priority]}优先级</span>}
            {item.dueDate && <time dateTime={item.dueDate}>截止 {item.dueDate}</time>}
            {!!item.labels.length && <span title={item.labels.join('、')}>{item.labels.join(' · ')}</span>}
          </div>}
          <div className={styles.itemDetailActions}>
            {acceptFromHeader && acceptDelivery}
            {beingAction && <button className={canReviewDelivery ? styles.secondaryButton : styles.primaryButton} type="button" disabled={busy} aria-label={beingAction.label}
              title="加入 Being 对话草稿" onClick={() => void perform(beingAction.open)}>
              <Icon name="chat-agent" width="15" height="15" strokeWidth="1.5" />
              <span className={styles.beingActionLabel}>{beingAction.label}</span>
              <span className={styles.beingActionCompact}>{beingAction.label.replace(/^让 /, '')}</span>
            </button>}
            {showDirectStart && !assignedExecutor && availableExecutors.length > 0 &&
              <select aria-label="本次执行器" value={launchExecutor} disabled={!canStart} onChange={event => setLaunchChoice({ itemId: item.id, executor: event.target.value })}>
                {availableExecutors.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
              </select>}
            {showDirectStart && <button type="button" disabled={!canStart || !ready} onClick={() => void perform(() => start(item))}>
              <Icon name={item.runIds.length ? 'lucide-refresh-cw' : 'play-20'} width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" />
              {item.runIds.length ? '重新执行' : '开始执行'}
            </button>}
            {(item.chatSource || item.sourceSceneId) && <button type="button" className={styles.sourceAction} onClick={() => openSource(item.chatSource?.sceneId || item.sourceSceneId!, item.chatSource?.seq)}>
              {item.chatSource ? '查看原消息' : '打开来源对话'}
            </button>}
          </div>
        </header>
        {currentRun && (workActive(currentRun) || !latestDelivery || (currentRun.error && !latestSummary)) && <p className={styles.itemRunNotice} aria-label="当前执行">
          <WorkExecutorMark executor={currentRun.executor || item.executor || 'internal'} showName />
          <span>{workStatus[currentRun.status]}</span>{currentRun.error && <span>{currentRun.error}</span>}
        </p>}
        {(launchNotice || setupNotice || launchCheck?.itemId === item.id) && <div className={styles.itemRunNotice}>
          {(launchNotice || setupNotice) && <p role="status">{launchNotice || setupNotice}</p>}
          {item.reason && <button type="button" onClick={() => { work.blockerItemId = item.id; work.changed(); }}>处理阻塞</button>}
          {showDirectStart && itemProject && !itemProject.directory && <button type="button" onClick={() => attachProjectDirectory(itemProject.id)}>关联文件夹</button>}
          {['starting', 'unconfirmed'].includes(item.launches?.at(-1)?.status || '') && <button type="button" disabled={busy} onClick={() => void perform(async () => {
            const reply = await work.workRequest<{ status: string }>(`items/${item.id}/dispatch`);
            setLaunchCheck({ itemId: item.id, text: reply.status === 'started' ? '已找到原执行会话。' : reply.status === 'starting' ? '原派发正在启动。'
              : reply.status === 'failed' ? '已确认原派发未启动，可以重试。' : '暂未查到原执行会话。' });
            await work.refresh();
          })}>查询原派发</button>}
          {launchCheck?.itemId === item.id && <p role="status">{launchCheck.text}</p>}
        </div>}
        <div className={styles.itemDetailLayout}>
          {item.questions?.map(question => <WorkQuestionCard key={question.id} question={question} closed={item.stage === 'done' || item.stage === 'cancelled'} submit={async (action, answer) => {
            await work.workRequest(`items/${item.id}/questions`, 'POST', { id: question.id, action, answer });
            await work.refresh();
          }} />)}
          {directory && <div className={styles.itemWorkspace}>
            <Icon name="lucide-folder" width="15" height="15" />
            <span title={directory}>{directory}</span>
            {item.workspace?.branch && <code>{item.workspace.branch}</code>}
            <IconButton label="复制工作目录" onClick={() => copyDirectory(directory)}><Icon name="chat-copy" width="14" height="14" /></IconButton>
          </div>}
          {!!item.runGroups?.length && <WorkGroupRuns key={item.id} work={work} item={item} />}
          {(latestDelivery || workflow) && <section className={styles.itemPlan} aria-label="交付与验收">
            <header><h3 className={styles.detailSectionTitle}>交付与验收</h3>{item.acceptedDeliveryVersion && <span className={styles.deliveryAccepted}><Icon name="chat-check" width="13" height="13" strokeWidth="1.7" />{item.stage === 'done' ? '已验收' : '上次验收'} v{item.acceptedDeliveryVersion}</span>}</header>
            {(workflow?.reviewError || workflow?.callback?.error || item.handoff?.callback?.error) && <p role="alert" className={styles.itemError}>{[workflow?.reviewError, workflow?.callback?.error, item.handoff?.callback?.error].filter(Boolean).join(' · ')}</p>}
            {latestDelivery && <div className={styles.latestDelivery}>
              <WorkDeliveryRow lead={resultLead} run={latestDelivery} review={latestDelivery.taskId === workflow?.reviewTaskId}>
                {latestSummary && latestSummary !== resultLead && <details className={`${styles.deliverySummary} ${detailStyles.fullResult}`} key={latestResult.id}>
                  <summary className={styles.detailDisclosure}>
                    <Icon name="chat-file" width="14" height="14" strokeWidth="1.5" />
                    <span>完整结果</span><Icon name="chat-chevron-right" width="14" height="14" />
                  </summary>
                  <LocalFileAction.Provider value={undefined}>
                    <ChatMessageMarkdown content={latestSummary} className={styles.resultBody} onPlace={onPlace} />
                  </LocalFileAction.Provider>
                </details>}
              </WorkDeliveryRow>
              {changedPlan && <section aria-label="当前验收要求">
                <h4>本次交付按要求 v{latestDelivery.planVersion ?? 1} 执行，请按当前要求 v{changedPlan.version} 复核</h4>
                <strong>{changedPlan.title}</strong>
                {changedPlan.description && <WorkDescription text={changedPlan.description} label="查看完整任务说明" />}
                <WorkPlanContent plan={changedPlan} />
              </section>}
              <WorkDeliveryChecks key={latestDelivery.resultId} item={item} run={latestDelivery} work={work} editable={item.stage === 'review'}
                draftRework={deliveryThread?.tasks.at(-1)?.status === 'done' ? message => draftRework(deliveryThread.id, message) : undefined}>
                {!acceptFromHeader && acceptDelivery}
              </WorkDeliveryChecks>
            </div>}
            {workflow && checkpoints && <details className={styles.executionHistory} key={workflow.workerTaskId}>
              <summary className={styles.detailDisclosure}>
                <Icon name="settings-models" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" />
                <span>执行检查点</span><Icon name="chat-chevron-right" width="14" height="14" />
              </summary>
              <ol className={styles.runCheckpoints} role="list" aria-label="执行检查点">
                {checkpoints.map(({ id, label, executor, status, canOpen, resultId }, index) => <li key={label}
                  aria-current={!showCallback && (workerStatus === 'done' ? index === 1 : index === 0) ? 'step' : undefined}>
                  <WorkStageMark stage={index === 1 && workerFailed ? 'cancelled' : index === 1 && workflow.reviewError ? 'blocked' : status ? workSessionStages[status] : 'todo'} />
                  <div><strong>{label}</strong><small>{executor && <WorkExecutorMark executor={executor} showName />}</small></div>
                  <span>{index === 1 && workerFailed ? '已跳过' : index === 1 && workflow.reviewError ? '派发失败' : status || id ? workStatus[status ?? 'unknown'] : '等待派发'}</span>
                  {canOpen && id && <IconButton label={`查看${label}记录`} onClick={() => work.select(id, resultId)}>
                    <Icon name="chat-chevron-right" width="14" height="14" strokeWidth="1.5" />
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
              </ol>
            </details>}
            {!!previousExecutions.length && <details className={styles.executionHistory} key={item.id}>
              <summary className={styles.detailDisclosure}>
                <Icon name="chat-clock" width="14" height="14" strokeWidth="1.5" />
                <span>其他执行记录 <small>{previousExecutions.length}</small></span>
                <Icon name="chat-chevron-right" width="14" height="14" strokeWidth="1.5" />
              </summary>
              <ol className={styles.deliveryHistory}>{previousExecutions.map(run => <li key={run.resultId}>
                <WorkDeliveryRow run={run} review={run.taskId === workflow?.reviewTaskId}
                  open={threads.some(thread => thread.id === run.taskId || thread.tasks.some(task => task.id === run.taskId))
                    ? () => work.select(run.taskId, run.resultId) : undefined} />
                <WorkDeliveryChecks item={item} run={run} work={work} editable={false} />
              </li>)}</ol>
            </details>}
          </section>}
          {item.description && <p className={styles.itemDescription}>{item.description}</p>}
          <section className={styles.subtaskSection} aria-label="子任务">
            <header><h3>子任务 {itemChildren && <small>{workCompletion(itemChildren).label}</small>}</h3>
              <IconButton label="添加子任务" onClick={() => work.createItem({ projectId: item.projectId, executor: item.executor, parentId: item.id })}>
                <Icon name="chat-plus" width="15" height="15" />
              </IconButton>
            </header>
            {itemChildren && <ul className={styles.taskList}>{itemChildren.map(child =>
              <WorkTaskRow key={child.id} item={child} rules={itemProject?.rules} {...taskMenuProps(child)} onClick={() => openItem(child)} />
            )}</ul>}
          </section>
          <div className={styles.detailTools}>
            {(showRequirements || (item.planHistory?.length || 0) > 1 || !!splits?.length) && <Collapsible.Root asChild>
              <section className={styles.itemPlan} aria-label="任务总览">
                <h3 className={styles.planHeading}><Collapsible.Trigger type="button">
                  任务总览<small>要求 v{item.planHistory?.at(-1)?.version || 1}</small><Icon name="chat-chevron-right" width="14" height="14" />
                </Collapsible.Trigger></h3>
                <Collapsible.Content>
                  {showRequirements && <WorkPlanContent plan={item} />}
                  {splits?.map(record => <WorkSplit key={record.id} record={record} open={id => id.startsWith('goal_') ? work.openGoals(id) : work.select(id)} />)}
                  {(item.planHistory?.length || 0) > 1 && <details className={styles.planHistory}>
                    <summary>要求版本记录</summary>
                    {item.planHistory!.slice().reverse().map(version => <details key={version.version}>
                      <summary>v{version.version} · {version.source === 'being' ? 'Being' : '用户'} · {date(version.at)}</summary>
                      {version.title !== item.title && <strong>{version.title}</strong>}
                      {version.description && version.description !== item.description && <p className={styles.itemDescription}>{version.description}</p>}
                      <WorkPlanContent plan={version} />
                    </details>)}
                  </details>}
                </Collapsible.Content>
              </section>
            </Collapsible.Root>}
            <Collapsible.Root asChild><section className={styles.itemPlan} aria-label="执行编排">
              <h3 className={styles.planHeading}><Collapsible.Trigger type="button">
                执行编排<Icon className={detailStyles.trailingChevron} name="chat-chevron-right" width="14" height="14" />
              </Collapsible.Trigger></h3>
              <Collapsible.Content>
                <dl className={styles.routeFacts}>
                  <div>
                    <dt>{showDirectStart ? '本次执行' : currentRun ? '最近运行' : '执行'}</dt>
                    <dd>{executor ? <WorkExecutorMark executor={executor} showName /> : '由 Being 选择'}
                      {!showDirectStart && currentRun && <small>{workStatus[currentRun.status]}</small>}
                    </dd>
                  </div>
                  {item.isolated && <div>
                    <dt>工作树</dt>
                    <dd><span className={styles.branchName} title={item.workspace?.directory}>{item.workspace?.branch || '首次执行时创建'}</span></dd>
                    {item.workspace && <dd className={styles.routeAction}><button type="button" onClick={() => copyDirectory(item.workspace!.directory)}>复制目录</button></dd>}
                  </div>}
                  <div>
                    <dt>审核</dt>
                    <dd>{reviewer ? <WorkExecutorMark executor={reviewer} showName /> : '人工验收'}
                      {reviewer === 'being' && item.stage === 'review' && <small>{item.handoff?.callback?.delivered && item.handoff.callback.resultId === latestDelivery?.resultId
                        ? '已送审' : item.handoff?.callback?.error || '等待送审'}</small>}
                    </dd>
                    <dd className={styles.routeAction}><button type="button" onClick={e => editRule(e.currentTarget, 'handoff')}>设置审核</button></dd>
                  </div>
                  {wakeup && <div>
                    <dt>触发条件</dt>
                    <dd>{dependency
                      ? <button className={styles.dependencyLink} type="button" onClick={() => openItem(dependency)}>{dependency.title} · {workStages[dependency.stage]}</button>
                      : wakeup.kind === 'at' ? date(wakeup.at) : wakeup.kind === 'children_done' ? '全部子任务完成' : '前置任务已移除'}
                      <small>{workRuleStatus[wakeup.status]}</small>
                    </dd>
                    {wakeup.status === 'paused' && <dd className={styles.routeAction}><button type="button" onClick={e => editRule(e.currentTarget, 'wakeup')}>设置自动接续</button></dd>}
                  </div>}
                </dl>
                <div className={styles.planActions} role="group" aria-label="编排操作">
                  <button type="button" onClick={() => plan(item)}><Icon name="chat-agent" width="14" height="14" strokeWidth="1.5" />让 Being 编排</button>
                  {itemProject && <button type="button" onClick={openCanvas}><Icon name="composer-subagent" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" />编排画布</button>}
                </div>
              </Collapsible.Content>
            </section></Collapsible.Root>
            {!!runs?.length && <details className={styles.executionHistory} key={item.id + ':runs'}>
              <summary className={styles.detailDisclosure}>
                <Icon name="chat-clock" width="14" height="14" strokeWidth="1.5" />
                <span>执行记录 <small>{runs.length}</small></span>
                <Icon name="chat-chevron-right" width="14" height="14" />
              </summary>
              {runs.map(({ id, task }) => <div className={styles.resultRow} key={id}>
                <button type="button" disabled={!task} aria-current={work.selected?.id === id ? 'true' : undefined} onClick={() => work.select(id)}>
                  {task ? <span className={styles.executorTitle}><WorkExecutorMark executor={task.executor || 'internal'} showName /> 查看运行</span> : '等待同步'}
                </button>
                {task && <span>{workStatus[task.status]} · {date(task.createdAt)}</span>}
              </div>)}
            </details>}
            <WorkFileHistory key={item.id} work={work} item={item} directory={item.workspace?.directory || itemProject?.directory} />
            <details className={styles.addArtifact} key={item.id + ':artifacts'}>
              <summary className={styles.detailDisclosure}>
                <Icon name="chat-file" width="14" height="14" /><span>补充产物{item.artifacts.length > 0 && <small>{item.artifacts.length}</small>}</span><Icon name="chat-chevron-right" width="14" height="14" />
              </summary>
              {item.artifacts.map(url => <div className={styles.resultRow} key={url}>{url.startsWith('https://')
                ? <button className={styles.inlineMark} type="button" onClick={() => openArtifact(url)}>
                  <Icon name="chat-external-link" width="14" height="14" strokeWidth="1.5" />{url}
                </button>
                : <WorkArtifactFile file={{ path: url, name: url.split(/[\\/]/).at(-1) || url }} />}</div>)}
              <form className={styles.inlineItemForm} onSubmit={event => add(event, 'artifacts')}>
                <input aria-label="产物链接或路径" placeholder="链接或项目内文件路径" value={link} onChange={event => setLink(event.target.value)} required />
                <button type="submit" disabled={busy}>添加产物</button>
              </form>
            </details>
            <details className={styles.itemPlan} key={item.id + ':activity'}>
              <summary className={styles.detailDisclosure}>
                <Icon name="chat-clock" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" />
                <span>任务动态</span><Icon name="chat-chevron-right" width="14" height="14" />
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
                <span>任务设置</span><Icon name="chat-chevron-right" width="14" height="14" />
              </summary>
              <section>
                {(item.modelSelection || item.priority !== 'none' || item.dueDate || item.labels.length > 0) && <dl className={styles.itemFacts}>
                  {item.modelSelection && <div><dt>模型</dt><dd>{item.modelSelection.model}</dd></div>}
                  {item.priority !== 'none' && <div><dt>优先级</dt><dd>{workPriorities[item.priority]}</dd></div>}
                  {item.dueDate && <div><dt>截止日期</dt><dd>{item.dueDate}</dd></div>}
                  {item.labels.length > 0 && <div><dt>标签</dt><dd>{item.labels.join(' · ')}</dd></div>}
                </dl>}
              </section>
              <details className={styles.itemAutomation} key={item.id + ':automation'}>
                <summary className={styles.detailDisclosure}>
                  <Icon name="lucide-zap" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" />
                  <span>自动化</span><Icon name="chat-chevron-right" width="14" height="14" />
                </summary>
                <WorkAutomation key={item.id + ':handoff'} item={item} work={work} sceneId={sceneId} kind="handoff" />
                <WorkAutomation key={item.id + ':wakeup'} item={item} work={work} sceneId={sceneId} kind="wakeup" />
              </details>
            </details>
          </div>
        </div>
        </div>
      </div>}
      <Dialog open={editorOpen} busy={busy} onClose={closeEditor} data-ui-dialog-motion="none"
        aria-labelledby="work-item-editor-title" className={styles.itemDialog}>
        {editing && <form className={`dialog-form ${styles.itemEditor}`} onSubmit={save} data-create={creatingItem || undefined}>
          <header className="dialog-heading">
            <h2 id="work-item-editor-title">{creatingItem ? '新建任务' : '编辑任务'}</h2>
            {creatingItem && <IconButton label="取消" disabled={busy} onClick={() => {
              work.storeItemDraft(editor.draftKey!);
              closeEditor();
            }}>
              <Icon name="chat-close" width="16" height="16" />
            </IconButton>}
          </header>
          <div className={`dialog-body ${styles.itemEditorBody}`} role="region" aria-label="任务字段" inert={busy} tabIndex={creatingItem ? -1 : 0}>
            <label className={styles.taskTitle}><span className={creatingItem ? styles.srOnly : undefined}>标题</span><input ref={titleInput} required maxLength={200} placeholder={creatingItem ? '任务标题' : undefined}
              value={editing.title} onChange={event => update({ title: event.target.value })}
              onKeyDown={event => {
                if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
              }} /></label>
            <label className={styles.taskDescription}><span className={creatingItem ? styles.srOnly : undefined}>描述</span><textarea aria-label="描述" rows={creatingItem ? 1 : 3}
              placeholder={creatingItem ? '添加说明…' : undefined}
              value={editing.description} onChange={event => update({ description: event.target.value })} /></label>
            {editingGoal && <p className={styles.editorGoal}>所属目标 · {editingGoal.title}</p>}
            {creatingItem && editing.parentId && <p className={styles.editorGoal}>父任务 · {titles.get(editing.parentId)}</p>}
            <div className={creatingItem ? styles.taskChips : styles.itemFields} role="group" aria-label="常用属性">
              <label title="状态"><span>状态</span>{creatingItem && <WorkStageMark stage={editing.stage} />}
                <select className={styles.stageSelect} aria-label="状态" value={editing.stage} onChange={event => update({ stage: event.target.value as WorkStage })}>
                  {stageOptions}</select></label>
              <label title="优先级"><span>优先级</span>
                <select aria-label="优先级" value={editing.priority} onChange={event => update({ priority: event.target.value as WorkItemFields['priority'] })}>
                  {priorities.map(priority => <option key={priority} value={priority}>{creatingItem
                    ? priority === 'none' ? '优先级' : `${workPriorities[priority]}优先级` : workPriorities[priority]}</option>)}</select></label>
              <label title={projects.get(editing.projectId)?.name || '项目'}><span>项目</span>
                {creatingItem && <Icon name="lucide-folder" width="14" height="14" strokeWidth="1.6" />}
                <select aria-label="项目" value={editing.projectId} disabled={workspaceLocked || !!editing.parentId}
                  onChange={event => update({ projectId: event.target.value })}>
                  <option value="">未分配项目</option>{work.projects.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></label>
              <label title="执行器"><span>执行器</span>{creatingItem && <WorkExecutorMark executor={editing.executor || defaultExecutor || ''} />}
                <select aria-label="执行器" value={editing.executor && !editingAgent ? '__unavailable' : editing.executor}
                  onChange={event => update({ executor: event.target.value, modelSelection: null })}>
                  {editing.executor && !editingAgent && <option value="__unavailable" disabled hidden>当前执行器不可用</option>}
                  <option value="">{defaultExecutor
                    ? `${work.executorChoices.find(agent => agent.id === defaultExecutor)?.name || defaultExecutor}（项目默认）` : '未分配执行器'}</option>
                  {work.executorChoices.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</select></label>
              {editingAgent?.capabilities?.models && <label title="模型"><span>模型</span>
                <WorkModelPicker key={editing.executor} endpoint={work.endpoint} executor={editing.executor} value={editing.modelSelection}
                  disabled={busy} onChange={modelSelection => update({ modelSelection })} />
              </label>}
            </div>
            <ExtraFields className={styles.taskExtraFields}>
              {creatingItem && <summary>更多属性<Icon name="chat-chevron-down" width="14" height="14" /></summary>}
              <div className={styles.itemFields}>
                <label>工作区<select aria-label="工作区" value={editing.isolated ? 'isolated' : 'shared'} disabled={workspaceLocked}
                  onChange={event => update({ isolated: event.target.value === 'isolated' })}>
                  <option value="shared">共享项目目录</option><option value="isolated">独立 Git 工作树</option></select>
                  {editing.isolated && <small>从项目当前提交开始，执行和审核共用此分支。</small>}</label>
                <label>截止日期<input type="date" value={editing.dueDate} onChange={event => update({ dueDate: event.target.value })} /></label>
                <label>父任务<select aria-label="父任务" value={editing.parentId} onChange={event => update({ parentId: event.target.value })}>
                  <option value="">无</option>{items.filter(row => row.id !== editor?.id && row.projectId === editing.projectId).map(row => <option key={row.id} value={row.id}>{row.title}</option>)}</select></label>
              </div>
              <label>规格<textarea aria-label="规格" rows={3} value={editing.specification || ''} onChange={event => update({ specification: event.target.value })} /></label>
              <label>验收标准<textarea aria-label="验收标准" rows={3} placeholder="每行一项" value={editing.acceptanceCriteria?.join('\n') || ''}
                onChange={event => update({ acceptanceCriteria: event.target.value.split('\n') })} /></label>
              <label>标签（逗号分隔）<input value={editing.labels.join(',')} onChange={event => update({ labels: event.target.value.split(/[,，]/) })} /></label>
            </ExtraFields>
          </div>
          <footer className="dialog-footer">
            {error && <p role="alert" className={styles.itemError}>{error}</p>}
            <div className={styles.itemActions}>
              {creatingItem
                ? <button type="button" className={styles.keepTaskDraft} disabled={busy}
                    title="保存在本机，下次可从同一入口继续填写" onClick={() => { setError(''); work.keepItemDraft(); }}>暂存草稿</button>
                : <button type="button" className={styles.secondaryButton} onClick={closeEditor} disabled={busy}>取消</button>}
              <button type="submit" className={styles.primaryButton} disabled={busy || !editing.title.trim()}>
                {busy ? '正在保存…' : creatingItem ? '创建任务' : '保存修改'}
                {creatingItem && <kbd aria-hidden="true">↵</kbd>}
              </button>
            </div>
          </footer>
        </form>}
      </Dialog>
    </>}
  </>;
  return <section ref={panelRef} className={styles.itemsPanel} data-collection={work.panel === 'items' && (!work.itemId || previewing) || undefined}
    data-peek={previewing || undefined} data-layout={work.panel === 'items' && (!work.itemId || previewing) ? work.taskLayout : undefined}
    aria-label={work.panel === 'results' ? '工作结果' : '工作任务'} aria-busy={busy}>{content}</section>;
}
