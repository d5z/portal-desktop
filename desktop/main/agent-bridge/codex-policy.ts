import type { ExecutorPermission, WorkRunPolicy } from '../../shared/work/executor';
import { t } from '../locales/subagent';
import { AgentError } from './protocol';

export const codexWorkSandbox = {
  type: 'workspaceWrite',
  writableRoots: [],
  networkAccess: false,
  excludeTmpdirEnvVar: false,
  excludeSlashTmp: false,
} as const;

export function codexPolicy(permission: ExecutorPermission) {
  const review = permission === 'auto-review';
  const full = permission === 'follow' || permission === 'full-access';
  if (!full && !review && permission !== 'ask')
    throw new AgentError(t('invalidCodexPermissions'), 400);
  const approvalPolicy = full ? 'never' : 'on-request';
  const approvalsReviewer = full ? undefined : review ? 'auto_review' : 'user';
  const sandboxPolicy = full
    ? { type: 'dangerFullAccess' }
    : review
      ? codexWorkSandbox
      : { type: 'readOnly', networkAccess: false };
  const runPolicy: WorkRunPolicy = {
    ...(permission === 'follow' && { inheritedFrom: 'Being' }),
    approvalPolicy,
    reviewer: full ? 'none' : review ? 'automatic' : 'manual',
    sandbox: full ? 'danger-full-access' : review ? 'workspace-write' : 'read-only',
    networkAccess: full,
  };
  return { approvalPolicy, approvalsReviewer, sandboxPolicy, runPolicy };
}
