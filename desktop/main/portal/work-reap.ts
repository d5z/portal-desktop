import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/** Every process that is still running, as `ps` lists it. One that has exited and only waits for its parent to read its status is not running. */
async function running() {
  const { stdout } = await promisify(execFile)('ps', ['-axo', 'pid=,ppid=,pgid=,stat=']);
  return stdout.trim().split('\n').map(row => row.trim().split(/\s+/)).filter(([, , , stat]) => !stat.startsWith('Z'))
    .map(([pid, ppid, pgid]) => ({ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid) }));
}

/** Looks every 100 ms until nothing of the group is running or the time is up, and answers whether the group is gone. */
async function gone(pgid: number, within: number) {
  for (const until = Date.now() + within; ;) {
    if (!(await running()).some(row => row.pgid === pgid)) return true;
    if (Date.now() >= until) return false;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
}

/**
 * Stops the process group that was started for one run and for nothing else (D8): SIGTERM to the group, three seconds
 * for it to go, then SIGKILL. Answers whether something of the run may still be running afterwards.
 *
 * That is the case when a member outlived SIGKILL, and when a process the group started had left it before the signal
 * (a detached child) and is still there. Such a process is only reported: outside the group nothing is known to be the
 * run's alone, so it is not signalled. A group this process is itself a member of is not the run's alone either.
 */
export async function reapGroup(pgid: number): Promise<boolean> {
  const before = await running();
  const members = new Set(before.filter(row => row.pgid === pgid).map(row => row.pid));
  if (pgid <= 1 || members.has(process.pid)) return true;
  // What the group started and no longer holds: descendants of its members that sit in another group.
  const started = new Set(members);
  for (let grew = true; grew;) {
    grew = false;
    for (const row of before) if (!started.has(row.pid) && started.has(row.ppid)) { started.add(row.pid); grew = true; }
  }
  const left = [...started].filter(pid => !members.has(pid));
  if (members.size) {
    process.kill(-pgid, 'SIGTERM');
    if (!await gone(pgid, 3000)) {
      process.kill(-pgid, 'SIGKILL');
      if (!await gone(pgid, 1000)) return true;
    }
  }
  return left.length > 0 && (await running()).some(row => left.includes(row.pid));
}
