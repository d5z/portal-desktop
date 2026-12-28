import type { PermissionMode } from '../../shared/security';
import type { CapabilityPlan, InvocationContext } from './runtime';
import type { ToolApproval } from '../chat/tool-approval';
import { t } from '../locales/chat';

export async function authorizeCapability(
  request: InvocationContext,
  plan: CapabilityPlan,
  toolApproval: ToolApproval,
  settings: { allowExec: boolean; permissionMode: PermissionMode; liveComputerMode?: boolean },
) {
  if (plan.effect === 'discover') return;
  if (plan.effect === 'execute' && (!plan.allowExec || !settings.allowExec))
    throw new Error(t('executionDisabled'));
  const supervised = settings.permissionMode === 'supervised';
  if (plan.businessConfirmation === 'domain') {
    // A card saves the device setting without restarting Portal. Main chat
    // still carries its startup mode, while tasks can have stricter policies.
    const live =
      settings.liveComputerMode && plan.capability === 'computer' && request.caller === 'heart';
    return !supervised && (!plan.supervised || live) ? ('full-access' as const) : undefined;
  }
  if (!supervised && !plan.supervised) return;
  if (supervised && plan.businessConfirmation) return;
  const { tool } = plan;
  const detail = JSON.stringify(
    {
      capability: plan.capability,
      operation: plan.operation,
      effect: plan.effect,
      scene: request.sceneId,
      input: plan.input,
    },
    null,
    2,
  );
  const allowed = await toolApproval.confirm({
    tool,
    title: t('toolApproval'),
    message: t('allowToolToRunThisOperation', { tool: plan.operation || tool }),
    detail,
    sceneId: request.sceneId,
    signal: request.signal,
    conversation: request.sceneId
      ? { endpoint: request.endpoint, sceneId: request.sceneId }
      : undefined,
  });
  if (!allowed)
    throw new Error(
      JSON.stringify({ error: 'approval_denied', operation: plan.operation, retryable: false }),
    );
}
