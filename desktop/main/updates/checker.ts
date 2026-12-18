import { t } from '../locales/updates';
import { compareVersions } from './runtime';
import { assetName } from './manual-installer';
import type { UpdateState } from '../../shared/host/system';
class UpdateServiceError extends Error {
  constructor(
    readonly status: number,
    readonly limited: boolean,
  ) {
    super(`Update service HTTP ${status}`);
  }
}

function failureMessage(error: unknown) {
  if (error instanceof UpdateServiceError)
    return error.limited ? t('rateLimit') : t('serviceUnavailable', { status: error.status });
  if (error instanceof Error && /TimeoutError|AbortError/.test(error.name))
    return t('checkTimeout');
  if (
    error instanceof Error &&
    /net::|fetch failed|Failed to fetch|network|ECONN|ENOTFOUND/i.test(error.message)
  )
    return t('connectionFailed');
  return t('readFailed');
}
// Source is set at build time. Neither renderer nor release response can choose a host.
export class UpdateChecker {
  state: UpdateState;
  private pending?: Promise<UpdateState>;
  constructor(
    private version: string,
    private repository: string,
    private fetcher: typeof fetch = fetch,
    private changed: (state: UpdateState) => void = () => {},
    private platform = process.platform,
    private arch = process.arch,
    private failed: (error: unknown) => void = () => {},
  ) {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository))
      throw new Error('Invalid update repository');
    this.state = {
      phase: 'idle',
      currentVersion: version,
      message: t('unchecked'),
      releaseUrl: `https://github.com/${repository}/releases`,
    };
  }
  check(): Promise<UpdateState> {
    if (this.state.activity) return Promise.resolve(this.state);
    if (this.pending) return this.pending;
    this.pending = this.checkOnce().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }
  private publish(patch: Partial<UpdateState>) {
    this.state = { ...this.state, ...patch };
    this.changed(this.state);
    return this.state;
  }
  setActivity(activity?: UpdateState['activity']) {
    this.publish({ activity });
  }
  private async checkOnce() {
    this.publish({ phase: 'checking', latestVersion: undefined, message: t('checking') });
    try {
      const response = await this.fetcher(
        `https://api.github.com/repos/${this.repository}/releases/latest`,
        {
          headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'portal-desktop' },
          redirect: 'error',
          cache: 'no-store',
          signal: AbortSignal.timeout(12_000),
        },
      );
      if (response.status === 404)
        return this.publish({ phase: 'unavailable', message: t('noPublicRelease') });
      if (!response.ok) {
        const limited =
          response.status === 429 ||
          (response.status === 403 &&
            (response.headers.get('x-ratelimit-remaining') === '0' ||
              response.headers.has('retry-after')));
        void response.body?.cancel().catch(() => {});
        throw new UpdateServiceError(response.status, limited);
      }
      if (!response.body) throw new Error('Missing update metadata');
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let length = 0;
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          length += next.value.length;
          if (length > 256_000) throw new Error('Update metadata too large');
          chunks.push(next.value);
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
      const release = JSON.parse(Buffer.concat(chunks).toString());
      if (
        release.draft ||
        release.prerelease ||
        typeof release.tag_name !== 'string' ||
        !Array.isArray(release.assets) ||
        !release.assets.length
      )
        throw new Error('No complete stable release');
      const baseVersion = this.version.replace(/-(?:test(?:\.\d+)?|(?:beta|rc)\.\d+)$/, '');
      const isTestBuild = baseVersion !== this.version;
      const comparison = compareVersions(release.tag_name, baseVersion);
      const newer = comparison > 0 || (comparison === 0 && isTestBuild);
      if (newer) {
        let installer: string;
        try {
          installer = assetName(release.tag_name.replace(/^v/, ''), this.platform, this.arch);
        } catch {
          return this.publish({ phase: 'unavailable', message: t('platformUnsupported') });
        }
        if (
          [installer, 'SHA256SUMS.txt'].some(
            (name) =>
              release.assets.filter((asset: { name?: string }) => asset?.name === name).length !==
              1,
          )
        ) {
          return this.publish({ phase: 'unavailable', message: t('assetsPending') });
        }
      }
      return this.publish({
        phase: newer ? 'available' : 'current',
        latestVersion: release.tag_name.replace(/^v/, ''),
        message: newer ? t('available') : isTestBuild ? t('noStableUpgrade') : t('current'),
        releaseUrl: `https://github.com/${this.repository}/releases/tag/${encodeURIComponent(release.tag_name)}`,
      });
    } catch (error) {
      try {
        this.failed(error);
      } catch {
        /* Diagnostics must not prevent retry. */
      }
      return this.publish({ phase: 'unavailable', message: failureMessage(error) });
    }
  }
}
