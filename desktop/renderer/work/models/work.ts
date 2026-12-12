import { workAgentRequest, WorkSessionStartError, workSessionTransport } from '../../../shared/work/transport';
import type { DesktopAPI } from '../../../shared/types';
import { isActiveTaskStatus, type SceneTask, type SubagentTaskDetail } from '../../../shared/subagent';
import type { WorkSnapshot, WorkProject, WorkImportCatalog, WorkImportSelection } from '../../../shared/work/types';
import { Store } from '../../shared/models/store';
import { WorkSubmissionRejected, workFailureReason, legacyWorkPlanPrompt, workContinuationContext, workDeliveryInstruction, workPlanVersionHeader, workPlanVersionToken, type WorkCriterionReview, type WorkGoal, type WorkGoalFields, type WorkItem, type WorkItemFields, type WorkModelSelection, type WorkOrderGroup, type WorkResult, type WorkResultPage, type WorkStage, type WorkWakeupTrigger } from '../../../shared/work/domain';
import { checkWorkFiles } from '../../../shared/work/attachments';
import { workThreads } from '../../../shared/work/view';
import { combineTaskFilters, defaultGoalTaskView, defaultTaskView, readSavedTaskViews, readTaskViewSettings, sameTaskView, sameTaskViewDefinition, type SavedTaskView, type TaskDisplay, type TaskViewDefinition, type TaskViewState, type WorkTaskLayout } from './task-view';

export { workSessionStages, workTaskList, workThreads } from '../../../shared/work/view';

export const beingTaskActions = {
  backlog: { label: '让 Being 梳理任务', draft: (task: string) => `帮我理一理 ${task} 要做什么，做到什么样就算好。` },
  todo: { label: '让 Being 安排执行', draft: (task: string) => `开始做 ${task} 吧。` },
  in_progress: { label: '让 Being 查看进度', draft: (task: string) => `帮我看看 ${task} 现在做到哪了。` },
  review: { label: '让 Being 评估结果', draft: (task: string) => `帮我看看 ${task} 做好的结果，符合之前说的要求吗？` },
  blocked: { label: '让 Being 排查阻塞', draft: (task: string) => `帮我看看 ${task} 卡在哪儿了，接下来怎么办？` },
  done: { label: '让 Being 总结交付', draft: (task: string) => `帮我看看 ${task} 最后做成了什么。` },
  cancelled: { label: '让 Being 回顾取消', draft: (task: string) => `说说 ${task} 取消前做了哪些事。` },
} satisfies Record<WorkStage, { label: string; draft: (task: string) => string }>;

export const workStatus: Record<SceneTask['status'], string> = { queued: '排队中', running: '执行中', done: '已完成', failed: '执行失败', cancelled: '已取消', interrupted: '已中断', unknown: '同步中', budget_exhausted: '已达限额', timeout: '已超时' };
export function workTurnRequest(request: string | undefined, item: WorkItem | undefined, firstRunId: string | undefined, goals: readonly WorkGoal[]) {
  if (!request || !item) return request;
  if (firstRunId && item.runIds.includes(firstRunId)) {
    const version = item.runPlans?.[firstRunId];
    const plan = item.planHistory?.find(row => row.version === version) || (!item.planHistory ? item : undefined);
    if (!plan) return request;
    const revision = item.runGoals?.[firstRunId];
    const goal = revision && goals.find(row => row.id === revision.goalId)?.history.find(row => row.version === revision.version);
    const original = [plan.title, plan.description].filter(Boolean).join('\n\n');
    const context = legacyWorkPlanPrompt(plan, goal);
    if (request === [original, context].filter(Boolean).join('\n\n')) {
      return plan.description.startsWith(plan.title + '\n') ? plan.description : original;
    }
    return request;
  }
  const boundary = request.lastIndexOf(workContinuationContext);
  return boundary >= 0 && request.endsWith(workDeliveryInstruction) ? request.slice(0, boundary) : request;
}

export type SessionRunTarget = { sessionId: string; taskId: string; turnId?: string };
export type WorkAuxiliaryView = 'sessions';
export type { WorkTaskLayout } from './task-view';
type WorkViewState = Pick<WorkModel, 'panel' | 'goalId' | 'projectId' | 'itemId' | 'selectedId' | 'resultTurnId' |
  'query' | 'filter' | 'attentionStage' | 'creating' | 'itemEditor' | 'activeSavedTaskView' | 'deliveryResultId' | 'projectOverview' | 'sessionItemScope'>;
type TaskViewOrigin = Pick<WorkViewState, 'panel' | 'projectId' | 'goalId' | 'activeSavedTaskView' | 'projectOverview'>;
type TaskViewDraft = { viewId: string; definition: TaskViewDefinition; initial: TaskViewDefinition; origin: TaskViewOrigin };
export type WorkAncestor = { kind: 'goal' | 'project' | 'task'; id: string; title: string };
export type TaskTextField = 'title' | 'description';
type TaskTextDraft = { value: string; original: string; version: number; editing: boolean };
export type TaskRequirementsDraft = { version: number; goal: string; specification: string; acceptanceCriteria: string[] };
export type TaskDetailSection = 'task-workflow';
type WorkAutomationDraft = { requireHumanAcceptance?: boolean; executor: string; instruction: string; trigger: WorkWakeupTrigger['kind']; dependency: string; at: string };

const emptyArtifactFilters = { task: '', project: '', session: '', extension: '', days: 0 };

export class WorkModel extends Store {
  artifactFilters = emptyArtifactFilters;
  private projectArtifactFilters = new Map<string, typeof emptyArtifactFilters>();
  getArtifactFilters(projectId?: string) {
    return projectId ? this.projectArtifactFilters.get(projectId) ?? emptyArtifactFilters : this.artifactFilters;
  }
  setArtifactFilters(changes?: Partial<typeof emptyArtifactFilters>, projectId?: string) {
    const next = changes ? { ...this.getArtifactFilters(projectId), ...changes } : emptyArtifactFilters;
    if (projectId) this.projectArtifactFilters.set(projectId, next);
    else this.artifactFilters = next;
    this.changed();
  }
  private taskViews = new Map<string, TaskViewState>();
  savedTaskViews: SavedTaskView[] = [];
  activeSavedTaskView = '';
  pinnedViews: WorkAuxiliaryView[] = [];
  private get pinnedViewsKey() { return 'beings:work-pinned-views:' + this.endpoint; }
  togglePinnedView(view: WorkAuxiliaryView) {
    const next = this.pinnedViews.includes(view) ? this.pinnedViews.filter(pin => pin !== view) : [...this.pinnedViews, view];
    globalThis.localStorage?.setItem(this.pinnedViewsKey, JSON.stringify(next));
    this.pinnedViews = next;
    this.changed();
  }
  taskViewDraft?: TaskViewDraft;
  taskViewError = '';
  pendingTaskViewNavigation?: () => void;
  private get savedTaskViewsKey() { return 'beings:work-task-view-settings:' + this.endpoint; }
  private get taskViewKey() {
    return this.taskViewDraft ? 'view-draft' : this.panel === 'goals' ? 'goal:' + this.goalId
      : this.activeSavedTaskView ? 'saved:' + this.activeSavedTaskView : 'tasks:' + this.projectId;
  }
  get savedTaskView() {
    return this.savedTaskViews.find(view => view.id === this.activeSavedTaskView);
  }
  get taskScopeId() { return this.taskViewDraft?.definition.projectId ?? this.projectId; }
  get savedTaskSettings() { return this.taskViewDraft ? undefined : this.savedTaskView?.settings; }
  get taskView() {
    return this.taskViewDraft?.definition.settings ?? this.taskViews.get(this.taskViewKey)
      ?? (this.panel === 'goals' ? defaultGoalTaskView : this.savedTaskSettings ? {
        search: '', filters: {}, display: this.savedTaskSettings.display,
      } : defaultTaskView);
  }
  get taskLayout() { return this.taskView.display.layout; }
  get hasTaskViewChanges() {
    const saved = this.savedTaskSettings;
    return !sameTaskView({ ...this.taskView, search: '' }, saved ? { search: '', filters: {}, display: saved.display } : defaultTaskView);
  }
  setTaskView(changes: Partial<TaskViewState>) {
    const next = { ...this.taskView, ...changes };
    if (this.taskViewDraft) { this.updateTaskViewDraft({ settings: next }); return; }
    this.taskViewError = '';
    this.taskViews.set(this.taskViewKey, next);
    this.changed();
  }
  setTaskDisplay(changes: Partial<TaskDisplay>) {
    this.setTaskView({ display: { ...this.taskView.display, ...changes } });
  }
  setTaskLayout(layout: WorkTaskLayout) { this.setTaskDisplay({ layout }); }

  private writeTaskViews(views: SavedTaskView[], draft?: TaskViewDraft) {
    globalThis.localStorage?.setItem(this.savedTaskViewsKey, JSON.stringify({ views, draft }));
    this.savedTaskViews = views;
    this.taskViewDraft = draft;
  }
  private taskViewName(value: string, id = '') {
    const name = value.trim();
    if (!name || name.length > 60) throw new Error('请输入 1–60 字的视图名称。');
    if (this.savedTaskViews.some(view => view.id !== id && view.name === name)) throw new Error('已有同名视图，请换一个名称。');
    return name;
  }
  private get currentTaskViewOrigin(): TaskViewOrigin {
    const { panel, projectId, goalId, activeSavedTaskView, projectOverview } = this;
    return { panel, projectId, goalId, activeSavedTaskView, projectOverview };
  }
  openSavedTaskView(view: SavedTaskView) {
    if (this.deferTaskViewNavigation(() => {
      const current = this.savedTaskViews.find(row => row.id === view.id);
      if (current) this.openSavedTaskView(current);
    })) return;
    if (this.activeSavedTaskView === view.id && this.panel === 'items' && !this.itemId && !this.selectedId && !this.importing) return;
    this.rememberView();
    this.taskViews.delete('saved:' + view.id);
    this.showPanel('items', view.projectId, '', '', view.id);
  }
  startTaskView(mode: 'new' | 'current' | 'edit' | 'copy', view?: SavedTaskView) {
    if (this.deferTaskViewNavigation(() => this.startTaskView(mode, view && this.savedTaskViews.find(row => row.id === view.id)))) return;
    const origin = this.currentTaskViewOrigin;
    let definition: TaskViewDefinition = { name: '', description: '', projectId: '', settings: defaultTaskView };
    try {
      if (mode === 'current') {
        definition = { ...definition, projectId: this.projectId, settings: this.currentTaskViewDefinition() };
      } else if (mode === 'edit' || mode === 'copy') {
        if (!view) return;
        const { name, description, projectId, settings } = view;
        definition = { name: mode === 'copy' ? (name.slice(0, 56) + ' 副本') : name, description, projectId, settings };
      }
      this.taskViewError = '';
      const draft = { viewId: mode === 'edit' ? view!.id : '', definition, initial: definition, origin };
      this.showPanel('items');
      try { this.writeTaskViews(this.savedTaskViews, draft); }
      catch { this.taskViewDraft = draft; this.taskViewError = '无法在本机保留视图草稿。'; }
      this.changed();
    } catch (error) { this.taskViewError = (error as Error).message; this.changed(); }
  }
  updateTaskViewDraft(changes: Partial<TaskViewDefinition>) {
    const draft = this.taskViewDraft;
    if (!draft) return;
    const next = { ...draft, definition: { ...draft.definition, ...changes } };
    this.taskViewError = '';
    try { this.writeTaskViews(this.savedTaskViews, next); }
    catch { this.taskViewDraft = next; this.taskViewError = '无法在本机保留视图草稿。'; }
    this.changed();
  }
  setTaskViewScope(projectId: string) {
    const settings = this.taskViewDraft?.definition.settings;
    if (!settings) return;
    const filters = { ...settings.filters };
    if (projectId) delete filters.projectId;
    this.updateTaskViewDraft({ projectId, settings: { ...settings, filters } });
  }
  private currentTaskViewDefinition(): TaskViewState {
    const saved = this.savedTaskSettings;
    const filters = combineTaskFilters(saved?.filters ?? {}, this.taskView.filters);
    if (!filters) throw new Error('这些临时条件无法合并保存。请进入编辑视图调整筛选。');
    return { filters, search: saved?.search ?? '', display: this.taskView.display };
  }
  saveCurrentTaskView() {
    const view = this.savedTaskView;
    if (!view || this.taskViewDraft) return;
    const search = this.taskView.search;
    const settings = this.currentTaskViewDefinition();
    this.updateSavedTaskView({ ...view, settings });
    this.taskViews.set('saved:' + view.id, { search, filters: {}, display: settings.display });
    this.taskViewError = '';
    this.changed();
  }
  private updateSavedTaskView(view: SavedTaskView) {
    this.writeTaskViews(this.savedTaskViews.map(row => row.id === view.id ? view : row), this.taskViewDraft);
  }
  saveTaskViewDraft(rememberOrigin = true) {
    const draft = this.taskViewDraft;
    if (!draft) return false;
    try {
      const name = this.taskViewName(draft.definition.name, draft.viewId);
      const existing = this.savedTaskViews.find(view => view.id === draft.viewId);
      if (draft.viewId && !existing) throw new Error('找不到要编辑的视图。');
      const view = { ...draft.definition, name, description: draft.definition.description.trim(),
        id: existing?.id ?? crypto.randomUUID(), pinned: existing?.pinned ?? true };
      if (existing) this.writeTaskViews(this.savedTaskViews.map(row => row.id === view.id ? view : row));
      else this.writeTaskViews([...this.savedTaskViews, view]);
      this.taskViews.delete('saved:' + view.id);
      this.taskViewError = '';
      if (rememberOrigin && draft.origin.activeSavedTaskView !== view.id) {
        this.rememberView();
        Object.assign(this.viewHistory.at(-1)!, draft.origin);
      }
      this.showPanel('items', view.projectId, '', '', view.id);
      return true;
    } catch (error) {
      this.taskViewError = error instanceof DOMException ? '无法保存视图。请重试。' : (error as Error).message;
      this.changed();
      return false;
    }
  }
  private restoreTaskViewOrigin(origin: TaskViewOrigin) {
    const saved = this.savedTaskViews.find(view => view.id === origin.activeSavedTaskView);
    this.showPanel(origin.panel, saved?.projectId ?? origin.projectId, origin.goalId, '', saved?.id, origin.projectOverview);
  }
  cancelTaskViewDraft() {
    const draft = this.taskViewDraft;
    if (!draft) return true;
    try { this.writeTaskViews(this.savedTaskViews); }
    catch { this.taskViewError = '无法清除本地草稿。请重试。'; this.changed(); return false; }
    this.taskViewError = '';
    this.restoreTaskViewOrigin(draft.origin);
    return true;
  }
  deferTaskViewNavigation(action: () => void) {
    const draft = this.taskViewDraft;
    if (!draft) return false;
    if (sameTaskViewDefinition(draft.definition, draft.initial) && this.cancelTaskViewDraft()) return false;
    this.pendingTaskViewNavigation = action;
    this.changed();
    return true;
  }
  leaveTaskViewEditor(choice: 'save' | 'discard' | 'continue') {
    const action = this.pendingTaskViewNavigation;
    this.pendingTaskViewNavigation = undefined;
    this.changed();
    if (choice === 'continue') return;
    if (choice === 'save' ? this.saveTaskViewDraft(false) : this.cancelTaskViewDraft()) action?.();
  }
  renameSavedTaskView(id: string, value: string) {
    const view = this.savedTaskViews.find(row => row.id === id);
    if (!view) return;
    this.updateSavedTaskView({ ...view, name: this.taskViewName(value, id) });
    this.changed();
  }
  toggleSavedTaskView(id: string) {
    const view = this.savedTaskViews.find(row => row.id === id);
    if (!view) return;
    this.updateSavedTaskView({ ...view, pinned: !view.pinned });
    this.changed();
  }
  reorderSavedTaskViews(id: string, targetId: string, after: boolean) {
    if (id === targetId) return;
    const view = this.savedTaskViews.find(row => row.id === id && row.pinned);
    if (!view) return;
    const next = this.savedTaskViews.filter(row => row.id !== id);
    const index = next.findIndex(row => row.id === targetId && row.pinned);
    if (index < 0) return;
    next.splice(index + Number(after), 0, view);
    this.writeTaskViews(next, this.taskViewDraft);
    this.changed();
  }
  deleteSavedTaskView(id: string) {
    const view = this.savedTaskViews.find(row => row.id === id);
    if (!view) return;
    const deletingDraft = this.taskViewDraft?.viewId === id;
    const draft = deletingDraft ? undefined : this.taskViewDraft;
    const updatedDraft = draft?.origin.activeSavedTaskView === id
      ? { ...draft, origin: { ...draft.origin, activeSavedTaskView: '' } } : draft;
    this.writeTaskViews(this.savedTaskViews.filter(row => row.id !== id), updatedDraft);
    this.taskViews.delete('saved:' + id);
    this.viewHistory = this.viewHistory.filter(row => row.activeSavedTaskView !== id);
    if (this.activeSavedTaskView === id || deletingDraft)
      this.showPanel('items', view.projectId === 'unassigned' || this.projects.some(row => row.id === view.projectId) ? view.projectId : '');
    else this.changed();
  }

  endpoint = '';
  snapshot?: Omit<WorkSnapshot, 'projects'> & { projects?: WorkProject[] };
  executor = 'internal';
  newModel: WorkModelSelection | null = null;
  connectionNotice = '';
  details: SubagentTaskDetail[] = [];
  selectedId = '';
  resultTurnId = '';
  deliveryResultId = '';
  projectOverview = false;
  sessionItemScope = '';
  chatSplitPreference?: boolean;
  panel: 'sessions' | 'items' | 'results' | 'goals' | 'attention' = 'goals';
  attentionStage: 'all' | 'questions' | 'review' | 'blocked' | 'deferred' = 'all';
  attentionReturnItem = '';
  blockerItemId = '';
  private viewHistory: WorkViewState[] = [];
  private readonly viewDisclosures = new Map<string, boolean>();
  readonly viewScroll = new Map<string, { top: number; left: number }>();
  readonly historyTurns = new Map<string, number>();
  readonly goalTaskStages = new Map<string, WorkStage>();
  readonly taskTextDrafts = new Map<string, { note?: string; link?: string; title?: TaskTextDraft; description?: TaskTextDraft }>();
  readonly taskRequirementsDrafts = new Map<string, TaskRequirementsDraft>();
  readonly answerDrafts = new Map<string, string>();
  readonly reviewDrafts = new Map<string, WorkCriterionReview>();
  readonly automationDrafts = new Map<string, WorkAutomationDraft>();
  earlierResults?: WorkResultPage;
  private earlierResultsRequest?: Promise<void>;
  get earlierResultsCursor() { return this.earlierResults ? this.earlierResults.next : this.snapshot?.results?.next; }
  loadEarlierResults() {
    const cursor = this.earlierResultsCursor;
    if (!cursor) return Promise.resolve();
    if (this.earlierResultsRequest) return this.earlierResultsRequest;
    const endpoint = this.endpoint;
    const request = this.workRequest<WorkResultPage>('results?before=' + encodeURIComponent(cursor)).then(page => {
      if (this.earlierResultsRequest !== request || endpoint !== this.endpoint) return;
      this.earlierResults = { ...page, entries: [...(this.earlierResults?.entries || []), ...page.entries] };
      this.changed();
    }).finally(() => { if (this.earlierResultsRequest === request) this.earlierResultsRequest = undefined; });
    return this.earlierResultsRequest = request;
  }
  async markResultRead(result?: WorkResult) {
    if (!result || result.read) return;
    const endpoint = this.endpoint;
    await this.workRequest('results/read', 'POST', { id: result.id });
    if (endpoint !== this.endpoint) return;
    if (this.earlierResults) this.earlierResults = { ...this.earlierResults,
      entries: this.earlierResults.entries.map(entry => entry.id === result.id ? { ...entry, read: true } : entry) };
    await this.refresh({ changed: true });
  }

  get resultEntries() {
    return [...new Map([...(this.earlierResults?.entries || []), ...(this.snapshot?.results?.entries || [])].map(row => [row.id, row])).values()];
  }
  selectedResultId = '';
  goalId = '';
  goalList: { filter: 'active' | 'closed' | 'all'; sort: 'updated' | 'name'; group: boolean } =
    { filter: 'active', sort: 'updated', group: false };
  goalEditor?: { id: string; fields: WorkGoalFields; version?: number };
  itemId = '';
  itemEditor?: { id: string; fields: WorkItemFields; original?: WorkItemFields; expectedVersion?: number; draftKey?: string; originGoal?: string };
  private manualTaskDrafts = new Map<string, WorkItemFields>();
  filter = 'all';
  query = '';
  projectId = '';
  creating = false;
  newProjectId = '';
  newDraft = '';
  drafts: Record<string, string> = {};
  private attachmentDrafts: Record<string, File[]> = {};
  loading = false;
  refreshingSession = false;
  detailLoading = false;
  sending = false;
  error = '';
  syncError = '';
  submissionIssue?: { id: string; executor: string; title: string; reason: string; taskId?: string; retry?: () => Promise<void> };
  sidebarCollapsed = false;
  private readonly taskGroupExpansion = new Map<string, boolean>();
  taskGroupOpen(grouping: string, id: string, fallback: boolean) {
    return this.taskGroupExpansion.get(JSON.stringify([this.taskViewKey, grouping, id])) ?? fallback;
  }
  setTaskGroupOpen(grouping: string, id: string, open: boolean) {
    this.taskGroupExpansion.set(JSON.stringify([this.taskViewKey, grouping, id]), open);
    this.changed();
  }
  importing = false;
  importLoading = false;
  importSaving = false;
  importError = '';
  importCatalog?: WorkImportCatalog;
  private detailCache = new Map<string, { signature: string; detail: SubagentTaskDetail }>();
  private detailRequests = new Map<string, Promise<SubagentTaskDetail>>();
  private threadSource?: SceneTask[];
  private threadPending?: SceneTask;
  private threadCache: ReturnType<typeof workThreads> = [];
  private conversationDetails?: SubagentTaskDetail[];
  private conversationTasks?: SceneTask[];
  private conversationCache: { task: SceneTask; steps: SubagentTaskDetail['steps'] }[] = [];
  private pendingTask?: SceneTask;
  private snapshotRequest?: Promise<void>;
  private snapshotChanged = false;
  private requestRevision = 0;
  private selectionRevision = 0;
  get agents() { return this.snapshot?.agents || [{ id: 'internal', name: '内置 Subagent', available: !!this.snapshot?.subagentReady }]; }
  canExecute(id: string | undefined) { return this.agents.some(agent => agent.id === id && agent.available && agent.canExecute !== false); }
  get executorChoices() { return this.agents.filter(agent => agent.id === 'internal' || (agent.available && agent.canExecute !== false)); }
  get currentExecutor() {
    if (!this.creating) return this.selected?.tasks[0].executor || 'internal';
    return this.executorChoices.some(agent => agent.id === this.executor) ? this.executor : '';
  }
  get currentAgent() { return this.agents.find(agent => agent.id === this.currentExecutor); }
  get draftProjects() { return this.projects.filter(project => !project.goalId); }
  get draftProject() { return this.draftProjects.find(project => project.id === this.newProjectId); }
  get attachmentMode() {
    const capabilities = this.currentAgent?.capabilities;
    if (this.selected?.tasks.at(-1)?.status === 'running' && !capabilities?.steerAttachments) return;
    return capabilities?.attachments;
  }
  private get attachmentKey() { return this.creating ? `new:${this.newProjectId}:${this.executor}` : this.selected?.id || ''; }
  get draftAttachments(): readonly File[] { return this.attachmentDrafts[this.attachmentKey] || []; }
  addDraftAttachments(files: File[]) {
    if (!this.attachmentMode) throw new Error('此会话的执行器未接入附件发送。');
    const attachments = [...this.draftAttachments, ...files];
    checkWorkFiles(this.attachmentMode, attachments);
    this.attachmentDrafts[this.attachmentKey] = attachments;
    this.changed();
  }
  removeDraftAttachment(index: number) {
    this.attachmentDrafts[this.attachmentKey] = this.draftAttachments.filter((_, position) => position !== index);
    this.changed();
  }
  get ready() { return this.canExecute(this.currentExecutor); }
  get conversation() {
    const tasks = this.selected?.tasks;
    if (tasks !== this.conversationTasks || this.details !== this.conversationDetails) {
      this.conversationTasks = tasks; this.conversationDetails = this.details;
      const byId = new Map(this.details.map(detail => [detail.taskId, detail]));
      this.conversationCache = tasks?.flatMap(task => {
        const detail = byId.get(task.id);
        return detail?.turns?.map(turn => turn.task.workdir || !task.workdir ? turn : {
          ...turn, task: { ...turn.task, workdir: task.workdir },
        }) || [{ task, steps: detail?.steps || [] }];
      }) || [];
    }
    return this.conversationCache;
  }
  async connectAgent(id: string) {
    try {
      await workAgentRequest(this.endpoint, `/${id}/connect`, { method: 'POST' });
      this.connectionNotice = `连接插件已安装，请重启 ${this.agents.find(agent => agent.id === id)?.name || '执行器'}。`; await this.refresh({ changed: true });
    } catch (error) { this.error = (error as Error).message; this.changed(); }
  }
  get threads() {
    const tasks = this.snapshot?.tasks;
    if (tasks !== this.threadSource || this.pendingTask !== this.threadPending) {
      this.threadSource = tasks; this.threadPending = this.pendingTask;
      this.threadCache = workThreads(this.pendingTask && !tasks?.some(task => task.id === this.pendingTask!.id) ? [...(tasks || []), this.pendingTask] : tasks || []);
    }
    return this.threadCache;
  }
  get projects() { return this.snapshot?.projects || []; }
  get goals() { return this.snapshot?.goals || []; }
  get goal() { return this.goals.find(row => row.id === this.goalId); }
  goalForProject(id: string | undefined) {
    const project = this.projects.find(row => row.id === id);
    return this.goals.find(row => row.id === project?.goalId);
  }
  get project() { return this.projects.find(project => project.id === this.projectId); }
  get projectThreads() { return this.threads.filter(thread => !this.projectId || (this.projectId === 'unassigned' ? !thread.tasks[0].projectId : thread.tasks[0].projectId === this.projectId)); }
  get item() { return this.snapshot?.items?.find(item => item.id === this.itemId); }
  get selected() {
    const id = this.selectedId;
    return id ? this.threads.find(thread => thread.id === id || thread.tasks.some(task => task.id === id)) : undefined;
  }
  get viewKey() {
    if (this.taskViewDraft) return 'view-draft';
    if (this.importing) return 'imports';
    if (this.creating) return 'new-session';
    if (this.selectedId) return JSON.stringify(['session', this.selected?.id || this.selectedId, this.resultTurnId]);
    if (this.itemId) return 'task:' + this.itemId;
    if (this.panel === 'goals') return JSON.stringify(['goals', this.goalId, this.taskLayout]);
    if (this.panel === 'items') return JSON.stringify(['items', this.projectId, this.taskLayout, this.activeSavedTaskView, this.projectOverview]);
    if (this.panel === 'sessions') return JSON.stringify(['sessions', this.projectId, this.sessionItemScope]);
    if (this.panel === 'results' && this.projectId) return JSON.stringify(['results', this.projectId]);
    return this.panel;
  }
  get canGoBack() {
    return !!(this.taskViewDraft || this.viewHistory.length || this.importing || this.creating || this.itemId || this.selectedId || this.goalId && this.panel === 'goals');
  }
  get sidebarLocation(): Pick<WorkViewState, 'panel' | 'projectId' | 'activeSavedTaskView'> {
    if (!this.itemId && !this.selectedId && !this.sessionItemScope) return this;
    return this.viewHistory.findLast(view => !view.itemId && !view.selectedId && !view.sessionItemScope && !view.creating) ?? this;
  }
  get backToTask() {
    const previous = this.viewHistory.at(-1);
    if (!this.selectedId && this.sessionItemScope && previous?.itemId === this.sessionItemScope) return true;
    if (this.selectedId && previous?.itemId && previous.itemId === this.selected?.id && !previous.selectedId) return true;
    return !!(this.selectedId && this.itemId && (!previous || previous.itemId === this.itemId && !previous.selectedId));
  }
  collapsible(section: string, defaultOpen = false) {
    const key = this.viewKey + ':' + section;
    return {
      defaultOpen: this.viewDisclosures.get(key) ?? defaultOpen,
      onOpenChange: (open: boolean) => { this.viewDisclosures.set(key, open); },
    };
  }
  disclosure(section: string) {
    const key = this.viewKey + ':' + section;
    return {
      open: this.viewDisclosures.get(key),
      onToggle: (event: { currentTarget: HTMLDetailsElement }) => { this.viewDisclosures.set(key, event.currentTarget.open); },
    };
  }
  setTaskDetailSection(section: TaskDetailSection, open = true) {
    this.viewDisclosures.set(this.viewKey + ':' + section, open);
    this.changed();
  }
  private rememberView() {
    this.viewHistory.push({
      panel: this.panel, goalId: this.goalId, projectId: this.projectId, itemId: this.itemId, selectedId: this.selectedId,
      resultTurnId: this.resultTurnId, query: this.query, filter: this.filter,
      deliveryResultId: this.deliveryResultId, projectOverview: this.projectOverview, sessionItemScope: this.sessionItemScope,
      attentionStage: this.attentionStage, creating: this.creating, itemEditor: this.itemEditor, activeSavedTaskView: this.activeSavedTaskView,
    });
  }
  private restoreView(view: WorkViewState, returnItem = '') {
    Object.assign(this, view);
    const saved = this.savedTaskView;
    if (saved && this.panel === 'items' && !this.itemId && !this.selectedId) this.projectId = saved.projectId;
    this.importing = false;
    this.attentionReturnItem = view.panel === 'attention' ? returnItem : '';
    this.finishNavigation();
  }
  private finishNavigation() {
    this.details = this.selected?.tasks.flatMap(task => this.detailCache.get(task.id)?.detail || []) || [];
    this.detailLoading = !!this.selected && this.details.length < this.selected.tasks.length;
    this.error = '';
    this.changed();
    void this.loadDetails();
  }
  configure(endpoint: string) {
    if (this.endpoint === endpoint) return;
    this.endpoint = endpoint;
    this.submissionIssue = undefined;
    this.viewHistory = [];
    this.viewDisclosures.clear();
    this.viewScroll.clear();
    this.historyTurns.clear();
    this.goalTaskStages.clear();
    this.taskTextDrafts.clear();
    this.taskRequirementsDrafts.clear();
    this.answerDrafts.clear();
    this.reviewDrafts.clear();
    this.automationDrafts.clear();
    this.earlierResults = undefined;
    this.earlierResultsRequest = undefined;
    this.artifactFilters = emptyArtifactFilters;
    this.projectArtifactFilters.clear();
    this.selectedResultId = '';
    this.goalList = { filter: 'active', sort: 'updated', group: false };
    this.goalEditor = undefined;
    this.taskGroupExpansion.clear();
    this.taskViews.clear();
    this.activeSavedTaskView = '';
    this.taskViewDraft = undefined;
    this.taskViewError = '';
    this.pendingTaskViewNavigation = undefined;
    this.deliveryResultId = '';
    this.projectOverview = false;
    this.sessionItemScope = '';
    this.chatSplitPreference = undefined;
    this.stopTarget = undefined;
    this.savedTaskViews = [];
    this.pinnedViews = [];
    try {
      const legacy = JSON.parse(globalThis.localStorage?.getItem('beings:work-navigation:' + endpoint) || '{}');
      const pins: unknown = JSON.parse(globalThis.localStorage?.getItem(this.pinnedViewsKey) || 'null') ?? legacy.pins;
      if (Array.isArray(pins) && pins.includes('sessions')) this.pinnedViews = ['sessions'];
      const stored = globalThis.localStorage?.getItem(this.savedTaskViewsKey)
        ?? globalThis.localStorage?.getItem('beings:work-views:' + endpoint);
      const data = stored ? JSON.parse(stored) : legacy.views;
      this.savedTaskViews = readSavedTaskViews(data?.views ?? data);
      const draft = data?.draft as TaskViewDraft | undefined;
      if (draft?.definition?.settings?.display && draft.initial && draft.origin
        && (!draft.viewId || this.savedTaskViews.some(view => view.id === draft.viewId))) {
        this.taskViewDraft = {
          ...draft,
          definition: { ...draft.definition, settings: readTaskViewSettings(draft.definition.settings) },
          initial: { ...draft.initial, settings: readTaskViewSettings(draft.initial.settings) },
        };
      }
    } catch { /* Local preferences may be unavailable during startup. */ }
    this.manualTaskDrafts.clear();
    try {
      this.manualTaskDrafts = new Map(JSON.parse(globalThis.localStorage?.getItem('beings:work-drafts:' + endpoint) || '[]'));
    } catch { /* Local preferences may be unavailable during startup. */ }
    this.attentionStage = 'all';
    this.attentionReturnItem = ''; this.blockerItemId = '';
    this.snapshotRequest = undefined;
    this.requestRevision++; this.selectionRevision++;
    this.pendingTask = undefined; this.syncError = '';
    this.detailCache.clear(); this.detailRequests.clear();
    this.importing = false; this.importLoading = false; this.importSaving = false; this.importError = ''; this.importCatalog = undefined;
    this.snapshot = undefined; this.details = []; this.selectedId = ''; this.drafts = {}; this.attachmentDrafts = {}; this.error = ''; this.sending = false;
    this.panel = this.taskViewDraft ? 'items' : 'goals'; this.itemId = ''; this.goalId = ''; this.itemEditor = undefined;
    this.filter = 'all'; this.query = ''; this.projectId = ''; this.loading = false; this.refreshingSession = false; this.detailLoading = false;
    this.creating = false; this.newProjectId = ''; this.newDraft = '';
    this.newModel = null;
    this.changed();
  }
  async request<T>(path = '', body?: object, resource = 'tasks', sceneId?: string, { planVersion, fresh }: { planVersion?: string; fresh?: boolean } = {}): Promise<T> {
    const response = await fetch(`beings://desktop${resource === 'imports' ? '/api/work/imports' : `/api/subagent/${resource}`}${path}`, {
      method: body ? 'POST' : 'GET', headers: { 'X-Being-Endpoint': this.endpoint, ...(body ? { 'Content-Type': 'application/json' } : {}),
        ...(sceneId ? { 'X-Work-Scene': sceneId } : {}), ...(planVersion ? { [workPlanVersionHeader]: planVersion } : {}),
        ...(fresh ? { 'Cache-Control': 'no-cache' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!response.ok && resource === 'tasks') {
      const message = `事项请求失败（${response.status}）：${await workFailureReason(response)}`;
      if (body && [401, 402, 403, 404, 429].includes(response.status)) throw new WorkSubmissionRejected(message);
      throw new Error(message);
    }
    if (!response.ok) throw new Error(resource === 'projects' ? `项目目录添加失败（${response.status}），请确认目录存在并可访问。` : `事项请求失败（${response.status}），请检查执行器连接或在 Network 查看详情。`);
    return response.json();
  }
  async openImports() {
    if (this.deferTaskViewNavigation(() => void this.openImports())) return;
    const endpoint = this.endpoint;
    this.importing = true; this.importLoading = true; this.importCatalog = undefined; this.importError = ''; this.changed();
    try {
      const catalog = await this.request<WorkImportCatalog>('', undefined, 'imports');
      if (endpoint === this.endpoint) this.importCatalog = catalog;
    } catch (error) { if (endpoint === this.endpoint) this.importError = (error as Error).message; }
    finally { if (endpoint === this.endpoint) { this.importLoading = false; this.changed(); } }
  }
  async openNativeSession(taskId: string) {
    const endpoint = this.endpoint;
    const { openInWork, detail } = await this.workRequest<{ openInWork?: boolean; detail?: SubagentTaskDetail }>(`sessions/${encodeURIComponent(taskId)}/open`, 'POST');
    if (!openInWork || endpoint !== this.endpoint) return;
    const task = this.snapshot?.tasks.find(row => row.id === taskId);
    if (task && detail) this.detailCache.set(taskId, { signature: JSON.stringify(task), detail });
    this.select(taskId);
  }
  async saveImports(selection: WorkImportSelection) {
    const endpoint = this.endpoint;
    this.importSaving = true; this.importError = ''; this.changed();
    try {
      const original = this.importCatalog!;
      const difference = (left: WorkImportSelection, right: WorkImportSelection) => ({
        projectIds: left.projectIds.filter(id => !right.projectIds.includes(id)),
        taskIds: left.taskIds.filter(id => !right.taskIds.includes(id)),
      });
      const add = difference(selection, original);
      await this.workRequest('imports', 'PATCH', { add, remove: difference(original, selection) });
      if (endpoint !== this.endpoint) return;
      await this.refresh({ afterImport: true });
      if (endpoint !== this.endpoint) return;
      this.importing = false;
      if (this.projectId !== 'unassigned' && !this.projects.some(project => project.id === this.projectId)) this.projectId = '';
      if (!this.selected) this.select('');
      if (!add.taskIds.length) return '同步范围已更新。';
      const synced = this.snapshot?.tasks.filter(task => add.taskIds.includes(task.id)).length || 0;
      return synced === add.taskIds.length ? `已同步 ${synced} 个会话，可在所属项目中查看。`
        : `已读取 ${synced} / ${add.taskIds.length} 个新增会话，请检查执行器连接。`;
    } catch (error) { if (endpoint === this.endpoint) this.importError = (error as Error).message; }
    finally { if (endpoint === this.endpoint) { this.importSaving = false; this.changed(); } }
  }
  selectProject(id: string, remember = true) {
    if (this.deferTaskViewNavigation(() => this.selectProject(id, remember))) return;
    if (id && this.panel === 'items' && this.projectId === id && !this.projectOverview && !this.itemId && !this.selectedId && !this.importing && !this.activeSavedTaskView) return;
    if (remember && id && !this.importing) this.rememberView();
    else if (remember && !id) this.viewHistory = [];
    this.showPanel('items', id);
  }
  openProject(id: string) {
    if (this.deferTaskViewNavigation(() => this.openProject(id))) return;
    if (this.panel === 'items' && this.projectOverview && this.projectId === id && !this.itemId && !this.importing) return;
    this.rememberView();
    this.showPanel('items', id, '', '', '', true);
  }
  openProjectPanel(panel: 'sessions' | 'results', projectId = '') {
    if (this.deferTaskViewNavigation(() => this.openProjectPanel(panel, projectId))) return;
    if (this.panel === panel && this.projectId === projectId && !this.sessionItemScope && !this.itemId && !this.selectedId && !this.creating && !this.importing) return;
    this.rememberView();
    this.showPanel(panel, projectId);
  }
  openDelivery(itemId: string, resultId: string) {
    if (this.deferTaskViewNavigation(() => this.openDelivery(itemId, resultId))) return;
    if (this.itemId !== itemId || this.selectedId || this.deliveryResultId !== resultId) this.rememberView();
    this.select(itemId, '', false);
    this.deliveryResultId = resultId;
    this.changed();
  }
  openTaskSessions(item: WorkItem) {
    if (this.deferTaskViewNavigation(() => this.openTaskSessions(item))) return;
    this.rememberView();
    this.showPanel('sessions', item.projectId);
    this.sessionItemScope = item.id;
    this.changed();
  }
  openGoals(id = '') {
    if (this.deferTaskViewNavigation(() => this.openGoals(id))) return;
    if (this.panel === 'goals' && this.goalId === id && !this.importing) return;
    if (id && !this.importing) this.rememberView();
    else if (!id) this.viewHistory = [];
    this.showPanel('goals', '', id);
  }
  openAncestor({ kind, id, title }: WorkAncestor) {
    if (this.deferTaskViewNavigation(() => this.openAncestor({ kind, id, title }))) return;
    for (let index = this.viewHistory.length - 1; index >= 0; index--) {
      const view = this.viewHistory[index];
      const matches = kind === 'goal' ? view.panel === 'goals' && view.goalId === id :
        kind === 'project' ? view.panel === 'items' && !view.itemId && view.projectId === id :
        view.itemId === id && !view.selectedId;
      if (matches) {
        this.viewHistory.length = index;
        this.restoreView(view);
        return;
      }
    }
    if (kind === 'goal') this.showPanel('goals', '', id);
    else if (kind === 'project') this.showPanel('items', id);
    else this.openTask(id, false);
  }
  editGoal(goal: WorkGoal) {
    this.goalEditor = { id: goal.id, version: goal.version, fields: {
      title: goal.title, outcome: goal.outcome, acceptanceCriteria: goal.acceptanceCriteria, status: goal.status,
    } };
    this.changed();
  }
  createGoal() {
    this.goalEditor = { id: '', fields: { title: '', outcome: '', acceptanceCriteria: [], status: 'active' } };
    this.changed();
  }
  async saveGoal(id: string, fields: Partial<WorkGoalFields>, expectedVersion?: number) {
    const endpoint = this.endpoint;
    const goal = await this.workRequest<WorkGoal>(id ? 'goals/' + id : 'goals', id ? 'PATCH' : 'POST', { ...fields, expectedVersion });
    if (endpoint !== this.endpoint) return;
    await this.refresh({ changed: true });
    if (!id && endpoint === this.endpoint && this.panel === 'goals' && !this.goalId) this.openGoals(goal.id);
  }
  async linkProject(projectId: string, goalId: string, expectedGoalId?: string) {
    const endpoint = this.endpoint;
    await this.workRequest(`projects/${projectId}`, 'PATCH', { goalId, expectedGoalId }, 'subagent');
    if (endpoint === this.endpoint) await this.refresh({ changed: true });
  }
  async createProject(input: { name: string; directory?: string }, goalId?: string) {
    const endpoint = this.endpoint;
    const project = await this.workRequest<WorkProject>('projects', 'POST', { ...input, goalId }, 'subagent');
    if (endpoint !== this.endpoint) return;
    await this.refresh({ changed: true });
    if (endpoint === this.endpoint && !goalId) {
      if (this.creating) {
        if (project.directory) this.selectDraftProject(project.id);
      } else this.selectProject(project.id);
    }
  }
  async attachProjectDirectory(api: DesktopAPI, projectId: string) {
    const endpoint = this.endpoint;
    const directory = await api.choose('project');
    if (!directory || endpoint !== this.endpoint) return;
    await this.workRequest(`projects/${projectId}`, 'PATCH', { directory }, 'subagent');
    if (endpoint === this.endpoint) await this.refresh({ changed: true });
  }
  refresh({ session = false, afterImport = false, changed = false } = {}): Promise<void> {
    if (!this.endpoint || (this.importSaving && !afterImport)) return Promise.resolve();
    if (this.snapshotRequest && !afterImport && (!session || this.refreshingSession)) {
      if (changed) this.snapshotChanged = true;
      return this.refreshingSession && !session ? this.snapshotRequest.catch(() => {}) : this.snapshotRequest;
    }
    this.refreshingSession = session;
    if (session) { this.error = ''; this.syncError = ''; }
    this.loading = !this.snapshot;
    const request = this.readSnapshot(++this.requestRevision, session, afterImport);
    this.snapshotRequest = request;
    this.changed();
    return request;
  }
  private async readSnapshot(revision: number, session: boolean, afterImport: boolean) {
    try {
      // A write during a pending GET invalidates that response for every reader.
      do {
        this.snapshotChanged = false;
        try {
          const snapshot = await this.request<WorkSnapshot>('', undefined, 'tasks', undefined, { fresh: session });
          if (revision !== this.requestRevision || snapshot.endpoint !== this.endpoint) return;
          if (this.snapshotChanged) continue;
          const previous = this.selected;
          this.snapshot = snapshot;
          if (this.stopTarget) {
            const target = this.stopTarget;
            const run = snapshot.tasks?.find(row => row.id === target.taskId);
            if (run && (!isActiveTaskStatus(run.status) && run.status !== 'unknown' || target.turnId && run.latestTurnId && !run.latestTurnId.endsWith(':' + target.turnId)))
              this.stopTarget = undefined;
          }
          this.syncError = '';
          if (snapshot.tasks.some(task => task.id === this.pendingTask?.id)) this.pendingTask = undefined;
          const current = this.selected;
          if (current && this.panel === 'sessions') {
            const owner = snapshot.items?.find(item => item.runIds.includes(current.id));
            if (owner) { this.itemId = owner.id; this.panel = 'items'; }
          }
          if (current?.id !== previous?.id) this.details = [];
          const latest = current?.tasks.at(-1);
          // A list refresh can succeed while the final detail read fails. Compare
          // with the last successful detail, so the next refresh still picks it up.
          if (!latest || (this.pendingTask && !session)) continue;
          if (session || !this.details.length || isActiveTaskStatus(latest.status) || latest.status === 'unknown' ||
              this.detailCache.get(latest.id)?.signature !== JSON.stringify(latest)) {
            await this.loadDetails(session);
          }
        } catch (error) {
          if (revision !== this.requestRevision) return;
          if (this.snapshotChanged) continue;
          if (session || afterImport) throw error;
          this.syncError = (error as Error).message;
        }
      } while (this.snapshotChanged && revision === this.requestRevision);
    } finally {
      if (revision === this.requestRevision) {
        this.snapshotRequest = undefined;
        this.loading = false;
        this.refreshingSession = false;
        this.changed();
      }
    }
  }
  openTask(id: string, remember = true) {
    this.select(id, '', remember, 'task');
  }
  select(id: string, resultTurnId = '', remember = true, destination?: 'task') {
    if (id && this.deferTaskViewNavigation(() => this.select(id, resultTurnId, remember, destination))) return;
    if (id.startsWith('goal_')) { this.openGoals(id); return; }
    const isItemId = destination === 'task' || id.startsWith('work_');
    const selectionChanged = isItemId ? this.itemId !== id || !!this.selectedId : this.selectedId !== id;
    if (id && remember && (selectionChanged || resultTurnId !== this.resultTurnId))
      this.rememberView();
    const thread = id && !isItemId ? this.threads.find(row => row.id === id || row.tasks.some(task => task.id === id)) : undefined;
    this.itemId = isItemId ? id : thread ? this.snapshot?.items?.find(item => item.runIds.includes(thread.id))?.id || '' : '';
    this.panel = !id || this.itemId ? 'items' : 'sessions';
    this.itemEditor = undefined;
    this.importing = false; this.creating = false; this.selectedId = isItemId ? '' : id;
    this.resultTurnId = resultTurnId;
    this.deliveryResultId = '';
    this.projectOverview = false;
    if (thread && !this.itemId) this.projectId = thread.tasks[0].projectId || 'unassigned';
    this.finishNavigation();
  }
  private showPanel(panel: WorkModel['panel'], projectId = '', goalId = '', returnItem = '', savedTaskView = '', projectOverview = false) {
    this.taskViewError = '';
    this.panel = panel;
    this.projectId = projectId;
    this.goalId = goalId;
    this.activeSavedTaskView = savedTaskView;
    this.projectOverview = projectOverview;
    this.sessionItemScope = '';
    this.deliveryResultId = '';
    this.itemId = this.selectedId = this.resultTurnId = this.query = '';
    this.filter = 'all';
    this.itemEditor = undefined;
    this.importing = this.creating = false;
    this.attentionReturnItem = panel === 'attention' ? returnItem : '';
    this.finishNavigation();
  }
  openPanel(panel: WorkModel['panel'], returnItem = '', remember = false, projectId = this.projectId) {
    if (this.deferTaskViewNavigation(() => this.openPanel(panel, returnItem, remember, projectId))) return;
    if (remember) this.rememberView();
    else this.viewHistory = [];
    this.showPanel(panel, panel === 'items' || panel === 'sessions' ? projectId : '', '', returnItem);
  }
  back() {
    if (this.taskViewDraft) {
      const { origin } = this.taskViewDraft;
      this.deferTaskViewNavigation(() => this.restoreTaskViewOrigin(origin));
      return;
    }
    if (this.importing) { this.importing = false; this.changed(); return; }
    const view = this.viewHistory.pop();
    if (view) { this.restoreView(view, this.itemId || this.selectedId); return; }
    if (this.selectedId && this.itemId) { this.select(this.itemId, '', false); return; }
    this.showPanel(this.panel, this.panel === 'items' || this.panel === 'sessions' || this.panel === 'results' ? this.projectId : '');
  }
  async workRequest<T>(path: string, method = 'GET', body?: object, resource: 'work' | 'subagent' = 'work', sceneId?: string): Promise<T> {
    const response = await fetch(`beings://desktop/api/${resource}/${path}`, {
      method, headers: { 'X-Being-Endpoint': this.endpoint, ...(sceneId ? { 'X-Work-Scene': sceneId } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body && JSON.stringify(body),
    });
    const value = response.headers.get('Content-Type')?.includes('application/json') ? await response.json() : { error: await response.text() };
    if (!response.ok) {
      if (response.status === 404 && value.error === 'Not found') throw new Error('事项接口未找到（404），请重启客户端后重试。');
      throw new Error(value.error || `事项请求失败（${response.status}）`);
    }
    return value;
  }
  editItemExecution(item: WorkItem) {
    this.itemEditor = { id: item.id, fields: item, original: item, expectedVersion: item.planHistory?.at(-1)?.version || 1 };
    this.changed();
  }
  editTaskRequirements(item: WorkItem) {
    if (!this.taskRequirementsDrafts.has(item.id)) this.taskRequirementsDrafts.set(item.id, {
      version: item.planHistory?.at(-1)?.version || 1, goal: item.goal || '', specification: item.specification || '',
      acceptanceCriteria: item.acceptanceCriteria || [],
    });
    this.changed();
  }
  async saveItem(id: string, fields: Partial<WorkItemFields>, expectedVersion?: number) {
    const endpoint = this.endpoint;
    const editor = this.itemEditor;
    const item = await this.workRequest<WorkItem>(id ? 'items/' + id : 'items', id ? 'PATCH' : 'POST', { ...fields, expectedVersion });
    if (endpoint === this.endpoint) {
      if (editor?.draftKey) this.storeItemDraft(editor.draftKey);
      await this.refresh({ changed: true });
      if (endpoint === this.endpoint && this.itemEditor === editor) {
        this.itemEditor = undefined;
        if (!id && editor?.originGoal) this.openGoals(editor.originGoal);
        else if (!id && this.itemId && item.parentId !== this.itemId) this.select(item.id);
        else this.changed();
      }
    }
    return item;
  }
  async updateTaskFields(item: WorkItem, fields: Partial<WorkItemFields>, expectedVersion = item.planHistory?.at(-1)?.version || 1) {
    if (fields.stage) return this.moveItems([item.id], fields.stage);
    const endpoint = this.endpoint;
    await this.workRequest('items/' + item.id, 'PATCH', { ...fields, expectedVersion,
      ...(fields.projectId !== undefined && { expectedProjectId: item.projectId }) });
    if (endpoint === this.endpoint) await this.refresh({ changed: true });
  }
  async linkTaskGoal(itemId: string, goalId: string, add: boolean) {
    const endpoint = this.endpoint;
    await this.workRequest(`items/${itemId}/goals`, 'PATCH', { goalId, add });
    if (endpoint === this.endpoint) await this.refresh({ changed: true });
  }
  async renameProject(id: string, name: string) {
    const endpoint = this.endpoint;
    await this.workRequest('projects/' + id, 'PATCH', { name }, 'subagent');
    if (endpoint === this.endpoint) await this.refresh({ changed: true });
  }
  async deleteEntry(kind: 'project' | 'goal' | 'item' | 'importedTask', id: string, removeRelated: boolean) {
    const endpoint = this.endpoint;
    if (kind === 'importedTask') {
      await this.workRequest('imports', 'PATCH', { remove: { projectIds: [], taskIds: [id] } });
      if (endpoint !== this.endpoint) return;
      if (this.selectedId === id) this.back();
      await this.refresh({ changed: true });
      if (endpoint === this.endpoint && this.projectId && this.projectId !== 'unassigned' && !this.project) this.selectProject('');
      return;
    }
    const resource = kind === 'project' ? 'projects' : kind === 'goal' ? 'goals' : 'items';
    const query = removeRelated ? (kind === 'goal' ? '?deleteProjects=true' : kind === 'project' ? '?deleteTasks=true' : '') : '';
    await this.workRequest(`${resource}/${id}${query}`, 'DELETE', undefined, kind === 'project' ? 'subagent' : 'work');
    if (endpoint !== this.endpoint) return;
    if (kind === 'goal' && this.goalId === id && this.panel === 'goals') this.openGoals();
    if (kind === 'project') {
      for (const view of this.viewHistory) if (view.projectId === id) view.projectId = '';
      if (this.projectId === id || (removeRelated && this.item?.projectId === id)) this.selectProject('');
    }
    if (kind === 'item' && this.itemId === id) this.openPanel('items');
    await this.refresh({ changed: true });
  }
  createItem(defaults: Partial<WorkItemFields> = {}) {
    if (this.deferTaskViewNavigation(() => this.createItem(defaults))) return;
    const originGoal = this.panel === 'goals' ? this.goalId : '';
    if (this.panel !== 'items' || this.projectOverview || this.selectedId || this.importing)
      this.openPanel('items', '', !!originGoal || this.panel === 'items');
    const executor = (defaults.parentId ? defaults.executor : this.executorChoices.find(agent => agent.id === defaults.executor)?.id) || '';
    const context = [defaults.projectId ?? this.projectId, defaults.parentId || '', defaults.stage || ''];
    const draftKey = JSON.stringify(defaults.priority || defaults.dueDate || defaults.labels?.length || defaults.goalIds?.length
      ? [...context, { priority: defaults.priority, dueDate: defaults.dueDate, labels: defaults.labels, goalIds: defaults.goalIds }]
      : context);
    this.itemEditor = { id: '', draftKey, originGoal, fields: this.manualTaskDrafts.get(draftKey) ?? {
      title: '', description: '', projectId: this.project?.id || '', stage: 'todo',
      priority: 'none', labels: [], dueDate: '', parentId: '', ...defaults, executor,
    } };

    this.changed();
  }
  storeItemDraft(key: string, fields?: WorkItemFields) {
    if (fields) this.manualTaskDrafts.set(key, fields);
    else this.manualTaskDrafts.delete(key);
    globalThis.localStorage?.setItem('beings:work-drafts:' + this.endpoint, JSON.stringify([...this.manualTaskDrafts]));
  }
  keepItemDraft() {
    const editor = this.itemEditor;
    if (!editor?.draftKey) return;
    this.storeItemDraft(editor.draftKey, editor.fields);
    this.itemEditor = undefined;
    if (editor.originGoal) this.openGoals(editor.originGoal);
    else this.changed();
  }
  async acceptDelivery(itemId: string, resultId: string, expectedVersion: number, deliveryPlanVersion?: number) {
    const endpoint = this.endpoint;
    await this.workRequest(`items/${itemId}/acceptance`, 'POST', { resultId, expectedVersion, deliveryPlanVersion });
    if (endpoint === this.endpoint) await this.refresh({ changed: true });
  }
  async moveItems(ids: string[], stage: WorkStage) {
    const endpoint = this.endpoint;
    await this.workRequest('items/batch', 'POST', { ids, stage });
    if (endpoint === this.endpoint) await this.refresh({ changed: true });
  }
  async reorderTask(item: WorkItem, anchor: WorkItem, edge: 'before' | 'after', group?: WorkOrderGroup) {
    const endpoint = this.endpoint;
    await this.workRequest('items/order', 'POST', { id: item.id, [edge]: anchor.id, group });
    if (endpoint === this.endpoint) await this.refresh({ changed: true });
  }
  startNew(projectId = this.project?.id) {
    this.rememberView();
    this.showPanel('sessions');
    this.creating = true;
    const projects = this.draftProjects;
    this.selectDraftProject(projects.find(project => project.id === projectId)?.id || '');
  }
  selectDraftProject(projectId: string) {
    this.newProjectId = projectId;
    this.changed();
  }
  async createTask(sceneId: string, prepareDirectory?: DesktopAPI['prepareWorkSessionDirectory']) {
    const project = this.draftProject;
    const draft = this.newDraft;
    const message = draft.trim();
    const files = this.draftAttachments;
    const attachmentKey = this.attachmentKey;
    if (this.sending || !this.ready || (!message && !files.length) || !sceneId) return;
    if (files.length && !this.attachmentMode) throw new Error('此会话暂时无法发送附件。');
    const executor = this.executor;
    const endpoint = this.endpoint;
    this.sending = true; this.error = ''; this.changed();
    try {
      const directory = project?.directory || await prepareDirectory?.(endpoint, sceneId, executor);
      if (endpoint !== this.endpoint) return;
      if (directory === undefined) throw new Error('无法为会话分配默认工作目录。');
      const receipt = await workSessionTransport(executor, endpoint, sceneId).start(directory, message, this.newModel ?? undefined, files, !project?.directory);
      if (endpoint !== this.endpoint) return;
      if (executor !== 'internal') this.pendingTask = { id: receipt.task_id, nativeId: receipt.task_id.slice(`agent_${executor}_`.length), executor, projectId: project?.id, workdir: directory || undefined, sceneId, brief: message || files[0]?.name, userMessage: message, status: 'queued', createdAt: Date.now() };
      if (this.newDraft === draft) this.newDraft = '';
      if (this.attachmentDrafts[attachmentKey] === files) delete this.attachmentDrafts[attachmentKey];
      this.newModel = null;
      this.creating = false; this.projectId = project?.id || 'unassigned'; this.filter = 'all'; this.query = ''; this.selectedId = receipt.task_id;
      await this.refresh({ changed: true });
    } catch (error) {
      if (endpoint === this.endpoint) {
        if (error instanceof WorkSessionStartError) {
          const id = `agent_${executor}_${error.nativeId}`;
          this.drafts[id] = this.newDraft;
          this.attachmentDrafts[id] = files.slice();
          await this.refresh({ changed: true });
          if (endpoint === this.endpoint) this.select(id);
          throw new Error('会话已创建，首轮发送未得到成功回执。草稿已保留，请核对执行记录。', { cause: error });
        }
        this.submissionIssue = { id: crypto.randomUUID(), executor, title: draft.trim().split('\n')[0] || project?.name || '独立执行会话', reason: (error as Error).message,
          retry: error instanceof WorkSubmissionRejected ? async () => {
            if (!this.creating || this.draftProject?.id !== project?.id || this.executor !== executor || this.newDraft !== draft || !this.ready)
              throw new Error('任务草稿或执行器状态已变化，请返回事项检查。');
            await this.createTask(sceneId, prepareDirectory);
          } : undefined };
        throw error;
      }
    }
    finally {
      if (endpoint === this.endpoint) { this.sending = false; this.changed(); }
    }
  }

  private requestRunDetail(taskId: string, signature: string, fresh: boolean) {
    const requestKey = `${taskId}:${signature}:${fresh}`;
    let request = this.detailRequests.get(requestKey);
    if (!request) {
      request = this.request<SubagentTaskDetail>(`/${taskId}`, undefined, 'tasks', undefined, { fresh });
      this.detailRequests.set(requestKey, request);
      void request.finally(() => { if (this.detailRequests.get(requestKey) === request) this.detailRequests.delete(requestKey); }).catch(() => {});
    }
    return request;
  }
  async readRunResult(task: SceneTask) {
    const signature = JSON.stringify(task);
    const cached = this.detailCache.get(task.id);
    const detail = cached?.signature === signature ? cached.detail : await this.requestRunDetail(task.id, signature, false);
    const steps = detail.turns?.at(-1)?.steps ?? detail.steps;
    return steps.findLast(step => step.kind === 'message' && step.phase === 'final_answer')?.output
      || steps.findLast(step => step.kind === 'message')?.output || '';
  }
  async loadDetails(fresh = false) {
    const revision = ++this.selectionRevision;
    const selected = this.selected;
    if (!selected) { this.details = []; this.detailLoading = false; this.changed(); return; }
    this.detailLoading = !this.details.length; this.changed();
    try {
      const endpoint = this.endpoint;
      const details = await Promise.all(selected.tasks.map(async task => {
        const signature = JSON.stringify(task);
        const cached = this.detailCache.get(task.id);
        if (!fresh && cached?.signature === signature && !isActiveTaskStatus(task.status) && task.status !== 'unknown') return cached.detail;
        let detail = await this.requestRunDetail(task.id, signature, fresh);
        if (endpoint === this.endpoint && revision === this.selectionRevision) {
          if (detail.turns && cached?.detail.turns) {
            const previous = new Map(cached.detail.turns.map(turn => [turn.task.id, turn]));
            detail.turns = detail.turns.map(turn => {
              const saved = previous.get(turn.task.id);
              return saved && JSON.stringify(saved.task) === JSON.stringify(turn.task) && saved.steps.length === turn.steps.length &&
                JSON.stringify(saved.steps) === JSON.stringify(turn.steps) ? saved : turn;
            });
            if (detail.turns.length === cached.detail.turns.length && detail.turns.every((turn, index) => turn === cached.detail.turns![index])) detail = cached.detail;
          } else if (cached && !detail.turns && !cached.detail.turns && JSON.stringify(detail.steps) === JSON.stringify(cached.detail.steps)) {
            detail = cached.detail;
          }
          this.detailCache.delete(task.id);
          this.detailCache.set(task.id, { signature, detail });
          // Bound retained full histories while keeping recent switches instant.
          if (this.detailCache.size > 24) this.detailCache.delete(this.detailCache.keys().next().value!);
        }
        return detail;
      }));
      if (revision !== this.selectionRevision) return;
      this.error = '';
      if (details.length !== this.details.length || details.some((detail, index) => detail !== this.details[index])) this.details = details;
    } catch (error) {
      if (revision !== this.selectionRevision) return;
      if (fresh) throw error;
      this.error = (error as Error).message;
    }
    finally { if (revision === this.selectionRevision) { this.detailLoading = false; this.changed(); } }
  }
  get sessionRunTarget(): SessionRunTarget | undefined {
    const selected = this.selected;
    const task = selected?.tasks.at(-1);
    if (!selected || !task || !isActiveTaskStatus(task.status)) return;
    const turnId = task.executor === 'codex' ? (task.activeTurnId || this.conversation.at(-1)?.task.id)?.split(':').at(-1) : undefined;
    if (task.executor === 'codex' && task.status === 'running' && (!turnId || turnId === task.id)) return;
    return { sessionId: selected.id, taskId: task.id, turnId };
  }
  get awaitingStop() { return this.selected && this.stopTarget?.sessionId === this.selected.id ? this.stopTarget : undefined; }
  private stopTarget?: SessionRunTarget;
  async stopSessionRun(target: SessionRunTarget, sceneId?: string) {
    const current = this.sessionRunTarget;
    if (!current || current.taskId !== target.taskId || current.sessionId !== target.sessionId || current.turnId !== target.turnId ||
      this.sending || this.syncError || this.awaitingStop) throw new Error('运行状态已经变化，请核对当前会话。');
    this.stopTarget = target;
    await this.send(true, sceneId, target.turnId);
  }
  async send(cancel = false, sceneId?: string, turnId?: string) {
    const selected = this.selected;
    if (!selected || this.sending) return;
    const task = selected.tasks.at(-1)!;
    const submittedDraft = this.drafts[selected.id] || '';
    const draft = submittedDraft.trim();
    const files = this.draftAttachments;
    const steering = !cancel && task.status === 'running';
    if (!cancel && ((!draft && !files.length) || task.status === 'queued' || task.status === 'unknown')) return;
    if (!cancel && files.length && !this.attachmentMode) throw new Error('此会话暂时无法发送附件，草稿已保留。');
    const item = !cancel && !steering ? this.item : undefined;
    const goal = this.goalForProject(item?.projectId);
    const version = item ? workPlanVersionToken(item.planHistory?.at(-1)?.version || 1, goal) : undefined;
    const endpoint = this.endpoint;
    this.sending = true; this.error = ''; this.changed();
    try {
      await workSessionTransport(task.executor || 'internal', endpoint, task.sceneId || sceneId).send(task, draft, {
        action: cancel ? 'cancel' : steering ? 'steer' : 'messages', files, planVersion: version, turnId: turnId ?? this.conversation.at(-1)?.task.id.split(':')[1],
      });
      if (endpoint !== this.endpoint) return;
      if (!cancel && this.drafts[selected.id] === submittedDraft) this.drafts[selected.id] = '';
      if (!cancel && this.attachmentDrafts[selected.id] === files) delete this.attachmentDrafts[selected.id];
      await this.refresh({ changed: true });
    } catch (error) {
      if (endpoint === this.endpoint) {
        if (cancel) {
          this.stopTarget = undefined;
          throw error;
        }
        this.submissionIssue = { id: crypto.randomUUID(), executor: task.executor || 'internal', title: this.item?.title || task.brief || '执行会话', taskId: task.id, reason: (error as Error).message,
          retry: error instanceof WorkSubmissionRejected ? async () => {
            if (this.selected?.tasks.at(-1)?.id !== task.id || this.drafts[selected.id] !== submittedDraft)
              throw new Error('会话或草稿已变化，请返回事项检查。');
            await this.send(false, sceneId);
          } : undefined };
        throw error;
      }
    }
    finally { if (endpoint === this.endpoint) { this.sending = false; this.changed(); } }
  }
  async retry(task: SceneTask, sceneId: string) {
    if (this.sending) return;
    const endpoint = this.endpoint;
    this.sending = true; this.error = ''; this.changed();
    try {
      await this.request(`/${task.id}/retry`, {}, 'tasks', sceneId || undefined);
      if (endpoint === this.endpoint) await this.refresh({ changed: true });
    } catch (error) {
      if (endpoint === this.endpoint) {
        this.submissionIssue = { id: crypto.randomUUID(), retry: error instanceof WorkSubmissionRejected ? () => this.retry(task, sceneId) : undefined, executor: task.executor || 'internal', title: this.item?.title || task.brief || '执行会话', taskId: task.id, reason: (error as Error).message };
        throw error;
      }
    }
    finally { if (endpoint === this.endpoint) { this.sending = false; this.changed(); } }
  }
  watch(api: DesktopAPI) {
    let pending: ReturnType<typeof setTimeout> | undefined;
    const invalidate = (endpoint: string) => {
      if (endpoint !== this.endpoint) return;
      if (this.snapshotRequest) {
        this.snapshotChanged = true;
        return;
      }
      if (pending) return;
      pending = setTimeout(() => {
        pending = undefined;
        if (endpoint === this.endpoint && !this.snapshotRequest) void this.refresh();
      }, 40);
    };
    const unsubscribe = api.onSceneTasks(snapshot => invalidate(snapshot.endpoint));
    const unwatch = api.onWorkChanged?.(invalidate);
    let disposed = false;
    const poll = async () => {
      if (disposed) return;
      if (document.visibilityState === 'visible' && !this.snapshotRequest) await this.refresh();
      if (!disposed) timer = setTimeout(poll, 2500);
    };
    let timer = setTimeout(poll, 2500);
    return () => { disposed = true; clearTimeout(timer); clearTimeout(pending); unwatch?.(); unsubscribe(); };
  }
}
