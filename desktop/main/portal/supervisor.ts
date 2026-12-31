import { t } from '../locales/portal';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, writeFile, access } from 'node:fs/promises';
import { constants, rmSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { readPortalSample, readPortalReady, portalSampleState, portalMessage } from './status';
import { EventEmitter } from 'node:events';
import { StringDecoder } from 'node:string_decoder';
import { redact, supportsHomePortal, type Connection } from '../chat/connection';
import type { PortalState } from '../../shared/host/portal';
import type { Settings } from '../../shared/types';
import { PortalRuntimeError } from '../../shared/errors';
import { signalWindowsSandboxCancel } from './windows';
import { windowsEnvironment, windowsExecutable } from '../platform/windows';
import { saveForegroundRecord } from './foreground-record';
import { portalArguments, portalClientEnvironment, portalConfig } from './config';
import { prepareForegroundExecutable } from './executable';
import { ensurePortalRuntime, portalSearchPath } from './task-runtime';
import { managedRuntimeEnvironment } from '../platform/runtime-environment';

export class PortalSupervisor extends EventEmitter {
  private child: ChildProcess | null = null;
  private checking: ChildProcess | null = null;
  private wanted = false;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private crashes = 0;
  private secrets: string[] = [];
  private stopPromise: Promise<void> | null = null;
  private run: {
    settings: Settings;
    connection: Connection;
    configPath: string;
    environment: Record<string, string>;
    signal?: AbortSignal;
  } | null = null;
  private launchNonce = '';
  private logPublishTimer: ReturnType<typeof setTimeout> | null = null;
  state: PortalState = { phase: 'stopped', ...portalMessage('notStarted'), logs: [] };

  get managing() {
    return Boolean(this.child || this.wanted);
  }

  constructor(
    private directory: string,
    private spawnProcess: typeof spawn = spawn,
  ) {
    super();
  }
  private publish(patch: Partial<PortalState>) {
    const logsPending = this.logPublishTimer !== null;
    if (this.logPublishTimer) clearTimeout(this.logPublishTimer);
    this.logPublishTimer = null;
    // Heartbeats verify ownership every second, but an unchanged sample is
    // not a UI update. State transitions also flush any buffered log refresh.
    if (
      !logsPending &&
      Object.entries(patch).every(([key, value]) => this.state[key as keyof PortalState] === value)
    )
      return;
    this.state = {
      ...this.state,
      ...patch,
      messageKey: patch.message === undefined ? this.state.messageKey : patch.messageKey,
    };
    this.emit('state', this.state);
  }
  private line(raw: string) {
    const output = redact(raw, this.secrets);
    this.emit('log', output);
    const line = output.slice(0, 4000);
    this.state = { ...this.state, logs: [...this.state.logs.slice(-299), line] };
    // Keep every diagnostic line immediately; only batch the renderer snapshot.
    if (!this.logPublishTimer) {
      this.logPublishTimer = setTimeout(() => this.publish({}), 250);
      this.logPublishTimer.unref?.();
    }
  }
  async start(
    settings: Settings,
    connection: Connection,
    environment: Record<string, string> = {},
    signal?: AbortSignal,
  ) {
    if (this.stopPromise) await this.stopPromise;
    if (this.wanted || this.child) return this.state;
    if (connection.authMode === 'relay_header' && !supportsHomePortal(connection))
      throw new Error(t('unsupportedAuth'));
    await access(
      settings.portalBinary,
      process.platform === 'win32' ? constants.F_OK : constants.X_OK,
    );
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const configPath =
      settings.portalConfigPath || path.join(this.directory, 'desktop-portal.toml');
    if (settings.portalConfigPath) await access(configPath, constants.R_OK);
    else await writeFile(configPath, portalConfig(settings), { mode: 0o600 });
    const runtime =
      environment.HEART_PORTAL_RUNTIME_DIR ||
      (await ensurePortalRuntime(settings.portalBinary, this.directory));
    this.secrets = [connection.token, connection.relaySecret];
    const portalBinary = await prepareForegroundExecutable(this.directory, settings.portalBinary);
    signal?.throwIfAborted();
    this.run = {
      signal,
      settings: { ...settings, portalBinary },
      connection: { ...connection },
      configPath,
      environment: { ...environment, ...(runtime ? { HEART_PORTAL_RUNTIME_DIR: runtime } : {}) },
    };
    this.wanted = true;
    this.crashes = 0;
    const failure = this.launch();
    if (failure) {
      if (this.child) await this.stop();
      throw failure;
    }
    return this.state;
  }
  async waitReady(timeoutMs = 25_000) {
    const child = this.child,
      nonce = this.launchNonce;
    const deadline = Date.now() + timeoutMs;
    let readySince = 0;
    this.checking = child;
    try {
      if (!child?.pid) throw new Error(t('exitedOnStartup'));
      const readyPath = path.join(this.directory, '.portal-ready.json');
      while (Date.now() < deadline) {
        const ready = await readPortalReady(readyPath, child.pid, nonce);
        this.run?.signal?.throwIfAborted();
        // The child can exit during the read, including the last stable sample.
        if (
          this.child !== child ||
          !this.wanted ||
          child.exitCode !== null ||
          child.signalCode !== null
        ) {
          throw new Error(t('exitedOnStartup'));
        }
        if (ready) {
          if (!readySince) readySince = Date.now();
          if (Date.now() - readySince >= 2000) return;
        } else readySince = 0;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(t('bundledCheckFailed'));
    } catch (error) {
      if (this.launchNonce === nonce) await this.stop();
      throw error;
    } finally {
      if (this.checking === child) this.checking = null;
    }
  }
  private launch() {
    if (!this.wanted || !this.run) return;
    const { settings, connection, configPath, environment } = this.run;
    this.publish({
      phase: 'starting',
      ...portalMessage('startingLocal'),
      logs: [],
      pid: undefined,
      managed: true,
      runtimePath: undefined,
      conflict: false,
      portalName: settings.portalName,
      beingEndpoint: connection.endpoint,
    });
    const root = this.directory;
    const readyPath = path.join(root, '.portal-ready.json');
    if (process.platform === 'win32') {
      // MoveFileExW cannot replace an open destination. Remove the old marker
      // before spawning so readers polling the new PID cannot open it.
      try {
        rmSync(readyPath, { force: true });
      } catch (cause) {
        this.wanted = false;
        const failure = new PortalRuntimeError('ready-file-unavailable', {
          path: readyPath,
          cause,
        });
        this.line(String(cause));
        this.publish({ phase: 'error', message: failure.message });
        return failure;
      }
    }
    const startedAt = Date.now();
    const nonce = randomUUID();
    this.launchNonce = nonce;
    const statusPath = path.join(root, '.portal-connection-status.json');
    const relayHeader = connection.authMode === 'relay_header';
    const inherited = [
      process.env,
      environment,
      portalClientEnvironment(this.directory),
      ...(settings.portalEnvironmentPath ? [{ PATH: settings.portalEnvironmentPath }] : []),
      {
        PORTAL_CONNECT_LINK: relayHeader ? connection.endpoint : connection.link,
        HEART_PORTAL_WORKSPACE: undefined,
        HEART_PORTAL_DEFAULT_WORKSPACE: settings.workspace,
        HEART_PORTAL_RELAY_STDIN: relayHeader ? '1' : undefined,
        HEART_PORTAL_RELAY_SUBAGENT: relayHeader ? '1' : undefined,
        HEART_PORTAL_HEART_ID:
          relayHeader && connection.relayEndpoint ? connection.being : undefined,
        HEART_PORTAL_RELAY_ENDPOINT: relayHeader ? connection.relayEndpoint : undefined,
      },
    ];
    const env =
      process.platform === 'win32'
        ? windowsEnvironment(...inherited)
        : Object.assign({}, ...inherited);
    const runtime = environment.HEART_PORTAL_RUNTIME_DIR;
    if (runtime) env.PATH = portalSearchPath(runtime, env.PATH || '');
    const child = this.spawnProcess(settings.portalBinary, portalArguments(configPath, settings), {
      cwd: settings.workspace,
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: [relayHeader ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      env: {
        ...(runtime ? managedRuntimeEnvironment(env) : env),
        HEART_PORTAL_SUPERVISED: '1',
        HEART_PORTAL_CLIENT_MANAGED: '1',
        HEART_PORTAL_STATUS_FILE: statusPath,
        HEART_PORTAL_STATUS_NONCE: nonce,
        HEART_PORTAL_READY_FILE: readyPath,
        HEART_PORTAL_READY_NONCE: nonce,
        RUST_LOG: 'info',
        NO_COLOR: '1',
      },
    });
    this.child = child;
    let conflict = false;
    for (const stream of [child.stdout, child.stderr]) {
      const decoder = new StringDecoder('utf8');
      let pending = '';
      stream?.on('data', (chunk: Buffer) => {
        pending += decoder.write(chunk);
        const lines = pending.split(/\r?\n/);
        pending = lines.pop() || '';
        for (const line of lines) {
          if (/another (legacy )?Portal instance is already running/.test(line)) conflict = true;
          this.line(line);
        }
        // Drop oversized incomplete lines, rather than exposing secrets split at chunk boundaries.
        if (pending.length > 64_000) pending = '';
      });
      stream?.on('end', () => {
        pending += decoder.end();
        if (pending) this.line(pending);
      });
    }
    let finished = false;
    let polling = false;
    let lastSequence = 0;
    let boot: string | undefined;
    const statusTimer = setInterval(async () => {
      if (polling || finished || !child.pid || !this.wanted) return;
      polling = true;
      try {
        const sample = await readPortalSample(statusPath, child.pid, nonce);
        if (finished || this.child !== child || !this.wanted) return;
        if (sample && ((boot && boot !== sample.boot_id) || sample.sequence < lastSequence)) {
          this.publish(portalSampleState(null));
          return;
        }
        if (sample) {
          boot = sample.boot_id;
          lastSequence = sample.sequence;
        }
        const ready = !sample && (await readPortalReady(readyPath, child.pid, nonce));
        if (finished || this.child !== child || !this.wanted) return;
        // Reassert launch identity on every verified sample. Main-process
        // observers may temporarily replace the public state while takeover or
        // background discovery runs; a connected foreground Portal must still
        // expose the PID and ownership of the child this supervisor launched.
        this.publish({
          ...portalSampleState(sample, Boolean(ready)),
          pid: child.pid,
          managed: true,
          runtimePath: root,
          conflict: false,
          portalName: settings.portalName,
          beingEndpoint: connection.endpoint,
        });
      } finally {
        polling = false;
      }
    }, 1000);
    statusTimer.unref?.();
    const finish = (error?: Error, code?: number | null) => {
      if (finished) return;
      finished = true;
      clearInterval(statusTimer);
      if (this.child === child) this.child = null;
      // Tool processes may inherit pipes. Never use the 'close' event to gate recovery.
      child.stdout?.destroy();
      child.stderr?.destroy();
      if (error) this.line(error.message);
      // The startup transaction must observe this child's exit and roll back.
      // Only a running Portal can schedule an independent restart.
      if (this.checking === child) this.wanted = false;
      if (code === 73 || conflict) {
        this.wanted = false;
        this.publish({ phase: 'external', conflict: true, message: t('duplicateSwitch') });
      }
      if (!this.wanted) {
        this.publish({
          pid: undefined,
          ...(this.state.phase === 'external'
            ? {}
            : { phase: 'stopped', ...portalMessage('stopped') }),
        });
        return;
      }
      if (Date.now() - startedAt > 60_000) this.crashes = 0;
      if (error || ++this.crashes > 5) {
        this.wanted = false;
        this.publish({ phase: 'error', pid: undefined, message: t('repeatedExit') });
        return;
      }
      this.publish({
        phase: 'reconnecting',
        pid: undefined,
        message: t('restarting', { code: code ?? 'signal' }),
      });
      this.retry = setTimeout(() => {
        this.retry = null;
        if (this.run?.signal?.aborted) return;
        this.launch();
      }, 5000);
    };
    child.once('error', (error) => finish(error));
    child.once('exit', (code) => finish(undefined, code));
    if (relayHeader && child.stdin) {
      // An early exit can close the pipe before the write. The child's exit
      // drives startup rollback or restart, including when it rejects stdin.
      child.stdin.on('error', () => {});
      child.stdin.end(connection.relaySecret + '\n');
    }
    if (process.platform === 'win32' && child.pid) {
      try {
        saveForegroundRecord(root, {
          schema: 1,
          pid: child.pid,
          parentPid: process.pid,
          binary: settings.portalBinary,
          config: configPath,
          identity: `${new URL(connection.endpoint).host.toLowerCase()}/${connection.being}`,
          nonce,
          before: startedAt,
          // Windows CIM can report creation one millisecond past Node's truncated clock.
          after: Date.now() + 1,
        });
      } catch (error) {
        this.line(t('saveRecoveryError', { message: (error as Error).message }));
        void this.stop()
          .then(() => this.publish({ phase: 'error', message: t('saveRecoveryFailed') }))
          .catch((failure) => this.line(String(failure)));
        return error instanceof Error ? error : new Error(String(error));
      }
    }
    // Observers of the PID must already be able to identify its owner.
    this.publish({ pid: child.pid });
  }
  async stop(): Promise<PortalState> {
    if (this.stopPromise) {
      await this.stopPromise;
      return this.state;
    }
    this.wanted = false;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const child = this.child;
    if (!child) {
      this.publish({ phase: 'stopped', pid: undefined, ...portalMessage('managedStopped') });
      return this.state;
    }
    this.publish({ phase: 'stopping', ...portalMessage('stopping') });
    this.stopPromise = new Promise<void>((resolve, reject) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearTimeout(deadline);
        resolve();
      };
      const deadline = setTimeout(() => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        child.removeListener('exit', finish);
        child.removeListener('error', finish);
        this.publish({ phase: 'error', message: t('stopUnconfirmed') });
        reject(new Error('Portal process cleanup was not confirmed'));
      }, 18_000);
      let forcing = false;
      const force = () => {
        if (!child.pid || forcing || done) return;
        const pid = child.pid;
        forcing = true;
        void (async () => {
          if (process.platform === 'win32') {
            await signalWindowsSandboxCancel(pid);
            if (done || child.exitCode !== null || child.signalCode !== null) return;
            const killer = spawn(windowsExecutable('taskkill'), ['/PID', String(pid), '/T', '/F'], {
              windowsHide: true,
            });
            killer.on('error', () => {
              child.kill();
            });
          } else {
            try {
              process.kill(-pid, 'SIGKILL');
            } catch {
              child.kill('SIGKILL');
            }
          }
        })();
      };
      const timer = setTimeout(force, 12_000);
      child.once('exit', finish);
      child.once('error', finish);
      if (process.platform === 'win32') force();
      else child.kill('SIGTERM');
      if (child.exitCode !== null || child.signalCode !== null) finish();
    });
    try {
      await this.stopPromise;
    } finally {
      this.stopPromise = null;
    }
    this.publish({ phase: 'stopped', pid: undefined, ...portalMessage('stopped') });
    return this.state;
  }
}
