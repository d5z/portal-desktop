import { t } from '../locales/subagent';
import { AgentError } from './protocol';

// Native “on request” approval is not Town's approval before every tool call.
export const externalApprovalNotice = () => t('approvalNotice');
export const externalExecNotice = () => t('executionNotice');
export const workExecutionDisabled = () => t('taskPermissionDisabled');
export function requireExternalExecution(
  mode: import('../../shared/security').PermissionMode,
  allowExec = true,
  enabled = true,
) {
  if (!enabled) throw new AgentError(workExecutionDisabled(), 403);
  if (!allowExec) throw new AgentError(externalExecNotice(), 409);
  if (mode !== 'full-access') throw new AgentError(externalApprovalNotice(), 409);
}
