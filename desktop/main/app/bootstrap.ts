import { HOME_SCHEME } from '../../shared/home/api';
import { t } from '../locales/app';
import { localeRuntime } from '../../shared/i18n';
import { sendDesktopEvent } from './events';
import { clearClientCache } from './cache';
import { rememberClientProfile } from './profile';
import { registerConfirmationIpc, showConfirmation } from './confirmation';
import { parseConnection } from '../chat/connection';
import { HomeClient } from '../home/client';
import type { HomeChat } from '../home/chat';
import {
  layoutFloatingComposer,
  moveFloatingComposer,
  requestFloatingComposer,
  showComposerChat,
} from './floating-composer';
import { WorkNetwork } from '../work/network';
import { subagentModelGroups } from '../work/model-selection';
import type { AgentAdapter } from '../agent-bridge/types';
import { AgentBridge } from '../agent-bridge/registry';
import { CodexAdapter } from '../agent-bridge/codex';
import { DeepSeekAdapter } from '../agent-bridge/deepseek';
import { GeminiAdapter } from '../agent-bridge/gemini';
import { workAgentInstallers } from '../agent-bridge/install';
import { app, dialog, net, protocol, shell } from 'electron';
import path from 'node:path';
import { currentWorkEndpoint } from '../work/runtime';
import { deliveryScope, permissionSubject } from '../portal/service-record';
import { writeCommandSwitch } from '../portal/runner';
import { openAsBlob } from 'node:fs';
import type { PluginEventTopic } from '../../../plugins/sdk';
import { ClientContextReader } from '../chat/client-context';
import { createDesktopChat } from '../chat/desktop';
import { createDesktopCommands } from './desktop-commands';
import { t as portalText } from '../locales/portal';
import { registerDeviceDrafts } from '../portal/device-draft';
import { CLIENT_NAME } from './branding';
import { windowAccess } from '../portal/window-access';
import { selectedAccess } from '../portal/selected-access';
import { pickContactEmail, pickPhoto } from '../portal/contact-picker';
import { calendarAccess } from '../portal/calendar-access';
import { registerRecording } from '../portal/recording';
import { deviceActions } from '../portal/device-action';
import { AttachmentDownloads } from '../chat/downloads';
import { registerChatIpc } from '../chat/ipc';
import { type ChatProxy } from '../chat/proxy';
import { createDesktopHome } from '../home/desktop';
import { type HomeService } from '../home/service';
import { ConnectorNetwork } from '../home/network';
import { downloadFetch } from '../kits/download-fetch';
import { KitInstaller } from '../kits/install';
import { kitRuntime } from '../kits/runtime';
import { registerKitsIpc } from '../kits/ipc';
import { createDesktopPlugins } from '../plugins/desktop';
import { registerDshIpc } from '../plugins/dsh/ipc';
import { DshPluginManager } from '../plugins/dsh/manager';
import { resolvePluginModel } from '../plugins/dsh/being-model';
import { BackgroundPortal } from '../portal/background';
import { fileDiagnostics } from '../platform/file-operations';
import { createPortalController } from '../portal/controller';
import { registerPermissionIpc } from '../portal/permissions';
import { registerPortalIpc } from '../portal/ipc';
import { readSubagentExecutionEnabled } from '../subagent/setup';
import { SubagentModelNetwork } from '../subagent/network';
import { PortalSupervisor } from '../portal/supervisor';
import { TownCredentials } from '../town/credentials';
import { TOWN_ORIGIN, TownClient, type TownRequestEvent } from '../../shared/town/client';
import { registerTownIpc } from '../town/ipc';
import { TownLive } from '../../shared/town/live';
import { clientVersion } from './branding';
import { pruneCompletedUpdates } from '../updates/installer-cache';
import { registerDesktopUpdates } from '../updates/desktop';
import { loadAppearance } from './appearance';
import { loadDesktopConfiguration } from './configuration';
import { createDesktopNotifications } from './desktop-notifications';
import { registerDiagnosticsIpc, startResourceMonitor } from './diagnostics';
import { ClientErrorLog } from './error-log';
import { createTrustedHandler } from './ipc';
import { DesktopLifecycle } from './lifecycle';
import { LocalFilePreviews } from './local-file-preview';
import { MutationQueue } from './mutations';
import { type DesktopNotifications } from './notifications';
import { configureLocalSession, registerLocalProtocol } from './protocol';
import { type SettingsStore } from './settings';
import { openCodexThread, registerShellIpc } from './shell-ipc';
import { createSkydiveLauncher } from './skydive';
import { installWindowsTaskbarIcons } from './taskbar-icons';
import { bundledPnpmCLI, isPackagedClient, nativeResource } from './resources';
import { createApplicationTray, installApplicationMenu, updateTrayMenu } from './tray';
import { repairDevelopmentShortcut } from './windows-identity';

export interface DesktopOptions {
  language: import('../../shared/i18n').LanguagePreference;
  userData: string;
  assets: string;
  shellURL(): string;
  development: boolean;
  clientName: string;
  build: string;
  startedAt: string;
}

/** Composition root: constructs features and supplies their cross-feature callbacks. */
export function createDesktopApplication(options: DesktopOptions) {
  const { userData, shellURL } = options;
  const connectorNetwork = new ConnectorNetwork(shellURL);
  let closePluginSessions = () => {};
  let closeComputerPreview = () => {};
  let closeSkydive = () => {};
  let home: HomeService | undefined;
  let portal: PortalSupervisor;
  let proxy: ChatProxy;
  let store: SettingsStore;
  let background: BackgroundPortal;
  let kitInstaller: KitInstaller;
  let townLive: TownLive;
  let notifications: DesktopNotifications;
  let dshPlugins: DshPluginManager | undefined;
  let cancelTownPairing: (() => void) | undefined;
  let discardPendingUpdate: (() => Promise<void>) | undefined;
  let updatePoll: ReturnType<typeof setInterval> | undefined;
  let stopBackgroundPoll = () => {};
  let stopResourceMonitor = () => {};
  const errorLog = new ClientErrorLog(userData, () => [
    store?.savedConnection?.token || '',
    store?.savedConnection?.relaySecret || '',
  ]);
  fileDiagnostics.report = (context, error, fields) => {
    errorLog.report(context, error, undefined, fields);
  };
  const subagentNetwork = new SubagentModelNetwork(
    shellURL,
    (error) => errorLog.report('subagent-model', error),
    (url, init) => net.fetch(url as string, init),
    () => store.connection,
  );
  const mutations = new MutationQueue();
  const exclusive = mutations.run;
  const cleanupForQuit = async () => {
    // Installer shutdown can start cleanup before Electron emits before-quit.
    closeSkydive();
    await lifecycle.prepareWindowsForQuit();
    await discardPendingUpdate?.().catch((error) => errorLog.report('update-discard', error));
    await dshPlugins?.shutdown();
    await kitInstaller?.dispose();
    await portal.stop();
    lifecycle.browser?.close();
    home?.dispose();
    await errorLog.flush();
  };
  const resumeAfterFailedShutdown = async () => {
    lifecycle.restoreWindowsAfterFailedQuit();
    try {
      await dshPlugins?.resumeAfterFailedShutdown();
    } catch (error) {
      errorLog.report('plugins-resume-after-shutdown', error);
    }
  };
  const lifecycle = new DesktopLifecycle({
    clientName: options.clientName,
    shellURL,
    errorLog,
    exclusive,
    canCleanup: () => Boolean(proxy),
    cleanup: cleanupForQuit,
    resumeAfterFailedShutdown,
    cancelPairing: () => cancelTownPairing?.(),
    closePluginSessions: () => closePluginSessions(),
    closeComputerPreview: () => closeComputerPreview(),
    recoverPlugins: () => dshPlugins?.disableAll(),
    matchesPlugin: (pathname) => Boolean(dshPlugins?.matches(pathname)),
    finishServices: () => {
      stopBackgroundPoll();
      clearInterval(updatePoll);
      stopResourceMonitor();
      townLive?.dispose();
      notifications?.clear();
      proxy.abortAll();
    },
  });
  const { showWindow, finishQuit } = lifecycle;

  async function ready() {
    if (process.platform === 'win32') fileDiagnostics.directory = nativeResource();
    // OAuth success pages wake the installed client without carrying credentials.
    try {
      // Forge renames Electron on Windows. Its default app still needs the project
      // entry before the URL, even when the shell launches it from System32.
      const registered = isPackagedClient()
        ? app.setAsDefaultProtocolClient(HOME_SCHEME)
        : app.setAsDefaultProtocolClient(HOME_SCHEME, process.execPath, [app.getAppPath()]);
      if (!registered) errorLog.report('connector-protocol', 'Failed to register being-app');
    } catch (error) {
      errorLog.report('connector-protocol', error);
    }
    stopResourceMonitor = startResourceMonitor(errorLog);
    if (process.platform === 'win32') {
      try {
        repairDevelopmentShortcut(app.getPath('appData'), shell);
      } catch (error) {
        errorLog.report('notification-identity', error);
      }
    }
    const appearance = await loadAppearance(userData, () => lifecycle.window, options.language);
    installWindowsTaskbarIcons((error) => {
      errorLog.report('taskbar-icon', error);
    });
    const pnpm = bundledPnpmCLI();
    const kitRoot = nativeResource('portal-runtime');
    const runtime = await kitRuntime(userData, kitRoot, pnpm).catch((error) => {
      errorLog.report('kit-runtime', error);
      return kitRuntime(undefined, kitRoot, pnpm);
    });
    const configuration = await loadDesktopConfiguration(errorLog, runtime);
    const { directory, binary, secretStorage, reusePreviousConfig } = configuration;
    let { startupNotice } = configuration;
    let profileLoaded = startupNotice === undefined;
    store = configuration.store;
    const homeClient = new HomeClient(directory, secretStorage, (url) => shell.openExternal(url));
    try {
      await homeClient.load();
    } catch (error) {
      profileLoaded = false;
      errorLog.report('home-account', error);
      homeClient.desktopLoginRequired = true;
    }
    portal = new PortalSupervisor(directory);
    background = new BackgroundPortal(directory);
    const clientContext = new ClientContextReader(shellURL(), (endpoint) => {
      const connection = store.connection;
      if (!connection || connection.endpoint !== endpoint)
        throw new Error(portalText('permissionsChanged'));
      return deliveryScope(connection);
    });
    const chat = await createDesktopChat({
      directory,
      store,
      portal,
      background,
      errorLog,
      clientContext,
    });
    proxy = chat.proxy;
    const chatSessions = chat.sessions;
    // Validate the local stores before pinning the profile, but pin it before
    // signed-out Home cleanup can remove the connection used to select it.
    if (!process.env.PORTAL_DESKTOP_USER_DATA && profileLoaded && chatSessions)
      await rememberClientProfile(directory);
    const restoringHomeBinding =
      homeClient.authenticated && store.savedConnection?.homeAccountId === homeClient.accountId;
    if (homeClient.desktopRelinkRequired && !restoringHomeBinding)
      await store.forgetConnection().catch((error) => errorLog.report('home-logout-link', error));
    store.connectionAllowed =
      !homeClient.desktopLoginRequired &&
      !homeClient.authenticated &&
      !store.savedConnection?.homeAccountId;
    const townCredentials = new TownCredentials(directory, secretStorage);
    let townWarning: string | undefined;
    try {
      if (homeClient.desktopRelinkRequired && !restoringHomeBinding) await townCredentials.clear();
      else await townCredentials.load();
    } catch (error) {
      townWarning = errorLog.report('town-credentials', error, t('townCredentialsFailed'));
    }
    const desktopNotifications = await createDesktopNotifications({
      directory,
      store,
      errorLog,
      development: Boolean(options.development),
      window: () => lifecycle.window,
      isQuitting: () => lifecycle.quitting,
      showWindow,
      townGeneration: () => townLive.state.generation,
    });
    notifications = desktopNotifications.service;
    const reportTownRequest = (event: TownRequestEvent) => {
      errorLog.info('town-request', JSON.stringify(event));
      if (event.failure) errorLog.report('town-request', JSON.stringify(event));
    };
    let publishPluginEvent: (topic: PluginEventTopic) => void = () => {};
    let pluginTownGeneration = 0;
    townLive = new TownLive(
      () => (store.connectionAllowed ? townCredentials.token : ''),
      () => (store.connectionAllowed ? townCredentials.beingId : ''),
      (state) => {
        if (state.generation !== pluginTownGeneration) {
          pluginTownGeneration = state.generation;
          closePluginSessions();
        }
        publishPluginEvent('town.changed');
        desktopNotifications.reset(state);
        if (lifecycle.window && !lifecycle.window.webContents.isDestroyed())
          sendDesktopEvent(lifecycle.window.webContents, 'beings:town-live', state);
      },
      net.fetch.bind(net) as typeof fetch,
      TOWN_ORIGIN,
      () => townCredentials.display,
      (target) => notifications.receive(target),
      reportTownRequest,
    );
    const town = new TownClient(
      () => (store.connectionAllowed ? townCredentials.token : ''),
      // Authenticated Town posts must not be retried by Electron on a lost response.
      (url, init) =>
        init?.method === 'POST' && new Headers(init.headers).has('Authorization')
          ? fetch(url, init)
          : net.fetch(url as string, init),
      TOWN_ORIGIN,
      () => townLive.state.beingId || '',
      reportTownRequest,
    );
    townLive.restart();
    const node = nativeResource(
      'portal-runtime',
      'node',
      'bin',
      process.platform === 'win32' ? 'node.exe' : 'node',
    );
    kitInstaller = new KitInstaller(downloadFetch, runtime);
    portal.on('log', (line) => errorLog.info('portal-output', line));
    background.onCandidateDiagnostics = (root, logs) =>
      errorLog.info('portal-rollback-candidate', JSON.stringify({ root, logs }));
    background.onCleanupError = (target, outcome, error) => {
      errorLog.report('portal-runtime-cleanup', error, undefined, {
        outcome,
        target,
        clientVersion: clientVersion(),
      });
    };
    try {
      await background.discover(store.settings, store.connection);
    } catch (error) {
      startupNotice = errorLog.report(
        'background-discovery',
        error,
        t('couldntCheckTheBackgroundPortalTry'),
      );
      portal.state = { phase: 'error', message: startupNotice, logs: [] };
    }
    if (!background.state.supported) store.settings.backgroundEnabled = false;
    const assets = options.assets;
    const desktopPlugins = createDesktopPlugins({
      directory,
      store,
      proxy,
      town,
      townLive,
      shellURL,
      window: () => (lifecycle.quitting ? null : lifecycle.window),
      appearance: () => appearance.current,
      currentScene: chat.currentScene,
      tasks: () => chatIpc.taskSnapshot(),
    });
    const plugins = desktopPlugins.registry;
    closePluginSessions = desktopPlugins.close;
    publishPluginEvent = desktopPlugins.publish;
    const attachmentDownloads = new AttachmentDownloads(
      directory,
      async (current) => {
        const result = await dialog.showOpenDialog(lifecycle.window!, {
          title: t('downloadSettingsChooseAFolder'),
          message: t('allAttachmentsWillBeSavedHere'),
          defaultPath: current || app.getPath('downloads'),
          properties: ['openDirectory', 'createDirectory'],
        });
        return result.canceled ? undefined : result.filePaths[0];
      },
      (file) => shell.openPath(file),
      (file) => shell.showItemInFolder(file),
    );
    const localFiles = new LocalFilePreviews(() => store.workspaceRoot);
    dshPlugins = new DshPluginManager(
      path.join(directory, 'third-party-plugins'),
      path.join(assets, 'dsh-plugin-host.cjs'),
      pnpm,
      new URL(shellURL()).origin,
      nativeResource('node-bin'),
    );
    dshPlugins.openClient = showWindow;
    dshPlugins.resolveModel = () =>
      resolvePluginModel(
        directory,
        store.snapshotSettings,
        !!store.connection,
        (request) => proxy.handle(request),
        () => store.connection,
      );
    const refreshPluginModel = () =>
      void dshPlugins
        ?.refreshModelCompatibility()
        .catch((error) => errorLog.report('plugin-model', error));
    dshPlugins.onModelNotice = (message) =>
      sendDesktopEvent(lifecycle.window?.webContents, 'beings:dsh-model-notice', message);
    // Plugin host startup must not delay the native window or Town's own IPC.
    // Its state endpoint waits for initialization, and mutations share its queue.
    void dshPlugins.initialize();
    if (options.development) {
      // Keep plugin URLs same-origin in development, just as in the packaged app.
      // A redirect to beings: breaks fetch/CSS and iframe-relative resources.
      protocol.handle(new URL(shellURL()).protocol.slice(0, -1), (request) => {
        const url = new URL(request.url);
        if (url.origin === new URL(shellURL()).origin && dshPlugins?.matches(url.pathname))
          return dshPlugins.resource(request);
        return net.fetch(request, { bypassCustomProtocolHandlers: true });
      });
    }
    const portalRuntime = () => currentWorkEndpoint(directory, store, portal, background);
    const workNetwork = new WorkNetwork(
      shellURL,
      portalRuntime,
      (url, init) => net.fetch(url as string, init),
      path.join(directory, 'work-projects'),
    );
    const migrateWork = (endpoint: string, from: string, to: string) =>
      workNetwork.migrateWorkspace(endpoint, from, to);
    try {
      await store.resumeWorkspaceChange(migrateWork);
    } catch (error) {
      startupNotice = errorLog.report('workspace-recovery', error);
    }
    workNetwork.contactDirectory = (signal) => town.contactDirectory(signal);
    workNetwork.openNativeSession = (launch) => openCodexThread(launch.threadId);
    workNetwork.revealFile = (file) =>
      localFiles.reveal(file, (resolved) => shell.showItemInFolder(resolved));
    workNetwork.resolveChatSource = (endpoint, scene, ref, signal) =>
      proxy.workChatSource(endpoint, scene, ref, signal);
    proxy.onWorkSplit = (endpoint, sceneId, split) =>
      workNetwork.saveSplit(endpoint, sceneId, split);
    workNetwork.onChanged = (endpoint) => {
      if (endpoint !== store.connection?.endpoint) return;
      sendDesktopEvent(lifecycle.window?.webContents, 'beings:work-changed', endpoint);
      publishPluginEvent('work.changed');
    };
    workNetwork.onBlockersChanged = (endpoint, newRequest) => {
      if (endpoint !== store.connection?.endpoint) return;
      if (newRequest) showWindow();
      sendDesktopEvent(lifecycle.window?.webContents, 'beings:work-blockers-changed');
    };
    const agentDirectory = path.join(directory, 'work-executors');
    const adapters: AgentAdapter[] = [
      new CodexAdapter(undefined, path.join(agentDirectory, 'codex'), path.dirname(node)),
      new DeepSeekAdapter(),
      new GeminiAdapter(
        path.join(directory, 'work-agv-sessions'),
        undefined,
        path.join(agentDirectory, 'agv'),
      ),
    ];
    const agentBridge = new AgentBridge(
      adapters,
      path.join(directory, 'work-agent-connections.json'),
      workAgentInstallers(agentDirectory, node, pnpm, downloadFetch),
    );
    await agentBridge
      .loadSettings()
      .catch((error) => errorLog.report('work-agent-connections', error));
    for (const adapter of adapters) {
      adapter.permissionMode = () => store.currentAccess;
      adapter.allowExec = () => store.settings.allowExec;
      adapter.executionEnabled = () => agentBridge.executionEnabled(adapter.id);
    }
    workNetwork.bridge = agentBridge;
    workNetwork.subagentModels = async () => {
      const [config, ids] = await Promise.all([
        portalController.subagentConfig(),
        subagentNetwork.workModelIds(),
      ]);
      return subagentModelGroups(config, ids);
    };
    app.once('will-quit', () => agentBridge.close());
    workNetwork.sceneIds = () =>
      chatSessions?.list(store.connection?.endpoint).map((scene) => scene.scene_id) || [];
    workNetwork.chatSending = () => proxy.sending;
    let homeChat: HomeChat | undefined;
    registerLocalProtocol(assets, proxy, {
      plugins,
      downloads: attachmentDownloads,
      localFiles,
      dshPlugins,
      shellURL,
      town,
      connectors: connectorNetwork,
      subagent: subagentNetwork,
      work: workNetwork,
      installOfficialPlugin: (id) => exclusive(() => desktopPlugins.installOfficialPlugin(id)),
      homeChat: () => homeChat,
    });
    let recording: ReturnType<typeof registerRecording> | undefined;
    configureLocalSession(
      shellURL,
      () => notifications.state.supported && notifications.state.preferences.enabled,
      (contents, types) => recording?.allow(contents, types) ?? false,
    );
    let homeWeb: Parameters<typeof createDesktopCommands>[0]['homeWeb'] = async () =>
      JSON.stringify({ scope: '', tools: [] });
    let deviceAction: ReturnType<typeof deviceActions> | undefined;
    const commands = await createDesktopCommands({
      computerTurn: (endpoint, sceneId) => proxy.computerTurn(endpoint, sceneId),
      superviseComputerTask: () =>
        agentBridge.permissionSettings('internal').permission === 'supervised',
      sceneContext: (endpoint, sceneId, id) => proxy.sceneContext(endpoint, sceneId, id),
      approvalContext: (endpoint, taskId) => workNetwork.approvalContext(endpoint, taskId),
      checkWorkdir: (endpoint, args) => workNetwork.checkWorkdir(endpoint, args),
      workContext: (id, signal, sceneId, input) => workNetwork.context(id, signal, sceneId, input),
      deviceAction: (request, signal) => {
        if (!deviceAction) throw new Error(portalText('deviceDenied'));
        return deviceAction(request, signal);
      },
      callbackSubmission: workNetwork.callbackSubmission.bind(workNetwork),
      bindCompletion: workNetwork.bindCompletion.bind(workNetwork),
      activeSubmission: (id, scene, manual) => {
        const active = proxy.submissions.get(id);
        if (!active || active.scene !== scene || active.connection !== store.connection) return;
        if (
          manual &&
          Array.from(proxy.submissions.values()).some(
            (other) =>
              other !== active && other.scene === scene && other.connection === active.connection,
          )
        )
          return;
        return active;
      },
      reviewWork: workNetwork.reviewWork.bind(workNetwork),
      sandboxActive: workNetwork.sandboxActive.bind(workNetwork),
      taskSandbox: workNetwork.taskSandbox.bind(workNetwork),
      projectSandbox: workNetwork.projectSandbox.bind(workNetwork),
      clientContext,
      homeWeb: (args, signal) => homeWeb(args, signal),
      directory,
      store,
      plugins,
      chatSessions,
      exclusive,
      closePluginSessions,
      errorLog,
      window: () => lifecycle.window,
    });
    const { approvalDialogs } = commands;
    closeComputerPreview = () => commands.preview.close();
    workNetwork.chooseFiles = async (mode, title) => {
      showWindow();
      const images: Record<string, string> = {
        png: 'image/png',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        webp: 'image/webp',
        gif: 'image/gif',
      };
      const result = await dialog.showOpenDialog(lifecycle.window!, {
        title: t('selectAttachmentsForTheExecutor'),
        message: title,
        filters:
          mode === 'image' ? [{ name: t('images'), extensions: Object.keys(images) }] : undefined,
        properties: ['openFile', 'multiSelections'],
      });
      if (result.canceled) return [];
      return Promise.all(
        result.filePaths.map(
          async (file) =>
            new File([await openAsBlob(file)], path.basename(file), {
              type: images[path.extname(file).slice(1).toLowerCase()] || 'application/octet-stream',
            }),
        ),
      );
    };
    workNetwork.permissionMode = () => store.currentAccess;
    workNetwork.confirmCommand = (
      title,
      detail,
      signal,
      livePermissionMode,
      sceneId,
      deleteCount,
    ) => {
      if (!lifecycle.window) showWindow();
      return commands.confirmOperation({
        title,
        message: t('allowBeingToPerformThisTask'),
        sceneId,
        livePermissionMode,
        removal: deleteCount === undefined ? undefined : { kind: 'work', count: deleteCount },
        detail,
        signal,
      });
    };
    workNetwork.chooseProject = async () => {
      showWindow();
      const result = await dialog.showOpenDialog(lifecycle.window!, {
        title: t('beingWantsToAddAProject'),
        message: t('projectFolderHint'),
        properties: ['openDirectory', 'createDirectory'],
      });
      return result.canceled ? null : result.filePaths[0];
    };
    for (const adapter of adapters) {
      adapter.confirmApproval = commands.confirmOperation;
    }
    startupNotice = commands.startupNotice || startupNotice;
    const portalController = await createPortalController({
      directory,
      binary,
      store,
      portal,
      background,
      errorLog,
      mutations,
      proxy,
      pauseWork: () => workNetwork.pauseForWorkspaceChange(),
      workspaceChanged: workNetwork.onChanged,
      checkWorkMigration: workNetwork.checkWorkspaceMigration.bind(workNetwork),
      migrateWork,
      startupNotice,
      window: () => lifecycle.window,
      isQuitting: () => lifecycle.quitting,
      reusePreviousConfig,
      connectionChanged: () => home?.contextChanged(),
      cleanup: cleanupForQuit,
      quit: finishQuit,
      resumeAfterFailedShutdown,
    });
    lifecycle.setInstallerShutdown(portalController.shutdown);
    const handle = createTrustedHandler({
      window: () => lifecycle.window,
      shellURL,
      isQuitting: () => lifecycle.quitting,
      recoveryBlocked: () => portalController.recoveryBlocked,
      errorLog,
    });
    handle('beings:native-device-step', (id, step) => {
      const task = approvalDialogs.native(id);
      if (!task) throw new Error(portalText('deviceDenied'));
      return task.step(step, (accepted) => {
        if (approvalDialogs.native(id) === task) approvalDialogs.answer(id, accepted);
      });
    });
    recording = registerRecording(handle, approvalDialogs, () => lifecycle.window);
    registerConfirmationIpc(handle, () => lifecycle.window);
    handle('beings:computer-preview-control', (id, action) => commands.preview.control(id, action));
    handle('beings:work-session-directory', (endpoint, sceneId, executor, projectId) =>
      workNetwork.prepareSessionDirectory(endpoint, sceneId, executor, projectId),
    );
    handle('beings:floating-composer', (enabled: unknown) => {
      if (typeof enabled !== 'boolean') throw new Error(t('invalidFloatingInputSettings'));
      return requestFloatingComposer(lifecycle.window, enabled);
    });
    handle('beings:floating-composer-layout', (expanded: unknown, height: unknown) => {
      if (
        typeof expanded !== 'boolean' ||
        typeof height !== 'number' ||
        !Number.isSafeInteger(height)
      )
        return;
      return layoutFloatingComposer(lifecycle.window, expanded, height);
    });
    handle('beings:floating-composer-move', (dx: number, dy: number) => {
      if (Number.isSafeInteger(dx) && Number.isSafeInteger(dy))
        moveFloatingComposer(lifecycle.window, dx, dy);
    });
    handle('beings:floating-composer-show-chat', () => showComposerChat(lifecycle.window));
    const palette = () => appearance.palette;
    const desktopHome = await createDesktopHome({
      directory,
      assets,
      secretStorage,
      store,
      client: homeClient,
      logout: exclusive,
      clearTown: async () => {
        cancelTownPairing?.();
        await townCredentials.clear();
      },
      startPortal: async (connection) => {
        await portalController.startHomeConnection(connection, 'automatic');
        refreshPluginModel();
      },
      stopPortal: async (logoutConnection) => {
        await portal.stop();
        if (background.state.enabled) await background.disable();
        if (logoutConnection) await portalController.clearLogoutFailure(logoutConnection);
      },
      connectionChanged: () => {
        proxy.abortAll();
        closePluginSessions();
        dshPlugins?.clearModel();
        if (store.connection && !store.connection.homeAccountId) refreshPluginModel();
        commands.invalidateCalls();
        approvalDialogs.cancel('settings-change');
        townLive.restart();
        if (!store.connectionAllowed) {
          requestFloatingComposer(lifecycle.window, false);
          if (!store.savedConnection?.homeAccountId) {
            void portal.stop().catch((error) => errorLog.report('home-logout-portal', error));
            void background
              .disable()
              .catch((error) => errorLog.report('home-logout-background', error));
          }
        }
      },
      window: () => lifecycle.window,
      handle,
      network: connectorNetwork,
      palette,
      log: (event, fields) => errorLog.info('home-viewer', JSON.stringify({ event, ...fields })),
    });
    home = desktopHome.home;
    homeChat = desktopHome.chat;
    homeWeb = (args, signal) => desktopHome.webTools.execute(args, signal);
    const skydive = createSkydiveLauncher(nativeResource(), directory, store, palette);
    closeSkydive = skydive.close;
    app.on('before-quit', closeSkydive);
    registerShellIpc({
      skydive,
      showWindow: lifecycle.showWindow,
      handle,
      exclusive,
      directory,
      store,
      localFiles,
      attachmentDownloads,
      currentScene: () => chat.currentScene()?.scene_id,
      approvalDialogs,
      window: () => lifecycle.window,
      browser: () => lifecycle.browser,
    });
    desktopNotifications.registerIpc(handle, exclusive, (endpoint, sceneId) => {
      proxy.endComputerTurn(endpoint, sceneId);
    });
    desktopHome.home.collectFeedbackLogs = registerDiagnosticsIpc({
      handle,
      directory,
      store,
      portal,
      background,
      townLive,
      townCredentials,
      secretStorage,
      errorLog,
      startedAt: options.startedAt,
      get build() {
        return options.build;
      },
      clientName: options.clientName,
      window: () => lifecycle.window,
      lifecycleError: () => lifecycle.error,
      upgrade: portalController.diagnostics,
    });
    const { updates, discardPending } = registerDesktopUpdates({
      handle,
      exclusive,
      directory,
      errorLog,
      window: () => lifecycle.window,
      isQuitting: () => lifecycle.quitting,
      shutdown: portalController.shutdown,
    });

    discardPendingUpdate = discardPending;
    handle('beings:clear-client-cache', () =>
      clearClientCache(lifecycle.window, directory, updates.state.currentVersion),
    );

    const snapshot = chat.registerSessions(
      handle,
      exclusive,
      () => portalController.notice,
      () => {
        commands.releaseComputer();
        closePluginSessions();
      },
    );
    const calendar = process.platform === 'darwin' ? calendarAccess('calendar') : undefined;
    const reminders = process.platform === 'darwin' ? calendarAccess('reminders') : undefined;
    const mail = process.platform === 'darwin' ? selectedAccess('mail') : undefined;
    const notes = process.platform === 'darwin' ? selectedAccess('notes') : undefined;
    const devicePermissions = registerPermissionIpc(
      handle,
      exclusive,
      store,
      portalRuntime,
      proxy,
      {
        currentScene: () => chat.currentScene()?.scene_id,
        deviceNotice: (notice) =>
          sendDesktopEvent(lifecycle.window?.webContents, 'beings:device-notice', notice),
        activeApproval: () => approvalDialogs.modeApproval(),
        accessChanged: () => {
          approvalDialogs.renewScope();
          commands.revokeComputerApprovals();
          if (store.connection)
            sendDesktopEvent(
              lifecycle.window?.webContents,
              'beings:chat-sessions-changed',
              store.connection.endpoint,
              false,
            );
          sendDesktopEvent(lifecycle.window?.webContents, 'beings:access-mode-changed');
          sendDesktopEvent(lifecycle.window?.webContents, 'beings:work-blockers-changed');
        },
        workGrants: () => workNetwork.workGrants(),
        invalidateDirectory: (entry) => workNetwork.invalidateDirectory(entry),
        revokeWorkGrant: (id) => workNetwork.revokeWorkGrant(id),
        projectGrants: () => workNetwork.projectGrants(),
        revokeProjectGrant: (id) => workNetwork.revokeProjectGrant(id),
        endDeviceAction: recording.cancel,
        mailStatus: mail ? () => mail.access(false) : undefined,
        notesStatus: notes ? () => notes.access(false) : undefined,
        calendarStatus: calendar ? () => calendar.access(false) : undefined,
        remindersStatus: reminders ? () => reminders.access(false) : undefined,
        pick: async (kind) => {
          const result = await dialog.showOpenDialog(lifecycle.window!, {
            properties: [kind === 'file' ? 'openFile' : 'openDirectory'],
          });
          return result.canceled ? undefined : result.filePaths[0];
        },
      },
    );
    workNetwork.takeTaskWorkspace = devicePermissions.takeTaskWorkspace;
    deviceAction = deviceActions({
      ...devicePermissions,
      appName: CLIENT_NAME,
      windows:
        process.platform === 'win32'
          ? windowAccess(
              () => lifecycle.window,
              () => lifecycle.tray,
              showWindow,
              (entry) => errorLog.info('approval', JSON.stringify(entry)),
            )
          : undefined,
      calendar,
      reminders,
      mail,
      notes,
      pickPhoto:
        process.platform === 'darwin' ? (signal) => pickPhoto(lifecycle.window, signal) : undefined,
      contactEmail:
        process.platform === 'darwin'
          ? (signal) => pickContactEmail(lifecycle.window, signal)
          : undefined,
      draft: registerDeviceDrafts(handle, () => lifecycle.window),
      async pick(title, extensions) {
        const owner = lifecycle.window;
        if (!owner || owner.isDestroyed()) return;
        const result = await dialog.showOpenDialog(owner, {
          title,
          buttonLabel: portalText('devicePick'),
          properties: ['openFile'],
          filters: [{ name: title, extensions }],
        });
        if (!result.canceled && result.filePaths.length === 1) return result.filePaths[0];
      },
      confirm: commands.confirmOperation,
    });
    workNetwork.internalExecutionEnabled = () =>
      readSubagentExecutionEnabled(directory, store.settings);
    store.confirmWorkspaceReuse = async (folder, external) => {
      const owner = lifecycle.window;
      if (!owner || owner.isDestroyed()) throw new Error(t('workspaceChanged'));
      const choice = await showConfirmation(owner, {
        title: t('workspaceChoice'),
        message: t(external ? 'externalCredentialChange' : 'changedCredential'),
        detail: folder,
        buttons: external
          ? [t('cancel'), t('reuseFolder')]
          : [t('cancel'), t('useIdentityFolder'), t('reuseFolder')],
      });
      if (!external && choice.response === 1) return false;
      if (
        choice.response === (external ? 1 : 2) &&
        owner === lifecycle.window &&
        !owner.isDestroyed()
      ) {
        const consent = await showConfirmation(owner, {
          title: t('workspaceChoice'),
          message: t('confirmReuseFolder'),
          detail: folder,
          buttons: [t('cancel'), t('reuseFolder')],
        });
        if (consent.response === 1 && owner === lifecycle.window && !owner.isDestroyed())
          return true;
      }
      throw new Error(t('cancel'));
    };
    workNetwork.setInternalExecution = registerPortalIpc({
      handle,
      exclusive,
      controller: portalController,
      prepareWorkspace: devicePermissions.prepareWorkspace,
      async setCommands(enabled) {
        const { pid, directory: runtime } = portalRuntime();
        const { connection, settings } = store;
        if (!connection) return false;
        if (!enabled && store.commandSavePending) {
          await store.saveCommandStop(connection);
          return true;
        }
        if (!pid) return false;
        const service = settings.backgroundEnabled ? background.installedService : null;
        if (settings.backgroundEnabled) {
          // Older runners have fixed arguments and must be replaced by takeover.
          if (!service?.liveCommands) return false;
          if (
            service.root !== runtime ||
            path.dirname(service.root) !== background.runtimeDirectory ||
            service.environment?.HEART_PORTAL_PERMISSION_SUBJECT !==
              permissionSubject(connection) ||
            background.state.pid !== pid
          )
            throw new Error(portalText('permissionsChanged'));
        } else if (!portal.managing) return false;
        if (!enabled) {
          try {
            if (service) await writeCommandSwitch(service.root, false);
            await devicePermissions.setCommands(false);
          } catch (error) {
            if (service) await background.disable();
            throw error;
          }
          if (!service && !portal.setCommandPreference(pid, false))
            throw new Error(portalText('permissionsChanged'));
          await store.saveCommandStop(connection);
          return true;
        }
        await store.save({ ...settings, allowExec: true }, true, connection);
        try {
          if (portalRuntime().pid !== pid) throw new Error(portalText('permissionsChanged'));
          await devicePermissions.setCommands(true);
          if (service) await writeCommandSwitch(service.root, true);
          else if (!portal.setCommandPreference(pid, true))
            throw new Error(portalText('permissionsChanged'));
        } catch (error) {
          if (service) await background.disable();
          else await portal.stop();
          await store.save(settings, true, connection);
          throw error;
        }
        return true;
      },
      snapshot,
      network: subagentNetwork,
      afterProfileChange: async () => {
        workNetwork.onChanged?.(store.settings.endpoint);
        await dshPlugins?.refreshModelCompatibility();
      },
      isQuitting: () => lifecycle.quitting,
      beforeSave: () => {
        cancelTownPairing?.();
        commands.invalidateCalls();
        approvalDialogs.cancel('settings-change');
      },
      prepareConnection: async (input) => {
        if (store.connection?.homeAccountId) {
          if (input.connectionLink?.trim()) throw new Error(t('homeAccountHelp'));
          return;
        }
        if (!homeClient.desktopRelinkRequired) {
          if (
            !input.connectionLink?.trim() ||
            (!homeClient.authenticated && homeClient.desktopLoginRequired)
          )
            return;
          const previous = store.connectionAllowed;
          store.connectionAllowed = true;
          return async (saved) => {
            if (!saved) store.connectionAllowed = previous;
          };
        }
        if (!input.connectionLink?.trim()) throw new Error(t('enterTheBeingLinkAgain'));
        await desktopHome.home.authorizeRelink(parseConnection(input.connectionLink));
        store.connectionAllowed = true;
        return async (saved) => {
          if (!saved) {
            store.connectionAllowed = false;
            return;
          }
          try {
            await homeClient.finishRelink();
          } catch (error) {
            store.connectionAllowed = false;
            await store.forgetConnection();
            await Promise.allSettled([portal.stop(), background.disable()]);
            throw error;
          }
          await desktopHome.home.refresh();
          store.connectionAllowed = desktopHome.home.state.desktopAccess === 'linked';
        };
      },
      afterSave: async () => {
        closePluginSessions();
        proxy.abortAll();
        desktopHome.home.contextChanged();
        await desktopHome.home.refresh();
        await dshPlugins?.whenReady();
        await dshPlugins?.refreshModelCompatibility();
      },
    });
    const showUpdates = () => {
      showWindow();
      void updates.check();
    };
    const stopLocale = appearance.registerIpc(
      handle,
      exclusive,
      (theme) => {
        desktopPlugins.windows.updateTheme(theme);
        desktopHome.refreshAppearance();
        skydive.refreshTheme();
      },
      () => {
        const language = localeRuntime.hostState();
        sendDesktopEvent(lifecycle.window?.webContents, 'beings:locale-changed', language);
        desktopPlugins.windows.updateLocale(language);
        dshPlugins?.updateLocale(language);
        desktopHome.refreshAppearance();
        installApplicationMenu(showWindow, showUpdates);
        if (lifecycle.tray && !approvalDialogs.current()?.native)
          updateTrayMenu(lifecycle.tray, showWindow);
      },
    );
    app.once('will-quit', stopLocale);
    cancelTownPairing = registerTownIpc({
      confirm: commands.confirmOperation,
      handle,
      exclusive,
      town,
      townLive,
      townCredentials,
      store,
      secretStorage,
      fetcher: net.fetch.bind(net) as typeof fetch,
      getWarning: () => townWarning,
      clearWarning: () => {
        townWarning = undefined;
      },
      open: (url) => lifecycle.browser?.open(url),
    });
    registerKitsIpc({
      handle,
      exclusive,
      window: () => lifecycle.window,
      store,
      kitInstaller,
      homeConnectors: desktopHome.connectors,
    });
    desktopPlugins.registerIpc(handle, exclusive);
    registerDshIpc(handle, dshPlugins!, () => lifecycle.window);
    const collectWork = () => {
      void workNetwork.collectResults().catch((error) => errorLog.report('work-results', error));
      const owner = lifecycle.window;
      if (
        owner?.isVisible() &&
        owner.webContents.getURL() === shellURL() &&
        portal.state.phase === 'connected'
      )
        void workNetwork
          .recoverHistory(
            async (ledger, rotated, position) => {
              if (owner !== lifecycle.window || owner.isDestroyed()) return false;
              const answer = await showConfirmation(owner, {
                title: t('claimHistory'),
                message:
                  position > 1
                    ? t(ledger ? 'claimEarlierTasks' : 'claimEarlierWork', { position })
                    : rotated
                      ? ledger
                        ? t('claimPreviousTasks')
                        : t('claimPreviousWork')
                      : ledger
                        ? t('claimLegacyTasks')
                        : t('claimLegacyWork'),
                detail: t('claimHistoryDetail', { endpoint: store.settings.endpoint }),
                buttons: [t('cancel'), t('claimHistory')],
              });
              return owner === lifecycle.window && !owner.isDestroyed() && answer.response === 1;
            },
            chatIpc.legacyTasks,
            store.connection?.previousWorkSubject,
            store.connection?.earlierWorkSubjects,
            async (kind, id) => {
              if (owner !== lifecycle.window || owner.isDestroyed()) return 'cancel';
              const answer = await showConfirmation(owner, {
                title: t('reviewImportedLinks'),
                message: t(kind === 'task' ? 'reviewImportedSession' : 'reviewImportedProject'),
                detail: id,
                buttons: [t('cancel'), t('archiveLink'), t('keepLink')],
              });
              if (owner !== lifecycle.window || owner.isDestroyed()) return 'cancel';
              return answer.response === 1 ? 'archive' : answer.response === 2 ? 'keep' : 'cancel';
            },
          )
          .catch((error) => errorLog.report('work-history', error));
    };
    const chatIpc = registerChatIpc({
      handle,
      directory,
      store,
      portal,
      proxy,
      chatSessions,
      onSubagentAvailable: collectWork,
      onSubagentFinished: commands.endComputerTask,
      window: () => lifecycle.window,
      publishPluginEvent: (topic) => publishPluginEvent(topic),
    });
    workNetwork.readTasks = chatIpc.taskSnapshot;
    workNetwork.readDetails = chatIpc.taskDetails;
    // Also reconcile missed notifications, scheduled rules and native executor results.
    const workResultsTimer = setInterval(collectWork, 4000);
    app.once('will-quit', () => clearInterval(workResultsTimer));
    installApplicationMenu(showWindow, showUpdates);
    lifecycle.tray = createApplicationTray(showWindow);
    lifecycle.openWhenReady(() => appearance.palette.surface);
    const window = lifecycle.window;
    if (window && isPackagedClient()) {
      window.webContents.once('did-finish-load', () => {
        if (window.webContents.getURL() !== shellURL()) return;
        const macApp =
          process.platform === 'darwin' ? path.resolve(process.execPath, '../../..') : undefined;
        void pruneCompletedUpdates(directory, updates.state.currentVersion, macApp).catch((error) =>
          errorLog.report('update-cleanup', error),
        );
      });
    }
    await exclusive(() => portalController.restoreStartup());
    stopBackgroundPoll = portalController.startPolling();
    if (isPackagedClient() && !process.env.PORTAL_DESKTOP_USER_DATA) {
      void updates.check();
      updatePoll = setInterval(
        () => {
          void updates.check();
        },
        6 * 60 * 60 * 1000,
      );
      updatePoll.unref();
    }
  }
  return { errorLog, start: () => lifecycle.start(ready) };
}
