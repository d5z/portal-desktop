import { lstat, open, readFile } from 'node:fs/promises';
import path from 'node:path';
import { t } from '../locales/portal';
import { redact, redactLog, type Connection } from '../chat/connection';
import type { BackgroundState, PortalState } from '../../shared/host/portal';
import { readPortalSample, readPortalReady, portalSampleState, portalMessage } from './status';
import type { Service } from './service-record';

async function tail(file: string, completeLines = false) {
  try {
    const handle = await open(file, 'r');
    try {
      const { size } = await handle.stat();
      const data = Buffer.alloc(Math.min(size, 64_000));
      const { bytesRead } = await handle.read(data, 0, data.length, size - data.length);
      const output = data.toString('utf8', 0, bytesRead);
      if (!completeLines || size <= data.length) return output;
      // An incomplete first line could start halfway through a credential field.
      const newline = output.indexOf('\n');
      return newline < 0 ? '' : output.slice(newline + 1);
    } finally {
      await handle.close();
    }
  } catch {
    return '';
  }
}

export async function readCandidateDiagnostics(root: string, connection: Connection | null) {
  const logs: Record<string, string> = {};
  const secrets = connection ? [connection.token, connection.relaySecret] : [];
  for (const name of ['supervisor.log', 'portal.err.log', 'supervisor.err.log'].flatMap((file) => [
    file,
    file + '.previous',
  ])) {
    const file = path.join(root, name);
    if (!(await lstat(file).catch(() => null))?.isFile()) continue;
    const output = await tail(file, true);
    if (output) logs[name] = redactLog(output, secrets).slice(-4000);
  }

  return logs;
}

export async function readServiceStatus(
  service: Service,
  background: BackgroundState,
  connection: Connection | null,
  stoppedSince?: number,
): Promise<PortalState> {
  const root = service.root;
  const identity = { portalName: service.name, beingEndpoint: service.beingEndpoint };
  const logName = service.existing ? 'portal-runtime' : 'portal';
  const text = await tail(path.join(root, logName + '.log'));
  const errors = await tail(path.join(root, logName + '.err.log'));
  // Windows scheduled-task startup failures are written by the runner before
  // Portal itself can create portal.err.log. Include that supervisor output in
  // the same state/log export so diagnostics explain the actual failure.
  const previousErrors = await tail(path.join(root, logName + '.err.log.previous'));
  const supervisorEvents = await tail(path.join(root, 'supervisor.log'));
  const previousSupervisorErrors = await tail(path.join(root, 'supervisor.err.log.previous'));
  const supervisorErrors = await tail(path.join(root, 'supervisor.err.log'));
  const secrets = connection ? [connection.token, connection.relaySecret] : [];
  const logs = redact(
    [
      previousErrors,
      text,
      errors,
      supervisorEvents,
      previousSupervisorErrors,
      supervisorErrors,
    ].join('\n'),
    secrets,
  )
    .split(/\r?\n/)
    .filter(Boolean)
    .slice(-300);
  const nonce = (
    await readFile(path.join(root, '.portal-status-nonce'), 'utf8')
      .catch(() => readFile(path.join(root, '.portal-launch-nonce'), 'utf8'))
      .catch(() => '')
  ).trim();
  const sample =
    background.running && background.pid
      ? await readPortalSample(
          path.join(root, '.portal-connection-status.json'),
          background.pid,
          nonce,
        )
      : null;
  const ready =
    !sample &&
    background.running &&
    background.pid &&
    (await readPortalReady(path.join(root, '.portal-ready.json'), background.pid, nonce));
  const state = portalSampleState(sample, Boolean(ready));
  if (background.enabled && !background.running) {
    const failure = (await tail(path.join(root, '.portal-start-failure'))).trim();
    const conflict =
      failure === 'conflict' || /another (legacy )?Portal instance is already running/.test(errors);
    const overdue = stoppedSince !== undefined && Date.now() - stoppedSince >= 6 * 60_000;
    return {
      ...identity,
      phase: failure || conflict || overdue ? 'error' : 'reconnecting',
      conflict,
      managed: !service.existing,
      runtimePath: root,
      logs,
      ...(conflict || failure || overdue
        ? {
            message: conflict
              ? t('duplicateInstance')
              : failure
                ? t('retriesStopped')
                : t('recoveryOverdue'),
          }
        : portalMessage('recoveryPending')),
    };
  }
  return {
    ...identity,
    phase: !background.enabled || !background.running ? 'stopped' : state.phase,
    pid: background.pid,
    managed: !service.existing,
    runtimePath: root,
    ...(!background.enabled
      ? { message: background.message, messageKey: background.messageKey }
      : background.running
        ? { message: state.message, messageKey: state.messageKey }
        : portalMessage('serviceInactive')),
    logs,
  };
}
