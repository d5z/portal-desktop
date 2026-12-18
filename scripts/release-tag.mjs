import { fileURLToPath } from 'node:url';
import path from 'node:path';
import pkg from '../package.json' with { type: 'json' };

export function parseReleaseTag(tag, expectedBase) {
  const match = /^v((?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*))(?:-(beta|rc)\.(?:0|[1-9]\d*))?$/.exec(tag);
  if (!match) throw new Error('Expected vX.Y.Z, vX.Y.Z-beta.N or vX.Y.Z-rc.N without leading zeroes');
  const [, base, channel = 'stable'] = match;
  if (expectedBase !== undefined && base !== expectedBase) {
    throw new Error(`Expected base version ${expectedBase} from package.json, received ${tag}`);
  }
  return { tag, version: tag.slice(1), base, channel };
}

export function buildRelease() {
  const tag = process.env.CI_COMMIT_TAG || process.env.PORTAL_DESKTOP_RELEASE_TAG || `v${pkg.version}`;
  return parseReleaseTag(tag, pkg.version);
}

export function useLocalMacSigning() {
  if (process.env.PORTAL_DESKTOP_MAC_LOCAL_TEST !== '1') return false;
  const tag = process.env.PORTAL_DESKTOP_RELEASE_TAG;
  const ref = process.env.GITHUB_REF;
  if (tag === 'v0.1.22' || (ref?.startsWith('refs/tags/') && ref !== `refs/tags/${tag}`)) {
    throw new Error('Ad-hoc signing requires a matching artifact-only tag or an untagged test build.');
  }
  return true;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(parseReleaseTag(process.argv[2], pkg.version)));
}
