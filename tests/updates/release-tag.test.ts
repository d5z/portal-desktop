import { afterEach, expect, it, vi } from 'vitest';
import { version } from '../../package.json';
import { buildRelease, parseReleaseTag, useLocalMacSigning } from '../../scripts/release-tag.mjs';

afterEach(() => vi.unstubAllEnvs());

it('preserves the CN source tag and embeds only the numeric stable version', () => {
  const tag = 'cn-v' + version;
  vi.stubEnv('PORTAL_DESKTOP_GITHUB_MIGRATION', '0');
  vi.stubEnv('CI_COMMIT_TAG', tag);
  expect(buildRelease()).toEqual({ tag, base: version, version, channel: 'stable' });
  vi.stubEnv('CI_COMMIT_TAG', undefined);
  vi.stubEnv('PORTAL_DESKTOP_RELEASE_TAG', tag);
  vi.stubEnv('PORTAL_DESKTOP_MAC_LOCAL_TEST', '1');
  expect(useLocalMacSigning()).toBe(true);
  expect(buildRelease()).toEqual({ tag, base: version, version, channel: 'stable' });
  vi.stubEnv('PORTAL_DESKTOP_GITHUB_MIGRATION', '1');
  expect(() => buildRelease()).toThrow('migration requires');
});

it.each(['cn-v0.1.21', 'cn-v0.1.22-rc.4', 'cn-v1.2.3-beta.1', 'cn-v01.2.3', 'cn-0.1.22'])(
  'rejects unsupported CN tag %s', tag => expect(() => parseReleaseTag(tag)).toThrow(),
);

it.each([
  ['', 'stable'],
  ['-beta.1', 'beta'],
  ['-rc.12', 'rc'],
])('maps both tag inputs to the same release for suffix "%s"', (suffix, channel) => {
  const tag = 'v' + version + suffix;
  const expected = { tag, base: version, version: version + suffix, channel };
  vi.stubEnv('CI_COMMIT_TAG', tag);
  expect(buildRelease()).toEqual(expected);
  vi.stubEnv('CI_COMMIT_TAG', undefined);
  vi.stubEnv('PORTAL_DESKTOP_RELEASE_TAG', tag);
  expect(buildRelease()).toEqual(expected);
});

it.each([
  '1.2.3', 'v1.2.3-test', 'v1.2.3-alpha.1', 'v1.2.3-dev.1', 'v1.2.3-beta',
  'v1.2.3-rc.01', 'v01.2.3', 'v1.02.3', 'v1.2.03', 'v1.2.3+build', 'v1.2.3-rc.1+build',
])('rejects unsupported tag %s', tag => {
  expect(() => parseReleaseTag(tag)).toThrow('Expected vX.Y.Z');
});

it('rejects a tag from another package version', () => {
  expect(() => parseReleaseTag('v1.2.3-rc.1', '1.2.4')).toThrow('Expected base version 1.2.4');
});

it.each(['v0.1.22-beta.1', 'v0.1.22-rc.1', 'v0.1.23', 'v1.0.0'])('permits ad-hoc signing for artifact build %s', tag => {
  vi.stubEnv('GITHUB_REF', 'refs/tags/' + tag);
  vi.stubEnv('PORTAL_DESKTOP_RELEASE_TAG', tag);
  vi.stubEnv('PORTAL_DESKTOP_MAC_LOCAL_TEST', '1');
  expect(useLocalMacSigning()).toBe(true);
});

it.each(['refs/tags/v0.1.22', 'refs/heads/main'])('requires a release signature for the final GitHub build from %s', ref => {
  vi.stubEnv('GITHUB_REF', ref);
  vi.stubEnv('PORTAL_DESKTOP_RELEASE_TAG', 'v0.1.22');
  vi.stubEnv('PORTAL_DESKTOP_MAC_LOCAL_TEST', '1');
  expect(() => useLocalMacSigning()).toThrow('Ad-hoc signing');
  vi.stubEnv('PORTAL_DESKTOP_MAC_LOCAL_TEST', '0');
  expect(useLocalMacSigning()).toBe(false);
});

it('maps v0.1.22 to RC 4 only for the GitHub migration', async () => {
  vi.stubEnv('CI_COMMIT_TAG', undefined);
  vi.stubEnv('PORTAL_DESKTOP_RELEASE_TAG', 'v0.1.22');
  vi.stubEnv('PORTAL_DESKTOP_GITHUB_MIGRATION', '1');
  vi.doMock('../../package.json', () => ({ default: { version: '0.1.22' } }));
  vi.resetModules();
  try {
    const { buildRelease } = await import('../../scripts/release-tag.mjs');
    const { desktopDefines } = await import('../../scripts/home-environment.mjs');
    expect(JSON.parse(desktopDefines(false).PORTAL_DESKTOP_ENVIRONMENT)).toBe('pre');
    expect(buildRelease()).toEqual({ tag: 'v0.1.22-rc.4', base: '0.1.22', version: '0.1.22-rc.4', channel: 'rc' });
    vi.stubEnv('PORTAL_DESKTOP_RELEASE_TAG', 'v0.1.22-beta.1');
    expect(() => buildRelease()).toThrow('migration requires v0.1.22');
    vi.stubEnv('CI_COMMIT_TAG', 'v0.1.22');
    expect(() => buildRelease()).toThrow('cannot override a CI commit tag');
    vi.stubEnv('PORTAL_DESKTOP_GITHUB_MIGRATION', undefined);
    expect(buildRelease().channel).toBe('stable');
  } finally {
    vi.doUnmock('../../package.json');
    vi.resetModules();
  }
});
