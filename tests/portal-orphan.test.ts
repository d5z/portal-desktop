import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, readdir, readFile, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { OrphanPortalRecovery } from '../desktop/main/portal/orphan';
import { parseConnection } from '../desktop/main/chat/connection';
import { command } from '../desktop/main/portal/background';
import macLaunch from '../desktop/main/portal/mac-launch.py?raw';
import { PortalSupervisor } from '../desktop/main/portal/supervisor';
import { clearInheritedPortalEnv, isolatedPortalEnv } from './support/portal-env.mjs';

// The replacement PortalSupervisor builds its engine's environment from process.env.
clearInheritedPortalEnv();

const connection = parseConnection('http://127.0.0.1:1/orphan-fixture/?token=local-test');
const roots: string[] = [];
// That environment includes the user's home, where the engine keeps its locks
// and subagent ledgers. Each replacement engine is given a home of its own.
const ownHome = () => { const home = isolatedPortalEnv().HOME!; roots.push(home); return { HOME: home }; };
const parents: ChildProcess[] = [];
const children: number[] = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const parent of parents.splice(0)) if (parent.exitCode === null && parent.signalCode === null) parent.kill('SIGKILL');
  for (const pid of children.splice(0)) { try { process.kill(pid, 'SIGKILL'); } catch { /* Already recovered. */ } }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it('does not inspect native processes on unsupported platforms', async () => {
  const run = vi.fn();
  expect(await new OrphanPortalRecovery('/profile', run, 'linux').conflicts(connection)).toEqual([]);
  expect(run).not.toHaveBeenCalled();
});

async function launchDetached(root: string) {
  const binary = path.resolve('resources/heart-portal');
  const config = path.join(root, 'portal.toml');
  await writeFile(config, `name = "orphan-fixture"\nworkspace = ${JSON.stringify(root)}\nkits_enabled = false\n[tools]\nexec = false\n`);
  // The engine publishes its ready, subagent, work and connection files beside
  // HEART_PORTAL_READY_FILE. Name this profile; never inherit another Portal's.
  const env = isolatedPortalEnv({ HEART_PORTAL_CLIENT_MANAGED: '1', HEART_PORTAL_SUPERVISED: '1',
    HEART_PORTAL_CLIENT_FILE: path.join(root, '.portal-client.json'),
    HEART_PORTAL_STATUS_FILE: path.join(root, '.portal-connection-status.json'),
    HEART_PORTAL_STATUS_NONCE: 'native-orphan-test',
    HEART_PORTAL_READY_FILE: path.join(root, '.portal-ready.json'),
    HEART_PORTAL_READY_NONCE: 'native-orphan-test', PORTAL_CONNECT_LINK: connection.link });
  roots.push(env.HOME!);
  // A real parent is killed abruptly, matching Electron crashing without its
  // before-quit hook. The child is intentionally detached, as in production.
  const parent = spawn(process.execPath, ['-e', `
    const { spawn } = require('node:child_process');
    const child = spawn(process.argv[1], ['--config', process.argv[2]], { detached: true, stdio: 'ignore' });
    console.log(child.pid);
    setInterval(() => {}, 1000);
  `, binary, config], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  parents.push(parent);
  const [output] = await once(parent.stdout!, 'data');
  const pid = Number(String(output).trim()); children.push(pid);
  return { binary, parent, pid };
}

it.skipIf(process.platform !== 'darwin')('recovers a real detached child after its owner crashes, with profile, Being and process identity checks', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'portal-orphan-'))); roots.push(root);
  const { binary, parent, pid } = await launchDetached(root);
  expect(pid).toBeGreaterThan(1);
  const recovery = new OrphanPortalRecovery(root);
  expect(await recovery.conflicts(connection)).toEqual([]); // Its owner is still alive.
  const exited = once(parent, 'exit'); parent.kill('SIGKILL'); await exited;
  const inspected = JSON.parse(await command('/usr/bin/python3', ['-c', macLaunch, String(pid), binary, root, 'inspect']));
  expect(inspected.environment.PORTAL_CONNECT_LINK).toBe(connection.link);
  expect(inspected.proof).toMatch(/^[a-f0-9]{64}$/);
  const listed = await command('/bin/ps', ['-axo', 'pid=,uid=,comm=']);
  expect(listed.split('\n').find(line => Number(line.trim().split(/\s+/)[0]) === pid)).toContain(binary);
  // The native inspection above already confirms reparenting. Await the full
  // process scan instead of racing it against waitFor's one-second default.
  const targets = await recovery.conflicts(connection);
  expect(targets).toHaveLength(1);
  expect(targets[0]).toMatchObject({ pid, root, orphan: { binary } });
  expect(await new OrphanPortalRecovery(path.join(root, 'other-profile')).conflicts(connection)).toEqual([]);
  expect(await recovery.conflicts(parseConnection('http://127.0.0.1:1/another/?token=local-test'))).toEqual([]);
  // A rotated token for the same Being is still eligible for recovery.
  expect(await recovery.conflicts(parseConnection('http://127.0.0.1:1/orphan-fixture/?token=rotated'))).toHaveLength(1);
  await expect(recovery.stop({ ...targets[0], orphan: { ...targets[0].orphan!, proof: '0'.repeat(64) } })).rejects.toThrow('identity changed');
  expect(() => process.kill(pid, 0)).not.toThrow();
  await recovery.stop(targets[0]);
  children.splice(children.indexOf(pid), 1);
  expect(await recovery.conflicts(connection)).toEqual([]);
  expect(() => process.kill(pid, 0)).toThrow();
  const replacement = new PortalSupervisor(root);
  try {
    await replacement.start({ endpoint: '', being: '', hasToken: true, portalName: 'recovered', portalBinary: binary,
      workspace: root, autoStart: false, allowExec: false, kitsEnabled: false }, connection, ownHome());
    await replacement.waitReady();
    expect(replacement.state).toMatchObject({ managed: true, portalName: 'recovered', conflict: false });
    expect(replacement.state.pid).not.toBe(pid);
  } finally { await replacement.stop(); }
}, 60_000);

it('builds a fixture environment without the inherited Portal identity', () => {
  const shell = { PATH: '/usr/bin', HEART_PORTAL_READY_FILE: '/live/.portal-ready.json', HEART_PORTAL_READY_NONCE: 'live',
    HEART_PORTAL_STATUS_FILE: '/live/.portal-connection-status.json', HEART_PORTAL_EXTERNAL_TOOL: '1',
    heart_portal_runtime_dir: 'C:\\live\\runtime', PORTAL_CONNECT_LINK: 'https://live.example/being/?token=live' };
  const fixture = isolatedPortalEnv({ HEART_PORTAL_SUPERVISED: '1' }, shell);
  roots.push(fixture.HOME!);
  expect(fixture).toEqual({ PATH: '/usr/bin', HEART_PORTAL_SUPERVISED: '1', HOME: fixture.HOME,
    ...(process.platform === 'win32' ? { USERPROFILE: fixture.HOME } : {}) });
  expect(shell.HEART_PORTAL_READY_FILE).toBe('/live/.portal-ready.json');
  clearInheritedPortalEnv(shell);
  expect(shell).toEqual({ PATH: '/usr/bin' });
});

it('gives a fixture Portal a new temporary home unless the fixture names one', async () => {
  const names = process.platform === 'win32' ? ['HOME', 'USERPROFILE'] as const : ['HOME'] as const;
  const first = isolatedPortalEnv(), second = isolatedPortalEnv({ HEART_PORTAL_SUPERVISED: '1' });
  roots.push(first.HOME!, second.HOME!);
  for (const name of names) {
    expect(first[name]).not.toBe(os.homedir());
    expect(path.dirname(first[name]!)).toBe(os.tmpdir());
    expect(first[name]).toBe(first.HOME);
    expect((await stat(first[name]!)).isDirectory()).toBe(true);
  }
  expect(second.HOME).not.toBe(first.HOME);
  // The user's own home is never inherited, whatever the shell says.
  const third = isolatedPortalEnv({}, { HOME: os.homedir(), USERPROFILE: os.homedir() });
  roots.push(third.HOME!);
  for (const name of names) expect(third[name]).not.toBe(os.homedir());
  const named = Object.fromEntries(names.map(name => [name, '/fixture/home']));
  expect(isolatedPortalEnv(named, { HOME: os.homedir() })).toEqual(named);
});

it.skipIf(process.platform !== 'darwin')('keeps a live Portal profile inherited from the shell untouched', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'portal-orphan-'))); roots.push(root);
  const live = await realpath(await mkdtemp(path.join(os.tmpdir(), 'portal-live-profile-'))); roots.push(live);
  // What a Being's portal_exec hands to its commands: the launch files of the
  // Portal running them. An engine that inherits these rewrites all four.
  const written = new Date('2020-01-01T00:00:00Z');
  for (const name of ['.portal-ready.json', '.portal-subagent-status.json', '.portal-work.json', '.portal-connection-status.json']) {
    await writeFile(path.join(live, name), JSON.stringify({ pid: 1, nonce: 'live-portal', file: name }));
    await utimes(path.join(live, name), written, written);
  }
  const profile = async () => Promise.all((await readdir(live)).sort().map(async name => ({ name,
    content: await readFile(path.join(live, name), 'utf8'), mtimeMs: (await stat(path.join(live, name))).mtimeMs })));
  const before = await profile();
  vi.stubEnv('HEART_PORTAL_READY_FILE', path.join(live, '.portal-ready.json'));
  vi.stubEnv('HEART_PORTAL_READY_NONCE', 'live-portal');
  vi.stubEnv('HEART_PORTAL_STATUS_FILE', path.join(live, '.portal-connection-status.json'));
  vi.stubEnv('HEART_PORTAL_STATUS_NONCE', 'live-portal');
  vi.stubEnv('HEART_PORTAL_CLIENT_FILE', path.join(live, '.portal-client.json'));
  const { binary, pid } = await launchDetached(root);
  // The fixture's own publication is the write that used to land in the live profile.
  await vi.waitFor(async () => {
    expect(await profile()).toEqual(before);
    for (const name of ['.portal-ready.json', '.portal-subagent-status.json']) {
      expect(JSON.parse(await readFile(path.join(root, name), 'utf8'))).toMatchObject({ pid, nonce: 'native-orphan-test' });
    }
  }, { timeout: 15_000, interval: 100 });
  process.kill(pid, 'SIGTERM');
  await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 15_000, interval: 100 });
  children.splice(children.indexOf(pid), 1);
  // The supervisor names its own profile even while process.env names another.
  const replacement = new PortalSupervisor(root);
  try {
    await replacement.start({ endpoint: '', being: '', hasToken: true, portalName: 'isolated', portalBinary: binary,
      workspace: root, autoStart: false, allowExec: false, kitsEnabled: false }, connection, ownHome());
    await replacement.waitReady();
  } finally { await replacement.stop(); }
  expect(await profile()).toEqual(before);
}, 60_000);

it.skipIf(process.platform !== 'darwin')('forces a verified orphan to exit when it ignores graceful termination', async () => {
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'portal-stuck-orphan-'))); roots.push(root);
  const binary = await realpath(process.execPath);
  const env = isolatedPortalEnv({
    HEART_PORTAL_CLIENT_MANAGED: '1', HEART_PORTAL_SUPERVISED: '1', HEART_PORTAL_STATUS_NONCE: 'stuck-orphan-test',
    HEART_PORTAL_CLIENT_FILE: path.join(root, '.portal-client.json'),
    HEART_PORTAL_STATUS_FILE: path.join(root, '.portal-connection-status.json'), PORTAL_CONNECT_LINK: connection.link });
  roots.push(env.HOME!);
  const parent = spawn(process.execPath, ['-e', `
    const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});console.log('ready');setInterval(()=>{},1000)"],
      { detached: true, stdio: ['ignore','pipe','ignore'] });
    child.stdout.once('data',()=>console.log(child.pid));
    setInterval(()=>{},1000);
  `], { stdio: ['ignore', 'pipe', 'pipe'], env });
  parents.push(parent);
  const [output] = await once(parent.stdout!, 'data');
  const pid = Number(String(output).trim()); children.push(pid);
  const exited = once(parent, 'exit'); parent.kill('SIGKILL'); await exited;
  const inspected = JSON.parse(await command('/usr/bin/python3', ['-c', macLaunch, String(pid), binary, root, 'inspect']));
  const target = { id: inspected.proof, root, label: 'fixture', pid, orphan: { binary, proof: inspected.proof } };
  await new OrphanPortalRecovery(root).stop(target);
  expect(() => process.kill(pid, 0)).toThrow();
  children.splice(children.indexOf(pid), 1);
}, 25_000);
