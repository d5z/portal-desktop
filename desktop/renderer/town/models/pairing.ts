import { t } from '../../locales/town';
import { t as townText } from '../../../shared/locales/town';
import { liveStatusText } from '../../../shared/town/live-message';
import { errorText } from '../../shared/models/store';
import type { TownLiveState, TownAPI, TownResult } from '../../../shared/town/types';

export function needsTownPairing(result: Extract<TownResult, { ok: false }>) {
  return result.code === 'unpaired' || result.authReason === 'invalid';
}

/** Credentials and in-flight pairing belong to one dialog session. */
export class TownPairing {
  private revision = 0;
  open = false;
  busy = false;
  loading = false;
  manual = false;
  chatBeing = '';
  autoPairId?: string;
  configured = false;
  being = '';
  pairCode = '';
  token = '';
  private auth?: Pick<
    Awaited<ReturnType<TownAPI['townAuth']>>,
    'warning' | 'display' | 'restoring'
  >;
  private notice?:
    'automaticPairingCanceledBeingMayStill' | 'enterAPairingCodeManually' | 'deviceUnpaired';
  private failure?: { message: string } | 'enterTownCredentials' | 'cancelPairingFailed';

  get restoring() {
    return this.live()?.phase === 'restoring' || Boolean(this.auth?.restoring);
  }

  get canUnpair() {
    return this.restoring ? this.live()?.waitingFor === 'storage' : this.configured;
  }

  get status() {
    const live = this.live();
    if (live?.phase === 'restoring') return liveStatusText(live);
    if (this.auth?.restoring) return townText('restoringConnection');
    if (this.autoPairId) return t('pairingPending', { authChatBeing: this.chatBeing });
    if (this.notice) return t(this.notice);
    if (!this.auth) return '';
    if (this.auth.warning) return this.auth.warning;
    if (live?.phase === 'auth-error') return liveStatusText(live);
    if (!this.configured) return t('notPaired');
    const connection =
      live?.phase === 'connected'
        ? t('townConnected')
        : (live && liveStatusText(live)) || t('credentialsPending');
    const display = live?.display || this.auth.display;
    return display ? t('pairingSavedDisplay', { display }) + ' ' + connection : connection;
  }

  get error() {
    return typeof this.failure === 'string' ? t(this.failure) : (this.failure?.message ?? '');
  }

  clearError() {
    this.failure = undefined;
  }

  constructor(
    private api: Pick<
      TownAPI,
      'townAuth' | 'autoPairTown' | 'cancelTownPair' | 'pairTown' | 'saveTownToken'
    >,
    private changed: () => void,
    private live: () => TownLiveState | undefined,
    private onOpen: () => void,
    private onPaired: (clear: boolean) => Promise<void>,
  ) {}
  dispose() {
    ++this.revision;
    if (this.autoPairId) void this.api.cancelTownPair(this.autoPairId).catch(() => {});
    this.autoPairId = undefined;
    this.busy = this.loading = this.open = false;
    this.token = this.pairCode = '';
  }
  async show(summary = false) {
    this.onOpen();
    if (this.open) return;
    this.open = true;
    await this.load(summary);
  }
  refreshIdentity() {
    if (!this.open && !this.auth && !this.loading) return;
    if (this.live()?.phase === 'restoring') {
      const open = this.open;
      this.dispose();
      this.open = open;
    } else if (this.busy) return;
    void this.load(!this.open);
  }
  private async load(summary: boolean) {
    const revision = ++this.revision;
    this.loading = true;
    this.chatBeing = '';
    this.manual = this.configured = false;
    this.token = '';
    this.pairCode = '';
    this.clearError();
    this.auth = undefined;
    this.notice = undefined;
    this.being = '';
    this.changed();
    try {
      const state = await this.api.townAuth();
      if (revision !== this.revision) return;
      this.being = state.beingId || state.pairedBeingId || state.suggestedBeingId || '';
      this.chatBeing = state.chatBeing || '';
      this.manual = !this.chatBeing;
      this.configured = state.configured;
      if (summary && state.configured) this.open = false;
      this.auth = { display: state.display, warning: state.warning, restoring: state.restoring };
    } catch (error) {
      if (revision === this.revision) {
        this.failure = { message: errorText(error) };
        this.manual = true;
      }
    }
    if (revision !== this.revision) return;
    this.loading = false;
    this.changed();
  }
  async cancelAutoPair() {
    const id = this.autoPairId;
    const revision = this.revision;
    if (!id) return true;
    try {
      if (!(await this.api.cancelTownPair(id))) return false;
    } catch {
      if (revision !== this.revision) return false;
      this.failure = 'cancelPairingFailed';
      this.changed();
      return false;
    }
    if (revision !== this.revision) return false;
    this.autoPairId = undefined;
    ++this.revision;
    this.busy = false;
    this.clearError();
    this.notice = 'automaticPairingCanceledBeingMayStill';
    this.changed();
    return true;
  }
  async close() {
    if (this.busy && (!this.autoPairId || !(await this.cancelAutoPair()))) return;
    ++this.revision;
    this.loading = false;
    this.open = false;
    this.token = '';
    this.pairCode = '';
    this.changed();
  }
  private complete(clear: boolean) {
    this.configured = !clear;
    this.notice = clear ? 'deviceUnpaired' : undefined;
    this.auth = {};
    this.token = this.pairCode = '';
    this.open = this.busy = false;
    this.autoPairId = undefined;
    this.changed();
    return this.onPaired(clear);
  }
  async autoPair() {
    if (this.busy || this.loading || this.restoring) return;
    if (!this.chatBeing) {
      this.manual = true;
      this.changed();
      return;
    }
    const revision = ++this.revision;
    const id = crypto.randomUUID();
    this.autoPairId = id;
    this.busy = true;
    this.clearError();
    this.changed();
    try {
      await this.api.autoPairTown({ requestId: id, beingId: this.chatBeing });
      if (revision !== this.revision) return;
      await this.complete(false);
    } catch (error) {
      if (revision !== this.revision) return;
      this.manual = true;
      this.being = this.chatBeing;
      this.failure = { message: errorText(error) };
      this.notice = 'enterAPairingCodeManually';
    } finally {
      if (this.autoPairId === id) {
        this.autoPairId = undefined;
        this.busy = false;
        this.changed();
      }
    }
  }
  async saveToken(clear: boolean, pair = false) {
    if (this.busy || this.loading) return;
    if (clear && !pair ? !this.canUnpair : this.restoring) return;
    const revision = ++this.revision;
    this.busy = true;
    this.clearError();
    this.changed();
    try {
      if (pair)
        await this.api.pairTown({
          beingId: this.being.trim(),
          code: this.pairCode.trim(),
        });
      else {
        if (!clear && !this.token.trim()) {
          this.failure = 'enterTownCredentials';
          return;
        }
        await this.api.saveTownToken(clear ? '' : this.token.trim());
      }
      if (revision !== this.revision) return;
      await this.complete(clear);
    } catch (error) {
      if (revision === this.revision) this.failure = { message: errorText(error) };
    } finally {
      if (revision === this.revision) {
        this.busy = false;
        this.changed();
      }
    }
  }
}
