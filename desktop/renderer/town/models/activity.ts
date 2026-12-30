import { t } from '../../locales/town';
import { liveStatusText } from '../../../shared/town/live-message';
import { townDisplayName } from '../../../shared/town/identity';
import type { TownChannel, TownLiveState, TownQuery } from '../../../shared/town/types';
import { queryMail } from './feed';
import { definitions, isCatalogView } from './views';
import type { TownModel } from './town';

export class TownActivity {
  constructor(
    private readonly town: Pick<
      TownModel,
      | 'api'
      | 'changed'
      | 'live'
      | 'me'
      | 'view'
      | 'error'
      | 'pairing'
      | 'waitingForConnection'
      | 'requiresCredentials'
      | 'status'
      | 'scenes'
      | 'data'
      | 'ringData'
      | 'mentionNames'
      | 'detail'
      | 'load'
      | 'visible'
      | 'loading'
      | 'channel'
      | 'directId'
      | 'selectedRing'
      | 'tab'
    >,
    private readonly onLiveChange: () => void,
    private readonly resetIdentity: () => void,
    private readonly query: () => TownQuery,
    private readonly request: () => number,
  ) {}

  private identityRequest = 0;
  private pairedIdentity?: { beingId: string; display: string };
  private seen = { bonfire: 0, mail: 0, firesides: 0 };
  private seenFiresides = new Map<string, number>();
  private changedChannels = new Set<TownChannel>();
  private reconcileTimer?: ReturnType<typeof setTimeout>;
  private reconciling = false;

  start() {
    const town = this.town;
    let active = true;
    const stop = town.api.onTownLive((state) => this.receive(state));
    void town.api
      .townLive()
      .then((state) => {
        if (active) this.receive(state);
      })
      .catch(() => {});
    return () => {
      active = false;
      stop();
      this.cancelReconcile();
      this.identityRequest++;
    };
  }
  reset() {
    this.cancelReconcile();
    ++this.identityRequest;
    this.pairedIdentity = undefined;
    this.seen = { bonfire: 0, mail: 0, firesides: 0 };
    this.seenFiresides.clear();
    this.changedChannels.clear();
  }
  cancelReconcile() {
    clearTimeout(this.reconcileTimer);
  }
  unread = (name: TownChannel) => {
    const town = this.town;
    if (name === 'firesides' && Object.keys(town.live?.firesideVersions || {}).length) {
      const roomsChanged = Object.entries(town.live?.firesideVersions || {}).some(
        ([id, version]) => version > (this.seenFiresides.get(id) || 0),
      );
      return this.changedChannels.has(name) || roomsChanged;
    }
    return this.changedChannels.has(name) || (town.live?.versions[name] || 0) > this.seen[name];
  };
  firesideUnread = (id: string) => {
    const town = this.town;
    return (town.live?.firesideVersions?.[id] || 0) > (this.seenFiresides.get(id) || 0);
  };
  receive = (state: TownLiveState) => {
    const town = this.town;
    if (town.live && state.revision <= town.live.revision) return;
    const previous = town.live;
    const restoring = town.waitingForConnection || town.pairing.restoring;
    town.live = state;
    const identityChanged =
      state.phase !== 'auth-error' &&
      (previous
        ? previous.generation !== state.generation ||
          (previous.beingId && previous.beingId !== state.beingId)
        : restoring || state.phase === 'restoring');
    const rejected = state.phase === 'auth-error' && previous?.phase !== 'auth-error';
    if (identityChanged) {
      this.resetIdentity();
      town.pairing.refreshIdentity();
    }
    this.onLiveChange();
    if (rejected) {
      ++this.identityRequest;
      this.pairedIdentity = undefined;
      if (town.pairing.restoring) town.pairing.refreshIdentity();
      // Let an in-flight REST read decide whether the page is readable.
      if (!town.loading) this.showAuthError(state);
    }
    if (
      ['connecting', 'connected', 'reconnecting'].includes(state.phase) &&
      (state.phase !== previous?.phase ||
        state.generation !== previous?.generation ||
        state.beingId !== previous?.beingId ||
        state.sync !== previous?.sync)
    )
      void this.refreshPairedIdentity(state);
    const connected = state.phase === 'connected';
    const changedBeing = connected && town.me !== state.beingId;
    if (changedBeing) town.me = state.beingId || '';
    if (identityChanged || changedBeing || (connected && town.waitingForConnection)) {
      // A hello can arrive while the current page is loading. Only my-scrolls
      // needs the newly confirmed ID to construct its request.
      const pending = !identityChanged && town.loading && town.tab !== 'my-scrolls';
      if (!pending && definitions()[town.view]) void town.load();
    } else if (connected) {
      const channel = town.channel();
      if (
        state.sync !== previous?.sync ||
        (channel && state.versions[channel] !== previous?.versions[channel])
      )
        this.scheduleReconcile();
    }
    town.changed();
  };
  showAuthError(state: TownLiveState) {
    const town = this.town;
    town.waitingForConnection = false;
    // The live connection can lose authorization while a REST snapshot remains readable.
    const hasReadableData = Boolean(town.data || town.ringData || town.detail);
    if (!hasReadableData && !town.requiresCredentials) return;
    town.error = hasReadableData
      ? undefined
      : {
          get message() {
            return liveStatusText(state);
          },
          auth: state.issue?.kind === 'auth-error' && state.issue.authReason === 'invalid',
        };
    town.status = hasReadableData
      ? t('cachedContent', { message: liveStatusText(state) })
      : t('townAuthorizationRequired');
    town.scenes.update({
      status: hasReadableData ? 'ready' : 'error',
      scope: hasReadableData ? t('cachedConnection') : t('townAuthorizationMissing'),
    });
  }
  private async refreshPairedIdentity(state: TownLiveState) {
    const town = this.town;
    const request = ++this.identityRequest;
    try {
      // Read the existing local pairing metadata without opening the auth dialog.
      // Only the SSE hello confirms connection state and permission to send.
      const saved = await town.api.townAuth();
      if (
        request !== this.identityRequest ||
        town.live?.generation !== state.generation ||
        !['connecting', 'connected', 'reconnecting'].includes(town.live.phase)
      )
        return;
      const beingId = saved.pairedBeingId || '';
      const display = townDisplayName(saved.display, beingId);
      this.pairedIdentity =
        saved.configured &&
        beingId &&
        display &&
        (!town.live.beingId || town.live.beingId === beingId)
          ? { beingId, display }
          : undefined;
      town.changed();
    } catch {
      // Metadata failure must not change the connection or hide a known name.
    }
  }
  private scheduleReconcile() {
    const town = this.town;
    this.cancelReconcile();
    if (isCatalogView(town.view) && town.visible && !town.loading) {
      this.reconcileTimer = setTimeout(() => void town.load(true), 700);
      return;
    }
    if (town.channel()) this.reconcileTimer = setTimeout(() => void this.reconcile(), 700);
  }
  private async reconcile() {
    const town = this.town;
    if (this.reconciling) {
      this.scheduleReconcile();
      return;
    }
    const channel = town.channel(),
      generation = this.request(),
      identity = town.live?.generation;
    if (!channel || town.live?.phase !== 'connected') return;
    this.reconciling = true;
    try {
      const id = town.directId || town.selectedRing;
      const query: TownQuery =
        channel === 'firesides' && id
          ? { kind: 'fireside', id }
          : town.view === 'mail' && town.tab === 'all'
            ? { kind: 'inbox' }
            : this.query();
      const before = query.kind === 'fireside' ? town.ringData?.data : town.data;
      if (!before) return;
      const result =
        town.view === 'mail' && town.tab === 'all'
          ? await queryMail(town.api, 'all')
          : await town.api.town(query);
      if (generation !== this.request() || identity !== town.live?.generation || !result.ok) return;
      if (JSON.stringify(result.data.messages) !== JSON.stringify(before.messages))
        this.changedChannels.add(channel);
      town.changed();
    } catch {
      /* Keep the content being read until the next reconciliation. */
    } finally {
      this.reconciling = false;
    }
  }
  acknowledge = (
    channel: TownChannel | undefined,
    start: TownLiveState | undefined,
    firesideId?: string,
  ) => {
    const town = this.town;
    if (!channel || !start || start.generation !== town.live?.generation) return;
    this.seen[channel] = start.versions[channel];
    if (channel === 'firesides' && firesideId)
      this.seenFiresides.set(firesideId, start.firesideVersions?.[firesideId] || 0);
    this.changedChannels.delete(channel);
    town.changed();
  };
  get displayName() {
    const town = this.town;
    const beingId = town.live?.beingId || town.me;
    const saved =
      this.pairedIdentity &&
      (this.pairedIdentity.beingId === beingId ||
        (!beingId && (town.live?.phase === 'connecting' || town.live?.phase === 'reconnecting')))
        ? this.pairedIdentity.display
        : '';
    return (
      townDisplayName(town.live?.display, beingId) || town.mentionNames.get(beingId)?.name || saved
    );
  }
}
