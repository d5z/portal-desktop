import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ensurePortalRuntime } from '../../desktop/main/portal/task-runtime';
import { publicErrorMessage } from '../../desktop/shared/errors';

vi.mock('node:fs/promises', () => ({
  access: vi.fn(), cp: vi.fn(), mkdir: vi.fn(), readFile: vi.fn(),
  rename: vi.fn(), lstat: vi.fn(), rm: vi.fn(), stat: vi.fn(),
}));
vi.mock('../../desktop/main/platform/file-operations', () => ({ removeFile: fs.rm, renameFile: fs.rename }));

const platform = process.platform;
const id = 'a'.repeat(64);
const binary = path.resolve('application/heart-portal');
const profile = path.resolve('profile');
const source = path.join(path.dirname(binary), 'portal-runtime');
const destination = path.join(profile, 'portal-runtimes', id);
const manifest = JSON.stringify({ schema: 1, id, python: { path: 'python' }, node: { path: 'node' } });
const denied = Object.assign(new Error('EPERM: operation not permitted, rename staging -> runtime'), { code: 'EPERM' });

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(process, 'platform', { value: 'win32' });
  vi.mocked(fs.readFile).mockImplementation(async file => {
    if (file === path.join(source, 'runtime.json')) return manifest;
    throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  });
  vi.mocked(fs.lstat).mockRejectedValue(Object.assign(new Error('absent'), { code: 'ENOENT' }));
  vi.mocked(fs.stat).mockResolvedValue({ isFile: () => true } as Awaited<ReturnType<typeof fs.stat>>);
  for (const operation of [fs.access, fs.cp, fs.mkdir, fs.rename, fs.rm]) vi.mocked(operation).mockResolvedValue(undefined);
});

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform });
  vi.useRealTimers();
  vi.resetAllMocks();
});

it('waits for temporary Windows locks without copying or deleting the candidate again', async () => {
  vi.mocked(fs.rename).mockRejectedValueOnce(denied).mockRejectedValueOnce(denied);
  const installs = Promise.all(Array.from({ length: 3 }, () => ensurePortalRuntime(binary, profile)));
  await vi.advanceTimersByTimeAsync(1499);
  expect(fs.rename).toHaveBeenCalledTimes(2);
  expect(fs.cp).toHaveBeenCalledTimes(1);
  expect(fs.rm).toHaveBeenCalledTimes(1);
  expect(fs.rm).toHaveBeenCalledWith(destination, { recursive: true, force: true });
  await vi.advanceTimersByTimeAsync(1);
  expect(await installs).toEqual(Array(3).fill(destination));
  expect(fs.rename).toHaveBeenCalledTimes(3);
  expect(new Set(vi.mocked(fs.rename).mock.calls.map(([from]) => from)).size).toBe(1);
  expect(fs.cp).toHaveBeenCalledTimes(1);
});

it('recovers beyond the former Windows deadline without restarting setup', async () => {
  const busy = Object.assign(new Error('busy'), { code: 'EBUSY' });
  vi.mocked(fs.rename).mockRejectedValue(busy);
  const install = ensurePortalRuntime(binary, profile);
  await vi.advanceTimersByTimeAsync(11_000);
  vi.mocked(fs.rename).mockResolvedValue(undefined);
  await vi.runAllTimersAsync();
  expect(await install).toBe(destination);
  expect(fs.cp).toHaveBeenCalledTimes(1);
  expect(fs.rm).toHaveBeenCalledTimes(1);
});

it('does not retry over a destination created during the wait', async () => {
  vi.mocked(fs.rename).mockRejectedValueOnce(denied);
  vi.mocked(fs.lstat).mockResolvedValueOnce({} as Awaited<ReturnType<typeof fs.lstat>>);
  const result = ensurePortalRuntime(binary, profile).catch(error => error);
  await vi.runAllTimersAsync();
  expect(await result).toBe(denied);
  expect(fs.lstat).toHaveBeenCalledWith(destination);
  expect(fs.rename).toHaveBeenCalledTimes(1);
  expect(vi.mocked(fs.rm).mock.calls.map(([file]) => file)).toEqual([
    destination, vi.mocked(fs.rename).mock.calls[0][0],
  ]);
});

it('stops after thirty seconds, preserves the original error and permits a fresh install', async () => {
  vi.mocked(fs.rename).mockRejectedValue(denied);
  const result = ensurePortalRuntime(binary, profile).catch(error => error);
  await vi.advanceTimersByTimeAsync(30_000);
  const failure = await result;
  expect(failure.cause).toBe(denied);
  expect(failure.message).toContain('已等待 30 秒');
  expect(failure.message).toContain(denied.message);
  expect(publicErrorMessage(failure)).toBe('Portal 运行时部署未完成，目录可能被占用，请稍后点击启动重试。');
  expect(fs.rename).toHaveBeenCalledTimes(18);
  expect(fs.cp).toHaveBeenCalledTimes(1);
  expect(fs.rm).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
  vi.mocked(fs.rename).mockResolvedValue(undefined);
  expect(await ensurePortalRuntime(binary, profile)).toBe(destination);
  expect(fs.cp).toHaveBeenCalledTimes(2);
});

it('retains the deployment failure when the locked temporary directory cannot be cleaned up', async () => {
  vi.mocked(fs.rename).mockRejectedValue(denied);
  vi.mocked(fs.rm).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('EPERM: cleanup'));
  const result = ensurePortalRuntime(binary, profile).catch(error => error);
  await vi.advanceTimersByTimeAsync(30_000);
  const failure = await result;
  expect(failure.message).toContain(denied.message);
  expect(failure.message).toContain('EPERM: cleanup');
  // Takeover stores the message as text and adds its own pause notice.
  expect(publicErrorMessage(failure.message + '\n已暂停自动切换和重试')).toBe('Portal 运行时部署未完成，目录可能被占用，请稍后点击启动重试。');
});

it.each([['win32', 'ENOENT'], ['win32', 'EACCES'], ['linux', 'EPERM']])(
  'does not retry unrelated errors (%s, %s)', async (system, code) => {
    Object.defineProperty(process, 'platform', { value: system });
    const failure = Object.assign(new Error(code), { code });
    vi.mocked(fs.rename).mockRejectedValue(failure);
    await expect(ensurePortalRuntime(binary, profile)).rejects.toBe(failure);
    expect(fs.rename).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  },
);

it.skipIf(platform !== 'win32')('recovers after a real Windows child-file handle is released', async () => {
  vi.useRealTimers();
  const actual = await vi.importActual<typeof fs>('node:fs/promises');
  for (const name of ['access', 'lstat', 'mkdir', 'readFile', 'rename', 'rm', 'stat'] as const) {
    vi.mocked(fs[name]).mockImplementation(actual[name] as never);
  }
  const root = await actual.mkdtemp(path.join(os.tmpdir(), 'portal-rename-native-'));
  let held: Awaited<ReturnType<typeof actual.open>> | undefined;
  let release: ReturnType<typeof setTimeout> | undefined;
  let releaseDone: Promise<void> | undefined;
  let observedLocks = 0;
  try {
    const runtime = path.join(root, 'app/portal-runtime');
    await actual.mkdir(runtime, { recursive: true });
    await actual.writeFile(path.join(runtime, 'runtime.json'), manifest);
    for (const file of ['node', 'python']) await actual.writeFile(path.join(runtime, file), 'fixture');
    vi.mocked(fs.cp).mockImplementation(async (from, to, options) => {
      await actual.cp(from, to, options);
      held = await actual.open(path.join(String(to), 'node'), 'r');
    });
    vi.mocked(fs.rename).mockImplementation(async (from, to) => {
      try { await actual.rename(from, to); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EPERM') {
          observedLocks++;
          if (!release) release = setTimeout(() => { releaseDone = held!.close(); }, 650);
        }
        throw error;
      }
    });
    const installed = await ensurePortalRuntime(path.join(root, 'app/heart-portal.exe'), path.join(root, 'profile'));
    expect(observedLocks).toBeGreaterThan(0);
    expect(fs.cp).toHaveBeenCalledTimes(1);
    expect(await actual.readFile(path.join(installed!, 'node'), 'utf8')).toBe('fixture');
    expect(await actual.readdir(path.dirname(installed!))).toEqual([id]);
  } finally {
    if (release) clearTimeout(release);
    if (releaseDone) await releaseDone;
    else await held?.close();
    await actual.rm(root, { recursive: true, force: true });
  }
}, 20_000);
