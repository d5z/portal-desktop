import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { prepareSkydive } from '../../scripts/prepare-skydive.mjs';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));
vi.mock('node:fs', () => ({ existsSync: () => false }));
vi.mock('node:fs/promises', () => ({
  mkdir: vi.fn(), mkdtemp: async () => 'stage', readFile: async () => 'recipe',
  rename: vi.fn(), rm: vi.fn(), writeFile: vi.fn(),
}));
vi.mock('../../scripts/prepare-portal-runtime.mjs', () => ({
  download: async () => 'archive', extractPortalPython: vi.fn(), portalPython: { path: 'python' },
}));

const platform = process.platform;
const arch = process.arch;
const locked = Object.assign(new Error('bundle locked'), { code: 'EPERM' });
beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(process, 'platform', { value: 'win32' });
});
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform });
  Object.defineProperty(process, 'arch', { value: arch });
  vi.useRealTimers();
  vi.resetAllMocks();
});

it.each([
  ['x64', undefined, false],
  ['x64', false, false],
  ['x64', true, true],
  ['arm64', undefined, true],
  ['arm64', true, false],
] as const)('checks signed %s executable memory (%s) before running beingdive', async (target, memory, valid) => {
  Object.defineProperty(process, 'platform', { value: 'darwin' });
  Object.defineProperty(process, 'arch', { value: target });
  const plist = Buffer.from('signed entitlements');
  vi.mocked(execFileSync).mockImplementation((file, args) => {
    if (file === '/usr/bin/codesign' && args?.includes('--display')) return plist;
    if (file === '/usr/bin/plutil') return JSON.stringify({
      'com.apple.security.device.audio-input': true,
      'com.apple.security.cs.allow-unsigned-executable-memory': memory,
    });
    return Buffer.alloc(0);
  });
  const build = prepareSkydive(false);
  if (valid) await build;
  else await expect(build).rejects.toThrow('beingdive.app entitlements');
  const bundle = path.join('stage', 'dist', 'beingdive.app');
  expect(execFileSync).toHaveBeenCalledWith('/usr/bin/codesign',
    ['--display', '--entitlements', '-', '--xml', bundle]);
  expect(execFileSync).toHaveBeenCalledWith('/usr/bin/plutil', expect.anything(), expect.objectContaining({ input: plist }));
  if (valid) {
    expect(execFileSync).toHaveBeenCalledWith(path.join(bundle, 'Contents/MacOS/beingdive'),
      ['--smoke-test'], expect.objectContaining({ killSignal: 'SIGKILL' }));
  } else {
    expect(execFileSync).not.toHaveBeenCalledWith(expect.anything(), ['--smoke-test'], expect.anything());
    expect(writeFile).not.toHaveBeenCalled();
  }
});

it('moves the same verified Windows bundle when the lock clears, then stamps it', async () => {
  vi.mocked(rename).mockRejectedValueOnce(locked).mockRejectedValueOnce({ code: 'EBUSY' });
  const build = prepareSkydive(false);
  await vi.advanceTimersByTimeAsync(999);
  expect(rename).toHaveBeenCalledTimes(2);
  expect(writeFile).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await build;
  expect(vi.mocked(execFileSync).mock.calls.filter(([, args]) => args?.includes('--smoke-test'))).toHaveLength(1);
  expect(vi.mocked(rename).mock.calls).toEqual(Array(3).fill([
    path.join('stage', 'dist', 'beingdive'), path.resolve('resources', 'beingdive'),
  ]));
  expect(writeFile).toHaveBeenCalledExactlyOnceWith(path.resolve('output/skydive/built'), expect.any(String));
  expect(rm).toHaveBeenCalledTimes(2);
});

it('propagates a persistent Windows lock without marking the build complete', async () => {
  vi.mocked(rename).mockRejectedValue(locked);
  const build = expect(prepareSkydive(false)).rejects.toBe(locked);
  await vi.advanceTimersByTimeAsync(10_000);
  await build;
  expect(rename).toHaveBeenCalledTimes(21);
  expect(writeFile).not.toHaveBeenCalled();
});

it.each([['win32', 'ENOENT'], ['darwin', 'EPERM']])('fails immediately on %s %s', async (system, code) => {
  Object.defineProperty(process, 'platform', { value: system });
  const error = Object.assign(new Error(code), { code });
  vi.mocked(rename).mockRejectedValue(error);
  await expect(prepareSkydive(true)).rejects.toBe(error);
  expect(rename).toHaveBeenCalledTimes(1);
  expect(writeFile).not.toHaveBeenCalled();
});
