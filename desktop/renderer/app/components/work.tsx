import { EmptyResults } from '../../shared/components/empty-results';
import { dispatchShortcuts, isContextMenuShortcut, shortcutAria, shortcutKeys, shortcuts, useKeyboard, useShortcutBindings } from '../../shared/shortcuts';
import { thingsCopy } from '../../shared/lib/things-copy';
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { WorkActionMenu, WorkToolbarMenu, type WorkMenuAction, type WorkMenuGroup } from './work-action-menu';
import { workPhaseIcon } from './work-stage-mark';
import type { BoardMoveMenu } from './work-task-list';
import { priorityIcons, taskStateLabels } from './work-task-properties';
import type { AppModel } from '../models/app';
import type { SceneTask, SubagentStep } from '../../../shared/types';
import { workActionStage, workLifecycle, workStages, workPriorities, type WorkAssignee, type WorkGoal, type WorkItem, type WorkResult, type WorkStage } from '../../../shared/work';
import { workImageAccept } from '../../../shared/work-attachments';
import { workTaskList, workActive, workStatus, workTurnRequest } from '../models/work';
import { useModel } from '../../shared/hooks/use-model';
import { Icon } from '../../shared/icons/icon';
import { IconButton } from '../../shared/components/icon-button';
import { WorkBlockerDialog } from './work-blocker-dialog';
import { WorkDelegations } from '../../shared/components/work-delegation';
import { Dialog } from '../../shared/components/dialog';
import { cleanContent } from '../../shared/lib/clean-content';
import { ChatMessageMarkdown } from '../../shared/components/markdown';
import { isWorkProjectId, workDraftLink, type PlaceTarget } from '../../shared/lib/navigation';
import { LocalFileDirectory } from '../../shared/components/local-file-link';
import { RichComposer, type ComposerHandle } from '../../shared/components/rich-composer';
import { WorkspaceDrawer } from '../../shared/components/workspace-drawer';
import { PanelResizeHandle, usePanelWidth } from '../../shared/components/panel-resize';
import { ChatActivity } from '../../chat/components/messages';
import type { ActivityEntry, Run } from '../../chat/models/chat';
import StatusMark from '../../shared/components/react-bits/status-mark/StatusMark';
import { WorkImports } from './work-imports';
import { WorkItemEditor } from './work-item-editor';
import { WorkItemsPanel } from './work-items';
import { WorkFocusPanel } from './work-focus';
import { WorkNewTask } from './work-new-task';
import { WorkGoalsPanel } from './work-goals';
import { WorkProjectsPanel } from './work-projects';
import { WorkCreationReceipt } from './work-record-fields';
import { WorkStatusShareDialog } from './work-status-share';
import { WorkProjectTree } from './work-project-tree';
import { WorkExecutorMark } from './work-executor-mark';
import { WorkOrchestration } from './work-automation';
import { WorkModelPicker } from './work-model-picker';
import { WorkAttachmentTile } from './work-attachment';
import { WorkArtifactsPanel } from './work-artifacts';
import sidebar from './plan-source/sidebar.module.scss';
import { SourceNewTask } from './plan-source/exported-controls';
import styles from './work.module.scss';

const filters = [['all', '全部会话'], ['active', '执行与排队'], ['attention', '需关注'], ['done', '已完成']] as const;
const beingTaskActions = {
  backlog: { label: '让 Being 梳理任务', draft: (task: string) => `帮我理一理 ${task} 要做什么，做到什么样就算好。` },
  todo: { label: '让 Being 安排执行', draft: (task: string) => `开始做 ${task} 吧。` },
  in_progress: { label: '让 Being 查看进度', draft: (task: string) => `帮我看看 ${task} 现在做到哪了。` },
  review: { label: '让 Being 评估结果', draft: (task: string) => `帮我看看 ${task} 做好的结果，符合之前说的要求吗？` },
  blocked: { label: '让 Being 排查阻塞', draft: (task: string) => `帮我看看 ${task} 卡在哪儿了，接下来怎么办？` },
  done: { label: '让 Being 总结交付', draft: (task: string) => `帮我看看 ${task} 最后做成了什么。` },
  cancelled: { label: '让 Being 回顾取消', draft: (task: string) => `说说 ${task} 取消前做了哪些事。` },
} satisfies Record<WorkStage, { label: string; draft: (task: string) => string }>;
function StatusIcon({ status }: { status: SceneTask['status'] }) {
  return <svg className={styles.statusIcon} data-status={status} width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    <circle cx="8" cy="8" r="5.7" />
    {status === 'done' && <path d="m5 8 2 2 4-4" />}
    {status === 'queued' && <path d="M8 4.5V8l2 1.5" />}
    {status === 'running' && <path d="M8 3a5 5 0 0 1 0 10Z" fill="currentColor" stroke="none" />}
    {(status === 'cancelled' || status === 'interrupted') && <path d="M5.5 8h5" />}
    {['failed', 'timeout', 'budget_exhausted'].includes(status) && <path d="M8 4.7v4M8 10.7v.6" />}
  </svg>;
}


const WorkTurn = memo(function WorkTurn({ task, steps, request, detail, endpoint, onPlace }: { task: SceneTask; steps: SubagentStep[]; request?: string; detail: boolean; endpoint: string; onPlace: (target: PlaceTarget) => void }) {
  const outcomes = new Map(steps.filter(step => step.kind === 'tool-result').map(step => [step.callId, step]));
  const lastToolIndex = steps.map(step => step.kind).lastIndexOf('tool');
  const codex = task.executor === 'codex';
  const firstUserIndex = codex ? steps.findIndex(step => step.kind === 'started') : -1;
  const active = workActive(task);
  const statusUnknown = task.status === 'unknown';
  const scopeStart = task.workBinding && request === task.brief ? request?.indexOf('\n\n本次办理范围：') ?? -1 : -1;
  const delegatedRequest = scopeStart > 0 && request ? { title: request.slice(0, scopeStart), scope: request.slice(scopeStart).trim() } : undefined;
  const renderLocalImage = useCallback((reference: string, alt: string) => {
    const path = task.workdir && !/^(?:[\\/]|[a-z]:[\\/]|~\/)/i.test(reference) ? `${task.workdir.replace(/[\\/]$/, '')}/${reference}` : reference;
    return <WorkAttachmentTile source={{ type: 'localImage', path, name: alt || reference.split(/[\\/]/).pop()! }} endpoint={endpoint} inline />;
  }, [task.workdir, endpoint]);
  const userMessage = (text?: string, attachments: NonNullable<SubagentStep['attachments']> = [], key?: string | number) => (
    Boolean(text || attachments.length) && <div key={key} className={styles.userMessage} aria-label="你的消息">
      {attachments.length > 0 && <div className={styles.historyAttachments} role="group" aria-label="消息附件">
        {attachments.map((source, index) => <WorkAttachmentTile key={index} source={source} endpoint={endpoint} executor={task.executor} sessionId={task.nativeId} />)}
      </div>}
      {text && <ChatMessageMarkdown sent content={text} className={styles.bubble} onPlace={onPlace} />}
    </div>
  );
  const isProgressText = (step: SubagentStep, index: number) => !codex && step.kind === 'message' && (active || index < lastToolIndex);
  let lastTrace = -1;
  let pendingTool: ActivityEntry | undefined;
  const trace = steps.map((step, index): ActivityEntry | undefined => {
    if (step.kind === 'thinking' || isProgressText(step, index)) {
      const text = cleanContent(step.output || '');
      if (!text) return undefined;
      lastTrace = index;
      return { type: 'think', id: step.itemId, text };
    }
    if (step.kind !== 'tool') return undefined;
    const outcome = outcomes.get(step.callId);
    const entry = { type: 'tool', toolCallId: step.callId, name: step.name, arg: step.input?.split('\n')[0], inputDetail: step.input, resultDetail: outcome?.output, done: !!outcome, error: outcome?.failed };
    lastTrace = index;
    if (codex && task.status === 'running' && !outcome) pendingTool = entry;
    return entry;
  });
  const status: Run['status'] = statusUnknown ? 'waiting' : pendingTool ? 'working' : task.status === 'running' ? 'thinking' : task.status === 'queued' ? 'queued'
    : task.status === 'done' ? 'done' : task.status === 'cancelled' || task.status === 'interrupted' ? 'stopped' : 'error';
  const activity = (entries: ActivityEntry[], key: string | number, settledBlock = false, showDuration = true) => <ChatActivity key={`activity-${key}`} showDuration={showDuration} run={{
    kind: 'run', id: task.id, start: task.createdAt, end: settledBlock || (!active && !statusUnknown) ? task.endedAt || steps.at(-1)?.at || task.createdAt : undefined,
    label: workStatus[task.status],
    hint: '', arg: '', waitingForReply: !settledBlock && statusUnknown, status: settledBlock ? 'done' : status, entries,
  }} />;
  const messages: ReactNode[] = [];
  if (codex) {
    // The native item order can contain commentary and further user messages within one turn.
    // Keep each process block at its position, and only use live status for the trailing block.
    let entries: ActivityEntry[] = [];
    let precedingMessage: string | number = 'start';
    let lastMessage: SubagentStep | undefined;
    for (const [index, step] of steps.entries()) {
      if (index === firstUserIndex) continue;
      const entry = trace[index];
      if (entry) { entries.push(entry); continue; }
      const reply = step.kind === 'message' ? cleanContent(step.output || '') : '';
      if (!reply && step.kind !== 'started') continue;
      if (entries.length) {
        messages.push(activity(entries, precedingMessage, true, task.status === 'done' && index > lastTrace));
        entries = [];
      }
      lastMessage = step;
      precedingMessage = step.itemId ?? index;
      messages.push(step.kind === 'started' ? userMessage(step.input, step.attachments, precedingMessage)
        : <div key={precedingMessage} className={styles.assistantMessage} aria-label="执行器的回复"><ChatMessageMarkdown content={reply} className={styles.bubble} onPlace={onPlace} renderLocalImage={renderLocalImage} /></div>);
    }
    if (entries.length || ((active || statusUnknown) && lastMessage?.phase !== 'final_answer') || (!active && !statusUnknown && (task.status !== 'done' || lastTrace < 0))) {
      messages.push(activity(entries, precedingMessage));
    }
  } else {
    messages.push(activity(trace.filter(entry => entry !== undefined), 0));
    steps.forEach((step, index) => {
      if (step.kind !== 'message' || isProgressText(step, index)) return;
      const reply = cleanContent(step.output || '');
      if (reply) messages.push(<ChatMessageMarkdown key={index} content={reply} className={styles.bubble} onPlace={onPlace} renderLocalImage={renderLocalImage} />);
    });
  }
  const notice = <>
    {task.error && <p className={styles.error} role="alert">{task.error}</p>}
    {detail && !active && !statusUnknown && !steps.some(step => step.kind === 'message') && <p className={styles.hint}>本轮没有回复，可以继续发送消息。</p>}
  </>;
  return <LocalFileDirectory.Provider value={task.workdir}>
    <article className={styles.turn} aria-label="对话轮次" data-turn-id={task.id} tabIndex={-1}>
      {delegatedRequest && <div className="work-turn-brief">
        <strong>{delegatedRequest.title}</strong>
        <details><summary className="work-receipt-line">执行说明</summary><p>{delegatedRequest.scope}</p></details>
      </div>}
      {userMessage(delegatedRequest ? undefined : request, codex ? steps[firstUserIndex]?.attachments : steps.flatMap(step => step.attachments || []))}
      {codex ? <div className={styles.codexHistory}>{messages}{notice}</div>
        : <div className={styles.assistantMessage} aria-label="执行器的回复">{messages}{notice}</div>}
    </article>
  </LocalFileDirectory.Provider>;
}, (previous, next) => previous.steps === next.steps && previous.request === next.request && previous.detail === next.detail && previous.endpoint === next.endpoint && previous.onPlace === next.onPlace && JSON.stringify(previous.task) === JSON.stringify(next.task));

export function Work({ app }: { app: AppModel }) {
  const workSendKeys = shortcutKeys('sendWork', useShortcutBindings());
  useKeyboard(event => {
    const input = event.target;
    if (!(input instanceof HTMLElement) || !input.matches('#work-message:is(textarea:not(:disabled), [contenteditable="true"])') ||
        document.querySelector('dialog[open]')) return;
    dispatchShortcuts(event, { sendWork: () => { input.closest('form')?.requestSubmit(); } });
  });
  const work = useModel(app.work);
  useModel(app.town);
  const openPlace = useCallback(({ view, id }: PlaceTarget) => {
    if (view === 'work') app.openWork(id);
    else app.navigate(view, id);
  }, [app]);
  const rootRef = useRef<HTMLDivElement>(null);
  const splitPopover = useRef<{ elements: HTMLElement[]; focus?: HTMLElement } | undefined>(undefined);
  const sidebarRef = useRef<HTMLElement>(null);
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const defaultSidebarWidth = 248;
  const [preferredSidebarWidth, resizeSidebar] = usePanelWidth('work-navigation', 0);
  const sidebarWidth = preferredSidebarWidth || defaultSidebarWidth;
  const searchOnOpen = useRef(false);
  const [jumpOpen, setJumpOpen] = useState(false);
  const jumpButton = useRef<HTMLButtonElement>(null);
  const sidebarSearch = useRef<HTMLInputElement>(null);
  const [workWidth, setWorkWidth] = useState(Infinity);
  const [sidebarOverlay, setSidebarOverlay] = useState(false);
  const [detailsItemId, setDetailsItemId] = useState('');
  const [wideProperties, setWideProperties] = useState(true);
  const [narrowProperties, setNarrowProperties] = useState(false);
  const [sharing, setSharing] = useState<{ itemId: string; endpoint: string }>();
  const [orchestration, setOrchestration] = useState<{ projectId: string; endpoint: string; targetId?: string }>();
  const sharingItem = sharing?.endpoint === work.endpoint ? work.snapshot?.items?.find(item => item.id === sharing.itemId) : undefined;
  const allThreads = work.threads;
  const listedTasks = useMemo(() => workTaskList(work.snapshot, allThreads), [work.snapshot, allThreads]);
  const selected = work.selected;
  const selectedItem = work.item;
  const selectedProjectId = selectedItem ? selectedItem.projectId || 'unassigned' : selected ? selected.tasks[0].projectId || 'unassigned' : '';
  const managing = work.panel !== 'sessions' && !work.importing;
  const goalView = work.panel === 'goals' && !work.importing;
  const projectsView = work.panel === 'projects' && !work.importing;
  const artifactsView = work.panel === 'artifacts';
  const goalContext = goalView ? work.goal : work.panel === 'results' || artifactsView || work.importing ? undefined
    : work.goalForProject(work.creating ? work.newProjectId : selectedProjectId || work.projectId);
  const hasStructuredPlan = !!(goalContext || selectedItem?.goal || selectedItem?.specification || selectedItem?.acceptanceCriteria?.length);
  const managedChat = managing && !!selectedItem && !!selected;
  const showTaskDetails = detailsItemId === selectedItem?.id;
  const showProperties = workWidth > 1050 ? wideProperties : narrowProperties;
  const setShowProperties = workWidth > 1050 ? setWideProperties : setNarrowProperties;
  const sidebarReserve = managedChat && showTaskDetails ? 680
    : selected && work.panel === 'sessions' && !work.importing && showProperties ? 600 : 320;
  const compact = workWidth < 760 || workWidth - sidebarWidth < sidebarReserve;
  const sidebarOpen = compact ? sidebarOverlay : !work.sidebarCollapsed;
  useLayoutEffect(() => {
    const root = rootRef.current!;
    setWorkWidth(root.clientWidth);
    const observer = new ResizeObserver(([entry]) => setWorkWidth(entry.contentRect.width));
    observer.observe(root);
    return () => observer.disconnect();
  }, []);
  const sidebarReturn = useRef<'toggle' | 'heading' | null>(null);
  useLayoutEffect(() => {
    if (!sidebarOverlay) {
      if (sidebarReturn.current) {
        (sidebarReturn.current === 'toggle' ? sidebarToggle : headingRef).current?.focus({ preventScroll: true });
        sidebarReturn.current = null;
      }
      return;
    }
    if (!compact) { setSidebarOverlay(false); return; }
    const frame = requestAnimationFrame(() => {
      if (searchOnOpen.current) {
        sidebarSearch.current?.focus();
        sidebarSearch.current?.select();
        searchOnOpen.current = false;
      } else sidebarRef.current?.querySelector('button')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [compact, sidebarOverlay]);
  const dismissSidebar = () => {
    sidebarReturn.current = 'toggle';
    setSidebarOverlay(false);
  };
  const navigateSidebar = (action: () => void) => {
    setJumpOpen(false);
    setProjectQuery('');
    action();
    if (compact && sidebarOverlay) {
      sidebarReturn.current = 'heading';
      setSidebarOverlay(false);
    }
  };
  const endpoint = app.snapshot?.settings.endpoint || '';
  const [projectQuery, setProjectQuery] = useState('');
  const searchingProjects = jumpOpen && Boolean(projectQuery.trim());
  useEffect(() => { setProjectQuery(''); }, [endpoint]);
  const [contextMenu, setContextMenu] = useState<{ label: string; actions: (WorkMenuAction | WorkMenuGroup)[]; opener: HTMLElement; x: number; y: number }>();
  const [deleting, setDeleting] = useState<{ item: WorkItem; endpoint: string }>();
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const menuProps = (label: string, actions: () => (WorkMenuAction | WorkMenuGroup)[]) => {
    const open = (event: MouseEvent<HTMLElement> | KeyboardEvent<HTMLElement>) => {
      event.preventDefault();
      event.stopPropagation();
      const opener = event.currentTarget.querySelector<HTMLButtonElement>('button[data-work-item]') || event.currentTarget;
      const bounds = opener.getBoundingClientRect();
      setContextMenu({ label, actions: actions(), opener, x: event.type === 'contextmenu' && 'clientX' in event ? event.clientX : bounds.left, y: event.type === 'contextmenu' && 'clientY' in event ? event.clientY : bounds.bottom });
    };
    return { 'aria-haspopup': 'menu' as const, 'aria-keyshortcuts': shortcutAria(shortcuts.context.keys), onContextMenu: open,
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
        if (isContextMenuShortcut(event.nativeEvent)) open(event);
      } };
  };
  const copy = (value: string, label: string) => void app.run(async () => {
    await app.api.copyText(value);
    app.toast(`${label}已复制`, true);
  });
  const taskRecordActions = (item: WorkItem): Record<'copyLink' | 'archive' | 'cancelOrReopen', WorkMenuAction> => ({
    copyLink: { label: '复制链接', icon: 'chat-copy', run: () => copy(`beings://work/${item.id}`, '任务链接') },
    archive: { label: item.archived ? '恢复归档' : '归档任务', icon: 'lucide-file-text',
      run: () => void app.run(() => work.manageTask(item, item.archived ? 'restore' : 'archive')) },
    cancelOrReopen: workLifecycle(item) === 'open'
      ? { label: '取消任务（保留已有运行）', icon: 'lucide-x', run: () => void app.run(() => work.manageTask(item, 'cancel')) }
      : { label: '重开任务', icon: 'lucide-refresh-cw', run: () => void app.run(() => work.manageTask(item, 'reopen')) },
  });
  const taskMenuProps = (item: WorkItem, boardMove?: BoardMoveMenu) => menuProps('任务操作', () => {
    const lifecycle = workLifecycle(item);
    const { copyLink, archive, cancelOrReopen } = taskRecordActions(item);
    const phases = work.snapshot?.taskSettings?.phases || [];
    const entries: (WorkMenuAction | WorkMenuGroup)[] = [
      { label: '查看任务详情', icon: 'chat-external-link', run: () => navigateSidebar(() => work.select(item.id)) },
      { label: '任务状态', icon: 'lucide-circle-check', choices: [
        { label: taskStateLabels[lifecycle], icon: 'lucide-circle', checked: true },
        ...(lifecycle === 'open' ? [{ label: '完成任务', icon: 'lucide-circle-check' as const,
          run: () => void app.run(() => work.manageTask(item, 'complete')) }] : []),
        cancelOrReopen,
      ] },
      { label: '阶段', icon: 'lucide-layers', choices: [{ id: '', name: '无阶段', color: undefined }, ...phases].map(phase => ({
        label: phase.name, icon: workPhaseIcon(phase.id), color: phase.color, checked: (item.phaseId || '') === phase.id,
        run: () => void app.run(() => work.manageTask(item, 'phase', { phaseId: phase.id, expectedPhaseId: item.phaseId || '' })),
      })) },
      { label: '优先级', icon: 'work-priority-bars', choices: (Object.keys(workPriorities) as WorkItem['priority'][]).map(priority => ({
        label: workPriorities[priority], icon: priorityIcons[priority], priority, checked: priority === item.priority,
        run: () => void app.run(async () => {
          await work.workRequest(`items/${item.id}`, 'PATCH', { priority, expectedFields: { priority: item.priority } });
          await work.refresh();
        }),
      })) },
      { label: '协作与关注', icon: 'lucide-message-circle', choices: [
        { label: beingTaskActions[workActionStage(item)].label, icon: 'lucide-message-circle', run: () => void app.run(() => discussItem(item)) },
        { label: '分享状态给其他 Being', icon: 'lucide-inbox', run: () => setSharing({ itemId: item.id, endpoint }) },
        { label: work.snapshot?.focusWatches?.includes(item.id) ? '取消关注' : '关注任务', icon: 'lucide-message-circle-question-mark',
          run: () => void app.run(() => work.watchTask(item, !work.snapshot?.focusWatches?.includes(item.id))) },
      ] },
      { label: '复制', icon: 'chat-copy', choices: [copyLink, { label: '复制任务 ID', icon: 'chat-copy', run: () => copy(item.id, '任务 ID') }] },
      { label: '归档与删除', icon: 'lucide-inbox', choices: [archive, { label: '删除任务', icon: 'lucide-trash', danger: true,
        run: () => { setDeleteError(''); setDeleting({ item, endpoint }); } }] },
    ];
    if (boardMove) {
      const columnProperty = boardMove.group === 'phase' ? '阶段' : boardMove.group === 'priority' ? '优先级' : undefined;
      const index = entries.findIndex(entry => entry.label === columnProperty);
      entries.splice(index < 0 ? 1 : index, index < 0 ? 0 : 1, {
        label: '移到其他列', icon: 'lucide-kanban', detail: columnProperty, choices: boardMove.choices,
      });
    }
    return entries;
  });
  const sessionMenuProps = (id: string) => menuProps('会话操作', () => [
    { label: '打开执行记录', icon: 'chat-external-link', run: () => navigateSidebar(() => work.select(id)) },
    { label: '复制链接', icon: 'chat-copy', run: () => copy(`beings://work/${id}`, '会话链接') },
    { label: '复制会话 ID', icon: 'chat-copy', run: () => copy(id, '会话 ID') },
  ]);

  async function deleteTask() {
    if (!deleting || deleting.endpoint !== endpoint || deleteBusy) return;
    setDeleteBusy(true);
    setDeleteError('');
    try {
      await work.deleteItem(deleting.item.id);
      setDeleting(undefined);
      headingRef.current?.focus({ preventScroll: true });
    } catch (error) { setDeleteError((error as Error).message); }
    finally { setDeleteBusy(false); }
  }
  useEffect(() => {
    work.configure(endpoint);
    setContextMenu(undefined);
    setDeleting(undefined);
    void work.refresh();
    return work.watch(app.api);
  }, [work, app.api, endpoint]);
  const threads = useMemo(() => allThreads.filter(thread => !work.projectId || (work.projectId === 'unassigned' ? !thread.tasks[0].projectId : thread.tasks[0].projectId === work.projectId)), [allThreads, work.projectId]);
  const project = work.project;
  const navigationError = work.snapshot && !work.loading && work.selectedId && !selected ? '此会话不存在或尚未同步。可在「执行记录」的更多菜单中检查导入。' : '';
  const projectGroups = useMemo(() => {
    const items = goalView ? work.snapshot?.items || [] : listedTasks;
    const projects = [...work.projects];
    if (items.some(item => !item.projectId)) {
      projects.push({ id: 'unassigned', name: '未分配项目', directory: '', createdAt: 0 });
    }
    return projects.map(project => {
      const projectItems = items.filter(item => (item.projectId || 'unassigned') === project.id);
      return {
        ...project,
        items: projectItems,
        total: projectItems.length,
      };
    });
  }, [goalView, work.projects, work.snapshot, listedTasks]);
  const latest = selected?.tasks.at(-1);
  const groups = useMemo(() => filters.slice(1).map(([key, label]) => ({ key, label, threads: threads.filter(thread => {
    const task = thread.tasks.at(-1)!;
    return key === 'active' ? workActive(task) : key === 'done' ? task.status === 'done' : !workActive(task) && task.status !== 'done';
  }) })), [threads]);
  const sessionQuery = work.query.trim().toLowerCase();
  const sessionFiltered = Boolean(sessionQuery) || work.filter !== 'all';
  const visible = (work.filter === 'all' ? threads : groups.find(group => group.key === work.filter)?.threads || []).filter(thread =>
    thread.tasks.some(task => `${task.brief || ''} ${task.userMessage || ''} ${task.workBinding?.taskTitle || ''} ${task.executor || 'Subagent'}`.toLowerCase().includes(sessionQuery)));
  const filterLabel = project?.name || (work.projectId === 'unassigned' ? '未分配项目' : filters.find(([key]) => key === work.filter)?.[1] || '全部工作');
  const headingExecutor = selected ? work.currentExecutor : undefined;
  const title = selectedItem?.title || latest?.workBinding?.taskTitle || selected?.tasks[0].brief?.split('\n')[0] || '执行会话';
  const parentProject = work.projects.find(row => row.id === (work.creating ? work.newProjectId : selectedProjectId));
  const parentItem = selectedItem?.parentId ? work.snapshot?.items?.find(row => row.id === selectedItem.parentId) : undefined;
  const contextProject = parentProject || (!selectedProjectId && !work.creating ? project : undefined);
  const ancestors = goalView ? [] : projectsView ? work.projectId && work.projectPage === 'tasks' ? [{ key: 'projects', title: '项目', open: () => work.openProjects() }] : []
    : [
      ...(goalContext ? [{ key: 'goal', title: goalContext.title, open: () => work.openGoals(goalContext.id) }] : []),
      ...(parentProject ? [{ key: 'project', title: parentProject.name, open: () => work.openProjects(parentProject.id, 'tasks') }] : []),
      ...(parentItem ? [{ key: 'parent', title: parentItem.title, open: () => work.select(parentItem.id) }] : []),
    ];
  const breadcrumbLinks = ancestors.map(entry => <span className={styles.pathStep} key={entry.key}>
    <button className={styles.pathButton} type="button" title={entry.title} onClick={entry.open}>{entry.title}</button>
    <Icon className={styles.pathArrow} name="lucide-chevron-right" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" />
  </span>);
  const taskOverview = work.panel === 'items' && !work.importing && !work.itemId;
  const allTasks = taskOverview && !work.projectId;
  const projectTasks = projectsView && project && work.projectPage === 'tasks';
  const openNewTask = () => work.openQuickTask(projectTasks ? { kind: 'projectId', id: project.id } : undefined);
  const savedTask = work.quickTaskReceipt;
  const receipt = allTasks || savedTask && !selectedItem && project?.id === savedTask.projectId &&
    (taskOverview || projectsView && work.projectPage === 'tasks') ? savedTask : undefined;
  const focusView = work.panel === 'focus';
  const nextFocus = work.snapshot?.focusNextAt;
  useEffect(() => {
    if (!nextFocus) return;
    const timer = setTimeout(() => void work.refresh(), Math.max(50, Math.min(nextFocus - Date.now() + 100, 2147483647)));
    return () => clearTimeout(timer);
  }, [nextFocus, work]);
  const rootOverview = (goalView && !work.goalId) || (projectsView && !work.projectId) || allTasks || focusView;
  const activeProjectId = !work.importing && (work.panel === 'items' || work.panel === 'sessions' || projectsView)
    ? (work.creating ? work.newProjectId : selectedProjectId || work.projectId) : '';
  const artifacts = work.snapshot?.recentArtifacts || [];
  const overview = !selected && !work.creating && !work.importing && !managing;
  const unread = work.snapshot?.results?.unread || 0;
  const inDetail = !!(work.selectedId || work.itemId || work.creating || work.importing || (goalView && work.goalId) || (projectsView && work.projectId));
  const paneTitle = work.importing ? '导入 / 同步' : selectedItem && !selected ? '任务' : selectedItem || selected ? title
    : work.creating ? '新建执行会话' : focusView ? '待你判断' : goalView ? '目标' : projectsView ? work.projectPage === 'tasks' ? project?.name || '项目' : '项目' : work.panel === 'results' ? '工作结果' : artifactsView ? '最近产物'
    : work.itemId ? '任务详情' : work.selectedId ? '执行记录'
    : taskOverview ? work.savedView?.name || project?.name || (work.projectId === 'unassigned' ? '未分配项目' : work.taskView === 'today' ? '今天' : '全部任务') : overview ? '执行记录' : filterLabel;
  const linkedItem = !selectedItem && selected ? work.snapshot?.items?.find(item => item.runIds.includes(selected.id)) : undefined;
  const conversationItem = selectedItem || linkedItem;
  const codexThread = selected?.tasks[0].executor === 'codex' ? selected.tasks[0].nativeId : undefined;
  const composerRef = useRef<ComposerHandle>(null);
  const attachmentInput = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const followBottom = useRef(true);
  const conversationKey = work.creating ? 'new-session' : selected?.id;
  const [historyWindow, setHistoryWindow] = useState<{ id?: string; count: number }>({ count: 20 });
  const historyAnchor = useRef<{ height: number; top: number } | undefined>(undefined);
  const focusedResult = useRef('');
  const conversation = work.conversation;
  const resultIndex = work.resultTurnId ? conversation.findIndex(row => row.task.id === work.resultTurnId) : -1;
  const showingPastRun = Boolean(work.resultTurnId && work.resultTurnId !== latest?.id);
  const inspectedRun = showingPastRun ? conversation[resultIndex]?.task : latest;
  const runTitle = latest?.brief?.split('\n')[0] || title;
  const defaultHistoryStart = Math.max(0, conversation.length - (historyWindow.id === conversationKey ? historyWindow.count : 20));
  const historyEnd = resultIndex < 0 ? conversation.length : Math.min(conversation.length, resultIndex + 20);
  const historyStart = resultIndex < 0 ? defaultHistoryStart : Math.max(0, Math.min(resultIndex, historyEnd - 20));
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const anchor = historyAnchor.current;
    if (el && anchor) { el.scrollTop = anchor.top + el.scrollHeight - anchor.height; historyAnchor.current = undefined; }
  }, [historyStart]);
  useLayoutEffect(() => { followBottom.current = true; if (!work.resultTurnId) composerRef.current?.focus(); }, [conversationKey]);
  useLayoutEffect(() => {
    if (resultIndex >= 0 && focusedResult.current !== work.resultTurnId) {
      const turn = scrollRef.current?.querySelector<HTMLElement>(`[data-turn-id="${CSS.escape(work.resultTurnId)}"]`);
      if (turn) {
        focusedResult.current = work.resultTurnId;
        followBottom.current = false;
        turn.scrollIntoView({ block: 'start' });
        turn.focus({ preventScroll: true });
      }
      return;
    }
    if (!work.resultTurnId) focusedResult.current = '';
    if (followBottom.current && scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }, [conversationKey, resultIndex, work.resultTurnId, work.details, work.sending, showTaskDetails, showProperties]);
  const draft = work.creating ? work.newDraft : selected ? work.drafts[selected.id] || '' : '';
  const draftAttachments = work.draftAttachments;
  const addAttachments = (files: FileList) => {
    if (!files.length || work.sending) return;
    try { work.addDraftAttachments(Array.from(files)); }
    catch (error) { app.toastError(error); }
  };
  const currentProject = work.creating ? work.draftProject : work.projects.find(item => item.id === selected?.tasks[0].projectId);
  const sceneId = app.snapshot?.chatScene?.scene_id || '';
  const prepareStatusShare = (item: WorkItem, recipient: WorkAssignee, content: string) => {
    const link = workDraftLink(item.title, item.id, { kind: 'share', value: recipient.townId });
    const body = content.split('\n').map(line => `> ${line}`).join('\n');
    return app.draftWorkMessage(`请私信「${recipient.display || recipient.townId}」，分享 ${link} 的当前状态。\n\n${body}`);
  };
  const steering = latest?.status === 'running';
  const syncing = !work.creating && latest?.status === 'unknown';
  const archiving = !work.creating && !syncing && hasStructuredPlan && selectedItem?.executionFact === 'running' && latest && !workActive(latest);
  const canSubmit = !work.sending && !archiving && (!!draft.trim() || draftAttachments.length > 0) &&
    (!draftAttachments.length || !!work.attachmentMode) && (!steering || work.currentAgent?.capabilities?.steer !== false) &&
    work.ready && (work.creating ? !!currentProject?.directory && !!sceneId : !syncing && latest?.status !== 'queued');
  const workScope = [
    'Work；通过 portal_exec 的 @work 命令读取目标、项目、任务和执行记录',
    goalContext && `当前目标 ${goalContext.title}，用 @work goal ${goalContext.id} 读取`,
    contextProject && !goalView && `当前项目 ${contextProject.name}，项目 ID ${contextProject.id}${contextProject.directory ? '，工作目录 ' + contextProject.directory : ''}`,
    work.itemId && `当前任务 ID ${work.itemId}`,
    selectedItem && `${selectedItem.title}，状态 ${workStages[workActionStage(selectedItem)]}`,
  ].filter(Boolean).join('；');
  const contextCount = taskOverview
    ? (projectGroups.find(row => row.id === work.projectId)?.total ?? listedTasks.length)
    : goalView ? (work.goalId ? projectGroups.reduce((sum, row) => sum + (row.goalId === work.goalId ? row.total : 0), 0) : work.goals.length)
    : threads.length;
  useEffect(() => {
    if (app.view === 'work') app.workspace.scenes.update({
      status: work.error ? 'error' : work.loading ? 'loading' : 'ready', scope: workScope, count: contextCount,
    });
  }, [app, app.view, workScope, contextCount, work.error, work.loading]);
  const visibleWorkId = !work.importing && (selectedItem?.id || (goalView ? work.goal?.id : taskOverview || projectsView ? project?.id : selected?.id));
  useEffect(() => {
    if (!visibleWorkId || app.view !== 'work' || !app.chatSplitOpen || !app.chatSource || app.chatLoading) return;
    const revision = new URL(app.chatSource).searchParams.get('revision');
    const type = 'beings:work-view';
    app.post({ type, revision, href: `beings://work/${visibleWorkId}#${isWorkProjectId(visibleWorkId) ? 'project' : 'read'}` });
    return () => app.post({ type, revision, href: '' });
  }, [app, app.view, app.chatSplitOpen, app.chatSource, app.chatLoading, visibleWorkId]);
  const delegate = (target = project) => app.run(() => app.draftWorkMessage(target
    ? `帮我在 ${workDraftLink(target.name, target.id, { kind: 'project' })} 创建一个任务：`
    : '/work 帮我创建一个任务：'));
  const planningTarget = selectedItem || (goalView ? work.goal : undefined);
  const planWithBeing = (target: WorkItem | WorkGoal) => app.run(() => app.draftWorkMessage(
    `/work 帮我为 ${workDraftLink(target.title, target.id, { kind: 'plan' })} 安排执行步骤和验收。`,
  ));
  const openCanvas = () => setOrchestration({ targetId: planningTarget?.id, projectId: contextProject?.id || '', endpoint });
  const share = () => {
    if (latest) void app.run(() => app.draftWorkMessage(`一起看看 ${workDraftLink(title, latest.id)} 的执行情况。`, latest.sceneId));
  };
  const discussItem = (item: WorkItem) => {
    const stage = workActionStage(item);
    const { draft } = beingTaskActions[stage];
    const execution = stage === 'done' && item.acceptedDeliveryVersion
      ? item.executions?.find(row => row.deliveryVersion === item.acceptedDeliveryVersion) : item.executions?.at(-1);
    const runId = (stage === 'in_progress' ? item.activeRun?.taskId : undefined) || execution?.taskId || item.runIds.at(-1);
    const origin = work.snapshot?.tasks.find(task => task.id === runId)?.sceneId
      || work.snapshot?.results?.entries.find(result => result.id === execution?.resultId)?.sceneId || item.launches?.at(-1)?.sceneId || item.sourceSceneId;
    if (stage === 'todo') {
      const previous = item.runIds.at(-1);
      const requestId = previous ? 'after-' + previous.slice(-70).replace(/[^a-zA-Z0-9-]/g, '-') : 'initial';
      return app.draftWorkMessage(draft(workDraftLink(item.title, item.id, { kind: 'run', value: requestId })), origin);
    }
    return app.draftWorkMessage(draft(workDraftLink(item.title, item.id, { kind: 'stage', value: stage })), origin);
  };
  const discussGoal = (goal?: WorkGoal, stage?: WorkStage) => (goal
    ? app.draftWorkMessage(`一起看看 ${workDraftLink(goal.title, goal.id)} ${stage ? `中「${workStages[stage]}」的任务` : '的进度'}。`)
    : app.draftWorkMessage('/work 我想达成的目标是：'))
    .catch(app.toastError);
  const sendResult = (result: WorkResult, title: string) => app.draftWorkMessage(
    `一起看看 ${workDraftLink(title, result.taskId, { kind: 'result', value: result.id })} 的${result.deliveryVersion ? `第 ${result.deliveryVersion} 版结果` : '结果'}。`, result.sceneId,
  );
  const sendToCurrentRun = async (stop: boolean) => {
    if (latest?.id !== work.selected?.tasks.at(-1)?.id)
      throw new Error('当前轮次已变化，请核对会话后重试。');
    await work.send(stop, stop ? undefined : sceneId);
  };
  const sessionChat = (selected || work.creating) ? <div className={styles.sessionChat} data-composing={work.creating || undefined}>
    {!work.creating && <div className={styles.conversation} ref={scrollRef} onScroll={event => { const el = event.currentTarget; followBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
      <div className={styles.document}>
        {work.detailLoading && <p role="status" className={styles.hint}>正在读取对话…</p>}
        {historyStart > 0 && !work.resultTurnId && <button className={styles.loadHistory} onClick={() => {
          const el = scrollRef.current;
          historyAnchor.current = el ? { height: el.scrollHeight, top: el.scrollTop } : undefined;
          followBottom.current = false;
          setHistoryWindow(current => ({ id: conversationKey, count: current.id === conversationKey ? current.count + 20 : 40 }));
        }}>显示更早的对话（还有 {historyStart} 轮）</button>}
        {conversation.slice(historyStart, historyEnd).map(({ task, steps }, index) => {
          const input = task.userMessage || steps.find(step => step.kind === 'started')?.input || task.brief;
          const firstRunId = historyStart + index === 0 ? selected?.id : undefined;
          return <Fragment key={task.id}>
            {(task.workBinding?.taskId || task.workSource) && <div className={styles.runLinks}>
              {task.workBinding?.taskId && <button type="button" className={styles.loadHistory} onClick={() => openPlace({ view: 'work', id: task.workBinding!.taskId })}>
                {task.workBinding.taskTitle || '查看关联任务'}
              </button>}
              {task.workSource && <IconButton label="查看这次运行的原消息" className={styles.loadHistory} onClick={() => openPlanSource(task.workSource!)}>
                <Icon name="lucide-message-circle" width="15" height="15" />
              </IconButton>}
            </div>}
            <WorkTurn task={task} steps={steps} request={workTurnRequest(input, task.workBinding ? undefined : conversationItem, firstRunId, work.goals)} detail={!work.detailLoading} endpoint={endpoint} onPlace={openPlace} />
          </Fragment>;
        })}
        {work.resultTurnId && !showingPastRun && <button className={styles.loadHistory} onClick={() => {
          work.resultTurnId = ''; followBottom.current = true; work.changed();
        }}>返回最近轮次</button>}
        {work.sending && (draft || draftAttachments.length > 0) && (!latest || !workActive(latest)) && <div className={styles.turn}>{draft && <div className={styles.userMessage}><ChatMessageMarkdown sent content={draft} className={styles.bubble} onPlace={openPlace} /></div>}<div className={styles.progress} role="status"><StatusMark status="running" size={14} color="currentColor" fillOpacity={0} /><span>正在发送…</span></div></div>}
      </div>
    </div>}
    {showingPastRun ? <div className={styles.pastRunNotice}>
      <span>正在查看历史轮次</span>
      <button type="button" onClick={() => {
        work.resultTurnId = ''; followBottom.current = true; work.changed();
        requestAnimationFrame(() => composerRef.current?.focus());
      }}>返回最近轮次</button>
    </div> : <div className={styles.composerDock}>
      {work.creating && <h2 className={styles.newConversation}>开始新对话</h2>}
      <div className={styles.composerFrame}>
        <div className={styles.composerContext}>
          <Icon name="lucide-folder" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" />
          {work.creating && work.draftProjects.length > 0 ? <select aria-label="会话项目" value={currentProject?.id || ''} disabled={work.sending} onChange={event => work.selectDraftProject(event.target.value)}>
            {!currentProject && <option value="" disabled>选择项目</option>}{work.draftProjects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
            : <span title={currentProject?.directory || latest?.workdir}>{currentProject?.name || (work.creating ? '尚未选择项目' : '未分配项目')}</span>}
          {!work.creating && latest && <div className={styles.sessionRun} id="work-session-operation-target">
            {runTitle !== title && <span title={runTitle}>{runTitle}</span>}
            <span className={styles.sessionState} role="status" aria-label="运行状态"><StatusIcon status={latest.status} />{workStatus[latest.status]}</span>
          </div>}
          {work.creating && <IconButton label="添加项目目录" disabled={work.addingProject || work.sending} onClick={() => void work.addProject(app.api).catch(app.toastError)}><Icon name="lucide-plus" width="15" height="15" /></IconButton>}
        </div>
        <form className={styles.composer} onPasteCapture={event => {
          if (!event.clipboardData.files.length) return;
          event.preventDefault();
          event.stopPropagation();
          addAttachments(event.clipboardData.files);
        }} onDragOver={event => {
          if (event.dataTransfer.types.includes('Files')) event.preventDefault();
        }} onDrop={event => {
          if (!event.dataTransfer.files.length) return;
          event.preventDefault();
          addAttachments(event.dataTransfer.files);
        }} onSubmit={event => {
          event.preventDefault();
          if (canSubmit) void (work.creating ? work.createTask(sceneId) : sendToCurrentRun(false)).catch(app.toastError);
        }}>
          {draftAttachments.length > 0 && <div className={styles.draftAttachments} role="group" aria-label="待发送附件">
            {draftAttachments.map((source, index) => <WorkAttachmentTile key={index} source={source} endpoint={endpoint} disabled={work.sending}
              remove={() => work.removeDraftAttachment(index)} />)}
          </div>}
          <RichComposer key={conversationKey} textareaRef={composerRef} id="work-message" aria-label={work.creating ? '发送消息开始工作' : '继续与子智能体对话'} placeholder={steering ? '补充这次运行的要求…' : work.creating ? '描述你想完成的工作…' : '继续这项工作…'} value={draft} disabled={work.sending} onChange={value => { if (work.creating) work.newDraft = value; else if (selected) work.drafts[selected.id] = value; work.changed(); }} aria-keyshortcuts={shortcutAria(workSendKeys)} />
          <div className={styles.composerActions}>{work.creating ? <div className={styles.composerSelectors}>
            <select aria-label="执行器" value={work.currentExecutor} disabled={work.sending} onChange={event => { work.executor = event.target.value; work.newModel = null; work.changed(); }}>
              {!work.currentExecutor && <option value="" disabled hidden>选择可用执行器</option>}
              {work.executorChoices.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
            </select>
            {work.currentAgent?.capabilities?.models && <WorkModelPicker key={work.executor} endpoint={endpoint}
              executor={work.executor} value={work.newModel} disabled={work.sending} onChange={model => { work.newModel = model; work.changed(); }} />}
          </div> : <WorkExecutorMark executor={work.currentExecutor} showName />}<div className={styles.runActions}>
            {work.attachmentMode && <>
              <input ref={attachmentInput} aria-label="选择附件" type="file" multiple hidden accept={work.attachmentMode === 'image' ? workImageAccept : undefined}
                onChange={event => {
                  if (event.currentTarget.files) addAttachments(event.currentTarget.files);
                  event.currentTarget.value = '';
                }} />
              <IconButton label={work.attachmentMode === 'image' ? '添加图片' : '添加附件'} disabled={work.sending} onClick={() => attachmentInput.current?.click()}>
                <Icon name="lucide-paperclip" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </IconButton>
            </>}
            {latest && workActive(latest) && <IconButton type="button" label="停止这次运行" aria-describedby="work-session-operation-target" disabled={work.sending} onClick={() => void sendToCurrentRun(true).catch(app.toastError)}><Icon name="chat-stop" width="17" height="17" /></IconButton>}
            {latest && !workActive(latest) && latest.status !== 'done' && latest.status !== 'unknown' && <button type="button" disabled={work.sending || !work.ready || archiving} onClick={() => void work.retry(latest, sceneId).catch(app.toastError)}>重试这次运行</button>}
            {(!latest || !workActive(latest) || steering) && <IconButton className={`${styles.send} ${styles.primaryButton}`} type="submit" label={work.sending ? '正在发送' : steering ? '补充这次运行' : '发送'} aria-describedby={latest ? 'work-session-operation-target' : undefined} disabled={!canSubmit}><Icon name="chat-send" width="17" height="17" /></IconButton>}
          </div></div>
        </form>
        {latest?.workBinding && <WorkDelegations key={latest.id} endpoint={endpoint} delegationId={latest.workBinding.stepId} controlRunId={latest.id} />}
      </div>
      {work.creating && work.sending && <p role="status" className={styles.hint}>正在发送…</p>}
      {archiving && <p role="status" className={styles.hint}>正在收集上一轮交付，完成后可继续。</p>}
      {syncing && <p role="status" className={styles.hint}>正在同步运行状态，草稿可继续编辑。</p>}
      {!work.ready && <p className={styles.hint}>{work.currentAgent?.message || '执行器尚未就绪。'}{work.currentExecutor === 'internal' && <button type="button" onClick={() => app.openSubagentSettings()}>查看配置</button>}{work.currentAgent?.capabilities?.connect && !work.currentAgent.available && <button type="button" onClick={() => void work.connectAgent(work.currentExecutor)}>连接 {work.currentAgent.name}</button>}</p>}
      {work.connectionNotice && <p role="status" className={styles.hint}>{work.connectionNotice}</p>}
    </div>}
  </div> : null;
  const openPlanSource = (source: import('../../../shared/work').WorkChatSource) => void app.run(() => app.changeChatSession('select', source.sceneId, source.seq, true));
  const draftPlanReference = (title: string, id: string) => void app.run(() =>
    app.draftWorkMessage(workDraftLink(title, id, { kind: isWorkProjectId(id) ? 'project' : 'read' }), undefined, true));
  const taskManager = <WorkItemsPanel key={work.endpoint} work={work} sceneId={sceneId} copyDirectory={directory => copy(directory, '工作树目录')}
    beingAction={selectedItem && { label: beingTaskActions[workActionStage(selectedItem)].label, open: () => discussItem(selectedItem) }}
    askBeingToRecord={() => {
      if (!app.chatSplitOpen) app.toggleChatSplit();
      if (app.chatSource) app.post({ type: 'beings:focus-composer', revision: new URL(app.chatSource).searchParams.get('revision') });
    }}
    plan={planWithBeing} draft={draftPlanReference} openSource={openPlanSource} openCanvas={openCanvas} sendResult={sendResult} taskMenuProps={taskMenuProps}
    shareStatus={item => setSharing({ itemId: item.id, endpoint })}
    inConversation={managedChat} showDetails={showTaskDetails} compactProperties={workWidth - (compact || !sidebarOpen ? 0 : sidebarWidth) - 56 < 760 || managedChat}
    closeDetails={() => setDetailsItemId('')} onPlace={openPlace} openArtifact={url => void app.api.openBrowser(url)} />;
  const currentSplitPopover = () => {
    const elements = Array.from(rootRef.current?.querySelectorAll<HTMLElement>(`.${styles.taskPropertyPopover}:popover-open`) || []);
    const active = document.activeElement;
    return elements.length ? {
      elements, focus: active instanceof HTMLElement && elements.some(element => element.contains(active)) ? active : undefined,
    } : undefined;
  };
  const togglePlanChat = () => {
    const popup = splitPopover.current ?? currentSplitPopover();
    splitPopover.current = undefined;
    app.toggleChatSplit();
    if (popup) requestAnimationFrame(() => {
      for (const element of popup.elements) {
        if (!element.isConnected || element.matches(':popover-open')) continue;
        const source = rootRef.current?.querySelector<HTMLElement>(`[popovertarget="${CSS.escape(element.id)}"]`) || undefined;
        // Keep the native anchor when reopening a nested picker after light dismiss.
        (element.showPopover as (options: { source?: HTMLElement }) => void)({ source });
      }
      if (popup.focus?.isConnected) popup.focus.focus({ preventScroll: true });
    });
  };
  const compactSessionActions = workWidth < 400;
  const canRefreshSession = Boolean(endpoint && selected && (!managing || managedChat) && !work.importing && !work.creating);
  const refreshSession = () => void work.refresh({ session: true }).then(() => {
    if (work.selected?.id !== selected?.id) return;
    followBottom.current = true;
    if (work.resultTurnId) { work.resultTurnId = ''; work.changed(); }
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }).catch(app.toastError);
  const headerActions: WorkMenuAction[] = [];
  const headerResources: (WorkMenuAction | WorkMenuGroup)[] = [{
    label: app.chatSplitOpen ? '收起并排对话' : '并排显示对话', icon: 'split-panel', run: togglePlanChat,
  }];
  const relatedTask = linkedItem || (managedChat ? selectedItem : undefined);
  if (!work.importing) {
    if (compactSessionActions && canRefreshSession) headerActions.push({
      label: work.refreshingSession ? '正在刷新会话状态…' : '刷新会话状态',
      icon: 'lucide-refresh-cw', run: work.refreshingSession ? undefined : refreshSession,
    });
    if (codexThread) headerActions.push({
      label: '在 Codex 打开', icon: 'chat-external-link', run: () => void app.run(() => app.api.openCodexThread(codexThread)),
    });
    if (relatedTask) {
      headerActions.push({
        label: linkedItem ? '打开所属任务' : '查看任务详情', icon: 'chat-external-link', run: () => work.select(relatedTask.id),
      });
    }
    if (selectedItem) {
      const { copyLink, archive, cancelOrReopen } = taskRecordActions(selectedItem);
      headerActions.push(copyLink);
      headerResources.push(cancelOrReopen, archive);
    }
    if (selected) headerActions.push({
      label: conversationItem ? beingTaskActions[workActionStage(conversationItem)].label : '与 Being 一起看',
      icon: 'lucide-message-circle',
      run: work.detailLoading ? undefined : conversationItem ? () => void app.run(() => discussItem(conversationItem)) : share,
    });
    if (allTasks) headerActions.push({
      label: thingsCopy.askToRecord, icon: 'lucide-message-circle', run: () => void delegate(),
    });
    if (work.panel === 'sessions' && overview && !work.selectedId) {
      if (!project?.goalId) headerActions.push({
        label: '新建执行会话', icon: 'lucide-plus', run: () => navigateSidebar(() => work.startNew(project?.id)),
      });
      headerResources.push(
        { label: '导入 / 同步', icon: 'chat-download', run: work.importLoading || work.importSaving ? undefined : () => void work.openImports() },
        { label: '执行器连接', icon: 'lucide-sliders-horizontal', run: () => app.openWorkAgentSettings() },
        { label: '任务编排', icon: 'lucide-workflow', run: openCanvas },
      );
    }
    if (work.panel === 'results') headerActions.push({
      label: '最近产物', icon: 'lucide-file-text', run: () => navigateSidebar(() => work.openPanel('artifacts')),
    });
    if (allTasks && work.taskView === 'all') headerResources.push(
      {
        label: '执行与结果', icon: 'lucide-history', detail: unread ? `${unread} 个未读结果` : undefined,
        choices: [
          { label: '执行记录', icon: 'lucide-history', run: () => navigateSidebar(() => work.openPanel('sessions')) },
          { label: '工作结果', icon: 'lucide-inbox', run: () => navigateSidebar(() => work.openPanel('results')) },
        ],
      },
      { label: thingsCopy.settings, icon: 'lucide-settings', run: () => app.openPlanSettings() },
    );
  }
  const header = <>
    <header className={styles.header}>
      {endpoint && <IconButton ref={sidebarToggle} className={styles.sidebarToggle} label={sidebarOpen ? '收起工作侧栏' : '展开工作侧栏'}
        aria-expanded={sidebarOpen} aria-controls="work-session-navigation" onClick={() => {
          if (compact) {
            if (sidebarOverlay) dismissSidebar();
            else setSidebarOverlay(true);
          } else {
            work.sidebarCollapsed = !work.sidebarCollapsed;
            work.changed();
          }
        }}><Icon name="lucide-panel-left" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5" /></IconButton>}
      {(inDetail || artifactsView) && <IconButton label={artifactsView ? '返回工作结果' : '返回工作列表'}
        onClick={() => artifactsView ? work.openPanel('results') : work.back()}>
        <Icon name="lucide-arrow-left" width="16" height="16" />
      </IconButton>}
      <div className={styles.breadcrumb}>
        {endpoint && (allTasks || !rootOverview) && <>
          <button type="button" className={styles.workspaceLabel} aria-label="返回全部任务" onClick={() => navigateSidebar(() => work.openAllTasks())}>{thingsCopy.name}</button>
          <Icon className={styles.breadcrumbArrow} name="lucide-chevron-right" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" />
          {!!ancestors.length && <nav className={styles.headerPath} aria-label="上级位置">{breadcrumbLinks}</nav>}
          {!compactSessionActions && !work.importing && headingExecutor !== undefined && <WorkExecutorMark executor={headingExecutor} />}
        </>}
        <h1 id="view-title" ref={headingRef} tabIndex={-1} title={endpoint ? paneTitle : undefined}>{endpoint ? paneTitle : thingsCopy.name}</h1>
      </div>
      <div className={styles.headerActions}>
        {!compactSessionActions && canRefreshSession &&
          <IconButton className={styles.refreshSession} label="刷新会话状态" title={work.refreshingSession ? '正在刷新会话状态…' : undefined}
            aria-busy={work.refreshingSession} aria-disabled={work.refreshingSession} onClick={refreshSession}>
            <Icon name="lucide-refresh-cw" width="17" height="17" />
          </IconButton>}
        {endpoint && (allTasks || projectTasks) && <SourceNewTask className={styles.primaryButton}
          aria-haspopup="dialog" onClick={openNewTask} />}
        {endpoint && taskOverview && !allTasks && <div className={styles.taskActions}>
          <IconButton label="让 Being 安排" className={`${styles.delegate} ${styles.primaryButton}`} onClick={() => void delegate()}>
            <Icon name="lucide-message-circle" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" /><span>让 Being 安排</span>
          </IconButton>
        </div>}
        {endpoint && <WorkToolbarMenu key={paneTitle} label="更多工作操作" actions={headerActions} secondary={headerResources}
          beforeOpen={() => { splitPopover.current = currentSplitPopover(); }} />}
        {selected && (!managing || managedChat) && <IconButton className={styles.propertiesToggle}
          label={managedChat ? (showTaskDetails ? '收起任务详情' : '打开任务详情') : (showProperties ? '收起任务信息' : '展开任务信息')}
          aria-expanded={managedChat ? showTaskDetails : showProperties} aria-controls={managedChat ? 'work-item-details' : 'work-task-properties'}
          onClick={() => managedChat ? setDetailsItemId(showTaskDetails ? '' : selectedItem.id) : setShowProperties(!showProperties)}>
          <Icon name="lucide-panel-right" width="17" height="17" strokeWidth="1.55" />
        </IconButton>}
      </div>
    </header>
    {!!ancestors.length && <nav className={styles.compactPath} aria-label="上级位置">{breadcrumbLinks}</nav>}
    {(work.error || !allTasks && work.syncError || navigationError) && <div className={styles.error} role="alert">{work.error || work.syncError || navigationError}<button onClick={() => { work.error = ''; void work.refresh(); }}>重试</button></div>}
  </>;
  return <div className={styles.work} data-quick-jump={jumpOpen || undefined} ref={rootRef} onKeyDown={event => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || (event.target as Element).closest('[role=menu], [role=dialog], dialog, [popover]:popover-open')) return;
    if (event.key.toLowerCase() === 'k' && (event.metaKey || event.ctrlKey) && !event.shiftKey && endpoint) {
      event.preventDefault();
      event.stopPropagation();
      setJumpOpen(true);
      if (compact && !sidebarOverlay) {
        searchOnOpen.current = true;
        setSidebarOverlay(true);
      } else {
        if (work.sidebarCollapsed) { work.sidebarCollapsed = false; work.changed(); }
        requestAnimationFrame(() => { sidebarSearch.current?.focus(); sidebarSearch.current?.select(); });
      }
    }
    if (event.key.toLowerCase() === 'n' && (event.metaKey || event.ctrlKey) && event.shiftKey && endpoint && !work.quickTask?.open) {
      event.preventDefault();
      openNewTask();
    }
    if (event.key === 'Escape' && compact && sidebarOpen && !event.defaultPrevented) {
      event.preventDefault();
      dismissSidebar();
    }
  }}>
    {!endpoint ? <>{header}<div className={styles.empty}><h2>连接 Being，开始工作</h2><button onClick={() => app.showSettings()}>连接 Being</button></div></> : <div className={styles.columns} data-compact={compact}>
      <WorkspaceDrawer as="aside" ref={sidebarRef} edge="left" open={sidebarOpen} id="work-session-navigation" className={`${styles.sidebar} ${sidebar.sidebar}`} aria-label="工作导航"
        onBlurCapture={event => {
          if (jumpOpen && event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) { setJumpOpen(false); setProjectQuery(''); }
        }}
        style={compact ? { width: `min(${sidebarWidth}px, calc(100% - 40px))` } : { width: sidebarWidth, flexBasis: sidebarWidth }}>
        <header className={sidebar.sidebarHeader}>
          <div className={sidebar.identity}>
            <span className={sidebar.identityMark} aria-hidden="true"><Icon name="lucide-list-todo" width="14" height="14" /></span>
            <strong>{thingsCopy.name}</strong>
          </div>
        </header>
        {jumpOpen ? <label className={sidebar.sideSearch}>
          <Icon name="lucide-search" width="16" height="16" strokeWidth="1.55" />
          <input ref={sidebarSearch} autoFocus type="search" aria-keyshortcuts="Meta+K Control+K" placeholder="查找项目、任务或分支" aria-label="查找项目、任务或分支" value={projectQuery}
            onChange={event => setProjectQuery(event.target.value)} onKeyDown={event => {
              if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
                event.preventDefault();
                if (!projectQuery.trim()) { setJumpOpen(false); requestAnimationFrame(() => jumpButton.current?.focus()); }
                setProjectQuery('');
              }
            }} />
          <kbd aria-hidden="true">{navigator.platform.startsWith('Mac') ? '⌘K' : 'Ctrl K'}</kbd>
        </label> : <button type="button" ref={jumpButton} className={sidebar.sideSearch} title="查找项目、任务或分支" onClick={() => setJumpOpen(true)}>
          <Icon name="lucide-search" width="16" height="16" strokeWidth="1.55" /><span>搜索</span>
          <kbd aria-hidden="true">{navigator.platform.startsWith('Mac') ? '⌘K' : 'Ctrl K'}</kbd>
        </button>}
        <div className={sidebar.content}>
          {!searchingProjects && <nav className={sidebar.nav} aria-label="工作视图">
            <button type="button" aria-pressed={(allTasks || !!selectedItem && !work.projectId) && work.taskView === 'all' && !work.savedViewId}
              onClick={() => navigateSidebar(() => work.openAllTasks())}>
              <Icon name="lucide-list-todo" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" /><span>全部任务</span>
            </button>
            <button type="button" aria-pressed={allTasks && work.taskView === 'today'} onClick={() => navigateSidebar(() => work.openTaskView('today'))}>
              <Icon name="lucide-calendar-days" width="16" height="16" strokeWidth="1.55" /><span>今天</span>
            </button>
            <button type="button" aria-pressed={projectsView} onClick={() => navigateSidebar(() => work.openProjects())}>
              <Icon name="lucide-folder" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" /><span>项目</span>
            </button>
            <button type="button" aria-pressed={goalView} onClick={() => navigateSidebar(() => work.openGoals())}>
              <Icon name="lucide-target" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" /><span>目标</span>
            </button>
            <button type="button" aria-pressed={focusView} onClick={() => navigateSidebar(() => work.openPanel('focus'))}>
              <Icon name="lucide-message-circle-question-mark" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.4" /><span>待你判断</span>
              {!!work.snapshot?.focusCount && <small aria-label={work.snapshot.focusCount + ' 个待答问题'}>{work.snapshot.focusCount}</small>}
            </button>
          </nav>}
          {!searchingProjects && work.savedViews.length > 0 && <details className={sidebar.savedViews} open>
            <summary className={sidebar.sectionHeader}>
              视图<span aria-hidden="true"><Icon name="lucide-chevron-right" width="14" height="14" /></span>
            </summary>
            <nav aria-label="已保存的视图" className={sidebar.nav}>
              {work.savedViews.map(view => <button type="button" key={view.id} aria-pressed={allTasks && view.id === work.savedViewId}
                title={view.name} onClick={() => navigateSidebar(() => work.openSavedView(view.id))}>
                <Icon name="lucide-list-filter" width="15" height="15" strokeWidth="1.55" /><span>{view.name}</span>
              </button>)}
            </nav>
          </details>}
          <WorkProjectTree key={endpoint} quiet={goalView && Boolean(work.goalId)} taskMenuProps={item => item.id.startsWith('sub_') ? sessionMenuProps(item.id) : taskMenuProps(item)} projects={projectGroups} query={projectQuery} setQuery={setProjectQuery} activeProjectId={activeProjectId} selectedItemId={selectedItem?.id || selected?.id}
            adding={work.addingProject} add={() => void work.addProject(app.api).catch(app.toastError)}
            selectProject={id => { setProjectQuery(''); navigateSidebar(() => id === 'unassigned' ? work.selectProject(id) : work.openProjects(id, 'tasks')); }}
            selectTask={id => { setProjectQuery(''); navigateSidebar(() => work.select(id)); }} />
        </div>
        <PanelResizeHandle panel={sidebarRef} label="调整工作侧栏宽度" edge="right" width={sidebarWidth} onResize={resizeSidebar}
          initial={defaultSidebarWidth} min={200} max={360} reserve={sidebarReserve} disabled={compact || !sidebarOpen} />
      </WorkspaceDrawer>
      {compact && sidebarOpen && <button className={styles.sidebarBackdrop} tabIndex={-1} aria-hidden="true" onClick={dismissSidebar} />}
      <section className={styles.detail} aria-label="工作对话" inert={compact && sidebarOpen}>
        {header}
        {app.snapshot?.settings.hasToken && work.endpoint && (work.panel === 'sessions' || selectedItem || work.submissionIssue) &&
          <WorkBlockerDialog key={work.endpoint} app={app} />}
        {work.itemEditor && <WorkItemEditor key={'item-editor:' + work.endpoint + ':' + work.itemEditor.id} work={work} editor={work.itemEditor} />}
        {receipt && <WorkCreationReceipt key={receipt.id} title={receipt.title} label="查看任务"
          open={() => work.select(receipt.id)} dismiss={() => { work.quickTaskReceipt = undefined; work.changed(); }} />}
        {work.loading && !work.snapshot && !allTasks && !selectedItem && (!goalView || work.goalId) ? <div className={styles.empty}><p role="status">{thingsCopy.loading}</p></div>
          : focusView ? <WorkFocusPanel key={work.endpoint} work={work} openSource={openPlanSource} openPlace={openPlace} />
          : goalView ? <WorkGoalsPanel key={work.endpoint} work={work} taskMenuProps={taskMenuProps} projects={projectGroups}
            api={app.api}
            discussDecision={item => void app.run(() => app.draftWorkMessage(
              beingTaskActions[item.stage].draft(workDraftLink(item.title, item.id, { kind: 'stage', value: item.stage })), item.sourceSceneId))}
            discussDecisions={() => void app.run(() => app.draftWorkMessage('/work 帮我看看各项目待审核和已阻塞的任务，哪些需要我决定？'))}
            addDirectory={goalId => void work.addProject(app.api, goalId).catch(app.toastError)} discuss={(goal, stage) => void discussGoal(goal, stage)} plan={planWithBeing} draft={draftPlanReference} openSource={openPlanSource} openCanvas={openCanvas}
            delegate={project => void delegate(project)} />
          : projectsView ? <WorkProjectsPanel key={work.endpoint} work={work} taskMenuProps={taskMenuProps}
            openUrl={url => void app.api.openBrowser(url)} copyLink={id => copy(`beings://work/${id}`, '项目链接')} draft={draftPlanReference} openSource={openPlanSource} delegate={() => void delegate()} />
          : artifactsView && !work.importing ? <WorkArtifactsPanel artifacts={artifacts} tasks={work.snapshot?.tasks || []}
            deliveries={work.snapshot?.formalDeliveries} openTask={id => work.select(id)}
            openSource={(taskId, resultId) => work.select(taskId, resultId)} />
          : managing ? <div className={styles.sessionLayout}>
          {managedChat && sessionChat}
          {taskManager}
        </div> : work.importing ? work.importCatalog ? <WorkImports key={work.endpoint} work={work} catalog={work.importCatalog} /> : <div className={styles.empty}><h2>{work.importLoading ? '正在读取同步清单…' : '无法读取同步清单'}</h2>{work.importError && <p role="alert">{work.importError}</p>}<button onClick={() => navigateSidebar(() => void work.openImports())} disabled={work.importLoading}>重试</button><button onClick={() => { work.importing = false; work.changed(); }}>返回</button></div> : !work.creating && (!selected || !latest) ? <div className={styles.overview}>
          {project && <p className={styles.overviewDirectory}><Icon name="lucide-folder" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" />{project.directory}</p>}
          <div className={styles.sessionFilters}>
            <label className={styles.searchField}>
              <Icon name="lucide-search" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <input type="search" aria-label="搜索会话" placeholder="搜索会话" value={work.query} onChange={event => { work.query = event.target.value; work.changed(); }} />
            </label>
            <select aria-label="筛选会话状态" value={work.filter} onChange={event => { work.filter = event.target.value; work.changed(); }}>
              {filters.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
          {work.loading ? <p className={styles.hint} role="status">正在读取会话…</p> : !visible.length ? !work.error && !work.syncError && !navigationError && <EmptyResults
            title={sessionFiltered ? '没有匹配的会话' : '暂无会话'}
            description={sessionFiltered ? '换个关键词，或查看所有会话状态。' : '运行记录和导入的会话会显示在这里。'}
            action={sessionFiltered ? { label: '清除筛选', onClick: () => { work.query = ''; work.filter = 'all'; work.changed(); } } : undefined}
          /> : groups.map(group => {
            const rows = group.threads.filter(thread => visible.includes(thread));
            return rows.length > 0 && <section className={styles.group} key={group.key} aria-label={`${group.label}工作`}>
              <h3><StatusIcon status={group.key === 'active' ? 'running' : group.key === 'done' ? 'done' : 'failed'} />{group.label}<span>{rows.length}</span></h3>
              {rows.map(thread => { const task = thread.tasks.at(-1)!, title = (task.workBinding ? task.brief : thread.tasks[0].brief)?.split('\n')[0] || task.workBinding?.taskTitle || '执行会话'; return <button key={thread.id} className={styles.overviewRow} {...sessionMenuProps(thread.id)} onClick={() => work.select(thread.id)}>
                <StatusIcon status={task.status} /><strong title={title}>{title}</strong>
                <span className={styles.overviewState}>{workStatus[task.status]}</span>
                <time dateTime={new Date(task.createdAt).toISOString()}>{new Date(task.createdAt).toLocaleDateString('zh-CN', {month:'numeric',day:'numeric'})}</time>
              </button>; })}
            </section>;
          })}
        </div> : <div className={styles.sessionLayout}>{sessionChat}{selected && inspectedRun && <WorkspaceDrawer as="aside" id="work-task-properties" className={styles.properties} aria-label="任务信息" open={showProperties}>
          <header><h2 className={styles.detailSectionTitle}><Icon name="lucide-sliders-horizontal" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" />任务信息</h2><IconButton label="收起右侧任务信息" onClick={() => setShowProperties(false)}><Icon name="lucide-x" width="15" height="15" /></IconButton></header>
          <dl><div><dt>项目</dt><dd>{work.projects.find(row => row.id === inspectedRun.projectId)?.name || '未分配项目'}</dd></div></dl>
          <details className={styles.sessionMetadata}>
            <summary className={styles.detailDisclosure}>
              <Icon name="lucide-message-circle" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" />
              <span>会话信息</span><Icon name="lucide-chevron-right" width="14" height="14" strokeWidth="1.5" />
            </summary>
            <dl>
              <div><dt>执行器</dt><dd><WorkExecutorMark executor={inspectedRun.executor || 'internal'} showName /></dd></div>
              <div><dt>任务 ID</dt><dd><code>{inspectedRun.id}</code></dd></div>
              {inspectedRun.session && <div><dt>会话标识</dt><dd><code>{inspectedRun.session}</code></dd></div>}
              {inspectedRun.workdir && <div><dt>工作目录</dt><dd>{inspectedRun.workdir}</dd></div>}
            </dl>
          </details>
        </WorkspaceDrawer>}</div>}
      </section>
    </div>}
    {endpoint && <WorkNewTask app={app} />}
    {sharingItem && <WorkStatusShareDialog key={sharingItem.id} item={sharingItem} self={app.town.live?.beingId}
      close={() => setSharing(undefined)} prepare={(recipient, content) => prepareStatusShare(sharingItem, recipient, content)} />}
    {orchestration?.endpoint === endpoint && orchestration.targetId === planningTarget?.id && <WorkOrchestration key={endpoint} target={planningTarget} work={work} initialProjectId={orchestration.projectId}
      prepare={(message, target) => app.draftWorkMessage(`${message}\n\n项目：${workDraftLink(target.name, target.id, { kind: 'project' })}`)}
      close={() => setOrchestration(undefined)} notify={app.toast} reportError={app.toastError} />}
    {contextMenu && <WorkActionMenu label={contextMenu.label} entries={contextMenu.actions} opener={contextMenu.opener}
      x={contextMenu.x} y={contextMenu.y} close={() => setContextMenu(undefined)} />}
    <Dialog className={`utility-dialog ${styles.deleteDialog}`} open={!!deleting && deleting.endpoint === endpoint} busy={deleteBusy}
      aria-labelledby="work-delete-title" onClose={() => setDeleting(undefined)}>
      <h2 id="work-delete-title">删除任务？</h2>
      <p className="utility-subtitle">「{deleting?.item.title}」将从项目和任务列表移除。关联的执行会话、回执和文件会保留。</p>
      {deleting && work.snapshot?.items?.some(row => row.parentId === deleting.item.id) && <p className="utility-subtitle">子任务将移到上一级。</p>}
      {deleteError && <p className={styles.itemError} role="alert">{deleteError}</p>}
      <div className={styles.deleteActions}>
        <button type="button" className={styles.secondaryButton} autoFocus disabled={deleteBusy} onClick={() => setDeleting(undefined)}>取消</button>
        <button type="button" className={`${styles.secondaryButton} ${styles.deleteTask}`} disabled={deleteBusy} onClick={() => void deleteTask()}>{deleteBusy ? '删除中…' : '确认删除'}</button>
      </div>
    </Dialog>
  </div>;
}
