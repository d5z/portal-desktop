import { t } from '../locales/updates';
import { GATEWAY_ORIGIN } from '../../shared/environment';
import { gt, lt } from 'semver';
import migration from '../../github-migration.json';
import { updateChannel } from './version';
import { assetName, type DesktopArtifact } from './manual-installer';
import type { ClientUpdateResult, UpdateChannel, UpdateState } from '../../shared/host/system';
const desktopApi = GATEWAY_ORIGIN + '/api/v1/desktop';

class UpdateServiceError extends Error {
  constructor(readonly status: number) {
    super(`Desktop update service HTTP ${status}`);
  }
}

function failureMessage(error: unknown) {
  if (error instanceof UpdateServiceError)
    return error.status === 429
      ? t('rateLimit')
      : t('serviceUnavailable', { status: error.status });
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
  // Keep the verified download entry in main. IPC only publishes display state.
  private source?: DesktopArtifact;
  get downloadSource() {
    return this.source;
  }
  private pending?: Promise<UpdateState>;
  private readonly legacy: boolean;
  private readonly installedChannel: UpdateChannel | undefined;
  constructor(
    private version: string,
    private fetcher: typeof fetch = fetch,
    private changed: (state: UpdateState) => void = () => {},
    private platform = process.platform,
    private arch = process.arch,
    private failed: (error: unknown) => void = () => {},
  ) {
    const channel = updateChannel(version);
    this.legacy = channel === 'stable' && version.startsWith('0.1.') && lt(version, migration.base);
    this.installedChannel = this.legacy ? 'rc' : channel;
    this.state = {
      phase: 'idle',
      currentVersion: version,
      channel: this.installedChannel ?? 'stable',
      message: t('unchecked'),
      releaseUrl: `${desktopApi}/changelog`,
    };
  }
  check(channel = this.installedChannel): Promise<UpdateState> {
    if (channel !== this.installedChannel) return Promise.reject(new Error(t('invalidChannel')));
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
  recordLaunch(result: ClientUpdateResult) {
    this.publish({ lastAttempt: result });
  }
  setActivity(activity?: UpdateState['activity']) {
    this.publish({ activity, lastAttempt: undefined });
  }
  failActivity() {
    const { activity, currentVersion } = this.state;
    if (!activity) return;
    const targetVersion = activity.version;
    const [stage, key] = (
      {
        metadata: ['preparation', 'preparationIncomplete'],
        downloading: ['download', 'downloadIncomplete'],
        verifying: ['verification', 'verificationIncomplete'],
        preparing: ['preparation', 'preparationIncomplete'],
        ready: ['preparation', 'preparationIncomplete'],
        installing: ['handoff', 'handoffIncomplete'],
      } as const
    )[activity.phase];
    this.publish({
      activity: stage === 'handoff' ? { phase: 'ready', version: targetVersion } : undefined,
      lastAttempt: {
        stage,
        currentVersion,
        targetVersion,
        message: t(key, { current: currentVersion, target: targetVersion }),
      },
    });
  }
  private async metadata(query: URLSearchParams) {
    const response = await this.fetcher(`${desktopApi}/updates?${query}`, {
      headers: {
        Accept: 'application/json',
        'User-Agent': 'portal-desktop',
      },
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(12_000),
    });
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {});
      throw new UpdateServiceError(response.status);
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
        // The desktop API includes up to 500 KB of release notes.
        if (length > 1_048_576) throw new Error('Update metadata too large');
        chunks.push(next.value);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    return JSON.parse(Buffer.concat(chunks).toString());
  }
  private async checkOnce() {
    this.source = undefined;
    this.publish({
      phase: 'checking',
      latestVersion: undefined,
      message: t('checking'),
      releaseUrl: `${desktopApi}/changelog`,
    });
    try {
      const channel = this.installedChannel;
      if (!channel) throw new Error('Invalid installed client version');
      if (!(
        (this.platform === 'darwin' && ['arm64', 'x64'].includes(this.arch)) ||
        (this.platform === 'win32' && this.arch === 'x64')
      ))
        return this.publish({ phase: 'unavailable', message: t('platformUnsupported') });
      const query = new URLSearchParams({
        platform: this.platform,
        arch: this.arch,
        current_version: this.version,
        channel,
      });
      const data = await this.metadata(query);
      if (typeof data?.update_available !== 'boolean') throw new Error('Missing update decision');
      if (!data.update_available) return this.publish({ phase: 'current', message: t('noUpdate') });
      const release = data.release;
      const version = release?.version;
      const targetChannel = updateChannel(version);
      if (
        !targetChannel ||
        (this.legacy && version !== migration.releaseVersion) ||
        release.channel !== targetChannel ||
        release.tag !== `v${version}` ||
        !gt(version, this.version)
      )
        throw new Error('Invalid desktop release version or channel');
      // Older service responses can suggest stable when a preview channel is empty.
      if (targetChannel !== channel) {
        if (targetChannel === 'stable')
          return this.publish({ phase: 'current', message: t('noUpdate') });
        throw new Error('Unexpected desktop update channel');
      }
      const asset = release.artifact;
      const expectedName = assetName(version, this.platform, this.arch);
      // The API can retain its historical asset keys during the rename.
      // Neither the remote filename nor a redirect becomes a local path.
      const legacyName = expectedName.replace(/^Being-/, 'portal-desktop-');
      if (
        !asset ||
        asset.platform !== this.platform ||
        asset.arch !== this.arch ||
        asset.kind !== (this.platform === 'darwin' ? 'archive' : 'installer') ||
        (asset.name !== expectedName && asset.name !== legacyName) ||
        !Number.isSafeInteger(asset.size) ||
        asset.size <= 0 ||
        asset.size > 1024 ** 3 ||
        typeof asset.sha256 !== 'string' ||
        !/^[a-f0-9]{64}$/.test(asset.sha256) ||
        typeof asset.asset_id !== 'string' ||
        !/^[A-Za-z0-9_-]+$/.test(asset.asset_id) ||
        asset.download_url !==
          `${desktopApi}/releases/${release.tag}/assets/${asset.asset_id}/download`
      )
        throw new Error('Invalid desktop release artifact');
      this.source = { downloadUrl: asset.download_url, size: asset.size, sha256: asset.sha256 };
      return this.publish({
        phase: 'available',
        latestVersion: version,
        message: t('available'),
        releaseUrl: `${desktopApi}/changelog/${release.tag}`,
      });
    } catch (error) {
      try {
        this.failed(error);
      } catch {
        // Diagnostics must not prevent retry.
      }
      return this.publish({ phase: 'unavailable', message: failureMessage(error) });
    }
  }
}
