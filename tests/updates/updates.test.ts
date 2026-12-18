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
        name: mac ? `portal-desktop-${version}-macos-${arch}.zip` : `portal-desktop-${version}-windows-x64-Setup.exe`,
        size: 512, sha256: 'a'.repeat(64), download_url: `${api}/releases/${tag}/assets/asset-123/download`,
      },
    },
  };
}
const current = { update_available: false, release: null };

it.each([
  ['0.1.20', 'stable', '0.1.22', 'darwin', 'arm64'],
  ['0.1.22-beta.2', 'beta', '0.1.22-beta.10', 'darwin', 'x64'],
  ['0.1.22-rc.1', 'rc', '0.1.22-rc.2', 'win32', 'x64'],
  ['0.1.22-beta.2', 'stable', '0.1.22', 'win32', 'x64'],
  ['0.1.22-rc.2', 'stable', '0.1.22', 'darwin', 'arm64'],
] as const)('checks the installed %s channel %s for %s on %s/%s', async (version, channel, target, platform, arch) => {
  const data = recommendation(target, platform, arch);
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(data));
  const checker = new UpdateChecker(version, fetcher, undefined, platform, arch);
  const state = await checker.check(channel === 'stable' && version.includes('-') ? 'stable' : undefined);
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

it.each(['beta', 'rc'] as const)('keeps %s and stable downloads separate until explicitly selected', async channel => {
  const installed = '0.1.22-' + channel + '.1';
  const preview = '0.1.22-' + channel + '.2';
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(recommendation('0.1.22')))
    .mockResolvedValueOnce(Response.json(recommendation(preview)))
    .mockResolvedValueOnce(Response.json(recommendation('0.1.22')))
    .mockResolvedValueOnce(Response.json(current))
    .mockResolvedValueOnce(Response.json(recommendation(preview)));
  const checker = new UpdateChecker(installed, fetcher, undefined, 'darwin', 'arm64');
  expect(checker.state.channels).toEqual([channel, 'stable']);
  expect(await checker.check()).toMatchObject({ phase: 'current', channel, latestVersion: undefined });
  expect(checker.downloadSource).toBeUndefined();
  expect(await checker.check(channel)).toMatchObject({ phase: 'available', latestVersion: preview });
  const switching = checker.check('stable');
  expect(checker.downloadSource).toBeUndefined();
  expect(await switching).toMatchObject({ phase: 'available', latestVersion: '0.1.22', channel: 'stable' });
  expect(checker.downloadSource?.downloadUrl).toContain('/v0.1.22/');
  expect(await checker.check()).toMatchObject({ phase: 'current', channel: 'stable' });
  expect(checker.downloadSource).toBeUndefined();
  expect(await checker.check(channel)).toMatchObject({ latestVersion: preview, channel });
  expect(fetcher.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('channel')))
    .toEqual([channel, channel, 'stable', 'stable', channel]);
});

it.each([
  ['0.1.22', 'beta'], ['0.1.22', 'rc'], ['0.1.22-rc.1', 'beta'], ['0.1.22-beta.1', 'rc'],
] as const)('blocks %s from requesting %s before fetching', async (installed, channel) => {
  const fetcher = vi.fn();
  const checker = new UpdateChecker(installed, fetcher, undefined, 'win32', 'x64');
  await expect(checker.check(channel)).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
});

it('does not coalesce an explicit stable check with an in-flight RC poll', async () => {
  const fetcher = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(recommendation('0.1.22-rc.3')))
    .mockResolvedValueOnce(Response.json(recommendation('0.1.22')));
  const checker = new UpdateChecker('0.1.22-rc.1', fetcher, undefined, 'darwin', 'arm64');
  const [rc, stable] = await Promise.all([checker.check(), checker.check('stable')]);
  expect(rc.latestVersion).toBe('0.1.22-rc.3');
  expect(stable.latestVersion).toBe('0.1.22');
  expect(checker.downloadSource?.downloadUrl).toContain('/v0.1.22/');
  checker.setActivity({ phase: 'ready', version: '0.1.22' });
  expect((await checker.check('rc')).channel).toBe('stable');
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('rejects a preview package returned for an explicit stable check', async () => {
  const checker = new UpdateChecker('0.1.22-beta.1', async () => Response.json(recommendation('0.1.22-beta.2')), undefined, 'darwin', 'arm64');
  expect((await checker.check('stable')).phase).toBe('unavailable');
  expect(checker.downloadSource).toBeUndefined();
});

it('honours no update and clears a withdrawn recommendation without querying another service', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json(recommendation())).mockResolvedValueOnce(Response.json(current));
  const checker = new UpdateChecker('0.1.20', fetcher, undefined, 'darwin', 'arm64');
  expect((await checker.check()).phase).toBe('available');
  expect(await checker.check()).toMatchObject({ phase: 'current', currentVersion: '0.1.20', latestVersion: undefined });
  expect(checker.downloadSource).toBeUndefined();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it.each([
  ['0.1.20', '0.1.21-beta.1'], ['0.1.20', '0.1.21-rc.1'], ['0.1.20-beta.1', '0.1.20-rc.1'],
  ['0.1.20-rc.1', '0.1.22-beta.3'], ['0.1.20-beta.10', '0.1.20-beta.2'],
  ['0.1.20', '0.1.20'], ['0.1.20', '0.1.19'], ['0.1.20', '0.1.21+meta'], ['0.1.20', '0.1.22-test.1'],
])('rejects a wrong channel, downgrade or invalid recommendation from %s to %s', async (installed, target) => {
  const checker = new UpdateChecker(installed, async () => Response.json(recommendation(target)), undefined, 'darwin', 'arm64');
  expect((await checker.check()).phase).toBe('unavailable');
  expect(checker.downloadSource).toBeUndefined();
});

it.each([
  { arch: 'x64' }, { platform: 'win32' }, { kind: 'installer' }, { name: 'other.zip' },
  { size: 0 }, { size: 1024 ** 3 + 1 }, { size: 1.2 }, { sha256: 'broken' },
  { download_url: 'https://evil.invalid/download' }, { download_url: api + '/admin' },
  { asset_id: 'another-asset' }, { download_url: recommendation().release.artifact.download_url + '?signature=private' },
])('rejects inconsistent artifact metadata %j', async patch => {
  const data = recommendation();
  Object.assign(data.release.artifact, patch);
  const checker = new UpdateChecker('0.1.20', async () => Response.json(data), undefined, 'darwin', 'arm64');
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
  const checker = new UpdateChecker('0.1.10', async () => ++calls === 1 ? fail() : Response.json(recommendation()),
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
  const checker = new UpdateChecker('0.1.9', fetcher, changed, 'darwin', 'arm64');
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
  const checker = new UpdateChecker('0.1.20', fetcher, undefined, 'darwin', 'ia32');
  expect((await checker.check()).message).toContain('架构');
  expect(fetcher).not.toHaveBeenCalled();
});
