import { t } from '../locales/subagent';
import type { PermissionMode } from '../../shared/security';
import type { ExecutorPermission } from '../../shared/work/executor';
import { AgentError } from './protocol';

// Native “on request” approval is not Town's approval before every tool call.
export const externalApprovalNotice = () => t('approvalNotice');
export const externalExecNotice = () => t('executionNotice');
export const workExecutionDisabled = () => t('taskPermissionDisabled');
export function followsPortal(choice: ExecutorPermission) {
  return choice === 'follow' || choice === 'full-access';
}
export function requireExternalExecution(mode: PermissionMode, allowExec = true, enabled = true) {
  if (!enabled) throw new AgentError(workExecutionDisabled(), 403);
  if (!allowExec) throw new AgentError(externalExecNotice(), 409);
  if (mode !== 'full-access') throw new AgentError(externalApprovalNotice(), 409);
}
