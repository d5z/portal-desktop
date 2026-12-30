import type { CapabilityPlan, InvocationContext } from './runtime';
import type { ToolApproval } from '../chat/tool-approval';
import { t } from '../locales/chat';

export async function authorizeCapability(
  request: InvocationContext,
  plan: CapabilityPlan,
  toolApproval: ToolApproval,
  settings: { allowExec: boolean },
) {
  if (plan.effect === 'discover') return;
  if (plan.effect === 'execute' && (!plan.allowExec || !settings.allowExec))
    throw new Error(t('executionDisabled'));
  if (plan.businessConfirmation === 'domain')
    return toolApproval.fullAccess(toolApproval.followsPortal(request.taskId))
      ? ('full-access' as const)
      : undefined;
  if (plan.businessConfirmation || plan.scheduling) return;
  if (plan.effect === 'read' && plan.readApproval?.requested) return;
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
    workItemId: plan.readApproval?.itemId,
    describeChange: plan.describeChange,
    message:
      plan.readApproval?.message ??
      t('allowToolToRunThisOperation', { tool: plan.operation || tool }),
    detail,
    sceneId: request.sceneId,
    taskId: request.taskId,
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
