import { t } from '../locales/chat';
import type { ClientCommandRequest } from '../../shared/capabilities/types';
import type { Invocation } from '../capabilities/runtime';
import type { ResourceAccess } from '../portal/resource-access';
import type { AccessDuration, ToolApprovalView, PermissionMode } from '../../shared/security';

export interface ApprovalPrompt {
  title: string;
  message: string;
  detail: string;
  preview?: string;
  sceneId?: string;
  turnId?: string;
  taskTitle?: string;
  workItemId?: string;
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
  // Host callbacks stay with the pending request and never cross IPC.
  location?: ToolApprovalView['location'];
  duration?(value: AccessDuration): void;
  allowTurn?(): void;
  followsPortal?(): boolean;
  livePermissionMode?: boolean;
  focusDialog?: boolean;
}
function escapeControls(detail: string) {
  return detail.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, (c) =>
    c === '\n' || c === '\t' ? c : '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}
export function checkedTaskId(taskId: unknown) {
  if (taskId == null) return undefined;
  if (typeof taskId !== 'string' || !/^sub_[a-zA-Z0-9_-]{1,160}$/.test(taskId))
    throw new Error(t('invalidToolApprovalRequest'));
  return taskId;
}
/** Keep explicit decisions scoped to the displayed call. */
export class ToolApproval {
  constructor(
    private mode: () => PermissionMode,
    private prompt: (input: ApprovalPrompt) => Promise<boolean>,
    private canExecute: () => boolean = () => true,
    private superviseTask: () => boolean = () => false,
  ) {}

  executionPolicy(task: string) {
    const taskId = checkedTaskId(task || undefined);
    return {
      fullAccess: this.fullAccess(this.followsPortal(taskId)),
      allowExec: this.canExecute(),
    };
  }

  async request(
    request: ClientCommandRequest,
    signal: AbortSignal,
    resources?: ResourceAccess,
  ): Promise<string> {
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
    if (value.tool === 'portal_exec' && (typeof command !== 'string' || !command.trim()))
      throw new Error(t('invalidToolApprovalRequest'));
    const processInput = value.tool === 'portal_process' && value.arguments.action === 'write';
    const executes = command !== undefined || processInput;
    if (executes && !this.canExecute()) throw new Error(t('executionDisabled'));
    const taskId = checkedTaskId(value.taskId ?? value.managedTask);
    // Display limits apply only to a human review, never to an automatic decision.
    if (this.fullAccess(this.followsPortal(taskId))) return 'allow-once';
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
    const prompt: ApprovalPrompt = {
      command: command === undefined ? undefined : escapeControls(command),
      workspace: escapeControls(value.workspace),
      timeoutSeconds:
        typeof value.arguments.timeout_secs === 'number' ? value.arguments.timeout_secs : undefined,
      isolation,
      conversation: request.sceneId
        ? { endpoint: request.endpoint, sceneId: request.sceneId }
        : undefined,
      sceneId: request.sceneId,
      taskId,
      reason: typeof value.reason === 'string' ? value.reason : undefined,
      title: t('toolApproval'),
      tool: value.tool,
      message: t('allowToolToRunThisOperation', { tool: value.tool }),
      detail: isolation + detail,
      signal,
    };
    if (resources && value.location) {
      const diff = value.arguments.diff;
      if (typeof diff?.before === 'string' && typeof diff.after === 'string')
        prompt.preview = t('changePreview', { before: diff.before, after: diff.after });
      return resources.authorize(value.location, prompt, !!taskId && this.superviseTask());
    }
    const allowed = await this.confirm(prompt);
    if (executes && allowed && !this.canExecute()) throw new Error(t('executionDisabled'));
    return allowed ? 'allow-once' : 'deny';
  }

  followsPortal(taskId?: string) {
    return !taskId || this.mode() === 'full-access' || !this.superviseTask();
  }

  fullAccess(followsPortal: boolean) {
    return followsPortal && this.mode() === 'full-access';
  }

  // The host resolves inheritance. Tool names and request fields cannot grant permission.
  async confirm(
    input: ApprovalPrompt & Pick<Invocation, 'describeChange'>,
    inherit?: boolean,
  ): Promise<boolean> {
    const { signal } = input;
    if (signal.aborted) throw new Error(t('approvalCancelled'));
    const followsPortal = () => inherit ?? this.followsPortal(input.taskId);
    const livePermissionMode = inherit !== false;
    if (this.fullAccess(livePermissionMode)) return true;
    const pinnedMode = livePermissionMode ? undefined : this.mode();
    // Resolve display data only for a human decision. Never send the resolver over IPC.
    const { describeChange, ...prompt } = input;
    if (describeChange) {
      const { message, preview } = await describeChange();
      prompt.message = message;
      prompt.preview = preview;
    }
    const allowed = await this.prompt({
      ...prompt,
      followsPortal,
      livePermissionMode,
      detail: escapeControls(input.detail),
      ...(prompt.preview && { preview: escapeControls(prompt.preview) }),
    });
    if (signal.aborted) throw new Error(t('approvalCancelled'));
    if (pinnedMode && this.mode() !== pinnedMode) throw new Error(t('approvalExpired'));
    return allowed;
  }
}
