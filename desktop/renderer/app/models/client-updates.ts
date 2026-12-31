import { t } from '../../locales/app';
import type { DesktopAPI } from '../../../shared/types';
import type { UpdateChannel, UpdateState } from '../../../shared/host/system';

type UpdateAPI = Pick<DesktopAPI, 'onUpdate' | 'updateState' | 'checkUpdates' | 'downloadUpdate'>;

export class ClientUpdates {
  constructor(
    private api: UpdateAPI,
    private changed: () => void,
    private toast: (error: unknown) => void,
  ) {}

  state?: UpdateState;
  checking?: UpdateChannel;
  private revision = 0;

  start() {
    let active = true;
    const initialRevision = this.revision;
    const receive = (state: UpdateState) => {
      const previous = this.state?.lastAttempt;
      this.state = state;
      if (state.lastAttempt?.stage === 'restart' && previous?.stage !== 'restart')
        this.toast(state.lastAttempt.message);
      this.changed();
    };
    const unsubscribe = this.api.onUpdate((state) => {
      if (!active) return;
      this.revision++;
      receive(state);
    });
    void this.api
      .updateState()
      .then((state) => {
        if (!active || this.revision !== initialRevision) return;
        receive(state);
      })
      .catch((error) => {
        if (active) this.toast(error);
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }

  async check(channel: UpdateChannel) {
    if (this.checking || this.state?.phase === 'checking' || this.state?.activity) return;
    this.checking = channel;
    ++this.revision;
    this.changed();
    try {
      const state = await this.api.checkUpdates(channel);
      if (!this.state?.activity) this.state = state;
      if (state.phase !== 'available') this.toast(state.message);
    } catch (error) {
      // An IPC rejection may arrive after the main process broadcast checking.
      // Release that UI state so a second click can retry without reloading.
      if (this.state?.phase === 'checking' && !this.state.activity) {
        this.state = {
          ...this.state,
          phase: 'unavailable',
          latestVersion: undefined,
          message: t('updateCheckFailed'),
        };
      }
      this.toast(error);
    } finally {
      this.checking = undefined;
      this.changed();
    }
  }
  async download() {
    if (
      this.checking ||
      this.state?.phase !== 'available' ||
      !this.state.latestVersion ||
      this.state.activity
    )
      return;
    const activity: NonNullable<UpdateState['activity']> = {
      phase: 'metadata',
      version: this.state.latestVersion,
    };
    this.state = { ...this.state, activity };
    this.changed();
    try {
      await this.api.downloadUpdate(activity.version);
    } catch (error) {
      this.toast(error);
    } finally {
      // Main-process progress replaces this immediate pending state.
      if (this.state?.activity === activity) {
        this.state = { ...this.state, activity: undefined };
        this.changed();
      }
    }
  }
}
