import { showConfirmation } from '../app/confirmation';
import { clientVersion } from '../app/branding';
import { t } from '../locales/portal';
import { sendDesktopEvent } from '../app/events';
import { app, net, type BrowserWindow } from 'electron';
import { createHash } from 'node:crypto';
import { access, readFile, realpath } from 'node:fs/promises';
import { removeFile as rm, writeFileAtomically } from '../platform/file-operations';
import path from 'node:path';
import type { SaveSettings } from '../../shared/types';
import type { ClientUpdateResult } from '../../shared/host/system';
import {
  clearWorkspaceChange,
  verifyWorkspaceTarget,
  copyWorkspace,
  setManagedWorkspace,
  recordWorkspaceChange,
  type WorkspaceChange,
} from './workspace';
import { BackgroundPoll } from '../app/background-poll';
import { type ClientErrorLog } from '../app/error-log';
import type { MutationQueue } from '../app/mutations';
import { isPackagedClient } from '../app/resources';
import { type SettingsStore } from '../app/settings';
import { type ChatProxy } from '../chat/proxy';
import { supportsHomePortal, type Connection } from '../chat/connection';
import { verifyBeingConnection } from '../chat/ready';
import { ClientInstall, clientLaunchResult } from '../updates/client-install';
import { loadRuntimeBundle, RuntimeUpdater, type RuntimeUpdateResult } from '../updates/runtime';
import { PortalRuntimeError } from '../../shared/errors';
import type { BackgroundPortal } from './background';
import { portalBinaryName } from './executable';
import { ExternalPortalObserver } from './external';
import { OrphanPortalRecovery } from './orphan';
import {
  canUpdateProfileLive,
  readSubagentConfig,
  setSubagentEnabled,
  saveSubagentPreferences,
  syncSubagentModel,
} from '../subagent/setup';
import { type PortalSupervisor } from './supervisor';
import { PortalTakeover } from './takeover';
import { WindowsForcePortal } from './windows-force';
/** Owns Portal startup, takeover, recovery and install shutdown as one state machine. */
export async function createPortalController(options: {
  directory: string;
  binary: string;
  store: SettingsStore;
  portal: PortalSupervisor;
  background: BackgroundPortal;
  errorLog: ClientErrorLog;
  mutations: MutationQueue;
  proxy: ChatProxy;
  startupNotice?: string;
  onClientUpdate?(result: ClientUpdateResult): void;
  pauseWork?(): Promise<() => void>;
  migrateWork?(endpoint: string, from: string, to: string): Promise<void>;
  workspaceChanged?(endpoint: string): void;
  window(): BrowserWindow | null;
  isQuitting(): boolean;
  reusePreviousConfig(): Promise<void>;
  connectionChanged(): void;
  cleanup(): Promise<void>;
  quit(): void;
  resumeAfterFailedShutdown(): Promise<void>;
}) {
  const {
    directory,
    binary,
    store,
    portal,
    background,
    errorLog,
    proxy,
    window: getWindow,
    isQuitting,
    reusePreviousConfig,
  } = options;
  const exclusive = options.mutations.run;
  let recoveryBlocked = false;
  const clientInstall = new ClientInstall(directory, background);
  let installIntent = await clientInstall.read();
  // Portal recovery may consume the record or fail independently of the client launch.
  let clientUpdate: ClientUpdateResult | undefined;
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
  let runtimeUpdate: RuntimeUpdateResult = { phase: 'current', message: t('statusPending') };
  const verifyConnection = async () => {
    if (!store.connection?.homeAccountId) await reusePreviousConfig();
    await verifyBeingConnection(store.connection, net.fetch.bind(net) as typeof fetch, (result) =>
      errorLog.info('portal-being-check', JSON.stringify(result)),
    );
    startupNotice = undefined;
    startupConnectionNotice = undefined;
  };
  // Use the client's resources even when inspecting a separately installed Portal.
  const macPython = path.join(path.dirname(binary), 'portal-runtime/python/bin/python3');
  const externalPortal = new ExternalPortalObserver(macPython);
  const orphanPortal = new OrphanPortalRecovery(directory, macPython);
  const forcePortal = new WindowsForcePortal();
  const ownedRoot = () =>
    background.installedService?.label === background.label && !background.installedService.existing
      ? background.installedService.root
      : undefined;
  const publishBackground = async () => {
    const state = await background.portalState();
    if (takeover.holdMessage) {
      startupNotice = errorLog.report('portal-takeover', takeover.holdMessage, t('switchFailed'));
      portal.state = {
        ...state,
        phase: 'error',
        managed: false,
        messageKey: undefined,
        message: startupNotice,
      };
      portal.emit('state', portal.state);
      return;
    }
    portal.state = state;
    portal.emit('state', portal.state);
  };
  const takeover = new PortalTakeover(directory, {
    discover: async (connection, force) =>
      force
        ? forcePortal.conflicts(connection)
        : [
            ...(await externalPortal.conflicts(connection, ownedRoot())),
            ...(await orphanPortal.conflicts(connection)),
          ],
    preflight: async (targets, force) => {
      await verifyConnection();
      // Our foreground engine already uses this profile's saved settings.
      // Import only external configs, not an older generated foreground TOML.
      if (!force && !store.connection?.homeAccountId)
        await store.reusePortalConfig(
          targets
            .filter((item) => !item.orphan)
            .map((item) => item.service?.configPath || path.join(item.root, 'portal.toml')),
        );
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
  const startClientPortal = async (replacing = false, restart = false, preparedModel = false) => {
    const connection = store.connection;
    if (!connection) throw new Error(t('connectFirst'));
    if (connection.homeAccountId) {
      if (restart) await portal.stop();
      await launchHomePortal(connection);
      return;
    }
    errorLog.info(
      'portal-start',
      JSON.stringify({
        endpoint: connection.endpoint,
        portalName: store.settings.portalName,
        mode: store.settings.backgroundEnabled ? 'background' : 'foreground',
        replacing,
        restart,
        binary: store.settings.portalBinary,
        configPath: store.settings.portalConfigPath,
      }),
    );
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
    const ownsGeneratedConfig =
      configPath === generatedConfigPath ||
      (service?.configPath === configPath &&
        !service.existing &&
        service.label === background.label &&
        (service.generatedConfig ||
          (path.dirname(path.dirname(configPath)) === background.runtimeDirectory &&
            path.basename(configPath) === 'portal.toml')));
    if (ownsGeneratedConfig && !preparedModel) {
      try {
        subagentChanged = await syncSubagentModel(
          directory,
          store.settings,
          connection,
          net.fetch.bind(net) as typeof fetch,
        );
        if (!store.settings.portalConfigPath) {
          await store.save({ ...store.settings, portalConfigPath: generatedConfigPath });
        }
      } catch (error) {
        // A changed identity must never run with the previous Being's model token.
        // Keep other Portal tools available, but disable the rejected default.
        subagentChanged = (await readSubagentConfig(directory, store.settings)).enabled !== false;
        await setSubagentEnabled(
          directory,
          {
            ...store.settings,
            portalConfigPath: configPath,
          },
          false,
        );
        await store.save({ ...store.settings, portalConfigPath: configPath });
        errorLog.report('subagent-model-sync', error);
      }
    }
    if (store.settings.backgroundEnabled) {
      await portal.stop();
      await background.enable(
        store.settings,
        connection,
        restart || subagentChanged,
        installIntent?.services.map((item) => item.service),
      );
      await publishBackground();
    } else {
      if (background.state.enabled) await background.disable();
      await portal.start(store.settings, connection);
      await portal.waitReady();
    }
    errorLog.info(
      'portal-local-ready',
      JSON.stringify({
        endpoint: connection.endpoint,
        pid: portal.state.pid,
        phase: portal.state.phase,
        relayVerified: portal.state.phase === 'connected',
      }),
    );
  };
  const publishCurrentPortal = async () => {
    if (takeover.holdMessage || !portal.managing) await publishBackground();
  };
  const connectionDefaults = async (input: Pick<SaveSettings, 'connectionLink'>) => {
    const connection = store.resolveConnection(input);
    if (connection.endpoint === store.connection?.endpoint && background.installedService) {
      return { portalName: store.settings.portalName, source: t('currentConfig') };
    }
    const targets = await externalPortal.conflicts(connection, ownedRoot());
    const previous = targets.find((item) => item.service?.name);
    return {
      portalName: previous?.service?.name || store.settings.portalName,
      source: previous?.root,
    };
  };
  const save = async (
    input: SaveSettings,
    modelRequest: typeof fetch = net.fetch.bind(net) as typeof fetch,
  ) => {
    const signal = input.connectionLink?.trim() ? undefined : store.homeSignal;
    // A pending edit can outlive an account switch to the same Being.
    if (
      (input.subagentProfile || store.connection?.homeAccountId) &&
      input.portalConfigPath &&
      input.portalConfigPath !== store.settings.portalConfigPath
    )
      throw new Error(t('connectFirst'));
    // The running Portal reads profiles at each submission. Editing its catalog must
    // not restart concurrent tasks or stage unrelated workspace settings.
    if (input.subagentProfile) {
      const connection = store.connection;
      if (!connection || input.subagentProfile.endpoint !== connection.endpoint)
        throw new Error(t('connectFirst'));
      if (connection.homeAccountId && !supportsHomePortal(connection))
        throw new Error(t('subagentAuthUnavailable'));
      if (await canUpdateProfileLive(store.settings, input.subagentProfile)) {
        await saveSubagentPreferences(
          directory,
          store.settings,
          input.subagentSetup,
          connection,
          modelRequest,
          {
            signal,
            profile: input.subagentProfile,
            selfHostedModel: input.subagentSelfHostedModel,
            defaultThinking: input.subagentDefaultThinking,
          },
        );
        return;
      }
      input = {
        ...store.settings,
        subagentSetup: input.subagentSetup,
        subagentProfile: input.subagentProfile,
        subagentInherit: input.subagentInherit,
        subagentSelfHostedModel: input.subagentSelfHostedModel,
        subagentDefaultThinking: input.subagentDefaultThinking,
      };
    }
    const previous = { ...store.settings };
    const previousRoot = store.workspaceRoot;
    const changesWorkspace = input.workspace !== previous.workspace;
    if (changesWorkspace && !store.managedPortalConfig) throw new Error(t('externalWorkspace'));
    if (
      input.workspaceChange !== undefined &&
      (!changesWorkspace ||
        input.workspaceChange?.from !== previous.workspace ||
        typeof input.workspaceChange.copy !== 'boolean' ||
        input.portalConfigPath !== previous.portalConfigPath ||
        !store.connection ||
        input.connectionLink)
    )
      throw new Error(t('invalidSettings'));
    const previousConnection = store.savedConnection;
    const previousDirectLoom = store.directLoom;
    const previousPortalRunning = portal.managing;
    const releaseWork =
      changesWorkspace && previousConnection ? await options.pauseWork?.() : undefined;
    let change: WorkspaceChange | undefined;
    let committedEndpoint: string | undefined;
    const commit = async (connection: Connection) => {
      if (change) await verifyWorkspaceTarget(change, store.settings.workspace);
      signal?.throwIfAborted();
      await store.save(store.settings, true, connection);
      if (!change) return;
      if (change.copy) await options.migrateWork?.(connection.endpoint, change.from, change.to);
      committedEndpoint = connection.endpoint;
      await clearWorkspaceChange(directory).catch((error) =>
        errorLog.report('workspace-cleanup', error),
      );
    };
    let configBackup: { path: string; contents: string | null } | undefined;
    let workspaceWritten = false,
      modelWritten = false,
      restartAttempted = false;
    let resumeService: BackgroundPortal['installedService'] = null;
    try {
      // Stage the candidate in memory while model verification and Portal
      // takeover are still reversible. SettingsStore commits the connection
      // file only after this transaction reaches a successful start.
      store.stageSettings();
      await store.save(input, false);
      signal?.throwIfAborted();
      errorLog.info(
        'portal-settings',
        JSON.stringify({
          event: 'staged',
          endpoint: store.connection!.endpoint,
          endpointChanged: previousConnection?.endpoint !== store.connection!.endpoint,
          credentialChanged:
            previousConnection?.token !== store.connection!.token ||
            previousConnection?.relaySecret !== store.connection!.relaySecret,
          backgroundEnabled: store.settings.backgroundEnabled,
          portalName: store.settings.portalName,
        }),
      );
      await verifyConnection();
      signal?.throwIfAborted();
      const connection = store.connection!;
      const home = !!connection.homeAccountId;
      const changesModel =
        !!input.subagentSetup ||
        !!input.subagentProfile ||
        input.subagentInherit === true ||
        input.subagentEnabled !== undefined;
      const homeCanStart = supportsHomePortal(connection);
      if (home && changesModel && !homeCanStart) throw new Error(t('subagentAuthUnavailable'));
      if (!home && input.connectionLink?.trim()) store.directLoom = true;
      // Reject a candidate before takeover can stop the currently working engine.
      if (changesWorkspace && previousConnection?.endpoint === connection.endpoint) {
        const from = previousRoot;
        const to = await realpath(store.settings.workspace);
        const profile = createHash('sha256').update(connection.endpoint).digest('hex');
        const copy = !!input.workspaceChange?.copy;
        change = {
          profile,
          owner: store.workspaceOwner,
          from,
          to,
          copy,
          previous: previous.workspace,
          workspace: store.settings.workspace,
        };
        const retry = await recordWorkspaceChange(directory, change);
        if (copy) {
          if (background.installedService && (await background.refresh()).enabled) {
            resumeService = background.installedService;
            await background.disable();
          }
          restartAttempted = true;
          await portal.stop();
          await copyWorkspace(from, to, retry);
        }
      }
      if (changesModel || changesWorkspace) {
        const file = store.settings.portalConfigPath || path.join(directory, 'desktop-portal.toml');
        const contents = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null;
          throw error;
        });
        configBackup = { path: file, contents };
        if (changesWorkspace && contents !== null) {
          if (!store.managedPortalConfig) throw new Error(t('externalWorkspace'));
          await setManagedWorkspace(file, contents, store.settings.workspace);
          workspaceWritten = true;
        }
      }
      if (input.subagentSetup || input.subagentProfile || input.subagentInherit === true) {
        const configPath = await saveSubagentPreferences(
          directory,
          store.settings,
          input.subagentSetup,
          connection,
          modelRequest,
          {
            signal,
            profile: input.subagentProfile,
            selfHostedModel: input.subagentSelfHostedModel,
            defaultThinking: input.subagentDefaultThinking,
            maxConcurrent: input.subagentConcurrency,
          },
        );
        modelWritten = true;
        await store.save({ ...store.settings, portalConfigPath: configPath }, false);
      }
      if (home) {
        if (input.subagentEnabled !== undefined) {
          if (input.subagentEnabled && !modelWritten)
            await syncSubagentModel(
              directory,
              store.settings,
              connection,
              modelRequest,
              'enable',
              signal,
            );
          else await setSubagentEnabled(directory, store.settings, input.subagentEnabled, signal);
          modelWritten = true;
        }
        signal?.throwIfAborted();
        if (homeCanStart) {
          restartAttempted = true;
          await startHomeConnection(connection, 'manual', !change?.copy, changesModel);
        }
        await commit(connection);
        return;
      }
      const started = await takeover.run(store.connection!, 'manual', async (replacing) => {
        restartAttempted = true;
        // Discovery may import an old configuration during takeover. The switches
        // explicitly saved in this operation must take precedence over that file.
        store.settings = {
          ...store.settings,
          allowExec: input.allowExec,
          kitsEnabled: input.kitsEnabled,
        };
        // The settings transaction owns the TOML. Keep the old job stopped
        // until either the candidate is ready or the old TOML is back in place.
        if (configBackup && background.installedService && (await background.refresh()).enabled) {
          resumeService = background.installedService;
          await background.disable();
        }
        if (input.subagentEnabled !== undefined) {
          await portal.stop();
          const configPath = await setSubagentEnabled(
            directory,
            store.settings,
            input.subagentEnabled,
          );
          await store.save({ ...store.settings, portalConfigPath: configPath });
        }
        // Do not replace the just-verified default if a second catalog lookup fails.
        const preparedModel =
          modelWritten &&
          !input.subagentProfile &&
          configBackup?.path === store.settings.portalConfigPath &&
          connection.endpoint === store.connection?.endpoint &&
          connection.token === store.connection.token;
        await startClientPortal(replacing, true, preparedModel);
      });
      await publishCurrentPortal();
      if (!started) throw new Error(t('startupPaused'));
      await commit(connection);
      errorLog.info(
        'portal-settings',
        JSON.stringify({
          event: 'applied',
          endpoint: store.connection!.endpoint,
          pid: portal.state.pid,
          phase: portal.state.phase,
        }),
      );
    } catch (error) {
      errorLog.info(
        'portal-settings',
        JSON.stringify({
          event: 'rollback',
          endpoint: previousConnection?.endpoint,
          restartAttempted,
        }),
      );
      if (
        configBackup &&
        (workspaceWritten ||
          (changesWorkspace && configBackup.contents === null) ||
          modelWritten ||
          input.subagentEnabled !== undefined)
      ) {
        if (restartAttempted) {
          if (portal.managing) await portal.stop();
          if (background.state.enabled) await background.disable();
        }
        if (configBackup.contents === null) await rm(configBackup.path, { force: true });
        else await writeFileAtomically(configBackup.path, configBackup.contents);
      }
      store.directLoom = previousDirectLoom;
      if (previousConnection) await store.save(previous, true, previousConnection);
      else {
        store.connection = null;
        store.settings = previous;
      }
      options.connectionChanged();
      if (
        restartAttempted &&
        previousPortalRunning &&
        previousConnection &&
        store.connectionAllowed &&
        (previousConnection.homeAccountId || change)
      ) {
        try {
          if (previousConnection.homeAccountId)
            await launchHomePortal(previousConnection, !!configBackup?.contents);
          else await startClientPortal(false, true);
          if (await takeover.clearRuntimeFailure(previousConnection)) startupNotice = undefined;
        } catch (restoreError) {
          errorLog.report('subagent-model-rollback', restoreError);
        }
      }
      if (resumeService && background.installedService === resumeService) {
        await background.load(resumeService);
        await background.waitReady(resumeService);
      }
      throw error;
    } finally {
      store.endSettingsChange();
      releaseWork?.();
      if (committedEndpoint) options.workspaceChanged?.(committedEndpoint);
    }
  };
  const launchHomePortal = async (connection: Connection, preparedModel = false) => {
    if (!supportsHomePortal(connection)) throw new Error(t('unsupportedAuth'));
    if (connection !== store.connection) throw new DOMException(t('connectFirst'), 'AbortError');
    const signal = store.homeSignal!;
    if (background.state.enabled) await background.disable();
    signal.throwIfAborted();
    const settings = store.settings;
    if (!preparedModel) {
      await store.prepareHomeConfig(connection, settings);
      try {
        await syncSubagentModel(
          directory,
          settings,
          connection,
          net.fetch.bind(net) as typeof fetch,
          'startup',
          signal,
        );
      } catch (error) {
        signal.throwIfAborted();
        await setSubagentEnabled(directory, settings, 'sync-failed', signal);
        errorLog.report('subagent-model-sync', error);
      }
    }
    signal.throwIfAborted();
    await portal.start(settings, connection, undefined, signal);
    await portal.waitReady();
    signal.throwIfAborted();
  };
  const startHomeConnection = async (
    connection: Connection,
    intent: 'manual' | 'automatic',
    restart = false,
    preparedModel = false,
  ) => {
    if (!supportsHomePortal(connection)) throw new Error(t('unsupportedAuth'));
    if (connection !== store.connection) throw new Error(t('connectFirst'));
    if (restart) await portal.stop();
    const wasPaused = !!takeover.holdMessage;
    // Keep the foreground failure and its native cause. A disabled background
    // service can still have logs from a different launch or Being.
    const publishFailure = (error: unknown) => {
      if (portal.managing || !takeover.holdMessage) return;
      startupNotice = errorLog.report('portal-takeover', error, t('startupIncomplete'));
      portal.state = {
        phase: 'error',
        managed: false,
        beingEndpoint: connection.endpoint,
        portalName: store.settings.portalName,
        message: startupNotice,
        logs: portal.state.beingEndpoint === connection.endpoint ? portal.state.logs : [],
      };
      portal.emit('state', portal.state);
    };
    let started: boolean;
    try {
      started = await takeover.run(connection, intent, () =>
        launchHomePortal(connection, preparedModel),
      );
    } catch (error) {
      publishFailure(error);
      throw error;
    }
    if (!started) {
      publishFailure(takeover.holdMessage);
      throw new Error(t('startupPaused'));
    }
    if (wasPaused) startupNotice = undefined;
  };
  const requestPortalStart = async (restart = false) => {
    const current = store.connection;
    if (current?.homeAccountId) {
      await verifyBeingConnection(current, net.fetch.bind(net) as typeof fetch);
      await startHomeConnection(current, 'manual', restart);
      return portal.state;
    }
    if (startupDeferred || recoveryBlocked || installIntent) {
      await restoreStartup('manual');
      if (startupDeferred || recoveryBlocked)
        throw new Error(
          startupConnectionNotice?.message || startupNotice || runtimeUpdate?.message,
        );
      return portal.state;
    }
    if (restart && portal.state.managed === false) throw new Error(t('externalRestart'));
    if (!store.connection) throw new Error(t('connectFirst'));
    await verifyConnection();
    await takeover.run(store.connection, 'manual', (replacing) =>
      startClientPortal(replacing, restart),
    );
    await publishCurrentPortal();
    return portal.state;
  };
  const forceStart = async () => {
    if (process.platform !== 'win32') throw new Error(t('forceWindowsOnly'));
    if (store.connection?.homeAccountId) throw new Error(t('homeNormalStartup'));
    if (!store.connection) throw new Error(t('connectFirst'));
    await verifyConnection();
    if (isPackagedClient()) await loadRuntimeBundle(process.resourcesPath);
    else await access(binary);
    await takeover.run(
      store.connection,
      'manual',
      async () => {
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
      },
      false,
      true,
    );
    await publishCurrentPortal();
    return portal.state;
  };
  const stop = async () => {
    if (portal.state.managed === false) throw new Error(t('externalStop'));
    if (background.state.enabled) {
      await background.disable();
      await store.save({ ...store.settings, backgroundEnabled: false });
      await publishBackground();
      return portal.state;
    }
    return portal.stop();
  };
  let handlingConflict = false;
  let portalNoticeIdentity = '';
  let diagnosticIdentity = '';
  portal.on('state', (state) => {
    const diagnostic = {
      phase: state.phase,
      pid: state.pid,
      managed: state.managed,
      runtimePath: state.runtimePath,
      endpoint: state.beingEndpoint,
      portalName: state.portalName,
      message: state.message,
    };
    const signature = JSON.stringify(diagnostic);
    const diagnosticChanged = signature !== diagnosticIdentity;
    if (diagnosticChanged) {
      diagnosticIdentity = signature;
      errorLog.info('portal-state-change', signature);
    }
    // A background Portal can reconnect after the one-off startup check failed.
    // Retire that check's notice before notifying the renderer to refresh its snapshot.
    if (
      startupConnectionNotice &&
      state.phase === 'connected' &&
      state.beingEndpoint === startupConnectionNotice.endpoint &&
      state.beingEndpoint === store.connection?.endpoint
    ) {
      startupConnectionNotice = undefined;
    }
    const identity = JSON.stringify([
      state.portalName,
      state.beingEndpoint,
      state.phase,
      state.pid,
    ]);
    if (identity !== portalNoticeIdentity) {
      portalNoticeIdentity = identity;
      proxy.portalStateChanged();
    }
    if (state.phase === 'error' || state.phase === 'external') {
      if (diagnosticChanged && state.logs.length)
        errorLog.report('portal-runtime', state.logs.slice(-60).join('\n'));
      state = {
        ...state,
        message: errorLog.report('portal-state', state.message, t('startupIncomplete')),
      };
      portal.state = state;
    }
    const window = getWindow();
    if (window && !window.isDestroyed())
      sendDesktopEvent(window.webContents, 'beings:portal-state', state);
    // A competing service can start between discovery and launch. Resolve that
    // race once through the same stop/start path, never from a retry timer.
    if (state.conflict && !handlingConflict && !takeover.holdMessage && !isQuitting()) {
      handlingConflict = true;
      void exclusive(async () => {
        if (background.state.enabled && !background.state.running) await background.disable();
        if (store.connection)
          await takeover.run(store.connection, 'automatic', startClientPortal, true);
        await publishBackground();
      })
        .catch((error) => {
          portal.state = {
            phase: 'error',
            managed: false,
            message: errorLog.report('portal-conflict', error, t('switchFailed')),
            logs: [],
          };
          portal.emit('state', portal.state);
        })
        .finally(() => {
          handlingConflict = false;
        });
    }
  });
  async function restoreStartup(intent: 'manual' | 'automatic' = 'automatic') {
    const updater = new RuntimeUpdater(directory, background);
    let title = t('recoveryIncomplete');
    let stage = t('readRecovery');
    let targetPortalVersion: string | undefined;
    let fromClientVersion = installIntent?.from;
    try {
      // Local rollback must not depend on network availability or takeover holds.
      installIntent = await clientInstall.read();
      fromClientVersion = installIntent?.from;
      if (installIntent && intent === 'automatic') {
        clientUpdate = clientLaunchResult(clientVersion(), installIntent.target);
        options.onClientUpdate?.(clientUpdate);
        errorLog.info('client-update', JSON.stringify(clientUpdate));
      }
      const recovered = await recoverRuntime();
      if (!store.connection || store.connection.homeAccountId) {
        // Home launches its foreground Portal separately after authentication.
        if (installIntent) {
          stage = t('clearHandoff');
          await finishClientInstall();
          if (clientUpdate)
            runtimeUpdate = {
              phase: clientUpdate.stage === 'running' ? 'current' : 'error',
              message: clientUpdate.message,
            };
        }
        return;
      }
      const connection = store.connection;
      const resumeInstalledRuntime = async () => {
        if (!installIntent) return;
        await clientInstall.resume(installIntent, async () => {
          const service = background.installedService;
          // The newly installed bundle may be the one that failed. Resume the
          // preserved engine, not that bundle, for a foreground-only client.
          const settings = service
            ? {
                ...store.settings,
                portalBinary: path.join(service.root, portalBinaryName()),
                portalConfigPath: service.configPath,
              }
            : store.settings;
          const runtime = service?.environment?.HEART_PORTAL_RUNTIME_DIR;
          await portal.start(
            settings,
            connection,
            runtime ? { HEART_PORTAL_RUNTIME_DIR: runtime } : undefined,
          );
          await portal.waitReady();
        });
        installIntent = null;
      };
      if (recovered && background.installedService) {
        stage = t('restoreStartup');
        await resumeInstalledRuntime();
        await takeover.clearRuntimeFailure(connection);
        recoveryBlocked = false;
        startupDeferred = false;
        runtimeUpdate = { phase: 'error', message: t('rolledBack') };
        await publishCurrentPortal();
        return;
      }
      try {
        await verifyConnection();
        startupDeferred = false;
      } catch (error) {
        startupDeferred = true;
        const message = errorLog.report('startup-connection', error, t('connectionFailed'));
        startupConnectionNotice = { endpoint: connection.endpoint, message };
        runtimeUpdate = { phase: 'skipped', message };
        portal.state = { phase: 'stopped', message, logs: [] };
        // Retain the install intent; it can be resumed or superseded offline.
        return;
      }
      title = installIntent ? t('updateIncomplete') : t('localStartupIncomplete');
      stage = t('checkTakeover');
      await takeover.run(connection, intent, async (replacing) => {
        if (replacing) {
          stage = t('startTakeover');
          await startClientPortal(true);
          if (installIntent) {
            stage = t('clearHandoff');
            await finishClientInstall();
          }
          stage = t('finishTakeover');
          return;
        }
        if (isPackagedClient()) {
          stage = t('verifyBundled');
          const { bundle, binary: bundledBinary } = await loadRuntimeBundle(process.resourcesPath);
          targetPortalVersion = bundle.portalVersion;
          try {
            runtimeUpdate = await updater.sync(
              bundledBinary,
              bundle,
              store.settings,
              connection,
              installIntent,
            );
          } catch (error) {
            stage = updater.step || t('syncRuntime');
            if (installIntent || updater.switchingRuntime) title = t('updateIncomplete');
            if (
              error instanceof PortalRuntimeError &&
              error.reason === 'registration-restored' &&
              installIntent
            ) {
              try {
                await resumeInstalledRuntime();
              } catch (resumeError) {
                throw new PortalRuntimeError('resume-failed', {
                  cause: new AggregateError([error, resumeError]),
                });
              }
            }
            throw error;
          }
          if (runtimeUpdate.phase !== 'skipped') {
            if (runtimeUpdate.phase === 'current' || runtimeUpdate.phase === 'updated') {
              const service = background.installedService!;
              stage = t('saveConfigPath');
              await store.save({
                ...store.settings,
                portalConfigPath: service.configPath,
                workspace: service.cwd || store.settings.workspace,
              });
              stage = t('startLocal');
              await startClientPortal(false);
              if (installIntent) {
                stage = t('clearHandoff');
                await finishClientInstall();
              }
            }
            stage = t('publishService');
            await publishCurrentPortal();
            // The replacement follows the existing background/foreground preference.
            return;
          }
          stage = t('saveEnginePath');
          await store.save({ ...store.settings, portalBinary: bundledBinary });
          runtimeUpdate = {
            phase: 'current',
            message: t('bundledSelected'),
            portalVersion: bundle.portalVersion,
          };
        }
        // Opening the client starts its Portal. Login startup and keeping it
        // alive after the client exits are separate preferences.
        stage = t('startLocal');
        await startClientPortal(false);
        if (installIntent) {
          stage = t('clearHandoff');
          await finishClientInstall();
        }
        stage = t('finishTakeover');
      });
      stage = t('publishLocal');
      await publishCurrentPortal();
    } catch (error) {
      recoveryBlocked = await access(path.join(directory, 'runtime-update.json')).then(
        () => true,
        () => false,
      );
      const message = errorLog.report('portal-startup', error, t('checkLogs', { title }), {
        title,
        stage,
        intent,
        clientVersion: clientVersion(),
        fromClientVersion,
        targetClientVersion: clientUpdate?.targetVersion,
        targetPortalVersion,
        configuredBinary: store.settings.portalBinary,
        configuredWorkspace: store.settings.workspace,
        configPath: store.settings.portalConfigPath,
        service: background.installedService?.label,
        serviceRoot: background.installedService?.root,
        lastPortalPhase: portal.state.phase,
        recoveryBlocked,
      });
      runtimeUpdate = { phase: 'error', message };
      portal.state = { phase: 'error', message, logs: [] };
      portal.emit('state', portal.state);
      const window = getWindow();
      if (!isQuitting() && window)
        void showConfirmation(window, {
          title,
          message,
          buttons: [t('acknowledge')],
        });
    }
  }
  const shutdown = async (target: string, handoff?: () => Promise<void>) => {
    try {
      installIntent = await clientInstall.read();
      await recoverRuntime();
      await clientInstall.shutdown(app.getVersion(), target, store.connection, portal.managing, {
        cleanup: options.cleanup,
        handoff,
        quit: options.quit,
        startForeground: async () => {
          const connection = store.connection;
          if (!connection) return;
          if (connection.homeAccountId) {
            if (supportsHomePortal(connection)) await launchHomePortal(connection);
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
      allowed: () =>
        !isQuitting() &&
        !recoveryBlocked &&
        !options.mutations.pending &&
        !portal.managing &&
        Boolean(store.connection),
      read: () => background.observe(),
      publish: (value) => {
        background.acceptObservation(value);
        // Preserve takeover diagnostics until the user resolves the conflict.
        if (takeover.holdMessage) return;
        portal.state = value.portal;
        portal.emit('state', value.portal);
      },
      error: (error) => {
        errorLog.report('background-poll', error);
        if (takeover.holdMessage) return;
        portal.state = { phase: 'error', message: t('pollFailed'), logs: [] };
        portal.emit('state', portal.state);
      },
    });
    const backgroundPoll = setInterval(() => {
      void observer.tick();
    }, 1000);
    backgroundPoll.unref();
    return () => clearInterval(backgroundPoll);
  };
  return {
    subagentConfig: () => readSubagentConfig(directory, store.settings, store.connection),
    save,
    connectionDefaults,
    startHomeConnection,
    async clearLogoutFailure(connection: Connection) {
      if (await takeover.clearBlocked(connection, 'logout')) startupNotice = undefined;
    },
    start: requestPortalStart,
    forceStart,
    stop,
    restoreStartup,
    shutdown,
    startPolling,
    get notice() {
      return (
        [startupNotice, startupConnectionNotice?.message].filter(Boolean).join('\n') || undefined
      );
    },
    get recoveryBlocked() {
      return recoveryBlocked;
    },
    diagnostics: () => ({
      recoveryBlocked,
      client: clientUpdate,
      runtime: runtimeUpdate,
      takeover: takeover.holdMessage,
      install: installIntent && {
        from: installIntent.from,
        target: installIntent.target,
        foreground: installIntent.foreground,
        services: installIntent.services.map(({ service, enabled }) => ({
          root: service.root,
          label: service.label,
          enabled,
        })),
      },
    }),
  };
}
export type PortalController = Awaited<ReturnType<typeof createPortalController>>;
