import { clientVersion } from './branding';
import { t } from '../locales/app';
import { app, dialog, net, shell, type BrowserWindow } from 'electron';
import { access, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { redact } from '../chat/connection';
import { verifyBeingConnection } from '../chat/ready';
import { type BackgroundPortal } from '../portal/background';
import { portalLogText } from '../portal/diagnostics';
import { type PortalSupervisor } from '../portal/supervisor';
import { type TownCredentials } from '../town/credentials';
import type { TownLive } from '../../shared/town/live';
import { type ClientErrorLog } from './error-log';
import type { RegisterHandler } from './ipc';
import { createLogArchive } from './log-archive';
import { type SettingsStore, type SecretStorage } from './settings';
import type { ClientUpdateResult } from '../../shared/host/system';
export function registerDiagnosticsIpc(options: {
  handle: RegisterHandler;
  directory: string;
  store: SettingsStore;
  portal: PortalSupervisor;
  background: BackgroundPortal;
  townLive?: TownLive;
  townCredentials?: TownCredentials;
  secretStorage: SecretStorage;
  errorLog: ClientErrorLog;
  startedAt: string;
  build: string;
  clientName: string;
  window(): BrowserWindow | null;
  lifecycleError(): string;
  upgrade(): { client?: ClientUpdateResult };
}) {
  const {
    handle,
    directory,
    store,
    portal,
    background,
    townLive,
    secretStorage,
    errorLog,
    startedAt,
    clientName,
    window: getWindow,
  } = options;
  const diagnose = async (): Promise<import('../../shared/host/system').DiagnosticReport> => {
    const connection = store.connection;
    const checks: import('../../shared/host/system').DiagnosticReport['checks'] = [];
    checks.push({
      name: t('client'),
      status: 'ok',
      detail: t('mainProcess', { pid: process.pid }),
    });
    const { client } = options.upgrade();
    if (client)
      checks.push({
        name: t('clientUpdate'),
        status: client.stage === 'running' ? 'ok' : 'warning',
        detail: client.message,
      });
    if (options.lifecycleError())
      checks.push({ name: t('lastExit'), status: 'error', detail: options.lifecycleError() });
    checks.push({
      name: t('credentialProtection'),
      status: secretStorage.isEncryptionAvailable() ? 'ok' : 'error',
      detail: secretStorage.isEncryptionAvailable()
        ? t('systemKeychainAvailable')
        : t('systemKeychainUnavailable'),
    });
    try {
      await access(store.settings.workspace);
      checks.push({ name: t('workingDirectory'), status: 'ok', detail: t('directoryAccessible') });
    } catch {
      checks.push({
        name: t('workingDirectory'),
        status: 'warning',
        detail: t('directoryMissingOrInaccessible'),
      });
    }
    try {
      await verifyBeingConnection(connection, net.fetch.bind(net) as typeof fetch, (result) =>
        errorLog.info('portal-being-check', JSON.stringify(result)),
      );
      checks.push({ name: 'Being', status: 'ok', detail: t('relayStatusHint') });
    } catch (error) {
      checks.push({
        name: 'Being',
        status: 'warning',
        detail: errorLog.report('being-diagnostics', error, t('couldntCheckTheBeingConnectionTry')),
      });
    }
    if (connection !== store.connection) throw new Error(t('theConnectionChangedCheckAgain'));
    if (store.connectionAllowed)
      checks.push({
        name: 'Portal',
        status:
          portal.state.phase === 'connected'
            ? 'ok'
            : portal.state.phase === 'error'
              ? 'error'
              : 'warning',
        detail: portal.state.message,
      });
    if (store.connectionAllowed && townLive)
      checks.push({
        name: 'Town',
        status: townLive.state.phase === 'connected' ? 'ok' : 'warning',
        detail: townLive.state.message,
      });
    return {
      version: clientVersion(),
      build: options.build,
      platform: `${process.platform}/${process.arch}`,
      pid: process.pid,
      startedAt,
      checkedAt: new Date().toISOString(),
      checks,
      logs: store.connectionAllowed
        ? portal.state.logs
            .slice(-60)
            .map((line) =>
              redact(line, [connection?.token || '', connection?.relaySecret || '']).replaceAll(
                os.homedir(),
                '~',
              ),
            )
        : [],
    };
  };
  handle('beings:diagnostics', diagnose);
  handle('beings:feedback-window', async () => {
    const window = getWindow();
    if (!window?.isVisible() || window.isMinimized()) return null;
    const image = await window.webContents.capturePage();
    if (image.isEmpty() || window !== getWindow()) return null;
    return Uint8Array.from(image.toPNG()).buffer;
  });
  handle('beings:feedback-context', () => ({
    version: clientVersion(),
    arch: process.arch,
    osVersion: process.getSystemVersion(),
  }));
  const capturePortalLogs = async () => {
    if (!store.connectionAllowed) throw new Error(t('signInToTheHomeAccount'));
    const state = { ...portal.state, logs: [...portal.state.logs] };
    await errorLog.exportSnapshot(state.logs, {
      version: clientVersion(),
      platform: `${process.platform}/${process.arch}`,
      capturedAt: new Date().toISOString(),
      workspace: store.settings.workspace,
      portal: { ...state, logs: undefined },
      background: background.state,
      configured: {
        endpoint: store.connection?.endpoint,
        portalName: store.settings.portalName,
        binary: store.settings.portalBinary,
        configPath: store.settings.portalConfigPath,
        backgroundEnabled: store.settings.backgroundEnabled,
      },
      upgrade: options.upgrade(),
      runtimeDirectory: background.installedService?.root || directory,
    });
    return state;
  };
  handle('beings:portal-log-reference', async () => {
    const connection = store.connection;
    if (!connection) throw new Error(t('connectToABeingFirst'));
    const state = await capturePortalLogs();
    const errors = await errorLog.recentText();
    if (connection !== store.connection) throw new Error(t('theConnectionChangedSelectThePortal'));
    return {
      endpoint: connection.endpoint,
      text: portalLogText({
        version: clientVersion(),
        platform: `${process.platform}/${process.arch}`,
        portal: state,
        errors,
        home: os.homedir(),
        secrets: [connection.token, connection.relaySecret],
      }),
    };
  });
  handle('beings:logs', async () => {
    await capturePortalLogs();
    const error = await shell.openPath(errorLog.directory);
    if (error) throw new Error(error);
  });
  const collectLogs = async (destination: string, signal?: AbortSignal) => {
    const connection = store.connection;
    const secrets = [
      connection?.token || '',
      connection?.relaySecret || '',
      options.townCredentials?.token || '',
    ];
    const runtimeDirectories = [
      background.installedService?.root || '',
      portal.state.runtimePath || '',
      directory,
    ];
    await capturePortalLogs();
    signal?.throwIfAborted();
    return createLogArchive({
      logsDirectory: errorLog.directory,
      runtimeDirectories,
      installerDirectory: path.join(directory, 'client-updates'),
      destination,
      secrets,
      signal,
    });
  };
  let collectingLogs: Promise<string> | undefined;
  handle('beings:collect-logs', () => {
    collectingLogs ??= collectLogs(app.getPath('downloads'))
      .then((file) => {
        shell.showItemInFolder(file);
        return file;
      })
      .finally(() => {
        collectingLogs = undefined;
      });
    return collectingLogs;
  });
  handle('beings:diagnostics-export', async () => {
    const report = await diagnose();
    const result = await dialog.showSaveDialog(getWindow()!, {
      title: t('exportDiagnostics'),
      defaultPath: `${clientName}-diagnostics-${new Date().toISOString().slice(0, 10)}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (result.canceled || !result.filePath) return false;
    // Export status only: engine output can contain user task data even when credentials are redacted.
    await writeFile(result.filePath, JSON.stringify({ ...report, logs: undefined }, null, 2), {
      mode: 0o600,
    });
    return true;
  });
  return collectLogs;
}

export function startResourceMonitor(errorLog: ClientErrorLog) {
  errorLog.info(
    'client-start',
    `version=${clientVersion()} platform=${process.platform}/${process.arch} pid=${process.pid}`,
  );
  app.on('child-process-gone', (_event, details) =>
    errorLog.report('child-process-gone', JSON.stringify(details)),
  );
  const sampleResources = () => {
    try {
      errorLog.info(
        'client-resources',
        JSON.stringify({
          system: { totalBytes: os.totalmem(), freeBytes: os.freemem() },
          main: process.memoryUsage(),
          processes: app
            .getAppMetrics()
            .map(({ pid, type, cpu, memory }) => ({ pid, type, cpu, memory })),
        }),
      );
    } catch (error) {
      errorLog.report('resource-sample', error);
    }
  };
  sampleResources();
  const resourcePoll = setInterval(sampleResources, 60_000);
  resourcePoll.unref();
  return () => clearInterval(resourcePoll);
}
