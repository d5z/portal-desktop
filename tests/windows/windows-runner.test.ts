import { afterAll, beforeAll, expect, it } from 'vitest';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { command, ps, windowsPowerShellScript } from '../../desktop/main/portal/command';
import { windowsRunner } from '../../desktop/main/portal/runner';
import type { Settings } from '../../desktop/shared/types';
import { windowsLogCopy } from '../../desktop/main/portal/windows-log-copy';

const powershell = (script: string) => command('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand',
  Buffer.from(windowsPowerShellScript(script), 'utf16le').toString('base64')]);
let suite: string;
let encrypted: string;
beforeAll(async () => {
  if (process.platform !== 'win32') return;
  suite = await mkdtemp(path.join(os.tmpdir(), "portal-runner 中文 ' "));
  encrypted = (await powershell(`Add-Type -OutputAssembly ${ps(path.join(suite, 'fixture.exe'))} -OutputType ConsoleApplication -TypeDefinition @'
using System;
using System.IO;
public class Fixture {
  public static int Main(string[] args) {
    string ready = Environment.GetEnvironmentVariable("HEART_PORTAL_READY_FILE");
    if (File.Exists(ready)) return 42;
    File.WriteAllText(ready, Environment.GetEnvironmentVariable("HEART_PORTAL_READY_NONCE"));
    string mode = File.ReadAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "mode")).Trim();
    if (mode == "flood") {
      // Fill the pipe past the 10 MiB rotation threshold in a single binary write.
      byte[] data = new byte[16 << 20];
      Console.OpenStandardOutput().Write(data, 0, data.Length);
      System.Threading.Thread.Sleep(60000);
    }
    Console.Error.WriteLine("engine-fixture " + mode);
    return mode == "conflict" ? 73 : 17;
  }
}
'@
'http://127.0.0.1:1/fixture/?token=runner-fixture-secret' | ConvertTo-SecureString -AsPlainText -Force | ConvertFrom-SecureString`)).trim();
}, 35_000);
afterAll(async () => {
  if (suite) await rm(suite, { recursive: true, force: true });
});

async function fixture(workspace?: string) {
  const root = await mkdtemp(path.join(suite, 'run-'));
  const settings: Settings = { endpoint: '', being: '', hasToken: true, portalName: 'runner-fixture',
    portalBinary: path.join(root, 'heart-portal.exe'), workspace: workspace || root,
    autoStart: false, backgroundEnabled: true, allowExec: false, kitsEnabled: false };
  const script = path.join(root, 'run.ps1');
  const runner = windowsRunner(root, path.join(root, 'portal.toml'), settings);
  // Keep all six attempts but omit the five production backoffs in the disposable runner.
  expect(runner).toContain('Start-Sleep -Seconds 5');
  await writeFile(script, '\ufeff' + runner.replace('Start-Sleep -Seconds 5', 'Start-Sleep -Milliseconds 20'));
  await copyFile(path.join(suite, 'fixture.exe'), settings.portalBinary);
  const run = () => command('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script]);
  const credential = () => writeFile(path.join(root, 'connection.dpapi'), encrypted);
  return { root, script, run, credential };
}

it.skipIf(process.platform !== 'win32')('rotates both output streams during a single run and retains the latest bytes', async () => {
  const root = suite;
  await powershell(`${windowsLogCopy}
$data=[Text.Encoding]::UTF8.GetBytes(('a' * 32) + ('b' * 32) + 'latest')
$a=[PortalLogCopy]::Copy([IO.MemoryStream]::new($data), ${ps(path.join(root, 'out.log'))}, 32)
$b=[PortalLogCopy]::Copy([IO.MemoryStream]::new($data), ${ps(path.join(root, 'err.log'))}, 32)
$a.GetAwaiter().GetResult(); $b.GetAwaiter().GetResult()`);
  for (const name of ['out.log', 'err.log']) {
    expect(await readFile(path.join(root, name), 'utf8')).toBe('latest');
    expect(await readFile(path.join(root, name + '.previous'), 'utf8')).toBe('b'.repeat(32));
  }
}, 30_000);

it.skipIf(process.platform !== 'win32')('records credential and working-directory errors before the engine can start', async () => {
  const f = await fixture(path.join(os.tmpdir(), 'missing-portal-workspace-' + crypto.randomUUID()));
  await expect(f.run()).rejects.toThrow();
  expect(await readFile(path.join(f.root, 'supervisor.err.log'), 'utf8')).toContain('supervisor-fatal stage=decrypt-credential');
  await f.credential();
  await expect(f.run()).rejects.toThrow();
  const errors = await readFile(path.join(f.root, 'supervisor.err.log'), 'utf8');
  expect(errors).toContain('stage=decrypt-credential');
  expect(errors).toContain('stage=working-directory');
  expect(errors).not.toContain('runner-fixture-secret');
}, 70_000);

it.skipIf(process.platform !== 'win32')('stops a blocked engine when log rotation fails instead of waiting forever', async () => {
  const f = await fixture(); await f.credential();
  await writeFile(path.join(f.root, 'mode'), 'flood');
  // An exclusive reader makes deleting the previous generation fail on Windows.
  await powershell(`$locked=[IO.File]::Open(${ps(path.join(f.root, 'portal.log.previous'))}, 'Create', 'Write', 'None')
try { & ${ps(f.script)} } finally { $locked.Dispose() }`);
  expect(await readFile(path.join(f.root, 'supervisor.err.log'), 'utf8')).toContain('stage=wait-engine');
  expect(await readFile(path.join(f.root, '.portal-start-failure'), 'utf8')).toBe('crash-limit');
}, 40_000);

it.skipIf(process.platform !== 'win32')('retains exit codes and prior stderr, stops on conflict, and bounds rapid crash retries', async () => {
  const f = await fixture(); await f.credential();
  await writeFile(path.join(f.root, '.portal-ready.json'), 'previous launch');
  await writeFile(path.join(f.root, 'mode'), 'conflict');
  await writeFile(path.join(f.root, 'portal.err.log'), 'older-crash-evidence');
  await f.run();
  expect(await readFile(path.join(f.root, '.portal-start-failure'), 'utf8')).toBe('conflict');
  expect(await readFile(path.join(f.root, 'portal.err.log.previous'), 'utf8')).toBe('older-crash-evidence');
  expect(await readFile(path.join(f.root, 'supervisor.log'), 'utf8')).toMatch(/engine-exit pid=\d+ code=73 runtime_ms=\d+/);
  // A paused invocation must not launch another engine or overwrite its output.
  await f.run();
  expect((await readFile(path.join(f.root, 'supervisor.log'), 'utf8')).match(/engine-start/g)).toHaveLength(1);
  await rm(path.join(f.root, '.portal-start-failure'));
  await writeFile(path.join(f.root, 'mode'), 'crash');
  await f.run();
  expect(await readFile(path.join(f.root, '.portal-start-failure'), 'utf8')).toBe('crash-limit');
  const events = await readFile(path.join(f.root, 'supervisor.log'), 'utf8');
  expect(events.match(/code=17 /g)).toHaveLength(6);
  expect(events).toContain('recovery-stopped reason=crash-limit attempts=6');
  expect(events).toContain('code=73');
}, 70_000);
