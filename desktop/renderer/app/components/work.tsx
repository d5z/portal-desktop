import { EmptyResults } from '../../shared/components/empty-results';
import { dispatchShortcuts, isContextMenuShortcut, shortcutAria, shortcutKeys, shortcuts, useKeyboard, useShortcutBindings } from '../../shared/shortcuts';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import type { AppModel } from '../models/app';
import type { SceneTask, SubagentStep, WorkProject } from '../../../shared/types';
import { workStages, type WorkAssignee, type WorkGoal, type WorkItem, type WorkResult, type WorkStage } from '../../../shared/work';
import { workImageAccept } from '../../../shared/work-attachments';
import { workTaskList, workActive, workStatus, workTurnRequest, type SessionRunTarget, type WorkAncestor } from '../models/work';
import { useModel } from '../../shared/hooks/use-model';
import { useMenuDismiss } from '../../shared/hooks/use-menu-dismiss';
import { dropdownMenuPopover } from '../../shared/components/animate-ui/dropdown-menu-motion';
import { positionActionMenu } from '../../shared/lib/action-menu-position';
import { WorkIcon } from '../../shared/icons/work-icon';
import { IconButton } from '../../shared/components/icon-button';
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
import { SplitChatToggle } from './navigation';
import { WorkImports } from './work-imports';
import { WorkItemsPanel } from './work-items';
import { useWorkAttention, WorkAttention } from './work-attention';
import { WorkGoalDetail, WorkGoalEditor } from './work-goals';
import { WorkGoalList } from './work-goal-list';
import { goalWork } from '../models/work-goal-view';
import { matchTaskView, taskProjectId } from '../models/work-task-view';
import { WarmTooltipGroup } from '../../shared/components/react-bits/WarmTooltip';
import { shellTooltipAppearance, WarmTooltipAnchors } from '../../shared/components/warm-tooltip-anchors';
import { WorkButton, WorkIconButton } from './work-button';
import { WorkSearchField } from './work-search-field';
import { WorkPopover } from './work-picker';
import popoverStyles from './work-picker.module.scss';
import { WorkStatusShareDialog } from './work-status-share';
import { readableWorkTheme } from './work-theme';
import { WorkProjectList } from './work-project-list';
import { WorkProjectEditor } from './work-project-editor';
import { WorkProjectOverview } from './work-project-overview';
import projectStyles from './work-overview.module.scss';
import { WorkExecutorMark } from './work-executor-mark';
import { WorkRunStatusIcon } from './work-stage-mark';
import { WorkOrchestration } from './work-automation';
import { WorkModelPicker } from './work-model-picker';
import { WorkAttachmentTile } from './work-attachment';
import { WorkArtifactsPanel } from './work-artifacts';
import { canCompleteTask, revealWorkTaskSection } from './work-task-document';
import type { WorkTaskMenuAction } from './work-task-row';
import styles from './work.module.scss';

const auxiliaryViewLabels = { sessions: '执行记录', results: '工作结果', artifacts: '最近交付文件' } as const;
const filters = [['all', '全部会话'], ['active', '进行中'], ['attention', '需关注'], ['done', '已完成']] as const;
const DEFAULT_SIDEBAR_WIDTH = 220;
const MIN_SIDEBAR_WIDTH = 200;
const MAX_SIDEBAR_WIDTH = 300;
const SIDEBAR_CONTENT_RESERVE = 520;
type WorkMenuAction = WorkTaskMenuAction & { danger?: boolean; group?: 'open' | 'edit' | 'organize' | 'share' | 'delete' };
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
  const active = workActive(task);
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
  const groups = [...projects];
  if (items.some(item => !item.projectId)) {
    groups.push({ id: 'unassigned', name: '未分配项目', directory: '', createdAt: 0 });
  }
  return groups.map(project => {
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
  const [projectSearchOpen, setProjectSearchOpen] = useState(false);
  const [sharing, setSharing] = useState<{ itemId: string; endpoint: string }>();
  const [orchestration, setOrchestration] = useState<{ projectId: string; endpoint: string; targetId?: string }>();
  const [taskToolbarHost, setTaskToolbarHost] = useState<HTMLDivElement | null>(null);
  const [taskPeek, setTaskPeek] = useState<{ endpoint: string; projectId: string; itemId: string }>();
  const [editTaskProperty, setEditTaskProperty] = useState<{ itemId: string; field: 'goals' | 'assignee' | 'projectId' }>();
  const [projectInspector, setProjectInspector] = useState<{ projectId: string; open: boolean }>();
  const [stopConfirm, setStopConfirm] = useState<{ endpoint: string; target: SessionRunTarget; title: string }>();
  const [renamingProject, setRenamingProject] = useState<{ endpoint: string; project: WorkProject }>();
  const [projectEditor, setProjectEditor] = useState<{ endpoint: string; goalId?: string; directoryRequired?: boolean }>();
  const sharingItem = sharing?.endpoint === work.endpoint ? work.snapshot?.items?.find(item => item.id === sharing.itemId) : undefined;
  const allThreads = work.threads;
  const projectEntries = useMemo(() => workTaskList(work.snapshot, allThreads, true), [work.snapshot, allThreads]);
  const listedTasks = useMemo(() => projectEntries.filter(row => !row.id.startsWith('agent_')), [projectEntries]);
  const taskScope = work.projectId;
  const taskView = work.taskView;
  const scopedTasks = useMemo(() => taskScope ? projectEntries.filter(row => taskProjectId(row) === taskScope) : listedTasks,
    [listedTasks, projectEntries, taskScope]);
  const matchingTasks = useMemo(() => matchTaskView(scopedTasks, taskView, work.projects), [scopedTasks, taskView, work.projects]);
  const selected = work.selected;
  const selectedItem = work.item;
  const selectedTreeItemId = work.itemId || selected?.id || work.selectedId || undefined;
  const itemRun = selectedItem?.activeRun?.taskId || selectedItem?.runIds.at(-1);
  const canOpenItemRun = itemRun && allThreads.some(thread => thread.id === itemRun || thread.tasks.some(task => task.id === itemRun));
  const selectedProjectId = selectedItem ? selectedItem.projectId || 'unassigned' : selected ? selected.tasks[0].projectId || 'unassigned' : '';
  const managing = work.panel !== 'sessions' && !work.importing;
  const goalView = work.panel === 'goals' && !work.importing;
  const goalDetails = goalView ? work.goal : undefined;
  const artifactsView = work.panel === 'artifacts';
  const attentionView = work.panel === 'attention' && !work.importing;
  const attentionQueue = useWorkAttention(work, app.api);
  const attentionCount = attentionQueue.groups?.all.length ?? 0;
  const attentionById = useMemo(() => new Map(attentionQueue.groups?.all.map(item => [item.id, item])), [attentionQueue.groups?.all]);
  const rowRuns = useMemo(() => {
    const runs = new Map(work.snapshot?.tasks.map(task => [task.id, task]));
    for (const thread of allThreads) runs.set(thread.id, thread.tasks.at(-1)!);
    return runs;
  }, [work.snapshot?.tasks, allThreads]);
  const goalContext = goalView ? work.goal : work.panel === 'results' || artifactsView || attentionView || work.importing ? undefined
    : work.goalForProject(work.creating ? work.newProjectId : selectedProjectId || work.projectId);
  const hasStructuredPlan = !!(goalContext || selectedItem?.goal || selectedItem?.specification || selectedItem?.acceptanceCriteria?.length);
  const managedChat = managing && !!selectedItem && !!selected;
  const availableSidebarWidth = workWidth - SIDEBAR_CONTENT_RESERVE;
  const compact = availableSidebarWidth < MIN_SIDEBAR_WIDTH;
  const sidebarWidth = Math.max(MIN_SIDEBAR_WIDTH, Math.min(
    preferredSidebarWidth, compact ? DEFAULT_SIDEBAR_WIDTH : availableSidebarWidth, MAX_SIDEBAR_WIDTH,
  ));
  const sidebarOpen = compact ? sidebarOverlay : !work.sidebarCollapsed;
  useLayoutEffect(() => {
    const root = rootRef.current!;
    setWorkWidth(root.clientWidth);
    const observer = new ResizeObserver(([entry]) => setWorkWidth(entry.contentRect.width));
    observer.observe(root);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (!sidebarOverlay) return;
    if (!compact) { setSidebarOverlay(false); return; }
    const frame = requestAnimationFrame(() => sidebarRef.current?.querySelector('button')?.focus());
    return () => cancelAnimationFrame(frame);
  }, [compact, sidebarOverlay]);
  const dismissSidebar = () => {
    setSidebarOverlay(false);
    sidebarToggle.current?.focus();
  };
  const navigateSidebar = (action: () => void) => {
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
    // A scroll that exposed the row can reach its listeners after the menu opens.
    if (contextMenu && event.timeStamp > contextMenu.openedAt && event.target !== menuRef.current) setContextMenuOpen(false);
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
  const projectMenuProps = (project: WorkProject) =>
    menuProps('项目操作', project.name, () => {
      const open = () => work.selectProject(project.id);
      const actions: WorkMenuAction[] = [
        { label: '打开项目', icon: project.id === 'unassigned' ? 'task' : 'project', run: () => navigateSidebar(open) },
        { label: '新建任务', icon: 'add', run: () => navigateSidebar(() => { open(); work.createItem(); }) },
      ];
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
  const taskMenuProps = (item: WorkItem, actions: WorkTaskMenuAction[] = [], preview?: () => void) => menuProps('任务操作', item.title, () => {
    const open = () => navigateSidebar(() => {
      setTaskPeek(undefined);
      work.select(item.id);
    });
    const property = (field: 'goals' | 'assignee' | 'projectId') => {
      open();
      setEditTaskProperty({ itemId: item.id, field });
    };
    const rows: WorkMenuAction[] = [
      { label: '打开完整详情', icon: 'open', group: 'open', run: open },
      { label: '与 Being 讨论', icon: 'conversation', group: 'open', run: () => void app.run(() => discussItem(item)) },
    ];
    if (preview) rows.unshift({ label: '预览', icon: 'panel-left', group: 'open', run: preview });
    const reopen = item.stage === 'done' || item.stage === 'cancelled';
    if (reopen || canCompleteTask(item)) rows.push({
      label: reopen ? '重开任务' : '完成任务', icon: reopen ? 'refresh' : 'check', group: 'edit',
      run: () => void app.run(() => work.moveItems([item.id], reopen ? 'todo' : 'done')),
    });
    rows.push(
      { label: '添加子任务', icon: 'add', group: 'edit', run: () => navigateSidebar(() =>
        work.createItem({ projectId: item.projectId, parentId: item.id, executor: item.executor })) },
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
      { label: '设置负责人', icon: 'person', group: 'organize', run: () => property('assignee') },
      ...actions.map(action => ({ ...action, group: 'organize' as const })),
      { label: '分享状态给其他 Being', icon: 'mail', group: 'share', run: () => setSharing({ itemId: item.id, endpoint }) },
      { label: '复制链接', icon: 'copy', group: 'share', run: () => copy(`beings://work/${item.id}`, '任务链接') },
      { label: '复制任务 ID', icon: 'copy', group: 'share', run: () => copy(item.id, '任务 ID') },
      { label: '删除任务', icon: 'delete', group: 'delete', danger: true, run: () => confirmDelete('item', item.id, item.title) },
    );
    return rows;
  });
  const sessionMenuProps = (id: string, title: string) => menuProps('会话操作', title, () => [
    { label: '打开执行记录', icon: 'open', run: () => navigateSidebar(() => work.select(id)) },
    { label: '复制链接', icon: 'copy', run: () => copy(`beings://work/${id}`, '会话链接') },
    { label: '复制会话 ID', icon: 'copy', run: () => copy(id, '会话 ID') },
    ...(work.snapshot?.importedTaskIds?.includes(id) ? [{ label: '删除任务', icon: 'delete' as const, danger: true,
      run: () => confirmDelete('importedTask', id, title) }] : []),
  ]);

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
  const projectGroups = useMemo(() => groupProjectTasks(work.projects, projectEntries), [work.projects, projectEntries]);
  const goalProjects = useMemo(() => goalDetails ? groupProjectTasks(work.projects, work.snapshot?.items || []) : [], [goalDetails, work.projects, work.snapshot?.items]);
  const latest = selected?.tasks.at(-1);
  const groups = useMemo(() => filters.slice(1).map(([key, label]) => ({ key, label, threads: threads.filter(thread => {
    const task = thread.tasks.at(-1)!;
    return key === 'active' ? workActive(task) : key === 'done' ? task.status === 'done' : !workActive(task) && task.status !== 'done';
  }) })), [threads]);
  const sessionQuery = work.query.trim().toLowerCase();
  const sessionFiltered = Boolean(sessionQuery) || work.filter !== 'all';
  const visible = (work.filter === 'all' ? threads : groups.find(group => group.key === work.filter)?.threads || []).filter(thread =>
    thread.tasks.some(task => `${task.brief || ''} ${task.userMessage || ''}`.toLowerCase().includes(sessionQuery)));
  const filterLabel = project?.name || (work.projectId === 'unassigned' ? '未分配项目' : filters.find(([key]) => key === work.filter)?.[1] || '全部工作');
  const headingExecutor = latest ? latest.executor || 'internal' : undefined;
  const title = selectedItem?.title || selected?.tasks[0].brief?.split('\n')[0] || '子智能体工作';
  const parentProject = work.projects.find(row => row.id === (work.creating ? work.newProjectId : selectedProjectId));
  const parentItem = selectedItem?.parentId ? work.snapshot?.items?.find(row => row.id === selectedItem.parentId) : undefined;
  const contextProject = parentProject || (!selectedProjectId && !work.creating ? project : undefined);
  const taskOverview = work.panel === 'items' && !work.importing && !work.itemId;
  const peeking = !!selectedItem && !work.selectedId && !work.importing && work.panel === 'items' &&
    taskPeek?.itemId === selectedItem.id && taskPeek.endpoint === endpoint && taskPeek.projectId === work.projectId;
  useEffect(() => {
    if (taskPeek && (taskPeek.endpoint !== endpoint || taskPeek.itemId !== work.itemId)) setTaskPeek(undefined);
  }, [taskPeek, endpoint, work.itemId]);
  useEffect(() => {
    if (editTaskProperty && editTaskProperty.itemId !== work.itemId) setEditTaskProperty(undefined);
  }, [editTaskProperty, work.itemId]);
  const collectionHeading = taskOverview || peeking;
  const projectPage = project && !work.importing && !work.creating && !work.selectedId && !work.sessionItemScope
    && (collectionHeading || artifactsView || work.panel === 'sessions') ? project : undefined;
  const inspectorOpen = !!project && projectInspector?.projectId === project.id && projectInspector.open;
  const collectionTitle = project?.name || (work.projectId === 'unassigned' ? '未分配项目' : '全部任务');
  const ancestors: WorkAncestor[] = [];
  if (goalView && work.goalId) ancestors.push({ kind: 'goal', id: '', title: '目标' });
  else if (!work.importing && (selectedItem || selected || work.creating || projectPage)) {
    const owningProject = projectPage || (peeking ? undefined : parentProject);
    const owningGoal = work.goalForProject(owningProject?.id);
    if (owningGoal) ancestors.push({ kind: 'goal', id: owningGoal.id, title: owningGoal.title });
    if (owningProject && !projectPage) ancestors.push({ kind: 'project', id: owningProject.id, title: owningProject.name });
    const parents: WorkAncestor[] = [];
    for (let parent = peeking ? undefined : parentItem; parent; parent = work.snapshot?.items?.find(row => row.id === parent?.parentId)) {
      parents.push({ kind: 'task', id: parent.id, title: parent.title });
    }
    ancestors.push(...parents.reverse());
    if (selectedItem && managedChat) ancestors.push({ kind: 'task', id: selectedItem.id, title: selectedItem.title });
  }
  const activeProjectId = !work.importing && (work.panel === 'items' || work.panel === 'sessions' || projectPage)
    ? (work.creating ? work.newProjectId : selectedTreeItemId ? selectedProjectId : work.projectId) : '';
  const artifacts = work.snapshot?.recentArtifacts || [];
  const overview = !selected && !work.creating && !work.importing && !managing;
  const unread = work.snapshot?.results?.unread || 0;
  const paneTitle = work.importing ? '导入 / 同步' : managedChat ? '执行对话' : selectedItem || selected ? title
    : work.creating ? '新建执行会话' : attentionView ? '待你处理' : goalView ? work.goal?.title || '目标' : work.panel === 'results' ? '工作结果' : projectPage ? projectPage.name : artifactsView ? '最近交付文件'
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
  const prepareStatusShare = (item: WorkItem, recipient: WorkAssignee, content: string) => {
    const link = workDraftLink(item.title, item.id, { kind: 'share', value: recipient.townId });
    const body = content.split('\n').map(line => `> ${line}`).join('\n');
    return app.draftWorkMessage(`请私信「${recipient.display || recipient.townId}」，分享 ${link} 的当前状态。\n\n${body}`);
  };
  const steering = latest?.status === 'running';
  const waitingForTurn = steering && work.currentAgent?.capabilities?.steer === false;
  const syncing = !work.creating && (!!work.syncError || latest?.status === 'unknown');
  const archiving = !work.creating && !syncing && hasStructuredPlan && selectedItem?.stage === 'in_progress' && latest && !workActive(latest);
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
  const visibleWorkId = !work.importing && (selectedItem?.id || (goalView ? work.goal?.id : taskOverview ? project?.id : selected?.id));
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
  const openSource = (scene: string, seq?: number) => void app.run(() => app.changeChatSession("select", scene, seq));
  const planningTarget = selectedItem || (goalView ? work.goal : undefined);
  const planWithBeing = (target: WorkItem | WorkGoal) => {
    const reference = workDraftLink(target.title, target.id, { kind: 'plan' });
    return app.run(() => app.draftWorkMessage(target.id.startsWith('work_')
      ? `/work 请先为 ${reference} 起草办理方案，列出步骤和验收条件，等我确认后再办理。`
      : `/work 帮我为 ${reference} 安排执行步骤和验收。`));
  };
  const openCanvas = () => setOrchestration({ targetId: planningTarget?.id, projectId: contextProject?.id || '', endpoint });
  const share = () => {
    if (latest) void app.run(() => app.draftWorkMessage(`一起看看 ${workDraftLink(title, latest.id)} 的执行情况。`, latest.sceneId));
  };
  const discussItem = (item: WorkItem) => {
    const { stage } = item;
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
  const sessionChat = (selected || work.creating) ? <div className={styles.sessionChat} data-composing={work.creating || undefined}>
    {!work.creating && latest && <div className={styles.sessionIdentity}>
      <span className={styles.sessionState} role="status" aria-label="实际运行状态">
        <WorkExecutorMark executor={latest.executor || 'internal'} showName />
        <span>{syncing ? '状态待核对' : workStatus[latest.status]}</span>
      </span>
      {conversationItem && <WorkButton onClick={() => work.select(conversationItem.id)}>打开所属任务</WorkButton>}
      {!conversationItem && <small>独立会话</small>}
      {work.awaitingStop && <span role="status">等待停止回执</span>}
      {(work.syncError || syncing) && <WorkButton onClick={refreshSession}>重新核对</WorkButton>}
      <details className={styles.standaloneSessionInfo}>
        <summary className={styles.detailDisclosure}><WorkIcon name="folder" width="14" height="14" /><span>会话信息</span></summary>
        <p>会话 ID · {selected?.id}</p>
        {(latest.workdir || currentProject?.directory) && <p>工作目录 · {latest.workdir || currentProject?.directory}</p>}
        {conversation.length > 0 && <ol aria-label="运行历史">{conversation.map(({ task }, index) =>
          <li key={task.id}><WorkButton onClick={() => {
            work.resultTurnId = task.id;
            work.changed();
          }}>{'第 ' + (index + 1) + ' 轮 · ' + workStatus[task.status]}</WorkButton></li>)}
        </ol>}
      </details>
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
        {work.sending && (draft || draftAttachments.length > 0) && (!latest || !workActive(latest)) && <div className={styles.turn}>{draft && <div className={styles.userMessage}><ChatMessageMarkdown sent content={draft} className={styles.bubble} onPlace={openPlace} /></div>}<div className={styles.progress} role="status"><StatusMark status="running" size={14} color="currentColor" fillOpacity={0} /><span>正在发送…</span></div></div>}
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
            {latest && workActive(latest) && <IconButton type="button" label={latest.status === 'queued' ? '撤回排队的运行' : '停止本轮运行'}
              disabled={work.sending || !!work.awaitingStop || !!work.syncError || !work.sessionRunTarget} onClick={() => {
                const target = work.sessionRunTarget;
                if (target) setStopConfirm({ endpoint, target, title });
              }}><WorkIcon name="stop" width="14" height="14" /></IconButton>}
            {latest && !workActive(latest) && latest.status !== 'done' && latest.status !== 'unknown' && <button type="button" disabled={work.sending || !work.ready || archiving} onClick={() => void work.retry(latest, sceneId).catch(app.toastError)}>重试这次运行</button>}
            {(!latest || !workActive(latest) || steering && !waitingForTurn) && <IconButton className={`${styles.send} ${styles.primaryButton}`} type="submit" label={work.sending ? '正在发送' : steering ? '追加指令' : '发送'} disabled={!canSubmit}><WorkIcon name="send" width="16" height="16" /></IconButton>}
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
  const attention = <WorkAttention key={work.endpoint} work={work} queue={attentionQueue}
    discussItem={item => void app.run(() => app.draftWorkMessage(
      item.reason ? beingTaskActions.blocked.draft(workDraftLink(item.title, item.id))
        : beingTaskActions[item.stage].draft(workDraftLink(item.title, item.id, { kind: 'stage', value: item.stage })), item.sourceSceneId))}
    discuss={prompt => void app.run(() => app.draftWorkMessage('/work ' + prompt))} />;
  const sidebar = endpoint && <WorkspaceDrawer as="aside" ref={sidebarRef} edge="left" open={sidebarOpen}
    id="work-session-navigation" className={styles.sidebar} aria-label="事项导航" style={{ width: sidebarWidth }}>
    <div className={styles.sidebarContent}>
      <header className={styles.sidebarHeading}>
        <span className={styles.sidebarBadge}><WorkIcon name="clipboard" width="14" height="14" /></span>
        <h2>事项</h2>
        <div className={styles.sidebarHeadingActions}>
          <WorkIconButton icon="add" compact label="新建任务" aria-haspopup="dialog" onClick={() => navigateSidebar(() => work.createItem())} />
          <WorkIconButton icon="more" compact label="事项侧栏操作" title="更多事项操作" popoverTarget="work-sidebar-actions" aria-haspopup="dialog" />
          <WorkPopover id="work-sidebar-actions" className={styles.displayMenu} label="事项侧栏操作" align="end"
            initialFocus="button:enabled" onClick={event => {
              if ((event.target as Element).closest('button:enabled')) event.currentTarget.hidePopover();
            }}>
            <button type="button" onClick={() => setProjectSearchOpen(!projectSearchOpen)}>
              <WorkIcon name="search" width="16" height="16" />{projectSearchOpen ? '关闭项目搜索' : '查找项目或任务'}
            </button>
            {projectGroups.some(group => group.id === 'unassigned') && <button type="button" onClick={() => navigateSidebar(() => work.selectProject('unassigned'))}>
              <WorkIcon name="list" width="16" height="16" />未分配项目
            </button>}
            {work.panel !== 'results' && <button type="button" onClick={() => navigateSidebar(() => work.openPanel('results', '', true))}>
              <WorkIcon name="mail" width="16" height="16" />工作结果{unread > 0 && <small>{unread} 未读</small>}
            </button>}
            <button type="button" disabled={work.importLoading || work.importSaving} onClick={() => navigateSidebar(() => void work.openImports())}>
              <WorkIcon name="download" width="16" height="16" />导入 / 同步
            </button>
            <button type="button" onClick={() => navigateSidebar(() => app.openWorkAgentSettings())}>
              <WorkIcon name="settings" width="16" height="16" />执行器连接
            </button>
          </WorkPopover>
        </div>
      </header>
      <nav className={styles.filters} aria-label="事项视图">
        <button type="button" aria-description={attentionCount ? `${attentionCount} 项待处理` : undefined}
          aria-current={attentionView ? 'page' : undefined} onClick={() => navigateSidebar(() => {
            work.attentionStage = 'all';
            work.openPanel('attention');
          })}>
          <WorkIcon name="help-circle" width="14" height="14" />
          <span>待你处理</span>{attentionCount > 0 && <small aria-hidden="true">{attentionCount}</small>}
        </button>
        <button type="button" aria-current={collectionHeading && !work.projectId ? 'page' : undefined}
          onClick={() => navigateSidebar(() => work.selectProject(''))}>
          <WorkIcon name="list" width="14" height="14" /><span>全部任务</span>
        </button>
        <button type="button" aria-current={goalView ? 'page' : undefined} onClick={() => navigateSidebar(() => work.openGoals())}>
          <WorkIcon name="goal" width="14" height="14" /><span>目标</span>
        </button>
        <button type="button" aria-current={artifactsView && !work.importing && !project ? 'page' : undefined}
          onClick={() => navigateSidebar(() => work.openPanel('artifacts', '', true))}>
          <WorkIcon name="file" width="14" height="14" /><span>成果</span>
        </button>
        <button type="button" aria-current={work.panel === 'sessions' && !work.importing ? 'page' : undefined}
          onClick={() => navigateSidebar(() => work.openPanel('sessions', '', true, ''))}>
          <WorkIcon name="terminal" width="14" height="14" /><span>执行</span>
        </button>
      </nav>
      {(work.pinnedViews.length > 0 || work.savedTaskViews.some(view => view.pinned)) &&
        <nav className={`${styles.filters} ${projectStyles.favorites}`} aria-label="我的视图">
          {work.pinnedViews.map(view => <button key={view} type="button" aria-current={work.panel === view && !work.itemId ? 'page' : undefined}
            onClick={() => navigateSidebar(() => work.openPanel(view, '', true))}>{auxiliaryViewLabels[view]}</button>)}
          {work.savedTaskViews.filter(view => view.pinned).map(view => <button key={view.name} type="button"
            aria-current={work.activeSavedTaskView === view.name && !work.itemId ? 'page' : undefined}
            onClick={() => navigateSidebar(() => work.openSavedTaskView(view))}>{view.name}</button>)}
        </nav>}
      <WorkProjectList key={endpoint} projects={projectGroups} activeProjectId={activeProjectId} selectedItemId={selectedTreeItemId}
        visible={sidebarOpen} searchOpen={projectSearchOpen}
        add={() => openProjectEditor(goalView ? work.goalId || undefined : undefined)} projectMenu={projectMenuProps}
        taskMenu={row => row.id.startsWith('work_') ? taskMenuProps(row) : sessionMenuProps(row.id, row.title)}
        selectProject={id => navigateSidebar(() => work.selectProject(id))} selectTask={id => navigateSidebar(() => work.select(id))} />
    </div>
    <PanelResizeHandle panel={sidebarRef} label="调整事项侧栏宽度" edge="right" width={sidebarWidth} onResize={resizeSidebar}
      initial={DEFAULT_SIDEBAR_WIDTH} min={MIN_SIDEBAR_WIDTH} max={MAX_SIDEBAR_WIDTH} reserve={SIDEBAR_CONTENT_RESERVE} disabled={compact || !sidebarOpen} />
  </WorkspaceDrawer>;
  const main = <div className={styles.workMain}>
    <header className={styles.header} data-task-collection-header={endpoint && hasSnapshot && collectionHeading || undefined}>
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
      </div>}
      <div className={styles.breadcrumb}>
        {ancestors.length > 0 && <nav className={styles.headerPath} aria-label="上级位置" data-long={ancestors.length > 2 || undefined}>
          <ol className={styles.pathInline}>
            {[ancestors[0], undefined, ...ancestors.slice(1).slice(-1)].map(entry => entry
              ? <li className={styles.pathStep} key={entry.kind + entry.id}>
                <button className={styles.pathButton} type="button" title={entry.title} onClick={() => navigateSidebar(() => work.openAncestor(entry))}>{entry.title}</button>
                <WorkIcon className={styles.pathArrow} name="chevron-right" width="12" height="12" />
              </li>
              : <li className={styles.pathOverflow} key="overflow">
                <WorkIconButton icon="chevron-down" label="查看上级位置" popoverTarget="work-ancestor-menu" aria-haspopup="dialog" />
                <WorkPopover id="work-ancestor-menu" className={styles.displayMenu} label="上级位置"
                  width={320} initialFocus="button"
                  onClick={event => { if ((event.target as Element).closest('button')) event.currentTarget.hidePopover(); }}>
                  {ancestors.map(entry => <button type="button" key={entry.kind + entry.id} title={entry.title} onClick={() => navigateSidebar(() => work.openAncestor(entry))}>
                    <WorkIcon name={entry.kind === 'goal' ? 'goal' : entry.kind === 'project' ? 'project' : 'task'} width="16" height="16" />
                    <span>{entry.title}</span>
                  </button>)}
                </WorkPopover>
                <WorkIcon className={styles.pathArrow} name="chevron-right" width="12" height="12" />
              </li>)}
          </ol>
        </nav>}
        {!work.importing && headingExecutor !== undefined && <WorkExecutorMark executor={headingExecutor} />}
        <h1 id="view-title" ref={headingRef} tabIndex={-1} aria-current={ancestors.length ? 'page' : undefined} title={endpoint ? peeking ? collectionTitle : paneTitle : undefined}>{endpoint ? peeking ? collectionTitle : paneTitle : '事项'}</h1>
      </div>
      {endpoint && hasSnapshot && collectionHeading && <div ref={setTaskToolbarHost} className={styles.taskToolbarHost} />}
      <div className={styles.headerActions}>
        {endpoint && goalView && !work.goalId && <WorkButton className={styles.headerCommand} variant="primary" icon="add"
          aria-label="新建目标" aria-haspopup="dialog" onClick={() => work.createGoal()}><span>新建目标</span></WorkButton>}
        {goalDetails && <WorkIconButton className={styles.headerSecondary} icon="edit" label="编辑目标" aria-haspopup="dialog" onClick={() => work.editGoal(goalDetails)} />}
        {endpoint && canRefreshSession &&
          <WorkIconButton className={styles.headerSecondary} icon="refresh" label="刷新会话状态" pending={work.refreshingSession} onClick={refreshSession} />}
        {endpoint && !work.importing && <>
          <WorkIconButton className={styles.displayTrigger} icon="more" label="更多事项操作" popoverTarget="work-display-settings" aria-haspopup="dialog" />
          <WorkPopover id="work-display-settings" className={styles.displayMenu} label="更多事项操作"
            align="end" initialFocus="button:enabled:not([tabindex='-1'])"
            onClick={event => {
              const button = (event.target as Element).closest('button:enabled');
              if (button) event.currentTarget.hidePopover();
            }}>
            {goalView && !work.goalId && <button type="button" onClick={() => void discussGoal()}>
              <WorkIcon name="conversation" width="16" height="16" />让 Being 创建目标
            </button>}
            {(selectedItem && !managedChat || goalDetails || taskOverview && project || selected) &&
              <div role="group" aria-label="当前对象操作">
                {canRefreshSession && <button className={styles.compactAction} type="button" disabled={work.refreshingSession} onClick={refreshSession}>
                  <WorkIcon name="refresh" width="16" height="16" />刷新会话状态
                </button>}
                {selectedItem && !managedChat && <>
                  {!!selectedItem.runIds.length && <button type="button" onClick={() => work.openTaskSessions(selectedItem)}>
                    <WorkIcon name="time" width="16" height="16" />查看任务的执行会话
                  </button>}
                  <button type="button" onClick={() => revealWorkTaskSection(work, 'task-workflow')}>
                    <WorkIcon name="settings" width="16" height="16" />高级执行设置
                  </button>
                  {canOpenItemRun && !nativeSession?.nativeOpen?.target && <button type="button" onClick={() => work.select(itemRun)}>
                    <WorkIcon name="conversation" width="16" height="16" />打开执行对话
                  </button>}
                  <button type="button" onClick={() => setSharing({ itemId: selectedItem.id, endpoint })}>
                    <WorkIcon name="mail" width="16" height="16" />分享状态给其他 Being
                  </button>
                  <button type="button" data-danger aria-haspopup="dialog" onClick={() => confirmDelete('item', selectedItem.id, selectedItem.title)}>
                    <WorkIcon name="delete" width="16" height="16" />删除任务
                  </button>
                </>}
                {goalDetails && <>
                  <button className={styles.compactAction} type="button" aria-haspopup="dialog" onClick={() => work.editGoal(goalDetails)}>
                    <WorkIcon name="edit" width="16" height="16" />编辑目标
                  </button>
                  <button type="button" data-danger aria-haspopup="dialog" onClick={() => confirmDelete('goal', goalDetails.id, goalDetails.title)}>
                    <WorkIcon name="delete" width="16" height="16" />删除目标
                  </button>
                </>}
                {taskOverview && project && <>
                  <button type="button" onClick={() => setRenamingProject({ endpoint, project })} aria-haspopup="dialog">
                    <WorkIcon name="edit" width="16" height="16" />重命名项目
                  </button>
                  {project.directory ? <button type="button" onClick={() => copy(project.directory, '项目路径')}>
                    <WorkIcon name="copy" width="16" height="16" />复制项目路径
                  </button> : <button type="button" onClick={() => attachProjectDirectory(project.id)}>
                    <WorkIcon name="folder" width="16" height="16" />关联文件夹
                  </button>}
                  <button type="button" data-danger aria-haspopup="dialog" onClick={() => confirmDelete('project', project.id, project.name)}>
                    <WorkIcon name="delete" width="16" height="16" />删除项目
                  </button>
                </>}
                {nativeSession?.nativeOpen && (nativeSession.nativeOpen.target !== 'work' || !selected) && <button type="button" onClick={() => void app.run(() => work.openNativeSession(nativeSession.id))}>
                  <WorkIcon name={nativeSession.nativeOpen.target ? "conversation" : "open"} width="16" height="16" />{nativeSession.nativeOpen.label}
                </button>}
                {linkedItem && <button type="button" onClick={() => work.select(linkedItem.id)}>打开所属任务</button>}
                {selected && !selectedItem && <button type="button" disabled={work.detailLoading} onClick={conversationItem ? () => void app.run(() => discussItem(conversationItem)) : share}>
                  <WorkIcon name="conversation" width="16" height="16" />
                  {conversationItem ? '与 Being 讨论' : '与 Being 一起看'}
                </button>}
                {selected && work.snapshot?.importedTaskIds?.includes(selected.id) && <button type="button" data-danger aria-haspopup="dialog"
                  onClick={() => confirmDelete('importedTask', selected.id, title)}>
                  <WorkIcon name="delete" width="16" height="16" />移除导入会话
                </button>}
              </div>}
            <div className={styles.menuTools} role="group" aria-label="事项视图">
              {(['sessions', 'results', 'artifacts'] as const).map(view => work.panel === view && !selected && !work.creating &&
                <button key={view} type="button" onClick={() => work.togglePinnedView(view)}>
                  <WorkIcon name="related" width="16" height="16" />{work.pinnedViews.includes(view) ? '取消固定' : '固定'}{auxiliaryViewLabels[view]}
                </button>)}
              {taskOverview && <button type="button" onClick={() => void delegate()}>
                <WorkIcon name="conversation" width="16" height="16" />让 Being 安排
              </button>}
              {(overview || taskOverview) && !project?.goalId && <button type="button" onClick={() => navigateSidebar(() => work.startNew(project?.id))}>
                <WorkIcon name="add" width="16" height="16" />新建执行会话
              </button>}
              {!overview && <button type="button" onClick={() => navigateSidebar(() => work.openPanel('sessions', '', true))}>
                <WorkIcon name="time" width="16" height="16" />执行记录
              </button>}
              {!artifactsView && <button type="button" onClick={() => navigateSidebar(() => work.openPanel('artifacts', '', true))}>
                <WorkIcon name="file" width="16" height="16" />最近交付文件
              </button>}
              {work.panel !== 'results' && <button type="button" aria-label="工作结果" onClick={() => navigateSidebar(() => work.openPanel('results', '', true))}>
                <WorkIcon name="mail" width="16" height="16" />工作结果{unread > 0 && <small>{unread} 未读</small>}
              </button>}
            </div>
            <div className={styles.menuTools} role="group" aria-label="事项工具">
              {!selectedItem && !goalView && <button type="button" onClick={openCanvas}><WorkIcon name="workflow" width="16" height="16" />任务编排</button>}
              <button type="button" disabled={work.importLoading || work.importSaving} onClick={() => navigateSidebar(() => void work.openImports())}><WorkIcon name="download" width="16" height="16" />导入 / 同步</button>
              <button type="button" onClick={() => app.openWorkAgentSettings()}><WorkIcon name="settings" width="16" height="16" />执行器连接</button>
            </div>
          </WorkPopover>
        </>}
        <SplitChatToggle expanded={app.chatSplitOpen} onToggle={() => { app.toggleChatSplit(); work.chatSplitPreference = app.chatSplitOpen; }} icon="rail-chat" />
        <WorkIconButton icon="close" label="关闭事项" onClick={app.closePlace} />
      </div>
    </header>
    {!attentionView && (workError || attentionQueue.offline) && <div className={styles.workReadError} data-stale={hasSnapshot || undefined}
      role={attentionQueue.offline ? 'status' : 'alert'}>
      <WorkIcon name={attentionQueue.offline ? 'info' : 'error'} width="14" height="14" />
      <span>{attentionQueue.offline ? (work.snapshot ? '当前离线，显示上次读取的事项' : '当前离线，暂无法读取事项') : workError}</span>
      {!attentionQueue.offline && <WorkButton onClick={() => { work.error = ''; void work.refresh(); }}>重试</WorkButton>}
    </div>}
    {!endpoint ? <EmptyResults quiet title="连接 Being，开始工作" action={{ label: '连接 Being', onClick: () => app.showSettings() }} /> :
      <section ref={detailRef} className={styles.detail} aria-label="工作对话" inert={compact && sidebarOpen}
        onScrollCapture={event => {
          const node = event.target;
          const restored = restoredScroll.current;
          if (node instanceof HTMLElement && node.dataset.workScroll && !node.closest('[data-work-under-peek]') && restored?.view === viewKey && restored.elements.has(node))
            work.viewScroll.set(viewKey + ':' + node.dataset.workScroll, { top: node.scrollTop, left: node.scrollLeft });
        }}>
        {projectPage && <nav className={projectStyles.viewTabs} aria-label="项目视图">
          <button type="button" aria-current={collectionHeading && !work.projectOverview ? 'page' : undefined} onClick={() => work.selectProject(projectPage.id)}>任务</button>
          <button type="button" aria-current={work.projectOverview ? 'page' : undefined} onClick={() => work.openProject(projectPage.id)}>概览</button>
          <button type="button" aria-current={work.panel === 'sessions' ? 'page' : undefined} onClick={() => work.openProjectPanel('sessions', projectPage.id)}>执行</button>
          <button type="button" aria-current={artifactsView ? 'page' : undefined} onClick={() => work.openProjectPanel('artifacts', projectPage.id)}>成果</button>
        </nav>}
        {attentionView ? <div className={styles.itemsPanel} data-attention-panel>{attention}</div>
          : awaitingFirstRead ? <div className={styles.workLoading} role="status">
            <span className={styles.srOnly}>{goalView ? '正在读取目标…' : '正在读取事项…'}</span>
            <div aria-hidden="true"><span /><span /><span /></div>
          </div>
          : !hasSnapshot && !work.importing ? null
          : goalView ? goalDetails ? <WorkGoalDetail key={goalDetails.id} goal={goalDetails} sceneId={sceneId} openSource={openSource} work={work} projects={goalProjects}
            addProject={openProjectEditor} discuss={(goal, stage) => void discussGoal(goal, stage)} plan={planWithBeing} openCanvas={openCanvas}
            delegate={project => void delegate(project)} onPlace={openPlace} openArtifact={url => void app.api.openBrowser(url).catch(app.toastError)}
            projectMenu={projectMenuProps} taskMenu={taskMenuProps} toastError={app.toastError} rowRuns={rowRuns} attentionById={attentionById} />
            : work.goalId ? <div className={styles.empty}><p role="alert">找不到这个事项目标。</p></div>
            : <WorkGoalList key={endpoint} work={work} menu={goalMenuProps} toastError={app.toastError} />
          : artifactsView && !work.importing ? <WorkArtifactsPanel key={projectPage?.id || 'all'} artifacts={artifacts} work={work} scopeProjectId={projectPage?.id} />
          : taskOverview && work.projectOverview && project ? <WorkProjectOverview key={project.id} project={project} work={work}
            copyDirectory={() => copy(project.directory, '项目路径')} attachDirectory={() => attachProjectDirectory(project.id)}
            showTasks={() => work.selectProject(project.id)} showSessions={() => work.openProjectPanel('sessions', project.id)}
            showResult={(id, resultId) => work.select(id, resultId)} taskMenu={taskMenuProps} toastError={app.toastError} />
          : managing ? <>
            {managedChat && sessionChat}
            <WorkItemsPanel openSource={openSource} key={work.endpoint} work={work} scopedTasks={scopedTasks} matchingTasks={matchingTasks} sceneId={sceneId} copyDirectory={directory => copy(directory, '工作树目录')}
              viewingConversation={managedChat}
              beingAction={selectedItem && { label: beingTaskActions[selectedItem.stage].label, open: () => discussItem(selectedItem) }}
              plan={planWithBeing} openCanvas={openCanvas} sendResult={sendResult} taskMenuProps={(row, actions, preview) => row.id.startsWith('work_') ? taskMenuProps(row, actions, preview) : sessionMenuProps(row.id, row.title)}
              editProperty={editTaskProperty}
              attachProjectDirectory={attachProjectDirectory} toolbarHost={taskToolbarHost} peek={peeking}
              onPeek={itemId => setTaskPeek({ endpoint, projectId: work.projectId, itemId })}
              expandPeek={() => {
                setTaskPeek(undefined);
                requestAnimationFrame(() => headingRef.current?.focus({ preventScroll: true }));
              }}
              closePeek={() => { setTaskPeek(undefined); work.back(); }}
              inspector={project ? { open: inspectorOpen,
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
        : work.importing ? work.importCatalog ? <WorkImports key={work.endpoint} work={work} catalog={work.importCatalog} onSynced={app.toast} /> : <div className={styles.empty}><h2>{work.importLoading ? '正在读取同步清单…' : '无法读取同步清单'}</h2>{work.importError && <p role="alert">{work.importError}</p>}<button onClick={() => navigateSidebar(() => void work.openImports())} disabled={work.importLoading}>重试</button></div> : !work.creating && (!selected || !latest) ? <div className={styles.overview} data-work-scroll="page">
          {project?.directory && <p className={styles.overviewDirectory}><WorkIcon name="folder" width="14" height="14" />{project.directory}</p>}
          <div className={styles.sessionFilters} role="group" aria-label="执行记录工具栏">
            <WorkSearchField clear={work.query ? () => { work.query = ''; work.changed(); } : undefined} clearLabel="清除会话搜索">
              <input type="search" aria-label="搜索会话" placeholder="搜索会话" value={work.query} onChange={event => { work.query = event.target.value; work.changed(); }} />
            </WorkSearchField>
            <select aria-label="筛选会话状态" value={work.filter} onChange={event => { work.filter = event.target.value; work.changed(); }}>
              {filters.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
          {!visible.length ? !workError && !attentionQueue.offline && <EmptyResults quiet compact={sessionFiltered}
            title={sessionFiltered ? '没有匹配的会话' : '暂无会话'}
            description={sessionFiltered ? '换个关键词，或查看所有会话状态。' : '运行记录和导入的会话会显示在这里。'}
            action={sessionFiltered ? { label: '清除筛选', onClick: () => { work.query = ''; work.filter = 'all'; work.changed(); } } : undefined}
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
    className={styles.work} style={workTheme} ref={rootRef} data-work-popover-boundary="" data-warm-tooltip-scope="" onKeyDown={event => {
    if (event.key === 'Escape' && compact && sidebarOpen && !event.defaultPrevented && !(event.target as Element).closest('dialog[open]') && !event.currentTarget.querySelector(':popover-open')) {
      event.preventDefault();
      dismissSidebar();
    }
  }}>
    <div className={styles.columns} data-compact={compact} data-sidebar-docked={!!endpoint && sidebarOpen && !compact || undefined}>
      {sidebar}
      {endpoint && compact && sidebarOpen && <button className={styles.sidebarBackdrop} tabIndex={-1} aria-hidden="true" onClick={dismissSidebar} />}
      {main}
    </div>
    <WorkGoalEditor key={endpoint} work={work} />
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
    {sharingItem && <WorkStatusShareDialog key={sharingItem.id} item={sharingItem} self={app.town.live?.beingId}
      close={() => setSharing(undefined)} prepare={(recipient, content) => prepareStatusShare(sharingItem, recipient, content)} />}
    {orchestration?.endpoint === endpoint && orchestration.targetId === planningTarget?.id && <WorkOrchestration key={endpoint} target={planningTarget} work={work} initialProjectId={orchestration.projectId}
      prepare={(message, target) => app.draftWorkMessage(`${message}\n\n项目：${workDraftLink(target.name, target.id, { kind: 'project' })}`)}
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
