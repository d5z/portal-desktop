import { sendDesktopEvent } from '../app/events';
import { showConfirmation } from '../app/confirmation';
import { app, net, type BrowserWindow } from 'electron';
import { access, readFile } from 'node:fs/promises';
import { removeFile as rm } from '../platform/file-operations';
import path from 'node:path';
import type { SaveSettings } from '../../shared/types';
import { BackgroundPoll } from '../app/background-poll';
import { ClientErrorLog } from '../app/error-log';
import type { MutationQueue } from '../app/mutations';
import { isPackagedClient } from '../app/resources';
import { SettingsStore } from '../app/settings';
import { ChatProxy } from '../chat/proxy';
import type { Connection } from '../chat/connection';
import { verifyBeingConnection } from '../chat/ready';
import { ClientInstall } from '../updates/client-install';
import { loadRuntimeBundle, RuntimeUpdater, type RuntimeUpdateResult } from '../updates/runtime';
import { PortalRuntimeError } from '../../shared/errors';
import { atomic, BackgroundPortal, portalBinaryName } from './background';
import { ExternalPortalObserver } from './external';
import { OrphanPortalRecovery } from './orphan';
import { readSubagentConfig, setSubagentEnabled, saveSubagentPreferences, syncSubagentModel } from '../subagent/setup';
import { portalConfig } from './config';
import { PortalSupervisor } from './supervisor';
import { PortalTakeover } from './takeover';
import { WindowsForcePortal } from './windows-force';
/** Owns Portal startup, takeover, recovery and install shutdown as one state machine. */
export async function createPortalController(options: {
  directory: string; binary: string; store: SettingsStore; portal: PortalSupervisor; background: BackgroundPortal;
  errorLog: ClientErrorLog; mutations: MutationQueue; proxy: ChatProxy; startupNotice?: string;
  window(): BrowserWindow | null; isQuitting(): boolean;
  reusePreviousConfig(): Promise<void>; connectionChanged(): void;
  cleanup(): Promise<void>; quit(): void; resumeAfterFailedShutdown(): Promise<void>;
}) {
  const { directory, binary, store, portal, background, errorLog, proxy, window: getWindow,
    isQuitting, reusePreviousConfig } = options;
  const exclusive = options.mutations.run;
  let recoveryBlocked = false;
  const clientInstall = new ClientInstall(directory, background);
  let installIntent = await clientInstall.read();
  const finishClientInstall = async () => {
    await clientInstall.finish();
    installIntent = null;
    if (process.platform === 'darwin' && background.installedService) {
      await background.pruneServices(background.installedService, null, store.settings);
    }
  };
  // Only a failed runtime rollback blocks mutations. A pending client install
  // can be superseded safely even when Portal startup or Being is unavailable.
  const recoverRuntime = async () => {
    installIntent = await clientInstall.read();
    try {
      const recovered = await new RuntimeUpdater(directory, background).recover(installIntent);
      recoveryBlocked = false;
      return recovered;
    } catch (error) {
      recoveryBlocked = true;
      throw error;
    }
  };
  let startupDeferred = false;
  let startupNotice = options.startupNotice;
  let startupConnectionNotice: { endpoint: string; message: string } | undefined;
  let runtimeUpdate: RuntimeUpdateResult = { phase: 'current', message: 'Portal 升级状态将在启动检查后显示。' };
  const verifyConnection = async () => {
    if (!store.connection?.homeAccountId) await reusePreviousConfig();
    await verifyBeingConnection(store.connection, net.fetch.bind(net) as typeof fetch,
      result => errorLog.info('portal-being-check', JSON.stringify(result)));
    startupNotice = undefined;
    startupConnectionNotice = undefined;
  };
  const externalPortal = new ExternalPortalObserver();
  const orphanPortal = new OrphanPortalRecovery(directory);
  const forcePortal = new WindowsForcePortal();
  const ownedRoot = () => background.installedService?.label === background.label && !background.installedService.existing ? background.installedService.root : undefined;
  const publishBackground = async () => {
    const state = await background.portalState();
    if (takeover.holdMessage) {
      startupNotice = errorLog.report('portal-takeover', takeover.holdMessage, 'Portal 切换未完成，请检查日志后重试。');
      portal.state = { ...state, phase: 'error', managed: false, message: startupNotice };
      portal.emit('state', portal.state); return;
    }
    portal.state = state;
    portal.emit('state', portal.state);
  };
  const takeover = new PortalTakeover(directory, {
    discover: async (connection, force) => force ? forcePortal.conflicts(connection) : [
      ...await externalPortal.conflicts(connection, ownedRoot()), ...await orphanPortal.conflicts(connection),
    ],
    preflight: async (targets, force) => {
      await verifyConnection();
      // Our foreground engine already uses this profile's saved settings.
      // Import only external configs, not an older generated foreground TOML.
      if (!force && !store.connection?.homeAccountId) await store.reusePortalConfig(targets.filter(item => !item.orphan).map(item => item.service?.configPath || path.join(item.root, 'portal.toml')));
      await store.save(store.settings);
      if (isPackagedClient()) await loadRuntimeBundle(process.resourcesPath);
      else await access(binary);
    },
    stop: async (target, force) => {
      if (force) {
        const details = await forcePortal.stop(target);
        errorLog.report('portal-force-stop', `runtime=${target.root}\n${details}`);
      } else if (target.orphan) await orphanPortal.stop(target);
      else await background.unload(target.service!);
    },
  });
  const startClientPortal = async (replacing = false, restart = false) => {
    const connection = store.connection;
    if (!connection) throw new Error('请先连接 Being。');
    if (connection.homeAccountId) {
      if (restart) await portal.stop();
      await launchHomePortal(connection);
      return;
    }
    errorLog.info('portal-start', JSON.stringify({ endpoint: connection.endpoint, portalName: store.settings.portalName,
      mode: store.settings.backgroundEnabled ? 'background' : 'foreground', replacing, restart,
      binary: store.settings.portalBinary, configPath: store.settings.portalConfigPath }));
    if (restart) await portal.stop();
    if (isPackagedClient()) await loadRuntimeBundle(process.resourcesPath);
    if (replacing) await portal.stop();
    await store.save(store.settings);
    // Default inference uses the current Loom identity, independently of the Being's main model.
    let subagentChanged = false;
    const generatedConfigPath = path.join(directory, 'desktop-portal.toml');
    const configPath = store.settings.portalConfigPath || generatedConfigPath;
    const service = background.installedService;
    // Upgrades can retain a generated TOML under an older service directory.
    // Its model settings still belong to Desktop even after the file is edited.
    const ownsGeneratedConfig = configPath === generatedConfigPath ||
      service?.configPath === configPath && !service.existing && service.label === background.label &&
      (service.generatedConfig || path.dirname(path.dirname(configPath)) === background.runtimeDirectory && path.basename(configPath) === 'portal.toml');
    if (ownsGeneratedConfig) {
      try {
        subagentChanged = await syncSubagentModel(directory, store.settings, connection, net.fetch.bind(net) as typeof fetch);
        if (!store.settings.portalConfigPath) {
          await store.save({ ...store.settings, portalConfigPath: generatedConfigPath });
        }
      } catch (error) {
        // A changed identity must never run with the previous Being's model token.
        // Keep other Portal tools available, but disable the rejected default.
        subagentChanged = (await readSubagentConfig(directory, store.settings)).enabled !== false;
        await setSubagentEnabled(directory, {
          ...store.settings, portalConfigPath: configPath,
        }, false);
        await store.save({ ...store.settings, portalConfigPath: configPath });
        errorLog.report('subagent-model-sync', error);
      }
    }
    if (store.settings.backgroundEnabled) {
      await portal.stop();
      await background.enable(store.settings, connection, restart || subagentChanged, installIntent?.services.map(item => item.service));
      await publishBackground();
    } else {
      if (background.state.enabled) await background.disable();
      await portal.start(store.settings, connection);
      await portal.waitReady();
    }
    errorLog.info('portal-local-ready', JSON.stringify({ endpoint: connection.endpoint, pid: portal.state.pid,
      phase: portal.state.phase, relayVerified: portal.state.phase === 'connected' }));
  };
  const publishCurrentPortal = async () => { if (takeover.holdMessage || !portal.managing) await publishBackground(); };
  const connectionDefaults = async (input: Pick<SaveSettings, 'connectionLink'>) => {
    const connection = store.resolveConnection(input);
    if (connection.endpoint === store.connection?.endpoint && background.installedService) {
      return { portalName: store.settings.portalName, source: '当前本机配置' };
    }
    const targets = await externalPortal.conflicts(connection, ownedRoot());
    const previous = targets.find(item => item.service?.name);
    return { portalName: previous?.service?.name || store.settings.portalName, source: previous?.root };
  };
  const homeConfigPath = path.join(directory, 'desktop-portal.toml');
  const save = async (input: SaveSettings, modelRequest: typeof fetch = net.fetch.bind(net) as typeof fetch) => {
    const previous = { ...store.settings }; const previousConnection = store.savedConnection;
    const previousDirectLoom = store.directLoom;
    const previousPortalRunning = portal.managing;
    let modelBackup: { path: string; contents: string | null } | undefined;
    let modelWritten = false, restartAttempted = false;
    let resumeService: BackgroundPortal['installedService'] = null;
    try {
      // Stage the candidate in memory while model verification and Portal
      // takeover are still reversible. SettingsStore commits the connection
      // file only after this transaction reaches a successful start.
      await store.save(input, false);
      errorLog.info('portal-settings', JSON.stringify({ event: 'staged', endpoint: store.connection!.endpoint,
        endpointChanged: previousConnection?.endpoint !== store.connection!.endpoint,
        credentialChanged: previousConnection?.token !== store.connection!.token,
        backgroundEnabled: store.settings.backgroundEnabled, portalName: store.settings.portalName }));
      await verifyConnection();
      const connection = store.connection!;
      const home = !!connection.homeAccountId;
      const changesModel = !!input.subagentSetup || input.subagentInherit === true || input.subagentEnabled !== undefined;
      const freshHomeConfig = home && previous.portalConfigPath !== homeConfigPath;
      const homeCanStart = connection.authMode === 'loom_token' && /^[a-zA-Z0-9._~-]+$/.test(connection.token);
      if (home && changesModel && !homeCanStart)
        throw new Error('当前 Being 鉴权方式无法启动本机 Portal，暂不能应用 subagent 配置。');
      if (!home && input.connectionLink?.trim()) store.directLoom = true;
      // Reject a candidate before takeover can stop the currently working engine.
      if (changesModel) {
        const file = home ? homeConfigPath : store.settings.portalConfigPath || homeConfigPath;
        const contents = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
        modelBackup = { path: file, contents };
        if (home) store.settings = { ...store.settings, portalConfigPath: homeConfigPath };
      }
      if (input.subagentSetup || input.subagentInherit === true) {
        const configPath = await saveSubagentPreferences(directory, store.settings, input.subagentSetup, store.connection!, modelRequest, {
          defaultThinking: input.subagentDefaultThinking, freshConfig: freshHomeConfig, maxConcurrent: input.subagentConcurrency,
        });
        modelWritten = true;
        await store.save({ ...store.settings, portalConfigPath: configPath }, false);
      }
      if (home) {
        if (input.subagentEnabled !== undefined) {
          if (freshHomeConfig && !modelWritten) await atomic(homeConfigPath, portalConfig(store.settings));
          modelWritten = true;
          await setSubagentEnabled(directory, store.settings, input.subagentEnabled);
        }
        if (homeCanStart) {
          restartAttempted = true;
          await startHomeConnection(connection, true, changesModel);
        }
        await store.save(store.settings, true, connection);
        return;
      }
      await takeover.run(store.connection!, 'manual', async replacing => {
        restartAttempted = true;
        // Discovery may import an old configuration during takeover. The switches
        // explicitly saved in this operation must take precedence over that file.
        store.settings = { ...store.settings, allowExec: input.allowExec, kitsEnabled: input.kitsEnabled };
        // The settings transaction owns the TOML. Keep the old job stopped
        // until either the candidate is ready or the old TOML is back in place.
        if (modelBackup && background.installedService && (await background.refresh()).enabled) {
          resumeService = background.installedService;
          await background.disable();
        }
        if (input.subagentEnabled !== undefined) {
          await portal.stop();
          const configPath = await setSubagentEnabled(directory, store.settings, input.subagentEnabled);
          await store.save({ ...store.settings, portalConfigPath: configPath });
        }
        await startClientPortal(replacing, true);
      });
      await publishCurrentPortal();
      errorLog.info('portal-settings', JSON.stringify({ event: 'applied', endpoint: store.connection!.endpoint,
        pid: portal.state.pid, phase: portal.state.phase }));
    } catch (error) {
      errorLog.info('portal-settings', JSON.stringify({ event: 'rollback', endpoint: previousConnection?.endpoint, restartAttempted }));
      if (modelBackup && (modelWritten || input.subagentEnabled !== undefined)) {
        if (restartAttempted) {
          await portal.stop();
          if (background.state.enabled) await background.disable();
        }
        if (modelBackup.contents === null) await rm(modelBackup.path, { force: true });
        else await atomic(modelBackup.path, modelBackup.contents);
      }
      store.directLoom = previousDirectLoom;
      if (previousConnection) await store.save(previous, true, previousConnection);
      else { store.connection = null; store.settings = previous; }
      options.connectionChanged();
      if (restartAttempted && modelBackup && previousPortalRunning && previousConnection?.homeAccountId) {
        await launchHomePortal(previousConnection, modelBackup.contents !== null).catch(restoreError =>
          errorLog.report('subagent-model-rollback', restoreError));
      }
      if (resumeService && background.installedService === resumeService) {
        await background.load(resumeService);
        await background.waitReady(resumeService);
      }
      throw error;
    }
  };
  const launchHomePortal = async (connection: Connection, preparedModel = false) => {
    if (connection.authMode !== 'loom_token' || !/^[a-zA-Z0-9._~-]+$/.test(connection.token))
      throw new Error('当前 Portal 引擎不支持此 Being 的鉴权方式。');
    if (background.state.enabled) await background.disable();
    const settings = { ...store.settings, portalConfigPath: homeConfigPath };
    if (!preparedModel) {
      // Only reuse settings saved for this Home connection. The default file
      // may otherwise belong to a previously connected account.
      if (store.settings.portalConfigPath !== homeConfigPath)
        await atomic(homeConfigPath, portalConfig(settings));
      try {
        const config = await readSubagentConfig(directory, settings);
        if (config.enabled) await syncSubagentModel(directory, settings, connection, net.fetch.bind(net) as typeof fetch);
      } catch (error) {
        await setSubagentEnabled(directory, settings, false);
        errorLog.report('subagent-model-sync', error);
      }
    }
    await portal.start(settings, connection);
    await portal.waitReady();
  };
  const startHomeConnection = async (connection: Connection, restart = false, preparedModel = false) => {
    if (restart) await portal.stop();
    const started = await takeover.run(connection, restart ? 'manual' : 'automatic', () => launchHomePortal(connection, preparedModel));
    await publishCurrentPortal();
    if (!started) throw new Error('Portal 启动已暂停，请在本机设置中重试。');
  };
  const requestPortalStart = async (restart = false) => {
    if (store.connection?.homeAccountId) {
      await verifyBeingConnection(store.connection, net.fetch.bind(net) as typeof fetch);
      await startHomeConnection(store.connection, restart);
      return portal.state;
    }
    if (startupDeferred || recoveryBlocked || installIntent) {
      await restoreStartup('manual');
      if (startupDeferred || recoveryBlocked) throw new Error(startupConnectionNotice?.message || startupNotice || runtimeUpdate?.message);
      return portal.state;
    }
    if (restart && portal.state.managed === false) throw new Error('当前 Portal 由外部管理，请使用原管理方式重启。');
    if (!store.connection) throw new Error('请先连接 Being。');
    await verifyConnection();
    await takeover.run(store.connection, 'manual', replacing => startClientPortal(replacing, restart));
    await publishCurrentPortal(); return portal.state;
  };
  const forceStart = async () => {
    if (process.platform !== 'win32') throw new Error('强制接管目前仅支持 Windows。');
    if (store.connection?.homeAccountId) throw new Error('Home 连接请使用常规启动。');
    if (!store.connection) throw new Error('请先连接 Being。');
    await verifyConnection();
    if (isPackagedClient()) await loadRuntimeBundle(process.resourcesPath);
    else await access(binary);
    await takeover.run(store.connection, 'manual', async () => {
      // Force recovery always selects the bundled engine, preserves user settings,
      // and waits for local readiness before reporting a successful replacement.
      await portal.stop();
      if (background.installedService) {
        await background.disable();
        // Do not reuse a stale binary just because its settings fingerprint matches.
        await background.forget();
      }
      await store.save({ ...store.settings, portalBinary: binary });
      await startClientPortal(true);
      startupDeferred = false;
      if (installIntent) await finishClientInstall();
    }, false, true);
    await publishCurrentPortal(); return portal.state;
  };
  const stop = async () => {
    if (portal.state.managed === false) throw new Error('当前 Portal 由外部管理，请使用原管理方式停止。');
    if (background.state.enabled) {
      await background.disable();
      await store.save({ ...store.settings, backgroundEnabled: false });
      await publishBackground(); return portal.state;
    }
    return portal.stop();
  };
  let handlingConflict = false;
  let portalNoticeIdentity = '';
  let diagnosticIdentity = '';
  portal.on('state', state => {
    const diagnostic = { phase: state.phase, pid: state.pid, managed: state.managed, runtimePath: state.runtimePath,
      endpoint: state.beingEndpoint, portalName: state.portalName, message: state.message };
    const signature = JSON.stringify(diagnostic);
    const diagnosticChanged = signature !== diagnosticIdentity;
    if (diagnosticChanged) {
      diagnosticIdentity = signature;
      errorLog.info('portal-state-change', signature);
    }
    // A background Portal can reconnect after the one-off startup check failed.
    // Retire that check's notice before notifying the renderer to refresh its snapshot.
    if (startupConnectionNotice && state.phase === 'connected' &&
        state.beingEndpoint === startupConnectionNotice.endpoint && state.beingEndpoint === store.connection?.endpoint) {
      startupConnectionNotice = undefined;
    }
    const identity = JSON.stringify([state.portalName, state.beingEndpoint, state.phase, state.pid]);
    if (identity !== portalNoticeIdentity) { portalNoticeIdentity = identity; proxy.portalStateChanged(); }
    if (state.phase === 'error' || state.phase === 'external') {
      if (diagnosticChanged && state.logs.length) errorLog.report('portal-runtime', state.logs.slice(-60).join('\n'));
      state = { ...state, message: errorLog.report('portal-state', state.message, 'Portal 启动未完成，请查看日志后重试。') };
      portal.state = state;
    }
    const window = getWindow();
    if (window && !window.isDestroyed()) sendDesktopEvent(window.webContents, 'beings:portal-state', state);
    // A competing service can start between discovery and launch. Resolve that
    // race once through the same stop/start path, never from a retry timer.
    if (state.conflict && !handlingConflict && !takeover.holdMessage && !isQuitting()) {
      handlingConflict = true;
      void exclusive(async () => {
        if (background.state.enabled && !background.state.running) await background.disable();
        if (store.connection) await takeover.run(store.connection, 'automatic', startClientPortal, true);
        await publishBackground();
      }).catch(error => {
        portal.state = { phase: 'error', managed: false, message: errorLog.report('portal-conflict', error, 'Portal 切换未完成，请检查日志后重试。'), logs: [] };
        portal.emit('state', portal.state);
      }).finally(() => { handlingConflict = false; });
    }
  });
  async function restoreStartup(intent: 'manual' | 'automatic' = 'automatic') {
    const updater = new RuntimeUpdater(directory, background);
    let title = 'Portal 恢复检查未完成';
    let stage = '读取安装与升级恢复记录';
    let targetPortalVersion: string | undefined;
    let fromClientVersion = installIntent?.from;
    try {
      // Local rollback must not depend on network availability or takeover holds.
      const recovered = await recoverRuntime();
      fromClientVersion = installIntent?.from;
      if (!store.connection) {
        if (installIntent) {
          stage = '清除安装交接记录';
          await finishClientInstall();
          runtimeUpdate = { phase: 'current', message: '客户端已安装；连接配置完成后使用客户端 Portal。' };
        }
        return;
      }
      const connection = store.connection;
      if (connection.homeAccountId) return;
      const resumeInstalledRuntime = async () => {
        if (!installIntent) return;
        await clientInstall.resume(installIntent, async () => {
          const service = background.installedService;
          // The newly installed bundle may be the one that failed. Resume the
          // preserved engine, not that bundle, for a foreground-only client.
          const settings = service ? {
            ...store.settings,
            portalBinary: path.join(service.root, portalBinaryName()),
            portalConfigPath: service.configPath
          } : store.settings;
          const runtime = service?.environment?.HEART_PORTAL_RUNTIME_DIR;
          await portal.start(settings, connection, runtime ? { HEART_PORTAL_RUNTIME_DIR: runtime } : undefined);
          await portal.waitReady();
        });
        installIntent = null;
      };
      if (recovered && background.installedService) {
        stage = '恢复旧服务的启动方式';
        await resumeInstalledRuntime();
        await takeover.clearRuntimeFailure(connection);
        recoveryBlocked = false;
        startupDeferred = false;
        runtimeUpdate = { phase: 'error', message: '已恢复上次未完成升级前的 Portal；本次启动不再自动重试升级。' };
        await publishCurrentPortal();
        return;
      }
      try { await verifyConnection(); startupDeferred = false; }
      catch (error) {
        startupDeferred = true;
        const message = errorLog.report('startup-connection', error, '连接检查失败，请检查设置后重试。');
        startupConnectionNotice = { endpoint: connection.endpoint, message };
        runtimeUpdate = { phase: 'skipped', message };
        portal.state = { phase: 'stopped', message, logs: [] };
        // Retain the install intent; it can be resumed or superseded offline.
        return;
      }
      title = installIntent ? 'Portal 更新未完成' : '本地 Portal 启动未完成';
      stage = '检查旧实例与服务接管记录';
      await takeover.run(connection, intent, async replacing => {
        if (replacing) {
          stage = '接管并启动本地 Portal';
          await startClientPortal(true);
          if (installIntent) { stage = '清除安装交接记录'; await finishClientInstall(); }
          stage = '结束服务接管';
          return;
        }
        if (isPackagedClient()) {
          stage = '校验客户端附带的 Portal';
          const { bundle, binary: bundledBinary } = await loadRuntimeBundle(process.resourcesPath);
          targetPortalVersion = bundle.portalVersion;
          try { runtimeUpdate = await updater.sync(bundledBinary, bundle, store.settings, connection, installIntent); }
          catch (error) {
            stage = updater.step || '同步客户端运行时';
            if (installIntent || updater.switchingRuntime) title = 'Portal 更新未完成';
            if (error instanceof PortalRuntimeError && error.reason === 'registration-restored' && installIntent) {
              try { await resumeInstalledRuntime(); }
              catch (resumeError) { throw new PortalRuntimeError('resume-failed', { cause: new AggregateError([error, resumeError]) }); }
            }
            throw error;
          }
          if (runtimeUpdate.phase !== 'skipped') {
            if (runtimeUpdate.phase === 'current' || runtimeUpdate.phase === 'updated') {
              const service = background.installedService!;
              stage = '保存 Portal 配置路径';
              await store.save({ ...store.settings, portalConfigPath: service.configPath, workspace: service.cwd || store.settings.workspace });
              stage = '按配置启动本地 Portal';
              await startClientPortal(false);
              if (installIntent) { stage = '清除安装交接记录'; await finishClientInstall(); }
            }
            stage = '发布服务状态并结束接管';
            await publishCurrentPortal();
            // The replacement follows the existing background/foreground preference.
            return;
          }
          stage = '保存客户端引擎路径';
          await store.save({ ...store.settings, portalBinary: bundledBinary });
          runtimeUpdate = { phase: 'current', message: '已选择随客户端附带的 Portal，下次启动按原配置运行。', portalVersion: bundle.portalVersion };
        }
        // Opening the client starts its Portal. Login startup and keeping it
        // alive after the client exits are separate preferences.
        stage = '按配置启动本地 Portal';
        await startClientPortal(false);
        if (installIntent) { stage = '清除安装交接记录'; await finishClientInstall(); }
        stage = '结束服务接管';
      });
      stage = '发布本地 Portal 状态';
      await publishCurrentPortal();
    } catch (error) {
      recoveryBlocked = await access(path.join(directory, 'runtime-update.json')).then(() => true, () => false);
      const message = errorLog.report('portal-startup', error, title + '，请查看日志后重试。', {
        title, stage, intent, clientVersion: app.getVersion(), fromClientVersion, targetPortalVersion,
        configuredBinary: store.settings.portalBinary, configuredWorkspace: store.settings.workspace,
        configPath: store.settings.portalConfigPath,
        service: background.installedService?.label, serviceRoot: background.installedService?.root,
        lastPortalPhase: portal.state.phase, recoveryBlocked,
      });
      runtimeUpdate = { phase: 'error', message };
      portal.state = { phase: 'error', message, logs: [] };
      portal.emit('state', portal.state);
      const window = getWindow();
      if (!isQuitting() && window) void showConfirmation(window, { title, message, buttons: ['知道了'] });
    }
  }
  const shutdown = async (target: string, handoff?: () => Promise<void>) => {
    try {
      await recoverRuntime();
      await clientInstall.shutdown(app.getVersion(), target, store.connection, portal.managing, {
        cleanup: options.cleanup, handoff, quit: options.quit,
        startForeground: async () => {
          const connection = store.connection;
          if (!connection) return;
          if (connection.homeAccountId) {
            if (connection.token && /^[a-zA-Z0-9._~-]+$/.test(connection.token)) await launchHomePortal(connection);
          } else await portal.start(store.settings, connection);
        },
      });
    } catch (error) {
      await options.resumeAfterFailedShutdown();
      installIntent = await clientInstall.read();
      throw error;
    }
  };
  const startPolling = () => {
    const observer = new BackgroundPoll({
      revision: () => options.mutations.revision,
      allowed: () => !isQuitting() && !options.mutations.pending && !portal.managing && Boolean(store.connection),
      read: () => background.observe(),
      publish: value => {
        background.acceptObservation(value);
        // Preserve takeover diagnostics until the user resolves the conflict.
        if (takeover.holdMessage) return;
        portal.state = value.portal;
        portal.emit('state', value.portal);
      },
      error: error => {
        errorLog.report('background-poll', error);
        portal.state = { phase: 'error', message: '后台状态查询失败，将降低频率重试；可在本机设置中检查服务。', logs: [] };
        portal.emit('state', portal.state);
      },
    });
    const backgroundPoll = setInterval(() => { void observer.tick(); }, 1000);
    backgroundPoll.unref();
    return () => clearInterval(backgroundPoll);
  };
  return {
    subagentConfig: () => readSubagentConfig(directory, store.settings),
    save, connectionDefaults, startHomeConnection, start: requestPortalStart, forceStart, stop, restoreStartup, shutdown, startPolling,
    get notice() { return [startupNotice, startupConnectionNotice?.message].filter(Boolean).join('\n') || undefined; },
    get recoveryBlocked() { return recoveryBlocked; },
    diagnostics: () => ({
      recoveryBlocked, runtime: runtimeUpdate, takeover: takeover.holdMessage,
      install: installIntent && {
        from: installIntent.from, target: installIntent.target, foreground: installIntent.foreground,
        services: installIntent.services.map(({ service, enabled }) => ({ root: service.root, label: service.label, enabled }))
      }
    }),
  };
}
export type PortalController = Awaited<ReturnType<typeof createPortalController>>;
