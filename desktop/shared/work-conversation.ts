import type { WorkChatSource, WorkRecordStatus } from './work';
import type { DeliveryContent } from './work-review';

export interface ConversationWorkBranch {
  id: string;
  title: string;
  source?: WorkChatSource;
  runId?: string;
  delegationId?: string;
  state: 'accepted' | 'starting' | 'queued' | 'running' | 'unconfirmed' | 'blocked' | 'delivered' | 'failed' | 'returned' | 'stopped' | 'ended';
  question?: { id: string; text: string };
}

export interface ConversationWork {
  id: string;
  title: string;
  taskId?: string;
  active: boolean;
  branches: ConversationWorkBranch[];
}

export interface WorkRecordPreview {
  id: string;
  kind: 'task' | 'project' | 'goal';
  title: string;
  state: WorkRecordStatus | 'archived';
  phase?: string;
  description?: string;
  related: { id: string; title: string }[];
  deliveries?: { id: string; name: string; versions: { id: string; number: number; adopted: boolean; staged: boolean }[] }[];
}
export type WorkPreviewContent = Exclude<DeliveryContent, { kind: 'reference' }>;

export interface WorkReferenceSummary {
  id: string;
  title: string;
  kind: WorkRecordPreview['kind'];
  project?: string;
}

export interface WorkReferenceIndex {
  titles: Record<string, string>;
  references: WorkReferenceSummary[];
}
