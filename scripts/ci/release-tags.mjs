import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

// Both entry points run inside GitLab: tag pipelines sync one release, while
// a scheduled main pipeline discovers tags created on GitHub. Never force-push.
const tag = process.env.CI_COMMIT_TAG || '';
const remotes = { github: process.env.RELEASE_GITHUB_URL, gitlab: process.env.RELEASE_GITLAB_URL };
if (!remotes.github || !remotes.gitlab) throw new Error('Configure RELEASE_GITHUB_URL and RELEASE_GITLAB_URL with authenticated Git access.');
if (process.env.GITLAB_CI === 'true' && (process.env.CI_COMMIT_REF_PROTECTED !== 'true' || (!tag && process.env.CI_COMMIT_BRANCH !== 'main'))) {
  throw new Error('Run release coordination on protected main or a protected version tag.');
}
const versionPattern = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
function git(...args) {
  const result = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  // Git transport diagnostics can contain private remote URLs or credentials.
  if (result.error || result.status !== 0) throw new Error(`git ${args[0]} failed; check Git access, refs and runner credentials.`);
  return result.stdout.trim();
}
const refs = {};
const mainCommits = {};
for (const [name, url] of Object.entries(remotes)) {
  git('fetch', '--no-tags', '--prune', url, `+refs/heads/main:refs/ci/${name}/main`, `+refs/tags/*:refs/ci/${name}/tags/*`);
  const prefix = `refs/ci/${name}/tags/`;
  refs[name] = new Map(git('for-each-ref', '--format=%(refname) %(objectname)', prefix).split('\n').filter(Boolean)
    .map(line => { const [ref, object] = line.split(' '); return [ref.slice(prefix.length), object]; }));
  // A merged feature commit is reachable from main, but is not a mainline
  // release point. Accept only main itself or one of its first-parent commits.
  mainCommits[name] = new Set(git('rev-list', '--first-parent', `refs/ci/${name}/main`).split('\n'));
}
const candidates = tag ? [tag] : [...new Set([...refs.github.keys(), ...refs.gitlab.keys()])].filter(name => name.startsWith('v')).sort();
const pending = [];
for (const name of candidates) {
  if (!versionPattern.test(name)) throw new Error(`Invalid release tag ${name}; expected vX.Y.Z without leading zeroes.`);
  const github = refs.github.get(name);
  const gitlab = refs.gitlab.get(name);
  if (!github && !gitlab) throw new Error(`Release tag ${name} does not exist.`);
  if (github && gitlab && github !== gitlab) throw new Error(`Tag conflict for ${name}; refusing to overwrite either repository.`);
  if (!tag && github === gitlab) continue;
  const object = github || gitlab;
  const commit = git('rev-parse', `${object}^{commit}`);
  for (const name of Object.keys(remotes)) {
    if (!mainCommits[name].has(commit)) throw new Error(`${commit} is not on ${name}/main first-parent history. Synchronize main before tagging.`);
  }
  if (tag && process.env.CI_COMMIT_SHA && process.env.CI_COMMIT_SHA !== commit) throw new Error('The pipeline commit does not match the release tag.');
  const version = name.slice(1);
  const pkg = JSON.parse(git('show', `${commit}:package.json`));
  const lock = JSON.parse(git('show', `${commit}:package-lock.json`));
  if (pkg.version !== version || lock.version !== version || lock.packages?.['']?.version !== version) {
    throw new Error(`${name} must match package.json and package-lock.json at its commit.`);
  }
  pending.push({ tag: name, version, sha: commit, tagObject: object, destination: !github ? 'github' : !gitlab ? 'gitlab' : null });
}
// Validate the entire batch before writing any tags, including same-name conflicts.
for (const release of pending) {
  if (release.destination) {
    git('push', remotes[release.destination], `${release.tagObject}:refs/tags/${release.tag}`);
    console.log(`Synchronized ${release.tag} to ${release.destination}.`);
  }
  for (const url of Object.values(remotes)) {
    const actual = git('ls-remote', '--refs', url, `refs/tags/${release.tag}`).split(/\s/)[0];
    if (actual !== release.tagObject) throw new Error(`Tag ${release.tag} changed during synchronization; release stopped.`);
  }
}
if (tag) {
  const { destination: _, ...release } = pending[0];
  writeFileSync('release-source.json', JSON.stringify({ ...release, branch: 'main', pipeline: process.env.CI_PIPELINE_ID || null }, null, 2) + '\n');
  console.log(`Validated ${tag} at ${release.sha} on both main branches.`);
} else console.log(`Tag synchronization complete (${pending.length} new tags).`);
