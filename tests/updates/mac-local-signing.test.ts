import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { localMacIdentity } from '../../scripts/mac-signing';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));
vi.mock('node:fs', async (original) => ({
  ...await original<typeof import('node:fs')>(),
  existsSync: () => true,
}));

beforeEach(() => {
  for (const key of ['CI', 'CI_COMMIT_TAG', 'PORTAL_DESKTOP_RELEASE_TAG']) vi.stubEnv(key, undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it('uses only a full fingerprint explicitly selected in this checkout', () => {
  const git = vi.mocked(execFileSync);
  git.mockReturnValueOnce('-\n').mockReturnValueOnce('ab'.repeat(20) + '\n').mockReturnValueOnce('Apple Development');
  expect(localMacIdentity()).toBe('-');
  expect(git).toHaveBeenCalledWith('git', ['config', '--local', '--default=-', '--get', 'portal.macDevelopmentIdentity'], expect.anything());
  expect(localMacIdentity()).toBe('AB'.repeat(20));
  expect(() => localMacIdentity()).toThrow('fingerprint');
});

it.each(['CI', 'CI_COMMIT_TAG', 'PORTAL_DESKTOP_RELEASE_TAG'])('never reads a personal identity when %s is set', key => {
  vi.stubEnv(key, '1');
  expect(localMacIdentity()).toBe('-');
  expect(execFileSync).not.toHaveBeenCalled();
});
