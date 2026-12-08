import { afterEach, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';

const execute = promisify(execFile);
const script = path.resolve('scripts/ci/release-tags.mjs');
const adapter = path.resolve('scripts/ci/private-release-step.mjs');
const buildScript = path.resolve('scripts/ci/build-release.mjs');
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-release-tags-'));
  roots.push(root);
  const source = path.join(root, 'source');
  await mkdir(source);
  const github = path.join(root, 'github.git');
  const gitlab = path.join(root, 'gitlab.git');
  const git = async (...args: string[]) => (await execute('git', args, { cwd: source })).stdout.trim();
  await git('init', '-b', 'main');
  await git('config', 'user.name', 'Release test');
  await git('config', 'user.email', 'release@example.invalid');
  await git('config', 'commit.gpgsign', 'false');
  await git('config', 'tag.gpgsign', 'false');
  const version = async (value: string) => {
    await writeFile(path.join(source, 'package.json'), JSON.stringify({ version: value }));
    await writeFile(path.join(source, 'package-lock.json'), JSON.stringify({ version: value, packages: { '': { version: value } } }));
    await git('add', '.');
    await git('commit', '-m', `Version ${value}`);
    return git('rev-parse', 'HEAD');
  };
  const sha = await version('1.0.0');
  for (const remote of [github, gitlab]) {
    await git('init', '--bare', remote);
    await git('push', remote, 'main');
  }
  const sync = (extra: NodeJS.ProcessEnv = {}) => execute(process.execPath, [script], { cwd: source, env: {
    ...process.env, GITLAB_CI: 'false', CI_COMMIT_TAG: '', CI_COMMIT_SHA: '', RELEASE_GITHUB_URL: github, RELEASE_GITLAB_URL: gitlab, ...extra,
  } });
  return { root, source, github, gitlab, git, version, sha, sync };
}

describe('GitLab release tag coordination', { timeout: 30_000 }, () => {
  it('imports an annotated GitHub tag unchanged and is idempotent', async () => {
    const { github, gitlab, git, sync } = await fixture();
    await git('tag', '-a', 'v1.0.0', '-m', 'Release');
    await git('push', github, 'v1.0.0');
    expect((await sync()).stdout).toContain('Synchronized v1.0.0 to gitlab');
    expect(await git('ls-remote', '--refs', gitlab, 'refs/tags/v1.0.0')).toBe(await git('ls-remote', '--refs', github, 'refs/tags/v1.0.0'));
    expect((await sync()).stdout).toContain('(0 new tags)');
  });

  it('exports a GitLab tag and records the exact validated source for build jobs', async () => {
    const { source, github, gitlab, git, sha, sync } = await fixture();
    await git('tag', 'v1.0.0');
    await git('push', gitlab, 'v1.0.0');
    const env = { GITLAB_CI: 'true', CI_COMMIT_REF_PROTECTED: 'true', CI_COMMIT_TAG: 'v1.0.0', CI_COMMIT_SHA: sha };
    await sync(env);
    expect(await git('ls-remote', '--refs', github, 'refs/tags/v1.0.0')).toContain(sha);
    expect(JSON.parse(await readFile(path.join(source, 'release-source.json'), 'utf8'))).toMatchObject({ tag: 'v1.0.0', version: '1.0.0', sha, tagObject: sha, branch: 'main' });
    await sync(env);
    await expect(sync({ ...env, CI_COMMIT_SHA: '0'.repeat(40) })).rejects.toThrow('pipeline commit does not match');
  });

  it('rejects feature-branch tags even after the feature was merged into main', async () => {
    const { github, gitlab, git, version, sync } = await fixture();
    await git('switch', '-c', 'feature');
    await version('1.1.0');
    await git('tag', 'v1.1.0');
    await git('push', github, 'v1.1.0');
    await expect(sync()).rejects.toThrow('first-parent history');
    await git('switch', 'main');
    await git('merge', '--no-ff', 'feature', '-m', 'Merge feature');
    for (const remote of [github, gitlab]) await git('push', remote, 'main');
    await expect(sync()).rejects.toThrow('first-parent history');
    expect(await git('ls-remote', '--refs', gitlab, 'refs/tags/v1.1.0')).toBe('');
  });

  it('requires the release commit to exist on both main branches', async () => {
    const { github, gitlab, git, version, sync } = await fixture();
    await version('1.1.0');
    await git('tag', 'v1.1.0');
    await git('push', github, 'main', 'v1.1.0');
    await expect(sync()).rejects.toThrow('gitlab/main');
    expect(await git('ls-remote', '--refs', gitlab, 'refs/tags/v1.1.0')).toBe('');
    await git('push', gitlab, 'main');
    await sync();
  });

  it('never overwrites conflicting annotated tag objects, even at the same commit', async () => {
    const { github, gitlab, git, sync } = await fixture();
    await git('tag', '-a', 'v1.0.0', '-m', 'GitHub annotation');
    await git('push', github, 'v1.0.0');
    await git('tag', '-f', '-a', 'v1.0.0', '-m', 'GitLab annotation');
    await git('push', gitlab, 'v1.0.0');
    const before = await git('ls-remote', '--refs', gitlab, 'refs/tags/v1.0.0');
    await expect(sync()).rejects.toThrow('Tag conflict');
    expect(await git('ls-remote', '--refs', gitlab, 'refs/tags/v1.0.0')).toBe(before);
  });

  it.each(['v2.0.0', 'v01.0.0', 'v1.0.0-rc.1'])('rejects a mismatched or unsupported version: %s', async tag => {
    const { github, gitlab, git, sync } = await fixture();
    await git('tag', tag);
    await git('push', github, tag);
    await expect(sync()).rejects.toThrow(tag === 'v2.0.0' ? 'must match package.json' : 'Invalid release tag');
    expect(await git('ls-remote', '--refs', gitlab, `refs/tags/${tag}`)).toBe('');
  });

  it('rejects inconsistent lockfile versions', async () => {
    const { source, github, gitlab, git, sync } = await fixture();
    await writeFile(path.join(source, 'package-lock.json'), JSON.stringify({ version: '1.0.0', packages: { '': { version: '0.9.0' } } }));
    await git('add', 'package-lock.json');
    await git('commit', '-m', 'Broken lockfile');
    for (const remote of [github, gitlab]) await git('push', remote, 'main');
    await git('tag', 'v1.0.0');
    await git('push', github, 'v1.0.0');
    await expect(sync()).rejects.toThrow('must match package.json');
  });

  it('requires protected GitLab refs and limits non-tag coordination to main', async () => {
    const { sync } = await fixture();
    await expect(sync({ GITLAB_CI: 'true', CI_COMMIT_BRANCH: 'feature', CI_COMMIT_REF_PROTECTED: 'true' })).rejects.toThrow('protected main');
    await expect(sync({ GITLAB_CI: 'true', CI_COMMIT_BRANCH: 'main', CI_COMMIT_REF_PROTECTED: 'false' })).rejects.toThrow('protected main');
  });

  it('validates all tags before pushing any member of a conflicting batch', async () => {
    const { github, gitlab, git, version, sync } = await fixture();
    await git('tag', 'v1.0.0');
    await git('push', github, 'v1.0.0');
    await version('1.1.0');
    for (const remote of [github, gitlab]) await git('push', remote, 'main');
    await git('tag', '-a', 'v1.1.0', '-m', 'GitHub version');
    await git('push', github, 'v1.1.0');
    await git('tag', '-f', '-a', 'v1.1.0', '-m', 'GitLab version');
    await git('push', gitlab, 'v1.1.0');
    await expect(sync()).rejects.toThrow('Tag conflict');
    expect(await git('ls-remote', '--refs', gitlab, 'refs/tags/v1.0.0')).toBe('');
  });
});

it('private upload adapter requires configuration, receives arguments and preserves failures', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-private-release-'));
  roots.push(root);
  await expect(execute(process.execPath, [adapter, 'RELEASE_UPLOAD_SCRIPT', 'upload'], { env: { ...process.env, RELEASE_UPLOAD_SCRIPT: '' } })).rejects.toThrow('Configure the RELEASE_UPLOAD_SCRIPT');
  const file = path.join(root, 'gitlab-file-variable');
  await writeFile(file, 'import { writeFileSync } from "node:fs"; writeFileSync(process.argv[3], JSON.stringify(process.argv.slice(2)));');
  const output = path.join(root, 'arguments.json');
  await execute(process.execPath, [adapter, 'RELEASE_UPLOAD_SCRIPT', 'upload', output, 'release-source.json'], { env: { ...process.env, RELEASE_UPLOAD_SCRIPT: file } });
  expect(JSON.parse(await readFile(output, 'utf8'))).toEqual(['upload', output, 'release-source.json']);
  await writeFile(file, 'process.exit(23);');
  await expect(execute(process.execPath, [adapter, 'RELEASE_UPLOAD_SCRIPT', 'promote'], { env: { ...process.env, RELEASE_UPLOAD_SCRIPT: file } })).rejects.toMatchObject({ code: 23 });
});

it('stops a release before running build commands on wrong runners, ad-hoc signing or mismatched source', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'portal-release-build-'));
  roots.push(root);
  await writeFile(path.join(root, 'release-source.json'), JSON.stringify({ sha: 'verified-sha', tag: 'v1.0.0' }));
  const env = { ...process.env, RELEASE_PLATFORM: process.platform, RELEASE_ARCH: process.arch,
    PORTAL_DESKTOP_MAC_LOCAL_TEST: '0', CI_COMMIT_SHA: 'verified-sha', CI_COMMIT_TAG: 'v1.0.0' };
  await expect(execute(process.execPath, [buildScript], { cwd: root, env: { ...env, RELEASE_ARCH: 'wrong' } })).rejects.toThrow('runner OS/Node architecture');
  await expect(execute(process.execPath, [buildScript], { cwd: root, env: { ...env, PORTAL_DESKTOP_MAC_LOCAL_TEST: '1' } })).rejects.toThrow('cannot use ad-hoc');
  await expect(execute(process.execPath, [buildScript], { cwd: root, env: { ...env, CI_COMMIT_SHA: 'other-sha' } })).rejects.toThrow('differs from the validated tag');
  if (process.platform === 'darwin') {
    await expect(execute(process.execPath, [buildScript], { cwd: root, env: { ...env, MACOS_FINALIZE_SCRIPT: '' } })).rejects.toThrow('Configure MACOS_FINALIZE_SCRIPT');
  } else if (process.platform === 'win32') {
    await expect(execute(process.execPath, [buildScript], { cwd: root, env: { ...env, PORTAL_DESKTOP_BASELINE_SETUP: '' } })).rejects.toThrow('verified previous Windows installer');
  }
});
