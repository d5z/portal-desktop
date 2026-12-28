import type { ExecutorPermission, WorkRunPolicy } from '../../shared/work/executor';
import { t } from '../locales/subagent';
import { followsPortal } from './permissions';
import { AgentError } from './protocol';

export type CodexThreadPolicy = {
  approvalPolicy?: string;
  approvalsReviewer?: string;
  sandbox?: {
    type: string;
    networkAccess?: boolean;
    writableRoots?: string[];
    excludeTmpdirEnvVar?: boolean;
    excludeSlashTmp?: boolean;
  };
};

export function codexPolicy(choice: ExecutorPermission) {
  const full = followsPortal(choice);
  const review = choice === 'auto-review';
  if (!full && !review && choice !== 'ask') throw new AgentError(t('invalidCodexPermissions'), 400);
  return {
    approvalPolicy: full ? 'never' : 'on-request',
    approvalsReviewer: full ? undefined : review ? 'auto_review' : 'user',
    sandbox: full ? 'danger-full-access' : review ? 'workspace-write' : 'read-only',
  } as const;
}

// Codex resolves the workspace's network, writable roots and temporary directories
// on start/resume. Reuse that policy for exactly the turn prepared on this thread.
export function verifyCodexPolicy(
  choice: ExecutorPermission,
  expected: ReturnType<typeof codexPolicy>,
  reported: CodexThreadPolicy,
) {
  const { approvalPolicy, approvalsReviewer, sandbox } = expected;
  const policy = reported?.sandbox;
  if (
    !policy ||
    reported.approvalPolicy !== approvalPolicy ||
    (approvalsReviewer && reported.approvalsReviewer !== approvalsReviewer)
  )
    return;
  if (sandbox === 'workspace-write') {
    if (
      policy.type !== 'workspaceWrite' ||
      typeof policy.networkAccess !== 'boolean' ||
      !Array.isArray(policy.writableRoots) ||
      !policy.writableRoots.every((root) => typeof root === 'string') ||
      typeof policy.excludeTmpdirEnvVar !== 'boolean' ||
      typeof policy.excludeSlashTmp !== 'boolean'
    )
      return;
  } else if (sandbox === 'read-only') {
    if (policy.type !== 'readOnly' || policy.networkAccess !== false) return;
  } else if (policy.type !== 'dangerFullAccess' || policy.networkAccess === false) return;

  const runPolicy: WorkRunPolicy = {
    ...(choice === 'follow' && { inheritedFrom: 'Being' }),
    approvalPolicy,
    reviewer:
      approvalsReviewer === 'auto_review' ? 'automatic' : approvalsReviewer ? 'manual' : 'none',
    sandbox,
    networkAccess: sandbox === 'danger-full-access' || policy.networkAccess === true,
  };
  const sandboxPolicy = sandbox === 'danger-full-access' ? { type: 'dangerFullAccess' } : policy;
  return { choice, approvalPolicy, approvalsReviewer, sandboxPolicy, runPolicy };
}

export type CodexTurnPermission = NonNullable<ReturnType<typeof verifyCodexPolicy>>;
