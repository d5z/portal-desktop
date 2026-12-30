import { ClientCapabilityRuntime } from '../capabilities/runtime';
import { PortalComputer } from '../computer/capability';
import { computerDriver } from '../computer/native';
import { ComputerPreview } from '../computer/preview';
import { nativeResource } from './resources';
import { workCapability } from '../work/capability';
import type { LoadApprovalData } from '../work/approval';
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
import { deliveryScope } from '../portal/service-record';
import { ResourceAccess } from '../portal/resource-access';
import { ApprovalDialogs } from '../chat/approval-dialogs';
import { ClientContextReader } from '../chat/client-context';
import { ClientCommandServer, type HostCommands } from '../portal/client-server';
import { type ChatSessions } from '../chat/scene';
import { createSceneCapability } from '../chat/scene-commands';
import { checkedTaskId, ToolApproval, type ApprovalPrompt } from '../chat/tool-approval';

export async function createDesktopCommands(options: {
  chatCacheScope(endpoint: string): string;
  computerInput(endpoint: string, sceneId: string): AbortSignal | undefined;
  computerTurn(endpoint: string, sceneId: string): AbortSignal | undefined;
  mentionsWorkItem?(endpoint: string, sceneId: string, itemId: string): boolean;
  loadWorkApprovalData?: LoadApprovalData;
  superviseTask(): boolean;
  approvalContext?(
    endpoint: string,
    taskId: string,
  ): Promise<Pick<ApprovalPrompt, 'taskTitle' | 'sceneId'> & { accessTask?: string }>;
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
  showWindow(): void;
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
  let visibleApprovalId: string | undefined;
  const approvalDialogs = new ApprovalDialogs(
    (request) => {
      const window = getWindow();
      if (!window || window.isDestroyed() || window.webContents.isDestroyed()) {
        if (request)
          logApproval({ event: 'publish-skipped', id: request.id, reason: 'window-unavailable' });
        return;
      }
      if (request && request.id !== visibleApprovalId) windowPresentation(window).show();
      visibleApprovalId = request?.id;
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
    () => store.effectivePermissions.permissionMode,
    async ({ workItemId, ...input }) => {
      const endpoint = store.connection?.endpoint;
      const target = workItemId ?? input.taskId;
      const context =
        endpoint && target
          ? await options.approvalContext?.(endpoint, target).catch(() => undefined)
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
      // Task lookup can outlive a mode change.
      if (
        input.livePermissionMode &&
        input.followsPortal?.() &&
        store.effectivePermissions.permissionMode === 'full-access'
      )
        return true;
      if (!getWindow()) options.showWindow();
      const window = getWindow();
      if (!window || window.isDestroyed()) throw new Error(t('approvalWindowUnavailable'));
      const turn =
        input.command && !input.taskId && input.livePermissionMode && endpoint && sceneId
          ? options.computerTurn(endpoint, sceneId)
          : undefined;
      return approvalDialogs.request({
        ...input,
        taskTitle,
        sceneId,
        conversation:
          input.conversation ?? (endpoint && sceneId ? { endpoint, sceneId } : undefined),
        signal: turn ? AbortSignal.any([input.signal, turn]) : input.signal,
      });
    },
    () => store.effectivePermissions.allowExec,
    options.superviseTask,
  );
  const resources = new ResourceAccess(
    directory,
    () =>
      store.connection
        ? {
            subject: JSON.stringify([deliveryScope(store.connection), store.connection.being]),
            workspace: store.workspaceRoot,
            full: store.effectivePermissions.permissionMode === 'full-access',
            allowExec: store.effectivePermissions.allowExec,
          }
        : undefined,
    (input) => toolApproval.confirm(input),
    async (input) => ({
      task:
        input.taskId && store.connection
          ? ((await options.approvalContext?.(store.connection.endpoint, input.taskId))
              ?.accessTask ?? input.taskId)
          : undefined,
      turn:
        !input.taskId && input.sceneId && store.connection
          ? options.computerTurn(store.connection.endpoint, input.sceneId)
          : undefined,
    }),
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
      () => store.effectivePermissions.allowExec,
      preview,
      {
        turn: options.computerTurn,
        input: options.computerInput,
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
          () => store.effectivePermissions.permissionMode,
          shell.trashItem,
        ),
      'security-mode': async ({ args }) => JSON.stringify(toolApproval.executionPolicy(args)),
      'security-approve': (request, signal) => toolApproval.request(request, signal, resources),
      'task-delegated': async ({ endpoint, args, sceneId }) => {
        const taskId = checkedTaskId(args);
        if (taskId && sceneId && !options.superviseTask())
          resources.delegate(taskId, options.computerTurn(endpoint, sceneId));
        return 'bound';
      },
      'file-committed': ({ args }) => resources.committed(args),
      'home-web': (request, signal) => options.homeWeb(request.args, signal),
      'workdir-check': ({ endpoint, args }) => options.checkWorkdir(endpoint, args),
    } satisfies HostCommands,
    new ClientCapabilityRuntime(
      [
        ...(options.workContext
          ? [
              workCapability(
                options.workContext,
                options.mentionsWorkItem,
                options.loadWorkApprovalData,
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
        const decision = await authorizeCapability(context, plan, toolApproval, {
          allowExec: store.effectivePermissions.allowExec,
        });
        if (context.endpoint !== store.connection?.endpoint)
          throw new Error(t('connectionChanged'));
        if (plan.effect === 'execute' && !store.effectivePermissions.allowExec)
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
    resources.close();
    clientContext.close();
    void clientCommands.close().catch((error) => errorLog.report('client-commands-close', error));
  });
  return {
    approvalDialogs,
    resources,
    preview,
    releaseComputer,
    endComputerTask: (endpoint: string, taskId: string) => {
      computer?.endTask(endpoint, taskId);
      if (store.connection?.endpoint === endpoint) resources.endTask(taskId);
    },
    computerModeSaved: () => {
      computer?.revokeApprovals();
    },
    invalidateCalls: () => {
      resources.clear();
      computer?.close();
      clientCommands.invalidate();
    },
    confirmOperation: (input: ApprovalPrompt, followsPortal = false) =>
      toolApproval.confirm({ ...input, focusDialog: true }, followsPortal),
    startupNotice,
  };
}
