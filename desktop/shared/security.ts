import { t } from './locales/common';
export type PermissionMode = 'supervised' | 'full-access';
export const defaultPermissionMode: PermissionMode = 'full-access';
export interface ToolApprovalView {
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
