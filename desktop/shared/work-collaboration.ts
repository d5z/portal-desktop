import type { WorkChatSource } from './work';

export type WorkCollaborationChange =
  | { kind: 'create-task'; taskId?: never; title: string; description: string }
  | { kind: 'tag'; taskId: string; name: string }
  | { kind: 'material'; taskId: string; title: string; source: string }
  | { kind: 'goal'; taskId: string; goalId: string; expectedLinked: boolean }
  | { kind: 'move'; taskId: string; projectId: string; parentId: string; token: string };

export interface WorkCollaborationEntry {
  id: string;
  change: WorkCollaborationChange;
  reason: string;
  basis: string;
  requires: string[];
  status: 'suggested' | 'saved' | 'rejected' | 'conflict' | 'failed' | 'undone';
  error?: string;
  saved?: { at: number; title: string; added: boolean; value?: string };
}

export interface WorkCollaboration {
  id: string;
  version: number;
  source: WorkChatSource;
  kind: 'organization' | 'proposal';
  entries: WorkCollaborationEntry[];
}

export interface WorkDecisionQuestion {
  id: string;
  version: number;
  question: string;
  basis: string;
  options: { label: string; impact: string }[];
  suggested?: number;
  answers: { answer: string; at: number; source?: WorkChatSource }[];
  deferred?: boolean;
  deferUntil?: number;
  superseded?: boolean;
}

export interface WorkExecutionAttempt {
  id: string;
  executor: 'internal';
  directory: string;
  at: number;
  admission?: string;
  transportId?: string;
  runId?: string;
  sessionId?: string;
  previousRunId?: string;
  settledResultId?: string;
  nativeState?: 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted' | 'timeout' | 'budget_exhausted';
  confirmedAt?: number;
  input?: {
    text: string;
    planVersion?: number;
    materials: { id: string; at: number }[];
    projectId: string;
    effect?: 'draft' | 'local';
  };
  notAcceptedAt?: number;
}

export interface WorkExecutionControl {
  owner: 'being' | 'user';
  revision: number;
  sessionId: string;
  sceneId: string;
  events: { id: string; runId: string; action: 'take' | 'release' | 'steer' | 'stop'; actor: 'being' | 'user';
    state: 'saved' | 'sending' | 'submitted' | 'unconfirmed' | 'rejected' | 'confirmed'; at: number; detail?: string }[];
}

export type WorkScheduleCondition =
  | { kind: 'task'; taskId: string; planVersion: number }
  | { kind: 'decision'; questionId: string; version: number }
  | { kind: 'material'; taskId: string; materialId: string; version: number };

export interface WorkSchedule {
  version: number;
  kind: 'reminder' | 'review' | 'run';
  at: number;
  timeZone: string;
  intervalMs?: number;
  until?: number;
  cancelled?: boolean;
  projectId?: string;
  directory?: string;
  condition?: WorkScheduleCondition;
}

export interface WorkScheduleReceipt {
  registrations: { version: number; at: number; hostPid: number; state: 'registered' | 'cancelled' }[];
  periods: { version: number; period: number; at: number; hostPid?: number; requestId?: string; reason?: string;
    runId?: string; sessionId?: string; directory?: string; projectId?: string; planVersion?: number; input?: string; materialVersions?: { id: string; at: number }[];
    state: 'checking' | 'started' | 'ended' | 'notified' | 'notification_unconfirmed' | 'failed' | 'skipped' }[];
}

export interface WorkDelegation {
  id: string;
  source: WorkChatSource;
  taskId?: string;
  step: { id: string; scope: 'whole' | 'step' | 'temporary'; outcome: string; boundary: string; criteria: string[] };
  authorization: { quote: string; effect: 'draft' | 'local'; at: number; withdrawnAt?: number };
  basis: { planVersion?: number; materialVersions: { id: string; at: number }[] };
  status: 'accepted' | 'starting' | 'running' | 'unconfirmed' | 'blocked' | 'delivered' | 'failed' | 'returned';
  next: { actor: 'being' | 'user' | 'executor'; detail: string; at: number };
  attempt?: WorkExecutionAttempt;
  previousAttempts?: WorkExecutionAttempt[];
  pausedAt?: number;
  control?: WorkExecutionControl;
  schedule?: WorkSchedule;
  scheduleProposal?: { id: string; schedule: WorkSchedule; source: WorkChatSource };
  scheduleReceipt?: WorkScheduleReceipt;
  scheduleError?: string;
  scheduleMaySurviveExit?: boolean;
  decision?: WorkDecisionQuestion;
  pastDecisions?: WorkDecisionQuestion[];
  previousDeliveries?: NonNullable<WorkDelegation['delivery']>[];
  delivery?: { text: string; missing: string[]; at: number; resultId?: string };
}
