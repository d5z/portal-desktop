export type PluginWorkStage = 'backlog' | 'todo' | 'in_progress' | 'delivery_failed' | 'review' | 'blocked' | 'done' | 'cancelled';
export type PluginWorkLocation = { page: 'goals' | 'items' | 'attention' | 'results' | 'sessions' | 'imports'; id?: string; taskId?: string };
export type PluginWorkSource = { kind: 'goal' | 'item' | 'session' | 'result'; id: string };

export interface PluginWorkProgress {
  total: number;
  completed: number;
  cancelled: number;
  remaining: number;
  denominator: number;
  label: string;
}

export interface PluginWorkGoal {
  id: string;
  version: number;
  hasSource?: boolean;
  title: string;
  outcome: string;
  status: 'active' | 'done';
  acceptanceCriteria: string[];
  projects: Pick<PluginWorkProject, 'id' | 'name' | 'progress'>[];
  tasks: Pick<PluginWorkTask, 'id' | 'title' | 'stage' | 'goalIds'>[];
  progress: PluginWorkProgress;
}

export interface PluginWorkTask {
  id: string;
  kind: 'item' | 'session';
  title: string;
  description: string;
  stage: PluginWorkStage;
  projectId: string;
  goalIds: string[];
  project?: string;
  priority: 'none' | 'low' | 'medium' | 'high' | 'urgent';
  labels: string[];
  dueDate: string;
  parentId: string;
  updatedAt: number;
}

export interface PluginWorkAttention {
  id: string;
  title: string;
  stage: PluginWorkStage;
  projectId: string;
  goalIds: string[];
  project?: string;
  reason?: string;
  deliveryVersion?: number;
  questions?: { id: string; prompt: string; options: string[]; status: 'open' | 'deferred' }[];
}

export interface PluginWorkResult {
  id: string;
  taskId: string;
  workItemId?: string;
  title: string;
  summary: string;
  executor: string;
  status: 'done' | 'failed' | 'cancelled' | 'interrupted' | 'timeout' | 'budget_exhausted';
  at: number;
  read: boolean;
  hasSource?: boolean;
  planVersion?: number;
  deliveryVersion?: number;
  portalCallback?: 'pending' | 'sent' | 'failed' | 'suppressed' | 'unconfirmed' | 'retrying' | 'waiting_review';
  files?: { id: number; name: string; bytes: number }[];
}

export interface PluginWorkResultPage {
  entries: PluginWorkResult[];
  unread: number;
  next: string;
}

export interface PluginWorkGoalInput {
  title: string;
  outcome?: string;
  acceptanceCriteria?: string[];
  status?: PluginWorkGoal['status'];
}

export interface PluginWorkTaskInput {
  title: string;
  description?: string;
  projectId?: string;
  goalIds?: string[];
  executor?: string;
  priority?: PluginWorkTask['priority'];
  labels?: string[];
  dueDate?: string;
  parentId?: string;
  goal?: string;
  specification?: string;
  acceptanceCriteria?: string[];
}

export interface PluginWorkQuestion {
  id: string;
  prompt: string;
  options: string[];
  status: 'open' | 'deferred' | 'answered';
  answer?: string;
  notification?: 'pending' | 'sent' | 'failed' | 'retrying';
}

export interface PluginWorkTaskDetail extends PluginWorkTask {
  kind: 'item';
  subtaskProgress: PluginWorkProgress;
  planVersion: number;
  specification?: string;
  acceptanceCriteria?: string[];
  questions?: PluginWorkQuestion[];
  delivery?: { resultId: string; deliveryVersion?: number; planVersion?: number };
  acceptedResultId?: string;
  acceptedDeliveryVersion?: number;
  hasSource?: boolean;
  dependsOn?: string[];
  dependencyWakeupStatus?: string;
  wakeup?: { kind: 'task_done' | 'children_done' | 'at'; itemId?: string; status: string };
}

export interface PluginWorkProject {
  id: string;
  name: string;
  goalId?: string;
  hasDirectory: boolean;
  progress: PluginWorkProgress;
}

export interface PluginWorkWakeup {
  kind: 'task_done';
  itemId: string;
  executor: string;
  instruction: string;
  enabled?: boolean;
}

export interface PluginWorkRunReceipt {
  task_id?: string;
  request_id?: string;
  status?: string;
  stage?: Exclude<PluginWorkStage, 'delivery_failed'>;
  error?: string;
}

export interface PluginWorkSession {
  id: string;
  title: string;
  executor: string;
  projectId?: string;
  status: string;
  createdAt: number;
  hasSource?: boolean;
}

export interface PluginWorkImportSelection { projectIds: string[]; taskIds: string[] }
export interface PluginWorkImports extends PluginWorkImportSelection {
  projects: { id: string; name: string; executor?: string }[];
  sessions: PluginWorkSession[];
}

export interface PluginWorkAPI {
  goals: {
    list(): Promise<PluginWorkGoal[]>;
    create(input: PluginWorkGoalInput & { request_id?: string }): Promise<{ id: string; version: number }>;
    update(id: string, changes: Partial<PluginWorkGoalInput> & { expectedVersion: number }): Promise<{ id: string; version: number }>;
  };
  projects: {
    list(): Promise<PluginWorkProject[]>;
    linkGoal(id: string, input: { goalId: string; expectedGoalId?: string }): Promise<{ id: string; goalId?: string }>;
  };
  items: {
    list(): Promise<PluginWorkTask[]>;
    get(id: string): Promise<PluginWorkTaskDetail>;
    create(input: PluginWorkTaskInput & { request_id?: string }): Promise<{ id: string; planVersion: number }>;
    update(id: string, changes: Partial<PluginWorkTaskInput> & { expectedVersion: number; expectedProjectId?: string }): Promise<{ id: string; planVersion: number }>;
    linkGoal(id: string, input: { goalId: string; add: boolean }): Promise<{ id: string; goalIds: string[] }>;
    updateQuestion(itemId: string, input: { id: string; action: 'answer'; answer: string } | {
      id: string; action: 'defer' | 'reopen';
    }): Promise<PluginWorkQuestion>;
  };
  runs: {
    /** Keep requestId for the same submission and check status after a timeout. */
    start(id: string, input: { requestId: string; executor?: string; instruction?: string }): Promise<PluginWorkRunReceipt>;
    status(id: string, requestId?: string): Promise<PluginWorkRunReceipt>;
  };
  automation: { setWakeup(id: string, wakeup: PluginWorkWakeup | null): Promise<{ id: string }> };
  deliveries: {
    accept(id: string, input: { resultId: string; expectedVersion: number; deliveryPlanVersion?: number }): Promise<{
      id: string; stage: 'done'; resultId: string; acceptedDeliveryVersion?: number;
    }>;
  };
  attention: { list(): Promise<PluginWorkAttention[]> };
  results: { list(options?: { before?: string }): Promise<PluginWorkResultPage>; get(id: string): Promise<PluginWorkResult> };
  sessions: {
    list(): Promise<PluginWorkSession[]>;
    get(id: string): Promise<{ entries: { kind: string; text: string }[] }>;
  };
  imports: {
    list(): Promise<PluginWorkImports>;
    change(delta: { add?: PluginWorkImportSelection; remove?: PluginWorkImportSelection }): Promise<PluginWorkImportSelection>;
  };
  openSource(source: PluginWorkSource): Promise<void>;
  previewFile(resultId: string, fileId: number): Promise<void>;
  /** The dedicated Work host sends its destination after the plugin is ready. */
  onLocationChange(callback: (location: PluginWorkLocation) => void): () => void;
  /** Report the actual selection in a contributed Work view. */
  focus(location: PluginWorkLocation): Promise<void>;
  /** Invalidation only. Re-read the visible data after a change. */
  onChange(callback: (event: import('./index').PluginChangeEvent) => void): Promise<() => void>;
}
