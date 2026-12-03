import type { WorkDelegation } from '../../../shared/work-collaboration';
import { workExecutors, workPromptImages } from '../../../shared/work-executors';
import type { DesktopAPI, SceneTask, WorkSnapshot, WorkProject, WorkImportCatalog, WorkImportSelection, SubagentTaskDetail } from '../../../shared/types';
import { Store } from '../../shared/models/store';
import { WorkSubmissionRejected, workLifecycle, workTitleFromMessage, workFailureReason, legacyWorkPlanPrompt, workContinuationContext, workDeliveryInstruction, workPlanVersionHeader, workPlanVersionToken, type WorkEditableField, type WorkGoal, type WorkGoalFields, type WorkItem, type WorkItemFields, type WorkModelSelection, type WorkStage, type WorkTaskSettings } from '../../../shared/work';
import { checkWorkFiles } from '../../../shared/work-attachments';
import { defaultWorkTaskView, savedWorkViewOptions, type SavedWorkView, type TaskView, type WorkTaskView } from './work-task-view';

export const workStatus: Record<SceneTask['status'], string> = { queued: '排队中', running: '执行中', done: '已完成', failed: '执行失败', cancelled: '已取消', interrupted: '已中断', unknown: '状态待核对', budget_exhausted: '已达限额', timeout: '已超时' };
export const workSessionStages: Record<SceneTask['status'], WorkStage> = {
  queued: 'todo', running: 'in_progress', unknown: 'in_progress', done: 'done', cancelled: 'cancelled',
  failed: 'blocked', interrupted: 'blocked', budget_exhausted: 'blocked', timeout: 'blocked',
};
export const workActive = (task: SceneTask) => task.status === 'running' || task.status === 'queued';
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

export function workThreads(tasks: SceneTask[]) {
  const roots = new Map<string, SceneTask[]>();
  const byId = new Map(tasks.map(task => [task.id, task]));
  const nativeRoots = new Map<string, SceneTask>();
  const sessionKey = (task: SceneTask) => !task.executor && task.session?.match(/^work-[a-f0-9-]{36}$/)
    ? task.sceneId + ':' + task.session : undefined;
  for (const task of tasks) {
    const key = sessionKey(task);
    const previous = key && nativeRoots.get(key);
    if (key && (!previous || !task.parentTaskId && previous.parentTaskId || (Boolean(task.parentTaskId) === Boolean(previous.parentTaskId) && task.createdAt < previous.createdAt)))
      nativeRoots.set(key, task);
  }
  for (const task of tasks) {
    let root = task;
    while (root.parentTaskId && byId.has(root.parentTaskId)) root = byId.get(root.parentTaskId)!;
    root = nativeRoots.get(sessionKey(task) || '') || root;
    const thread = roots.get(root.id) || [];
    thread.push(task);
    roots.set(root.id, thread);
  }
  return [...roots].map(([id, tasks]) => ({ id, tasks: tasks.sort((a, b) => a.createdAt - b.createdAt) }))
    .sort((a, b) => b.tasks.at(-1)!.createdAt - a.tasks.at(-1)!.createdAt);
}

export function workTaskList(snapshot: Pick<WorkSnapshot, 'items' | 'hiddenProjectSessionIds' | 'removedItemRunIds'> | undefined, threads: ReturnType<typeof workThreads>): WorkItem[] {
  const items = snapshot?.items || [];
  const hidden = new Set([...items.flatMap(item => item.runIds), ...(snapshot?.hiddenProjectSessionIds || []), ...(snapshot?.removedItemRunIds || [])]);
  const directTasks: WorkItem[] = [];
  for (const thread of threads) {
    if (!thread.id.startsWith('sub_') || thread.tasks.some(task => hidden.has(task.id))) continue;
    const root = thread.tasks.find(task => task.id === thread.id)!;
    // Portal reserves work-<launch UUID> for the Work API, including launches awaiting a receipt.
    if (!root.sceneId || /^work-[0-9a-f-]{36}$/i.test(root.session || '')) continue;
    const latest = thread.tasks.at(-1)!;
    const description = root.userMessage || root.brief || '';
    const stage = workSessionStages[latest.status];
    directTasks.push({ id: root.id, title: workTitleFromMessage(description) || '子智能体任务', description,
      stage, executionFact: stage === 'in_progress' ? 'running' : stage === 'blocked' ? 'blocked' : undefined, projectId: root.projectId || '', executor: 'internal', sourceSceneId: root.sceneId,
      createdAt: root.createdAt, updatedAt: latest.endedAt || latest.createdAt, runIds: [root.id],
      priority: 'none', labels: [], dueDate: '', parentId: '', notes: [], artifacts: [] });
  }
  return [...items, ...directTasks];
}

class WorkRequestError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

type QuickTaskDraft = {
  title: string;
  description: string;
  showDescription?: boolean;
  open?: boolean;
  busy?: 'saving' | 'checking';
  creationId?: string;
  retryConfirmed?: boolean;
  error?: string;
  scope?: { kind: 'projectId' | 'parentId' | 'goalId'; id: string };
  entryScope?: QuickTaskDraft['scope'];
  phaseId?: string;
  entryPhaseId?: string;
  properties?: Pick<Partial<WorkItemFields>, 'priority' | 'labels' | 'planDate' | 'dueDate'>;
  assignee?: WorkItem['assignee'];
};

type WorkPropertyValue = Exclude<WorkItem[WorkEditableField], undefined> | null;
type WorkPropertyDraft = { original: WorkPropertyValue; value: WorkPropertyValue; busy?: boolean; error?: string; conflict?: boolean };

export class WorkModel extends Store {
  constructor(readonly notify?: (message: string) => void) { super(); }

  endpoint = '';
  snapshot?: Omit<WorkSnapshot, 'projects'> & { projects?: WorkProject[] };
  executor = 'internal';
  newModel: WorkModelSelection | null = null;
  connectionNotice = '';
  details: SubagentTaskDetail[] = [];
  selectedId = '';
  resultTurnId = '';
  panel: 'sessions' | 'items' | 'results' | 'goals' | 'projects' | 'artifacts' | 'focus' = 'items';
  focusCheck = '';
  deliveryVersion = '';
  focusOrder: 'older' | 'newer' = 'older';
  focusScroll = 0;
  projectPage: 'overview' | 'tasks' = 'overview';
  private overview: { panel: WorkModel['panel']; projectId: string; taskView: TaskView; goalId?: string; projectPage?: WorkModel['projectPage']; savedViewId?: string } = { panel: 'items', projectId: '', taskView: 'all' };
  taskView: TaskView = 'all';
  private taskViews = { all: defaultWorkTaskView('all'), today: defaultWorkTaskView('today') };
  private scopedTaskViews: Record<string, WorkTaskView> = {};
  savedViews: SavedWorkView[] = [];
  savedViewId = '';
  get savedView() { return this.savedViews.find(view => view.id === this.savedViewId); }
  get savedViewDirty() { return !!this.savedView && JSON.stringify(savedWorkViewOptions(this.taskViewSettings)) !== JSON.stringify(this.savedView.options); }
  private taskViewSave?: ReturnType<typeof setTimeout>;
  get taskViewSettings(): WorkTaskView { return this.savedViewId ? this.taskSettingsFor(this.savedViewId) : this.taskViews[this.taskView]; }
  taskSettingsFor(scope?: string): WorkTaskView {
    return scope ? this.scopedTaskViews[scope] ??= structuredClone(this.savedViews.find(view => view.id === scope)?.options || defaultWorkTaskView('all'))
      : this.taskViewSettings;
  }
  get allTasksScrollTop() { return this.taskViewSettings.scrollTop; }
  set allTasksScrollTop(scrollTop: number) {
    this.rememberTaskScroll(scrollTop);
  }
  rememberTaskScroll(scrollTop: number, scope?: string) {
    this.taskSettingsFor(scope).scrollTop = scrollTop;
    clearTimeout(this.taskViewSave);
    this.taskViewSave = setTimeout(() => this.rememberTaskViews(), 120);
  }
  quickTaskReceipt?: WorkItem;
  private quickTaskDrafts = new Map<string, QuickTaskDraft>();
  private taskPropertyDrafts = new Map<string, WorkPropertyDraft>();
  goalId = '';
  itemId = '';
  itemEditor?: { id: string; fields: WorkItemFields; original?: WorkItemFields; expectedVersion?: number };
  filter = 'all';
  query = '';
  projectId = '';
  addingProject = false;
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
  readonly taskStageExpansion = new Map<WorkStage, boolean>();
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
  private requestRevision = 0;
  private selectionRevision = 0;
  get agents() {
    return this.snapshot?.agents?.map(agent => agent.id === 'internal' && agent.name === '内置 Subagent' ? { ...agent, name: '内置执行器' } : agent)
      || [{ id: 'internal', name: '内置执行器', available: !!this.snapshot?.subagentReady }];
  }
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
    if (this.selected?.tasks.at(-1)?.workBinding) return;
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
      const response = await fetch(`beings://desktop/api/work/agents/${id}/connect`, { method: 'POST', headers: { 'X-Being-Endpoint': this.endpoint } });
      if (!response.ok) throw new Error('连接安装失败，请查看 Network 响应。');
      this.connectionNotice = `连接插件已安装，请重启 ${this.agents.find(agent => agent.id === id)?.name || '执行器'}。`; await this.refresh();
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
  get item() {
    return this.snapshot?.items?.find(item => item.id === this.itemId) ||
      (!this.snapshot && this.quickTaskReceipt?.id === this.itemId ? this.quickTaskReceipt : undefined);
  }
  get quickTask() { return this.quickTaskDrafts.get(this.endpoint); }
  get selected() {
    const id = this.selectedId;
    return id ? this.threads.find(thread => thread.id === id || thread.tasks.some(task => task.id === id)) : undefined;
  }
  configure(endpoint: string) {
    if (this.endpoint === endpoint) return;
    if (this.taskViewSave) this.rememberTaskViews();
    this.endpoint = endpoint;
    this.submissionIssue = undefined;
    this.taskStageExpansion.clear();
    this.requestRevision++; this.selectionRevision++;
    this.pendingTask = undefined; this.syncError = '';
    this.detailCache.clear(); this.detailRequests.clear();
    this.importing = false; this.importLoading = false; this.importSaving = false; this.importError = ''; this.importCatalog = undefined;
    this.snapshot = undefined; this.details = []; this.selectedId = ''; this.drafts = {}; this.attachmentDrafts = {}; this.error = ''; this.sending = false;
    this.panel = 'items'; this.itemId = ''; this.goalId = ''; this.itemEditor = undefined;
    this.deliveryVersion = '';
    this.focusCheck = ''; this.focusOrder = 'older'; this.focusScroll = 0;
    this.taskViews = { all: defaultWorkTaskView('all'), today: defaultWorkTaskView('today') };
    this.scopedTaskViews = {}; this.savedViews = []; this.savedViewId = '';
    this.taskView = 'all';
    if (endpoint) {
      try {
        const saved = JSON.parse(localStorage.getItem('beings:plan-views:' + endpoint) || 'null');
        if (saved) {
          for (const view of ['all', 'today'] as const) Object.assign(this.taskViews[view], saved.views?.[view]);
          if (saved.scoped && typeof saved.scoped === 'object') this.scopedTaskViews = saved.scoped;
          if (Array.isArray(saved.savedViews)) this.savedViews = saved.savedViews;
          if (saved.active === 'today') this.taskView = 'today';
        }
      } catch { /* Keep defaults when local preferences are unavailable. */ }
    }
    this.overview = { panel: 'items', projectId: '', taskView: this.taskView };
    this.quickTaskReceipt = undefined;
    this.taskPropertyDrafts.clear();
    this.filter = 'all'; this.query = ''; this.projectId = ''; this.addingProject = false; this.loading = false; this.refreshingSession = false; this.detailLoading = false;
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
    if (!response.ok && resource === 'tasks' && body) {
      const message = `Work 请求失败（${response.status}）：${await workFailureReason(response)}`;
      if ([401, 402, 403, 404, 429].includes(response.status)) throw new WorkSubmissionRejected(message);
      throw new Error(message);
    }
    if (!response.ok) throw new Error(resource === 'projects' ? `项目目录添加失败（${response.status}），请确认目录存在并可访问。` : `Work 请求失败（${response.status}），请检查执行器连接或在 Network 查看详情。`);
    return response.json();
  }
  async openImports() {
    const endpoint = this.endpoint;
    this.importing = true; this.importLoading = true; this.importCatalog = undefined; this.importError = ''; this.changed();
    try {
      const catalog = await this.request<WorkImportCatalog>('', undefined, 'imports');
      if (endpoint === this.endpoint) this.importCatalog = catalog;
    } catch (error) { if (endpoint === this.endpoint) this.importError = (error as Error).message; }
    finally { if (endpoint === this.endpoint) { this.importLoading = false; this.changed(); } }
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
      await this.workRequest('imports', 'PATCH', { add: difference(selection, original), remove: difference(original, selection) });
      if (endpoint !== this.endpoint) return;
      this.importing = false;
      await this.refresh();
      if (this.projectId !== 'unassigned' && !this.projects.some(project => project.id === this.projectId)) this.projectId = '';
      if (!this.selected) this.select('');
    } catch (error) { if (endpoint === this.endpoint) this.importError = (error as Error).message; }
    finally { if (endpoint === this.endpoint) { this.importSaving = false; this.changed(); } }
  }
  selectProject(id: string) { this.projectId = id; this.savedViewId = ''; this.filter = 'all'; this.query = ''; this.select(''); }
  openAllTasks() { this.openTaskView('all'); }
  openTaskView(view: TaskView) {
    this.taskView = view;
    this.selectProject('');
    this.rememberTaskViews();
  }
  updateTaskView(patch: Partial<WorkTaskView>, scope?: string) {
    Object.assign(this.taskSettingsFor(scope), patch);
    this.rememberTaskViews();
    this.changed();
  }
  openSavedView(id: string) {
    if (!this.savedViews.some(view => view.id === id)) { this.error = '此视图不存在或不属于当前 Being。'; this.changed(); return; }
    this.selectProject('');
    this.taskView = 'all'; this.savedViewId = id;
    this.changed();
  }
  saveView(name?: string, copy = false) {
    const source = this.savedView;
    const title = name?.trim() || source?.name;
    if (!title) return;
    const next = { id: source && !copy ? source.id : 'view_' + crypto.randomUUID(), name: title, options: savedWorkViewOptions(this.taskViewSettings) };
    this.savedViews = source && !copy ? this.savedViews.map(view => view.id === next.id ? next : view) : [...this.savedViews, next];
    this.rememberTaskViews();
    if (next.id !== this.savedViewId) this.openSavedView(next.id);
    else this.changed();
  }
  renameView(name: string) {
    const view = this.savedView;
    const title = name.trim();
    if (!view || !title) return;
    this.savedViews = this.savedViews.map(row => row.id === view.id ? { ...row, name: title } : row);
    this.rememberTaskViews();
    this.changed();
  }
  restoreView() {
    const view = this.savedView;
    if (!view) return;
    this.scopedTaskViews[view.id] = structuredClone(view.options);
    this.rememberTaskViews(); this.changed();
  }
  deleteView() {
    const id = this.savedViewId;
    this.savedViews = this.savedViews.filter(view => view.id !== id);
    delete this.scopedTaskViews[id];
    this.openAllTasks();
  }
  private rememberTaskViews() {
    clearTimeout(this.taskViewSave);
    this.taskViewSave = undefined;
    try { localStorage.setItem('beings:plan-views:' + this.endpoint, JSON.stringify({
      active: this.taskView, views: this.taskViews, scoped: this.scopedTaskViews, savedViews: this.savedViews,
    })); }
    catch { /* Keep preferences in this session. */ }
  }
  private linkedRecords: Array<{
    from: { kind: 'projects' | 'goals'; id: string; page: WorkModel['projectPage'] };
    to: { kind: 'projects' | 'goals'; id: string };
  }> = [];
  followRecord(kind: 'projects' | 'goals', id: string, page: WorkModel['projectPage'] = 'overview') {
    const fromKind = this.panel;
    if (fromKind === 'projects' || fromKind === 'goals') {
      const fromId = fromKind === 'projects' ? this.projectId : this.goalId;
      if (fromId && (fromKind !== kind || fromId !== id))
        this.linkedRecords.push({ from: { kind: fromKind, id: fromId, page: this.projectPage }, to: { kind, id } });
    }
    if (kind === 'projects') this.openProjects(id, page, true);
    else this.openGoals(id, true);
  }
  openGoals(id = '', linked = false) {
    if (!linked) this.linkedRecords = [];
    this.projectId = ''; this.savedViewId = ''; this.filter = 'all'; this.query = '';
    this.goalId = id;
    this.openPanel('goals');
  }
  openProjects(id = '', page: WorkModel['projectPage'] = 'overview', linked = false) {
    if (!linked && (this.panel !== 'projects' || this.projectId !== id)) this.linkedRecords = [];
    this.select('');
    this.projectId = id; this.savedViewId = ''; this.projectPage = page; this.panel = 'projects';
    this.changed();
  }
  async saveRecord(kind: 'projects' | 'goals', id: string, fields: object, suffix = '') {
    const endpoint = this.endpoint;
    const saved = await this.workRequest<WorkProject | WorkGoal>(id ? `${kind}/${id}${suffix}` : kind,
      id && suffix !== '/execution-directory' ? 'PATCH' : 'POST', fields);
    if (endpoint !== this.endpoint) throw new Error('Being 连接已变化。');
    await this.refresh();
    return saved;
  }
  async saveGoal(id: string, fields: WorkGoalFields, expectedVersion?: number) {
    const endpoint = this.endpoint;
    const goal = await this.workRequest<WorkGoal>(id ? `goals/${id}` : 'goals', id ? 'PATCH' : 'POST', { ...fields, expectedVersion });
    if (endpoint !== this.endpoint) return;
    await this.refresh();
    if (endpoint === this.endpoint && this.panel === 'goals') this.openGoals(goal.id, this.goalId === goal.id);
  }
  async linkProject(projectId: string, goalId: string, expectedGoalId?: string) {
    const endpoint = this.endpoint;
    await this.workRequest(`projects/${projectId}`, 'PATCH', { goalId, expectedGoalId }, 'subagent');
    if (endpoint === this.endpoint) await this.refresh();
  }
  async addProject(api: DesktopAPI, goalId?: string) {
    if (this.addingProject || !this.endpoint) return;
    const endpoint = this.endpoint;
    this.addingProject = true; this.error = ''; this.changed();
    try {
      const wasCreating = this.creating;
      const directory = await api.choose('project');
      if (!directory || endpoint !== this.endpoint) return;
      const project = goalId ? await this.workRequest<WorkProject>('projects', 'POST', { directory, goalId }, 'subagent')
        : await this.request<WorkProject>('', { directory }, 'projects');
      if (endpoint !== this.endpoint) return;
      await this.refresh();
      if (endpoint === this.endpoint && !goalId) {
        if (wasCreating) this.selectDraftProject(project.id);
        else this.selectProject(project.id);
      }
    } catch (error) { if (endpoint === this.endpoint) throw error; }
    finally { if (endpoint === this.endpoint) { this.addingProject = false; this.changed(); } }
  }
  async refresh({ session = false } = {}) {
    if (!this.endpoint || (session && this.refreshingSession)) return;
    const endpoint = this.endpoint;
    const revision = ++this.requestRevision;
    if (session) { this.refreshingSession = true; this.error = ''; this.syncError = ''; }
    this.loading = !this.snapshot; this.changed();
    try {
      const snapshot = await this.request<WorkSnapshot>('', undefined, 'tasks', undefined, { fresh: session });
      if (revision !== this.requestRevision || snapshot.endpoint !== this.endpoint) return;
      const previous = this.selected;
      this.snapshot = snapshot; this.syncError = '';
      if (snapshot.tasks.some(task => task.id === this.pendingTask?.id)) this.pendingTask = undefined;
      const current = this.selected;
      if (current && this.panel === 'sessions') {
        const owner = !current.tasks.some(task => task.workBinding) && snapshot.items?.find(item => item.runIds.includes(current.id));
        if (owner) { this.itemId = owner.id; this.panel = 'items'; }
      }
      if (current?.id !== previous?.id) this.details = [];
      const latest = current?.tasks.at(-1), prior = previous?.tasks.at(-1);
      if (latest && (session || (!this.pendingTask && (!this.details.length || latest.id !== prior?.id || latest.status !== prior.status ||
        latest.createdAt !== prior.createdAt || latest.turns !== prior.turns || workActive(latest) || latest.status === 'unknown')))) await this.loadDetails(session);
    } catch (error) {
      if (revision !== this.requestRevision) return;
      if (session) throw error;
      this.syncError = (error as Error).message;
    } finally {
      if (revision === this.requestRevision) this.loading = false;
      if (session && endpoint === this.endpoint) this.refreshingSession = false;
      if (revision === this.requestRevision || (session && endpoint === this.endpoint)) this.changed();
    }
  }
  select(id: string, resultTurnId = '') {
    if (id.startsWith('view_')) { this.openSavedView(id); return; }
    if (id.startsWith('goal_')) { this.openGoals(id); return; }
    this.deliveryVersion = '';
    this.focusCheck = '';
    if (id && !this.itemId && !this.selectedId && !this.creating)
      this.overview = { panel: this.panel, projectId: this.projectId, taskView: this.taskView, goalId: this.goalId, projectPage: this.projectPage, savedViewId: this.savedViewId };
    const isItemId = id.startsWith('work_');
    const thread = id && !isItemId ? this.threads.find(row => row.id === id || row.tasks.some(task => task.id === id)) : undefined;
    const exactRun = thread?.tasks.find(task => task.id === id);
    this.itemId = isItemId ? id : thread && !thread.tasks.some(task => task.workBinding)
      ? this.snapshot?.items?.find(item => item.runIds.includes(thread.id))?.id || '' : '';
    this.panel = !id || this.itemId ? 'items' : 'sessions';
    this.itemEditor = undefined;
    this.importing = false; this.creating = false; this.selectedId = isItemId ? '' : id;
    this.resultTurnId = resultTurnId || (exactRun && (exactRun.id !== thread?.id || exactRun.workBinding) ? exactRun.id : '');
    if (thread && !this.itemId) this.projectId = thread.tasks[0].projectId || 'unassigned';
    this.details = this.selected?.tasks.flatMap(task => this.detailCache.get(task.id)?.detail || []) || [];
    this.detailLoading = !!this.selected && this.details.length < this.selected.tasks.length;
    this.error = ''; this.changed(); void this.loadDetails();
  }
  openPanel(panel: WorkModel['panel']) {
    this.select('');
    this.panel = panel;
    this.changed();
  }
  openDelivery(taskId: string, versionId: string) {
    this.select(taskId);
    this.deliveryVersion = versionId;
    this.changed();
  }
  openFocusCheck(taskId: string, checkId: string) {
    this.select(taskId);
    this.focusCheck = checkId;
    this.changed();
  }
  async watchTask(task: WorkItem, enabled: boolean) {
    await this.workRequest('focus', 'POST', { action: 'watch', taskId: task.id, enabled });
    await this.refresh();
  }
  back() {
    if (this.importing) { this.importing = false; this.changed(); return; }
    if (this.panel === 'goals' || this.panel === 'projects') {
      const id = this.panel === 'goals' ? this.goalId : this.projectId;
      const link = this.linkedRecords.at(-1);
      if (link?.to.kind === this.panel && link.to.id === id) {
        this.linkedRecords.pop();
        if (link.from.kind === 'goals') this.openGoals(link.from.id, true);
        else this.openProjects(link.from.id, link.from.page, true);
      } else if (this.panel === 'goals') this.openGoals();
      else this.openProjects();
      return;
    }
    if (this.selectedId && this.itemId) { this.select(this.itemId); return; }
    this.projectId = this.overview.projectId;
    this.taskView = this.overview.taskView;
    if (this.overview.goalId !== undefined) this.goalId = this.overview.goalId;
    this.projectPage = this.overview.projectPage || 'overview';
    this.savedViewId = this.overview.savedViewId || '';
    this.openPanel(this.overview.panel);
  }
  async workRequest<T>(path: string, method = 'GET', body?: object, resource: 'work' | 'subagent' = 'work', sceneId?: string): Promise<T> {
    const response = await fetch(`beings://desktop/api/${resource}/${path}`, {
      method, headers: { 'X-Being-Endpoint': this.endpoint, ...(sceneId ? { 'X-Work-Scene': sceneId } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body && JSON.stringify(body),
    });
    const value = response.headers.get('Content-Type')?.includes('application/json') ? await response.json() : { error: await response.text() };
    if (!response.ok) {
      if (response.status === 404 && value.error === 'Not found') throw new Error('Work 接口未找到（404），请重启客户端后重试。');
      throw new WorkRequestError(value.error || `Work 请求失败（${response.status}）`, response.status);
    }
    return value;
  }
  async saveItem(id: string, fields: Partial<WorkItemFields> & { goalId?: string }, expectedVersion?: number, creationId?: string) {
    const endpoint = this.endpoint;
    const item = await this.workRequest<WorkItem>(id ? 'items/' + id : 'items', id ? 'PATCH' : 'POST', { ...fields, expectedVersion, creationId });
    if (!creationId && endpoint === this.endpoint) {
      if (!id) this.quickTaskReceipt = item;
      this.itemEditor = undefined;
      await this.refresh();
    }
    return item;
  }
  taskProperty(item: WorkItem, field: WorkEditableField) {
    return this.taskPropertyDrafts.get(item.id + ':' + field);
  }
  editTaskProperty(item: WorkItem, field: WorkEditableField, value?: WorkPropertyValue) {
    const key = item.id + ':' + field;
    const draft = this.taskPropertyDrafts.get(key);
    if (draft?.busy || (draft && value === undefined)) return;
    const original = draft ? draft.original : item[field] ?? (field === 'planDate' ? '' : field === 'acceptanceCriteria' ? [] : null);
    this.taskPropertyDrafts.set(key, { ...draft, original, value: value === undefined ? original : value });
    this.changed();
  }
  cancelTaskProperty(item: WorkItem, field: WorkEditableField) {
    if (this.taskProperty(item, field)?.busy) return;
    this.taskPropertyDrafts.delete(item.id + ':' + field);
    this.changed();
  }
  async saveTaskProperty(item: WorkItem, field: WorkEditableField, useLatest = false) {
    const key = item.id + ':' + field;
    const draft = this.taskPropertyDrafts.get(key);
    if (!draft || draft.busy) return false;
    const endpoint = this.endpoint;
    const original = useLatest ? item[field] ?? (field === 'planDate' ? '' : field === 'acceptanceCriteria' ? [] : null) : draft.original;
    if (JSON.stringify(draft.value) === JSON.stringify(original)) {
      this.cancelTaskProperty(item, field);
      return true;
    }
    const isCurrent = () => endpoint === this.endpoint && this.taskPropertyDrafts.get(key) === draft;
    draft.busy = true; draft.error = ''; this.changed();
    try {
      const path = `items/${item.id}${field === 'assignee' ? '/assignee' : ''}`;
      await this.workRequest<WorkItem>(path, 'PATCH', { [field]: draft.value, expectedFields: { [field]: original } });
      if (!isCurrent()) return false;
      this.taskPropertyDrafts.delete(key);
      await this.refresh();
      return true;
    } catch (error) {
      if (!isCurrent()) return false;
      draft.error = (error as Error).message;
      draft.conflict = error instanceof WorkRequestError && error.status === 409;
      if (draft.conflict) await this.refresh();
      return false;
    } finally {
      draft.busy = false;
      if (endpoint === this.endpoint) this.changed();
    }
  }
  async manageTask(item: WorkItem, action: string, fields?: object) {
    const endpoint = this.endpoint;
    const saved = await this.workRequest<WorkItem>(`items/${item.id}/management`, 'PATCH', {
      action, expectedLifecycle: workLifecycle(item), ...fields,
    });
    if (endpoint === this.endpoint) await this.refresh();
    return saved;
  }
  async saveTaskSettings(fields: object) {
    const endpoint = this.endpoint;
    const settings = await this.workRequest<WorkTaskSettings>('items/settings', 'PATCH', fields);
    if (endpoint === this.endpoint) await this.refresh();
    return settings;
  }
  openQuickTask(scope?: QuickTaskDraft['scope'], phaseId?: string) {
    let draft = this.quickTask;
    if (!draft) {
      draft = { title: '', description: '' };
      try {
        const saved = JSON.parse(localStorage.getItem('beings:plan-task-draft:' + this.endpoint) || 'null');
        if (typeof saved?.title === 'string' && typeof saved.description === 'string') {
          draft = {
            title: saved.title, description: saved.description, showDescription: saved.showDescription === true,
            ...(typeof saved.phaseId === 'string' && { phaseId: saved.phaseId }),
            ...(['projectId', 'parentId', 'goalId'].includes(saved.scope?.kind) && typeof saved.scope.id === 'string' && { scope: saved.scope }),
            entryScope: saved.entryScope, entryPhaseId: saved.entryPhaseId,
            properties: saved.properties, assignee: saved.assignee,
            ...(typeof saved.creationId === 'string' && /^[a-f0-9-]{36}$/.test(saved.creationId) && {
              creationId: saved.creationId, error: '保存结果待确认。请查证原任务，避免重复创建。',
            }),
          };
        }
      } catch { /* The draft can still be kept in this session. */ }
    }
    if (!draft.creationId && !draft.open) {
      if (scope?.kind !== draft.entryScope?.kind || scope?.id !== draft.entryScope?.id) draft.scope = scope;
      if (phaseId !== draft.entryPhaseId) draft.phaseId = phaseId;
      draft.entryScope = scope;
      draft.entryPhaseId = phaseId;
    }
    draft.open = true;
    this.quickTaskDrafts.set(this.endpoint, draft);
    this.changed();
  }
  private rememberQuickTask(endpoint: string, draft?: QuickTaskDraft) {
    try {
      const key = 'beings:plan-task-draft:' + endpoint;
      if (!draft?.title && !draft?.description) localStorage.removeItem(key);
      else {
        const { title, description, showDescription, creationId, scope, entryScope, phaseId, entryPhaseId, properties, assignee } = draft;
        localStorage.setItem(key, JSON.stringify({ title, description, showDescription, creationId, scope, entryScope, phaseId, entryPhaseId, properties, assignee }));
      }
    } catch { /* The draft can still be kept in this session. */ }
  }
  updateQuickTask(changes: Pick<Partial<QuickTaskDraft>, 'title' | 'description' | 'showDescription' | 'scope' | 'phaseId' | 'properties' | 'assignee'>) {
    const draft = this.quickTask;
    if (!draft) return;
    Object.assign(draft, changes);
    this.rememberQuickTask(this.endpoint, draft);
    this.changed();
  }
  closeQuickTask() {
    if (!this.quickTask || this.quickTask.busy) return;
    this.quickTask.open = false;
    this.changed();
  }
  async submitQuickTask() {
    const draft = this.quickTask;
    if (!draft || draft.busy || !draft.title.trim() || draft.title.length > 200) return;
    const endpoint = this.endpoint;
    const checking = Boolean(draft.creationId && !draft.retryConfirmed);
    const creationId = draft.creationId ??= crypto.randomUUID();
    const itemId = 'work_' + creationId;
    draft.busy = checking ? 'checking' : 'saving';
    draft.retryConfirmed = false;
    draft.error = '';
    this.rememberQuickTask(endpoint, draft);
    this.changed();
    try {
      let item = checking ? await this.workRequest<WorkItem>('items/' + itemId)
        : await this.saveItem('', { title: draft.title, description: draft.description, ...draft.properties,
          ...(draft.scope?.id && { [draft.scope.kind]: draft.scope.id }), ...(draft.phaseId !== undefined && { phaseId: draft.phaseId }) }, undefined, creationId);
      if (item.id !== itemId) throw new Error('未收到原任务的保存回执。');
      if (draft.assignee && !item.assignee && endpoint === this.endpoint) {
        try {
          item = await this.workRequest<WorkItem>('items/' + itemId + '/assignee', 'PATCH', {
            assignee: draft.assignee, expectedFields: { assignee: null },
          });
        } catch {
          if (endpoint === this.endpoint) this.notify?.('任务已创建，负责人未能确认。请在任务详情中核对。');
        }
      }
      this.quickTaskDrafts.delete(endpoint);
      this.rememberQuickTask(endpoint);
      if (endpoint !== this.endpoint) return;
      this.quickTaskReceipt = item;
      if (this.snapshot && !this.snapshot.items?.some(row => row.id === item.id))
        this.snapshot = { ...this.snapshot, items: [...(this.snapshot.items || []), item] };
      void this.refresh();
    } catch (error) {
      if (checking && error instanceof WorkRequestError && error.status === 404) {
        draft.retryConfirmed = true;
        draft.error = '尚未找到原任务。可以用同一提交标识重试。';
      } else if (!checking && error instanceof WorkRequestError && error.status >= 400 && error.status < 500 && ![408, 409].includes(error.status)) {
        draft.creationId = undefined;
        draft.error = error.message;
      } else {
        draft.error = '保存结果待确认。请查证原任务，避免重复创建。';
      }
      this.rememberQuickTask(endpoint, draft);
    } finally {
      draft.busy = undefined;
      if (endpoint === this.endpoint) this.changed();
    }
  }
  async deleteItem(id: string) {
    const endpoint = this.endpoint;
    await this.workRequest(`items/${id}`, 'DELETE');
    if (endpoint !== this.endpoint) return;
    if (this.itemId === id) this.openPanel('items');
    await this.refresh();
  }
  async moveItems(ids: string[], stage: WorkStage) {
    const endpoint = this.endpoint;
    await this.workRequest('items/batch', 'POST', { ids, stage });
    if (endpoint === this.endpoint) await this.refresh();
  }
  startNew(projectId = this.project?.id) {
    this.overview = { panel: this.panel, projectId: this.projectId, taskView: this.taskView };
    this.openPanel('sessions');
    this.creating = true;
    const projects = this.draftProjects;
    this.selectDraftProject(projects.find(project => project.id === projectId)?.id || projects.find(project => project.id === this.newProjectId)?.id || projects[0]?.id || '');
  }
  selectDraftProject(projectId: string) {
    this.newProjectId = projectId;
    this.changed();
  }
  async createTask(sceneId: string) {
    const project = this.draftProject;
    const draft = this.newDraft;
    const message = draft.trim();
    const files = this.draftAttachments;
    const attachmentKey = this.attachmentKey;
    if (this.sending || !this.ready || !project?.directory || (!message && !files.length) || !sceneId) return;
    if (files.length && !this.attachmentMode) throw new Error('此会话暂时无法发送附件。');
    const executor = this.executor;
    const endpoint = this.endpoint;
    this.sending = true; this.error = ''; this.changed();
    try {
      const external = workExecutors(endpoint, sceneId)[this.executor];
      const receipt = external ? { task_id: `agent_${this.executor}_${await external.start(project.directory, draft.trim(), this.newModel ?? undefined, files)}` } : await this.request<{ task_id: string }>('', {
        brief: draft.trim() || '请查看附图。', workdir: project.directory, scene_id: sceneId,
        ...(this.executor !== 'internal' ? { executor: this.executor } : {}),
        ...(files.length ? { attachments: await workPromptImages(files) } : {}),
      });
      if (endpoint !== this.endpoint) return;
      if (external) this.pendingTask = { id: receipt.task_id, nativeId: receipt.task_id.slice(`agent_${this.executor}_`.length), executor: this.executor, projectId: project.id, workdir: project.directory, sceneId, brief: draft.trim() || files[0]?.name, userMessage: draft.trim(), status: 'queued', createdAt: Date.now() };
      if (this.newDraft === draft) this.newDraft = '';
      if (this.attachmentDrafts[attachmentKey] === files) delete this.attachmentDrafts[attachmentKey];
      this.newModel = null;
      this.creating = false; this.projectId = project.id; this.filter = 'all'; this.query = ''; this.selectedId = receipt.task_id;
      await this.refresh();
    } catch (error) {
      if (endpoint === this.endpoint) {
        this.submissionIssue = { id: crypto.randomUUID(), executor, title: draft.trim().split('\n')[0] || project.name, reason: (error as Error).message,
          retry: error instanceof WorkSubmissionRejected ? async () => {
            if (!this.creating || this.draftProject?.id !== project.id || this.executor !== executor || this.newDraft !== draft || !this.ready)
              throw new Error('任务草稿或执行器状态已变化，请返回 Work 检查。');
            await this.createTask(sceneId);
          } : undefined };
        throw error;
      }
    }
    finally {
      if (endpoint === this.endpoint) { this.sending = false; this.changed(); }
    }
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
        if (!fresh && cached?.signature === signature && !workActive(task) && task.status !== 'unknown') return cached.detail;
        const requestKey = `${task.id}:${signature}:${fresh}`;
        let request = this.detailRequests.get(requestKey);
        if (!request) {
          request = this.request<SubagentTaskDetail>(`/${task.id}`, undefined, 'tasks', undefined, { fresh });
          this.detailRequests.set(requestKey, request);
          void request.finally(() => { if (this.detailRequests.get(requestKey) === request) this.detailRequests.delete(requestKey); }).catch(() => {});
        }
        let detail = await request;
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
      if (revision === this.selectionRevision && (details.length !== this.details.length || details.some((detail, index) => detail !== this.details[index]))) this.details = details;
    } catch (error) {
      if (revision !== this.selectionRevision) return;
      if (fresh) throw error;
      this.error = (error as Error).message;
    }
    finally { if (revision === this.selectionRevision) { this.detailLoading = false; this.changed(); } }
  }
  async send(cancel = false, sceneId?: string) {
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
    const message = draft || (files.length && !task.executor ? '请查看附图。' : '');
    const endpoint = this.endpoint;
    this.sending = true; this.error = ''; this.changed();
    try {
      const external = task.executor && workExecutors(endpoint, task.sceneId || sceneId)[task.executor];
      if (task.workBinding && !files.length) {
        const id = task.workBinding.stepId;
        const receipt = await this.workRequest<WorkDelegation>('delegations/' + id, 'POST', {
          action: cancel ? 'stop' : steering ? 'steer' : 'continue', runId: task.id, message,
        });
        const event = receipt.control?.events.at(-1);
        if (steering && event?.state !== 'submitted') throw new Error('补充要求尚未确认送达，草稿已保留。');
        if (cancel && event?.state !== 'confirmed') this.connectionNotice = '停机请求已登记，正在核对实际状态。';
        if (!steering && !cancel && receipt.status === 'unconfirmed') throw new Error('下一轮启动待确认，草稿已保留，请先核对原请求。');
      } else if (steering && external && files.length) {
        const turnId = this.conversation.at(-1)?.task.id.split(':')[1];
        await external.steer(task.nativeId!, message, files, turnId);
      } else if (steering) await this.request(`/${task.id}/steer`, {
        message, ...(files.length ? { attachments: await workPromptImages(files) } : {}),
      });
      else if (external) {
        if (cancel) await external.cancel(task.nativeId!, this.conversation.at(-1)?.task.id.split(':')[1]);
        else await external.send(task.nativeId!, message, { planVersion: version, files });
      } else await this.request(`/${task.id}/${cancel ? 'cancel' : 'messages'}`, cancel ? {} : {
        message, ...(files.length ? { attachments: await workPromptImages(files) } : {}),
      }, 'tasks', undefined, { planVersion: version });
      if (endpoint !== this.endpoint) return;
      if (!cancel && this.drafts[selected.id] === submittedDraft) this.drafts[selected.id] = '';
      if (!cancel && this.attachmentDrafts[selected.id] === files) delete this.attachmentDrafts[selected.id];
      await this.refresh();
    } catch (error) {
      if (endpoint === this.endpoint) {
        this.submissionIssue = { id: crypto.randomUUID(), executor: task.executor || 'internal', title: this.item?.title || task.brief || '执行会话', taskId: task.id, reason: (error as Error).message,
          retry: !cancel && error instanceof WorkSubmissionRejected ? async () => {
            if (this.selected?.tasks.at(-1)?.id !== task.id || this.drafts[selected.id] !== submittedDraft)
              throw new Error('会话或草稿已变化，请返回 Work 检查。');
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
      if (task.workBinding) {
        const id = 'delegations/' + task.workBinding.stepId;
        const saved = await this.workRequest<WorkDelegation>(id);
        await this.workRequest(id, 'POST', { action: 'retry', attemptId: saved.attempt?.id });
      } else await this.request(`/${task.id}/retry`, {}, 'tasks', sceneId || undefined);
      if (endpoint === this.endpoint) await this.refresh();
    } catch (error) {
      if (endpoint === this.endpoint) {
        this.submissionIssue = { id: crypto.randomUUID(), retry: error instanceof WorkSubmissionRejected ? () => this.retry(task, sceneId) : undefined, executor: task.executor || 'internal', title: this.item?.title || task.brief || '执行会话', taskId: task.id, reason: (error as Error).message };
        throw error;
      }
    }
    finally { if (endpoint === this.endpoint) { this.sending = false; this.changed(); } }
  }
  watch(api: DesktopAPI) {
    const unsubscribe = api.onSceneTasks(snapshot => { if (snapshot.endpoint === this.endpoint && !this.refreshingSession) void this.refresh(); });
    let pending: ReturnType<typeof setTimeout> | undefined;
    const unwatch = api.onWorkChanged?.(endpoint => {
      if (endpoint !== this.endpoint || pending) return;
      pending = setTimeout(() => {
        pending = undefined;
        if (!this.refreshingSession) void this.refresh();
      }, 40);
    });
    let disposed = false;
    const poll = async () => {
      if (disposed) return;
      if (document.visibilityState === 'visible' && !this.loading && !this.refreshingSession) await this.refresh();
      if (!disposed) timer = setTimeout(poll, 2500);
    };
    let timer = setTimeout(poll, 2500);
    return () => { disposed = true; clearTimeout(timer); clearTimeout(pending); unwatch?.(); unsubscribe(); };
  }
}
