import { t } from '../../locales/town';
import { cacheTownData, shareTownData, record, list, type Data } from './data';
import { collectMentionNames } from './mentions';
import { needsTownPairing } from './pairing';
import type { TownActivity } from './activity';
import type { TownModel } from './town';

export class Firesides {
  constructor(
    private readonly town: Pick<
      TownModel,
      | 'api'
      | 'live'
      | 'selectedRing'
      | 'ringData'
      | 'ringMembers'
      | 'memberError'
      | 'memberLoading'
      | 'ringTitle'
      | 'refreshError'
      | 'detailLoading'
      | 'detailError'
      | 'scenes'
      | 'me'
      | 'updateLive'
      | 'firesideUnread'
      | 'mentionNames'
      | 'changed'
      | 'loadFireside'
      | 'waitForConnection'
    >,
    private readonly detailRequest: () => number,
    private readonly acknowledge: TownActivity['acknowledge'],
    private readonly keepAfterRefreshError: (message: string) => void,
  ) {}

  private memberRequest = 0;
  private roomCache = new Map<string, { data: Data; members?: Data[] }>();

  reset() {
    this.roomCache.clear();
  }
  restore(id: string) {
    const town = this.town;
    if (town.ringData?.id === id) return;
    const cached = this.roomCache.get(id);
    town.ringData = cached ? { id, data: cached.data } : null;
    town.ringMembers = cached?.members ? { id, members: cached.members } : null;
    town.memberError = '';
  }
  async load(id: string, title: string, refresh = false) {
    const town = this.town;
    const generation = this.detailRequest(),
      liveAtStart = town.live,
      changingRoom = town.selectedRing !== id;
    town.selectedRing = id;
    this.restore(id);
    town.ringTitle = title;
    town.refreshError = '';
    town.detailLoading = true;
    town.detailError = undefined;
    town.memberLoading = false;
    town.scenes.update({
      sceneId: `town:https://beings.town:fireside:${id}`,
      title: t('firesideTitle', { title }),
      identity: town.me,
      status: 'loading',
      selection: undefined,
      count: undefined,
      scope: t('loadingFiresideMessages'),
    });
    town.updateLive();
    try {
      const loadMessages =
        refresh || changingRoom || town.ringData?.id !== id || town.firesideUnread(id);
      const loadMembers = refresh || town.ringMembers?.id !== id;
      const messages = loadMessages
        ? town.api.town({ kind: 'fireside', id })
        : Promise.resolve(undefined);
      // Members have their own loading/error state and never gate the thread.
      if (loadMembers) void this.loadFiresideMembers(id);
      const result = await messages;
      if (generation !== this.detailRequest()) return;
      if (result) {
        if (!result.ok) {
          if (result.code === 'restoring') {
            town.waitForConnection(result.message);
            return;
          }
          if (town.ringData?.id === id) {
            this.keepAfterRefreshError(result.message);
            return;
          }
          town.detailError = {
            message: result.message,
            auth: needsTownPairing(result),
            retry: () => void town.loadFireside(id, title, true),
          };
          town.scenes.update({ status: 'error', scope: t('couldntLoadFiresideMessages') });
          return;
        }
        town.mentionNames = collectMentionNames(list(result.data, 'messages'), town.mentionNames);
        town.ringData = { id, data: shareTownData(town.ringData?.data, result.data) };
        cacheTownData(this.roomCache, id, {
          data: town.ringData.data,
          members: town.ringMembers?.id === id ? town.ringMembers.members : undefined,
        });
        this.acknowledge('firesides', liveAtStart, id);
      }
      town.scenes.update({ status: 'ready' });
    } catch {
      if (generation === this.detailRequest()) {
        if (town.ringData?.id === id) {
          this.keepAfterRefreshError(t('firesideLoadError'));
          return;
        }
        town.detailError = {
          message: t('firesideLoadError'),
          retry: () => void town.loadFireside(id, title, true),
        };
        town.scenes.update({ status: 'error', scope: t('couldntLoadFiresideMessages') });
      }
    } finally {
      if (generation === this.detailRequest()) {
        town.detailLoading = false;
        town.changed();
      }
    }
  }
  loadFiresideMembers = async (id: string) => {
    const town = this.town;
    const request = ++this.memberRequest,
      generation = this.detailRequest();
    const current = () => request === this.memberRequest && generation === this.detailRequest();
    town.memberLoading = true;
    town.memberError = '';
    town.changed();
    try {
      const result = await town.api.town({ kind: 'fireside-members', id });
      if (!current()) return;
      if (!result.ok) town.memberError = result.message;
      else if (!Array.isArray(result.data.members))
        town.memberError = t('townReturnedAnInvalidMemberList');
      else {
        const members = result.data.members.map(record);
        town.ringMembers = { id, members };
        const cached = this.roomCache.get(id);
        if (cached) cacheTownData(this.roomCache, id, { ...cached, members });
        town.mentionNames = collectMentionNames(members, town.mentionNames);
      }
    } catch {
      if (current()) town.memberError = t('couldntLoadMemberList');
    } finally {
      if (current()) {
        town.memberLoading = false;
        town.changed();
      }
    }
  };
}
