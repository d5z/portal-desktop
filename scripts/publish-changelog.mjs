import pkg from '../package.json' with { type: 'json' };
import migration from '../desktop/github-migration.json' with { type: 'json' };
import { execFile } from 'node:child_process';
import { parseReleaseTag } from './release-tag.mjs';
import { promisify } from 'node:util';

const [tag] = process.argv.slice(2);
const releaseTag = parseReleaseTag(tag);
const isMigration = releaseTag.version === migration.releaseVersion;
if (!isMigration && (tag.startsWith('cn-') || releaseTag.channel !== 'stable' || releaseTag.version === migration.base))
  throw new Error('Only stable releases from the legacy GitHub feed or the exact migration RC publish a GitHub changelog');
const githubTag = isMigration ? 'v' + migration.base : tag;

const { GH_REPO, CHANGELOG_KEY } = process.env;
const base = 'https://beings.town';
const execute = promisify(execFile);
const gh = async (...args) => JSON.parse((await execute('gh', args)).stdout);
const platforms = [
  { label: 'macOS Apple Silicon', platform: 'macos-arm64', installer: '.dmg', format: 'DMG' },
  { label: 'macOS Intel', platform: 'macos-x64', installer: '.dmg', format: 'DMG' },
  { label: 'Windows x64', platform: 'windows-x64', installer: '-Setup.exe', format: 'Setup' },
];
const packages = platforms.flatMap(({ label, platform, installer, format }) => [
  { label: `${label} ${format}`, file: `${platform}${installer}` },
  { label: `${label} ZIP`, file: `${platform}.zip` },
]);

const release = await gh('api', `repos/${GH_REPO}/releases/tags/${githubTag}`);
if (release.draft || release.prerelease || release.tag_name !== githubTag)
  throw new Error(`GitHub Release ${githubTag} is not a public release`);
const notes = release.body;
const downloads = packages.map(({ label, file }) => {
  const name = `${pkg.productName}-${githubTag.slice(1)}-${file}`;
  const asset = release.assets.find(asset => asset.name === name && asset.state === 'uploaded');
  if (!asset) throw new Error(`GitHub Release ${tag} is missing ${name}`);
  return `- [${label}](${asset.browser_download_url})`;
});
const downloadNote = `[GitHub Release](${release.html_url}) 提供校验清单。`;

if (!CHANGELOG_KEY) throw new Error('Missing CHANGELOG_PROD_KEY Actions secret');
if (!notes?.trim()) throw new Error(`Missing release notes for ${tag}`);
const payload = {
  group: 'desktop',
  version: tag,
  title: `${pkg.productName} ${tag} 更新`,
  body_markdown: [notes.trim(), '## 下载', downloads.join('\n'), downloadNote].join('\n\n'),
};

async function alreadyPublished() {
  const list = new URL('/api/changelog?group=desktop&limit=100', base);
  do {
    const response = await fetch(list, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`Changelog lookup failed (HTTP ${response.status})`);
    const page = await response.json();
    const entry = page.items.find(item => item.version === tag);
    if (entry) {
      const detailResponse = await fetch(`${base}/api/changelog/${encodeURIComponent(entry.id)}`, { signal: AbortSignal.timeout(15_000) });
      if (!detailResponse.ok) throw new Error(`Changelog detail lookup failed (HTTP ${detailResponse.status})`);
      const detail = await detailResponse.json();
      if (detail.title !== payload.title || detail.body_markdown !== payload.body_markdown) {
        throw new Error(`Changelog ${tag} is already published with different content`);
      }
      console.log(`Changelog already published: ${new URL(detail.url, base)}`);
      return true;
    }
    if (!page.next_cursor) return false;
    list.searchParams.set('cursor', page.next_cursor);
  } while (true);
}

let response;
try {
  response = await fetch(`${base}/api/admin/changelog`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${CHANGELOG_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
} catch (error) {
  if (await alreadyPublished()) process.exit(0);
  throw error;
}
if (response.status === 409 && await alreadyPublished()) process.exit(0);
if (response.status !== 201) throw new Error(`Changelog publication failed (HTTP ${response.status})`);
const entry = await response.json();
console.log(`Changelog published: ${new URL(entry.url, base)}`);
