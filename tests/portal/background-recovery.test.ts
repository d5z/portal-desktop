import { afterEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { unixRunner, windowsRunner } from '../../desktop/main/portal/runner';
const execute = promisify(execFile);
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

it.skipIf(process.platform !== 'darwin')('removes host interpreter settings on every service launch', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-environment-')); roots.push(root);
  const binary = path.join(root, 'heart-portal');
  const settings = { endpoint: '', being: '', hasToken: true, portalName: 'fixture', portalBinary: binary,
    workspace: root, portalEnvironmentPath: root, autoStart: false, backgroundEnabled: true, allowExec: true, kitsEnabled: false };
  const environment = { HEART_PORTAL_RUNTIME_DIR: root };
  const config = path.join(root, 'portal.toml');
  await writeFile(path.join(root, 'connection.url'), 'http://127.0.0.1:1/fixture/?token=fixture');
  await writeFile(binary, '#!/bin/sh\n[ -n "$PORTAL_CONNECT_LINK" ] || exit 1\nprintf "%s/%s/%s %s" "$PYTHONHOME" "$NODE_OPTIONS" "$PYTHONNOUSERSITE" "$PATH"\n', { mode: 0o700 });
  const file = path.join(root, 'run.sh');
  await writeFile(file, unixRunner(root, config, settings, path.join(root, 'active-heart-portal'), environment));
  await execute('/bin/sh', [file], { env: { ...process.env, PYTHONHOME: '/missing', NODE_OPTIONS: '--require=/missing' } });
  expect(await readFile(path.join(root, 'portal.log'), 'utf8')).toBe(`//1 ${root}/python/bin:${root}/node/bin:${root}`);
  const windows = windowsRunner(root, config, settings, { HEART_PORTAL_RUNTIME_DIR: 'C:\\runtime' });
  expect(windows).toContain("$env:PATH = 'C:\\runtime\\python;C:\\runtime\\node\\bin;");
  expect(windows).toContain('$env:PYTHONHOME=$null');
  expect(windows).toContain('$env:NODE_OPTIONS=$null');
});

async function fixture(error: string) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-recovery-')); roots.push(root);
  await writeFile(path.join(root, 'connection.url'), 'http://127.0.0.1:1/fixture/?token=fixture');
  await writeFile(path.join(root, 'heart-portal'), `#!/bin/sh\nprintf x >> attempts\nprintf '%s' '${error}' >&2\nexit 1\n`, { mode: 0o700 });
  await writeFile(path.join(root, 'run.sh'), unixRunner(root, path.join(root, 'portal.toml'), {
    endpoint: '', being: '', hasToken: true, portalName: 'fixture', portalBinary: path.join(root, 'heart-portal'),
    workspace: root, autoStart: false, backgroundEnabled: true, allowExec: false, kitsEnabled: false,
  }, path.join(root, 'active-heart-portal')));
  const run = async () => execute('/bin/sh', [path.join(root, 'run.sh')]).then(() => 0, error => error.code);
  return { root, run };
}

it.skipIf(process.platform !== 'darwin')('halts after one conflicting engine attempt even if the system keeps invoking the runner', async () => {
  const f = await fixture('another Portal instance is already running for this relay/Being');
  expect(await f.run()).toBe(1);
  for (let i = 0; i < 8; i++) expect(await f.run()).toBe(0);
  expect(await readFile(path.join(f.root, 'attempts'), 'utf8')).toBe('x');
  expect(await readFile(path.join(f.root, '.portal-start-failure'), 'utf8')).toBe('conflict');
});

// Nine shell launches can exceed Vitest's five-second default on shared Intel runners.
it.skipIf(process.platform !== 'darwin')('allows five rapid crash retries then stops and preserves the last error', { timeout: 15_000 }, async () => {
  const f = await fixture('configuration failed');
  for (let i = 0; i < 6; i++) expect(await f.run()).toBe(1);
  for (let i = 0; i < 3; i++) expect(await f.run()).toBe(0);
  expect(await readFile(path.join(f.root, 'attempts'), 'utf8')).toBe('xxxxxx');
  expect(await readFile(path.join(f.root, '.portal-start-failure'), 'utf8')).toBe('crash-limit');
  expect(await readFile(path.join(f.root, 'portal.err.log'), 'utf8')).toBe('configuration failed');
});

it.skipIf(process.platform !== 'darwin')('resets the retry budget after a stable run', async () => {
  const f = await fixture('temporary failure');
  await writeFile(path.join(f.root, '.portal-start-attempt'), `${Math.floor(Date.now() / 1000) - 61} 6`);
  expect(await f.run()).toBe(1);
  expect(await readFile(path.join(f.root, 'attempts'), 'utf8')).toBe('x');
  expect((await readFile(path.join(f.root, '.portal-start-attempt'), 'utf8')).trim().split(' ')[1]).toBe('1');
});

// Five real shell launches share the machine with other native fixtures in CI.
it.skipIf(process.platform !== 'darwin')('executes updates, restarts and rollback from one physical path', { timeout: 15_000 }, async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "portal-stable 中文 ' ")); roots.push(directory);
  const binary = path.join(directory, 'heart-portal');
  const settings = { endpoint: '', being: '', hasToken: true, portalName: 'fixture', portalBinary: binary,
    workspace: directory, autoStart: false, backgroundEnabled: true, allowExec: false, kitsEnabled: false };
  const stages = [];
  for (const version of ['old', 'new', 'bad']) {
    const root = path.join(directory, version); await mkdir(root);
    await writeFile(path.join(root, 'connection.url'), 'http://127.0.0.1:1/fixture/?token=fixture');
    await writeFile(path.join(root, 'heart-portal'), `#!/bin/sh\nprintf '%s\\n' "$0" '${version}'\nexit ${version === 'bad' ? 1 : 0}\n`, { mode: 0o700 });
    await writeFile(path.join(root, 'run.sh'), unixRunner(root, path.join(root, 'portal.toml'), settings, binary));
    stages.push(root);
  }
  for (const [step, index] of [0, 1, 1, 2, 1].entries()) {
    const root = stages[index];
    const before = await stat(binary).catch(() => undefined);
    const result = await execute('/bin/sh', [path.join(root, 'run.sh')]).then(() => 0, error => error.code);
    expect(result).toBe(index === 2 ? 1 : 0);
    expect(await readFile(path.join(root, 'portal.log'), 'utf8')).toBe(`${binary}\n${path.basename(root)}\n`);
    expect(await readFile(binary)).toEqual(await readFile(path.join(root, 'heart-portal')));
    // Equal bytes do not replace the executable on an ordinary restart.
    if (step === 2) expect((await stat(binary)).ino).toBe(before!.ino);
  }
});
