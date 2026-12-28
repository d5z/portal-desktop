import { t } from '../locales/chat';
import type { ClientCommandRequest } from '../../shared/capabilities/types';
import type { PermissionMode } from '../../shared/security';

export interface ApprovalPrompt {
  title: string;
  message: string;
  detail: string;
  preview?: string;
  sceneId?: string;
  turnId?: string;
  taskTitle?: string;
  tool?: string;
  taskId?: string;
  reason?: string;
  signal: AbortSignal;
  command?: string;
  workspace?: string;
  timeoutSeconds?: number;
  isolation?: string;
  conversation?: { endpoint: string; sceneId: string };
  scope?: 'turn';
  // Supplied only by the native computer capability. Never forwarded over IPC.
  computer?: { allowTurn?(): void; followsPortal(): boolean };
  allowOnFullAccess?: boolean;
  livePermissionMode?: boolean;
  focusDialog?: boolean;
}
function escapeControls(detail: string) {
  return detail.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, (c) =>
    c === '\n' || c === '\t' ? c : '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}
/** Keep explicit decisions scoped to the displayed call. */
export class ToolApproval {
  constructor(
    private mode: () => PermissionMode,
    private prompt: (input: ApprovalPrompt) => Promise<boolean>,
    private canExecute: () => boolean = () => true,
  ) {}

  async request(request: ClientCommandRequest, signal: AbortSignal): Promise<string> {
    const mode = this.mode();
    if (signal.aborted) throw new Error(t('approvalCancelled'));
    const value = JSON.parse(request.args);
    if (
      !value ||
      typeof value.tool !== 'string' ||
      !/^[a-zA-Z0-9_.:-]{1,128}$/.test(value.tool) ||
      typeof value.workspace !== 'string' ||
      !value.arguments ||
      Array.isArray(value.arguments) ||
      typeof value.arguments !== 'object'
    ) {
      throw new Error(t('invalidToolApprovalRequest'));
    }
    const command = value.tool === 'portal_exec' ? value.arguments.command : undefined;
    if (value.tool === 'portal_exec') {
      if (typeof command !== 'string' || !command.trim())
        throw new Error(t('invalidToolApprovalRequest'));
      if (!this.canExecute()) throw new Error(t('executionDisabled'));
    }
    // Desktop Portal can ask even for an ordinary sandbox command. Task and
    // resource reviews have their own grants and must keep their own decision.
    const allowOnFullAccess =
      command !== undefined &&
      (value.isolation === 'windows-lpac-offline' ||
        value.isolation === 'macos-seatbelt-offline') &&
      (value.arguments.sandbox_permissions ?? 'use_default') === 'use_default' &&
      value.taskId == null &&
      value.managedTask == null &&
      value.sandbox == null &&
      value.taskSandbox == null &&
      !value.scopedOperation &&
      !value.confirmReplacement;
    const detail = JSON.stringify(
      {
        tool: value.tool,
        arguments: value.arguments,
        workspace: value.workspace,
        isolation: value.isolation ?? 'host-tool',
        target: value.target,
        destination: value.destination,
        reason: value.reason,
        endpoint: request.endpoint,
        scene: request.sceneId ?? null,
      },
      null,
      2,
    );
    if (detail.length > 20000) throw new Error(t('operationTooLong'));
    if (allowOnFullAccess && mode === 'full-access') return 'allow-once';
    const isolation =
      value.isolation === 'windows-lpac-offline'
        ? t('windowsSandbox')
        : value.isolation === 'macos-seatbelt-offline'
          ? t('macSandbox')
          : value.isolation === 'file-scope'
            ? t('fileAccess')
            : value.isolation === 'public-web-read'
              ? t('webAccess')
              : t('localTool');
    const decision = await this.decide(
      {
        command: command === undefined ? undefined : escapeControls(command),
        workspace: escapeControls(value.workspace),
        timeoutSeconds:
          typeof value.arguments.timeout_secs === 'number'
            ? value.arguments.timeout_secs
            : undefined,
        isolation,
        conversation: request.sceneId
          ? { endpoint: request.endpoint, sceneId: request.sceneId }
          : undefined,
        sceneId: request.sceneId,
        taskId:
          typeof value.taskId === 'string' && /^sub_[a-zA-Z0-9_-]{1,160}$/.test(value.taskId)
            ? value.taskId
            : undefined,
        reason: typeof value.reason === 'string' ? value.reason : undefined,
        title: t('toolApproval'),
        tool: value.tool,
        message: t('allowToolToRunThisOperation', { tool: value.tool }),
        detail: isolation + detail,
        signal,
        allowOnFullAccess,
        livePermissionMode: allowOnFullAccess || value.livePermissionMode === true,
      },
      mode,
    );
    if (command !== undefined && decision === 'allow-once' && !this.canExecute())
      throw new Error(t('executionDisabled'));
    return decision;
  }

  async confirm(input: ApprovalPrompt): Promise<boolean> {
    const decision = await this.decide(input, this.mode());
    return decision === 'allow-once';
  }

  private async decide(input: ApprovalPrompt, mode: PermissionMode) {
    const { signal, livePermissionMode } = input;
    if (signal.aborted) throw new Error(t('approvalCancelled'));
    const allowed = await this.prompt({
      ...input,
      detail: escapeControls(input.detail),
      ...(input.preview && { preview: escapeControls(input.preview) }),
    });
    if (signal.aborted) throw new Error(t('approvalCancelled'));
    if (!livePermissionMode && this.mode() !== mode) throw new Error(t('approvalExpired'));
    return allowed ? 'allow-once' : 'deny';
  }
}
