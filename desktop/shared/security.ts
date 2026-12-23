import { t } from './locales/common';
export type PermissionMode = 'supervised' | 'full-access';
// Local chat transport only. Never pass a plan handle to the upstream model.
export const permissionPlanHeader = 'X-Portal-Permission-Plan';

export interface StopReport {
  stopped?: number;
  unconfirmed?: number;
}
export interface AccessMode extends StopReport {
  scope: string;
  being: string;
  revision: number;
  full: boolean;
}
export type WorkspaceAccess = 'read' | 'edit';
export interface TaskWorkspaceChoice {
  key: string;
  path: string;
  rule: ResourceRule | null;
}
export interface WorkspaceSelection {
  path: string;
  object: string;
  revision: number;
}
export interface WorkspacePermission {
  dedicated?: boolean;
  revision: number;
  object: string;
  rule: WorkspaceAccess | 'ask' | 'deny_edit' | 'deny' | null;
}
export interface CopyDecision {
  number: number;
  save: boolean;
}
export type DeliveryReceipt =
  { delivery: 'saved'; target: string } | { delivery: 'cancelled' | 'conflict' };
export interface FileReview {
  onWorkBlockersChanged?(callback: () => void): () => void;
  waitingPermissions?(): Promise<WaitingPermission[]>;
  reviewPermission?(
    id: string,
    revision: number,
    copy?: CopyDecision,
  ): Promise<DeliveryReceipt | void>;
}
export interface WaitingPermission {
  copy?: { number: number; target: string } | null;
  id: string;
  task: string;
  target: string;
  destination?: string | null;
  tool?: string;
  append?: boolean;
  replace?: boolean;
  revision: number;
  approved: boolean;
  missing?: number;
}
export interface FileGrantScope {
  path: string;
  operation: 'create' | 'append' | 'portal_file_read' | 'portal_file_list' | 'portal_search';
}
export type FolderKind = 'workspace' | 'directory' | 'other';
export type ResourceRule = NonNullable<WorkspacePermission['rule']>;
export interface FileResource {
  dedicated?: boolean;
  id: string;
  path: string;
  kind: FolderKind;
  rule: ResourceRule | null;
  parent: ResourceRule | null;
  available: boolean;
}
export type WorkspaceCopyResult =
  'copied' | 'conflict' | 'restricted' | 'tooLarge' | 'failed' | 'unknown';
export interface WorkspaceInput {
  name: string;
  copy(): Promise<WorkspaceCopyResult>;
}
export type WorkAccess = 'read' | 'organize' | 'dispatch' | 'sandbox' | 'exact';
export interface WorkGrant {
  id: string;
  operation: WorkAccess;
  target: string;
  scene: string;
}
export interface LocalFilePermissions extends SavedFileGrants {
  workGrants?: WorkGrant[];
  resources: FileResource[];
  projectGrants?: {
    id: string;
    name: string;
    directory: string;
    goalId?: string;
    attach: boolean;
  }[];
}
export interface SavedOperation extends FileGrantScope {
  id: string;
  blocked: boolean;
  fallback: 'allow' | 'deny' | 'ask' | null;
  available: boolean;
  lastUsed: number | null;
  lastTask: string | null;
}
export interface SavedFileGrants {
  operations?: {
    id: string;
    tool: string | null;
    label?: string | null;
    origin: string | null;
    saved: number | null;
    limit: number;
  }[];
  revision: number;
  grants: SavedOperation[];
}
export type FileChoice = 'once' | 'always' | 'deny';
export interface FileApprovalItem {
  id: string;
  message: string;
  detail: string;
  remember?: FileGrantScope;
}
export interface FileSelections {
  individual: boolean;
  choices: { id: string; choice: FileChoice }[];
}
export const OPERATION_LABEL_LIMIT = 80;
export interface NamedOperation {
  always: string;
}
export type ApprovalAnswer =
  | boolean
  | 'allow-turn'
  | 'defer'
  | 'review-always'
  | 'back'
  | 'always'
  | FileSelections
  | NamedOperation;
export interface ToolApprovalView {
  native?: import('./devices').NativeView;
  media?: { source: import('./devices').MediaSource; appName: string };
  items?: FileApprovalItem[];
  selections?: FileSelections;
  operationLabel?: string;
  remember?: FileGrantScope;
  workGrant?: 'directory' | WorkAccess;
  confirming?: boolean;
  id: string;
  title: string;
  message: string;
  detail: string;
  command?: string;
  workspace?: string;
  timeoutSeconds?: number;
  isolation?: string;
  conversation?: { endpoint: string; sceneId: string };
  canAllowTurn?: boolean;
  sceneId?: string;
  turnId?: string;
  taskTitle?: string;
  tool?: string;
  taskId?: string;
  reason?: string;
  requestedAt: number;
  scopeChanged?: boolean;
  livePermissionMode?: boolean;
  removal?: { kind: 'scene' } | { kind: 'work'; count: number };
  scope?:
    | 'turn'
    | 'operation'
    | 'website'
    | 'task'
    | 'resource'
    | 'replacement'
    | 'send'
    | 'retry'
    | 'impact';
  expiresAt?: number;
  resumable?: boolean;
  localTool?: boolean;
  focusDialog?: boolean;
}
// The renderer and the answer validator must offer and accept the same choices.
// A shared sandbox grant belongs to the directory, not each file in the batch.
export function approvalControls(
  request: Pick<
    ToolApprovalView,
    'workGrant' | 'scope' | 'remember' | 'resumable' | 'items' | 'removal' | 'confirming'
  > & { native?: unknown; media?: unknown },
) {
  const { workGrant, scope, items } = request;
  const sandbox = workGrant === 'sandbox';
  const impact =
    !!request.removal ||
    scope === 'send' ||
    scope === 'replacement' ||
    scope === 'retry' ||
    scope === 'impact';
  const canSave =
    !impact &&
    (items
      ? sandbox || items.every((item) => !!item.remember)
      : !!workGrant ||
        scope === 'operation' ||
        scope === 'website' ||
        scope === 'resource' ||
        !!(request.resumable && request.remember));
  return {
    canSave,
    // Every ordinary prompt uses the same setting, independent of its grant lifetime.
    accessMode:
      !impact && !request.confirming && !request.native && !request.media && scope !== 'turn',
    kind: impact
      ? 'confirmation'
      : canSave || items || scope === 'task'
        ? 'task'
        : scope === 'turn'
          ? 'turn'
          : 'once',
  } as const;
}

// Leave room for execution and error delivery within the cloud's 120s tool budget.
export const MAX_CLIENT_RESPONSE_LENGTH = 256_000;
export const TOOL_APPROVAL_TIMEOUT_MS = 60_000;

export function permissionMode(value: unknown): PermissionMode {
  if (value === undefined || value === 'auto-review' || value === 'read-only') return 'supervised';
  if (value === 'supervised' || value === 'full-access') return value;
  throw new Error(t('invalidComputerPermission'));
}
