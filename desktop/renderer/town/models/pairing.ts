import { t } from '../../locales/town';
import { errorText } from '../../shared/models/store';
import type { TownLiveState, TownAPI } from '../../../shared/town/types';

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
  status = '';
  error = '';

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
  async show() {
    this.onOpen();
    if (this.open) return;
    const revision = ++this.revision;
    this.open = true;
    this.loading = true;
    this.chatBeing = '';
    this.manual = this.configured = false;
    this.token = '';
    this.pairCode = '';
    this.error = '';
    this.status = '';
    this.being = '';
    this.changed();
    try {
      const state = await this.api.townAuth();
      if (revision !== this.revision) return;
      this.being = state.beingId || state.pairedBeingId || state.suggestedBeingId || '';
      this.chatBeing = state.chatBeing || '';
      this.manual = !this.chatBeing;
      this.configured = state.configured;
      const live = this.live();
      this.status =
        state.warning ||
        (state.configured
          ? [
              state.display ? t('pairingSavedDisplay', { display: state.display }) : '',
              live?.phase === 'connected'
                ? t('townConnected')
                : live?.message || t('credentialsPending'),
            ]
              .filter(Boolean)
              .join(' ')
          : t('notPaired'));
    } catch (error) {
      if (revision === this.revision) {
        this.error = errorText(error);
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
      this.error = t('cancelPairingFailed');
      this.changed();
      return false;
    }
    if (revision !== this.revision) return false;
    if (!this.open) return true;
    this.autoPairId = undefined;
    ++this.revision;
    this.busy = false;
    this.error = '';
    this.status = t('automaticPairingCanceledBeingMayStill');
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
    this.status = clear ? t('deviceUnpaired') : t('connectedToTown');
    this.token = this.pairCode = '';
    this.open = this.busy = false;
    this.autoPairId = undefined;
    return this.onPaired(clear);
  }
  async autoPair() {
    if (this.busy || this.loading) return;
    if (!this.chatBeing) {
      this.manual = true;
      this.changed();
      return;
    }
    const revision = ++this.revision;
    const id = crypto.randomUUID();
    this.autoPairId = id;
    this.busy = true;
    this.error = '';
    this.status = t('pairingPending', { authChatBeing: this.chatBeing });
    this.changed();
    try {
      await this.api.autoPairTown({ requestId: id, beingId: this.chatBeing });
      if (revision !== this.revision) return;
      await this.complete(false);
    } catch (error) {
      if (revision !== this.revision) return;
      this.manual = true;
      this.being = this.chatBeing;
      this.error = errorText(error);
      this.status = t('enterAPairingCodeManually');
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
    const revision = ++this.revision;
    this.busy = true;
    this.error = '';
    this.changed();
    try {
      if (pair)
        await this.api.pairTown({
          beingId: this.being.trim(),
          code: this.pairCode.trim(),
        });
      else {
        if (!clear && !this.token.trim()) throw new Error(t('enterTownCredentials'));
        await this.api.saveTownToken(clear ? '' : this.token.trim());
      }
      if (revision !== this.revision) return;
      await this.complete(clear);
    } catch (error) {
      if (revision === this.revision) this.error = errorText(error);
    } finally {
      if (revision === this.revision) {
        this.busy = false;
        this.changed();
      }
    }
  }
}
