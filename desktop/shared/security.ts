import { t } from './locales/common';
export const computerTool = 'portal_computer';
export const workTool = 'portal_work';
export type PermissionMode = 'supervised' | 'full-access';
export const defaultPermissionMode: PermissionMode = 'supervised';
export type AccessDuration = 'request' | 'task' | 'always';
export type LocationLevel = 'read' | 'write' | 'execute';
export interface LocationGrant {
  id: string;
  path: string;
  folder: boolean;
  level: LocationLevel;
}
export type LocationChange =
  { pick: 'file' | 'folder'; level: 'read' | 'write' } | { id: string; level?: 'read' | 'write' };
export interface ToolApprovalView {
  location?: Omit<LocationGrant, 'id'> & { temporaryScope?: 'turn' | 'once' };
  id: string;
  title: string;
  message: string;
  detail: string;
  preview?: string;
  command?: string;
  workspace?: string;
  timeoutSeconds?: number;
  isolation?: string;
  conversation?: { endpoint: string; sceneId: string };
  scope?: 'turn';
  canAllowTurn?: boolean;
  allowOnFullAccess?: boolean;
  sceneId?: string;
  turnId?: string;
  taskTitle?: string;
  tool?: string;
  taskId?: string;
  reason?: string;
  requestedAt: number;
  scopeChanged?: boolean;
  livePermissionMode?: boolean;
  focusDialog?: boolean;
}
export function permissionMode(value: unknown = defaultPermissionMode): PermissionMode {
  if (value === 'auto-review' || value === 'read-only') return 'supervised';
  if (value === 'supervised' || value === 'full-access') return value;
  throw new Error(t('invalidComputerPermission'));
}
