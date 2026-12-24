import { t } from '../locales/chat';
import { t as workText } from '../../shared/locales/work';
import { workOperationDescription } from '../work/commands';
import type { ClientCommandRequest } from '../../shared/capabilities/types';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { websiteOrigin } from '../../shared/devices';
import { approvalControls } from '../../shared/security';
import type {
  FileGrantScope,
  NamedOperation,
  FileSelections,
  FileApprovalItem,
  ToolApprovalView,
} from '../../shared/security';

export type ApprovalResult = boolean | 'always' | FileSelections | NamedOperation;
export function approvalRange(scene: string | undefined, resource: unknown) {
  return createHash('sha256')
    .update(JSON.stringify([scene, resource]))
    .digest('hex')
    .slice(0, 16);
}

export interface ApprovalPrompt {
  sceneId?: string;
  turnId?: string;
  taskTitle?: string;
  tool?: string;
  taskId?: string;
  reason?: string;
  command?: string;
  workspace?: string;
  timeoutSeconds?: number;
  isolation?: string;
  conversation?: { endpoint: string; sceneId: string };
  // Supplied only by the native computer capability. Never forwarded over IPC.
  computer?: { allowTurn?(): void; followsPortal(): boolean };
  livePermissionMode?: boolean;
  diagnostics?: {
    operation: string;
    task?: string;
    range?: string;
    request?: string;
    resumed?: boolean;
    reason: string;
  };
  native?: import('../portal/native-task').NativeTask;
  media?: {
    submission: string;
    view: NonNullable<ToolApprovalView['media']>;
    recheck(): Promise<void>;
    current(): void;
    phase?:
      'checking' | 'opening' | 'armed' | 'recording' | import('../../shared/devices').MediaStatus;
    bytes?: Uint8Array<ArrayBuffer>;
  };
  items?: FileApprovalItem[];
  remember?: FileGrantScope;
  workGrant?: ToolApprovalView['workGrant'];
  title: string;
  message: string;
  detail: string;
  signal: AbortSignal;
  confirmOnFullAccess?: boolean;
  scope?: ToolApprovalView['scope'];
  operationLabel?: string;
  removal?: ToolApprovalView['removal'];
  resumable?: boolean;
  localTool?: boolean;
  focusDialog?: boolean;
}

export function isFileWrite(tool: unknown) {
  return tool === 'portal_file_write' || tool === 'portal_file_edit';
}

/** Keep explicit decisions scoped to the displayed call. */
export class ToolApproval {
  private prompts = Promise.resolve();
  constructor(
    private prompt: (input: ApprovalPrompt) => Promise<ApprovalResult>,
    private onEnqueue?: () => void,
  ) {}

  async request(
    request: ClientCommandRequest,
    signal: AbortSignal,
    sandbox?: string,
  ): Promise<string> {
    if (signal.aborted) throw new Error(t('approvalCancelled'));
    const value = JSON.parse(request.args);
    // Stable correlation without logging a command, path, prompt or endpoint.
    const boundary = value?.taskSandbox?.boundary;
    const diagnostics: ApprovalPrompt['diagnostics'] = {
      operation: Array.isArray(value?.items)
        ? 'file-batch'
        : typeof value?.tool === 'string' && /^portal_[a-z_]+$/.test(value.tool)
          ? value.tool
          : 'external',
      task:
        typeof (value?.taskId ?? value?.managedTask) === 'string' &&
        /^sub_[0-9a-f-]+$/.test(value.taskId ?? value.managedTask)
          ? (value.taskId ?? value.managedTask)
          : undefined,
      request:
        typeof value?.requestId === 'string' && /^[0-9a-f-]{36}$/.test(value.requestId)
          ? value.requestId
          : undefined,
      resumed: value?.resumed === true,
      range: approvalRange(
        request.sceneId,
        boundary ?? [value?.workspace, value?.target, value?.destination],
      ),
      reason: sandbox
        ? 'no-matching-offline-grant'
        : value?.confirmReplacement
          ? 'replacement'
          : value?.destination
            ? 'copy'
            : value?.taskId
              ? 'file-review'
              : 'operation-review',
    };
    if (value?.items === undefined) {
      const prompt = this.parse(request, signal, value);
      prompt.sceneId = request.sceneId;
      prompt.conversation = request.sceneId
        ? { endpoint: request.endpoint, sceneId: request.sceneId }
        : undefined;
      prompt.taskId = diagnostics.task;
      prompt.tool = value.tool;
      prompt.reason = typeof value.reason === 'string' ? value.reason : undefined;
      if (value.tool === 'portal_exec' && typeof value.arguments.command === 'string') {
        prompt.command = value.arguments.command;
        prompt.workspace = value.workspace;
        prompt.timeoutSeconds =
          typeof value.arguments.timeout_secs === 'number'
            ? value.arguments.timeout_secs
            : undefined;
      }
      prompt.diagnostics = diagnostics;
      if (sandbox) {
        prompt.workGrant = 'sandbox';
        prompt.remember = undefined;
        prompt.title = t('shellWorkAccess');
        prompt.message = t('offlineTask');
        prompt.detail = sandbox;
        prompt.scope = 'task';
        prompt.focusDialog = true;
      } else if (prompt.scope === 'operation' && typeof value.operationLabel === 'string') {
        prompt.operationLabel = value.operationLabel;
      }
      return this.decide(prompt);
    }
    if (
      !Array.isArray(value.items) ||
      value.items.length < 2 ||
      value.tool !== undefined ||
      value.taskRead ||
      value.localOperation != null ||
      value.scopedOperation
    )
      throw new Error(t('invalidToolApprovalRequest'));
    const ids = new Set<string>();
    const items: FileApprovalItem[] = [];
    for (const item of value.items) {
      if (
        !item ||
        ids.has(item.requestId) ||
        ![
          'portal_file_read',
          'portal_file_list',
          'portal_search',
          'portal_file_write',
          'portal_file_edit',
          'portal_file_copy',
        ].includes(item.tool) ||
        item.taskRead ||
        item.localOperation != null ||
        item.scopedOperation ||
        item.confirmReplacement ||
        (item.tool === 'portal_file_copy'
          ? value.resumed !== true ||
            !!sandbox ||
            item.rememberPath != null ||
            typeof item.destination !== 'string' ||
            !path.isAbsolute(item.destination) ||
            typeof item.target !== 'string' ||
            !path.isAbsolute(item.target)
          : item.destination != null) ||
        item.chatSource != null ||
        item.livePermissionMode
      )
        throw new Error(t('invalidToolApprovalRequest'));
      const prompt = this.parse(request, signal, {
        tool: item.tool,
        arguments: item.arguments,
        requestId: item.requestId,
        target: item.target,
        destination: item.destination,
        rememberPath: item.rememberPath,
        isolation: 'file-scope',
        taskId: value.taskId,
        workspace: value.workspace,
        revision: value.revision,
      });
      if (!prompt.resumable) throw new Error(t('invalidToolApprovalRequest'));
      ids.add(item.requestId);
      items.push({
        id: item.requestId,
        message: prompt.message,
        detail: prompt.detail,
        remember: prompt.remember,
      });
    }
    return this.decide({
      title: sandbox ? t('shellWorkAccess') : t('taskOperation', { id: value.taskId }),
      diagnostics,
      message: t(sandbox ? 'offlineTask' : 'batchFileAccess'),
      detail: sandbox ?? '',
      workGrant: sandbox ? 'sandbox' : undefined,
      signal,
      focusDialog: true,
      resumable: true,
      items,
    });
  }

  private parse(
    request: ClientCommandRequest,
    signal: AbortSignal,
    value: ReturnType<typeof JSON.parse>,
  ): ApprovalPrompt {
    if (
      !value ||
      value.livePermissionMode === true ||
      (value.tool === 'portal_exec' &&
        value.arguments?.sandbox_permissions !== undefined &&
        value.arguments.sandbox_permissions !== 'use_default') ||
      typeof value.tool !== 'string' ||
      !/^[a-zA-Z0-9_.:-]{1,128}$/.test(value.tool) ||
      typeof value.workspace !== 'string' ||
      !value.arguments ||
      Array.isArray(value.arguments) ||
      typeof value.arguments !== 'object'
    ) {
      throw new Error(t('invalidToolApprovalRequest'));
    }
    const retry = value.tool === 'portal_subagent_control' && value.arguments.action === 'retry';
    const replacement = value.confirmReplacement === true;
    if (
      (value.confirmReplacement !== undefined && typeof value.confirmReplacement !== 'boolean') ||
      (replacement &&
        (value.isolation !== 'file-scope' ||
          typeof value.target !== 'string' ||
          !value.target ||
          !isFileWrite(value.tool) ||
          value.destination != null ||
          [value.arguments.create_only, value.arguments.append].some(
            (flag) => flag === true || flag === 'true',
          )))
    )
      throw new Error(t('invalidToolApprovalRequest'));
    const resumable = value.requestId !== undefined;
    const local = value.localOperation;
    if (
      local != null &&
      (value.isolation !== 'host-tool' ||
        value.tool.replaceAll('-', '_').startsWith('portal_') ||
        (local.kind !== 'kit' && local.kind !== 'custom') ||
        ![local.app, local.operation].every(
          (name) => typeof name === 'string' && name.trim() && !/[\r\n]/.test(name),
        ) ||
        typeof local.description !== 'string')
    )
      throw new Error(t('invalidToolApprovalRequest'));
    const fileReview =
      isFileWrite(value.tool) ||
      (value.tool === 'portal_file_copy' &&
        typeof value.destination === 'string' &&
        !!value.destination) ||
      ['portal_file_read', 'portal_file_list', 'portal_search'].includes(value.tool);
    if (
      resumable &&
      (typeof value.requestId !== 'string' ||
        !value.requestId ||
        typeof value.taskId !== 'string' ||
        !value.taskId ||
        !Number.isSafeInteger(value.revision) ||
        value.revision < 0 ||
        !fileReview ||
        value.isolation !== 'file-scope' ||
        typeof value.target !== 'string' ||
        !value.target ||
        value.target !== value.arguments.path)
    )
      throw new Error(t('invalidToolApprovalRequest'));
    const source = value.chatSource;
    if (
      source != null &&
      (typeof source.summary !== 'string' || !source.summary || typeof source.manual !== 'boolean')
    )
      throw new Error(t('invalidToolApprovalRequest'));
    // Only the engine can offer both lifetimes for a verified operation.
    const scoped = value.scopedOperation === true;
    if (
      scoped &&
      (!request.sceneId ||
        resumable ||
        retry ||
        replacement ||
        value.fileAccess != null ||
        value.rememberPath != null ||
        value.destination != null ||
        (!source && !value.managedTask) ||
        !!local === (value.taskRead === true))
    )
      throw new Error(t('invalidToolApprovalRequest'));
    if (value.isolation === 'public-site-read') {
      const { origin } = value.arguments;
      if (
        value.tool !== 'portal_web_fetch' ||
        !request.sceneId ||
        resumable ||
        (!source && !value.managedTask) ||
        typeof origin !== 'string' ||
        websiteOrigin(origin) !== origin ||
        Object.keys(value.arguments).length !== 1
      )
        throw new Error(t('invalidToolApprovalRequest'));
      return {
        title: source
          ? t(source.manual ? 'selectChatSource' : 'submittedChatSource', {
              summary: source.summary,
            })
          : t('toolApproval'),
        message: t('readPublicSite'),
        detail: origin,
        scope: 'website',
        focusDialog: true,
        signal,
      };
    }
    if (value.fileAccess != null) {
      const read =
        value.fileAccess === 'read' && ['portal_file_read', 'portal_search'].includes(value.tool);
      const edit =
        value.fileAccess === 'edit' &&
        isFileWrite(value.tool) &&
        value.arguments.create_only !== true;
      if (
        (!read && !edit) ||
        !source ||
        !request.sceneId ||
        resumable ||
        replacement ||
        value.isolation !== 'file-scope' ||
        value.destination != null ||
        value.sandbox != null ||
        value.rememberPath != null ||
        value.taskRead ||
        typeof value.target !== 'string' ||
        !path.isAbsolute(value.target) ||
        !Number.isSafeInteger(value.resourceRevision)
      )
        throw new Error(t('invalidToolApprovalRequest'));
      return {
        title: t(source.manual ? 'selectChatSource' : 'submittedChatSource', {
          summary: source.summary,
        }),
        message: t(read ? 'reviewFileRead' : 'reviewFileEdit'),
        detail: value.target,
        signal,
        scope: 'resource',
        confirmOnFullAccess: source.manual && source.confirmRequest === true,
        focusDialog: true,
      };
    }
    if (value.taskRead === true) {
      const args = value.arguments;
      const web = value.tool === 'portal_web_fetch';
      const validRead = web
        ? value.isolation === 'public-web-read' &&
          typeof args.url === 'string' &&
          args.url &&
          Number.isSafeInteger(args.max_chars) &&
          args.max_chars > 0 &&
          Object.keys(args).length === 2
        : value.isolation === 'host-tool' &&
          ((value.tool === 'portal_work' && Object.keys(args).length === 2) ||
            (value.tool === 'portal_client' &&
              args.capability === 'work' &&
              Object.keys(args).length === 3)) &&
          (args.operation === 'task.get' || args.operation === 'goal.get') &&
          typeof args.id === 'string' &&
          /^[a-zA-Z0-9_][a-zA-Z0-9_-]*$/.test(args.id);
      if (
        !validRead ||
        resumable ||
        value.rememberPath != null ||
        (!scoped && (source?.manual !== false || value.managedTask != null))
      )
        throw new Error(t('invalidToolApprovalRequest'));
      const detail = web
        ? t('taskPageRange', { url: JSON.stringify(args.url), bytes: args.max_chars })
        : t(args.operation === 'goal.get' ? 'taskGoalRange' : 'taskWorkRange', { id: args.id });
      if (detail.length > 20000) throw new Error(t('operationTooLong'));
      return {
        title: source ? t('submittedChatSource', { summary: source.summary }) : t('toolApproval'),
        message: web
          ? t('readPublicPage')
          : args.operation === 'task.get'
            ? t('readWorkTask')
            : t('readWorkGoal'),
        detail,
        scope: scoped ? 'operation' : 'task',
        focusDialog: true,
        signal,
      };
    }
    const destination = value.tool === 'portal_file_copy' ? value.destination : value.target;
    const createOnly =
      value.isolation === 'file-scope' &&
      typeof destination === 'string' &&
      ((value.tool === 'portal_file_write' && value.arguments.create_only === true) ||
        value.tool === 'portal_file_copy');
    let remember: FileGrantScope | undefined;
    if (value.rememberPath != null) {
      const operation =
        value.tool === 'portal_file_write'
          ? createOnly
            ? 'create'
            : value.arguments.append === true
              ? 'append'
              : undefined
          : value.tool;
      if (
        !resumable ||
        replacement ||
        source ||
        value.destination != null ||
        !['create', 'append', 'portal_file_read', 'portal_file_list', 'portal_search'].includes(
          operation,
        ) ||
        typeof value.rememberPath !== 'string' ||
        !path.isAbsolute(value.rememberPath) ||
        value.rememberPath !== (createOnly ? path.dirname(value.target) : value.target)
      )
        throw new Error(t('invalidToolApprovalRequest'));
      remember = { path: value.rememberPath, operation };
    }
    const work =
      value.isolation === 'host-tool' &&
      (value.tool === 'portal_work' ||
        (value.tool === 'portal_client' && value.arguments.capability === 'work') ||
        value.tool === 'portal_exec') &&
      typeof value.workOperation === 'string' &&
      workOperationDescription(value.workOperation);
    const message = () => {
      if (work) return t('allowWorkOperation', { operation: value.workOperation });
      if (retry) return workText('retryThisRun') + ' · ' + workText('retryRisk');
      if (local)
        return t(local.kind === 'kit' ? 'allowKitAction' : 'allowCustomAction', {
          app: local.app,
          operation: local.operation,
        });
      if (replacement) return t('confirmReplacement', { target: value.target });
      if (createOnly && value.tool === 'portal_file_copy' && typeof value.target === 'string')
        return t('allowCopying', { source: value.target, target: destination });
      if (createOnly) return t('allowNewFileOnly', { target: destination });
      if (value.isolation === 'file-scope' && typeof value.target === 'string') {
        const target = value.target;
        switch (value.tool) {
          case 'portal_file_read':
            return t('allowReading', { target });
          case 'portal_file_list':
            return t('allowListing', { target });
          case 'portal_search':
            return t('allowSearching', { target });
          case 'portal_file_write':
          case 'portal_file_edit':
            return t(value.arguments.append === true ? 'allowAppending' : 'confirmReplacement', {
              target,
            });
        }
      }
      return t('allowToolToRunThisOperation', { tool: value.tool });
    };
    const replacementDetails = () => {
      const args = value.arguments;
      // A digest and diff describe the guarded replacement, not a transform.
      // Keep both alongside the literal preview. Encoded and truncated requests
      // still show the full parameter block.
      const { diff, expected_sha256, ...literal } = args;
      const evidence =
        diff !== undefined || expected_sha256 !== undefined
          ? '\n\n' +
            t('replacementParameters', { args: JSON.stringify({ diff, expected_sha256 }, null, 2) })
          : '';
      if (
        value.tool === 'portal_file_write' &&
        typeof args.content === 'string' &&
        Object.keys(literal).every((key) => key === 'path' || key === 'content')
      )
        return t('replacementContent', { content: JSON.stringify(args.content) }) + evidence;
      if (
        value.tool === 'portal_file_edit' &&
        typeof args.old_text === 'string' &&
        typeof args.new_text === 'string' &&
        Object.keys(literal).every(
          (key) => key === 'path' || key === 'old_text' || key === 'new_text',
        )
      )
        return (
          t('replacementEdit', {
            before: JSON.stringify(args.old_text),
            after: JSON.stringify(args.new_text),
          }) + evidence
        );
      return t('replacementParameters', { args: JSON.stringify(args, null, 2) });
    };
    const detail = replacement
      ? replacementDetails()
      : [
          t('operationTool', { tool: value.tool }),
          local && t('operationDescription', { description: JSON.stringify(local.description) }),
          t('operationWorkspace', { path: JSON.stringify(value.workspace) }),
          value.target != null && t('operationTarget', { target: JSON.stringify(value.target) }),
          value.destination != null &&
            t('operationDestination', { path: JSON.stringify(value.destination) }),
          t('operationArguments', { args: JSON.stringify(value.arguments, null, 2) }),
        ]
          .filter(Boolean)
          .join('\n');
    if (detail.length > 20000) throw new Error(t('operationTooLong'));
    return {
      title: source
        ? t(source.manual ? 'selectChatSource' : 'submittedChatSource', {
            summary: source.summary,
          })
        : resumable || (replacement && value.managedTask)
          ? t('taskOperation', { id: resumable ? value.taskId : value.managedTask })
          : t('toolApproval'),
      message: message(),
      scope: replacement ? 'replacement' : retry ? 'retry' : scoped ? 'operation' : undefined,
      confirmOnFullAccess: !local && !scoped && source?.manual && source.confirmRequest === true,
      localTool: !!local,
      focusDialog: retry || !!local || source?.manual === true || replacement || resumable,
      detail: work
        ? work + '\n\n' + detail
        : local || replacement
          ? detail
          : (value.isolation === 'windows-lpac-offline'
              ? t('windowsSandbox')
              : value.isolation === 'macos-seatbelt-offline'
                ? t('macSandbox')
                : value.isolation === 'file-scope'
                  ? t('fileAccess')
                  : value.isolation === 'public-web-read'
                    ? t('webAccess')
                    : t('localTool')) + detail,
      signal,
      resumable,
      remember,
    };
  }

  async confirm(input: ApprovalPrompt): Promise<boolean> {
    return (await this.decide(input)) === 'allow-once';
  }

  async confirmWork(input: ApprovalPrompt) {
    const result = await this.decide({ ...input, focusDialog: true });
    return result === 'allow-always'
      ? ('always' as const)
      : result === 'allow-once' || result === 'allow-task';
  }

  private async decide(input: ApprovalPrompt) {
    const { signal } = input;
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
      const display = (text: string) =>
        text.replace(
          /[\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,
          (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
        );
      const allowed = await this.prompt({
        ...input,
        items: input.items?.map((item) => ({
          ...item,
          message: display(item.message),
          detail: display(item.detail),
          remember: item.remember && { ...item.remember, path: display(item.remember.path) },
        })),
        remember: input.remember && { ...input.remember, path: display(input.remember.path) },
        command: input.command && display(input.command),
        workspace: input.workspace && display(input.workspace),
        title: display(input.title),
        message: display(input.message),
        detail: display(input.detail),
      });
      if (signal.aborted) throw new Error(t('approvalCancelled'));
      if (typeof allowed === 'object' && 'always' in allowed) {
        if (
          !input.operationLabel ||
          input.scope !== 'operation' ||
          !approvalControls(input).canSave
        )
          throw new Error(t('invalidToolApprovalRequest'));
        return JSON.stringify(allowed);
      }
      if (input.items || typeof allowed === 'object') {
        if (!input.items || typeof allowed !== 'object')
          throw new Error(t('invalidToolApprovalRequest'));
        if (
          input.workGrant === 'sandbox' &&
          !allowed.individual &&
          allowed.choices.length === input.items.length
        ) {
          if (allowed.choices.every((row) => row.choice === 'always')) return 'allow-always';
          if (allowed.choices.every((row) => row.choice === 'once')) return 'allow-task';
          if (allowed.choices.every((row) => row.choice === 'deny')) return 'deny';
        }
        return JSON.stringify(allowed.choices);
      }
      if (allowed === 'always') {
        if (!approvalControls(input).canSave) throw new Error(t('invalidToolApprovalRequest'));
        return 'allow-always';
      }
      if (!allowed) return 'deny';
      return input.scope === 'task' || input.scope === 'operation' || input.scope === 'website'
        ? 'allow-task'
        : 'allow-once';
    } finally {
      signal.removeEventListener('abort', abort);
      release();
    }
  }
}
