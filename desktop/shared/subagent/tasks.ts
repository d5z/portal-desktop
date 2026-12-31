export interface SubagentSetup {
  enabled?: boolean;
  base_url?: string;
  api?: string;
  provider: string;
  model: string;
  api_key: string;
  thinking: string;
}

/** Public catalog entries are safe for the settings renderer. Credentials stay in Portal. */
export interface SubagentProfile extends Omit<SubagentSetup, 'api_key'> {
  id: string;
  name: string;
  selfHosted: boolean;
  isDefault: boolean;
  api_key_configured: boolean;
}
export interface SubagentProfileChange {
  endpoint: string;
  action: 'add' | 'edit' | 'default' | 'remove';
  id?: string;
  name?: string;
}
export const CALLBACK_STATES = ['pending', 'sent', 'failed', 'suppressed', 'unconfirmed'] as const;
export type TaskCallbackState = (typeof CALLBACK_STATES)[number];

// The desktop may report unknown during sync. The Portal ledger only accepts execution states.
export const PORTAL_TASK_STATUSES = [
  'queued',
  'running',
  'done',
  'failed',
  'cancelled',
  'interrupted',
  'budget_exhausted',
  'timeout',
] as const;
export const SCENE_TASK_STATUSES = [...PORTAL_TASK_STATUSES, 'unknown'] as const;
export const SCENE_TASK_HISTORY_LIMIT = 200;

export interface NativeQuestion {
  id: string;
  prompt: string;
  options: string[];
  descriptions?: string[];
  optionsOnly?: true;
}

export interface NativeWait {
  kind: 'input' | 'approval' | 'child';
  turnId: string;
  requestId: string;
  since: number;
  questions?: NativeQuestion[];
  childIds?: string[];
}

export interface SceneTask {
  id: string;
  runPolicy?: import('../work/executor').WorkRunPolicy;
  modelSelection?: import('../work/domain').WorkModelSelection;
  sceneId: string;
  status: (typeof SCENE_TASK_STATUSES)[number];
  createdAt: number;
  endedAt?: number;
  callback?: TaskCallbackState;
  resultPreview?: string;
  executor?: string;
  /** Existing session IDs can predate a split into separate CLI adapters. */
  runtimeExecutor?: string;
  nativeId?: string;
  /** Imported history with no supported way to write to the original session. */
  historyOnly?: true;
  /** Ordinary messages are allowed, but this session cannot enforce a turn condition. */
  supportsTurnTarget?: false;
  historySummary?: true;
  nativeOpen?: { label: string; target?: 'work' | 'history' };
  activeTurnId?: string;
  /** Live transport state, never inferred from the last message. */
  waiting?: NativeWait;
  lastActivityAt?: number;
  /** Journal cache key only. File changes are not proof of progress. */
  activityRevision?: string;
  latestTurnId?: string;
  workdir?: string;
  projectId?: string;
  parentTaskId?: string;
  userMessage?: string;
  session?: string;
  brief?: string;
  turns?: number;
  error?: string;
  requestTooLarge?: true;
  /** Provider failure eligible for a preselected fallback executor. */
  executorFailure?: true;
}

export function isActiveTaskStatus(status: SceneTask['status']) {
  return status === 'queued' || status === 'running';
}

export function sceneTaskCounts(tasks: readonly SceneTask[]) {
  let active = 0,
    completed = 0,
    unknown = 0,
    unfinished = 0;
  for (const { status } of tasks) {
    if (isActiveTaskStatus(status)) active++;
    else if (status === 'done') completed++;
    else if (status === 'unknown') unknown++;
    else unfinished++;
  }
  return { active, completed, unknown, unfinished };
}

export interface SceneTaskSnapshot {
  endpoint: string;
  tasks: SceneTask[];
  subagentReady?: boolean;
  subagentConfigured?: boolean;
  subagentEnabled?: boolean;
}
export interface SubagentStep {
  at: number;
  itemId?: string;
  requestId?: string;
  kind: 'started' | 'thinking' | 'tool' | 'tool-result' | 'message' | 'turn-end' | 'finished';
  phase?: 'commentary' | 'final_answer';
  callId?: string;
  name?: string;
  input?: string;
  attachments?: import('../work/attachments').WorkAttachment[];
  output?: string;
  failed?: boolean;
  /** The native tool explicitly reported that the operation was refused. */
  denied?: true;
}
export interface SubagentTaskDetail {
  /** The last streamed delta may be newer than the merged message's start. */
  lastActivityAt?: number;
  records?: unknown[];
  taskId: string;
  steps: SubagentStep[];
  turns?: { task: SceneTask; steps: SubagentStep[] }[];
}
export interface SubagentConfig extends Omit<SubagentSetup, 'api_key'> {
  profiles?: SubagentProfile[];
  inherit_model: boolean;
  max_concurrent?: number;
  default_thinking?: import('./model').DefaultThinking;
  validated_at?: number;
  api_key_configured: boolean;
}
export interface SubagentStatus {
  enabled: boolean;
  inheritModel: boolean;
  configured: boolean;
  provider: string;
  model: string;
  thinking: string;
  apiKeyConfigured: boolean;
  baseUrl?: string;
  api?: string;
  ready: boolean;
  health: 'ok' | 'warning' | 'error';
  message: string;
  lastTask?: SceneTask;
}

export interface SubagentAPI {
  sceneTasks(): Promise<SceneTaskSnapshot>;
  subagentTaskDetails?(endpoint: string, taskIds: string[]): Promise<SubagentTaskDetail[]>;
  onSceneTasks(callback: (snapshot: SceneTaskSnapshot) => void): () => void;
  subagentConfig(): Promise<SubagentConfig>;
  subagentStatus?(): Promise<SubagentStatus>;
}
