import { HOME_SCHEME } from '../../shared/home/api';
import { t } from '../locales/app';
import { localeRuntime } from '../../shared/i18n';
import { sendDesktopEvent } from './events';
import { clearClientCache } from './cache';
import { rememberClientProfile } from './profile';
import { registerConfirmationIpc } from './confirmation';
import { chatCacheScope } from '../../shared/chat/history';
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
import { googleCLIAdapters } from '../agent-bridge/gemini';
import { ClaudeAdapter } from '../agent-bridge/claude';
import { claudeCLI } from '../agent-bridge/catalog';
import { latestAgentVersion, workAgentInstallers } from '../agent-bridge/install';
import { app, dialog, net, protocol, shell } from 'electron';
import path from 'node:path';
import { openAsBlob } from 'node:fs';
import type { PluginEventTopic } from '../../../plugins/sdk';
import { createDesktopChat } from '../chat/desktop';
import { createDesktopCommands } from './desktop-commands';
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
import { registerPortalIpc } from '../portal/ipc';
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
    const chat = await createDesktopChat({ directory, store, portal, background, errorLog });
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
      net.fetch.bind(net) as typeof fetch,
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
    const workNetwork = new WorkNetwork(
      shellURL,
      () => {
        const endpoint = store.connection?.endpoint || '';
        const state = portal.state;
        return {
          directory: state.runtimePath || directory,
          workspace: store.workspaceRoot,
          endpoint,
          pid: state.beingEndpoint === endpoint ? state.pid : undefined,
        };
      },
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
    workNetwork.onRunFailed = desktopNotifications.onRunFailed;
    workNetwork.onBlockersChanged = (endpoint, newRequest) => {
      if (endpoint !== store.connection?.endpoint) return;
      if (newRequest) showWindow();
      sendDesktopEvent(lifecycle.window?.webContents, 'beings:work-blockers-changed');
    };
    const agentDirectory = path.join(directory, 'work-executors');
    const claude: ClaudeAdapter = new ClaudeAdapter(
      path.join(directory, 'work-claude-sessions'),
      claudeCLI(agentDirectory, node, () => claude.busy()),
    );
    const adapters: AgentAdapter[] = [
      new CodexAdapter(undefined, path.join(agentDirectory, 'codex'), path.dirname(node)),
      claude,
      new DeepSeekAdapter(),
      ...googleCLIAdapters(directory, agentDirectory, node),
    ];
    const agentBridge = new AgentBridge(
      adapters,
      path.join(directory, 'work-agent-connections.json'),
      workAgentInstallers(node, pnpm, downloadFetch),
      (id) => latestAgentVersion(id, downloadFetch),
    );
    await agentBridge
      .loadSettings()
      .catch((error) => errorLog.report('work-agent-connections', error));
    for (const adapter of adapters) {
      adapter.permissionMode = () => store.effectivePermissions.permissionMode;
      adapter.allowExec = () => store.effectivePermissions.allowExec;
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
    void agentBridge.checkUpdates();
    const cliUpdates = setInterval(() => void agentBridge.checkUpdates(), 6 * 60 * 60 * 1000);
    app.once('will-quit', () => {
      clearInterval(cliUpdates);
      agentBridge.close();
    });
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
    configureLocalSession(
      shellURL,
      () => notifications.state.supported && notifications.state.preferences.enabled,
    );
    let homeWeb: Parameters<typeof createDesktopCommands>[0]['homeWeb'] = async () =>
      JSON.stringify({ scope: '', tools: [] });
    const commands = await createDesktopCommands({
      computerInput: (endpoint, sceneId) => proxy.computerInput(endpoint, sceneId),
      computerTurn: (endpoint, sceneId) => proxy.computerTurn(endpoint, sceneId),
      mentionsWorkItem: (endpoint, sceneId, itemId) =>
        proxy.mentionsWorkItem(endpoint, sceneId, itemId),
      superviseTask: () => agentBridge.permissionSettings('internal').permission === 'supervised',
      sceneContext: (endpoint, sceneId, id) => proxy.sceneContext(endpoint, sceneId, id),
      chatCacheScope: (endpoint) => chatCacheScope(endpoint, home?.state),
      approvalContext: (endpoint, taskId) => workNetwork.approvalContext(endpoint, taskId),
      loadWorkApprovalData: (endpoint, projects) => workNetwork.approvalData(endpoint, projects),
      checkWorkdir: (endpoint, args) => workNetwork.checkWorkdir(endpoint, args),
      workContext: (id, signal, sceneId, input) => workNetwork.context(id, signal, sceneId, input),
      homeWeb: (args, signal) => homeWeb(args, signal),
      directory,
      store,
      plugins,
      chatSessions,
      exclusive,
      closePluginSessions,
      errorLog,
      shellURL,
      window: () => lifecycle.window,
      showWindow,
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
    workNetwork.onAccessTaskEnded = (endpoint, id) => {
      if (store.connection?.endpoint === endpoint) commands.resources.endTask(id);
    };
    workNetwork.confirmCommand = (title, detail, signal, followsPortal, sceneId) =>
      commands.confirmOperation(
        {
          title,
          message: t('allowBeingToPerformThisTask'),
          sceneId,
          detail,
          signal,
        },
        followsPortal,
      );
    workNetwork.chooseAgentExecutable = async (name) => {
      showWindow();
      const result = await dialog.showOpenDialog(lifecycle.window!, {
        title: t('selectAgentCommand', { name }),
        message: t('agentCommandHint'),
        filters: process.platform === 'win32' ? [{ name, extensions: ['exe'] }] : undefined,
        properties: ['openFile', 'showHiddenFiles'],
      });
      return result.canceled ? null : result.filePaths[0];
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
    for (const adapter of adapters) adapter.confirmApproval = commands.confirmOperation;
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
      resources: commands.resources,
      computerModeSaved: commands.computerModeSaved,
      handle,
      exclusive,
      directory,
      store,
      localFiles,
      attachmentDownloads,
      currentScene: () => chat.currentScene()?.scene_id,
      approvalDialogs,
      errorLog,
      window: () => lifecycle.window,
      browser: () => lifecycle.browser,
    });
    desktopNotifications.registerIpc(handle, exclusive, (endpoint, sceneId, sender) => {
      proxy.endComputerTurn(endpoint, sceneId, sender);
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
    registerPortalIpc({
      handle,
      exclusive,
      controller: portalController,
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
        if (lifecycle.tray) updateTrayMenu(lifecycle.tray, showWindow);
      },
    );
    app.once('will-quit', stopLocale);
    cancelTownPairing = registerTownIpc({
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
    const collectWork = () =>
      void workNetwork.collectResults().catch((error) => errorLog.report('work-results', error));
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
    workNetwork.approvalWaitSince = (endpoint, taskId) =>
      (store.connection?.endpoint === endpoint
        ? commands.resources.taskWaitSince(taskId)
        : undefined) ?? approvalDialogs.taskWaitSince(endpoint, taskId);
    workNetwork.readDetails = chatIpc.taskDetails;
    // Also reconcile missed notifications, scheduled rules and native executor results.
    const workResultsTimer = setInterval(collectWork, 4000);
    app.once('will-quit', () => clearInterval(workResultsTimer));
    installApplicationMenu(showWindow, showUpdates);
    lifecycle.tray = createApplicationTray(showWindow);
    lifecycle.openWhenReady(() => appearance.palette);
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
