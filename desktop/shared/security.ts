import { t } from './locales/common';
export type PermissionMode = 'supervised' | 'full-access';
export interface ToolApprovalView {
  id: string;
  title: string;
  message: string;
  detail: string;
  command?: string;
  workspace?: string;
  timeoutSeconds?: number;
  isolation?: string;
  conversation?: { endpoint: string; sceneId: string };
  scope?: 'turn';
  expiresAt: number;
  livePermissionMode?: boolean;
  focusDialog?: boolean;
}
export function permissionMode(value: unknown): PermissionMode {
  if (value === undefined || value === 'auto-review' || value === 'read-only') return 'supervised';
  if (value === 'supervised' || value === 'full-access') return value;
  throw new Error(t('invalidComputerPermission'));
}
// Leave room for execution and error delivery within the cloud's 120s tool budget.
export const TOOL_APPROVAL_TIMEOUT_MS = 60_000;
