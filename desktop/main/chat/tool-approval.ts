import { t } from '../locales/chat';
import type { ClientCommandRequest } from './client-server';
import type { PermissionMode } from '../../shared/security';

export interface ApprovalPrompt {
  title: string;
  message: string;
  detail: string;
  signal: AbortSignal;
  command?: string;
  workspace?: string;
  timeoutSeconds?: number;
  isolation?: string;
  conversation?: { endpoint: string; sceneId: string };
  scope?: 'turn';
  livePermissionMode?: boolean;
  focusDialog?: boolean;
}
function escapeControls(detail: string) {
  return detail.replace(
    /[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,
    (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
  );
}
/** Keep explicit decisions scoped to the displayed call. */
export class ToolApproval {
  private prompts = Promise.resolve();
  constructor(
    private mode: () => PermissionMode,
    private prompt: (input: ApprovalPrompt) => Promise<boolean>,
    private onEnqueue?: () => void,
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
    const livePermissionMode = value.livePermissionMode === true;
    if (!livePermissionMode && mode !== 'supervised') throw new Error(t('permissionsChanged'));
    const detail = JSON.stringify(
      {
        tool: value.tool,
        arguments: value.arguments,
        workspace: value.workspace,
        isolation: value.isolation ?? 'host-tool',
        target: value.target,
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
    return this.decide(
      {
        command:
          value.tool === 'portal_exec' && typeof value.arguments.command === 'string'
            ? escapeControls(value.arguments.command)
            : undefined,
        workspace: escapeControls(value.workspace),
        timeoutSeconds:
          typeof value.arguments.timeout_secs === 'number'
            ? value.arguments.timeout_secs
            : undefined,
        isolation,
        conversation: request.sceneId
          ? { endpoint: request.endpoint, sceneId: request.sceneId }
          : undefined,
        title: t('toolApproval'),
        message: t('allowToolToRunThisOperation', { tool: value.tool }),
        detail: isolation + detail,
        signal,
        livePermissionMode,
      },
      mode,
    );
  }

  async confirm(input: ApprovalPrompt): Promise<boolean> {
    const decision = await this.decide(input, this.mode());
    return decision === 'allow-once' || decision === 'use-current-mode';
  }

  private async decide(input: ApprovalPrompt, mode: PermissionMode) {
    const { signal, livePermissionMode } = input;
    if (signal.aborted) throw new Error(t('approvalCancelled'));
    this.onEnqueue?.();
    // Parallel tool calls wait for their own consent instead of being denied
    // merely because a different operation currently owns the dialog.
    const previous = this.prompts;
    let release!: () => void;
    const turn = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Cancelling a queued request settles its caller immediately, while its slot
    // still waits for the active dialog before allowing later requests through.
    this.prompts = previous.then(() => turn);
    let abort!: () => void;
    const cancelled = new Promise<never>((_, reject) => {
      abort = () => reject(new Error(t('approvalCancelled')));
      signal.addEventListener('abort', abort, { once: true });
    });
    try {
      await Promise.race([previous, cancelled]);
      if (signal.aborted) throw new Error(t('approvalCancelled'));
      // Only queued requests follow a change of mode. Portal verifies the
      // signed setting itself. Never turn a mode change into a one-shot grant.
      const current = this.mode();
      if (livePermissionMode && current === 'full-access') return 'use-current-mode';
      if (!livePermissionMode && current !== mode) throw new Error(t('approvalExpired'));
      const allowed = await this.prompt({
        ...input,
        detail: escapeControls(input.detail),
      });
      if (signal.aborted) throw new Error(t('approvalCancelled'));
      if (!livePermissionMode && this.mode() !== mode) throw new Error(t('approvalExpired'));
      return allowed ? 'allow-once' : 'deny';
    } finally {
      signal.removeEventListener('abort', abort);
      release();
    }
  }
}
