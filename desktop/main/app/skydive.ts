import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { createHash } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { Duplex, type Writable } from 'node:stream';
import { dialogueThemeKey, type DesktopTheme } from '../../shared/theme';
import { HEART_PROXY_ENV } from '../../shared/environment';
import { redact, supportsSkydive } from '../chat/connection';
import { SkydiveDesktop } from '../computer/skydive';
import { t } from '../locales/app';
import { windowsEnvironment, windowsRoot } from '../platform/windows';
import { deliveryScope } from '../portal/service-record';
import type { Exclusive } from './mutations';
import type { SettingsStore } from './settings';

type Start = (file: string, args: string[], options: SpawnOptions) => ChildProcess;

interface Task {
  goal: string;
  result?: string;
}

function recordTask(line: string, tasks: Task[], secrets: string[]) {
  let event: unknown;
  try {
    event = JSON.parse(line);
  } catch {
    return;
  }
  if (!event || typeof event !== 'object' || !('type' in event)) return;
  const value =
    event.type === 'task' && 'goal' in event
      ? event.goal
      : event.type === 'done' && 'result' in event
        ? event.result
        : null;
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    /[\r\n\u2028\u2029]/.test(value) ||
    Array.from(value).length > (event.type === 'task' ? 160 : 240)
  )
    return;
  const text = redact(value.trim(), secrets);
  if (event.type === 'task') tasks.push({ goal: text });
  else {
    const current = tasks.at(-1);
    if (current && !current.result) current.result = text;
  }
}

export function createSkydiveLauncher(
  resources: string,
  directory: string,
  store: Pick<SettingsStore, 'connection' | 'onConnectionInvalidated'>,
  palette: () => DesktopTheme,
  platform = process.platform,
  start: Start = spawn,
) {
  let active: { stdin: Writable; starting?: Promise<void>; signal: AbortSignal } | undefined;
  let session: AbortController | undefined;
  const end = (reason: string) => {
    session?.abort(reason);
    session = undefined;
    active = undefined;
  };
  const close = () => end('cancelled');
  store.onConnectionInvalidated = close;

  function currentTheme() {
    const theme = palette();
    const { ink, surface, accent } = theme;
    return { preset: dialogueThemeKey(theme) ?? 'custom', ink, surface, accent };
  }

  function refreshTheme() {
    active?.stdin.write(JSON.stringify({ theme: currentTheme() }) + '\n');
  }

  async function open(scope: string, exclusive: Exclusive) {
    // Serialize the credential handoff, but let logout cancel a slow cold start.
    const { ready, ...opened } = await exclusive(() => begin(scope));
    await ready;
    return opened;
  }

  async function begin(scope: string) {
    if (platform !== 'darwin' && platform !== 'win32') throw new Error(t('skydiveUnsupported'));
    const connection = store.connection;
    if (!connection) throw new Error(t('skydiveLoginRequired'));
    // A queued click may originate from the previous Being, even at the same endpoint.
    if (scope !== deliveryScope(connection)) throw new Error(t('theConnectionChangedCheckAgain'));
    if (!supportsSkydive(connection)) throw new Error(t('skydiveLoginUnsupported'));
    const { being, token } = connection;
    if (active) {
      if (!active.starting) active.stdin.write('focus\n');
      return { ready: active.starting, being, signal: active.signal, finished: null };
    }
    const mac = platform === 'darwin';
    const relative = mac
      ? path.join('beingdive.app', 'Contents/MacOS/beingdive')
      : path.join('beingdive', 'beingdive.exe');
    const executable = path.join(resources, relative);
    const info = await stat(executable).catch(() => undefined);
    if (
      !info?.isFile() ||
      path.relative(await realpath(resources), await realpath(executable)) !== relative
    )
      throw new Error(t('skydiveMissing'));
    if (store.connection !== connection) throw new Error(t('theConnectionChangedCheckAgain'));

    // The endpoint includes the Being ID. Token refreshes must not reset the user's choice.
    const controlScope = createHash('sha256')
      .update(JSON.stringify([directory, connection.homeAccountId, connection.endpoint]))
      .digest('hex');
    const started = Date.now();
    const child = start(executable, ['--town-session'], {
      cwd: path.dirname(executable),
      // The macOS device channel is private to this child and never carries login or task reports.
      stdio: mac ? ['pipe', 'pipe', 'ignore', 'pipe'] : ['pipe', 'pipe', 'ignore'],
      env: mac
        ? { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, PATH: '/usr/bin:/bin' }
        : windowsEnvironment({
            SystemRoot: windowsRoot(),
            USERPROFILE: process.env.USERPROFILE,
            APPDATA: process.env.APPDATA,
            LOCALAPPDATA: process.env.LOCALAPPDATA,
            TEMP: process.env.TEMP,
            TMP: process.env.TMP,
          }),
    });
    const { stdin, stdout } = child;
    if (!stdin || !stdout) throw new Error(t('skydiveLaunchFailed'));
    session?.abort();
    session = new AbortController();
    const { signal } = session;
    const tasks: Task[] = [];
    let finish!: (tasks: Task[] | null) => void;
    const finished = new Promise<Task[] | null>((resolve) => {
      finish = resolve;
    });
    const ready = new Promise<void>((resolve, reject) => {
      let stage = 'loading';
      const abort = () => {
        clearTimeout(timer);
        desktop?.close();
        stdin.end();
        if (stage !== 'ready') {
          // The helper only starts reading commands and EOF after it sends ready.
          if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
          const reason = signal.reason;
          const message =
            reason === 'cancelled'
              ? t('theConnectionChangedCheckAgain')
              : reason === 'timeout'
                ? t('skydiveLaunchTimeout')
                : t('skydiveLaunchFailed');
          const cause = JSON.stringify({
            reason,
            stage,
            elapsedMs: Date.now() - started,
            exitCode: child.exitCode,
            signal: child.signalCode,
          });
          reject(new Error(message, { cause }));
        }
        finish(null);
      };
      const failed = (reason: string) => {
        if (session?.signal === signal && !signal.aborted) end(reason);
      };
      // Match the cold-start allowance used for the packaged native helper.
      const timer = setTimeout(() => failed('timeout'), 60_000);
      signal.addEventListener('abort', abort, { once: true });
      child.once('error', () => failed('process'));
      const pipe = child.stdio[3];
      const desktop =
        mac && child.pid && pipe instanceof Duplex
          ? new SkydiveDesktop(pipe, child.pid, controlScope)
          : undefined;
      if (mac && !desktop) return failed('device-pipe');
      child.once('exit', () => desktop?.close());
      // A turn ending never finishes the session. Review once after a clean exit and drained stdout.
      child.once('close', (code) => {
        desktop?.close();
        if (signal.aborted) return;
        if (stage !== 'ready') return failed('exit');
        active = undefined;
        signal.removeEventListener('abort', abort);
        finish(code === 0 && tasks.length ? tasks : null);
      });
      stdin.on('error', () => failed('stdin'));
      const messages = createInterface({ input: stdout });
      messages.on('error', () => failed('stdout'));
      messages.on('line', (line) => {
        if (signal.aborted) return;
        if (stage === 'ready') return recordTask(line, tasks, [token, connection.relaySecret]);
        if (line === 'starting-qt' || line === 'starting-engine' || line === 'showing-window') {
          stage = line;
          return;
        }
        if (line !== 'ready') return failed('protocol');
        clearTimeout(timer);
        stage = 'ready';
        if (active) active.starting = undefined;
        resolve();
      });
      // Only the bundled child receives this frame. Keep secrets out of argv, env and logs.
      stdin.write(
        JSON.stringify({
          being,
          token,
          heartEnv: HEART_PROXY_ENV,
          controlScope,
          theme: currentTheme(),
        }) + '\n',
      );
    });
    if (!signal.aborted) active = { stdin, starting: ready, signal };
    return { ready, being, signal, finished };
  }
  return { open, close, refreshTheme };
}
