import type { GoalPlan, PlanChange } from '../../../shared/work/plan';
import { readStep } from '../plan/graph';
import { TaskViews, type TaskViewOrigin } from './saved-views';
import { t } from '../../locales/work';
import { t as sharedText } from '../../../shared/locales/common';
import { t as commonText } from '../../shared/locales/common';
import { workAgentRequest } from '../../../shared/work/transport';
import type { DesktopAPI } from '../../../shared/types';
import {
  isActiveTaskStatus,
  type SceneTask,
  type SubagentTaskDetail,
} from '../../../shared/subagent/tasks';
import type {
  WorkSnapshot,
  WorkProject,
  WorkImportCatalog,
  WorkImportSelection,
} from '../../../shared/work/types';
import { Store } from '../../shared/models/store';
import type {
  WorkGoalFields,
  WorkGoal,
  WorkItem,
  WorkItemFields,
  WorkStage,
} from '../../../shared/work/domain';
import { SessionHistory } from './session-history';
import { WorkResults } from './results';
import { WorkItems } from './items';
import { SessionRuns } from '../runtime/session-runs';
import { SnapshotSync } from '../runtime/snapshot-sync';
import { workRequests } from '../services/requests';

export type SessionRunTarget = { sessionId: string; taskId: string; turnId?: string };
type WorkViewState = Pick<
  WorkModel,
  | 'panel'
  | 'goalId'
  | 'projectId'
  | 'itemId'
  | 'selectedId'
  | 'resultTurnId'
  | 'query'
  | 'filter'
  | 'attentionStage'
  | 'creating'
  | 'itemEditor'
  | 'activeSavedTaskView'
  | 'deliveryResultId'
  | 'projectOverview'
  | 'sessionItemScope'
> &
  Partial<Pick<WorkModel, 'newProjectId' | 'executor'>>;
export type WorkAncestor = { kind: 'goal' | 'project' | 'task'; id: string; title: string };
export type TaskDetailSection = 'task-workflow';

export class WorkModel extends Store {
  private readonly requests = workRequests(() => this.endpoint);
  request = this.requests.request;
  workRequest = this.requests.workRequest;

  private readonly sync = new SnapshotSync(this, (snapshot, session) =>
    this.applySnapshot(snapshot, session),
  );
  readonly refresh = this.sync.refresh;
  readonly watch = this.sync.watch;

  readonly results = new WorkResults(this);
  readonly items = new WorkItems(this);
  readonly runs = new SessionRuns(this);
  // Keep the command surface used by the host while each operation has one owner.
  readonly saveItem = this.items.saveItem;
  readonly acceptDelivery = this.items.acceptDelivery;
  readonly moveItems = this.items.moveItems;
  readonly createTask = this.runs.createTask;
  readonly send = this.runs.send;
  readonly retry = this.runs.retry;
  readonly stopSessionRun = this.runs.stopSessionRun;
  get sessionRunTarget() {
    return this.runs.sessionRunTarget;
  }
  get awaitingStop() {
    return this.runs.awaitingStop;
  }

  activeSavedTaskView = '';
  readonly views = new TaskViews(
    this,
    (panel, projectId, goalId, viewId, projectOverview) =>
      this.showPanel(panel, projectId, goalId, '', viewId, projectOverview),
    (origin) => this.rememberView(origin),
    (id) => {
      this.viewHistory = this.viewHistory.filter((row) => row.activeSavedTaskView !== id);
    },
  );
  endpoint = '';
  snapshot?: Omit<WorkSnapshot, 'projects'> & { projects?: WorkProject[] };
  executor = 'internal';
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
  goalId = '';
  goalList: { filter: 'active' | 'closed' | 'all'; sort: 'updated' | 'name'; group: boolean } = {
    filter: 'active',
    sort: 'updated',
    group: false,
  };
  goalEditor?: {
    id: string;
    fields: Omit<WorkGoalFields, 'status'>;
    version?: number;
    plan?: GoalPlan;
  };
  itemId = '';
  itemEditor?: {
    id: string;
    fields: WorkItemFields;
    original?: WorkItemFields;
    expectedVersion?: number;
    draftKey?: string;
    originGoal?: string;
  };
  filter = 'all';
  query = '';
  projectId = '';
  creating = false;
  newProjectId = '';
  newDraftKey(projectId = this.newProjectId, executor = this.executor) {
    return `new:${projectId}:${executor}`;
  }
  get newDraft() {
    return this.drafts[this.newDraftKey()] || '';
  }
  set newDraft(value: string) {
    this.drafts[this.newDraftKey()] = value;
  }
  drafts: Record<string, string> = {};
  loading = false;
  refreshingSession = false;
  detailLoading = false;
  sending = false;
  error = '';
  syncError = '';
  submissionIssue?: {
    id: string;
    executor: string;
    title: string;
    reason: string;
    taskId?: string;
    retry?: () => Promise<void>;
  };
  sidebarCollapsed = false;
  importing = false;
  importLoading = false;
  importSaving = false;
  importError = '';
  importCatalog?: WorkImportCatalog;
  private readonly fetchDetail = (id: string, fresh: boolean) =>
    this.request<SubagentTaskDetail>(`/${id}`, undefined, 'tasks', undefined, { fresh });
  private history = new SessionHistory(this.fetchDetail);
  private selectionRevision = 0;
  get agents() {
    return (
      this.snapshot?.agents || [
        { id: 'internal', name: t('builtInSubagent'), available: !!this.snapshot?.subagentReady },
      ]
    );
  }
  canExecute(id: string | undefined) {
    return this.agents.some(
      (agent) => agent.id === id && agent.available && agent.canExecute !== false,
    );
  }
  get executorChoices() {
    return this.agents.filter(
      (agent) => agent.id === 'internal' || (agent.available && agent.canExecute !== false),
    );
  }
  get currentExecutor() {
    if (!this.creating) return this.selected?.tasks[0].executor || 'internal';
    return this.executorChoices.some((agent) => agent.id === this.executor) ? this.executor : '';
  }
  get currentAgent() {
    return this.agents.find((agent) => agent.id === this.currentExecutor);
  }
  get draftProject() {
    return this.projects.find((project) => project.id === this.newProjectId);
  }
  get attachmentMode() {
    const capabilities = this.currentAgent?.capabilities;
    if (this.selected?.tasks.at(-1)?.status === 'running' && !capabilities?.steerAttachments)
      return;
    return capabilities?.attachments;
  }
  get ready() {
    return (
      !(this.creating && this.newProjectId && !this.draftProject) &&
      this.canExecute(this.currentExecutor)
    );
  }
  get conversation() {
    return this.history.conversation(this.selected?.tasks, this.details);
  }
  async connectAgent(id: string) {
    const endpoint = this.endpoint;
    try {
      await workAgentRequest(endpoint, `/${id}/connect`, { method: 'POST' });
      if (endpoint !== this.endpoint) return;
      this.connectionNotice = t('connectionInstalled', {
        value: this.agents.find((agent) => agent.id === id)?.name || commonText('executor'),
      });
      await this.refresh({ changed: true });
    } catch (error) {
      if (endpoint !== this.endpoint) return;
      this.error = (error as Error).message;
      this.changed();
    }
  }
  get threads() {
    return this.history.threads(this.snapshot?.tasks, this.runs.pendingTask);
  }
  get projects() {
    return this.snapshot?.projects || [];
  }
  get goals() {
    return this.snapshot?.goals || [];
  }
  get goal() {
    return this.goals.find((row) => row.id === this.goalId);
  }
  goalForProject(id: string | undefined) {
    const project = this.projects.find((row) => row.id === id);
    return this.goals.find((row) => row.id === project?.goalId);
  }
  get project() {
    return this.projects.find((project) => project.id === this.projectId);
  }
  get projectThreads() {
    return this.threads.filter(
      (thread) =>
        !this.projectId ||
        (this.projectId === 'unassigned'
          ? !thread.tasks[0].projectId
          : thread.tasks[0].projectId === this.projectId),
    );
  }
  get item() {
    return this.snapshot?.items?.find((item) => item.id === this.itemId);
  }
  get selected() {
    const id = this.selectedId;
    return id
      ? this.threads.find(
          (thread) => thread.id === id || thread.tasks.some((task) => task.id === id),
        )
      : undefined;
  }
  get viewKey() {
    if (this.views.draft) return 'view-draft';
    if (this.importing) return 'imports';
    if (this.creating) return this.newDraftKey();
    if (this.selectedId)
      return JSON.stringify(['session', this.selected?.id || this.selectedId, this.resultTurnId]);
    if (this.itemId) return 'task:' + this.itemId;
    if (this.panel === 'goals') return JSON.stringify(['goals', this.goalId, this.views.layout]);
    if (this.panel === 'items')
      return JSON.stringify([
        'items',
        this.projectId,
        this.views.layout,
        this.activeSavedTaskView,
        this.projectOverview,
      ]);
    if (this.panel === 'sessions')
      return JSON.stringify(['sessions', this.projectId, this.sessionItemScope]);
    if (this.panel === 'results' && this.projectId)
      return JSON.stringify(['results', this.projectId]);
    return this.panel;
  }
  get canGoBack() {
    return !!(
      this.views.draft ||
      this.viewHistory.length ||
      this.importing ||
      this.creating ||
      this.itemId ||
      this.selectedId ||
      (this.goalId && this.panel === 'goals')
    );
  }
  get sidebarLocation(): Pick<WorkViewState, 'panel' | 'projectId' | 'activeSavedTaskView'> {
    if (!this.itemId && !this.sessionItemScope && (!this.selectedId || this.panel === 'sessions'))
      return this;
    return (
      this.viewHistory.findLast(
        (view) => !view.itemId && !view.selectedId && !view.sessionItemScope && !view.creating,
      ) ?? this
    );
  }
  get backToTask() {
    const previous = this.viewHistory.at(-1);
    if (!this.selectedId && this.sessionItemScope && previous?.itemId === this.sessionItemScope)
      return true;
    if (
      this.selectedId &&
      previous?.itemId &&
      previous.itemId === this.selected?.id &&
      !previous.selectedId
    )
      return true;
    return !!(
      this.selectedId &&
      this.itemId &&
      (!previous || (previous.itemId === this.itemId && !previous.selectedId))
    );
  }
  collapsible(section: string, defaultOpen = false) {
    const key = this.viewKey + ':' + section;
    return {
      defaultOpen: this.viewDisclosures.get(key) ?? defaultOpen,
      onOpenChange: (open: boolean) => {
        this.viewDisclosures.set(key, open);
      },
    };
  }
  disclosure(section: string) {
    const key = this.viewKey + ':' + section;
    return {
      open: this.viewDisclosures.get(key),
      onToggle: (event: { currentTarget: HTMLDetailsElement }) => {
        this.viewDisclosures.set(key, event.currentTarget.open);
      },
    };
  }
  setTaskDetailSection(section: TaskDetailSection, open = true) {
    this.viewDisclosures.set(this.viewKey + ':' + section, open);
    this.changed();
  }
  private rememberView(origin?: TaskViewOrigin) {
    this.viewHistory.push({
      panel: this.panel,
      goalId: this.goalId,
      projectId: this.projectId,
      itemId: this.itemId,
      selectedId: this.selectedId,
      resultTurnId: this.resultTurnId,
      query: this.query,
      filter: this.filter,
      deliveryResultId: this.deliveryResultId,
      projectOverview: this.projectOverview,
      sessionItemScope: this.sessionItemScope,
      attentionStage: this.attentionStage,
      creating: this.creating,
      ...(this.creating && { newProjectId: this.newProjectId, executor: this.executor }),
      itemEditor: this.itemEditor,
      activeSavedTaskView: this.activeSavedTaskView,
      ...origin,
    });
  }
  private restoreView(view: WorkViewState, returnItem = '') {
    Object.assign(this, view);
    const saved = this.views.active;
    if (saved && this.panel === 'items' && !this.itemId && !this.selectedId)
      this.projectId = saved.projectId;
    this.importing = false;
    this.attentionReturnItem = view.panel === 'attention' ? returnItem : '';
    this.finishNavigation();
  }
  private finishNavigation() {
    this.details = this.selected ? this.history.cached(this.selected.tasks) : [];
    this.detailLoading = !!this.selected && this.details.length < this.selected.tasks.length;
    this.error = '';
    this.changed();
    void this.loadDetails();
  }
  private draftScope?: string;
  configure(endpoint: string, scope = this.endpoint === endpoint ? this.draftScope : undefined) {
    if (this.endpoint === endpoint && this.draftScope === scope) return;
    this.draftScope = scope;
    this.endpoint = endpoint;
    this.connectionNotice = '';
    this.submissionIssue = undefined;
    this.viewHistory = [];
    this.viewDisclosures.clear();
    this.viewScroll.clear();
    this.historyTurns.clear();
    this.goalTaskStages.clear();
    this.results.configure();
    this.items.configure(scope ?? endpoint);
    this.runs.configure(scope);
    this.goalList = { filter: 'active', sort: 'updated', group: false };
    this.goalEditor = undefined;
    this.views.configure();
    this.activeSavedTaskView = '';
    this.deliveryResultId = '';
    this.projectOverview = false;
    this.sessionItemScope = '';
    this.chatSplitPreference = undefined;
    this.attentionStage = 'all';
    this.attentionReturnItem = '';
    this.blockerItemId = '';
    this.sync.configure();
    this.selectionRevision++;
    this.syncError = '';
    this.history = new SessionHistory(this.fetchDetail);
    this.importing = false;
    this.importLoading = false;
    this.importSaving = false;
    this.importError = '';
    this.importCatalog = undefined;
    this.snapshot = undefined;
    this.details = [];
    this.selectedId = '';
    this.drafts = {};
    this.error = '';
    this.panel = this.views.draft ? 'items' : 'goals';
    this.itemId = '';
    this.goalId = '';
    this.itemEditor = undefined;
    this.filter = 'all';
    this.query = '';
    this.projectId = '';
    this.loading = false;
    this.refreshingSession = false;
    this.detailLoading = false;
    this.creating = false;
    this.newProjectId = '';
    this.executor = 'internal';
    this.changed();
  }
  async openImports() {
    if (this.views.deferNavigation(() => void this.openImports())) return;
    const endpoint = this.endpoint;
    this.importing = true;
    this.importLoading = true;
    this.importCatalog = undefined;
    this.importError = '';
    this.changed();
    try {
      const catalog = await this.request<WorkImportCatalog>('', undefined, 'imports');
      if (endpoint === this.endpoint) this.importCatalog = catalog;
    } catch (error) {
      if (endpoint === this.endpoint) this.importError = (error as Error).message;
    } finally {
      if (endpoint === this.endpoint) {
        this.importLoading = false;
        this.changed();
      }
    }
  }
  async trackSession(id: string, latest: SceneTask) {
    const history = this.history;
    const view = this.viewKey;
    const atOrigin = () => history === this.history && view === this.viewKey;
    try {
      const result = await this.workRequest<{ id: string }>(
        'sessions/' + encodeURIComponent(id) + '/track',
        'POST',
        { taskId: latest.id, turnId: latest.latestTurnId ?? '' },
      );
      if (history !== this.history) return;
      await this.refresh({ changed: true });
      if (atOrigin()) this.openTask(result.id);
    } catch (error) {
      if (atOrigin()) throw error;
    }
  }
  async openNativeSession(taskId: string) {
    const endpoint = this.endpoint;
    const { openInWork, detail } = await this.workRequest<{
      openInWork?: boolean;
      detail?: SubagentTaskDetail;
    }>(`sessions/${encodeURIComponent(taskId)}/open`, 'POST');
    if (!openInWork || endpoint !== this.endpoint) return;
    const task = this.snapshot?.tasks.find((row) => row.id === taskId);
    if (task && detail) this.history.remember(task, detail);
    this.select(taskId);
  }
  async saveImports(selection: WorkImportSelection) {
    const endpoint = this.endpoint;
    this.importSaving = true;
    this.importError = '';
    this.changed();
    try {
      const original = this.importCatalog!;
      const difference = (left: WorkImportSelection, right: WorkImportSelection) => ({
        projectIds: left.projectIds.filter((id) => !right.projectIds.includes(id)),
        taskIds: left.taskIds.filter((id) => !right.taskIds.includes(id)),
      });
      const add = difference(selection, original);
      await this.workRequest('imports', 'PATCH', { add, remove: difference(original, selection) });
      if (endpoint !== this.endpoint) return;
      await this.refresh({ afterImport: true });
      if (endpoint !== this.endpoint) return;
      this.importing = false;
      if (
        this.projectId !== 'unassigned' &&
        !this.projects.some((project) => project.id === this.projectId)
      )
        this.projectId = '';
      if (!this.selected) this.select('');
      if (!add.taskIds.length) return t('syncScopeUpdated');
      const synced =
        this.snapshot?.tasks.filter((task) => add.taskIds.includes(task.id)).length || 0;
      return synced === add.taskIds.length
        ? t('sessionsSynced', { synced })
        : t('partialSessionSync', { synced, length: add.taskIds.length });
    } catch (error) {
      if (endpoint === this.endpoint) this.importError = (error as Error).message;
    } finally {
      if (endpoint === this.endpoint) {
        this.importSaving = false;
        this.changed();
      }
    }
  }
  selectProject(id: string, remember = true) {
    if (this.views.deferNavigation(() => this.selectProject(id, remember))) return;
    if (
      id &&
      this.panel === 'items' &&
      this.projectId === id &&
      !this.projectOverview &&
      !this.itemId &&
      !this.selectedId &&
      !this.importing &&
      !this.activeSavedTaskView
    )
      return;
    if (remember && id && !this.importing) this.rememberView();
    else if (remember && !id) this.viewHistory = [];
    this.showPanel('items', id);
  }
  openProject(id: string) {
    if (this.views.deferNavigation(() => this.openProject(id))) return;
    if (
      this.panel === 'items' &&
      this.projectOverview &&
      this.projectId === id &&
      !this.itemId &&
      !this.importing
    )
      return;
    this.rememberView();
    this.showPanel('items', id, '', '', '', true);
  }
  openProjectPanel(panel: 'sessions' | 'results', projectId = '') {
    if (this.views.deferNavigation(() => this.openProjectPanel(panel, projectId))) return;
    if (
      this.panel === panel &&
      this.projectId === projectId &&
      !this.sessionItemScope &&
      !this.itemId &&
      !this.selectedId &&
      !this.creating &&
      !this.importing
    )
      return;
    this.rememberView();
    this.showPanel(panel, projectId);
  }
  openDelivery(itemId: string, resultId: string) {
    if (this.views.deferNavigation(() => this.openDelivery(itemId, resultId))) return;
    if (this.itemId !== itemId || this.selectedId || this.deliveryResultId !== resultId)
      this.rememberView();
    this.select(itemId, '', false);
    this.deliveryResultId = resultId;
    this.changed();
  }
  openTaskSessions(item: WorkItem) {
    if (this.views.deferNavigation(() => this.openTaskSessions(item))) return;
    this.rememberView();
    this.showPanel('sessions', item.projectId);
    this.sessionItemScope = item.id;
    this.changed();
  }
  openGoals(id = '') {
    if (this.views.deferNavigation(() => this.openGoals(id))) return;
    if (this.panel === 'goals' && this.goalId === id && !this.importing) return;
    if (id && !this.importing) this.rememberView();
    else if (!id) this.viewHistory = [];
    this.showPanel('goals', '', id);
  }
  openAncestor({ kind, id, title }: WorkAncestor) {
    if (this.views.deferNavigation(() => this.openAncestor({ kind, id, title }))) return;
    for (let index = this.viewHistory.length - 1; index >= 0; index--) {
      const view = this.viewHistory[index];
      const matches =
        kind === 'goal'
          ? view.panel === 'goals' && view.goalId === id
          : kind === 'project'
            ? view.panel === 'items' && !view.itemId && view.projectId === id
            : view.itemId === id && !view.selectedId;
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
    this.goalEditor = {
      id: goal.id,
      version: goal.version,
      fields: {
        title: goal.title,
        outcome: goal.outcome,
        acceptanceCriteria: goal.acceptanceCriteria,
      },
    };
    this.changed();
  }
  createGoal() {
    this.goalEditor = {
      id: '',
      fields: { title: '', outcome: '', acceptanceCriteria: [] },
    };
    this.changed();
  }
  async saveGoal(
    id: string,
    fields: Partial<WorkGoalFields>,
    expectedVersion?: number,
    plan?: GoalPlan,
  ) {
    const endpoint = this.endpoint;
    const goalFields = { ...fields, expectedVersion };
    let goal: WorkGoal;
    if (plan) {
      const saved = new Map(this.snapshot?.items?.map((item) => [item.id, item]));
      const body: PlanChange = {
        ...plan,
        targetId: id,
        goal: goalFields,
        steps: plan.steps.map((step) => {
          const item = saved.get(step.id);
          const before = item && readStep(item);
          const next = { ...step };
          if (JSON.stringify(before?.wakeup) === JSON.stringify(step.wakeup)) delete next.wakeup;
          if (JSON.stringify(before?.handoff) === JSON.stringify(step.handoff)) delete next.handoff;
          return next;
        }),
      };
      goal = (await this.workRequest<{ goal: WorkGoal }>('items/plan', 'POST', body)).goal;
    } else {
      goal = await this.workRequest<WorkGoal>(
        id ? 'goals/' + id : 'goals',
        id ? 'PATCH' : 'POST',
        goalFields,
      );
    }
    if (endpoint !== this.endpoint) return;
    await this.refresh({ changed: true });
    if (!id && endpoint === this.endpoint) this.openGoals(goal.id);
  }
  async linkProject(projectId: string, goalId: string, expectedGoalId?: string) {
    const endpoint = this.endpoint;
    await this.workRequest(
      `projects/${projectId}`,
      'PATCH',
      { goalId, expectedGoalId },
      'subagent',
    );
    if (endpoint === this.endpoint) await this.refresh({ changed: true });
  }
  async createProject(input: { name: string; directory?: string }, goalId?: string) {
    const endpoint = this.endpoint;
    const project = await this.workRequest<WorkProject>(
      'projects',
      'POST',
      { ...input, goalId },
      'subagent',
    );
    if (endpoint !== this.endpoint) return;
    await this.refresh({ changed: true });
    if (endpoint === this.endpoint && !goalId) {
      if (this.creating) this.selectDraftProject(project.id);
      else this.selectProject(project.id);
    }
  }
  async attachProjectDirectory(api: Pick<DesktopAPI, 'choose'>, projectId: string) {
    const endpoint = this.endpoint;
    const directory = await api.choose('project');
    if (!directory || endpoint !== this.endpoint) return;
    await this.workRequest(`projects/${projectId}`, 'PATCH', { directory }, 'subagent');
    if (endpoint === this.endpoint) await this.refresh({ changed: true });
  }
  private async applySnapshot(snapshot: WorkSnapshot, session: boolean) {
    const previous = this.selected;
    this.results.retainDisplaced(snapshot.results);
    this.snapshot = snapshot;
    this.runs.reconcile(snapshot.tasks);
    this.syncError = '';
    const current = this.selected;
    if (current && this.panel === 'sessions') {
      const owner = snapshot.items?.find((item) => item.runIds.includes(current.id));
      if (owner) {
        this.itemId = owner.id;
        this.panel = 'items';
      }
    }
    if (current?.id !== previous?.id) this.details = [];
    const latest = current?.tasks.at(-1);
    // A list refresh can succeed while the final detail read fails. Compare
    // with the last successful detail, so the next refresh still picks it up.
    if (!latest || (!session && this.runs.pendingTask?.id === latest.id)) return;
    if (
      session ||
      !this.details.length ||
      isActiveTaskStatus(latest.status) ||
      latest.status === 'unknown' ||
      !this.history.matches(latest)
    ) {
      await this.loadDetails(session);
    }
  }
  openTask(id: string, remember = true) {
    this.select(id, '', remember, 'task');
  }
  select(id: string, resultTurnId = '', remember = true, destination?: 'task') {
    if (
      id &&
      this.views.deferNavigation(() => this.select(id, resultTurnId, remember, destination))
    )
      return;
    if (id.startsWith('goal_')) {
      this.openGoals(id);
      return;
    }
    const isItemId = destination === 'task' || id.startsWith('work_');
    const selectionChanged = isItemId
      ? this.itemId !== id || !!this.selectedId
      : this.selectedId !== id;
    if (id && remember && (selectionChanged || resultTurnId !== this.resultTurnId))
      this.rememberView();
    const thread =
      id && !isItemId
        ? this.threads.find((row) => row.id === id || row.tasks.some((task) => task.id === id))
        : undefined;
    this.itemId = isItemId
      ? id
      : thread
        ? this.snapshot?.items?.find((item) => item.runIds.includes(thread.id))?.id || ''
        : '';
    this.panel = !id || this.itemId ? 'items' : 'sessions';
    this.itemEditor = undefined;
    this.importing = false;
    this.creating = false;
    this.selectedId = isItemId ? '' : id;
    this.resultTurnId = resultTurnId;
    this.deliveryResultId = '';
    this.projectOverview = false;
    if (thread && !this.itemId) this.projectId = thread.tasks[0].projectId || 'unassigned';
    this.finishNavigation();
  }
  private showPanel(
    panel: WorkModel['panel'],
    projectId = '',
    goalId = '',
    returnItem = '',
    savedTaskView = '',
    projectOverview = false,
  ) {
    this.views.error = '';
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
  openPanel(
    panel: WorkModel['panel'],
    returnItem = '',
    remember = false,
    projectId = this.projectId,
  ) {
    if (this.views.deferNavigation(() => this.openPanel(panel, returnItem, remember, projectId)))
      return;
    if (remember) this.rememberView();
    else this.viewHistory = [];
    this.showPanel(
      panel,
      panel === 'items' || panel === 'sessions' ? projectId : '',
      '',
      returnItem,
    );
  }
  back() {
    if (this.views.draft) {
      const { origin } = this.views.draft;
      this.views.deferNavigation(() => this.views.restore(origin));
      return;
    }
    if (this.importing) {
      this.importing = false;
      this.changed();
      return;
    }
    const view = this.viewHistory.pop();
    if (view) {
      this.restoreView(view, this.itemId || this.selectedId);
      return;
    }
    if (this.selectedId && this.itemId) {
      this.select(this.itemId, '', false);
      return;
    }
    this.showPanel(
      this.panel,
      this.panel === 'items' || this.panel === 'sessions' || this.panel === 'results'
        ? this.projectId
        : '',
    );
  }
  async renameProject(id: string, name: string) {
    const endpoint = this.endpoint;
    await this.workRequest('projects/' + id, 'PATCH', { name }, 'subagent');
    if (endpoint === this.endpoint) await this.refresh({ changed: true });
  }
  async deleteEntry(
    kind: 'project' | 'goal' | 'item' | 'importedTask',
    id: string,
    removeRelated: boolean,
    version?: string,
  ) {
    const endpoint = this.endpoint;
    if (kind === 'importedTask') {
      await this.workRequest('imports', 'PATCH', { remove: { projectIds: [], taskIds: [id] } });
      if (endpoint !== this.endpoint) return;
      if (this.selectedId === id) this.back();
      await this.refresh({ changed: true });
      if (
        endpoint === this.endpoint &&
        this.projectId &&
        this.projectId !== 'unassigned' &&
        !this.project
      )
        this.selectProject('');
      return;
    }
    if (!version) throw new Error(sharedText('workDeleteChanged'));
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(version));
    const tag = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
    if (endpoint !== this.endpoint) return;
    const resource = kind === 'project' ? 'projects' : kind === 'goal' ? 'goals' : 'items';
    const query = removeRelated
      ? kind === 'goal'
        ? '?deleteProjects=true'
        : kind === 'project'
          ? '?deleteTasks=true'
          : ''
      : '';
    await this.workRequest(
      `${resource}/${id}${query}`,
      'DELETE',
      undefined,
      kind === 'project' ? 'subagent' : 'work',
      undefined,
      undefined,
      tag,
    );
    if (endpoint !== this.endpoint) return;
    if (kind === 'goal' && this.goalId === id && this.panel === 'goals') this.openGoals();
    if (kind === 'project') {
      for (const view of this.viewHistory) if (view.projectId === id) view.projectId = '';
      if (this.projectId === id || (removeRelated && this.item?.projectId === id))
        this.selectProject('');
    }
    if (kind === 'item' && this.itemId === id) this.openPanel('items');
    await this.refresh({ changed: true });
  }
  startNew(projectId = this.project?.id, executor = this.executor) {
    if (this.sending || this.views.deferNavigation(() => this.startNew(projectId, executor)))
      return;
    if (!this.creating || this.importing) {
      this.rememberView();
      this.showPanel('sessions');
      this.creating = true;
    }
    this.executor = executor;
    this.selectDraftProject(projectId || '');
  }
  selectDraftProject(projectId: string) {
    this.newProjectId = projectId;
    this.changed();
  }
  async readRunResult(task: SceneTask) {
    const detail = await this.history.preview(task);
    const steps = detail.turns?.at(-1)?.steps ?? detail.steps;
    return (
      steps.findLast((step) => step.kind === 'message' && step.phase === 'final_answer')?.output ||
      steps.findLast((step) => step.kind === 'message')?.output ||
      ''
    );
  }
  async loadDetails(fresh = false) {
    const revision = ++this.selectionRevision;
    const selected = this.selected;
    if (!selected) {
      this.details = [];
      this.detailLoading = false;
      this.changed();
      return;
    }
    this.detailLoading = !this.details.length;
    this.changed();
    try {
      const endpoint = this.endpoint;
      const details = await this.history.load(
        selected.tasks,
        fresh,
        () => endpoint === this.endpoint && revision === this.selectionRevision,
      );
      if (revision !== this.selectionRevision) return;
      this.error = '';
      if (
        details.length !== this.details.length ||
        details.some((detail, index) => detail !== this.details[index])
      )
        this.details = details;
    } catch (error) {
      if (revision !== this.selectionRevision) return;
      if (fresh) throw error;
      this.error = (error as Error).message;
    } finally {
      if (revision === this.selectionRevision) {
        this.detailLoading = false;
        this.changed();
      }
    }
  }
}
