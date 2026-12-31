import { t } from '../locales/portal';
import { removeFile as rm, writeFileAtomically } from '../platform/file-operations';
import path from 'node:path';
import {
  PortalRuntimeError,
  portalFailureMessages,
  runtimeRenameDestination,
  type PortalFailureReason,
} from '../../shared/errors';
import { readPortalJson } from './read-json';
import { portalRuntimeDirectory } from './task-runtime';
import { portalIdentity, type PortalConflict } from './external';
import { redact, type Connection } from '../chat/connection';

interface Decision {
  schema: 1;
  identity: string;
  phase: 'cancelled' | 'stopping' | 'starting' | 'blocked';
  message: string;
  replacing?: boolean;
  failure?: { reason: PortalFailureReason; path?: string };
}
interface TakeoverOptions {
  discover(connection: Connection, force?: boolean): Promise<PortalConflict[]>;
  stop(target: PortalConflict, force?: boolean): Promise<void>;
  preflight(targets: PortalConflict[], force?: boolean): Promise<void>;
}
/** Stop verified conflicts before starting the client engine. Failed transactions
 * stay paused across restarts, except known recoverable preparation failures. */
export class PortalTakeover {
  readonly file: string;
  holdMessage = '';
  private attempted = new Set<string>();
  constructor(
    directory: string,
    private options: TakeoverOptions,
  ) {
    this.file = path.join(directory, 'portal-takeover.json');
  }
  // Call only after a runtime rollback succeeded. A failed external takeover
  // remains paused; recovering our own service does not authorize resuming it.
  clearRuntimeFailure(connection: Connection) {
    return this.clearBlocked(connection, 'rollback');
  }
  async clearBlocked(connection: Connection, reason: 'rollback' | 'logout') {
    let saved: Decision;
    try {
      saved = await readPortalJson<Decision>(this.file, t('invalidTakeover'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
    if (
      saved.schema === 1 &&
      saved.identity === portalIdentity(connection) &&
      saved.phase === 'blocked' &&
      (reason === 'logout' || saved.replacing === false)
    ) {
      await rm(this.file);
      this.holdMessage = '';
      return true;
    }
    return false;
  }
  async run(
    connection: Connection,
    intent: 'manual' | 'automatic',
    start: (replacing: boolean) => Promise<void>,
    requireConflict = false,
    force = false,
  ): Promise<boolean> {
    if (force && intent !== 'manual') throw new Error(t('manualOnly'));
    const identity = portalIdentity(connection);
    let saved: Decision | undefined;
    try {
      saved = await readPortalJson<Decision>(this.file, t('invalidTakeover'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        throw Object.assign(new Error(t('unreadableTakeover'), { cause: error }), {
          path: this.file,
        });
    }
    if (
      saved &&
      (saved.schema !== 1 ||
        !['cancelled', 'stopping', 'starting', 'blocked'].includes(saved.phase))
    )
      throw new Error(t('invalidTakeoverPaused'));
    // Old clients treated a recycled supervisor PID as a permanent stop failure.
    // Retry only that known failure through the full discovery/stop checks.
    const staleSupervisor =
      !saved?.failure &&
      saved?.phase === 'blocked' &&
      saved.message
        ?.split('\n')[0]
        .endsWith('Portal supervisor identity changed; refusing to stop an unrelated process');
    // Older clients could not discover their own orphaned foreground engine.
    // Resume that specific failure only with a newly verified recovery target.
    let discovered: PortalConflict[] | undefined;
    const unidentifiedGuardian = saved?.failure
      ? saved.failure.reason === 'unidentified-guardian'
      : // i18n-ignore: old takeover records only contain the Chinese diagnostic, independent of the current locale.
        saved?.message?.split('\n')[0] ===
        '检测到实例冲突，但无法确认旧守护程序。已停止自动重试，请检查旧 Portal 后手动启动。';
    if (
      intent === 'automatic' &&
      saved?.identity === identity &&
      saved.phase === 'blocked' &&
      saved.replacing === false &&
      unidentifiedGuardian
    ) {
      discovered = await this.options.discover(connection);
    }
    const recoverableOrphan = discovered?.some((item) => item.orphan);
    // Legacy records have only text. New deployment retries use the recorded outcome and target.
    const destination = saved?.failure
      ? saved.failure.reason === 'runtime-directory-busy'
        ? saved.failure.path
        : undefined
      : runtimeRenameDestination(saved?.message || '');
    const recoverableDeployment =
      saved?.phase === 'blocked' &&
      saved.replacing === false &&
      typeof destination === 'string' &&
      path.dirname(destination) === portalRuntimeDirectory(path.dirname(this.file)) &&
      /^[a-f0-9]{64}$/.test(path.basename(destination)) &&
      !this.attempted.has(identity);
    if (
      intent === 'automatic' &&
      saved?.identity === identity &&
      saved.phase !== 'cancelled' &&
      !staleSupervisor &&
      !recoverableOrphan &&
      !recoverableDeployment
    ) {
      this.holdMessage =
        saved.failure && Object.hasOwn(portalFailureMessages, saved.failure.reason)
          ? portalFailureMessages[saved.failure.reason]
          : saved.message || t('retryTakeover');
      return false;
    }
    // A failure may be retried on the next client launch, not by polling or
    // another automatic request in the same process. Manual retries remain valid.
    this.attempted.add(identity);
    this.holdMessage = '';
    let changing = force || (saved?.identity === identity && saved.replacing === true);
    const remember = async (
      phase: Decision['phase'],
      message: string,
      failure?: Decision['failure'],
    ) => {
      this.holdMessage = failure ? portalFailureMessages[failure.reason] : message;
      await writeFileAtomically(
        this.file,
        JSON.stringify({
          schema: 1,
          identity,
          phase,
          message,
          replacing: changing,
          failure,
        } satisfies Decision),
      );
    };
    try {
      const targets = discovered || (await this.options.discover(connection, force));
      if (!targets.length && requireConflict) throw new PortalRuntimeError('unidentified-guardian');
      if (targets.some((item) => !item.service && !item.orphan)) {
        throw new Error(
          targets
            .filter((item) => !item.service && !item.orphan)
            .map((item) => t('conflict', { root: item.root, problem: item.problem }))
            .join('\n'),
        );
      }
      if (targets.length || force) {
        await this.options.preflight(targets, force);
        const current = await this.options.discover(connection, force);
        if (
          current.some(
            (item) =>
              (!item.service && !item.orphan) ||
              !targets.some((approved) => approved.id === item.id),
          )
        )
          throw new Error(t('previousChanged'));
        changing = true;
        await remember('stopping', t('stopInterrupted'));
        for (const target of current) await this.options.stop(target, force);
        if ((await this.options.discover(connection, force)).length)
          throw new Error(t('previousRunning'));
        await remember('starting', t('startInterrupted'));
      }
      await start(changing);
      await rm(this.file, { force: true });
      this.holdMessage = '';
      return true;
    } catch (error) {
      // Cancelling an obsolete Home launch is safe to retry unless an external
      // service was already stopped as part of this takeover.
      if (
        !changing &&
        connection.homeAccountId &&
        error instanceof DOMException &&
        error.name === 'AbortError'
      )
        throw error;
      const message = redact((error as Error).message || String(error), [
        connection.token,
        connection.relaySecret,
      ]);
      const failure =
        error instanceof PortalRuntimeError
          ? { reason: error.reason, path: error.path }
          : undefined;
      try {
        await remember('blocked', t('takeoverPaused', { message }), failure);
      } catch (recordError) {
        throw new AggregateError([error, recordError], t('saveFailureFailed'));
      }
      throw new Error(this.holdMessage, { cause: error });
    }
  }
}
