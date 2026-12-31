import type { ChildProcess, SpawnOptions } from 'node:child_process';
import path from 'node:path';
import { windowsEnvironment, windowsRoot } from '../platform/windows';

// exec keeps the PID used for window filtering. The guard shares only the private
// process group and fd 4, never the login, task or desktop pipes. Even a SIGKILL
// of Electron closes fd 4 while Python is still importing native modules.
const macLaunch = `
(
  trap '' TERM
  read -r _ <&4
  kill -KILL -- "-$$"
) </dev/null >/dev/null 3<&- &
exec "$0" "$@" 4<&-
`;

export type Start = (file: string, args: string[], options: SpawnOptions) => ChildProcess;

export function launchSkydive(executable: string, mac: boolean, start: Start) {
  const cwd = path.dirname(executable);
  const child = mac
    ? start('/bin/sh', ['-c', macLaunch, executable, '--town-session'], {
        cwd,
        detached: true,
        stdio: ['pipe', 'pipe', 'ignore', 'pipe', 'pipe'],
        env: { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, PATH: '/usr/bin:/bin' },
      })
    : start(executable, ['--town-session'], {
        cwd,
        stdio: ['pipe', 'pipe', 'ignore'],
        env: windowsEnvironment({
          SystemRoot: windowsRoot(),
          USERPROFILE: process.env.USERPROFILE,
          APPDATA: process.env.APPDATA,
          LOCALAPPDATA: process.env.LOCALAPPDATA,
          TEMP: process.env.TEMP,
          TMP: process.env.TMP,
        }),
      });

  let exited = false;
  let force: NodeJS.Timeout | undefined;
  const guard = child.stdio[4];
  const onExit = () => {
    exited = true;
    clearTimeout(force);
    // Release the guard before waiting for close, which also waits for fd 4.
    guard?.destroy();
  };
  child.once('exit', onExit);
  const closed = new Promise<void>((resolve) => {
    child.once('close', () => {
      if (!exited) onExit();
      resolve();
    });
  });

  function terminate(signal: NodeJS.Signals) {
    if (exited || !child.pid) return;
    if (mac) {
      try {
        process.kill(-child.pid, signal);
        return;
      } catch {
        // The process may have exited between the check and the signal.
      }
    }
    child.kill(signal);
  }

  function stop(ready: boolean) {
    child.stdin?.end();
    if (exited || !child.pid) return;
    // Only a ready helper reads EOF. Allow Qt to close its modal windows cleanly.
    if (!ready) terminate('SIGTERM');
    force = setTimeout(() => terminate('SIGKILL'), 2_000);
  }
  return { child, closed, stop };
}
