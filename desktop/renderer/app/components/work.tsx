import { EmptyResults } from '../../shared/components/empty-results';
import { dispatchShortcuts, isContextMenuShortcut, shortcutAria, shortcutKeys, shortcuts, useKeyboard, useShortcutBindings } from '../../shared/shortcuts';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { AppModel } from '../models/app';
import type { SceneTask, SubagentStep, WorkProject } from '../../../shared/types';
import { workCompletion, workNeedsAttention, workStages, type WorkAssignee, type WorkGoal, type WorkItem, type WorkResult, type WorkStage } from '../../../shared/work';
import { workImageAccept } from '../../../shared/work-attachments';
import { workTaskList, workActive, workStatus, workTurnRequest } from '../models/work';
import { useModel } from '../../shared/hooks/use-model';
import { useMenuDismiss } from '../../shared/hooks/use-menu-dismiss';
import { Icon, type IconName } from '../../shared/icons/icon';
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
import { WorkViewSwitch } from './work-view-switch';
import { WorkItemsPanel } from './work-items';
import { WorkAttention } from './work-attention';
import { WorkGoalsPanel } from './work-goals';
import { WorkStatusShareDialog } from './work-status-share';
import { WorkProjectTree } from './work-project-tree';
import { WorkProjectEditor } from './work-project-editor';
import { WorkExecutorMark } from './work-executor-mark';
import { WorkOrchestration } from './work-automation';
import { WorkModelPicker } from './work-model-picker';
import { WorkAttachmentTile } from './work-attachment';
import { WorkArtifactsPanel } from './work-artifacts';
import styles from './work.module.scss';

const filters = [['all', '全部会话'], ['active', '进行中'], ['attention', '需关注'], ['done', '已完成']] as const;
const DEFAULT_SIDEBAR_WIDTH = 220;
type WorkMenuAction = { label: string; icon: IconName; run: () => void; danger?: boolean };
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
  const town = useModel(app.town);
  const beingId = app.snapshot?.settings.being || '';
  const openPlace = useCallback(({ view, id, resultId }: PlaceTarget) => {
    if (view === 'work') app.openWork(id, false, resultId);
    else app.navigate(view, id);
  }, [app]);
  const rootRef = useRef<HTMLDivElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const sidebarToggle = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [sidebarWidth, resizeSidebar] = usePanelWidth('work-navigation', DEFAULT_SIDEBAR_WIDTH);
  const [workWidth, setWorkWidth] = useState(Infinity);
  const [sidebarOverlay, setSidebarOverlay] = useState(false);
  const [projectSearchOpen, setProjectSearchOpen] = useState(false);
  const [peekId, setPeekId] = useState<string>();
  const [inspectorProject, setInspectorProject] = useState<string>();
  const [collectionHeader, setCollectionHeader] = useState<HTMLDivElement | null>(null);
  const [sharing, setSharing] = useState<{ itemId: string; endpoint: string }>();
  const [orchestration, setOrchestration] = useState<{ projectId: string; endpoint: string; targetId?: string }>();
  const [projectEditor, setProjectEditor] = useState<{ endpoint: string; goalId?: string; directoryRequired?: boolean }>();
  const sharingItem = sharing?.endpoint === work.endpoint ? work.snapshot?.items?.find(item => item.id === sharing.itemId) : undefined;
  const allThreads = work.threads;
  const projectEntries = useMemo(() => workTaskList(work.snapshot, allThreads, true), [work.snapshot, allThreads]);
  const listedTasks = useMemo(() => projectEntries.filter(row => !row.id.startsWith('agent_')), [projectEntries]);
  const selected = work.selected;
  const selectedItem = work.item;
  const itemRun = selectedItem?.activeRun?.taskId || selectedItem?.runIds.at(-1);
  const canOpenItemRun = itemRun && allThreads.some(thread => thread.tasks.some(task => task.id === itemRun));
  const selectedProjectId = selectedItem ? selectedItem.projectId || 'unassigned' : selected ? selected.tasks[0].projectId || 'unassigned' : '';
  const managing = work.panel !== 'sessions' && !work.importing;
  const goalView = work.panel === 'goals' && !work.importing;
  const artifactsView = work.panel === 'artifacts';
  const attentionView = work.panel === 'attention' && !work.importing;
  const attentionCount = useMemo(() => (work.snapshot?.items || []).filter(item => workNeedsAttention(item)).length, [work.snapshot?.items]);
  const goalContext = goalView ? work.goal : work.panel === 'results' || artifactsView || attentionView || work.importing ? undefined
    : work.goalForProject(work.creating ? work.newProjectId : selectedProjectId || work.projectId);
  const hasStructuredPlan = !!(goalContext || selectedItem?.goal || selectedItem?.specification || selectedItem?.acceptanceCriteria?.length);
  const managedChat = managing && !!selectedItem && !!selected;
  const sidebarReserve = 320;
  const compact = workWidth < 760 || workWidth - sidebarWidth < sidebarReserve;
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
    requestAnimationFrame(() => sidebarToggle.current?.focus());
  };
  const navigateSidebar = (action: () => void) => {
    action();
    if (compact && sidebarOverlay) {
      setSidebarOverlay(false);
      requestAnimationFrame(() => headingRef.current?.focus());
    }
  };
  const endpoint = app.snapshot?.settings.endpoint || '';
  const openProjectEditor = (goalId?: string) => setProjectEditor({ endpoint, goalId });
  const attachProjectDirectory = (id: string) => void work.attachProjectDirectory(app.api, id).catch(app.toastError);
  const menuRef = useRef<HTMLDivElement>(null);
  const [contextMenu, setContextMenu] = useState<{ label: string; title: string; actions: WorkMenuAction[]; opener: HTMLButtonElement; x: number; y: number; openedAt: number }>();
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
  useMenuDismiss(!!contextMenu, menuRef, () => setContextMenu(undefined), event => {
    // A scroll that exposed the row can reach its listeners after the menu opens.
    if (contextMenu && event.timeStamp > contextMenu.openedAt && event.target !== menuRef.current) setContextMenu(undefined);
  });
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu || !contextMenu) return;
    menu.style.left = `${Math.max(8, Math.min(contextMenu.x, window.innerWidth - menu.offsetWidth - 8))}px`;
    menu.style.top = `${Math.max(8, Math.min(contextMenu.y, window.innerHeight - menu.offsetHeight - 8))}px`;
    menu.querySelector('button')?.focus({ preventScroll: true });
  }, [contextMenu]);
  const menuProps = (label: string, title: string, actions: () => WorkMenuAction[]) => {
    const open = (event: MouseEvent<HTMLButtonElement> | KeyboardEvent<HTMLButtonElement>) => {
      event.preventDefault();
      event.stopPropagation();
      const opener = event.currentTarget;
      const bounds = opener.getBoundingClientRect();
      setContextMenu({ label, title, actions: actions(), opener, openedAt: event.timeStamp,
        x: 'clientX' in event ? event.clientX : bounds.left, y: 'clientY' in event ? event.clientY : bounds.bottom });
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
  const projectMenuProps = (project: WorkProject, toggle?: { expanded: boolean; run: () => void }) =>
    menuProps('项目操作', project.name, () => {
      const open = () => work.selectProject(project.id);
      const actions: WorkMenuAction[] = [
        { label: '打开项目', icon: 'lucide-folder', run: () => navigateSidebar(open) },
        { label: '新建任务', icon: 'chat-plus', run: () => navigateSidebar(() => { open(); work.createItem(); }) },
      ];
      if (toggle) actions.push({ label: toggle.expanded ? '收起项目' : '展开项目',
        icon: toggle.expanded ? 'chat-chevron-right' : 'chat-chevron-down', run: toggle.run });
      if (project.directory) actions.push({ label: '复制项目路径', icon: 'chat-copy', run: () => copy(project.directory, '项目路径') });
      else if (project.id !== 'unassigned') actions.push({ label: '关联文件夹', icon: 'lucide-folder', run: () => attachProjectDirectory(project.id) });
      if (project.id !== 'unassigned') actions.push({ label: '删除项目', icon: 'lucide-trash', danger: true,
        run: () => confirmDelete('project', project.id, project.name) });
      return actions;
    });
  const goalMenuProps = (goal: WorkGoal) => menuProps('目标操作', goal.title, () => [
    { label: '打开目标', icon: 'rail-goal', run: () => work.openGoals(goal.id) },
    { label: '删除目标', icon: 'lucide-trash', danger: true, run: () => confirmDelete('goal', goal.id, goal.title) },
  ]);
  const taskMenuProps = (item: WorkItem) => menuProps('任务操作', item.title, () => [
    { label: '查看任务详情', icon: 'chat-external-link', run: () => navigateSidebar(() => work.select(item.id)) },
    { label: beingTaskActions[item.stage].label, icon: 'rail-chat', run: () => void app.run(() => discussItem(item)) },
    { label: '分享状态给其他 Being', icon: 'rail-mail', run: () => setSharing({ itemId: item.id, endpoint }) },
    { label: '复制链接', icon: 'chat-copy', run: () => copy(`beings://work/${item.id}`, '任务链接') },
    { label: '复制任务 ID', icon: 'chat-copy', run: () => copy(item.id, '任务 ID') },
    { label: '删除任务', icon: 'lucide-trash', danger: true, run: () => confirmDelete('item', item.id, item.title) },
  ]);
  const sessionMenuProps = (id: string, title: string) => menuProps('会话操作', title, () => [
    { label: '打开执行记录', icon: 'chat-external-link', run: () => navigateSidebar(() => work.select(id)) },
    { label: '复制链接', icon: 'chat-copy', run: () => copy(`beings://work/${id}`, '会话链接') },
    { label: '复制会话 ID', icon: 'chat-copy', run: () => copy(id, '会话 ID') },
    ...(work.snapshot?.importedTaskIds?.includes(id) ? [{ label: '删除任务', icon: 'lucide-trash' as const, danger: true,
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
    setContextMenu(undefined);
    setDeleting(undefined);
    setProjectEditor(undefined);
    setProjectSearchOpen(false);
    setPeekId(undefined);
    setInspectorProject(undefined);
    void work.refresh();
    return work.watch(app.api);
  }, [work, app.api, endpoint]);
  const threads = useMemo(() => allThreads.filter(thread => !work.projectId || (work.projectId === 'unassigned' ? !thread.tasks[0].projectId : thread.tasks[0].projectId === work.projectId)), [allThreads, work.projectId]);
  const project = work.project;
  const navigationError = work.snapshot && !work.loading && work.selectedId && !selected ? '此事项会话不存在或未同步，请通过「导入 / 同步」检查。' : '';
  const projectGroups = useMemo(() => groupProjectTasks(work.projects, projectEntries), [work.projects, projectEntries]);
  const goalProjects = useMemo(() => goalView ? groupProjectTasks(work.projects, work.snapshot?.items || []) : [], [goalView, work.projects, work.snapshot?.items]);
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
  const headingExecutor = selected ? work.currentExecutor : undefined;
  const title = selectedItem?.title || selected?.tasks[0].brief?.split('\n')[0] || '子智能体工作';
  const parentProject = work.projects.find(row => row.id === (work.creating ? work.newProjectId : selectedProjectId));
  const parentItem = selectedItem?.parentId ? work.snapshot?.items?.find(row => row.id === selectedItem.parentId) : undefined;
  const contextProject = parentProject || (!selectedProjectId && !work.creating ? project : undefined);
  const ancestors = goalView
    ? work.goalId ? [{ key: 'goals', title: '目标', open: () => work.openGoals() }] : []
    : [
      ...(goalContext ? [{ key: 'goal', title: goalContext.title, open: () => work.openGoals(goalContext.id) }] : []),
      ...(parentProject ? [{ key: 'project', title: parentProject.name, open: () => work.selectProject(parentProject.id) }] : []),
      ...(parentItem ? [{ key: 'parent', title: parentItem.title, open: () => work.select(parentItem.id) }] : []),
    ];
  const breadcrumbLinks = ancestors.map(entry => <span className={styles.pathStep} key={entry.key}>
    <button className={styles.pathButton} type="button" title={entry.title} onClick={entry.open}>{entry.title}</button>
    <Icon className={styles.pathArrow} name="chat-chevron-right" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" />
  </span>);
  const previewing = work.panel === 'items' && !!selectedItem && selectedItem.id === peekId && !managedChat && !work.importing;
  useEffect(() => {
    if (!previewing) setPeekId(undefined);
  }, [previewing, work.itemId]);
  const taskOverview = work.panel === 'items' && !work.importing && (!work.itemId || previewing);
  const activeProjectId = !work.importing && (work.panel === 'items' || work.panel === 'sessions')
    ? (work.creating ? work.newProjectId : selectedProjectId || work.projectId) : '';
  const projectViews = project && (taskOverview || work.panel === 'sessions' && !selected && !work.creating && !work.importing);
  const activeInspector = !!(taskOverview && project && inspectorProject === project.id && !previewing);
  const projectProgress = activeInspector && workCompletion(listedTasks.filter(item => item.projectId === project?.id));
  const artifacts = work.snapshot?.recentArtifacts || [];
  const overview = !selected && !work.creating && !work.importing && !managing;
  const unread = work.snapshot?.results?.unread || 0;
  const inDetail = !previewing && !!(work.selectedId || work.itemId || work.creating || work.importing || (goalView && work.goalId));
  const paneTitle = work.importing ? '导入 / 同步' : !previewing && (selectedItem || selected) ? title
    : work.creating ? '新建执行会话' : attentionView ? '待你处理' : goalView ? work.goal?.title || '目标' : work.panel === 'results' ? '工作结果' : artifactsView ? '最近产物'
    : work.itemId && !previewing ? '任务详情' : work.selectedId ? '执行记录'
    : taskOverview ? project?.name || (work.projectId === 'unassigned' ? '未分配项目' : '全部任务') : overview ? '执行记录' : filterLabel;
  const linkedItem = !selectedItem && selected ? work.snapshot?.items?.find(item => item.runIds.includes(selected.id)) : undefined;
  const conversationItem = selectedItem || linkedItem;
  const nativeSession = selected?.tasks.find(task => task.id === work.selectedId) ?? selected?.tasks[0]
    ?? work.snapshot?.tasks.find(task => task.id === itemRun);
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
  const syncing = !work.creating && latest?.status === 'unknown';
  const archiving = !work.creating && !syncing && hasStructuredPlan && selectedItem?.stage === 'in_progress' && latest && !workActive(latest);
  const canSubmit = !work.sending && !archiving && (!!draft.trim() || draftAttachments.length > 0) &&
    (!draftAttachments.length || !!work.attachmentMode) && !waitingForTurn &&
    work.ready && (work.creating ? !!currentProject?.directory && !!sceneId : !syncing && latest?.status !== 'queued');
  const workScope = [
    '事项；通过 portal_exec 的 @work 命令读取目标、项目、任务和执行记录',
    goalContext && `当前目标 ${goalContext.title}，用 @work goal ${goalContext.id} 读取`,
    contextProject && !goalView && `当前项目 ${contextProject.name}，项目 ID ${contextProject.id}${contextProject.directory ? `，工作目录 ${contextProject.directory}` : ''}`,
    work.itemId && `当前任务 ID ${work.itemId}`,
    selectedItem && `${selectedItem.title}，状态 ${workStages[selectedItem.stage]}`,
  ].filter(Boolean).join('；');
  const contextCount = taskOverview
    ? (projectGroups.find(row => row.id === work.projectId)?.total ?? listedTasks.length)
    : goalView ? (work.goalId ? goalProjects.reduce((sum, row) => sum + (row.goalId === work.goalId ? row.total : 0), 0) : work.goals.length)
    : attentionView ? attentionCount : threads.length;
  useEffect(() => {
    if (app.view === 'work') app.workspace.scenes.update({
      status: work.error ? 'error' : work.loading ? 'loading' : 'ready', scope: workScope, count: contextCount,
    });
  }, [app, app.view, workScope, contextCount, work.error, work.loading]);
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
  const planWithBeing = (target: WorkItem | WorkGoal) => app.run(() => app.draftWorkMessage(
    `/work 帮我为 ${workDraftLink(target.title, target.id, { kind: 'plan' })} 安排执行步骤和验收。`,
  ));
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
    {!selectedItem && !work.creating && latest && (latest.workdir || currentProject?.directory) &&
      <details className={styles.standaloneSessionInfo}>
        <summary className={styles.detailDisclosure}>
          <Icon name="lucide-folder" width="15" height="15" /><span>工作目录</span><Icon name="chat-chevron-right" width="14" height="14" />
        </summary>
        <p>{latest.workdir || currentProject?.directory}</p>
      </details>}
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
          <Icon name="lucide-folder" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" />
          {work.creating && work.draftProjects.length > 0 ? <select aria-label="会话项目" value={currentProject?.id || ''} disabled={work.sending} onChange={event => work.selectDraftProject(event.target.value)}>
            {!currentProject && <option value="" disabled>选择项目</option>}{work.draftProjects.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
            : <span>{currentProject?.name || (work.creating ? '尚未选择项目' : '未分配项目')}</span>}
          {!work.creating && latest && <span className={styles.sessionState} role="status" aria-label="运行状态"><StatusIcon status={latest.status} />{workStatus[latest.status]}</span>}
          {work.creating && <IconButton label="新建项目" aria-haspopup="dialog" disabled={work.sending} onClick={() => setProjectEditor({ endpoint, directoryRequired: true })}><Icon name="chat-plus" width="15" height="15" /></IconButton>}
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
          if (canSubmit) void (work.creating ? work.createTask(sceneId) : work.send(false, sceneId)).catch(app.toastError);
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
            {latest && workActive(latest) && <IconButton type="button" label="停止工作" disabled={work.sending} onClick={() => void work.send(true).catch(app.toastError)}><Icon name="chat-stop" width="17" height="17" /></IconButton>}
            {latest && !workActive(latest) && latest.status !== 'done' && latest.status !== 'unknown' && <button type="button" disabled={work.sending || !work.ready || archiving} onClick={() => void work.retry(latest, sceneId).catch(app.toastError)}>重试这次运行</button>}
            {(!latest || !workActive(latest) || (steering && !waitingForTurn)) && <IconButton className={`${styles.send} ${styles.primaryButton}`} type="submit" label={work.sending ? '正在发送' : steering ? '追加指令' : '发送'} disabled={!canSubmit}><Icon name="chat-send" width="17" height="17" /></IconButton>}
          </div></div>
        </form>
      </div>
      {work.creating && work.sending && <p role="status" className={styles.hint}>正在发送…</p>}
      {archiving && <p role="status" className={styles.hint}>正在收集上一轮交付，完成后可继续。</p>}
      {syncing && <p role="status" className={styles.hint}>正在同步运行状态，草稿可继续编辑。</p>}
      {work.creating && !work.draftProjects.length && <p className={styles.hint}>执行会话需要选择关联了文件夹的项目。</p>}
      {!work.ready && <p className={styles.hint}>{work.currentAgent?.message || '执行器尚未就绪。'}{work.currentExecutor === 'internal' && <button type="button" onClick={() => app.openSubagentSettings()}>查看配置</button>}{work.currentAgent?.capabilities?.connect && !work.currentAgent.available && <button type="button" onClick={() => void work.connectAgent(work.currentExecutor)}>连接 {work.currentAgent.name}</button>}</p>}
      {work.connectionNotice && <p role="status" className={styles.hint}>{work.connectionNotice}</p>}
    </div>
  </div> : null;
  const attention = <WorkAttention key={work.endpoint} work={work} api={app.api}
    discuss={item => void app.run(() => app.draftWorkMessage(
      item.reason ? beingTaskActions.blocked.draft(workDraftLink(item.title, item.id))
        : beingTaskActions[item.stage].draft(workDraftLink(item.title, item.id, { kind: 'stage', value: item.stage })), item.sourceSceneId))}
    discussAll={prompt => void app.run(() => app.draftWorkMessage('/work ' + prompt))} />;
  return <div className={styles.work} ref={rootRef} onKeyDown={event => {
    if (event.key === 'Escape' && compact && sidebarOpen && !event.defaultPrevented && !(event.target as Element).closest('dialog[open]') && !event.currentTarget.querySelector(':popover-open')) {
      event.preventDefault();
      dismissSidebar();
    }
  }}>
    <div className={styles.columns} data-compact={compact}>
      {endpoint && <WorkspaceDrawer as="aside" ref={sidebarRef} edge="left" open={sidebarOpen} id="work-session-navigation" className={styles.sidebar} aria-label="事项导航"
        style={compact ? undefined : { width: sidebarWidth, flexBasis: sidebarWidth }}>
        <div className={styles.sidebarContent}>
          <header className={styles.sidebarHeading}>
            <Icon className={styles.sidebarBadge} name="rail-work" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5" />
            <h2>事项</h2>
            <IconButton label="新建任务" aria-haspopup="dialog" onClick={() => navigateSidebar(() => work.createItem())}>
              <Icon name="chat-plus" width="14" height="14" />
            </IconButton>
            <IconButton label="事项侧栏操作" className={styles.sidebarMenuButton} popoverTarget="work-sidebar-actions" aria-haspopup="dialog">
              <Icon name="chat-more" width="14" height="14" />
            </IconButton>
            <div id="work-sidebar-actions" className={`${styles.displayMenu} ${styles.sidebarMenu}`} popover="auto" role="dialog" aria-label="事项侧栏操作"
              onClick={event => { if ((event.target as Element).closest('button:enabled')) event.currentTarget.hidePopover(); }}>
              <button type="button" onClick={() => setProjectSearchOpen(!projectSearchOpen)}>
                <Icon name="lucide-search" width="15" height="15" />{projectSearchOpen ? '关闭项目搜索' : '查找项目或任务'}
              </button>
              {projectGroups.some(group => group.id === 'unassigned') && <button type="button" onClick={() => navigateSidebar(() => work.selectProject('unassigned'))}>
                <Icon name="lucide-list" width="15" height="15" />未分配项目
              </button>}
            </div>
          </header>
          <nav className={styles.filters} aria-label="事项视图">
            <button type="button" aria-description={work.snapshot ? `${attentionCount} 项待处理` : undefined}
              aria-current={attentionView ? 'page' : undefined} onClick={() => navigateSidebar(() => {
                work.attentionStage = 'all';
                work.openPanel('attention');
              })}>
              <Icon name="lucide-message-circle-question-mark" width="14" height="14" /><span>待你处理</span>{attentionCount > 0 && <small aria-hidden="true">{attentionCount}</small>}
            </button>
            <button type="button" aria-current={taskOverview && !work.projectId ? 'page' : undefined} onClick={() => navigateSidebar(() => work.selectProject(''))}>
              <Icon name="lucide-list" width="14" height="14" /><span>全部任务</span>
            </button>
            <button type="button" aria-current={goalView ? 'page' : undefined} onClick={() => navigateSidebar(() => work.openGoals())}>
              <Icon name="rail-goal" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" /><span>目标</span>
            </button>
            <button type="button" aria-current={artifactsView && !work.importing ? 'page' : undefined}
              onClick={() => navigateSidebar(() => work.openPanel('artifacts'))}>
              <Icon name="chat-file" width="14" height="14" /><span>成果</span>
            </button>
            <button type="button" aria-current={work.panel === 'sessions' && !work.importing ? 'page' : undefined}
              onClick={() => navigateSidebar(() => work.openPanel('sessions'))}>
              <Icon name="terminal" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.5" /><span>执行</span>
            </button>
          </nav>
          <WorkProjectTree key={endpoint} projects={projectGroups} searchOpen={projectSearchOpen && sidebarOpen} activeProjectId={activeProjectId} selectedItemId={selectedItem?.id || selected?.id}
            add={() => openProjectEditor(goalView ? work.goalId || undefined : undefined)} projectMenu={projectMenuProps}
            taskMenu={row => row.id.startsWith('work_') ? taskMenuProps(row) : sessionMenuProps(row.id, row.title)}
            selectProject={id => navigateSidebar(() => work.selectProject(id))} selectTask={id => navigateSidebar(() => work.select(id))} />
        </div>
        <PanelResizeHandle panel={sidebarRef} label="调整事项侧栏宽度" edge="right" width={sidebarWidth} onResize={resizeSidebar}
          initial={DEFAULT_SIDEBAR_WIDTH} min={200} max={360} reserve={sidebarReserve} disabled={compact || !sidebarOpen} />
      </WorkspaceDrawer>}
      {endpoint && compact && sidebarOpen && <button className={styles.sidebarBackdrop} tabIndex={-1} aria-hidden="true" onClick={dismissSidebar} />}
      <div className={styles.workMain}>
        <header className={styles.header} data-task-collection={taskOverview || undefined}>
          {endpoint && <IconButton ref={sidebarToggle} className={styles.sidebarToggle} label={sidebarOpen ? '收起事项侧栏' : '展开事项侧栏'}
            aria-expanded={sidebarOpen} aria-controls="work-session-navigation" onClick={() => {
              if (compact) {
                if (sidebarOverlay) dismissSidebar();
                else setSidebarOverlay(true);
              } else {
                work.sidebarCollapsed = !work.sidebarCollapsed;
                work.changed();
              }
            }}><Icon name="panel-expand" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5" /></IconButton>}
          {inDetail && <IconButton label={managedChat ? '返回任务详情' : '返回列表'} onClick={() => work.back()}><Icon name="back" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" /></IconButton>}
          <div className={styles.breadcrumb}>
            {endpoint && <>
              {!taskOverview && <><button type="button" className={styles.workspaceLabel} aria-label="返回事项目标" onClick={() => navigateSidebar(() => work.openGoals())}>事项</button>
              <Icon className={styles.breadcrumbArrow} name="chat-chevron-right" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" />
              {!!ancestors.length && <nav className={styles.headerPath} aria-label="上级位置">{breadcrumbLinks}</nav>}
              </>}
              {!work.importing && headingExecutor !== undefined && <WorkExecutorMark executor={headingExecutor} />}
            </>}
            <h1 id="view-title" ref={headingRef} tabIndex={-1} title={endpoint ? paneTitle : undefined}>{endpoint ? paneTitle : '事项'}</h1>
          </div>
          {endpoint && taskOverview && <div ref={setCollectionHeader} className={styles.collectionToolbar} />}
          {endpoint && taskOverview && project && <IconButton label={activeInspector ? '关闭项目属性' : '显示项目属性'} aria-expanded={activeInspector}
            aria-controls="work-project-inspector" onClick={() => setInspectorProject(activeInspector ? undefined : project.id)}>
            <Icon name="split-panel" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" />
          </IconButton>}
          {endpoint && taskOverview && <div className={styles.taskActions}>
            <IconButton label="手动新建任务" className={styles.primaryButton} aria-haspopup="dialog" onClick={() => work.createItem()}>
              <Icon name="chat-plus" width="16" height="16" /><span>新建任务</span>
            </IconButton>
            <IconButton label="让 Being 安排" onClick={() => void delegate()}>
              <Icon name="rail-chat" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" /><span>让 Being 安排</span>
            </IconButton>
          </div>}
          <div className={styles.headerActions}>
            {endpoint && selected && (!managing || managedChat) && !work.importing && !work.creating &&
              <IconButton className={styles.refreshSession} label="刷新会话状态" title={work.refreshingSession ? '正在刷新会话状态…' : undefined}
                aria-busy={work.refreshingSession} aria-disabled={work.refreshingSession} onClick={() => void work.refresh({ session: true }).then(() => {
                  if (work.selected?.id !== selected.id) return;
                  followBottom.current = true;
                  if (work.resultTurnId) { work.resultTurnId = ''; work.changed(); }
                  if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
                }).catch(app.toastError)}>
                <Icon name="lucide-refresh-cw" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.5" />
              </IconButton>}
            {endpoint && !work.importing && <>
              <IconButton className={styles.displayTrigger} label="更多事项操作" popoverTarget="work-display-settings" aria-haspopup="dialog"><Icon name="chat-more" width="17" height="17" /></IconButton>
              <div id="work-display-settings" className={styles.displayMenu} popover="auto" role="dialog" aria-label="更多事项操作"
                onToggle={event => {
                  if (event.newState !== 'open') return;
                  Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
                    .find(button => button.tabIndex >= 0 && button.getClientRects().length)?.focus();
                }}
                onClick={event => {
                  const button = (event.target as Element).closest('button:enabled');
                  // Arrow navigation selects a radio via click() and keeps focus inside the group.
                  if (button && (button.role !== 'radio' || event.nativeEvent.isTrusted)) event.currentTarget.hidePopover();
                }}>
                {(goalView && work.goal) && <div className={styles.menuLayout}>
                  <span>任务视图</span>
                  <WorkViewSwitch value={work.taskLayout} onChange={value => work.setTaskLayout(value)} />
                </div>}
                {goalView && !work.goalId && <button type="button" onClick={() => navigateSidebar(() => {
                  work.selectProject(''); work.setTaskLayout('board');
                })}><Icon name="lucide-kanban" width="16" height="16" />打开任务看板</button>}
                {nativeSession?.nativeOpen && (nativeSession.nativeOpen.target !== 'work' || !selected) &&
                  <button type="button" onClick={() => void app.run(() => work.openNativeSession(nativeSession.id))}>
                  <Icon name={nativeSession.nativeOpen.target ? 'rail-chat' : 'chat-external-link'} width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />{nativeSession.nativeOpen.label}
                </button>}
                {linkedItem && <button type="button" onClick={() => work.select(linkedItem.id)}>打开所属任务</button>}
                {!managedChat && canOpenItemRun && !nativeSession?.nativeOpen?.target && <button type="button" onClick={() => work.select(itemRun)}>
                  <Icon name="rail-chat" width="16" height="16" />打开执行对话
                </button>}
                {selected && !selectedItem && <button type="button" disabled={work.detailLoading} onClick={conversationItem ? () => void app.run(() => discussItem(conversationItem)) : share}>
                  <Icon name="rail-chat" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />
                  {conversationItem ? beingTaskActions[conversationItem.stage].label : '与 Being 一起看'}
                </button>}
                {(overview || taskOverview) && !project?.goalId && <button type="button" onClick={() => navigateSidebar(() => work.startNew(project?.id))}>
                  <Icon name="chat-plus" width="16" height="16" />新建执行会话
                </button>}
                {!overview && <button type="button" onClick={() => navigateSidebar(() => work.openPanel('sessions'))}>
                  <Icon name="chat-clock" width="16" height="16" strokeWidth="1.5" />执行记录
                </button>}
                {!artifactsView && <button type="button" onClick={() => navigateSidebar(() => work.openPanel('artifacts'))}>
                  <Icon name="chat-file" width="16" height="16" strokeWidth="1.5" />最近产物
                </button>}
                {work.panel !== 'results' && <button type="button" aria-label="工作结果" onClick={() => navigateSidebar(() => work.openPanel('results'))}><Icon name="rail-mail" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />工作结果{unread > 0 && <small>{unread} 未读</small>}</button>}
                {selected && work.snapshot?.importedTaskIds?.includes(selected.id) && <button type="button" data-danger aria-haspopup="dialog" onClick={() => confirmDelete('importedTask', selected.id, title)}>
                  <Icon name="lucide-trash" width="16" height="16" />删除任务
                </button>}
                {taskOverview && project && <button type="button" data-danger aria-haspopup="dialog" onClick={() => confirmDelete('project', project.id, project.name)}>
                  <Icon name="lucide-trash" width="16" height="16" />删除项目
                </button>}
                {taskOverview && project && !project.directory && <button type="button" onClick={() => attachProjectDirectory(project.id)}>
                  <Icon name="lucide-folder" width="16" height="16" />关联文件夹
                </button>}
                <div className={styles.menuTools}>
                  <button type="button" onClick={openCanvas}><Icon name="composer-subagent" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />任务编排</button>
                  <button type="button" disabled={work.importLoading || work.importSaving} onClick={() => navigateSidebar(() => void work.openImports())}><Icon name="chat-download" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />导入 / 同步</button>
                  <button type="button" onClick={() => app.openWorkAgentSettings()}><Icon name="lucide-sliders-horizontal" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />执行器连接</button>
                </div>
              </div>
            </>}
            <SplitChatToggle expanded={app.chatSplitOpen} onToggle={app.toggleChatSplit} icon="rail-chat" />
            <IconButton label="关闭事项" onClick={app.closePlace}><Icon name="chat-close" width="17" height="17" /></IconButton>
          </div>
        </header>
        {!taskOverview && !!ancestors.length && <nav className={styles.compactPath} aria-label="上级位置">{breadcrumbLinks}</nav>}
        {projectViews && <nav className={styles.projectViews} aria-label="项目视图">
          <button type="button" aria-current={taskOverview ? 'page' : undefined} onClick={() => { if (!taskOverview) work.selectProject(project.id); }}>任务</button>
          <button type="button" aria-current={work.panel === 'sessions' ? 'page' : undefined} onClick={() => {
            if (work.panel !== 'sessions') work.openPanel('sessions');
          }}>执行</button>
        </nav>}
        {(work.error || work.syncError || navigationError) && <div className={styles.error} role="alert">{work.error || work.syncError || navigationError}<button onClick={() => { work.error = ''; void work.refresh(); }}>重试</button></div>}
        {!endpoint ? <div className={styles.empty}><h2>连接 Being，开始工作</h2><button onClick={() => app.showSettings()}>连接 Being</button></div> : <div className={styles.workBody} inert={compact && sidebarOpen}>
          <section className={styles.detail} aria-label="工作对话">
            {work.loading && !work.snapshot && (!goalView || work.goalId) ? <div className={styles.empty}><p role="status">正在读取事项…</p></div>
              : attentionView ? <div className={styles.itemsPanel}>{attention}</div>
              : goalView ? <WorkGoalsPanel openSource={openSource} key={work.endpoint + work.goalId} work={work} projects={goalProjects}
                beingId={beingId} beingName={town.displayName?.trim() || beingId || 'Being'}
                addProject={openProjectEditor} discuss={(goal, stage) => void discussGoal(goal, stage)} plan={planWithBeing} openCanvas={openCanvas}
                delegate={project => void delegate(project)} onPlace={openPlace} openArtifact={url => void app.api.openBrowser(url)}
                goalMenu={goalMenuProps} projectMenu={projectMenuProps} taskMenu={taskMenuProps} deleteGoal={goal => confirmDelete('goal', goal.id, goal.title)}
                toastError={app.toastError}>{attention}</WorkGoalsPanel>
              : artifactsView && !work.importing ? <WorkArtifactsPanel artifacts={artifacts} tasks={work.snapshot?.tasks || []}
                openSource={(taskId, resultId) => work.select(taskId, resultId)} />
              : managing ? <>
                {managedChat && sessionChat}
                <WorkItemsPanel openSource={openSource} key={work.endpoint} work={work} listedTasks={work.projectId ? projectEntries : listedTasks} sceneId={sceneId} copyDirectory={directory => copy(directory, '工作树目录')}
                  viewingConversation={managedChat} collectionHeader={collectionHeader}
                  previewing={previewing} preview={setPeekId} closePreview={() => { setPeekId(undefined); work.back(); }}
                  beingAction={selectedItem && { label: beingTaskActions[selectedItem.stage].label, open: () => discussItem(selectedItem) }}
                  plan={planWithBeing} openCanvas={openCanvas} sendResult={sendResult} taskMenuProps={row => row.id.startsWith('work_') ? taskMenuProps(row) : sessionMenuProps(row.id, row.title)}
                  deleteTask={item => confirmDelete('item', item.id, item.title)}
                  attachProjectDirectory={attachProjectDirectory}
                  shareStatus={item => setSharing({ itemId: item.id, endpoint })}
                  draftRework={(threadId, message) => {
                    const draft = work.drafts[threadId] || '';
                    if (!draft.includes(message)) work.drafts[threadId] = [draft, message].filter(Boolean).join('\n\n');
                    work.select(threadId);
                    requestAnimationFrame(() => composerRef.current?.focus());
                  }}
                  onPlace={openPlace} openArtifact={url => void app.api.openBrowser(url)} />
              </>
            : work.importing ? work.importCatalog ? <WorkImports key={work.endpoint} work={work} catalog={work.importCatalog} onSynced={app.toast} /> : <div className={styles.empty}><h2>{work.importLoading ? '正在读取同步清单…' : '无法读取同步清单'}</h2>{work.importError && <p role="alert">{work.importError}</p>}<button onClick={() => navigateSidebar(() => void work.openImports())} disabled={work.importLoading}>重试</button><button onClick={() => { work.importing = false; work.changed(); }}>返回</button></div> : !work.creating && (!selected || !latest) ? <div className={styles.overview}>
              {project?.directory && <p className={styles.overviewDirectory}><Icon name="lucide-folder" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.5" />{project.directory}</p>}
              <div className={styles.sessionFilters}>
                <label className={styles.searchField}>
                  <Icon name="rail-search" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />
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
                  {rows.map(thread => { const task = thread.tasks.at(-1)!, title = thread.tasks[0].brief?.split('\n')[0] || '子智能体工作'; return <button key={thread.id} className={styles.overviewRow} {...sessionMenuProps(thread.id, title)} onClick={() => work.select(thread.id)}>
                    <WorkExecutorMark executor={thread.tasks[0].executor || 'internal'} /><strong title={title}>{title}</strong>
                    <span className={styles.overviewState}><StatusIcon status={task.status} />{workStatus[task.status]}</span>
                    <time dateTime={new Date(task.createdAt).toISOString()}>{new Date(task.createdAt).toLocaleDateString('zh-CN', {month:'numeric',day:'numeric'})}</time>
                  </button>; })}
                </section>;
              })}
            </div> : sessionChat}
          </section>
          {activeInspector && project && <aside className={styles.projectInspector} id="work-project-inspector" aria-label="项目属性">
            <header><h2>项目属性</h2><IconButton label="关闭项目属性面板" onClick={() => setInspectorProject(undefined)}>
              <Icon name="chat-close" width="14" height="14" /></IconButton></header>
            <h3>{project.name}</h3>
            {goalContext && <button className={styles.factLink} type="button" onClick={() => work.openGoals(goalContext.id)}>{goalContext.title}</button>}
            {projectProgress && projectProgress.total > 0 && <div className={styles.projectProgress}>
              <span>{projectProgress.label}</span>
              <progress aria-label="项目任务进度" value={projectProgress.completed} max={projectProgress.total} />
            </div>}
            {project.directory ? <div className={styles.projectInspectorDirectory}>
              <span title={project.directory}>{project.directory}</span>
              <IconButton label="复制项目目录" onClick={() => copy(project.directory, '项目目录')}><Icon name="chat-copy" width="14" height="14" /></IconButton>
            </div> : <button className={styles.factLink} type="button" onClick={() => attachProjectDirectory(project.id)}>关联文件夹</button>}
          </aside>}
        </div>}
      </div>
    </div>
    {projectEditor?.endpoint === endpoint && <WorkProjectEditor directoryRequired={projectEditor.directoryRequired} choose={() => app.api.choose('project')}
      create={async input => {
        await work.createProject(input, projectEditor.goalId);
        if (projectEditor.endpoint === work.endpoint) setSidebarOverlay(false);
      }} close={() => setProjectEditor(current => current === projectEditor ? undefined : current)} />}
    {sharingItem && <WorkStatusShareDialog key={sharingItem.id} item={sharingItem} self={app.town.live?.beingId}
      close={() => setSharing(undefined)} prepare={(recipient, content) => prepareStatusShare(sharingItem, recipient, content)} />}
    {orchestration?.endpoint === endpoint && orchestration.targetId === planningTarget?.id && <WorkOrchestration key={endpoint} target={planningTarget} work={work} initialProjectId={orchestration.projectId}
      prepare={(message, target) => app.draftWorkMessage(`${message}\n\n项目：${workDraftLink(target.name, target.id, { kind: 'project' })}`)}
      close={() => setOrchestration(undefined)} notify={app.toast} reportError={app.toastError} />}
    {contextMenu && createPortal(<div ref={menuRef} className={`${styles.displayMenu} ${styles.contextMenu}`} role="menu" aria-label={contextMenu.label}
      onContextMenu={event => event.preventDefault()} onKeyDown={event => {
        if (event.key === 'Escape' || event.key === 'Tab') {
          event.preventDefault();
          event.stopPropagation();
          setContextMenu(undefined);
          contextMenu.opener.focus({ preventScroll: true });
          return;
        }
        if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
        event.preventDefault();
        event.stopPropagation();
        const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
        const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
          : (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length;
        buttons[next]?.focus({ preventScroll: true });
      }}>
      <div className={styles.contextMenuTitle} title={contextMenu.title}>{contextMenu.title}</div>
      {contextMenu.actions.map(action => <button key={action.label} type="button" role="menuitem" tabIndex={-1} data-danger={action.danger || undefined} onClick={() => {
        contextMenu.opener.focus({ preventScroll: true });
        setContextMenu(undefined);
        action.run();
      }}><Icon name={action.icon} width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" />{action.label}</button>)}
    </div>, document.body)}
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
        <button type="button" className={styles.secondaryButton} autoFocus disabled={deleteBusy} onClick={() => setDeleting(undefined)}>取消</button>
        <button type="button" className={`${styles.secondaryButton} ${styles.deleteTask}`} disabled={deleteBusy} onClick={() => void deleteEntry()}>{deleteBusy ? '删除中…' : '确认删除'}</button>
      </div>
    </Dialog>
  </div>;
}
