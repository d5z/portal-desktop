import { fileURLToPath } from 'node:url';
import path from 'node:path';
import migration from '../desktop/github-migration.json' with { type: 'json' };
import pkg from '../package.json' with { type: 'json' };

export function parseReleaseTag(tag, expectedBase) {
  const match = /^(?:cn-)?v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))(?:-(beta|rc)\.(?:0|[1-9]\d*))?$/.exec(tag);
  if (!match) throw new Error('Expected vX.Y.Z, cn-vX.Y.Z, vX.Y.Z-beta.N or vX.Y.Z-rc.N without leading zeroes');
  const [, base, channel = 'stable'] = match;
  const cn = tag.startsWith('cn-');
  if (cn) {
    const [major, minor, patch] = base.split('.').map(Number);
    if (channel !== 'stable' || (major === 0 && (minor === 0 || (minor === 1 && patch < 22)))) {
      throw new Error('Expected cn-vX.Y.Z for a stable release starting at 0.1.22');
    }
  }
  if (expectedBase !== undefined && base !== expectedBase) {
    throw new Error(`Expected base version ${expectedBase} from package.json, received ${tag}`);
  }
  return { tag, version: cn ? base : tag.slice(1), base, channel };
}

// The final GitHub feed must look numeric to clients through 0.1.21.
// Only the migration build maps a numeric tag to an RC version.
export function githubMigration(tag) {
  if (tag !== 'v' + migration.base) throw new Error('The GitHub migration requires v' + migration.base);
  const release = parseReleaseTag('v' + migration.releaseVersion, migration.base);
  if (release.channel !== 'rc') throw new Error('The GitHub migration requires an RC build');
  return release;
}

export function buildRelease() {
  const tag = process.env.CI_COMMIT_TAG || process.env.PORTAL_DESKTOP_RELEASE_TAG || `v${pkg.version}`;
  const release = parseReleaseTag(tag, pkg.version);
  if (process.env.PORTAL_DESKTOP_GITHUB_MIGRATION === '1') {
    if (process.env.CI_COMMIT_TAG) throw new Error('The GitHub migration cannot override a CI commit tag');
    return githubMigration(process.env.PORTAL_DESKTOP_RELEASE_TAG);
  }
  return release;
}

export function useLocalMacSigning() {
  if (process.env.PORTAL_DESKTOP_MAC_LOCAL_TEST !== '1') return false;
  const tag = process.env.PORTAL_DESKTOP_RELEASE_TAG;
  const ref = process.env.GITHUB_REF;
  if (tag === 'v' + migration.base || (ref?.startsWith('refs/tags/') && ref !== `refs/tags/${tag}`)) {
    throw new Error('Ad-hoc signing requires a matching artifact-only tag or an untagged test build.');
  }
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(parseReleaseTag(process.argv[2], pkg.version)));
}
