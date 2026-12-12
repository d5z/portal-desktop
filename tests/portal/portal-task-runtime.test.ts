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

it('reuses concurrent installs and repairs a damaged interpreter from the app copy', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-task-runtime-repair-'));
  try {
    const binary = path.join(root, 'app', 'heart-portal');
    const source = path.join(path.dirname(binary), 'portal-runtime');
    const profile = path.join(root, 'profile');
    const id = 'b'.repeat(64);
    const python = 'python/python3';
    const node = 'node/node';
    for (const executable of [python, node]) {
      const target = path.join(source, executable);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, 'bundled interpreter', { mode: 0o755 });
    }
    const pi = 'pi/cli.js';
    await mkdir(path.join(source, 'pi'));
    await writeFile(path.join(source, pi), 'bundled Pi', { mode: 0o644 });
    await writeFile(path.join(source, 'runtime.json'), JSON.stringify({ schema: 1, id, python: { path: python }, node: { path: node }, pi: { path: pi } }));
    const shared = path.join(profile, 'portal-runtimes', id);
    const installs = () => Promise.all(Array.from({ length: 6 }, () => ensurePortalRuntime(binary, profile)));
    expect(await installs()).toEqual(Array(6).fill(shared));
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
