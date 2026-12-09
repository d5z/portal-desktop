import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';

const [tag] = process.argv.slice(2);
const isTest = /^v?\d+\.\d+\.\d+-test(?:\.\d+)?$/.test(tag);
if (!isTest && !/^v\d+\.\d+\.\d+$/.test(tag)) throw new Error('Expected a release or test tag');

const { GH_REPO, GITHUB_SERVER_URL, GITHUB_RUN_ID, CHANGELOG_KEY } = process.env;
const base = 'https://beings.town';
const execute = promisify(execFile);
const gh = async (...args) => JSON.parse((await execute('gh', args)).stdout);
const platforms = [
  { label: 'macOS Apple Silicon', runner: 'macOS-ARM64', platform: 'macos-arm64', installer: '.dmg', format: 'DMG' },
  { label: 'macOS Intel', runner: 'macOS-X64', platform: 'macos-x64', installer: '.dmg', format: 'DMG' },
  { label: 'Windows x64', runner: 'Windows-X64', platform: 'windows-x64', installer: '-Setup.exe', format: 'Setup' },
];
const packages = platforms.flatMap(({ label, runner, platform, installer, format }) => [
  { label: `${label} ${format}`, artifact: `${runner}-installer`, file: `${platform}${installer}` },
  { label: `${label} ZIP`, artifact: `${runner}-zip`, file: `${platform}.zip` },
]);

let notes, downloads, downloadNote;
if (isTest) {
  const pages = await gh('api', `repos/${GH_REPO}/actions/runs/${GITHUB_RUN_ID}/artifacts`, '--paginate', '--slurp');
  const artifacts = pages.flatMap(page => page.artifacts);
  const runUrl = `${GITHUB_SERVER_URL}/${GH_REPO}/actions/runs/${GITHUB_RUN_ID}`;
  const available = packages.map(({ artifact }) => artifacts.find(item =>
    item.name === `test-build-${tag}-${artifact}` && !item.expired));
  if (available.some(artifact => !artifact)) {
    console.log('::notice::Test changelog skipped because an installer or ZIP artifact is missing.');
    process.exit(0);
  }
  notes = await readFile('desktop/RELEASE_NOTES.md', 'utf8');
  downloads = available.map((artifact, index) => `- [${packages[index].label}](${runUrl}/artifacts/${artifact.id})`);
  downloadNote = `下载需登录 GitHub 并拥有仓库读取权限。Actions 产物保留 30 天，下载后需解压。查看 [Actions 构建](${runUrl})。`;
} else {
  const release = await gh('api', `repos/${GH_REPO}/releases/tags/${tag}`);
  if (release.draft || release.prerelease) throw new Error(`GitHub Release ${tag} is not public and stable`);
  notes = release.body;
  downloads = packages.map(({ label, file }) => {
    const name = `portal-desktop-${tag.slice(1)}-${file}`;
    const asset = release.assets.find(asset => asset.name === name && asset.state === 'uploaded');
    if (!asset) throw new Error(`GitHub Release ${tag} is missing ${name}`);
    return `- [${label}](${asset.browser_download_url})`;
  });
  downloadNote = `[GitHub Release](${release.html_url}) 提供校验清单。`;
}

if (!CHANGELOG_KEY) throw new Error('Missing CHANGELOG_PROD_KEY Actions secret');
if (!notes?.trim()) throw new Error(`Missing release notes for ${tag}`);
const payload = {
  group: 'desktop',
  version: tag,
  title: `Portal Desktop ${tag}${isTest ? ' 测试构建' : ' 更新'}`,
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
