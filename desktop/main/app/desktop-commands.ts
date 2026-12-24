import { ClientCapabilityRuntime, type ExecutionContext } from '../capabilities/runtime';
import { PortalComputer } from '../computer/capability';
import { computerDriver } from '../computer/native';
import { ComputerPreview } from '../computer/preview';
import { nativeResource } from './resources';
import { workCapability } from '../work/capability';
import { contextCapability } from '../chat/context-capability';
import { pluginCapability } from '../plugins/capability';
import { t } from '../locales/chat';
import { sendDesktopEvent } from './events';
import { app, powerMonitor, shell, type BrowserWindow } from 'electron';
import { authorizeCapability } from '../capabilities/policy';
import { trashFile } from '../chat/file-trash';
import path from 'node:path';

import { type ClientErrorLog } from './error-log';
import type { Exclusive } from './mutations';
import { windowPresentation } from './window-presentation';
import { type SettingsStore } from './settings';
import { type PluginRegistry } from '../plugins/registry';
import { ApprovalDialogs } from '../chat/approval-dialogs';
import { ClientContextReader } from '../chat/client-context';
import { ClientCommandServer, type HostCommands } from '../portal/client-server';
import { type ChatSessions } from '../chat/scene';
import { createSceneCapability } from '../chat/scene-commands';
import {
  approvalRange,
  isFileWrite,
  ToolApproval,
  type ApprovalPrompt,
} from '../chat/tool-approval';

import { reviewedWorkCommand, workOperation } from '../work/commands';
import type { ClientCommandRequest } from '../../shared/capabilities/types';
function validBoundary(
  value: unknown,
): value is import('../work/permissions').SandboxRequest['boundary'] {
  if (!value || typeof value !== 'object') return false;
  const fields = value as Record<string, unknown>;
  return (
    ['root', 'directory', 'rootObject', 'directoryObject'].every(
      (key) => typeof fields[key] === 'string' && fields[key],
    ) &&
    path.isAbsolute(String(fields.root)) &&
    path.isAbsolute(String(fields.directory))
  );
}

export async function createDesktopCommands(options: {
  deviceAction?(request: ClientCommandRequest, signal: AbortSignal): Promise<string>;
  callbackSubmission?(id: string, scene: string): object | undefined;
  bindCompletion?: import('../work/network').WorkNetwork['bindCompletion'];
  activeSubmission?(id: string, scene?: string, manual?: boolean): object | undefined;
  reviewWork?: import('../work/network').WorkNetwork['reviewWork'];
  sandboxActive?: import('../work/network').WorkNetwork['sandboxActive'];
  taskSandbox?: import('../work/network').WorkNetwork['taskSandbox'];
  projectSandbox?: import('../work/network').WorkNetwork['projectSandbox'];
  clientContext?: ClientContextReader;

  chatCacheScope?(endpoint: string): string;
  computerTurn(endpoint: string, sceneId: string): AbortSignal | undefined;
  superviseComputerTask(): boolean;
  approvalContext?(
    endpoint: string,
    taskId: string,
  ): Promise<Pick<ApprovalPrompt, 'taskTitle' | 'sceneId'>>;
  sceneContext(endpoint: string, sceneId: string, id: string): string;
  checkWorkdir(endpoint: string, args: string): Promise<string>;
  workContext?(
    id: string,
    signal: AbortSignal,
    sceneId?: string,
    workInput?: Record<string, unknown>,
  ): Promise<string>;
  homeWeb(args: string, signal: AbortSignal): Promise<string>;
  directory: string;
  store: SettingsStore;
  plugins: PluginRegistry;
  chatSessions?: ChatSessions;
  exclusive: Exclusive;
  closePluginSessions(): void;
  errorLog: ClientErrorLog;
  shellURL?(): string;
  window(): BrowserWindow | null;
}) {
  const {
    directory,
    store,
    plugins,
    chatSessions,
    exclusive,
    errorLog,
    shellURL,
    window: getWindow,
  } = options;
  let startupNotice: string | undefined;
  const clientContext =
    options.clientContext ?? new ClientContextReader(shellURL!(), options.chatCacheScope!);
  const logApproval = (entry: object) => errorLog.info('approval', JSON.stringify(entry));
  const approvalDialogs = new ApprovalDialogs(
    (request) => {
      const window = getWindow();
      if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
        if (request)
          logApproval({ event: 'publish-skipped', id: request.id, reason: 'window-unavailable' });
        return;
      }
      sendDesktopEvent(window.webContents, 'beings:tool-approval', request);
      if (request)
        logApproval({
          event: 'publish-sent',
          id: request.id,
          loading: window.webContents.isLoadingMainFrame(),
          visible: window.isVisible(),
        });
    },
    logApproval,
    () => store.connection?.endpoint ?? '',
  );
  app.once('before-quit', () => approvalDialogs.cancel('quit'));
  const toolApproval = new ToolApproval(
    async (input) => {
      const endpoint = store.connection?.endpoint;
      const context =
        endpoint && input.taskId
          ? await options.approvalContext?.(endpoint, input.taskId).catch(() => undefined)
          : undefined;
      const sceneId = input.sceneId || context?.sceneId;
      const taskTitle =
        context?.taskTitle ??
        (endpoint && sceneId && !input.taskId
          ? chatSessions?.list(endpoint).find((scene) => scene.scene_id === sceneId)?.scene_meta
              .scene_label
          : undefined);
      if (input.signal.aborted || endpoint !== store.connection?.endpoint)
        throw new Error(t('approvalCancelled'));
      const window = getWindow();
      if (!window || window.isDestroyed()) throw new Error(t('approvalWindowUnavailable'));
      windowPresentation(window).show();
      return approvalDialogs.request({ ...input, taskTitle, sceneId });
    },
    () => {
      const current = approvalDialogs.current();
      if (current) logApproval({ event: 'queued', behindId: current.id });
    },
  );
  const driver = computerDriver(nativeResource());
  const preview = new ComputerPreview(
    (frame) => {
      const window = getWindow();
      if (!window || window.isDestroyed()) return;
      const canPublish =
        !window.webContents.isDestroyed() &&
        (!frame ||
          (window.isVisible() &&
            !window.isMinimized() &&
            frame.endpoint === store.connection?.endpoint &&
            frame.sceneId === chatSessions?.current(frame.endpoint).scene_id));
      if (canPublish) sendDesktopEvent(window.webContents, 'beings:computer-preview', frame);
    },
    process.platform === 'darwin' ? driver?.watchWindow.bind(driver) : undefined,
    (entry) => errorLog.info('computer-preview', JSON.stringify(entry)),
  );
  const computer =
    driver &&
    chatSessions &&
    new PortalComputer(
      driver,
      toolApproval,
      ({ endpoint, sceneId }) =>
        endpoint === store.connection?.endpoint &&
        chatSessions.current(endpoint).scene_id === sceneId,
      () => store.settings.allowExec,
      preview,
      {
        turn: options.computerTurn,
        superviseTask: options.superviseComputerTask,
      },
    );
  const scene = createSceneCapability(
    chatSessions,
    exclusive,
    () => store.connection?.endpoint,
    (endpoint, open, activeChanged) => {
      if (activeChanged) {
        computer?.close();
        options.closePluginSessions();
      }
      const window = getWindow();
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
        sendDesktopEvent(window.webContents, 'beings:chat-sessions-changed', endpoint, open);
    },
    options.sceneContext,
    () => store.removalRevision,
    (input) => toolApproval.confirm({ ...input, focusDialog: true }),
  );
  const confirmOperation = (input: ApprovalPrompt) =>
    toolApproval.confirm({ ...input, focusDialog: true });
  async function localCommand(
    request: ClientCommandRequest,
    signal: AbortSignal,
    waitForApproval?: ExecutionContext['waitForApproval'],
    fullAccess = false,
  ): Promise<string> {
    if (request.verb === 'device-action' && options.deviceAction)
      return options.deviceAction(request, signal);
    if (request.verb === 'chat-active')
      return Promise.resolve(
        options.activeSubmission?.(request.args, request.sceneId) ||
          (request.sceneId && options.callbackSubmission?.(request.args, request.sceneId))
          ? 'active'
          : 'expired',
      );
    if (request.verb === 'sandbox-project') {
      const { subject, target, submission, manual } = JSON.parse(request.args);
      if (
        !options.projectSandbox ||
        !request.sceneId ||
        typeof target !== 'string' ||
        typeof subject !== 'string' ||
        typeof submission !== 'string' ||
        typeof manual !== 'boolean' ||
        !options.activeSubmission?.(submission, request.sceneId, manual)
      )
        throw new Error(t('approvalCancelled'));
      return options.projectSandbox(subject, request.sceneId, target, signal);
    }
    if (request.verb === 'security-approve' || request.verb === 'sandbox-access') {
      const body = JSON.parse(request.args);
      const lookup = request.verb === 'sandbox-access';
      const task = body?.taskSandbox;
      if (!lookup && body?.verifySource !== undefined) {
        const { verifySource, summary, effect, full } = body;
        const effects = new Map([
          ['read', t('verifyRead')],
          ['write', t('verifyWrite')],
          ['command', t('verifyCommand')],
          ['dispatch', t('verifyDispatch')],
          ['work', t('verifyWork')],
          ['device', t('verifyDevice')],
          ['external', t('verifyExternal')],
        ]);
        if (
          typeof verifySource !== 'string' ||
          !verifySource ||
          typeof summary !== 'string' ||
          !summary.trim() ||
          !request.sceneId ||
          !effects.has(effect) ||
          typeof full !== 'boolean' ||
          Object.keys(body).length !== 4
        )
          throw new Error(t('invalidToolApprovalRequest'));
        const current = () => options.activeSubmission?.(verifySource, request.sceneId, true);
        const source = current();
        if (!source) throw new Error(t('approvalCancelled'));
        const accepted = await confirmOperation({
          title: t('selectChatSource', { summary }),
          scope: 'turn',
          message: t('verifyChatMessage'),
          detail: [effects.get(effect), full && t('verifyFull')].filter(Boolean).join('\n\n'),
          signal,
          diagnostics: { operation: 'chat-source', reason: 'missing-association' },
        });
        return accepted && current() === source ? 'allow-once' : 'deny';
      }
      if (!lookup && !task) return toolApproval.request(request, signal);
      if (
        !request.sceneId ||
        !options.taskSandbox ||
        !validBoundary(task?.boundary) ||
        typeof task.subject !== 'string' ||
        !task.subject ||
        typeof task.id !== 'string' ||
        !task.id ||
        (!lookup &&
          (body.chatSource ||
            body.confirmReplacement ||
            body.destination ||
            (body.taskId ?? body.managedTask) !== task.id ||
            (body.tool === 'portal_exec'
              ? !['windows-lpac-offline', 'macos-seatbelt-offline'].includes(body.isolation)
              : body.workspace !== task.boundary.root ||
                !(Array.isArray(body.items) ? body.items : [body]).every(
                  (item: { tool?: string; rememberPath?: string; target?: string }) =>
                    (typeof item?.rememberPath === 'string' && item.rememberPath) ||
                    (isFileWrite(item?.tool) &&
                      typeof item.target === 'string' &&
                      path.isAbsolute(item.target)),
                ))))
      )
        throw new Error(t('invalidToolApprovalRequest'));
      return options.taskSandbox(
        task.subject,
        request.sceneId,
        task.boundary,
        signal,
        lookup ? undefined : (scope) => toolApproval.request(request, signal, scope),
      );
    }
    if (request.verb === 'sandbox-active' && options.sandboxActive && request.sceneId)
      return options.sandboxActive(request.args, request.sceneId);
    if (request.verb === 'sandbox-review' || request.verb === 'work-review') {
      const body = JSON.parse(request.args);
      const shell = request.verb === 'sandbox-review';
      const { summary, manual } = shell ? body.chatSource : body;
      const id = shell ? body.submission : body.id;
      const file =
        shell &&
        body.isolation === 'file-scope' &&
        (isFileWrite(body.tool) ||
          ['portal_file_read', 'portal_file_list', 'portal_search'].includes(body.tool)) &&
        !body.confirmReplacement &&
        !body.destination;
      const workflowOnly = !shell && body.internalCommand !== undefined;
      const command = shell
        ? file
          ? body.target
          : body.arguments?.command
        : workflowOnly
          ? body.internalCommand
          : body.command;
      if (
        shell &&
        ((!file &&
          (body.tool !== 'portal_exec' ||
            !['windows-lpac-offline', 'macos-seatbelt-offline'].includes(body.isolation))) ||
          !Number.isSafeInteger(body.resourceRevision) ||
          !validBoundary(body.sandbox))
      )
        throw new Error(t('invalidToolApprovalRequest'));
      if (
        !options.reviewWork ||
        !request.sceneId ||
        typeof id !== 'string' ||
        !id ||
        typeof summary !== 'string' ||
        !summary.trim() ||
        Array.from(summary).length > 160 ||
        typeof manual !== 'boolean' ||
        typeof command !== 'string'
      )
        throw new Error(t('invalidToolApprovalRequest'));
      const resolveSubmission = () =>
        !shell && body.completion
          ? options.callbackSubmission?.(id, request.sceneId!)
          : (options.activeSubmission?.(id, request.sceneId, manual) ??
            (!manual && !shell && !workflowOnly
              ? options.callbackSubmission?.(id, request.sceneId!)
              : undefined));
      const submission = resolveSubmission();
      if (!submission) throw new Error(t('approvalCancelled'));
      const confirmRequest = shell && manual && body.chatSource.confirmRequest === true;
      const title = t(manual ? 'selectChatSource' : 'submittedChatSource', { summary });
      return options.reviewWork(
        shell
          ? {
              boundary: body.sandbox,
              confirmRequest,
              resourceRevision: body.resourceRevision,
              arguments: body.arguments,
              file: file ? { target: command, write: isFileWrite(body.tool) } : undefined,
            }
          : command,
        request.sceneId,
        signal,
        {
          submissionId: id,
          submission,
          fullAccess,
          workflowOnly,
          combineReview: workflowOnly && body.combineReview === true,
          confirm: (message, detail, workGrant, count, scope) => {
            const policy = shell ? undefined : workOperation(command);
            const answer = toolApproval.confirmWork({
              confirmOnFullAccess: confirmRequest,
              diagnostics: {
                operation: shell
                  ? 'offline'
                  : policy && 'operation' in policy && policy.named
                    ? policy.operation
                    : 'work',
                range: shell ? approvalRange(request.sceneId, body.sandbox) : undefined,
                reason: confirmRequest
                  ? 'task-and-directory'
                  : shell
                    ? 'no-matching-offline-grant'
                    : (scope ?? 'work-review'),
              },
              title,
              message,
              detail,
              signal,
              workGrant,
              removal: count === undefined ? undefined : { kind: 'work', count },
              scope,
            });
            return waitForApproval ? waitForApproval(answer) : answer;
          },
          current: () =>
            (!fullAccess || store.currentAccess === 'full-access') &&
            resolveSubmission() === submission,
        },
      );
    }
    throw new Error(t('invalidToolApprovalRequest'));
  }
  const clientCommands = new ClientCommandServer(
    path.join(directory, '.portal-client.json'),
    () => store.connection?.endpoint,
    {
      'file-trash': (request, signal) =>
        trashFile(request, signal, toolApproval, () => store.currentAccess, shell.trashItem),
      'security-approve': localCommand,
      'device-action': localCommand,
      'chat-active': localCommand,
      'sandbox-review': localCommand,
      'sandbox-access': localCommand,
      'sandbox-project': localCommand,
      'sandbox-active': localCommand,
      'home-web': (request, signal) => options.homeWeb(request.args, signal),
      'workdir-check': ({ endpoint, args }) => options.checkWorkdir(endpoint, args),
    } satisfies HostCommands,
    new ClientCapabilityRuntime(
      [
        ...(options.workContext
          ? [
              workCapability(
                async (command, signal, sceneId, input, source, waitForApproval, fullAccess) => {
                  if (!source) return options.workContext!(command, signal, sceneId, input);
                  const endpoint = store.connection?.endpoint;
                  if (!endpoint || !sceneId) throw new Error(t('approvalCancelled'));
                  if (source.completion) {
                    if (!options.bindCompletion || source.manual)
                      throw new Error(t('approvalCancelled'));
                    await options.bindCompletion(source.id, sceneId, source.completion);
                    if (signal.aborted || endpoint !== store.connection?.endpoint)
                      throw new Error(t('approvalCancelled'));
                  }
                  const text = await localCommand(
                    {
                      endpoint,
                      sceneId,
                      verb: 'work-review',
                      args: JSON.stringify({
                        ...source,
                        command: reviewedWorkCommand(command, input),
                      }),
                    },
                    signal,
                    waitForApproval,
                    fullAccess,
                  );
                  if (text === JSON.stringify({ cancelled: true }))
                    throw new Error(JSON.stringify({ error: 'approval_denied' }));
                  return text;
                },
              ),
            ]
          : []),
        ...(chatSessions ? [scene] : []),
        contextCapability((request) =>
          clientContext.execute({ ...request, scenes: chatSessions?.list(request.endpoint) }),
        ),
        pluginCapability(plugins),
        ...(computer ? [computer.capability()] : []),
      ],
      async (context, plan) => {
        const decision = await authorizeCapability(
          context,
          context.submission && plan.capability === 'work'
            ? { ...plan, businessConfirmation: 'domain' }
            : plan,
          toolApproval,
          {
            allowExec: store.settings.allowExec,
            permissionMode: store.currentAccess,
          },
        );
        if (context.endpoint !== store.connection?.endpoint)
          throw new Error(t('connectionChanged'));
        if (plan.effect === 'execute' && !store.settings.allowExec)
          throw new Error(t('executionDisabled'));
        return decision;
      },
    ),
  );
  try {
    await clientCommands.start();
  } catch (error) {
    startupNotice = errorLog.report('client-commands', error, t('couldNotStartTheChatHistory'));
  }
  const releaseComputer = () => computer?.close();
  if (computer) {
    powerMonitor.on('lock-screen', releaseComputer);
    powerMonitor.on('suspend', releaseComputer);
  }
  app.once('will-quit', () => {
    if (computer) {
      powerMonitor.off('lock-screen', releaseComputer);
      powerMonitor.off('suspend', releaseComputer);
      releaseComputer();
    }
    clientContext.close();
    void clientCommands.close().catch((error) => errorLog.report('client-commands-close', error));
  });
  return {
    approvalDialogs,
    preview,
    releaseComputer,
    endComputerTask: (endpoint: string, taskId: string) => computer?.endTask(endpoint, taskId),
    revokeComputerApprovals: () => computer?.revokeApprovals(),
    invalidateCalls: () => {
      computer?.close();
      clientCommands.invalidate();
    },
    confirmOperation,
    startupNotice,
  };
}
