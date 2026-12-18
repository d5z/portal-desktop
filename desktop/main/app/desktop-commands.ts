import { ClientCapabilityRuntime } from '../capabilities/runtime';
import { workCapability } from '../work/capability';
import { contextCapability } from '../chat/context-capability';
import { pluginCapability } from '../plugins/capability';
import { t } from '../locales/chat';
import { sendDesktopEvent } from './events';
import { app, shell, type BrowserWindow } from 'electron';
import { authorizeCapability } from '../capabilities/policy';
import { trashFile } from '../chat/file-trash';
import path from 'node:path';
import { permissionMode } from '../../shared/security';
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
import { ToolApproval, type ApprovalPrompt } from '../chat/tool-approval';

export async function createDesktopCommands(options: {
  chatCacheScope(endpoint: string): string;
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
  shellURL(): string;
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
  const clientContext = new ClientContextReader(shellURL(), options.chatCacheScope);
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
    () => permissionMode(store.settings.permissionMode),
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
  );
  const scene = createSceneCapability(
    chatSessions,
    exclusive,
    () => store.connection?.endpoint,
    (endpoint, open, activeChanged) => {
      if (activeChanged) options.closePluginSessions();
      const window = getWindow();
      if (window && !window.isDestroyed() && !window.webContents.isDestroyed())
        sendDesktopEvent(window.webContents, 'beings:chat-sessions-changed', endpoint, open);
    },
    options.sceneContext,
  );
  const clientCommands = new ClientCommandServer(
    path.join(directory, '.portal-client.json'),
    () => store.connection?.endpoint,
    {
      'file-trash': (request, signal) =>
        trashFile(
          request,
          signal,
          toolApproval,
          () => permissionMode(store.settings.permissionMode),
          shell.trashItem,
        ),
      'security-approve': (request, signal) => toolApproval.request(request, signal),
      'home-web': (request, signal) => options.homeWeb(request.args, signal),
      'workdir-check': ({ endpoint, args }) => options.checkWorkdir(endpoint, args),
    } satisfies HostCommands,
    new ClientCapabilityRuntime(
      [
        ...(options.workContext ? [workCapability(options.workContext)] : []),
        ...(chatSessions ? [scene] : []),
        contextCapability((request) =>
          clientContext.execute({ ...request, scenes: chatSessions?.list(request.endpoint) }),
        ),
        pluginCapability(plugins),
      ],
      async (context, plan) => {
        await authorizeCapability(context, plan, toolApproval, {
          allowExec: store.settings.allowExec,
          permissionMode: permissionMode(store.settings.permissionMode),
        });
        if (context.endpoint !== store.connection?.endpoint)
          throw new Error(t('connectionChanged'));
        if (plan.effect === 'execute' && !store.settings.allowExec)
          throw new Error(t('executionDisabled'));
      },
    ),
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
    invalidateCalls: () => clientCommands.invalidate(),
    confirmOperation: (input: ApprovalPrompt) =>
      toolApproval.confirm({ ...input, focusDialog: true }),
    startupNotice,
  };
}
