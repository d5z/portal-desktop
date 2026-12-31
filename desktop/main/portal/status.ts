import { t } from '../locales/portal';
import { t as statusText, type messages } from '../../shared/locales/portal';
import { open, readFile, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import os from 'node:os';
import { parse } from 'smol-toml';
import type { Connection } from '../chat/connection';
import type { PortalState } from '../../shared/host/portal';
import { hasSubagentModel } from '../../shared/subagent/model';
import {
  isActiveTaskStatus,
  type SubagentConfig,
  type SubagentStatus,
  type SceneTaskSnapshot,
} from '../../shared/subagent/tasks';
import path from 'node:path';

export interface SubagentState {
  enabled: boolean;
  configured: boolean;
  ready: boolean;
  state_dir: string;
}

export function subagentHealth(
  config: SubagentConfig,
  snapshot: SceneTaskSnapshot,
  phase: PortalState['phase'],
): SubagentStatus {
  const profile = config.profiles?.find((entry) => entry.isDefault);
  const lastTask = snapshot.tasks
    .filter(({ status, createdAt, modelSelection }) => {
      if (isActiveTaskStatus(status)) return false;
      // Portal captures the route at launch. An older worker can finish after a switch.
      if (config.validated_at && createdAt < config.validated_at) return false;
      if (!modelSelection) return true;
      if (!profile || modelSelection.model !== profile.model) return false;
      return (
        modelSelection.provider === profile.id ||
        (profile.selfHosted && modelSelection.provider === 'self-hosted')
      );
    })
    .sort((a, b) => (b.endedAt || b.createdAt) - (a.endedAt || a.createdAt))[0];
  const configured = hasSubagentModel(config);
  const ready = snapshot.subagentReady === true;
  let health: SubagentStatus['health'] = 'ok';
  let message = t('runtimeReady');
  if (!configured) {
    health = 'error';
    message = t('configMissing');
  } else if (!config.api_key_configured) {
    health = 'warning';
    message = t('credentialsMissing');
  } else if (!ready) {
    health = phase === 'error' ? 'error' : 'warning';
    message = phase === 'connected' ? t('runtimePending') : t('portalDisconnected');
  }
  if (
    lastTask &&
    ['failed', 'timeout', 'interrupted', 'budget_exhausted'].includes(lastTask.status)
  ) {
    health = 'error';
    message = t('lastTaskFailed');
  }
  return {
    enabled: config.enabled !== false,
    inheritModel: config.inherit_model,
    configured,
    ready,
    provider: config.provider,
    model: config.model,
    thinking: config.thinking,
    baseUrl: config.base_url,
    api: config.api,
    apiKeyConfigured: config.api_key_configured,
    health,
    message,
    ...(lastTask ? { lastTask } : {}),
  };
}

export interface PortalSample {
  schema: 1;
  pid: number;
  nonce: string;
  boot_id: string;
  sequence: number;
  state: string;
  updated_at_ms: number;
  native?: true;
}
async function readStatus(file: string) {
  const handle = await open(file, 'r');
  try {
    const bytes = Buffer.alloc(8193);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead > 8192) return null;
    return JSON.parse(bytes.subarray(0, bytesRead).toString());
  } finally {
    await handle.close();
  }
}

export async function readPortalReady(file: string, pid: number, nonce: string): Promise<boolean> {
  try {
    const ready = await readStatus(file);
    return Boolean(nonce && ready?.pid === pid && ready?.nonce === nonce);
  } catch {
    return false;
  }
}

/** Only accept capabilities published by the selected live engine. */
export async function readSubagentState(
  directory: string,
  pid: number | undefined,
  configPath: string,
  connection: Pick<Connection, 'endpoint' | 'being'> | null,
): Promise<SubagentState | null> {
  if (!pid || !connection) return null;
  try {
    const [ready, status] = await Promise.all([
      readStatus(path.join(directory, '.portal-ready.json')),
      readStatus(path.join(directory, '.portal-subagent-status.json')),
    ]);
    if (
      ready?.pid !== pid ||
      status?.pid !== pid ||
      typeof ready.nonce !== 'string' ||
      !ready.nonce ||
      status.nonce !== ready.nonce ||
      typeof status.enabled !== 'boolean' ||
      typeof status.configured !== 'boolean' ||
      typeof status.ready !== 'boolean' ||
      typeof status.state_dir !== 'string' ||
      !path.isAbsolute(status.state_dir)
    )
      return null;
    // The status file reports readiness, not permission to select another directory.
    // Match Portal's config-relative override or default per-Being identity hash.
    const document = parse(await readFile(configPath, 'utf8'));
    const subagent = document.subagent as { state_dir?: unknown } | undefined;
    const configured = subagent?.state_dir;
    if (configured !== undefined && typeof configured !== 'string') return null;
    // Match Portal's explicit Being ID. A CN instance directory is opaque.
    const identity = `${new URL(connection.endpoint).host.toLowerCase()}/${connection.being}`;
    const portalHome = process.env.HOME || process.env.USERPROFILE || os.homedir();
    const expected =
      typeof configured === 'string' && configured.trim()
        ? path.resolve(
            path.dirname(configPath),
            configured === '~'
              ? portalHome
              : configured.startsWith('~/')
                ? path.join(portalHome, configured.slice(2))
                : configured,
          )
        : path.join(
            portalHome,
            '.heart-portal/subagent',
            createHash('sha256').update(identity).digest('hex').slice(0, 16),
          );
    if (path.resolve(status.state_dir) !== path.resolve(expected)) return null;
    // Resolve once before handing the selected directory to the ledger/activity readers.
    const state_dir = await realpath(expected).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return expected;
      throw error;
    });
    return {
      enabled: status.enabled,
      configured: status.configured,
      ready: status.ready,
      state_dir,
    };
  } catch {
    return null;
  }
}
// Telemetry from the selected runtime only; never grants ownership or permissions.
export async function readPortalSample(
  file: string,
  pid: number,
  nonce: string,
): Promise<PortalSample | null> {
  try {
    const s = await readStatus(file);
    const now = Date.now();
    if (
      !s ||
      s.pid !== pid ||
      !nonce ||
      s.nonce !== nonce ||
      ![
        'starting',
        'connecting',
        'connected',
        'retrying',
        'handshake_rejected',
        'auth_required',
        'invalid',
        'local',
      ].includes(s.state)
    )
      return null;
    // Upstream publishes state changes with PID + per-launch nonce, without a
    // heartbeat timestamp. Callers first verify the selected process is alive;
    // never apply the legacy heartbeat expiry to this native protocol.
    if (s.schema === undefined)
      return {
        schema: 1,
        pid,
        nonce,
        boot_id: nonce,
        sequence: 1,
        state: s.state,
        updated_at_ms: now,
        native: true,
      };
    if (
      s.schema !== 1 ||
      typeof s.boot_id !== 'string' ||
      !s.boot_id ||
      !Number.isSafeInteger(s.sequence) ||
      s.sequence < 1 ||
      !Number.isSafeInteger(s.updated_at_ms) ||
      s.updated_at_ms > now + 5000 ||
      now - s.updated_at_ms > 120_000
    )
      return null;
    return s;
  } catch {
    return null;
  }
}

// Keep the original text for diagnostics and a stable key for already-open views.
export function portalMessage(messageKey: keyof typeof messages) {
  return { messageKey, message: statusText(messageKey) };
}

export function portalSampleState(
  sample: PortalSample | null,
  ready = false,
): Pick<PortalState, 'phase' | 'message' | 'messageKey'> {
  if (!sample && ready) return { phase: 'running', ...portalMessage('cloudStatusMissing') };
  if (!sample) return { phase: 'starting', ...portalMessage('awaitingStatus') };
  switch (sample.state) {
    case 'connected':
      return { phase: 'connected', ...portalMessage('connected') };
    case 'retrying':
      return { phase: 'reconnecting', ...portalMessage('reconnecting') };
    case 'handshake_rejected':
      return { phase: 'error', message: t('handshakeRejected') };
    case 'auth_required':
      return { phase: 'error', message: t('authRequired') };
    case 'invalid':
      return { phase: 'error', message: t('invalidConnection') };
    default:
      return {
        phase: 'starting',
        ...portalMessage(sample.state === 'local' ? 'localReady' : 'connecting'),
      };
  }
}
