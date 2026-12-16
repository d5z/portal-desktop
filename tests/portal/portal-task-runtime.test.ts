import { expect, it } from 'vitest';
import { chmod, mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { ensurePortalRuntime, portalRuntimeId } from '../../desktop/main/portal/task-runtime';

it('installs one shared runtime and preserves it after the application source is removed', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-task-runtime-'));
  const source = path.join(root, 'application'), service = path.join(root, 'service');
  try {
    await mkdir(path.join(source, 'portal-runtime/python/bin'), { recursive: true });
    await writeFile(path.join(source, 'portal-runtime/runtime.json'), JSON.stringify({ schema: 1, id: 'a'.repeat(64), python: { version: '3', path: 'python/bin/python3' }, node: { version: '24', path: 'node/bin/node' } }));
    const interpreter = path.join(source, 'portal-runtime/python/bin/python3');
    await writeFile(interpreter, '#!/bin/sh\nexit 0\n'); await chmod(interpreter, 0o755);
    await mkdir(path.join(source, 'portal-runtime/node/bin'), { recursive: true });
    await writeFile(path.join(source, 'portal-runtime/node/bin/node'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    if (process.platform !== 'win32') await symlink('python3', path.join(source, 'portal-runtime/python/bin/python'));
    const shared = await ensurePortalRuntime(path.join(source, 'heart-portal'), service, await portalRuntimeId(path.join(source, 'heart-portal')));
    expect(shared).toBe(path.join(service, 'portal-runtimes', 'a'.repeat(64)));
    await rm(source, { recursive: true });
    expect(await readFile(path.join(shared!, 'runtime.json'), 'utf8')).toContain('a'.repeat(64));
    expect(await readFile(path.join(shared!, 'python/bin/python3'), 'utf8')).toContain('exit 0');
    if (process.platform !== 'win32') expect(await readFile(path.join(shared!, 'python/bin/python'), 'utf8')).toContain('exit 0');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps a pre-pnpm Pi runtime usable and repairs missing aliases or distributions in a current install', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-task-runtime-upgrade-'));
  try {
    const binary = path.join(root, 'application/heart-portal');
    const source = path.join(path.dirname(binary), 'portal-runtime');
    const profile = path.join(root, 'profile');
    const windows = process.platform === 'win32';
    const legacy = {
      schema: 1, id: 'c'.repeat(64), interpreterId: 'd'.repeat(64), platform: process.platform, arch: process.arch,
      pi: { version: '0.65.2', path: 'pi/node_modules/@mariozechner/pi-coding-agent/dist/cli.js' },
      python: { version: '3.12.14', path: windows ? 'python/python.exe' : 'python/bin/python3' },
      node: { version: '24.21.0', path: windows ? 'node/bin/node.exe' : 'node/bin/node' },
    };
    const alias = windows ? 'python/python3.exe' : 'python/bin/python';
    const createFile = async (name: string) => {
      const file = path.join(source, name);
      await mkdir(path.dirname(file), {recursive: true});
      await writeFile(file, 'bundled', {mode: 0o755});
    };
    for (const file of [legacy.node.path, legacy.pi.path, legacy.python.path, alias]) await createFile(file);
    const manifest = path.join(source, 'runtime.json');
    await writeFile(manifest, JSON.stringify(legacy));
    const old = await ensurePortalRuntime(binary, profile);
    expect(old).toBe(path.join(profile, 'portal-runtimes', legacy.id));
    const current = { ...legacy, id: 'e'.repeat(64), pnpm: { version: '11.28.5', path: 'pnpm/bin/pnpm.mjs' },
      pythonPackages: { 'python-docx': '1.2.0' } };
    const packages = windows ? 'python/Lib/site-packages' : 'python/lib/python3.12/site-packages';
    const distribution = packages + '/python_docx-1.2.0.dist-info';
    await createFile(distribution + '/METADATA');
    await createFile(current.pnpm.path);
    await createFile(windows ? 'node/bin/pnpm.cmd' : 'node/bin/pnpm');
    await writeFile(manifest, JSON.stringify(current));
    const installed = (await ensurePortalRuntime(binary, profile))!;
    for (const file of [alias, distribution]) {
      await rm(path.join(installed, file), { recursive: true });
      await ensurePortalRuntime(binary, profile);
      expect(await readFile(path.join(installed, alias), 'utf8')).toBe('bundled');
      expect(await readFile(path.join(installed, distribution, 'METADATA'), 'utf8')).toBe('bundled');
    }
    expect(await readFile(path.join(old!, legacy.pi.path), 'utf8')).toBe('bundled');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('reuses concurrent installs and repairs a damaged interpreter from the app copy', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-task-runtime-repair-'));
  try {
    const binary = path.join(root, 'app', 'heart-portal');
    const source = path.join(path.dirname(binary), 'portal-runtime');
    const profile = path.join(root, 'profile');
    const id = 'b'.repeat(64);
    const python = 'python/python3';
    const node = 'node/node';
    const launcher = process.platform === 'win32' ? 'node/bin/pnpm.cmd' : 'node/bin/pnpm';
    const pnpm = 'pnpm/bin/pnpm.mjs';
    const preload = 'node/bin/pnpm-paths.cjs';
    for (const executable of [python, node, launcher, pnpm, preload]) {
      const target = path.join(source, executable);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, 'bundled interpreter', { mode: 0o755 });
    }
    const pi = 'pi/cli.js';
    await mkdir(path.join(source, 'pi'));
    await writeFile(path.join(source, pi), 'bundled Pi', { mode: 0o644 });
    await writeFile(path.join(source, 'runtime.json'), JSON.stringify({ schema: 1, id, python: { path: python }, node: { path: node }, pi: { path: pi }, pnpm: { path: pnpm, preload } }));
    const shared = path.join(profile, 'portal-runtimes', id);
    const installs = () => Promise.all(Array.from({ length: 6 }, () => ensurePortalRuntime(binary, profile)));
    expect(await installs()).toEqual(Array(6).fill(shared));
    for (const file of [launcher, pnpm, preload]) {
      await rm(path.join(shared, file));
      expect(await installs()).toEqual(Array(6).fill(shared));
      expect(await readFile(path.join(shared, file), 'utf8')).toBe('bundled interpreter');
    }
    await rm(path.join(shared, pi));
    expect(await ensurePortalRuntime(binary, profile)).toBe(shared);
    expect(await readFile(path.join(shared, pi), 'utf8')).toBe('bundled Pi');
    const sharedPython = path.join(shared, python);
    if (process.platform === 'win32') {
      await rm(sharedPython);
      await mkdir(sharedPython);
    } else {
      await chmod(sharedPython, 0o644);
    }
    expect(await installs()).toEqual(Array(6).fill(shared));
    expect(await readFile(sharedPython, 'utf8')).toBe('bundled interpreter');
    expect(await readdir(path.dirname(shared))).toEqual([id]);
    await rm(sharedPython);
    await rm(path.join(source, python));
    await expect(ensurePortalRuntime(binary, profile)).rejects.toThrow('Python/Node 运行时损坏');
    await writeFile(path.join(source, python), 'repaired', { mode: 0o755 });
    expect(await ensurePortalRuntime(binary, profile)).toBe(shared);
    expect(await readFile(sharedPython, 'utf8')).toBe('repaired');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('allows standalone engines without a runtime and reports malformed sidecar metadata', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-task-runtime-'));
  const binary = path.join(root, 'heart-portal');
  try {
    expect(await portalRuntimeId(binary)).toBeUndefined();
    await mkdir(path.join(root, 'portal-runtime'));
    await writeFile(path.join(root, 'portal-runtime/runtime.json'), '{"schema":1,"id":"invalid"}');
    await expect(portalRuntimeId(binary)).rejects.toThrow('清单无效');
  } finally { await rm(root, { recursive: true, force: true }); }
});
