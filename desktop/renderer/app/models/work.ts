import { workExecutors, workPromptImages } from '../../../shared/work-executors';
import type { DesktopAPI, SceneTask, WorkSnapshot, WorkProject, WorkImportCatalog, WorkImportSelection, SubagentTaskDetail } from '../../../shared/types';
import { Store } from '../../shared/models/store';
import { workReviewExecution, WorkSubmissionRejected, workTitleFromMessage, workFailureReason, legacyWorkPlanPrompt, workContinuationContext, workDeliveryInstruction, workPlanVersionHeader, workPlanVersionToken, type WorkGoal, type WorkGoalFields, type WorkItem, type WorkItemFields, type WorkModelSelection, type WorkStage } from '../../../shared/work';
import { checkWorkFiles } from '../../../shared/work-attachments';

export const workStatus: Record<SceneTask['status'], string> = { queued: '排队中', running: '执行中', done: '已完成', failed: '执行失败', cancelled: '已取消', interrupted: '已中断', unknown: '同步中', budget_exhausted: '已达限额', timeout: '已超时' };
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
  for (const task of tasks) {
    let root = task;
    while (root.parentTaskId && byId.has(root.parentTaskId)) root = byId.get(root.parentTaskId)!;
    const thread = roots.get(root.id) || [];
    thread.push(task);
    roots.set(root.id, thread);
  }
  return [...roots].map(([id, tasks]) => ({ id, tasks: tasks.sort((a, b) => a.createdAt - b.createdAt) }))
    .sort((a, b) => b.tasks.at(-1)!.createdAt - a.tasks.at(-1)!.createdAt);
}

export function workTaskList(snapshot: Pick<WorkSnapshot, 'items' | 'hiddenProjectSessionIds' | 'removedItemRunIds'> | undefined, threads: ReturnType<typeof workThreads>, includeNativeSessions = false): WorkItem[] {
  const items = snapshot?.items || [];
  const hidden = new Set([...items.flatMap(item => item.runIds), ...(snapshot?.hiddenProjectSessionIds || []), ...(snapshot?.removedItemRunIds || [])]);
  const directTasks: WorkItem[] = [];
  for (const thread of threads) {
    const native = includeNativeSessions && thread.id.startsWith('agent_');
    if ((!native && !thread.id.startsWith('sub_')) || thread.tasks.some(task => hidden.has(task.id))) continue;
    const root = thread.tasks.find(task => task.id === thread.id)!;
    // Portal reserves work-<launch UUID> for the Work API, including launches awaiting a receipt.
    if (!native && (!root.sceneId || /^work-[0-9a-f-]{36}$/i.test(root.session || ''))) continue;
    const latest = thread.tasks.at(-1)!;
    const description = root.userMessage || root.brief || '';
    directTasks.push({ id: root.id, title: workTitleFromMessage(description) || (native ? '未命名会话' : '子智能体任务'), description,
      stage: workSessionStages[latest.status], projectId: root.projectId || '', executor: root.executor || 'internal', sourceSceneId: root.sceneId,
      createdAt: root.createdAt, updatedAt: latest.endedAt || latest.createdAt, runIds: [root.id],
      priority: 'none', labels: [], dueDate: '', parentId: '', notes: [], artifacts: [] });
  }
  return [...items, ...directTasks];
}

export type WorkTaskLayout = 'list' | 'board' | 'graph';

export interface WorkSavedView {
  name: string;
  query: string;
  projectId: string;
  stage: WorkStage | '';
  priority: WorkItemFields['priority'] | '';
  layout: WorkTaskLayout;
}

export class WorkModel extends Store {
  private taskLayouts = new Map<string, WorkTaskLayout>();
  get taskLayout() { return this.taskLayouts.get(this.panel === 'goals' ? this.goalId : this.projectId) || 'list'; }
  setTaskLayout(layout: WorkTaskLayout) {
    this.taskLayouts.set(this.panel === 'goals' ? this.goalId : this.projectId, layout);
    this.changed();
  }

  endpoint = '';
  snapshot?: Omit<WorkSnapshot, 'projects'> & { projects?: WorkProject[] };
  executor = 'internal';
  newModel: WorkModelSelection | null = null;
  connectionNotice = '';
  details: SubagentTaskDetail[] = [];
  selectedId = '';
  resultTurnId = '';
  panel: 'sessions' | 'items' | 'results' | 'goals' | 'artifacts' | 'attention' = 'goals';
  attentionStage: 'all' | 'questions' | 'review' | 'blocked' | 'deferred' = 'all';
  attentionReturnItem = '';
  private overview: { panel: WorkModel['panel']; projectId: string } = { panel: 'goals', projectId: '' };
  goalId = '';
  itemId = '';
  itemEditor?: { id: string; fields: WorkItemFields; original?: WorkItemFields; expectedVersion?: number; draftKey?: string };
  private manualTaskDrafts = new Map<string, WorkItemFields>();
  savedViews: WorkSavedView[] = [];
  taskStage: WorkSavedView['stage'] = '';
  taskPriority: WorkSavedView['priority'] = '';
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
  readonly collapsedTaskProjects = new Set<string>();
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
  get item() { return this.snapshot?.items?.find(item => item.id === this.itemId); }
  get selected() {
    const id = this.selectedId;
    return id ? this.threads.find(thread => thread.id === id || thread.tasks.some(task => task.id === id)) : undefined;
  }
  configure(endpoint: string) {
    if (this.endpoint === endpoint) return;
    this.endpoint = endpoint;
    this.submissionIssue = undefined;
    this.collapsedTaskProjects.clear();
    this.taskStageExpansion.clear();
    this.taskLayouts.clear();
    this.manualTaskDrafts.clear();
    this.savedViews = [];
    try {
      this.manualTaskDrafts = new Map(JSON.parse(globalThis.localStorage?.getItem('beings:work-drafts:' + endpoint) || '[]'));
      const views = JSON.parse(globalThis.localStorage?.getItem('beings:work-views:' + endpoint) || '[]');
      if (Array.isArray(views)) this.savedViews = views;
    } catch { /* Local preferences may be unavailable during startup. */ }
    this.taskStage = ''; this.taskPriority = '';
    this.attentionStage = 'all';
    this.attentionReturnItem = '';
    this.requestRevision++; this.selectionRevision++;
    this.pendingTask = undefined; this.syncError = '';
    this.detailCache.clear(); this.detailRequests.clear();
    this.importing = false; this.importLoading = false; this.importSaving = false; this.importError = ''; this.importCatalog = undefined;
    this.snapshot = undefined; this.details = []; this.selectedId = ''; this.drafts = {}; this.attachmentDrafts = {}; this.error = ''; this.sending = false;
    this.panel = 'goals'; this.itemId = ''; this.goalId = ''; this.itemEditor = undefined;
    this.overview = { panel: 'goals', projectId: '' };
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
      const message = `事项请求失败（${response.status}）：${await workFailureReason(response)}`;
      if ([401, 402, 403, 404, 429].includes(response.status)) throw new WorkSubmissionRejected(message);
      throw new Error(message);
    }
    if (!response.ok) throw new Error(resource === 'projects' ? `项目目录添加失败（${response.status}），请确认目录存在并可访问。` : `事项请求失败（${response.status}），请检查执行器连接或在 Network 查看详情。`);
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
  selectProject(id: string) { this.taskStage = ''; this.taskPriority = ''; this.projectId = id; this.filter = 'all'; this.query = ''; this.select(''); }
  openGoals(id = '') {
    this.projectId = ''; this.filter = 'all'; this.query = '';
    this.goalId = id;
    this.openPanel('goals');
  }
  async saveGoal(id: string, fields: WorkGoalFields, expectedVersion?: number) {
    const endpoint = this.endpoint;
    const goal = await this.workRequest<WorkGoal>(id ? `goals/${id}` : 'goals', id ? 'PATCH' : 'POST', { ...fields, expectedVersion });
    if (endpoint !== this.endpoint) return;
    await this.refresh();
    if (endpoint === this.endpoint && this.panel === 'goals') this.openGoals(goal.id);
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
  async refresh({ session = false, afterImport = false } = {}) {
    if (!this.endpoint || (session && this.refreshingSession) || (this.importSaving && !afterImport)) return;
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
        const owner = snapshot.items?.find(item => item.runIds.includes(current.id));
        if (owner) { this.itemId = owner.id; this.panel = 'items'; }
      }
      if (current?.id !== previous?.id) this.details = [];
      const latest = current?.tasks.at(-1), prior = previous?.tasks.at(-1);
      if (latest && (session || (!this.pendingTask && (!this.details.length || latest.id !== prior?.id || latest.status !== prior.status ||
        latest.createdAt !== prior.createdAt || latest.turns !== prior.turns || workActive(latest) || latest.status === 'unknown')))) await this.loadDetails(session);
    } catch (error) {
      if (revision !== this.requestRevision) return;
      if (session || afterImport) throw error;
      this.syncError = (error as Error).message;
    } finally {
      if (revision === this.requestRevision) this.loading = false;
      if (session && endpoint === this.endpoint) this.refreshingSession = false;
      if (revision === this.requestRevision || (session && endpoint === this.endpoint)) this.changed();
    }
  }
  select(id: string, resultTurnId = '') {
    if (id.startsWith('goal_')) { this.openGoals(id); return; }
    if (id && !this.itemId && !this.selectedId && !this.creating)
      this.overview = { panel: this.panel, projectId: this.projectId };
    const isItemId = id.startsWith('work_');
    const thread = id && !isItemId ? this.threads.find(row => row.id === id || row.tasks.some(task => task.id === id)) : undefined;
    this.itemId = isItemId ? id : thread ? this.snapshot?.items?.find(item => item.runIds.includes(thread.id))?.id || '' : '';
    this.panel = !id || this.itemId ? 'items' : 'sessions';
    this.itemEditor = undefined;
    this.importing = false; this.creating = false; this.selectedId = isItemId ? '' : id;
    this.resultTurnId = resultTurnId;
    if (thread && !this.itemId) this.projectId = thread.tasks[0].projectId || 'unassigned';
    this.details = this.selected?.tasks.flatMap(task => this.detailCache.get(task.id)?.detail || []) || [];
    this.detailLoading = !!this.selected && this.details.length < this.selected.tasks.length;
    this.error = ''; this.changed(); void this.loadDetails();
  }
  openPanel(panel: WorkModel['panel'], returnItem = '') {
    if (panel === 'attention') {
      this.projectId = ''; this.goalId = '';
      this.attentionReturnItem = returnItem;
    }
    this.select('');
    this.panel = panel;
    this.changed();
  }
  back() {
    if (this.importing) { this.importing = false; this.changed(); return; }
    if (this.panel === 'goals') { this.openGoals(); return; }
    if (this.selectedId && this.itemId) { this.select(this.itemId); return; }
    this.projectId = this.overview.projectId;
    this.openPanel(this.overview.panel, this.itemId);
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
  async saveItem(id: string, fields: Partial<WorkItemFields>, expectedVersion?: number) {
    const endpoint = this.endpoint;
    const draftKey = this.itemEditor?.draftKey;
    const item = await this.workRequest<WorkItem>(id ? 'items/' + id : 'items', id ? 'PATCH' : 'POST', { ...fields, expectedVersion });
    if (endpoint === this.endpoint) {
      if (draftKey) this.storeItemDraft(draftKey);
      this.itemEditor = undefined;
      await this.refresh();
    }
    return item;
  }
  async deleteEntry(kind: 'project' | 'goal' | 'item', id: string, removeRelated: boolean) {
    const endpoint = this.endpoint;
    const resource = kind === 'project' ? 'projects' : kind === 'goal' ? 'goals' : 'items';
    const query = removeRelated ? (kind === 'goal' ? '?deleteProjects=true' : kind === 'project' ? '?deleteTasks=true' : '') : '';
    await this.workRequest(`${resource}/${id}${query}`, 'DELETE', undefined, kind === 'project' ? 'subagent' : 'work');
    if (endpoint !== this.endpoint) return;
    if (kind === 'goal' && this.goalId === id && this.panel === 'goals') this.openGoals();
    if (kind === 'project') {
      if (this.overview.projectId === id) this.overview.projectId = '';
      if (this.projectId === id || (removeRelated && this.item?.projectId === id)) this.selectProject('');
    }
    if (kind === 'item' && this.itemId === id) this.openPanel('items');
    await this.refresh();
  }
  createItem(defaults: Partial<WorkItemFields> = {}) {
    if (this.panel !== 'items') this.openPanel('items');
    const executor = this.executorChoices.find(agent => agent.id === defaults.executor)?.id || '';
    const draftKey = JSON.stringify([defaults.projectId ?? this.projectId, defaults.parentId || '', defaults.stage || '']);
    this.itemEditor = { id: '', draftKey, fields: this.manualTaskDrafts.get(draftKey) ?? {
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
  saveViews(views: WorkSavedView[]) {
    globalThis.localStorage?.setItem('beings:work-views:' + this.endpoint, JSON.stringify(views));
    this.savedViews = views;
    this.changed();
  }
  keepItemDraft() {
    const editor = this.itemEditor;
    if (!editor?.draftKey) return;
    this.storeItemDraft(editor.draftKey, editor.fields);
    this.itemEditor = undefined;
    this.changed();
  }
  async acceptDelivery(item: WorkItem, resultId: string) {
    const endpoint = this.endpoint;
    await this.workRequest(`items/${item.id}/acceptance`, 'POST', {
      resultId, expectedVersion: item.planHistory?.at(-1)?.version || 1,
    });
    if (endpoint === this.endpoint) await this.refresh();
  }
  async moveItems(ids: string[], stage: WorkStage) {
    const item = stage === 'done' && ids.length === 1 ? this.snapshot?.items?.find(row => row.id === ids[0]) : undefined;
    const latest = workReviewExecution(item);
    if (item?.stage === 'review' && latest) return this.acceptDelivery(item, latest.resultId);
    const endpoint = this.endpoint;
    await this.workRequest('items/batch', 'POST', { ids, stage });
    if (endpoint === this.endpoint) await this.refresh();
  }
  startNew(projectId = this.project?.id) {
    this.overview = { panel: this.panel, projectId: this.projectId };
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
    if (this.sending || !this.ready || !project || (!message && !files.length) || !sceneId) return;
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
              throw new Error('任务草稿或执行器状态已变化，请返回事项检查。');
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
      if (steering && external && files.length) {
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
