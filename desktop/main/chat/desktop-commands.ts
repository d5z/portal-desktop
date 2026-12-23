import { t } from '../locales/chat';
import { sendDesktopEvent } from '../app/events';
import { app, type BrowserWindow } from 'electron';
import path from 'node:path';
import { type ClientErrorLog } from '../app/error-log';
import type { Exclusive } from '../app/mutations';
import { windowPresentation } from '../app/window-presentation';
import { type SettingsStore } from '../app/settings';
import { type PluginRegistry } from '../plugins/registry';
import { ApprovalDialogs } from './approval-dialogs';
import type { ClientContextReader } from './client-context';
import { ClientCommandServer } from './client-server';
import { type ChatSessions } from './scene';
import { createSceneCommand } from './scene-commands';
import { approvalRange, isFileWrite, ToolApproval, type ApprovalPrompt } from './tool-approval';
import { workOperation } from '../work/commands';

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
  deviceAction?(
    request: import('./client-server').ClientCommandRequest,
    signal: AbortSignal,
  ): Promise<string>;
  activeSubmission?(id: string, scene?: string, manual?: boolean): object | undefined;
  reviewWork?: import('../work/network').WorkNetwork['reviewWork'];
  sandboxActive?: import('../work/network').WorkNetwork['sandboxActive'];
  taskSandbox?: import('../work/network').WorkNetwork['taskSandbox'];
  projectSandbox?: import('../work/network').WorkNetwork['projectSandbox'];
  clientContext: ClientContextReader;
  workContext?(id: string, signal: AbortSignal, sceneId?: string): Promise<string>;
  homeWeb(args: string, signal: AbortSignal): Promise<string>;
  directory: string;
  store: SettingsStore;
  plugins: PluginRegistry;
  chatSessions?: ChatSessions;
  exclusive: Exclusive;
  closePluginSessions(): void;
  errorLog: ClientErrorLog;
  window(): BrowserWindow | null;
}) {
  const {
    directory,
    store,
    plugins,
    chatSessions,
    exclusive,
    errorLog,
    clientContext,
    window: getWindow,
  } = options;
  let startupNotice: string | undefined;
  const logApproval = (entry: object) => errorLog.info('approval', JSON.stringify(entry));
  const approvalDialogs = new ApprovalDialogs((request) => {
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
  }, logApproval);
  app.once('before-quit', () => approvalDialogs.cancel('quit'));
  const toolApproval = new ToolApproval(
    async (input) => {
      const window = getWindow();
      if (!window || window.isDestroyed()) throw new Error(t('approvalWindowUnavailable'));
      windowPresentation(window).show();
      return approvalDialogs.request(input);
    },
    () => {
      const current = approvalDialogs.current();
      if (current) logApproval({ event: 'queued', behindId: current.id });
    },
  );
  const confirmOperation = (input: ApprovalPrompt) =>
    toolApproval.confirm({ ...input, focusDialog: true });
  const sceneCommand = createSceneCommand(
    chatSessions,
    exclusive,
    () => store.connection?.endpoint,
    (endpoint, open, activeChanged) => {
      if (activeChanged) options.closePluginSessions();
      const window = getWindow();
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
        sendDesktopEvent(window.webContents, 'beings:chat-sessions-changed', endpoint, open);
    },
    () => store.removalRevision,
    confirmOperation,
  );
  const clientCommands = new ClientCommandServer(
    path.join(directory, '.portal-client.json'),
    () => store.connection?.endpoint,
    async (request, signal) => {
      if (request.verb === 'device-action' && options.deviceAction)
        return options.deviceAction(request, signal);
      if (request.verb === 'chat-active')
        return Promise.resolve(
          options.activeSubmission?.(request.args, request.sceneId) ? 'active' : 'expired',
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
      if (request.verb === 'work-review' || request.verb === 'sandbox-review') {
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
        const submission = options.activeSubmission?.(id, request.sceneId, manual);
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
            workflowOnly,
            combineReview: workflowOnly && body.combineReview === true,
            confirm: (message, detail, workGrant, count, scope) => {
              const policy = shell ? undefined : workOperation(command);
              return toolApproval.confirmWork({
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
            },
            current: () => options.activeSubmission?.(id, request.sceneId, manual) === submission,
          },
        );
      }
      if (request.verb === 'work' && options.workContext)
        return options.workContext(request.args.trim(), signal, request.sceneId);
      if (request.verb === 'scene') return sceneCommand(request, signal);
      if (request.verb === 'home-web') return options.homeWeb(request.args, signal);
      return request.verb === 'plugins'
        ? plugins.agentCommand(request.endpoint, request.args, request.sceneId)
        : clientContext.execute({ ...request, scenes: chatSessions?.list(request.endpoint) });
    },
    logApproval,
  );
  try {
    await clientCommands.start();
  } catch (error) {
    startupNotice = errorLog.report('client-commands', error, t('couldNotStartTheChatHistory'));
  }
  app.once('will-quit', () => {
    clientContext.close();
    void clientCommands.close().catch((error) => errorLog.report('client-commands-close', error));
  });
  return {
    approvalDialogs,
    confirmOperation,
    startupNotice,
  };
}
