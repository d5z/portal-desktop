import { ToolApproval, type ApprovalPrompt } from '../../desktop/main/chat/tool-approval';
import type { WorkNetwork } from '../../desktop/main/work/network';
import type { PermissionMode } from '../../desktop/shared/security';

export function workApproval(
  mode: () => PermissionMode,
  prompt: (input: ApprovalPrompt) => Promise<boolean>,
): WorkNetwork['confirmCommand'] {
  const approval = new ToolApproval(mode, prompt);
  return (title, detail, signal, followsPortal, sceneId) =>
    approval.confirm({ title, message: title, detail, signal, sceneId }, followsPortal);
}
