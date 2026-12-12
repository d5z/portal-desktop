import { EmptyResults } from '../shared/components/empty-results';
import { dispatchShortcuts, isContextMenuShortcut, shortcutAria, shortcutKeys, shortcuts, useKeyboard, useShortcutBindings } from '../shared/shortcuts';
import { memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { AppModel } from '../app/models/app';
import { isActiveTaskStatus, type SceneTask, type SubagentStep } from '../../shared/subagent';
import type { WorkProject } from '../../shared/work/types';
import { workReviewExecution, workStages, workTitleFromMessage, type WorkGoal, type WorkItem, type WorkResult, type WorkStage } from '../../shared/work/domain';
import { workImageAccept } from '../../shared/work/attachments';
import { workTaskList, workSessionStages, workStatus, workTurnRequest, type SessionRunTarget, type WorkAncestor } from './models/work';
import { useModel } from '../shared/hooks/use-model';
import { useMenuDismiss } from '../shared/hooks/use-menu-dismiss';
import { dropdownMenuPopover } from '../shared/components/animate-ui/dropdown-menu-motion';
import { positionActionMenu } from '../shared/lib/action-menu-position';
import { WorkIcon } from '../shared/icons/work-icon';
import { IconButton } from '../shared/components/icon-button';
import { Dialog } from '../shared/components/dialog';
import { cleanContent } from '../shared/lib/clean-content';
import { ChatMessageMarkdown } from '../shared/components/markdown';
import { isWorkProjectId, workDraftLink, type PlaceTarget } from '../shared/lib/navigation';
import { LocalFileAction, LocalFileDirectory } from '../shared/components/local-file-link';
import { RichComposer, type ComposerHandle } from '../shared/components/rich-composer';
import { WorkspaceDrawer } from '../shared/components/workspace-drawer';
import { PanelResizeHandle, usePanelWidth } from '../shared/components/panel-resize';
import { SegmentedTabs } from '../shared/components/segmented-tabs';
import { ChatActivity } from '../chat/components/messages';
import type { ActivityEntry, Run } from '../chat/models/chat';
import StatusMark from '../shared/components/react-bits/status-mark/StatusMark';
import { SplitChatToggle } from '../shared/components/split-chat-toggle';
import { WorkImports } from './projects/imports';
import { WorkItemsPanel } from './components/items';
import { useWorkAttention, WorkAttention } from './components/attention';
import { WorkGoalDetail, WorkGoalEditor } from './goals/goals';
import { WorkGoalList } from './goals/goal-list';
import { goalWork } from './models/goal-view';
import { matchTaskView, taskProjectId, type SavedTaskView } from './models/task-view';
import { WarmTooltipGroup } from '../shared/components/react-bits/WarmTooltip';
import { shellTooltipAppearance, WarmTooltipAnchors } from '../shared/components/warm-tooltip-anchors';
import { WorkButton, WorkIconButton } from './components/button';
import { WorkSearchField } from './components/search-field';
import { WorkFieldPicker, WorkPopover } from './components/picker';
import popoverStyles from './components/picker.module.scss';
import { readableWorkTheme } from './components/theme';
import { WorkProjectList, type WorkSidebarSearchGroup } from './projects/project-list';
import { WorkProjectEditor } from './projects/project-editor';
import { WorkProjectOverview } from './projects/project-overview';
import { WorkExecutorMark } from './sessions/executor-mark';
import { WorkRunStatusIcon } from './tasks/stage-mark';
import { WorkOrchestration } from './projects/automation';
import { WorkModelPicker } from './sessions/model-picker';
import { WorkAttachmentTile } from './sessions/attachment';
import { workResultRows, WorkResultsPanel } from './components/results';
import { revealLocalFile } from '../shared/services/local-file-reveal';
import { WorkTaskViewsMenu } from './tasks/task-toolbar';
import { canCompleteTask, revealWorkTaskSection } from './tasks/task-document';
import type { WorkTaskMenuAction } from './tasks/task-row';
import styles from './work.module.scss';

const unassignedProject: WorkProject = { id: 'unassigned', name: '未分配项目', directory: '', createdAt: 0 };
const auxiliaryViewLabels = { sessions: '执行记录' } as const;
const filters = [['all', '全部会话'], ['active', '进行中'], ['attention', '需关注'], ['done', '已完成']] as const;
const projectTabs = [{ value: 'items', label: '任务' }, { value: 'overview', label: '概览' },
  { value: 'sessions', label: '执行' }, { value: 'results', label: '成果' }] as const;
const DEFAULT_SIDEBAR_WIDTH = 236;
const MIN_SIDEBAR_WIDTH = 200;
const MAX_SIDEBAR_WIDTH = 300;
const SIDEBAR_CONTENT_RESERVE = 520;
type WorkMenuAction = WorkTaskMenuAction & { danger?: boolean; group?: 'open' | 'edit' | 'organize' | 'copy' | 'delete' };
const deleteCopy = {
  project: { label: '项目', detail: '执行会话、交付记录和本地文件会保留。' },
  goal: { label: '目标', detail: '执行会话、交付记录和本地文件会保留。' },
  item: { label: '任务', detail: '任务将从项目和任务列表移除。关联的执行会话、回执和文件会保留。' },
  importedTask: { label: '任务', detail: '任务将从本客户端的事项中移除。原始会话和文件会保留，可以通过「导入 / 同步」重新添加。' },
};
const beingTaskActions = {
  backlog: { label: '让 Being 梳理任务', draft: (task: string) => `帮我理一理 ${task} 要做什么，做到什么样就算好。` },
  todo: { label: '让 Being 安排执行', draft: (task: string) => `开始做 ${task} 吧。` },
  in_progress: { label: '让 Being 查看进度', draft: (task: string) => `帮我看看 ${task} 现在做到哪了。` },
  review: { label: '让 Being 评估结果', draft: (task: string) => `帮我看看 ${task} 做好的结果，符合之前说的要求吗？` },
  blocked: { label: '让 Being 排查阻塞', draft: (task: string) => `帮我看看 ${task} 卡在哪儿了，接下来怎么办？` },
  done: { label: '让 Being 总结交付', draft: (task: string) => `帮我看看 ${task} 最后做成了什么。` },
  cancelled: { label: '让 Being 回顾取消', draft: (task: string) => `说说 ${task} 取消前做了哪些事。` },
} satisfies Record<WorkStage, { label: string; draft: (task: string) => string }>;
const WorkTurn = memo(function WorkTurn({ task, steps, request, detail, endpoint, onPlace }: { task: SceneTask; steps: SubagentStep[]; request?: string; detail: boolean; endpoint: string; onPlace: (target: PlaceTarget) => void }) {
  const outcomes = new Map(steps.filter(step => step.kind === 'tool-result').map(step => [step.callId, step]));
  const lastToolIndex = steps.map(step => step.kind).lastIndexOf('tool');
  const codex = task.executor === 'codex';
  const firstUserIndex = codex ? steps.findIndex(step => step.kind === 'started') : -1;
  const active = isActiveTaskStatus(task.status);
  const statusUnknown = task.status === 'unknown';
  const renderLocalImage = useCallback((reference: string, alt: string) => {
    const path = task.workdir && !/^(?:[\\/]|[a-z]:[\\/]|~\/)/i.test(reference) ? `${task.workdir.replace(/[\\/]$/, '')}/${reference}` : reference;
    return <WorkAttachmentTile source={{ type: 'localImage', path, name: alt || reference.split(/[\\/]/).pop()! }} endpoint={endpoint} inline />;
  }, [task.workdir, endpoint]);
  const userMessage = (text?: string, attachments: NonNullable<SubagentStep['attachments']> = [], key?: string | number) => (
    <div key={key} className={styles.userMessage} aria-label="你的消息">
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
    if (task.status === 'running' && !outcome) pendingTool = entry;
    return entry;
  });
  const status: Run['status'] = statusUnknown ? 'waiting' : pendingTool ? 'working' : task.status === 'running' ? 'thinking' : task.status === 'queued' ? 'queued'
    : task.status === 'done' ? 'done' : task.status === 'cancelled' || task.status === 'interrupted' ? 'stopped' : 'error';
  const activity = (entries: ActivityEntry[], key: string | number, settledBlock = false, showDuration = true) => <ChatActivity key={`activity-${key}`} showDuration={showDuration} run={{
    kind: 'run', id: task.id, start: task.createdAt, end: settledBlock || (!active && !statusUnknown) ? task.endedAt || steps.at(-1)?.at || task.createdAt : undefined,
    label: pendingTool ? `正在执行 ${pendingTool.arg || pendingTool.name || '工具'}` : task.status === 'running' ? '思考中' : workStatus[task.status],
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
        : <div key={precedingMessage} className={styles.assistantMessage} aria-label="Subagent 的消息"><ChatMessageMarkdown content={reply} className={styles.bubble} onPlace={onPlace} renderLocalImage={renderLocalImage} /></div>);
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
    {!active && !statusUnknown && task.status !== 'done' && !task.error && <p className={styles.hint}>{workStatus[task.status]}</p>}
    {detail && !active && !statusUnknown && !steps.some(step => step.kind === 'message') && <p className={styles.hint}>本轮没有回复，可以继续发送消息。</p>}
  </>;
  return <LocalFileDirectory.Provider value={task.workdir}>
    <article className={styles.turn} aria-label="对话轮次" data-turn-id={task.id} tabIndex={-1}>
      {userMessage(request, codex ? steps[firstUserIndex]?.attachments : steps.flatMap(step => step.attachments || []))}
      {codex ? <div className={styles.codexHistory}>{messages}{notice}</div>
        : <div className={styles.assistantMessage} aria-label="Subagent 的消息">{messages}{notice}</div>}
    </article>
  </LocalFileDirectory.Provider>;
}, (previous, next) => previous.steps === next.steps && previous.request === next.request && previous.detail === next.detail && previous.endpoint === next.endpoint && previous.onPlace === next.onPlace && JSON.stringify(previous.task) === JSON.stringify(next.task));

function groupProjectTasks(projects: WorkProject[], items: WorkItem[]) {
  return projects.map(project => {
    const tasks = items.filter(item => (item.projectId || 'unassigned') === project.id);
    return { ...project, items: tasks, total: tasks.length };
  });
}

export function Work({ app }: { app: AppModel }) {
  const workSendKeys = shortcutKeys('sendWork', useShortcutBindings());
  useKeyboard(event => {
    const input = event.target;
    if (!(input instanceof HTMLElement) || !input.matches('#work-message:is(textarea:not(:disabled), [contenteditable="true"])') ||
        document.querySelector('dialog[open]')) return;
    dispatchShortcuts(event, { sendWork: () => { input.closest('form')?.requestSubmit(); } });
  });
  const work = useModel(app.work);
  const palette = app.desktopPalette;
  const workTheme = useMemo(() => readableWorkTheme(palette), [palette]);
  const openPlace = useCallback(({ view, id, resultId }: PlaceTarget) => {
    if (view === 'work') app.openWork(id, false, resultId);
    else app.navigate(view, id);
  }, [app]);
  const rootRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [preferredSidebarWidth, resizeSidebar] = usePanelWidth('work-navigation', DEFAULT_SIDEBAR_WIDTH);
  const [workWidth, setWorkWidth] = useState(Infinity);
  const [sidebarOverlay, setSidebarOverlay] = useState(false);
  const [sidebarSearchOpen, setSidebarSearchOpen] = useState(false);
  const [sidebarSearch, setSidebarSearch] = useState('');
  const sidebarSearchInput = useRef<HTMLInputElement>(null);
  const [searchHistoryError, setSearchHistoryError] = useState(false);
  const [searchResult, setSearchResult] = useState<{ id: string; filePath?: string }>();
  const clearSearchResult = () => setSearchResult(undefined);
  const previewResultFile = useContext(LocalFileAction);
  const [orchestration, setOrchestration] = useState<{ projectId: string; endpoint: string; targetId?: string }>();
  const [taskToolbarHost, setTaskToolbarHost] = useState<HTMLDivElement | null>(null);
  const [taskPeek, setTaskPeek] = useState<{ endpoint: string; projectId: string; itemId: string; expanded?: boolean }>();
  const [editTaskProperty, setEditTaskProperty] = useState<{ itemId: string; field: 'goals' | 'projectId' }>();
  const [projectInspector, setProjectInspector] = useState<{ projectId: string; open: boolean }>();
  const [stopConfirm, setStopConfirm] = useState<{ endpoint: string; target: SessionRunTarget; title: string }>();
  const [renamingProject, setRenamingProject] = useState<{ endpoint: string; project: WorkProject }>();
  const [projectEditor, setProjectEditor] = useState<{ endpoint: string; goalId?: string; directoryRequired?: boolean }>();
  const allThreads = work.threads;
  const projectEntries = useMemo(() => workTaskList(work.snapshot, allThreads, true), [work.snapshot, allThreads]);
  const listedTasks = useMemo(() => projectEntries.filter(row => !row.id.startsWith('agent_')), [projectEntries]);
  const taskScope = work.taskScopeId;
  const taskView = work.taskView;
  const scopedTasks = useMemo(() => taskScope ? projectEntries.filter(row => taskProjectId(row) === taskScope) : listedTasks,
    [listedTasks, projectEntries, taskScope]);
  const savedTaskSettings = work.savedTaskSettings;
  const matchingTasks = useMemo(() => {
    const now = new Date();
    const inView = savedTaskSettings ? matchTaskView(scopedTasks, savedTaskSettings, work.projects, now) : scopedTasks;
    return matchTaskView(inView, taskView, work.projects, now);
  }, [scopedTasks, taskView, savedTaskSettings, work.projects]);
  const selected = work.selected;
  const selectedItem = work.item;
  const sessionTask = !selectedItem && work.itemId ? projectEntries.find(row => row.id === work.itemId) : undefined;
  const selectedTask = selectedItem || sessionTask;
  const itemRun = selectedItem?.activeRun?.taskId || selectedItem?.runIds.at(-1);
  const selectedProjectId = selectedTask ? selectedTask.projectId || 'unassigned' : selected ? selected.tasks[0].projectId || 'unassigned' : '';
  const managing = work.panel !== 'sessions' && !work.importing;
  const goalView = work.panel === 'goals' && !work.importing;
  const goalDetails = goalView ? work.goal : undefined;
  const resultsView = work.panel === 'results';
  const attentionView = work.panel === 'attention' && !work.importing;
  const attentionQueue = useWorkAttention(work, app.api);
  const attentionCount = attentionQueue.groups?.all.length ?? 0;
  const attentionById = useMemo(() => new Map(attentionQueue.groups?.all.map(item => [item.id, item])), [attentionQueue.groups?.all]);
  const rowRuns = useMemo(() => {
    const runs = new Map(work.snapshot?.tasks.map(task => [task.id, task]));
    for (const thread of allThreads) runs.set(thread.id, thread.tasks.at(-1)!);
    return runs;
  }, [work.snapshot?.tasks, allThreads]);
  const goalContext = goalView ? work.goal : resultsView || attentionView || work.importing ? undefined
    : work.goalForProject(work.creating ? work.newProjectId : selectedProjectId || work.projectId);
  const hasStructuredPlan = !!(goalContext || selectedItem?.goal || selectedItem?.specification || selectedItem?.acceptanceCriteria?.length);
  const managedChat = managing && !!selectedItem && !!selected;
  const availableSidebarWidth = workWidth - SIDEBAR_CONTENT_RESERVE;
  const compact = availableSidebarWidth < MIN_SIDEBAR_WIDTH;
  const sidebarWidth = Math.max(MIN_SIDEBAR_WIDTH, Math.min(
    preferredSidebarWidth, compact ? DEFAULT_SIDEBAR_WIDTH : availableSidebarWidth, MAX_SIDEBAR_WIDTH,
  ));
  const sidebarOpen = compact ? sidebarOverlay : !work.sidebarCollapsed;
  const mainWidth = workWidth - (sidebarOpen && !compact ? sidebarWidth : 0);
  useLayoutEffect(() => {
    if (sidebarOpen && sidebarSearchOpen) sidebarSearchInput.current?.focus({ preventScroll: true });
  }, [sidebarOpen, sidebarSearchOpen]);
  const [workActionsOpen, setWorkActionsOpen] = useState(false);
  const savedViewClickTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(savedViewClickTimer.current), [compact, sidebarOpen]);
  useLayoutEffect(() => {
    const root = rootRef.current!;
    const panel = root.parentElement!;
    // Choose the final layout once. The sidebar can then move with the split
    // instead of flashing as an overlay halfway through the resize.
    const measure = () => setWorkWidth(Number(panel.dataset.drawerTargetWidth) || root.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    window.addEventListener('beings:drawer-motion', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('beings:drawer-motion', measure);
    };
  }, []);
  useLayoutEffect(() => {
    if (!sidebarOverlay) return;
    if (!compact) { setSidebarOverlay(false); return; }
    const frame = requestAnimationFrame(() => {
      if (!sidebarRef.current?.contains(document.activeElement)) sidebarRef.current?.querySelector('button')?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [compact, sidebarOverlay]);
  const dismissSidebar = () => {
    window.clearTimeout(savedViewClickTimer.current);
    setSidebarOverlay(false);
    sidebarToggle.current?.focus();
  };
  const navigateSidebar = (action: () => void) => {
    window.clearTimeout(savedViewClickTimer.current);
    action();
    if (compact && sidebarOverlay) {
      setSidebarOverlay(false);
      headingRef.current?.focus();
    }
  };
  const endpoint = app.snapshot?.settings.endpoint || '';
  const openProjectEditor = (goalId?: string) => setProjectEditor({ endpoint, goalId });
  const attachProjectDirectory = (id: string) => void work.attachProjectDirectory(app.api, id).catch(app.toastError);
  const menuRef = useRef<HTMLDivElement>(null);
  const [contextMenu, setContextMenu] = useState<{
    label: string; title: string; groups: WorkMenuAction[][]; opener: HTMLButtonElement; point?: { x: number; y: number }; openedAt: number;
  }>();
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [viewNaming, setViewNaming] = useState<{ rename: string; name: string; inline: boolean; error?: string }>();
  const [viewDeleting, setViewDeleting] = useState<{ view: SavedTaskView; error?: string }>();
  const draggedView = useRef('');
  const [viewDrop, setViewDrop] = useState<{ id: string; after: boolean }>();
  const clearViewDrag = () => { draggedView.current = ''; setViewDrop(undefined); };
  const finishViewRename = (id: string) => {
    setViewNaming(undefined);
    requestAnimationFrame(() => rootRef.current?.querySelector<HTMLButtonElement>(`[data-saved-view-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true }));
  };
  const saveViewName = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!viewNaming) return;
    try {
      work.renameSavedTaskView(viewNaming.rename, String(new FormData(event.currentTarget).get('name') ?? ''));
      finishViewRename(viewNaming.rename);
    } catch (error) { setViewNaming({ ...viewNaming, error: (error as Error).message }); }
  };
  const [deleting, setDeleting] = useState<{ kind: keyof typeof deleteCopy; id: string; title: string; endpoint: string; removeRelated: boolean }>();
  const deletion = deleting && deleteCopy[deleting.kind];
  const linkedProjects = deleting?.kind === 'goal' ? work.projects.filter(project => project.goalId === deleting.id) : [];
  const relatedProjectIds = new Set(deleting?.kind === 'project' ? [deleting.id] : linkedProjects.map(project => project.id));
  const relatedTaskCount = relatedProjectIds.size ? work.snapshot?.items?.filter(item => relatedProjectIds.has(item.projectId)).length || 0 : 0;
  const deleteOption = linkedProjects.length ? '同时删除关联的项目和任务' : relatedTaskCount ? '同时删除项目下的任务' : '';
  const deleteImpact = linkedProjects.length
    ? deleting?.removeRelated
      ? `${linkedProjects.length} 个关联项目和 ${relatedTaskCount} 项任务也将删除。`
      : `${linkedProjects.length} 个关联项目会解除关联，项目和任务会保留。`
    : relatedTaskCount && (deleting?.removeRelated
      ? `${relatedTaskCount} 项任务也将删除。` : `${relatedTaskCount} 项任务将移到「未分配项目」。`);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  useMenuDismiss(contextMenuOpen, menuRef, () => setContextMenuOpen(false), event => {
    if (contextMenu && event.timeStamp > contextMenu.openedAt && event.target instanceof Node && event.target.contains(contextMenu.opener)) {
      setContextMenuOpen(false);
    }
  });
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu || !contextMenu) return;
    if (!contextMenuOpen) {
      if (menu.matches(':popover-open')) menu.hidePopover();
      return;
    }
    if (!menu.matches(':popover-open')) menu.showPopover();
    delete menu.dataset.columns;
    if (menu.offsetHeight > innerHeight - 16) menu.dataset.columns = '';
    positionActionMenu(contextMenu.opener, menu, contextMenu.point);
    const focus = contextMenu.point ? menu : menu.querySelector('button') ?? menu;
    focus.focus({ preventScroll: true });
  }, [contextMenu, contextMenuOpen]);
  const menuProps = (label: string, title: string, actions: () => WorkMenuAction[]) => {
    const open = (event: MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>) => {
      window.clearTimeout(savedViewClickTimer.current);
      event.preventDefault();
      event.stopPropagation();
      const opener = event.currentTarget;
      const point = event.type === 'contextmenu' && 'clientX' in event && (event.clientX !== 0 || event.clientY !== 0)
        ? { x: event.clientX, y: event.clientY } : undefined;
      const groups: WorkMenuAction[][] = [];
      for (const action of actions()) {
        const group = groups.at(-1);
        if (group && group[0].group === action.group && group[0].danger === action.danger) group.push(action);
        else groups.push([action]);
      }
      setContextMenu({ label, title, groups, opener, point, openedAt: event.timeStamp });
      setContextMenuOpen(true);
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
  const confirmDelete = (kind: keyof typeof deleteCopy, id: string, title: string) => {
    setDeleteError('');
    setDeleting({ kind, id, title, endpoint, removeRelated: false });
  };
  const projectMenuProps = (project: WorkProject, fromSidebar = false, extra: WorkTaskMenuAction[] = []) =>
    menuProps('项目操作', project.name, () => {
      const open = () => work.selectProject(project.id);
      const actions: WorkMenuAction[] = [
        { label: '打开项目', icon: project.id === 'unassigned' ? 'task' : 'project', run: () => navigateSidebar(open) },
      ];
      if (fromSidebar && project.id !== unassignedProject.id) {
        const current = collectionHeading && !work.projectOverview && !work.savedTaskView && !work.taskViewDraft && work.projectId === project.id;
        const showInspector = !(current && inspectorOpen && !peeking);
        actions.push(
          { label: '项目概览', icon: 'project', run: () => navigateSidebar(() => work.openProject(project.id)) },
          { label: showInspector ? '查看项目检视栏' : '关闭项目检视栏', icon: 'panel-left', run: () => navigateSidebar(() => {
            if (!current || peeking) work.selectProject(project.id);
            setProjectInspector({ projectId: project.id, open: showInspector });
          }) },
        );
      }
      if (fromSidebar) {
        actions.push({ label: '让 Being 安排', icon: 'conversation', run: () => void delegate(project) });
        if (project.id === unassignedProject.id) actions.push({ label: '执行记录', icon: 'time',
          run: () => navigateSidebar(() => work.openProjectPanel('sessions', project.id)) });
        else actions.push({ label: '任务编排', icon: 'workflow',
          run: () => navigateSidebar(() => setOrchestration({ projectId: project.id, endpoint })) });
      }
      actions.push(...extra);
      if (project.directory) actions.push({ label: '复制项目路径', icon: 'copy', run: () => copy(project.directory, '项目路径') });
      else if (project.id !== 'unassigned') actions.push({ label: '关联文件夹', icon: 'folder', run: () => attachProjectDirectory(project.id) });
      if (project.id !== 'unassigned') actions.push({ label: '重命名项目', icon: 'edit', run: () => setRenamingProject({ endpoint, project }) });
      if (project.id !== 'unassigned') actions.push({ label: '删除项目', icon: 'delete', danger: true,
        run: () => confirmDelete('project', project.id, project.name) });
      return actions;
    });
  const goalMenuProps = (goal: WorkGoal) => menuProps('目标操作', goal.title, () => [
    { label: '打开目标', icon: 'goal', run: () => work.openGoals(goal.id) },
    { label: '编辑目标', icon: 'edit', run: () => work.editGoal(goal) },
    { label: '删除目标', icon: 'delete', danger: true, run: () => confirmDelete('goal', goal.id, goal.title) },
  ]);
  const taskMenuProps = (item: WorkItem, actions: WorkTaskMenuAction[] = []) => menuProps('任务操作', item.title, () => {
    const open = () => navigateSidebar(() => {
      setTaskPeek(undefined);
      work.select(item.id);
    });
    const property = (field: 'goals' | 'projectId') => {
      open();
      setEditTaskProperty({ itemId: item.id, field });
    };
    const rows: WorkMenuAction[] = [
      { label: item.stage === 'blocked' ? beingTaskActions.blocked.label : '与 Being 讨论',
        icon: 'conversation', group: 'open', run: () => void app.run(() => discussItem(item)) },
    ];
    const runId = item.activeRun?.taskId || item.runIds.at(-1);
    const run = runId ? work.snapshot?.tasks.find(task => task.id === runId)
      ?? allThreads.find(thread => thread.id === runId)?.tasks[0] : undefined;
    if (run && !run.nativeOpen?.target) rows.push({ label: '打开执行对话', icon: 'conversation', group: 'open',
      run: () => navigateSidebar(() => work.select(run.id)) });
    if (item.runIds.length) rows.push({ label: '查看任务的执行会话', icon: 'time', group: 'open',
      run: () => navigateSidebar(() => work.openTaskSessions(item)) });
    if (run?.nativeOpen) rows.push({ label: run.nativeOpen.label, icon: run.nativeOpen.target ? 'conversation' : 'open', group: 'open',
      run: () => void app.run(() => work.openNativeSession(run.id)) });
    rows.push({ label: '高级执行设置', icon: 'settings', group: 'open',
      run: () => {
        if (work.itemId !== item.id || work.selectedId) open();
        revealWorkTaskSection(work, 'task-workflow');
      } });
    const reopen = item.stage === 'done' || item.stage === 'cancelled';
    if (reopen || canCompleteTask(item)) rows.push({
      label: reopen ? '重开任务' : '完成任务', icon: reopen ? 'refresh' : 'check', group: 'edit',
      run: () => void app.run(() => work.moveItems([item.id], reopen ? 'todo' : 'done')),
    });
    rows.push(
      { label: '编辑任务要求', icon: 'edit', group: 'edit', run: () => {
        open();
        work.editTaskRequirements(item);
        requestAnimationFrame(() => {
          if (work.itemId === item.id) document.querySelector<HTMLElement>('#work-item-details [data-current-requirements]')?.focus();
        });
      } },
    );
    if (!item.projectId && !item.parentId && !item.workspace && work.projects.length)
      rows.push({ label: '分配到项目', icon: 'project', group: 'organize', run: () => property('projectId') });
    if (work.goals.length) rows.push({ label: '关联目标', icon: 'goal', group: 'organize', run: () => property('goals') });
    rows.push(
      ...actions.map(action => ({ ...action, group: 'organize' as const })),
      { label: '复制任务 ID', icon: 'copy', group: 'copy', run: () => copy(item.id, '任务 ID') },
      { label: '删除任务', icon: 'delete', group: 'delete', danger: true, run: () => confirmDelete('item', item.id, item.title) },
    );
    return rows;
  });
  const sessionMenuProps = (id: string, title: string) => menuProps('会话操作', title, () => {
    const run = rowRuns.get(id);
    const actions: WorkMenuAction[] = [
      { label: '打开执行记录', icon: 'open', run: () => navigateSidebar(() => work.select(id)) },
    ];
    if (run && workSessionStages[run.status] === 'blocked') actions.push({
      label: beingTaskActions.blocked.label, icon: 'conversation', run: () => void app.run(() => discussSession(title, run)),
    });
    actions.push(
      { label: '复制链接', icon: 'copy', run: () => copy(`beings://work/${id}`, '会话链接') },
      { label: '复制会话 ID', icon: 'copy', run: () => copy(id, '会话 ID') },
    );
    if (work.snapshot?.importedTaskIds?.includes(id)) actions.push({
      label: '删除任务', icon: 'delete', danger: true, run: () => confirmDelete('importedTask', id, title),
    });
    return actions;
  });

  async function deleteEntry() {
    if (!deleting || deleting.endpoint !== endpoint || deleteBusy) return;
    setDeleteBusy(true);
    setDeleteError('');
    try {
      await work.deleteEntry(deleting.kind, deleting.id, !!deleteOption && deleting.removeRelated);
      setDeleting(undefined);
      requestAnimationFrame(() => headingRef.current?.focus({ preventScroll: true }));
    } catch (error) { setDeleteError((error as Error).message); }
    finally { setDeleteBusy(false); }
  }
  useEffect(() => {
    work.configure(endpoint);
    setEditTaskProperty(undefined);
    setContextMenu(undefined);
    setContextMenuOpen(false);
    setViewNaming(undefined);
    setViewDeleting(undefined);
    setSidebarSearchOpen(false);
    setSidebarSearch('');
    setSearchResult(undefined);
    setDeleting(undefined);
    setProjectEditor(undefined);
    setRenamingProject(undefined);
    setStopConfirm(undefined);
    void work.refresh();
    return work.watch(app.api);
  }, [work, app.api, endpoint]);
  const scopedSessionItem = work.snapshot?.items?.find(item => item.id === work.sessionItemScope);
  const threads = useMemo(() => allThreads.filter(thread => scopedSessionItem ? scopedSessionItem.runIds.includes(thread.id)
    : !work.projectId || (work.projectId === 'unassigned' ? !thread.tasks[0].projectId : thread.tasks[0].projectId === work.projectId)),
  [allThreads, work.projectId, scopedSessionItem]);
  const project = work.project;
  const navigationError = work.snapshot && !work.loading && work.selectedId && !selected ? '此事项会话不存在或未同步，请通过「导入 / 同步」检查。' : '';
  const workError = work.error || work.syncError || navigationError;
  const hasSnapshot = !!work.snapshot;
  const awaitingFirstRead = !!endpoint && !hasSnapshot && !workError && !attentionQueue.offline;
  const projectGroups = useMemo(() => groupProjectTasks([unassignedProject, ...work.projects], projectEntries), [work.projects, projectEntries]);
  const goalProjects = useMemo(() => goalDetails ? groupProjectTasks(work.projects, work.snapshot?.items || []) : [], [goalDetails, work.projects, work.snapshot?.items]);
  const latest = selected?.tasks.at(-1);
  const groups = useMemo(() => filters.slice(1).map(([key, label]) => ({ key, label, threads: threads.filter(thread => {
    const task = thread.tasks.at(-1)!;
    return key === 'active' ? isActiveTaskStatus(task.status) : key === 'done' ? task.status === 'done' : !isActiveTaskStatus(task.status) && task.status !== 'done';
  }) })), [threads]);
  const sessionFiltered = work.filter !== 'all';
  const visible = work.filter === 'all' ? threads : groups.find(group => group.key === work.filter)?.threads || [];
  const filterLabel = project?.name || (work.projectId === 'unassigned' ? '未分配项目' : filters.find(([key]) => key === work.filter)?.[1] || '全部工作');
  const headingExecutor = latest ? latest.executor || 'internal' : undefined;
  const title = selectedTask?.title || selected?.tasks[0].brief?.split('\n')[0] || '子智能体工作';
  const parentProject = work.projects.find(row => row.id === (work.creating ? work.newProjectId : selectedProjectId));
  const parentItem = selectedItem?.parentId ? work.snapshot?.items?.find(row => row.id === selectedItem.parentId) : undefined;
  const contextProject = parentProject || (!selectedProjectId && !work.creating ? project : undefined);
  const taskOverview = work.panel === 'items' && !work.importing && !work.itemId;
  const previewOrigin = !!selectedTask && !work.selectedId && !work.importing && work.panel === 'items' &&
    taskPeek?.itemId === selectedTask.id && taskPeek.endpoint === endpoint && taskPeek.projectId === work.projectId;
  const peeking = previewOrigin && !taskPeek?.expanded;
  const fullTask = work.panel === 'items' && !peeking && !work.selectedId ? selectedTask : undefined;
  const previewTask = (itemId: string, remember = !peeking) => {
    if (work.deferTaskViewNavigation(() => previewTask(itemId, remember))) return;
    setTaskPeek({ endpoint, projectId: work.projectId, itemId });
    work.openTask(itemId, remember);
  };
  const openSidebarTask = (item: WorkItem) => navigateSidebar(() => {
    if (work.panel === 'items' && !work.importing && !work.selectedId) previewTask(item.id);
    else {
      setTaskPeek(undefined);
      work.openTask(item.id);
    }
  });
  useEffect(() => {
    if (taskPeek && (taskPeek.endpoint !== endpoint || (taskPeek.itemId !== work.itemId && taskPeek.itemId !== selected?.id))) setTaskPeek(undefined);
  }, [taskPeek, endpoint, work.itemId, selected?.id]);
  useEffect(() => {
    if (editTaskProperty && editTaskProperty.itemId !== work.itemId) setEditTaskProperty(undefined);
  }, [editTaskProperty, work.itemId]);
  const collectionHeading = taskOverview || peeking;
  const sidebarLocation = !work.importing && !work.creating && !work.taskViewDraft ? work.sidebarLocation : undefined;
  const searchValue = sidebarOpen && sidebarSearchOpen ? sidebarSearch.trim() : '';
  const canSearchHistory = sidebarOpen && !!searchValue && !!work.earlierResultsCursor;
  useEffect(() => {
    setSearchHistoryError(false);
    if (!canSearchHistory) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        while (active && work.endpoint === endpoint && work.earlierResultsCursor) await work.loadEarlierResults();
      } catch {
        if (active) setSearchHistoryError(true);
      }
    }, 180);
    return () => { active = false; window.clearTimeout(timer); };
  }, [canSearchHistory, endpoint, searchValue, work]);
  useEffect(() => {
    if ((!resultsView || work.projectId || work.importing) && searchResult) clearSearchResult();
  }, [resultsView, work.projectId, work.importing, searchResult]);
  const openSearchHit = (open: () => void) => {
    if (work.deferTaskViewNavigation(() => openSearchHit(open))) return;
    navigateSidebar(open);
  };
  const clearSearch = () => { setSidebarSearch(''); sidebarSearchInput.current?.focus(); };
  const applySearch = () => {
    work.setTaskView({ search: searchValue });
    if (sidebarOverlay) dismissSidebar();
    else sidebarSearchInput.current?.focus({ preventScroll: true });
  };
  const searchAction = work.taskViewDraft ? { label: '用作视图关键词', run: applySearch }
    : collectionHeading && !work.projectOverview ? { label: '在当前任务列表中筛选', run: applySearch } : undefined;
  const pinnedTaskViews = work.savedTaskViews.filter(view => view.pinned);
  const hasSidebarViews = pinnedTaskViews.length > 0 || work.pinnedViews.length > 0;
  const activeView = collectionHeading ? work.savedTaskView : undefined;
  const renameView = (view: SavedTaskView, inline: boolean) => {
    window.clearTimeout(savedViewClickTimer.current);
    setViewNaming({ rename: view.id, name: view.name, inline });
  };
  const savedViewMenu = (view: SavedTaskView, inline: boolean) => menuProps('视图操作', view.name, () => [
    { label: '编辑', icon: 'edit', run: () => navigateSidebar(() => work.startTaskView('edit', view)) },
    { label: '重命名', icon: 'edit', run: () => renameView(view, inline) },
    { label: '复制视图', icon: 'copy', run: () => navigateSidebar(() => work.startTaskView('copy', view)) },
    { label: view.pinned ? '取消固定' : '固定到侧栏', icon: 'pin', run: () => {
      try { work.toggleSavedTaskView(view.id); } catch (error) { app.toastError(error); }
    } },
    { label: '删除视图', icon: 'delete', danger: true, run: () => setViewDeleting({ view }) },
  ]);
  const projectPage = project && !work.savedTaskView && !work.taskViewDraft && !work.importing && !work.creating && !work.selectedId && !work.sessionItemScope
    && (collectionHeading || resultsView || work.panel === 'sessions') ? project : undefined;
  const inspectorOpen = !!project && projectInspector?.projectId === project.id && projectInspector.open;
  const collectionTitle = project?.name || (work.projectId === 'unassigned' ? '未分配项目' : '全部任务');
  const ancestors: WorkAncestor[] = [];
  if (goalView && work.goalId) ancestors.push({ kind: 'goal', id: '', title: '目标' });
  else if (!work.importing && (selectedTask || selected || work.creating || projectPage)) {
    const owningProject = projectPage || (peeking ? undefined : parentProject);
    const owningGoal = work.goalForProject(owningProject?.id);
    if (owningGoal) ancestors.push({ kind: 'goal', id: owningGoal.id, title: owningGoal.title });
    if (owningProject && !projectPage) ancestors.push({ kind: 'project', id: owningProject.id, title: owningProject.name });
    else if (!peeking && selectedTask && !selectedTask.projectId) ancestors.push({ kind: 'project', id: 'unassigned', title: '未分配项目' });
    const parents: WorkAncestor[] = [];
    for (let parent = peeking ? undefined : parentItem; parent; parent = work.snapshot?.items?.find(row => row.id === parent?.parentId)) {
      parents.push({ kind: 'task', id: parent.id, title: parent.title });
    }
    ancestors.push(...parents.reverse());
    if (selectedItem && managedChat) ancestors.push({ kind: 'task', id: selectedItem.id, title: selectedItem.title });
  }
  const sidebarSavedView = sidebarLocation?.panel === 'items'
    ? pinnedTaskViews.find(view => view.id === sidebarLocation.activeSavedTaskView) : undefined;
  const activeProjectId = sidebarLocation && !sidebarLocation.activeSavedTaskView
    && ['items', 'sessions', 'results'].includes(sidebarLocation.panel)
    ? sidebarLocation.projectId : '';
  const allTasksSelected = sidebarLocation?.panel === 'items' && !sidebarLocation.activeSavedTaskView && !activeProjectId;
  const overview = !selected && !work.creating && !work.importing && !managing;
  const paneTitle = work.taskViewDraft ? work.taskViewDraft.viewId ? '编辑视图' : '新建视图' : work.importing ? '导入 / 同步' : managedChat ? '执行对话' : selectedTask || selected ? title
    : work.creating ? '新建执行会话' : attentionView ? '待你处理' : goalView ? work.goal?.title || '目标' : projectPage ? projectPage.name : resultsView ? '成果'
    : work.itemId ? '任务详情' : work.selectedId ? '执行记录'
    : taskOverview ? collectionTitle : overview ? '执行记录' : filterLabel;
  const linkedItem = !selectedItem && selected ? work.snapshot?.items?.find(item => item.runIds.includes(selected.id)) : undefined;
  const conversationItem = selectedItem || linkedItem;
  const nativeSession = selected?.tasks.find(task => task.id === work.selectedId) ?? selected?.tasks[0]
    ?? work.snapshot?.tasks.find(task => task.id === itemRun);
  const composerRef = useRef<ComposerHandle>(null);
  const attachmentInput = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const followBottom = useRef(true);
  const conversationKey = work.creating ? 'new-session' : selected?.id;
  const viewKey = work.viewKey;
  const restoredScroll = useRef<{ view: string; elements: WeakSet<Element> }>(undefined);
  useLayoutEffect(() => {
    if (restoredScroll.current?.view !== viewKey) restoredScroll.current = { view: viewKey, elements: new WeakSet() };
    if (work.loading) return;
    const { elements } = restoredScroll.current;
    for (const node of detailRef.current?.querySelectorAll<HTMLElement>('[data-work-scroll]') || []) {
      if (elements.has(node) || peeking && node.closest('[data-work-under-peek]')) continue;
      const surface = node.dataset.workScroll;
      const saved = work.viewScroll.get(viewKey + ':' + surface);
      if (surface === 'conversation' && saved && work.detailLoading) continue;
      elements.add(node);
      if (saved || surface !== 'conversation') node.scrollTo(saved?.left || 0, saved?.top || 0);
    }
  }, [viewKey, work, work.loading, work.snapshot, work.detailLoading, work.details, peeking]);
  const historyAnchor = useRef<{ height: number; top: number } | undefined>(undefined);
  const focusedResult = useRef('');
  const conversation = work.conversation;
  const resultIndex = work.resultTurnId ? conversation.findIndex(row => row.task.id === work.resultTurnId) : -1;
  const defaultHistoryStart = Math.max(0, conversation.length - (selected && work.historyTurns.get(selected.id) || 20));
  const canRefreshSession = selected && (!managing || managedChat) && !work.importing && !work.creating;
  const refreshSession = () => void work.refresh({ session: true }).then(() => {
    if (work.selected?.id !== selected?.id) return;
    followBottom.current = true;
    if (work.resultTurnId) { work.resultTurnId = ''; work.changed(); }
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
  }).catch(app.toastError);
  const historyEnd = resultIndex < 0 ? conversation.length : Math.min(conversation.length, resultIndex + 20);
  const historyStart = resultIndex < 0 ? defaultHistoryStart : Math.max(0, Math.min(resultIndex, historyEnd - 20));
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const anchor = historyAnchor.current;
    if (el && anchor) { el.scrollTop = anchor.top + el.scrollHeight - anchor.height; historyAnchor.current = undefined; }
  }, [historyStart]);
  useLayoutEffect(() => {
    followBottom.current = !work.viewScroll.has(viewKey + ':conversation');
    if (!work.resultTurnId) composerRef.current?.focus();
  }, [conversationKey]);
  useLayoutEffect(() => {
    if (resultIndex >= 0 && focusedResult.current !== work.resultTurnId && !work.viewScroll.has(viewKey + ':conversation')) {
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
  }, [conversationKey, resultIndex, work.resultTurnId, work.details, work.sending]);
  const draft = work.creating ? work.newDraft : selected ? work.drafts[selected.id] || '' : '';
  const draftAttachments = work.draftAttachments;
  const addAttachments = (files: FileList) => {
    if (!files.length || work.sending) return;
    try { work.addDraftAttachments(Array.from(files)); }
    catch (error) { app.toastError(error); }
  };
  const currentProject = work.creating ? work.draftProject : work.projects.find(item => item.id === selected?.tasks[0].projectId);
  const sceneId = app.snapshot?.chatScene?.scene_id || '';
  const steering = latest?.status === 'running';
  const waitingForTurn = steering && work.currentAgent?.capabilities?.steer === false;
  const syncing = !work.creating && (!!work.syncError || latest?.status === 'unknown');
  const archiving = !work.creating && !syncing && hasStructuredPlan && selectedItem?.stage === 'in_progress' && latest && !isActiveTaskStatus(latest.status);
  const canSubmit = !work.sending && !archiving && (!!draft.trim() || draftAttachments.length > 0) &&
    (!draftAttachments.length || !!work.attachmentMode) && !waitingForTurn &&
    work.ready && (work.creating ? !!sceneId : !syncing && latest?.status !== 'queued');
  const workScope = [
    '事项；通过 portal_exec 的 @work 命令读取目标、项目、任务和执行记录',
    goalContext && `当前目标 ${goalContext.title}，用 @work goal ${goalContext.id} 读取`,
    contextProject && !goalView && `当前项目 ${contextProject.name}，项目 ID ${contextProject.id}${contextProject.directory ? `，工作目录 ${contextProject.directory}` : ''}`,
    work.itemId && `当前任务 ID ${work.itemId}`,
    selectedItem && `${selectedItem.title}，状态 ${workStages[selectedItem.stage]}`,
  ].filter(Boolean).join('；');
  const contextCount = !hasSnapshot ? undefined : taskOverview
    ? matchingTasks.length
    : goalView ? (goalDetails ? goalWork(goalDetails.id, work.projects, work.snapshot?.items || []).progress.total : work.goals.length)
    : attentionView ? attentionQueue.groups?.all.length : threads.length;
  useEffect(() => {
    if (app.view === 'work') app.workspace.scenes.update({
      status: workError || attentionQueue.offline ? 'error' : awaitingFirstRead ? 'loading' : 'ready', scope: workScope,
      count: contextCount,
    });
  }, [app, app.view, workScope, contextCount, workError, attentionQueue.offline, awaitingFirstRead]);
  const visibleWorkId = !work.importing && (selectedTask?.id || (goalView ? work.goal?.id : taskOverview ? project?.id : selected?.id));
  useEffect(() => {
    if (!visibleWorkId || app.view !== 'work' || !app.chatSplitVisible || !app.chatSource || app.chatLoading) return;
    const revision = new URL(app.chatSource).searchParams.get('revision');
    const type = 'beings:work-view';
    app.post({ type, revision, href: `beings://work/${visibleWorkId}#${isWorkProjectId(visibleWorkId) ? 'project' : 'read'}` });
    return () => app.post({ type, revision, href: '' });
  }, [app, app.view, app.chatSplitVisible, app.chatSource, app.chatLoading, visibleWorkId]);
  const planNewGoal = () => void app.run(() => app.draftWorkMessage('/work 我想达成的目标是：'));
  const delegate = (target?: WorkProject) => app.run(() => app.draftWorkMessage(target?.id === unassignedProject.id
    ? '/work 帮我创建一个不归入项目的任务：'
    : target ? `帮我在 ${workDraftLink(target.name, target.id, { kind: 'project' })} 创建一个任务：`
      : '/work 帮我创建一个任务：'));
  const openSource = (scene: string, seq?: number) => void app.run(() => app.changeChatSession("select", scene, seq));
  const planningTarget = selectedItem || (goalView ? work.goal : undefined);
  const planWithBeing = (target: WorkItem | WorkGoal) => {
    const reference = workDraftLink(target.title, target.id, { kind: 'plan' });
    return app.run(() => app.draftWorkMessage(target.id.startsWith('work_')
      ? `/work 请先为 ${reference} 起草办理方案，列出步骤和验收条件，等我确认后再办理。`
      : `/work 帮我为 ${reference} 安排执行步骤和验收。`));
  };
  const openCanvas = () => setOrchestration({ targetId: planningTarget?.id, projectId: contextProject?.id || '', endpoint });
  const discussSession = (title: string, run: SceneTask) => {
    const reference = workDraftLink(title, run.id);
    return app.draftWorkMessage(workSessionStages[run.status] === 'blocked'
      ? beingTaskActions.blocked.draft(reference) : `一起看看 ${reference} 的执行情况。`, run.sceneId);
  };
  const discussItem = (item: WorkItem) => {
    const { stage } = item;
    const { draft } = beingTaskActions[stage];
    const execution = stage === 'review' || stage === 'done' ? workReviewExecution(item) : item.executions?.at(-1);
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
  const discussGoal = (goal: WorkGoal, stage?: WorkStage) =>
    app.draftWorkMessage(`一起看看 ${workDraftLink(goal.title, goal.id)} ${stage ? `中「${workStages[stage]}」的任务` : '的进度'}。`)
    .catch(app.toastError);
  const sendResult = (result: WorkResult, title: string) => app.draftWorkMessage(
    `一起看看 ${workDraftLink(title, result.taskId, { kind: 'result', value: result.id })} 的${result.deliveryVersion ? `第 ${result.deliveryVersion} 版结果` : '结果'}。`, result.sceneId,
  );
  const taskListMenu = menuProps('全部任务操作', '全部任务', () => [
    { label: '让 Being 安排', icon: 'conversation', run: () => void delegate() },
  ]);
  const sessionListMenu = overview ? menuProps('执行记录操作', '执行记录', () => [
    ...(!project?.goalId ? [{ label: '新建执行会话', icon: 'add' as const, run: () => work.startNew(project?.id ?? '') }] : []),
    { label: (work.pinnedViews.includes('sessions') ? '取消固定' : '固定') + auxiliaryViewLabels.sessions, icon: 'pin',
      run: () => work.togglePinnedView('sessions') },
  ]) : undefined;
  const activeSessionMenu = selected && !work.importing ? menuProps('当前会话操作', title, () => {
    const actions: WorkMenuAction[] = [];
    if (canRefreshSession) actions.push({ label: '刷新会话状态', icon: 'refresh', run: () => {
      if (!work.refreshingSession) refreshSession();
    } });
    if (nativeSession?.nativeOpen && nativeSession.nativeOpen.target !== 'work') actions.push({
      label: nativeSession.nativeOpen.label, icon: nativeSession.nativeOpen.target ? 'conversation' : 'open',
      run: () => void app.run(() => work.openNativeSession(nativeSession.id)),
    });
    if (linkedItem) actions.push({ label: '打开所属任务', icon: 'open', run: () => work.select(linkedItem.id) });
    if (!selectedItem && conversationItem) actions.push({
      label: conversationItem.stage === 'blocked' ? beingTaskActions.blocked.label : '与 Being 讨论',
      icon: 'conversation', run: () => void app.run(() => discussItem(conversationItem)),
    });
    else if (!selectedItem && latest) actions.push({
      label: workSessionStages[latest.status] === 'blocked' ? beingTaskActions.blocked.label : '与 Being 一起看',
      icon: 'conversation', run: () => void app.run(() => discussSession(title, latest)),
    });
    if (work.snapshot?.importedTaskIds?.includes(selected.id)) actions.push({ label: '移除导入会话', icon: 'delete', danger: true,
      run: () => confirmDelete('importedTask', selected.id, title) });
    return actions;
  }) : undefined;
  const showSessionToolbar = selected && !work.creating && !work.importing && (!managing || managedChat);
  const sessionChat = (selected || work.creating) ? <div className={styles.sessionChat} data-composing={work.creating || undefined}>
    {showSessionToolbar && <div className={styles.sessionToolbar}>
      <div className={styles.sessionIdentity}>
        {latest && <span className={styles.sessionState} role="status" aria-label="实际运行状态">
          <WorkExecutorMark executor={latest.executor || 'internal'} showName />
          <span>{syncing ? '状态待核对' : workStatus[latest.status]}</span>
        </span>}
        {!conversationItem && <small>独立会话</small>}
        {work.awaitingStop && <span role="status">等待停止回执</span>}
        <div className={styles.sessionControls} role="group" aria-label="会话操作">
          {conversationItem && <WorkButton compact variant="secondary" onClick={() => work.select(conversationItem.id)}>打开所属任务</WorkButton>}
          {(work.syncError || syncing) && <WorkButton compact variant="secondary" onClick={refreshSession}>重新核对</WorkButton>}
          {latest && <details className={styles.standaloneSessionInfo}>
            <summary><span>会话信息</span><WorkIcon name="chevron-down" width="12" height="12" /></summary>
            <div className={styles.sessionInfoBody}>
              <dl>
                <dt>会话 ID</dt><dd>{selected.id}</dd>
                {(latest.workdir || currentProject?.directory) && <><dt>工作目录</dt><dd>{latest.workdir || currentProject?.directory}</dd></>}
              </dl>
              {conversation.length > 0 && <ol aria-label="运行历史">{conversation.map(({ task }, index) =>
                <li key={task.id}><WorkButton compact onClick={() => {
                  work.resultTurnId = task.id;
                  work.changed();
                }}>{'第 ' + (index + 1) + ' 轮 · ' + workStatus[task.status]}</WorkButton></li>)}
              </ol>}
            </div>
          </details>}
          {canRefreshSession && <WorkIconButton icon="refresh" compact label="刷新会话状态" pending={work.refreshingSession} onClick={refreshSession} />}
          {activeSessionMenu && <WorkIconButton icon="more" compact label="当前会话操作"
            {...activeSessionMenu} onClick={activeSessionMenu.onContextMenu} />}
        </div>
      </div>
    </div>}
    {!work.creating && <div className={styles.conversation} data-work-scroll="conversation" ref={scrollRef} onScroll={event => { const el = event.currentTarget; followBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
      <div className={styles.document}>
        {managedChat && selectedItem && <h2 className={styles.sessionTaskTitle}>{selectedItem.title}</h2>}
        {work.detailLoading && <p role="status" className={styles.hint}>正在读取对话…</p>}
        {historyStart > 0 && !work.resultTurnId && <button className={styles.loadHistory} onClick={() => {
          const el = scrollRef.current;
          historyAnchor.current = el ? { height: el.scrollHeight, top: el.scrollTop } : undefined;
          followBottom.current = false;
          if (selected) work.historyTurns.set(selected.id, (work.historyTurns.get(selected.id) || 20) + 20);
          work.changed();
        }}>显示更早的对话（还有 {historyStart} 轮）</button>}
        {conversation.slice(historyStart, historyEnd).map(({ task, steps }, index) => {
          const input = task.userMessage || steps.find(step => step.kind === 'started')?.input || task.brief;
          const firstRunId = historyStart + index === 0 ? selected?.id : undefined;
          return <WorkTurn key={task.id} task={task} steps={steps} request={workTurnRequest(input, conversationItem, firstRunId, work.goals)} detail={!work.detailLoading} endpoint={endpoint} onPlace={openPlace} />;
        })}
        {work.resultTurnId && <button className={styles.loadHistory} onClick={() => {
          work.resultTurnId = ''; followBottom.current = true; work.changed();
        }}>返回最近轮次</button>}
        {work.sending && (draft || draftAttachments.length > 0) && (!latest || !isActiveTaskStatus(latest.status)) && <div className={styles.turn}>{draft && <div className={styles.userMessage}><ChatMessageMarkdown sent content={draft} className={styles.bubble} onPlace={openPlace} /></div>}<div className={styles.progress} role="status"><StatusMark status="running" size={14} color="currentColor" fillOpacity={0} /><span>正在发送…</span></div></div>}
      </div>
    </div>}
    <div className={styles.composerDock}>
      {work.creating && <h2 className={styles.newConversation}>开始新对话</h2>}
      <div className={styles.composerFrame}>
        <div className={styles.composerContext}>
          {(currentProject || work.creating) && <WorkIcon name="project" width="14" height="14" />}
          {work.creating ? <select aria-label="会话项目" value={currentProject?.id || ''} disabled={work.sending} onChange={event => work.selectDraftProject(event.target.value)}>
            <option value="">独立会话</option>{work.draftProjects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
            : (currentProject || work.creating) && <span>{currentProject?.name || '尚未选择项目'}</span>}
          {!work.creating && latest && <span className={styles.sessionState} role="status" aria-label="运行状态"><WorkRunStatusIcon status={latest.status} />{workStatus[latest.status]}</span>}
          {work.creating && <IconButton label="新建项目" aria-haspopup="dialog" disabled={work.sending} onClick={() => setProjectEditor({ endpoint, directoryRequired: true })}><WorkIcon name="add" width="14" height="14" /></IconButton>}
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
          if (canSubmit) void (work.creating ? work.createTask(sceneId, app.api.prepareWorkSessionDirectory) : work.send(false, sceneId)).catch(app.toastError);
        }}>
          {draftAttachments.length > 0 && <div className={styles.draftAttachments} role="group" aria-label="待发送附件">
            {draftAttachments.map((source, index) => <WorkAttachmentTile key={index} source={source} endpoint={endpoint} disabled={work.sending}
              remove={() => work.removeDraftAttachment(index)} />)}
          </div>}
          <RichComposer key={conversationKey} textareaRef={composerRef} id="work-message" aria-label={work.creating ? '发送消息开始工作' : '继续与子智能体对话'} placeholder={waitingForTurn ? '本轮结束后可发送…' : steering ? '向本轮追加要求' : work.creating ? '描述你想完成的工作…' : '继续这项工作…'} value={draft} disabled={work.sending} onChange={value => { if (work.creating) work.newDraft = value; else if (selected) work.drafts[selected.id] = value; work.changed(); }} aria-keyshortcuts={shortcutAria(workSendKeys)} />
          <div className={styles.composerActions}>{work.creating ? <div className={styles.composerSelectors}>
            <label className={styles.composerExecutor}>
              <span aria-hidden="true"><WorkExecutorMark executor={work.currentExecutor} /></span>
              <select aria-label="执行器" value={work.currentExecutor} disabled={work.sending} onChange={event => { work.executor = event.target.value; work.newModel = null; work.changed(); }}>
                {!work.currentExecutor && <option value="" disabled hidden>选择可用执行器</option>}
                {work.executorChoices.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
              </select>
            </label>
            {work.currentAgent?.capabilities?.models && <WorkModelPicker key={work.executor} endpoint={endpoint}
              executor={work.executor} value={work.newModel} disabled={work.sending} onChange={model => { work.newModel = model; work.changed(); }} />}
          </div> : <div className={styles.composerRecipient}>发送给 <WorkExecutorMark executor={work.currentExecutor} showName /></div>}<div className={styles.runActions}>
            {work.attachmentMode && <>
              <input ref={attachmentInput} aria-label="选择附件" type="file" multiple hidden accept={work.attachmentMode === 'image' ? workImageAccept : undefined}
                onChange={event => {
                  if (event.currentTarget.files) addAttachments(event.currentTarget.files);
                  event.currentTarget.value = '';
                }} />
              <IconButton label={work.attachmentMode === 'image' ? '添加图片' : '添加附件'} disabled={work.sending} onClick={() => attachmentInput.current?.click()}>
                <WorkIcon name="attach" width="16" height="16" />
              </IconButton>
            </>}
            {latest && isActiveTaskStatus(latest.status) && <IconButton type="button" label={latest.status === 'queued' ? '撤回排队的运行' : '停止本轮运行'}
              disabled={work.sending || !!work.awaitingStop || !!work.syncError || !work.sessionRunTarget} onClick={() => {
                const target = work.sessionRunTarget;
                if (target) setStopConfirm({ endpoint, target, title });
              }}><WorkIcon name="stop" width="14" height="14" /></IconButton>}
            {latest && !isActiveTaskStatus(latest.status) && latest.status !== 'done' && latest.status !== 'unknown' && <button type="button" disabled={work.sending || !work.ready || archiving} onClick={() => void work.retry(latest, sceneId).catch(app.toastError)}>重试这次运行</button>}
            {(!latest || !isActiveTaskStatus(latest.status) || steering && !waitingForTurn) && <IconButton className={`${styles.send} ${styles.primaryButton}`} type="submit" label={work.sending ? '正在发送' : steering ? '追加指令' : '发送'} disabled={!canSubmit}><WorkIcon name="send" width="16" height="16" /></IconButton>}
          </div></div>
        </form>
      </div>
      {work.creating && work.sending && <p role="status" className={styles.hint}>正在发送…</p>}
      {archiving && <p role="status" className={styles.hint}>正在收集上一轮交付，完成后可继续。</p>}
      {syncing && <p role="status" className={styles.hint}>正在同步运行状态，草稿可继续编辑。</p>}

      {!work.ready && <p className={styles.hint}>{work.currentAgent?.message || '执行器尚未就绪。'}{work.currentExecutor === 'internal' && <button type="button" onClick={() => app.openSubagentSettings()}>查看配置</button>}{work.currentAgent?.capabilities?.connect && !work.currentAgent.available && <button type="button" onClick={() => void work.connectAgent(work.currentExecutor)}>连接 {work.currentAgent.name}</button>}</p>}
      {work.connectionNotice && <p role="status" className={styles.hint}>{work.connectionNotice}</p>}
    </div>
  </div> : null;
  const attention = <WorkAttention key={work.endpoint} work={work} queue={attentionQueue} host={taskToolbarHost}
    discussItem={(item, kind) => void app.run(() => app.draftWorkMessage(
      beingTaskActions[kind].draft(workDraftLink(item.title, item.id, kind === 'blocked' && item.reason ? undefined
        : { kind: 'stage', value: item.stage })), item.sourceSceneId))}
    discuss={prompt => void app.run(() => app.draftWorkMessage('/work ' + prompt))} />;
  const searchGroups: WorkSidebarSearchGroup[] = [];
  if (searchValue) {
    const projectNames = new Map(work.projects.map(row => [row.id, row.name]));
    const { rows: results } = workResultRows(work);
    searchGroups.push(
      { label: '目标', rows: work.goals.map(goal => ({
        id: goal.id, title: goal.title, description: goal.outcome, icon: 'goal',
        open: () => openSearchHit(() => work.openGoals(goal.id)),
      })) },
      { label: '成果', rows: results.map(result => ({
        id: result.id, title: result.title, icon: 'file',
        description: [result.projectName || result.sourceName, result.deliveryVersion && `交付 v${result.deliveryVersion}`].filter(Boolean).join(' · '),
        terms: [result.result?.summary || '', result.sourceName || ''],
        open: () => openSearchHit(() => openSearchResult(result.id)),
      })) },
      { label: '文件', rows: results.flatMap(result => result.files.map(file => ({
        id: result.id + ':' + file.path, title: file.name, icon: 'file' as const,
        description: [result.title, result.deliveryVersion && `交付 v${result.deliveryVersion}`].filter(Boolean).join(' · '),
        open: () => openSearchHit(() => openSearchResult(result.id, file.path)),
      }))) },
      { label: '执行会话', rows: allThreads.map(thread => {
        const root = thread.tasks[0];
        const title = workTitleFromMessage(root.brief || root.userMessage || '') || '执行会话';
        return { id: thread.id, title, description: projectNames.get(root.projectId || '') ?? '未分配项目',
          icon: 'session', terms: thread.tasks.flatMap(task => [task.brief || '', task.userMessage || '']),
          open: () => openSearchHit(() => work.select(thread.id)), menu: sessionMenuProps(thread.id, title) };
      }) },
      { label: '视图', rows: work.savedTaskViews.map(view => ({
        id: view.id, title: view.name, description: view.description, icon: view.settings.display.layout === 'board' ? 'board' : 'list',
        open: () => openSearchHit(() => work.openSavedTaskView(view)), menu: savedViewMenu(view, false),
      })) },
    );
  }
  function openSearchResult(id: string, filePath?: string) {
    work.openProjectPanel('results');
    work.selectedResultId = filePath ? '' : id;
    setSearchResult({ id, filePath });
    work.changed();
    if (filePath) previewResultFile?.(filePath);
    void work.markResultRead(work.resultEntries.find(result => result.id === id)).catch(app.toastError);
  }
  const addView = () => navigateSidebar(() => work.startTaskView('new'));
  const createTask = () => navigateSidebar(() => work.createItem(
    goalView && work.goalId ? { projectId: '', goalIds: [work.goalId] } : undefined,
  ));
  const sidebar = endpoint && <WorkspaceDrawer as="aside" ref={sidebarRef} edge="left" open={sidebarOpen}
    id="work-session-navigation" className={styles.sidebar} aria-label="事项导航" style={{ width: sidebarWidth }}>
    <div className={styles.sidebarContent}>
      <header className={styles.sidebarHeading}>
        <h2>事项</h2>
        {sidebarOpen && <div className={styles.sidebarHeadingActions}>
          <WorkIconButton icon="search" compact label="搜索" aria-expanded={sidebarSearchOpen} aria-controls="work-sidebar-search"
            onClick={() => setSidebarSearchOpen(open => !open)} />
          <WorkIconButton icon="add" compact label="新建任务" aria-haspopup="dialog" onClick={createTask} />
        </div>}
      </header>
      {sidebarSearchOpen && <WorkSearchField className={styles.sidebarSearch} clearLabel="清除搜索" clear={sidebarSearch ? clearSearch : undefined}>
        <input id="work-sidebar-search" ref={sidebarSearchInput} type="search" aria-label="搜索事项"
          placeholder="搜索事项…" value={sidebarSearch} onChange={event => setSidebarSearch(event.target.value)}
          onKeyDown={event => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === 'Escape' && searchValue) {
              event.preventDefault();
              event.stopPropagation();
              clearSearch();
            }
          }} />
      </WorkSearchField>}
      <nav className={styles.filters} aria-label="事项视图">
        <button type="button" className={styles.sidebarItem} aria-description={attentionCount ? `${attentionCount} 项待处理` : undefined}
          aria-current={sidebarLocation?.panel === 'attention' ? 'page' : undefined}
          onClick={() => navigateSidebar(() => work.openPanel('attention'))}>
          <WorkIcon name="help-circle" width="14" height="14" />
          <span>待你处理</span>{attentionCount > 0 && <small aria-hidden="true">{attentionCount}</small>}
        </button>
        <button type="button" className={styles.sidebarItem} aria-current={allTasksSelected ? 'page' : undefined} {...taskListMenu}
          onClick={() => navigateSidebar(() => work.selectProject(''))}>
          <WorkIcon name="list" width="14" height="14" /><span>全部任务</span>
        </button>
        <button type="button" className={styles.sidebarItem} aria-current={sidebarLocation?.panel === 'goals' ? 'page' : undefined}
          onClick={() => navigateSidebar(() => work.openGoals())}>
          <WorkIcon name="goal" width="14" height="14" /><span>目标</span>
        </button>
        <button type="button" className={styles.sidebarItem} aria-current={sidebarLocation?.panel === 'results' && !sidebarLocation.projectId ? 'page' : undefined}
          onClick={() => navigateSidebar(() => work.openProjectPanel('results'))}>
          <WorkIcon name="file" width="14" height="14" /><span>成果</span>
        </button>
      </nav>
      {hasSidebarViews && <section className={styles.savedSidebar} aria-label="视图">
        <header>
          <h2 className={styles.sectionHeading}>视图</h2>
          <WorkIconButton icon="add" compact label="添加视图" onClick={addView} />
        </header>
        <nav className={styles.filters} aria-label="视图">
          {work.pinnedViews.map(view => {
            const menu = menuProps('视图操作', auxiliaryViewLabels[view], () => [
              { label: '取消固定', icon: 'pin', run: () => work.togglePinnedView(view) },
            ]);
            return <div key={view} className={styles.sidebarRow}>
              <button type="button" className={styles.sidebarItem} {...menu}
                aria-current={sidebarLocation?.panel === view && !sidebarLocation.projectId ? 'page' : undefined}
                onClick={() => navigateSidebar(() => work.openProjectPanel(view))}>
                <WorkIcon name="terminal" width="14" height="14" /><span>{auxiliaryViewLabels[view]}</span>
              </button>
              <WorkIconButton className={styles.projectMore} icon="more" compact label={`${auxiliaryViewLabels[view]} 的视图操作`}
                {...menu} aria-expanded={contextMenuOpen && contextMenu?.label === '视图操作' && contextMenu.title === auxiliaryViewLabels[view]} onClick={menu.onContextMenu} />
            </div>;
          })}
          {pinnedTaskViews.map(view => {
            const active = sidebarSavedView === view;
            const layoutIcon = view.settings.display.layout === 'board' ? 'board' : 'list';
            const menu = savedViewMenu(view, true);
            return viewNaming?.rename === view.id && viewNaming.inline ? <form key={view.id} className={styles.savedViewRename}
              aria-current={active ? 'page' : undefined} onSubmit={saveViewName}
              onKeyDown={event => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) {
                  if (event.key === 'Enter') event.preventDefault();
                } else if (event.key === 'Escape') {
                  event.preventDefault();
                  event.stopPropagation();
                  finishViewRename(view.id);
                }
              }}>
              <WorkIcon name={layoutIcon} width="14" height="14" />
              <input className={styles.textField} autoFocus name="name" aria-label="视图名称" defaultValue={view.name} maxLength={60} required
                aria-invalid={!!viewNaming.error || undefined} onFocus={event => event.currentTarget.select()}
                onBlur={() => setViewNaming(current => current?.rename === view.id ? undefined : current)} />
              {viewNaming.error && <p className={styles.textFieldError} role="alert">{viewNaming.error}</p>}
            </form> : <div key={view.id} className={styles.sidebarRow}
              data-sidebar-drop={viewDrop?.id === view.id ? viewDrop.after ? 'after' : 'before' : undefined}
              onDragOver={event => {
                if (!draggedView.current || draggedView.current === view.id) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = 'move';
                const { top, height } = event.currentTarget.getBoundingClientRect();
                const after = event.clientY > top + height / 2;
                if (viewDrop?.id !== view.id || viewDrop.after !== after) setViewDrop({ id: view.id, after });
              }} onDrop={event => {
                const source = draggedView.current;
                if (!source || source === view.id) return;
                event.preventDefault();
                const { top, height } = event.currentTarget.getBoundingClientRect();
                try { work.reorderSavedTaskViews(source, view.id, event.clientY > top + height / 2); }
                catch (error) { app.toastError(error); }
                finally { clearViewDrag(); }
              }}>
              <button type="button" className={styles.sidebarItem} data-saved-view={view.name} data-saved-view-id={view.id} title={view.name}
                draggable onDragStart={event => {
                  draggedView.current = view.id;
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('application/x-being-task-view', view.id);
                }} onDragEnd={clearViewDrag}
                aria-current={active ? 'page' : undefined} {...menu}
                onClick={event => {
                  if (event.detail > 1) return;
                  if (compact && event.detail === 1 && event.nativeEvent instanceof PointerEvent && event.nativeEvent.pointerType === 'mouse') {
                    work.openSavedTaskView(view);
                    window.clearTimeout(savedViewClickTimer.current);
                    // Keep the drawer open long enough to receive the second click on the same row.
                    savedViewClickTimer.current = window.setTimeout(() => {
                      setSidebarOverlay(false);
                      headingRef.current?.focus();
                    }, 500);
                  } else navigateSidebar(() => work.openSavedTaskView(view));
                }} onDoubleClick={() => renameView(view, true)}>
                <WorkIcon name={layoutIcon} width="14" height="14" />
                <span>{view.name}</span>
              </button>
              <WorkIconButton className={styles.projectMore} icon="more" compact label={`${view.name} 的视图操作`} title="视图操作"
                {...menu} aria-expanded={contextMenuOpen && contextMenu?.label === '视图操作' && contextMenu.title === view.name}
                onClick={menu.onContextMenu} />
            </div>;
          })}
        </nav>
      </section>}
      <WorkProjectList key={endpoint} endpoint={endpoint} projects={projectGroups} activeProjectId={activeProjectId}
        openProjectMenu={contextMenuOpen && contextMenu?.label === '项目操作' ? contextMenu.title : undefined}
        visible={sidebarOpen} query={searchValue} items={work.snapshot?.items || []} searchGroups={searchGroups} searchAction={searchAction}
        historyStatus={canSearchHistory ? searchHistoryError ? '较早的成果暂时无法搜索' : '正在搜索较早的成果…' : undefined}
        add={() => openProjectEditor(goalView ? work.goalId || undefined : undefined)} projectMenu={project => projectMenuProps(project, true)}
        taskMenu={row => row.id.startsWith('work_') ? taskMenuProps(row) : sessionMenuProps(row.id, row.title)}
        selectProject={id => searchValue ? openSearchHit(() => work.selectProject(id)) : navigateSidebar(() => work.selectProject(id))}
        selectTask={openSidebarTask} reportError={app.toastError} />
    </div>
    <PanelResizeHandle panel={sidebarRef} label="调整事项侧栏宽度" edge="right" width={sidebarWidth} onResize={resizeSidebar}
      initial={DEFAULT_SIDEBAR_WIDTH} min={MIN_SIDEBAR_WIDTH} max={MAX_SIDEBAR_WIDTH} reserve={SIDEBAR_CONTENT_RESERVE} disabled={compact || !sidebarOpen} />
  </WorkspaceDrawer>;
  const scopedProject = projectPage || (taskOverview && work.projectId === unassignedProject.id ? unassignedProject : undefined);
  const collapsedProjectMenu = !sidebarOpen && scopedProject && projectMenuProps(scopedProject, true);
  const hasViewTools = !!endpoint && hasSnapshot && !work.taskViewDraft && !work.importing &&
    (collectionHeading || goalView && !work.goalId || resultsView || overview || attentionView);
  const sessionTools = overview && <div className={styles.sessionViewTools} role="group" aria-label="执行记录工具栏">
    <WorkFieldPicker filterButton active={work.filter !== 'all'} label="筛选会话状态"
      options={filters.map(([value, label]) => ({ value, label }))} value={work.filter as typeof filters[number][0]}
      onChange={value => { work.filter = value; work.changed(); }} />
    {sessionListMenu && <WorkIconButton icon="more" compact label="执行记录操作"
      {...sessionListMenu} onClick={sessionListMenu.onContextMenu} />}
  </div>;
  const pageTools = <div className={styles.contentToolbar} data-project-page={!!projectPage || undefined}
    role="group" aria-label="当前页面工具栏" inert={compact && sidebarOpen}>
    {projectPage && <SegmentedTabs className={styles.contentTabs} label="项目视图" options={projectTabs}
      value={work.projectOverview ? 'overview' : work.panel === 'sessions' ? 'sessions' : resultsView ? 'results' : 'items'}
      onReselect={view => { if (view === 'items' && peeking) work.selectProject(projectPage.id); }}
      onChange={view => {
        if (view === 'items') work.selectProject(projectPage.id);
        else if (view === 'overview') work.openProject(projectPage.id);
        else work.openProjectPanel(view, projectPage.id);
      }} />}
    <div className={styles.contentTools}>
      {hasViewTools && <>
        {collectionHeading && <WorkTaskViewsMenu views={work.savedTaskViews} active={activeView?.id} newView={addView}
          saveView={work.projectOverview ? undefined : () => work.startTaskView('current')}
          openView={view => navigateSidebar(() => work.openSavedTaskView(view))} viewMenu={view => savedViewMenu(view, false)} />}
        {activeView && <WorkIconButton icon="more" compact label="当前视图操作"
          {...savedViewMenu(activeView, false)} onClick={event => savedViewMenu(activeView, false).onContextMenu(event)} />}
        <div ref={setTaskToolbarHost} className={styles.taskToolbarHost} />
        {sessionTools}
      </>}
      {collapsedProjectMenu && <WorkIconButton icon="more" compact label="项目操作"
        {...collapsedProjectMenu} onClick={collapsedProjectMenu.onContextMenu} />}
      {!showSessionToolbar && canRefreshSession && <WorkIconButton icon="refresh" compact label="刷新会话状态" pending={work.refreshingSession} onClick={refreshSession} />}
      {!showSessionToolbar && activeSessionMenu && <WorkIconButton icon="more" compact label="当前会话操作"
        {...activeSessionMenu} onClick={activeSessionMenu.onContextMenu} />}
    </div>
  </div>;
  const main = <div className={styles.workMain}>
    <header className={styles.header} data-project-page={!!projectPage || undefined}>
      {(endpoint || work.canGoBack) && <div className={styles.headerNav}>
        {endpoint && <WorkIconButton ref={sidebarToggle} className={styles.sidebarToggle} icon="panel-left" label={sidebarOpen ? '收起事项侧栏' : '展开事项侧栏'}
          aria-expanded={sidebarOpen} aria-controls="work-session-navigation" onClick={() => {
            if (compact) {
              if (sidebarOverlay) dismissSidebar();
              else setSidebarOverlay(true);
            } else {
              work.sidebarCollapsed = !work.sidebarCollapsed;
              work.changed();
            }
          }} />}
        {work.canGoBack && <WorkIconButton icon="back" label={work.backToTask ? '返回任务详情' : '返回上一页'} disabled={work.importing && work.importSaving}
          onClick={() => navigateSidebar(() => work.back())} />}
        {endpoint && <div className={styles.headerShortcuts}>
          {!sidebarOpen && mainWidth >= (projectPage ? 360 : 500) && <>
            <WorkIconButton icon="search" label="搜索" aria-controls="work-session-navigation" onClick={() => {
              if (compact) setSidebarOverlay(true);
              else { work.sidebarCollapsed = false; work.changed(); }
              setSidebarSearchOpen(true);
            }} />
            <WorkIconButton icon="add" label="新建任务" aria-haspopup="dialog" onClick={createTask} />
          </>}
        </div>}
      </div>}
      <div className={styles.breadcrumb}>
        {ancestors.length > 0 && <nav className={styles.headerPath} aria-label="上级位置" data-long={ancestors.length > 2 || undefined}>
          <ol className={styles.pathInline}>
            {[ancestors[0], undefined, ...ancestors.slice(1).slice(-1)].map(entry => entry
              ? <li className={styles.pathStep} key={entry.kind + entry.id}>
                <button className={styles.pathButton} type="button" title={entry.title} onClick={() => navigateSidebar(() => work.openAncestor(entry))}>
                  {entry.kind === 'goal' && entry.title === ancestors.at(-1)?.title && ancestors.length > 1
                    ? <WorkIcon name="goal" width="16" height="16" role="img" aria-label={entry.title} aria-hidden={false} /> : entry.title}
                </button>
                <WorkIcon className={styles.pathArrow} name="chevron-right" width="12" height="12" />
              </li>
              : <li className={styles.pathOverflow} key="overflow">
                <WorkIconButton icon="more" compact variant="secondary" label="查看上级位置" popoverTarget="work-ancestor-menu" aria-haspopup="dialog" />
                <WorkPopover id="work-ancestor-menu" className={`${styles.displayMenu} ${styles.ancestorMenu}`} label="上级位置"
                  width={236} initialFocus="button"
                  onClick={event => { if ((event.target as Element).closest('button')) event.currentTarget.hidePopover(); }}>
                  <p>上级位置</p>
                  {ancestors.map(entry => <button type="button" key={entry.kind + entry.id} title={entry.title} aria-label={entry.title}
                    onClick={() => navigateSidebar(() => work.openAncestor(entry))}>
                    <WorkIcon name={entry.kind === 'goal' ? 'goal' : entry.kind === 'project' ? 'project' : 'task'} width="16" height="16" />
                    <span>{entry.title}</span>
                    <small aria-hidden="true">{entry.kind === 'goal' ? '目标' : entry.kind === 'project' ? '项目' : '任务'}</small>
                  </button>)}
                </WorkPopover>
                <WorkIcon className={styles.pathArrow} name="chevron-right" width="12" height="12" />
              </li>)}
          </ol>
        </nav>}
        {!work.importing && headingExecutor !== undefined && <WorkExecutorMark executor={headingExecutor} />}
        <h1 id="view-title" ref={headingRef} tabIndex={-1} aria-current={ancestors.length ? 'page' : undefined}
          title={endpoint ? activeView?.name || (peeking ? collectionTitle : paneTitle) : undefined}>
          {endpoint ? activeView?.name || (peeking ? collectionTitle : paneTitle) : '事项'}
        </h1>
      </div>
      {endpoint && !projectPage && (mainWidth >= 360 ? pageTools :
        <div className={styles.compactTools}>
          <WorkIconButton icon="display" label="页面工具" aria-haspopup="dialog" popoverTarget="work-page-tools" />
          <WorkPopover id="work-page-tools" label="页面工具" align="end" width={246} initialFocus="button:enabled">
            {pageTools}
          </WorkPopover>
        </div>)}
      <div className={styles.headerActions}>
        {fullTask && previewOrigin && <WorkIconButton icon="panel-left" compact label="返回任务预览" onClick={() => {
          setTaskPeek(previous => previous && { ...previous, expanded: false });
        }} />}
        {endpoint && <WorkIconButton icon="more" label="更多事项操作" aria-haspopup="dialog"
          aria-expanded={workActionsOpen} popoverTarget="work-actions" />}
        <SplitChatToggle expanded={app.chatSplitVisible} onToggle={() => { app.toggleChatSplit(); work.chatSplitPreference = app.chatSplitOpen; }} icon="rail-chat" />
        <WorkIconButton icon="close" label={fullTask ? '关闭任务详情' : '关闭事项'} onClick={fullTask ? () => {
          setTaskPeek(undefined);
          work.back();
        } : app.closePlace} />
      </div>
    </header>
    {projectPage && pageTools}
    {!work.taskViewDraft && work.taskViewError && <div className={styles.workReadError} role="alert">
      <WorkIcon name="error" width="14" height="14" /><span>{work.taskViewError}</span>
    </div>}
    {!attentionView && (workError || attentionQueue.offline) && <div className={styles.workReadError} data-stale={hasSnapshot || undefined}
      role={attentionQueue.offline ? 'status' : 'alert'}>
      <WorkIcon name={attentionQueue.offline ? 'info' : 'error'} width="14" height="14" />
      <span>{attentionQueue.offline ? (work.snapshot ? '当前离线，显示上次读取的事项' : '当前离线，暂无法读取事项') : workError}</span>
      {!attentionQueue.offline && <WorkButton onClick={() => { work.error = ''; void work.refresh(); }}>重试</WorkButton>}
    </div>}
    {!endpoint ? <EmptyResults quiet title="连接 Being，开始工作" action={{ label: '前往对话', onClick: app.closePlace }} /> :
      <section ref={detailRef} className={styles.detail} aria-label="工作对话" inert={compact && sidebarOpen}
        onScrollCapture={event => {
          const node = event.target;
          const restored = restoredScroll.current;
          if (node instanceof HTMLElement && node.dataset.workScroll && !node.closest('[data-work-under-peek]') && restored?.view === viewKey && restored.elements.has(node))
            work.viewScroll.set(viewKey + ':' + node.dataset.workScroll, { top: node.scrollTop, left: node.scrollLeft });
        }}>
        {attentionView ? <div className={styles.itemsPanel} data-attention-panel>{attention}</div>
          : awaitingFirstRead ? <div className={styles.workLoading} role="status">
            <span className={styles.srOnly}>{goalView ? '正在读取目标…' : '正在读取事项…'}</span>
            <div aria-hidden="true"><span /><span /><span /></div>
          </div>
          : !hasSnapshot && !work.importing ? null
          : goalView ? goalDetails ? <WorkGoalDetail key={goalDetails.id} goal={goalDetails} sceneId={sceneId} openSource={openSource} work={work} projects={goalProjects}
            goalMenu={goalMenuProps(goalDetails)}
            addProject={openProjectEditor} discuss={(goal, stage) => void discussGoal(goal, stage)} plan={planWithBeing} openCanvas={openCanvas}
            delegate={project => void delegate(project)} onPlace={openPlace} openArtifact={url => void app.api.openBrowser(url).catch(app.toastError)}
            projectMenu={(value, actions) => projectMenuProps(value, false, actions)} taskMenu={taskMenuProps} toastError={app.toastError} rowRuns={rowRuns} attentionById={attentionById} />
            : work.goalId ? <div className={styles.empty}><p role="alert">找不到这个事项目标。</p></div>
            : <WorkGoalList key={endpoint} work={work} planWithBeing={planNewGoal} host={taskToolbarHost} menu={goalMenuProps} toastError={app.toastError} />
          : resultsView && !work.importing ? <WorkResultsPanel key={projectPage?.id || 'all'} work={work} scopeProjectId={projectPage?.id} host={taskToolbarHost}
            searchResult={projectPage ? undefined : searchResult} clearSearchResult={clearSearchResult}
            openPlace={openPlace} openArtifact={url => void app.api.openBrowser(url).catch(app.toastError)}
            sendResult={sendResult} menu={menuProps} reportError={app.toastError}
            reveal={path => void app.run(async () => {
              const error = await revealLocalFile(app.api, path);
              if (error) throw new Error(error);
            })} />
          : taskOverview && work.projectOverview && project ? <WorkProjectOverview key={project.id} project={project} work={work}
            rowRuns={rowRuns} attentionById={attentionById}
            copyDirectory={() => copy(project.directory, '项目路径')} attachDirectory={() => attachProjectDirectory(project.id)}
            showTasks={() => work.selectProject(project.id)}
            showResults={() => work.openProjectPanel('results', project.id)}
            showResult={(id, resultId) => work.select(id, resultId)} taskMenu={taskMenuProps} toastError={app.toastError} />
          : managing ? <>
            {managedChat && sessionChat}
            <WorkItemsPanel openSource={openSource} key={work.endpoint} work={work} scopedTasks={scopedTasks} matchingTasks={matchingTasks} sceneId={sceneId} copyDirectory={directory => copy(directory, '工作树目录')}
              viewingConversation={managedChat} sessionTask={sessionTask}
              beingAction={selectedItem && { label: beingTaskActions[selectedItem.stage].label, open: () => discussItem(selectedItem) }}
              plan={planWithBeing} openCanvas={openCanvas} taskMenuProps={(row, actions) => row.id.startsWith('work_') ? taskMenuProps(row, actions) : sessionMenuProps(row.id, row.title)}
              editProperty={editTaskProperty}
              attachProjectDirectory={attachProjectDirectory} toolbarHost={taskToolbarHost} peek={peeking}
              onPeek={previewTask}
              expandPeek={() => {
                setTaskPeek(previous => previous && { ...previous, expanded: true });
                requestAnimationFrame(() => headingRef.current?.focus({ preventScroll: true }));
              }}
              closePeek={() => { setTaskPeek(undefined); work.back(); }}
              inspector={project && !work.savedTaskView && !work.taskViewDraft ? { open: inspectorOpen,
                toggle: () => setProjectInspector({ projectId: project.id, open: !inspectorOpen }) } : undefined}
              rowRuns={rowRuns} attentionById={attentionById} reportError={app.toastError}
              draftRework={(threadId, message) => {
                const draft = work.drafts[threadId] || '';
                if (!draft.includes(message)) work.drafts[threadId] = [draft, message].filter(Boolean).join('\n\n');
                work.select(threadId);
                requestAnimationFrame(() => composerRef.current?.focus());
              }}
              onPlace={openPlace} openArtifact={url => void app.api.openBrowser(url).catch(app.toastError)} />
          </>
        : work.importing ? work.importCatalog ? <WorkImports key={work.endpoint} work={work} catalog={work.importCatalog}
          query={sidebarSearchOpen ? sidebarSearch.trim() : ''} clearQuery={clearSearch} onSynced={app.toast} /> : <div className={styles.empty}><h2>{work.importLoading ? '正在读取同步清单…' : '无法读取同步清单'}</h2>{work.importError && <p role="alert">{work.importError}</p>}<button onClick={() => navigateSidebar(() => void work.openImports())} disabled={work.importLoading}>重试</button></div> : !work.creating && (!selected || !latest) ? <div className={styles.overview} data-project-page={!!projectPage || undefined} data-work-scroll="page">
          {project?.directory && <p className={styles.overviewDirectory}><WorkIcon name="folder" width="14" height="14" />{project.directory}</p>}
          {!visible.length ? !workError && !attentionQueue.offline && <EmptyResults quiet compact={sessionFiltered}
            title={sessionFiltered ? '没有匹配的会话' : '暂无会话'}
            description={sessionFiltered ? '查看其他会话状态。' : '运行记录和导入的会话会显示在这里。'}
            action={sessionFiltered ? { label: '清除筛选', onClick: () => { work.filter = 'all'; work.changed(); } } : undefined}
          /> : groups.map(group => {
            const rows = group.threads.filter(thread => visible.includes(thread));
            return rows.length > 0 && <section className={styles.group} key={group.key} aria-label={`${group.label}工作`}>
              <h3><WorkRunStatusIcon status={group.key === 'active' ? 'running' : group.key === 'done' ? 'done' : 'failed'} />{group.label}<span>{rows.length}</span></h3>
              {rows.map(thread => {
                const first = thread.tasks[0], task = thread.tasks.at(-1)!;
                const title = first.brief?.split('\n', 1)[0] || '子智能体工作';
                const owner = work.snapshot?.items?.find(item => item.runIds.includes(thread.id));
                const project = work.projects.find(project => project.id === (first.projectId || owner?.projectId));
                const sessionNumber = owner && work.sessionItemScope && owner.runIds.length > 1 ? owner.runIds.indexOf(thread.id) + 1 : 0;
                const context = [sessionNumber && '会话 ' + sessionNumber, owner?.title !== title && owner?.title, project?.name].filter(Boolean).join(' · ');
                const at = new Date(task.createdAt);
                return <button key={thread.id} className={styles.overviewRow} data-work-session={thread.id}
                  {...sessionMenuProps(thread.id, title)} onClick={() => work.select(thread.id)}>
                  <WorkExecutorMark executor={first.executor || 'internal'} />
                  <span className={styles.overviewIdentity}><strong title={title}>{title}</strong>{context && <small title={context}>{context}</small>}</span>
                  <span className={styles.overviewState}><WorkRunStatusIcon status={task.status} />{workStatus[task.status]}</span>
                  <time dateTime={at.toISOString()}>{at.toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })}</time>
                </button>;
              })}
            </section>;
          })}
        </div> : sessionChat}
      </section>}
  </div>;
  return <WarmTooltipGroup delay={450} closeDuration={80} travel={0} tooltipClassName={styles.tooltip}><div
    className={styles.work} style={workTheme} ref={rootRef} data-things-surface="" data-work-popover-boundary="" data-warm-tooltip-scope="" onKeyDown={event => {
    if (event.key === 'Escape' && compact && sidebarOpen && !event.defaultPrevented && !(event.target as Element).closest('dialog[open]') && !event.currentTarget.querySelector(':popover-open')) {
      event.preventDefault();
      dismissSidebar();
    }
  }}>
    <div className={styles.columns} data-compact={compact}>
      {sidebar}
      {endpoint && compact && <button className={styles.sidebarBackdrop} hidden={!sidebarOpen} tabIndex={-1} aria-hidden="true" onClick={dismissSidebar} />}
      {main}
    </div>
    {endpoint && <WorkPopover id="work-actions" className={styles.displayMenu} label="更多事项操作"
      align="end" initialFocus="button:enabled" onOpenChange={setWorkActionsOpen}
      onClick={event => {
        if ((event.target as Element).closest('button:enabled')) event.currentTarget.hidePopover();
      }}>
      {goalView && !work.goalId && <button type="button" onClick={planNewGoal}>
        <WorkIcon name="conversation" width="16" height="16" />让 Being 创建目标
      </button>}
      <button type="button" onClick={() => navigateSidebar(() => work.openProjectPanel('sessions'))}>
        <WorkIcon name="time" width="16" height="16" />执行记录
      </button>
      <button type="button" onClick={() => navigateSidebar(() => setOrchestration({ projectId: '', endpoint }))}>
        <WorkIcon name="workflow" width="16" height="16" />任务编排
      </button>
      <button type="button" disabled={work.importLoading || work.importSaving} onClick={() => navigateSidebar(() => void work.openImports())}>
        <WorkIcon name="download" width="16" height="16" />导入 / 同步
      </button>
      <button type="button" onClick={() => navigateSidebar(() => app.openWorkAgentSettings())}>
        <WorkIcon name="settings" width="16" height="16" />执行器连接
      </button>
    </WorkPopover>}
    <WorkGoalEditor key={endpoint} work={work} />
    {work.pendingTaskViewNavigation && <Dialog open onClose={() => work.leaveTaskViewEditor('continue')} aria-labelledby="work-unsaved-view-title">
      <div className="dialog-form">
        <header className="dialog-heading"><h2 id="work-unsaved-view-title">保存视图修改？</h2></header>
        <footer className="dialog-footer">
          <WorkButton variant="secondary" onClick={() => work.leaveTaskViewEditor('continue')}>继续编辑</WorkButton>
          <WorkButton variant="secondary" onClick={() => work.leaveTaskViewEditor('discard')}>放弃修改</WorkButton>
          <WorkButton variant="primary" disabled={!work.taskViewDraft?.definition.name.trim()} onClick={() => work.leaveTaskViewEditor('save')}>保存</WorkButton>
        </footer>
      </div>
    </Dialog>}
    {viewDeleting && <Dialog open onClose={() => setViewDeleting(undefined)} aria-labelledby="work-delete-view-title">
      <div className="dialog-form">
        <header className="dialog-heading"><h2 id="work-delete-view-title">删除视图「{viewDeleting.view.name}」？</h2></header>
        <div className="dialog-body"><p>此视图中的任务会保留。</p>
          {viewDeleting.error && <p role="alert">{viewDeleting.error}</p>}
        </div>
        <footer className="dialog-footer">
          <WorkButton variant="secondary" onClick={() => setViewDeleting(undefined)}>取消</WorkButton>
          <WorkButton variant="destructive" onClick={() => {
            try { work.deleteSavedTaskView(viewDeleting.view.id); setViewDeleting(undefined); }
            catch (error) { setViewDeleting({ ...viewDeleting, error: (error as Error).message }); }
          }}>删除视图</WorkButton>
        </footer>
      </div>
    </Dialog>}
    {viewNaming && !viewNaming.inline && <Dialog open onClose={() => setViewNaming(undefined)}
      className={`${styles.itemDialog} ${styles.standardDialog}`} aria-labelledby="work-save-view-title">
      <form className={`dialog-form ${styles.itemEditor}`} onSubmit={saveViewName} onKeyDown={event => {
        if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
      }}>
        <header className="dialog-heading"><h2 id="work-save-view-title">重命名视图</h2></header>
        <div className={`dialog-body ${styles.itemEditorBody}`}>
          <label>视图名称<input className={styles.textField} autoFocus name="name" defaultValue={viewNaming.name} maxLength={60} required
            onFocus={event => event.currentTarget.select()} /></label>
          {viewNaming.error && <p className={styles.textFieldError} role="alert">{viewNaming.error}</p>}
        </div>
        <footer className="dialog-footer">
          <WorkButton variant="secondary" onClick={() => setViewNaming(undefined)}>取消</WorkButton>
          <WorkButton type="submit" variant="primary">保存</WorkButton>
        </footer>
      </form>
    </Dialog>}
    {stopConfirm?.endpoint === endpoint && <Dialog open onClose={() => setStopConfirm(undefined)} aria-labelledby="work-stop-title">
      <div className="dialog-form">
        <header className="dialog-heading"><h2 id="work-stop-title">停止本轮运行？</h2></header>
        <div className="dialog-body"><p>{stopConfirm.title}</p><p>当前执行轮次 {stopConfirm.target.turnId || stopConfirm.target.taskId}。</p></div>
        <footer className="dialog-footer">
          <WorkButton variant="secondary" onClick={() => setStopConfirm(undefined)}>继续运行</WorkButton>
          <WorkButton variant="primary" onClick={() => {
            setStopConfirm(undefined);
            void work.stopSessionRun(stopConfirm.target, sceneId).catch(app.toastError);
          }}>确认停止</WorkButton>
        </footer>
      </div>
    </Dialog>}
    {projectEditor?.endpoint === endpoint && <WorkProjectEditor directoryRequired={projectEditor.directoryRequired} choose={() => app.api.choose('project')}
      create={async input => {
        await work.createProject(input, projectEditor.goalId);
        if (projectEditor.endpoint === work.endpoint) setSidebarOverlay(false);
      }} close={() => setProjectEditor(current => current === projectEditor ? undefined : current)} />}
    {renamingProject?.endpoint === endpoint && <WorkProjectEditor key={renamingProject.project.id} initialName={renamingProject.project.name}
      rename={name => work.renameProject(renamingProject.project.id, name)} close={() => setRenamingProject(undefined)} />}
    {orchestration?.endpoint === endpoint && orchestration.targetId === planningTarget?.id && <WorkOrchestration key={endpoint} target={planningTarget} work={work} initialProjectId={orchestration.projectId}
      prepare={(message, project) => app.draftWorkMessage(project
        ? `${message}\n\n项目：${workDraftLink(project.name, project.id, { kind: 'project' })}` : message)}
      close={() => setOrchestration(undefined)} notify={app.toast} reportError={app.toastError} />}
    {contextMenu && <div ref={menuRef} className={popoverStyles.surface + ' ' + styles.contextMenu}
      popover="manual" {...dropdownMenuPopover} role="menu" aria-label={contextMenu.label} aria-description={contextMenu.title} tabIndex={-1}
      onContextMenu={event => event.preventDefault()} onKeyDown={event => {
        if (!event.currentTarget.matches(':popover-open')) return;
        if (event.key === 'Escape' || event.key === 'Tab') {
          event.preventDefault();
          event.stopPropagation();
          setContextMenuOpen(false);
          contextMenu.opener.focus({ preventScroll: true });
          return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
          : event.key === 'ArrowUp' ? index > 0 ? index - 1 : buttons.length - 1 : (index + 1) % buttons.length;
        buttons[next]?.focus({ preventScroll: true });
      }}>
      {contextMenu.groups.map((group, index) => <div className={styles.contextMenuGroup} key={group[0].label} role="group" data-menu-break={index > 0 || undefined}>
        {index > 0 && <hr role="separator" />}
        {group.map(action => <button key={action.label} type="button" role="menuitem" tabIndex={-1} data-danger={action.danger || undefined}
          onClick={() => {
            contextMenu.opener.focus({ preventScroll: true });
            setContextMenuOpen(false);
            action.run();
          }}><WorkIcon name={action.icon} width="16" height="16" /><span>{action.label}</span></button>)}
      </div>)}
    </div>}
    <Dialog className={`utility-dialog ${styles.deleteDialog}`} open={!!deleting && deleting.endpoint === endpoint} busy={deleteBusy}
      aria-labelledby="work-delete-title" aria-describedby="work-delete-description" onClose={() => setDeleting(undefined)}>
      <h2 id="work-delete-title">删除{deletion?.label}？</h2>
      <p id="work-delete-description" className="utility-subtitle">
        删除「{deleting?.title}」后，{deleteImpact || ''}{deletion?.detail}
      </p>
      {deleteOption && <label className={styles.deleteOption}>
        <input type="checkbox" checked={deleting?.removeRelated} disabled={deleteBusy}
          onChange={event => { if (deleting) setDeleting({ ...deleting, removeRelated: event.target.checked }); }} />
        {deleteOption}
      </label>}
      {deleting?.kind === 'item' && work.snapshot?.items?.some(row => row.parentId === deleting.id) && <p className="utility-subtitle">子任务将移到上一级。</p>}
      {deleteError && <p className={styles.itemError} role="alert">{deleteError}</p>}
      <div className={styles.deleteActions}>
        <WorkButton variant="secondary" autoFocus disabled={deleteBusy} onClick={() => setDeleting(undefined)}>取消</WorkButton>
        <WorkButton variant="destructive" icon="delete" pending={deleteBusy} onClick={() => void deleteEntry()}>确认删除</WorkButton>
      </div>
    </Dialog>
    <WarmTooltipAnchors rootRef={rootRef} appearance={{ ...shellTooltipAppearance, gap: 6, radius: 8, font: 12, px: 8, py: 5 }}
      getSide={trigger => trigger.getBoundingClientRect().top < document.documentElement.clientHeight / 2 ? 'bottom' : 'top'} />
  </div></WarmTooltipGroup>;
}
