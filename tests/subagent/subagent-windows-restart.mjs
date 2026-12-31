// Real Portal and Pi in the native fixture. Never kill children or search by image name.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { powershell } from '../support/windows-installation.mjs';

// Reproduce the original cold-start comparison in order, including the
// replacement window after acknowledgement. null waits for completion.
const sweep = [0, 1, 2, 3, 4, 5, 6];
const coldSchedule = [
  ...Array(5).fill(0),
  1,
  2,
  4,
  6,
  10,
  15,
  25,
  50,
  ...Array(7).fill(null),
  ...Array(5).fill(50),
  4,
  5,
  6,
  5,
  6,
  5,
  6,
  5,
  6,
  5,
  ...sweep,
  ...sweep.slice(1),
  ...sweep,
  7,
  8,
  9,
  10,
];
const checkpoints = [2000, 10000, 15000];

async function beforeStop(pid, toolPid) {
  const state = JSON.parse(
    await powershell(`
    $parent=Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}'
    $children=@(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${pid}' |
      Where-Object CreationDate -ge $parent.CreationDate | ForEach-Object {
        @{pid=$_.ProcessId; created=([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds(); path=$_.ExecutablePath}
      })
    $state=@{created=([DateTimeOffset]$parent.CreationDate).ToUnixTimeMilliseconds(); children=$children}
    ${
      toolPid
        ? `
    $tool=Get-CimInstance Win32_Process -Filter 'ProcessId=${toolPid}'
    $state.tool=@{pid=$tool.ProcessId; parent=$tool.ParentProcessId; created=([DateTimeOffset]$tool.CreationDate).ToUnixTimeMilliseconds()}
    `
        : ''
    }
    $state | ConvertTo-Json -Depth 3 -Compress
  `),
  );
  return { pid, ...state };
}

export function survivingProcesses(row, processes) {
  return processes.filter((p) => {
    if (p.parent === row.pid)
      return p.created >= (row.created ?? row.launched) && p.created <= row.exit;
    // The shell may already be gone. Match the recorded grandchild even
    // then, without counting a later process that reused either PID.
    const tool = row.tool;
    return tool && p.parent === tool.parent && p.pid === tool.pid && p.created === tool.created;
  });
}

// One CIM query for all due samples. Re-enumerate by parent, including
// children created between the snapshot and termination. Bound the search
// to the lifetime of this Portal so a reused PID cannot match new work.
async function observe(rows, finished) {
  // Start PowerShell once. Starting it at each deadline adds its cold-start
  // latency to the observation and the next batch of samples.
  const monitor = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `
    $ErrorActionPreference='Stop'
    while ($ids=[Console]::ReadLine()) {
      $filter=($ids.Split(',') | ForEach-Object { "ParentProcessId=$([uint32]$_)" }) -join ' OR '
      $children=@(Get-CimInstance Win32_Process -Filter $filter | ForEach-Object {
        @{pid=$_.ProcessId; parent=$_.ParentProcessId; created=([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds()}
      })
      [Console]::WriteLine((@{at=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();children=$children} | ConvertTo-Json -Depth 3 -Compress))
    }
  `,
    ],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] },
  );
  const lines = createInterface({ input: monitor.stdout })[Symbol.asyncIterator]();
  const exit = once(monitor, 'exit');
  try {
    while (!finished() || rows.some((row) => row.checks.length < checkpoints.length)) {
      const due = rows.filter((row) => Date.now() - row.exit >= checkpoints[row.checks.length]);
      if (!due.length) {
        await sleep(25);
        continue;
      }
      const parents = due.flatMap((row) => (row.tool ? [row.pid, row.tool.parent] : [row.pid]));
      monitor.stdin.write(parents.join(',') + '\n');
      const line = await lines.next();
      assert(!line.done, 'CIM monitor closed before sampling');
      const sample = JSON.parse(line.value);
      for (const row of due) {
        const children = survivingProcesses(row, sample.children);
        row.checks.push({
          target: checkpoints[row.checks.length],
          elapsed: sample.at - row.exit,
          children,
        });
      }
    }
  } finally {
    monitor.stdin.end();
    assert.equal((await exit)[0], 0);
  }
}

export function assertFreshTask(result, expected) {
  assert.equal(result.status, 'done');
  assert.equal(result.result_head, expected);
}

export function assertDelivery(callbacks, taskId, expected) {
  const statuses = callbacks.filter((c) => c.task_id === taskId).map((c) => c.result.status);
  // The local callback endpoint acknowledges every delivery in this suite.
  assert.deepEqual(statuses, [expected], 'callback for ' + taskId + ' must arrive once');
  return statuses;
}

async function forceStop(row, child, stopPortal) {
  assert.equal(child.exitCode, null);
  assert.equal(child.signalCode, null);
  row.killSent = Date.now();
  await stopPortal('SIGKILL');
  row.exit = Date.now();
  row.signal = child.signalCode;
  assert.equal(row.signal, 'SIGKILL');
}

export async function runWindowsRestarts({
  root,
  start,
  stopPortal,
  portal,
  call,
  rpc,
  spawnCase,
  finish,
  readFinal,
  until,
  requests,
  callbacks,
  report,
  node,
  subject,
  setActive,
  triggerProbe,
  prepareCrashProbe,
}) {
  assert.equal(process.platform, 'win32');
  // A custom binary can differ from this checkout. Record the running
  // engine's identity separately from the two working trees.
  report.buildId = (await call('portal_status', {})).portal.build_id;
  assert.match(report.buildId, /^sha256:[a-f0-9]{64}$/i);
  report.checkout = {};
  for (const cwd of ['.', 'heart-portal']) {
    const git = (...args) =>
      execFileSync('git', ['--no-optional-locks', ...args], {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
      }).trim();
    report.checkout[cwd] = {
      head: git('rev-parse', 'HEAD'),
      dirty: !!git('status', '--porcelain'),
    };
  }
  const scene = 'subagent-test-scene';
  async function permissions(command) {
    const work = JSON.parse(await readFile(path.join(root, '.portal-work.json'), 'utf8'));
    assert.equal(work.pid, portal().pid);
    const response = await fetch('http://127.0.0.1:' + work.port + '/api/permissions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + work.token,
        'x-portal-subject': subject,
      },
      body: JSON.stringify(command),
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  const begin = async () =>
    setActive(
      (await permissions({ action: 'beginChat', scene, summary: 'Synthetic restart test' })).id,
    );
  const rounds = [
    ...Array(5).fill({ mode: 'accepted', delay: 0 }),
    ...Array(5).fill({ mode: 'completed' }),
    { mode: 'streaming' },
    { mode: 'restart' },
    { mode: 'shutdown' },
    ...coldSchedule.map((delay) => ({
      mode: delay === null ? 'completed' : 'accepted',
      cold: true,
      delay,
    })),
    // Keep CIM off the timed sweep's critical path. Separately require
    // proof of a live worker before killing a cold Portal with output held.
    ...Array(5).fill({ mode: 'coldObserved', cold: true, holdOutput: true }),
    { mode: 'restart', holdOutput: true },
    { mode: 'shutdown', holdOutput: true },
    { mode: 'tool' },
  ];
  const observed = [];
  let finished = false;
  const observation = observe(observed, () => finished).catch((error) => {
    report.observationError = error.message;
  });
  let launched;
  try {
    const waitForTool = await prepareCrashProbe();
    await begin();
    for (const [index, round] of rounds.entries()) {
      const { mode, delay, cold, holdOutput } = round;
      const child = portal();
      // Do not delay cold dispatch waiting for a warm worker. The timestamp
      // taken just before spawn is a lower bound on the Portal creation time.
      const identity = cold
        ? { pid: child.pid, launched }
        : await until(async () => {
            const state = await beforeStop(child.pid);
            return (
              state.children.some((p) => p.path?.toLowerCase() === node.toLowerCase()) && state
            );
          });
      const suffix = String.fromCharCode(65 + Math.floor(index / 26), 65 + (index % 26));
      const name =
        { streaming: 'orchestrationInterrupted', tool: 'crashForeground' }[mode] ??
        (holdOutput ? 'heldRestart' : 'restart') + suffix;
      const row = { ...identity, ...round, name, checks: [] };
      if (mode === 'tool') {
        // The managed test account has its own permissions, independent of
        // portal.toml. Run the local probe as a host command in this fixture.
        const { revision } = await permissions({ action: 'accessMode' });
        const access = await permissions({ action: 'changeAccessMode', revision, full: true });
        assert.equal(access.full, true);
      }
      const task = await spawnCase(name);
      const ack = performance.now();
      row.accepted = Date.now();
      row.taskId = task.task_id;
      if (mode === 'accepted') {
        // A Windows timer can turn every short delay into the same tick.
        // Match the original sub-10ms sweep without yielding to a timer.
        if (delay >= 10) await sleep(delay);
        else
          while (performance.now() - ack < delay) {
            /* bounded timing probe */
          }
      } else if (holdOutput) {
        await until(() => requests.some((r) => r.case === name));
        Object.assign(row, await beforeStop(child.pid));
        assert(
          row.children.some((p) => p.path?.toLowerCase() === node.toLowerCase()),
          'missing live Pi',
        );
        const status = await call('portal_subagent_status', { task_id: row.taskId });
        assert.equal(status.status, 'running');
        assert(!status.result_head, 'model output must still be held');
      } else if (mode === 'tool') {
        const pid = await waitForTool(name);
        Object.assign(row, await beforeStop(child.pid, pid));
        assert.equal(row.tool.pid, pid);
        assert(
          row.children.some((p) => p.pid === row.tool.parent && p.created <= row.tool.created),
          'the running tool must be a grandchild of this Portal',
        );
      } else if (mode === 'streaming') {
        await until(
          async () => (await call('portal_subagent_status', { task_id: task.task_id })).result_head,
        );
      } else {
        assert.equal((await finish(task)).status, 'done');
        // Completion precedes HTTP acknowledgement. Only the forced-exit sweep
        // interrupts that gap. Graceful restarts must preserve a confirmed receipt.
        if (mode === 'restart' || mode === 'shutdown')
          await until(async () => (await finish(task)).callback === 'sent');
      }
      row.count = requests.filter((r) => r.case === name).length;
      assert.equal(row.count, mode === 'accepted' ? 0 : 1);
      row.deliveredBeforeStop = callbacks.some((c) => c.task_id === row.taskId);
      if (mode === 'restart' || mode === 'shutdown') {
        const exited = once(child, 'exit', { signal: AbortSignal.timeout(20000) });
        if (mode === 'restart') {
          const response = await rpc('tools/call', {
            name: 'portal_restart',
            arguments: {},
            _meta: { scene_id: scene },
          });
          assert(!response.isError, JSON.stringify(response));
        } else await permissions({ action: 'shutdown' });
        assert.equal((await exited)[0], 0);
        row.exit = Date.now();
      } else await forceStop(row, child, stopPortal);
      report.cases.push(row);
      observed.push(row);
      launched = await start();
      row.nextPid = portal().pid;
      await begin();
      const expected =
        holdOutput || ['accepted', 'streaming', 'tool'].includes(mode) ? 'interrupted' : 'done';
      const recovered = await until(async () => {
        const current = await finish(task);
        return current.callback !== 'pending' && current;
      });
      row.status = recovered.status;
      row.receipt = recovered.callback;
      assert.equal(row.status, expected);
      // Completion is persisted before HTTP dispatch. A forced exit in that
      // gap leaves no confirmed receipt. Managed recovery must not repost.
      if (mode === 'completed' && row.receipt === 'unconfirmed') {
        row.noDeliveryObserved =
          !row.deliveredBeforeStop && !callbacks.some((c) => c.task_id === row.taskId);
      } else assert.equal(row.receipt, 'sent');
      console.log('Recovered', mode, child.pid, row.status, row.receipt);
    }
    const fresh = 'freshAfterRestart';
    const next = await spawnCase(fresh);
    const result = await finish(next);
    assertFreshTask(result, 'CASE_DONE:' + fresh);
    await until(async () => (await finish(next)).callback === 'sent');
    assert.equal(await readFinal(next.task_id, 1024, 'sent'), 'CASE_DONE:' + fresh);
    report.freshTask = { taskId: next.task_id, status: result.status };
    for (const row of report.cases) {
      assert.equal((await finish({ task_id: row.taskId })).status, row.status);
    }
    // A standalone full-access Portal probes --mode rpc before it can
    // return a task ID. This bounded stub deliberately ignores stdin EOF.
    const probeFile = path.join(root, 'rpc-probe.cjs');
    const ready = path.join(root, 'probe-ready.json');
    await writeFile(
      probeFile,
      `
      const fs=require('node:fs');
      if (process.argv.slice(-2).join(' ')!=='--mode rpc') process.exit(1);
      fs.writeFileSync(process.argv[2],JSON.stringify({pid:process.pid,parent:process.ppid}));
      setTimeout(()=>{},30000);
    `,
    );
    await start('full-access', 'SIGKILL', [node, probeFile, ready]);
    const probePortal = portal();
    triggerProbe();
    const marker = await until(
      async () =>
        readFile(ready, 'utf8').catch((error) => {
          if (error.code !== 'ENOENT') throw error;
        }),
      5000,
    );
    const worker = JSON.parse(marker);
    assert.equal(worker.parent, probePortal.pid);
    const probe = { ...(await beforeStop(probePortal.pid)), mode: 'rpc-probe', checks: [] };
    assert(
      probe.children.some((p) => p.pid === worker.pid),
      'RPC probe must still be active',
    );
    await forceStop(probe, probePortal, stopPortal);
    observed.push(probe);
    report.probe = probe;
  } finally {
    finished = true;
    await observation;
  }
  assert.ifError(report.observationError);
  for (const row of observed) {
    assert.deepEqual(
      row.checks.map((sample) => sample.target),
      checkpoints,
    );
    for (const sample of row.checks) assert.deepEqual(sample.children, [], JSON.stringify(row));
  }
  for (const row of report.cases) {
    assert.equal(
      requests.filter((r) => r.case === row.name).length,
      row.count,
      'unexpected replay ' + row.name,
    );
    if (row.noDeliveryObserved) {
      assert(!callbacks.some((c) => c.task_id === row.taskId), 'unexpected callback replay');
      row.callbacks = [];
    } else row.callbacks = assertDelivery(callbacks, row.taskId, row.status);
  }
  assert.equal(requests.filter((r) => r.case === 'freshAfterRestart').length, 1);
  report.freshTask.callbacks = assertDelivery(callbacks, report.freshTask.taskId, 'done');
  console.log('PASS Windows restart checks, no residuals or replay, new task completed');
}
