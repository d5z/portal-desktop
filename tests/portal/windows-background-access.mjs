import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, access } from 'node:fs/promises';
import path from 'node:path';
import { verifyCommandStopRecovery } from './command-stop-recovery.mjs';

// Operate only on the task whose launcher belongs to this disposable profile.
export async function scheduledTask(directory, cleanup = false) {
  const script = [
    "$ErrorActionPreference='Stop'",
    '$root=[IO.Path]::GetFullPath($env:TEST_PROFILE)+[IO.Path]::DirectorySeparatorChar',
    "$owned=@(Get-ScheduledTask -TaskPath '\\' | Where-Object { $_.Actions.Count -eq 1 -and $_.Actions[0].Execute -and $_.Actions[0].Execute.StartsWith($root,[StringComparison]::OrdinalIgnoreCase) })",
    "if ($owned.Count -gt 1) { throw 'Unexpected registrations' }",
    cleanup
      ? `foreach ($task in $owned) {
      if ($task.State -eq 'Running') { Stop-ScheduledTask -InputObject $task }
      Unregister-ScheduledTask -InputObject $task -Confirm:$false
      if (Get-ScheduledTask -TaskPath '\\' | Where-Object TaskName -eq $task.TaskName) { throw 'Registration left behind' }
    }`
      : 'foreach ($task in $owned) { @{ name=$task.TaskName; state=[string]$task.State; enabled=$task.Settings.Enabled; login=[string]$task.Principal.LogonType } | ConvertTo-Json -Compress }',
  ].join('\n');
  const { stdout } = await promisify(execFile)(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ],
    {
      windowsHide: true,
      env: { ...process.env, TEST_PROFILE: path.join(directory, 'profile') },
    },
  );
  if (cleanup) console.log('PASS no scheduled task remains for test profile');
  return stdout.trim() ? JSON.parse(stdout) : undefined;
}

export async function verifyBackground({
  page,
  directory,
  workspace,
  call,
  review,
  chat,
  reconnect,
}) {
  const snapshot = () => page.evaluate(() => window.beings.snapshot());
  const inspect = async () => {
    const record = JSON.parse(
      await readFile(path.join(directory, 'profile', 'portal-service.json'), 'utf8'),
    );
    const task = await scheduledTask(directory);
    assert.deepEqual(task, {
      name: record.label,
      state: 'Running',
      enabled: true,
      login: 'Interactive',
    });
    const credential = await readFile(path.join(record.root, 'connection.dpapi'), 'utf8');
    assert(credential && !credential.includes('permission-test'));
    const pid = Number(await readFile(path.join(record.root, 'pid'), 'utf8'));
    assert(pid > 0);
    assert.equal((await snapshot()).portal.pid, pid);
    process.kill(pid, 0);
    return pid;
  };
  const before = await inspect();
  console.log('Initial engine PID', before);
  console.log('PASS Windows interactive task, protected credential and live engine');
  const tools = async () =>
    (await call('', undefined, {}, undefined, 'tools/list')).result.tools.map((t) => t.name);
  const effects = async () => {
    assert.equal(await readFile(path.join(workspace, 'early.txt'), 'utf8'), 'before');
    for (const file of ['pending.txt', 'queued.txt', 'off.txt', 'late.txt']) {
      await assert.rejects(access(path.join(workspace, file)), { code: 'ENOENT' });
    }
  };
  const after = await review(
    'portal_exec',
    {
      command:
        "node -e \"require('fs').writeFileSync('early.txt','before');console.log('READY');setTimeout(()=>require('fs').writeFileSync('late.txt','late'),60000)\"",
      background: true,
    },
    true,
    false,
    undefined,
    async (launched, owner) => {
      const { session_id } = JSON.parse(launched.result.content[0].text);
      const processCall = async (action) => {
        const reply = await call(
          '',
          'portal_process',
          { action, session_id, timeout_ms: 10000 },
          owner,
        );
        assert(!reply.result?.isError, JSON.stringify(reply));
        return JSON.parse(reply.result.content[0].text);
      };
      let ready;
      do {
        ready = await processCall('poll');
      } while (!ready.output && ready.status.kind === 'running');
      assert.match(ready.output, /READY/);
      assert.equal(ready.status.kind, 'running');
      const change = (enabled) =>
        page.evaluate(async (enabled) => {
          const { settings } = await window.beings.snapshot();
          const changed = await window.beings.save({ ...settings, allowExec: enabled });
          return [changed.settings.allowExec, changed.portal.pid];
        }, enabled);
      await chat.step(page, 'Revoke before approval', async (meta) => {
        const pending = call('echo pending>pending.txt', 'portal_exec', undefined, meta);
        const dialog = page.locator('#tool-approval-dialog[open]');
        await dialog.waitFor();
        const queued = call('echo queued>queued.txt', 'portal_exec', undefined, meta);
        assert.deepEqual(await change(false), [false, before]);
        for (const result of await Promise.all([pending, queued]))
          assert.equal(result.result.isError, true);
        await dialog.waitFor({ state: 'hidden' });
      });
      const after = await inspect();
      assert.equal(before, after);
      console.log('PASS original engine retained, pending and queued actions denied');
      assert(!(await tools()).includes('portal_exec'));
      assert((await tools()).includes('portal_process'));
      await chat.step(page, 'Check disabled command', async (meta) => {
        const result = await call('echo off>off.txt', 'portal_exec', undefined, meta);
        assert.equal(result.result.isError, true);
      });
      await assert.rejects(access(path.join(workspace, 'off.txt')), { code: 'ENOENT' });
      const visible = (await processCall('list')).sessions.some((s) => s.session_id === session_id);
      console.log('Command disabled, no new file, original session visible:', visible);
      assert(
        visible,
        'Original command must still support status and stop after disabling commands',
      );
      // Revocation requests cancellation. Wait for the process receipt before
      // claiming exit, within the test command's delayed-write interval.
      const deadline = Date.now() + 30000;
      while ((await processCall('log')).status.kind === 'running' && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal((await processCall('log')).status.kind, 'exited');
      assert.equal(
        (await call('', 'portal_process', { action: 'kill', session_id }, owner)).result.status,
        'stopped',
      );
      console.log('PASS observed exit before explicit stop, status and stop still available');
      await effects();
      assert.deepEqual(await change(true), [true, before]);
      assert((await tools()).includes('portal_exec'));
      await effects();
      await verifyCommandStopRecovery({
        page,
        directory,
        commands: async (enabled) => assert.deepEqual(await change(enabled), [enabled, before]),
        list: tools,
      });

      return after;
    },
  );
  // Exercise the existing supervisor's retry loop without restarting Desktop.
  // Only terminate the exact engine recorded in this test profile.
  const record = JSON.parse(
    await readFile(path.join(directory, 'profile', 'portal-service.json'), 'utf8'),
  );
  assert(path.resolve(record.root).startsWith(path.resolve(directory, 'profile') + path.sep));
  const checkAndStop = `
    $ErrorActionPreference='Stop'
    $engine=Get-Process -Id ([int]$env:TEST_PID)
    if ([IO.Path]::GetDirectoryName($engine.Path) -ne $env:TEST_ROOT) {throw 'Wrong test engine'}
    Stop-Process -InputObject $engine -Force
  `;
  await promisify(execFile)(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-EncodedCommand',
      Buffer.from(checkAndStop, 'utf16le').toString('base64'),
    ],
    {
      windowsHide: true,
      env: { ...process.env, TEST_ROOT: record.root, TEST_PID: String(after) },
    },
  );
  await reconnect();
  const restarted = Number(await readFile(path.join(record.root, 'pid'), 'utf8'));
  assert(restarted > 0 && restarted !== after);
  // Snapshot reads join the mutation queue. Repeated reads would invalidate
  // the background poll, so subscribe before checking the current state once.
  await page.evaluate(async (pid) => {
    await new Promise((resolve, reject) => {
      const finish = (error) => {
        clearTimeout(timer);
        unsubscribe();
        if (error) reject(error);
        else resolve();
      };
      const observe = (state) => {
        if (state.pid === pid) finish();
      };
      const unsubscribe = window.beings.onPortal(observe);
      const timer = setTimeout(() => finish(new Error('Engine was not rediscovered')), 60000);
      window.beings.snapshot().then(({ portal }) => observe(portal), finish);
    });
  }, restarted);
  assert.equal(await inspect(), restarted);
  assert(!(await tools()).includes('portal_exec'));
  await effects();
  console.log('PASS disabled after supervised engine restart, no replay and prior effect retained');
}
