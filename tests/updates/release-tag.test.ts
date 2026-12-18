import { afterEach, expect, it, vi } from 'vitest';
import { version } from '../../package.json';
import { buildRelease, parseReleaseTag } from '../../scripts/release-tag.mjs';

afterEach(() => vi.unstubAllEnvs());

it.each([
  ['', 'stable'],
  ['-beta.1', 'beta'],
  ['-rc.12', 'rc'],
])('maps GitLab and GitHub tags to the same %s release', (suffix, channel) => {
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
