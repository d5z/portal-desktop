import { expect, it, vi } from 'vitest';
import { UpdateChecker } from '../../desktop/main/updates/checker';

const api = 'https://beings.town/api/v1/desktop';
function recommendation(version = '0.2.0', platform = 'darwin', arch = 'arm64') {
  const tag = 'v' + version;
  const mac = platform === 'darwin';
  return {
    update_available: true,
    release: {
      tag, version, channel: version.split('-')[1]?.split('.')[0] ?? 'stable',
      published_at: '2026-12-16T11:13:44.161Z',
      changelog: { title: 'Desktop', summary: 'Changes', body_markdown: '# Desktop', path: `/api/v1/desktop/changelog/${tag}` },
      artifact: {
        asset_id: 'asset-123', platform, arch, kind: mac ? 'archive' : 'installer',
        name: mac ? `Being-${version}-macos-${arch}.zip` : `Being-${version}-windows-x64-Setup.exe`,
        size: 512, sha256: 'a'.repeat(64), download_url: `${api}/releases/${tag}/assets/asset-123/download`,
      },
    },
  };
}
const current = { update_available: false, release: null };

it.each(['https://beings.town', 'https://api.meetbeing.com'])('uses CN for stable metadata and refuses an artifact from %s', async (origin) => {
  vi.stubGlobal('PORTAL_DESKTOP_ENVIRONMENT', 'cn');
  vi.resetModules();
  try {
    const { UpdateChecker } = await import('../../desktop/main/updates/checker');
    const cn = 'https://api.meetbeing.cn/api/v1/desktop';
    const data = recommendation();
    const url = data.release.artifact.download_url.replace(api, cn);
    data.release.artifact.download_url = url;
    const other = recommendation();
    other.release.artifact.download_url = url.replace('https://api.meetbeing.cn', origin);
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(data))
      .mockResolvedValueOnce(Response.json(other));
    const checker = new UpdateChecker('0.1.22', fetcher, undefined, 'darwin', 'arm64');
    expect(await checker.check()).toMatchObject({ phase: 'available', releaseUrl: cn + '/changelog/v0.2.0' });
    expect(checker.downloadSource?.downloadUrl).toBe(url);
    expect(await checker.check()).toMatchObject({ phase: 'unavailable' });
    expect(checker.downloadSource).toBeUndefined();
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual(Array(2).fill(
      cn + '/updates?platform=darwin&arch=arm64&current_version=0.1.22&channel=stable',
    ));
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

it.each([
  ['0.1.0', 'rc', '0.1.22-rc.4', 'darwin', 'arm64'],
  ['0.1.20', 'rc', '0.1.22-rc.4', 'darwin', 'x64'],
  ['0.1.21', 'rc', '0.1.22-rc.4', 'win32', 'x64'],
  ['0.1.22', 'stable', '0.1.23', 'darwin', 'arm64'],
  ['0.1.22-beta.2', 'beta', '0.1.22-beta.10', 'darwin', 'x64'],
  ['0.1.22-rc.1', 'rc', '0.1.22-rc.2', 'win32', 'x64'],
  ['0.1.22-beta.2', 'beta', '0.1.23-beta.1', 'win32', 'x64'],
  ['0.1.22-rc.4', 'rc', '0.1.23-rc.1', 'darwin', 'arm64'],
] as const)('checks the installed %s channel %s for %s on %s/%s', async (version, channel, target, platform, arch) => {
  const data = recommendation(target, platform, arch);
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(data));
  const checker = new UpdateChecker(version, fetcher, undefined, platform, arch);
  const state = await checker.check();
  expect(state.channel).toBe(channel);
  expect(fetcher).toHaveBeenCalledOnce();
  const [url, options] = fetcher.mock.calls[0];
  expect(url).toBe(`${api}/updates?platform=${platform}&arch=${arch}&current_version=${version}&channel=${channel}`);
  expect(options).toMatchObject({ credentials: 'omit', cache: 'no-store', redirect: 'error' });
  expect(new Headers(options?.headers).has('authorization')).toBe(false);
  expect(state).toMatchObject({ phase: 'available', currentVersion: version, latestVersion: target,
    releaseUrl: `${api}/changelog/v${target}`, message: expect.stringContaining('发现新版本') });
  expect(JSON.stringify(state)).not.toContain('download');
  expect(checker.downloadSource).toEqual({ downloadUrl: data.release.artifact.download_url, size: 512, sha256: 'a'.repeat(64) });
});

it.each([
  ['0.1.22-rc.1', 'darwin', 'arm64'], ['0.1.22-rc.2', 'darwin', 'x64'], ['0.1.22-rc.3', 'win32', 'x64'],
] as const)('accepts the RC 4 compatibility asset for %s and then follows the API on RC only', async (from, platform, arch) => {
  const bridge = recommendation('0.1.22-rc.4', platform, arch);
  const asset = bridge.release.artifact;
  asset.name = asset.name.replace('Being-', 'portal-desktop-');
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(bridge))
    .mockResolvedValueOnce(Response.json(recommendation('0.1.22-rc.5', platform, arch)));
  const before = new UpdateChecker(from, fetcher, undefined, platform, arch);
  expect(await before.check()).toMatchObject({ phase: 'available', latestVersion: '0.1.22-rc.4' });
  const after = new UpdateChecker(bridge.release.version, fetcher, undefined, platform, arch);
  await expect(after.check('stable')).rejects.toThrow();
  expect(await after.check()).toMatchObject({ phase: 'available', latestVersion: '0.1.22-rc.5' });
  expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([from, '0.1.22-rc.4'].map(version =>
    `${api}/updates?platform=${platform}&arch=${arch}&current_version=${version}&channel=rc`));
});

it.each(['beta', 'rc'] as const)('keeps %s locked during a check and clears stale downloads on a stable recommendation', async channel => {
  const preview = '0.1.22-' + channel + '.5';
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(recommendation(preview)))
    .mockResolvedValueOnce(Response.json(recommendation('0.1.22')));
  const checker = new UpdateChecker('0.1.22-' + channel + '.4', fetcher, undefined, 'darwin', 'arm64');
  const pending = checker.check();
  await expect(checker.check('stable')).rejects.toThrow();
  expect(await pending).toMatchObject({ phase: 'available', latestVersion: preview, channel });
  expect(checker.downloadSource?.downloadUrl).toContain('/v' + preview + '/');
  expect(await checker.check()).toMatchObject({ phase: 'current', channel, latestVersion: undefined, message: '当前没有可用更新。' });
  expect(checker.downloadSource).toBeUndefined();
  expect(fetcher.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('channel')))
    .toEqual([channel, channel]);
});

it.each([
  ['0.1.21', 'stable'], ['0.1.20', 'beta'], ['0.1.22-rc.4', 'stable'], ['0.1.22-beta.1', 'stable'],
  ['0.1.22', 'beta'], ['0.1.22', 'rc'], ['0.1.22-rc.1', 'beta'], ['0.1.22-beta.1', 'rc'],
] as const)('blocks %s from requesting %s before fetching', async (installed, channel) => {
  const fetcher = vi.fn();
  const checker = new UpdateChecker(installed, fetcher, undefined, 'win32', 'x64');
  await expect(checker.check(channel)).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});

it('honours no update and clears a withdrawn recommendation without querying another service', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json(recommendation())).mockResolvedValueOnce(Response.json(current));
  const checker = new UpdateChecker('0.1.22', fetcher, undefined, 'darwin', 'arm64');
  expect((await checker.check()).phase).toBe('available');
  expect(await checker.check()).toMatchObject({ phase: 'current', currentVersion: '0.1.22', latestVersion: undefined });
  expect(checker.downloadSource).toBeUndefined();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it.each([
  ['0.1.20', '0.1.22'], ['0.1.21', '0.1.22'], ['0.1.21', '0.1.22-beta.1'],
  ['0.1.20', '0.1.22-rc.1'], ['0.1.21', '0.1.22-rc.3'], ['0.1.21', '0.1.22-rc.5'],
  ['0.1.20', '0.1.21-rc.1'], ['0.1.21', '0.1.23-rc.1'], ['0.1.21', '0.1.23'],
  ['0.1.22', '0.1.23-beta.1'], ['0.1.22', '0.1.23-rc.1'], ['0.1.20-beta.1', '0.1.20-rc.1'],
  ['0.1.20-rc.1', '0.1.22-beta.3'], ['0.1.20-beta.10', '0.1.20-beta.2'],
  ['0.1.22', '0.1.22'], ['0.1.22', '0.1.19'], ['0.1.22', '0.1.21+meta'], ['0.1.22', '0.1.22-test.1'],
])('rejects a wrong channel, downgrade or invalid recommendation from %s to %s', async (installed, target) => {
  const checker = new UpdateChecker(installed, async () => Response.json(recommendation(target)), undefined, 'darwin', 'arm64');
  expect((await checker.check()).phase).toBe('unavailable');
  expect(checker.downloadSource).toBeUndefined();
});

it.each([
  { arch: 'x64' }, { platform: 'win32' }, { kind: 'installer' }, { name: 'other.zip' },
  { name: 'portal-desktop-0.2.0-macos-x64.zip' }, { name: 'portal-desktop-0.1.22-macos-arm64.zip' },
  { size: 0 }, { size: 1024 ** 3 + 1 }, { size: 1.2 }, { sha256: 'broken' },
  { download_url: 'https://evil.invalid/download' }, { download_url: api + '/admin' },
  { asset_id: 'another-asset' }, { download_url: recommendation().release.artifact.download_url + '?signature=private' },
])('rejects inconsistent artifact metadata %j', async patch => {
  const data = recommendation();
  Object.assign(data.release.artifact, patch);
  const checker = new UpdateChecker('0.1.22', async () => Response.json(data), undefined, 'darwin', 'arm64');
  expect((await checker.check()).phase).toBe('unavailable');
  expect(checker.downloadSource).toBeUndefined();
});

it.each([
  ['timeout', () => { throw new DOMException('deadline', 'TimeoutError'); }, '超时'],
  ['network', () => { throw new TypeError('net::ERR_NETWORK_CHANGED'); }, '网络或代理'],
  ['rate limit', () => new Response('', { status: 429 }), '限流'],
  ['server', () => new Response('', { status: 503 }), 'HTTP 503'],
  ['not found', () => new Response('', { status: 404 }), 'HTTP 404'],
  ['invalid metadata', () => new Response('{broken'), '更新信息读取失败'],
  ['missing decision', () => Response.json({}), '更新信息读取失败'],
  ['oversized metadata', () => Response.json({ ...current, body: 'x'.repeat(1_048_576) }), '更新信息读取失败'],
] as const)('reports %s without fallback and permits a fresh retry', async (_, fail, message) => {
  let calls = 0;
  const failed = vi.fn();
  const checker = new UpdateChecker('0.1.22', async () => ++calls === 1 ? fail() : Response.json(recommendation()),
    undefined, 'darwin', 'arm64', failed);
  expect(await checker.check()).toMatchObject({ phase: 'unavailable', latestVersion: undefined, message: expect.stringContaining(message) });
  expect(failed).toHaveBeenCalledOnce();
  expect(calls).toBe(1);
  expect((await checker.check()).phase).toBe('available');
  expect(calls).toBe(2);
});

it('coalesces overlapping checks, preserves the selected artifact while downloading and resumes afterwards', async () => {
  const fetcher = vi.fn(async () => Response.json(recommendation()));
  const changed = vi.fn();
  const checker = new UpdateChecker('0.1.22', fetcher, changed, 'darwin', 'arm64');
  await Promise.all([checker.check(), checker.check()]);
  const selected = checker.downloadSource;
  checker.setActivity({ phase: 'downloading', version: '0.2.0', received: 12, total: 512 });
  expect((await checker.check()).activity).toMatchObject({ received: 12, total: 512 });
  expect(checker.downloadSource).toBe(selected);
  expect(fetcher).toHaveBeenCalledOnce();
  checker.setActivity();
  expect(changed.mock.lastCall?.[0].activity).toBeUndefined();
  await checker.check();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('does not request unsupported builds', async () => {
  const fetcher = vi.fn();
  const checker = new UpdateChecker('0.1.22', fetcher, undefined, 'darwin', 'ia32');
  expect((await checker.check()).message).toContain('架构');
  expect(fetcher).not.toHaveBeenCalled();
});
