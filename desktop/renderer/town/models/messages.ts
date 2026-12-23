import { SCENE_DRAFT_MAX_LENGTH } from '../../shared/models/scene';
import { listSeparator } from '../../../shared/i18n';
import { t } from '../../locales/town';
import { errorText } from '../../shared/models/store';
import { validTownIdentity } from '../../../shared/town/identity';
import { t as townText } from '../../../shared/locales/town';
import type { TownPending, TownPost } from '../../../shared/town/types';
import { feedDraft, type FeedReply, type SendTarget } from './feed';
import type { TownModel } from './town';

export class TownMessages {
  constructor(
    private readonly town: Pick<
      TownModel,
      | 'api'
      | 'changed'
      | 'toast'
      | 'navigate'
      | 'scenes'
      | 'live'
      | 'channel'
      | 'view'
      | 'directId'
      | 'selectedRing'
      | 'ringTitle'
      | 'load'
      | 'sendBusy'
      | 'sendTarget'
      | 'sendError'
      | 'sendNotice'
      | 'sendOpen'
      | 'content'
      | 'recipient'
      | 'canAskBeing'
      | 'canAskBeingSend'
      | 'canSend'
    >,
    private readonly post: (data: unknown) => void,
  ) {}

  private pendingDraft?: { id: string; finish: (ok: boolean) => void };
  private drafts = new Map<string, { content: string; recipient: string }>();

  pendingPosts: TownPending[] = [];
  refreshPending = async (dismissId?: string) => {
    const town = this.town;
    const target = town.sendTarget;
    if (!target || !town.api.pendingTownPosts) return;
    const { beingId, generation } = target;
    try {
      const posts = await town.api.pendingTownPosts({ beingId, generation }, dismissId);
      if (town.sendTarget !== target) return;
      this.pendingPosts = posts.filter(({ input }) => input.kind === target.kind);
      town.changed();
    } catch (error) {
      if (town.sendTarget !== target) return;
      town.sendError = errorText(error);
      town.changed();
    }
  };

  reset() {
    this.pendingPosts = [];
    const town = this.town;
    this.pendingDraft?.finish(false);
    this.drafts.clear();
    town.sendTarget = undefined;
    town.sendNotice = '';
    town.sendError = '';
    town.content = '';
    town.recipient = '';
    town.sendOpen = false;
    town.sendBusy = false;
  }
  compose = (reply?: FeedReply, recipient?: string) => {
    const town = this.town;
    const live = town.live;
    if (
      recipient !== undefined &&
      (!validTownIdentity(recipient) || !recipient.startsWith('t_') || recipient === live?.beingId)
    )
      return;
    if (
      town.sendBusy ||
      live?.phase !== 'connected' ||
      !live.beingId ||
      (!town.channel() && recipient === undefined)
    )
      return;
    const kind =
      town.view === 'mail' || recipient !== undefined
        ? 'dm'
        : town.view === 'firesides'
          ? 'fireside'
          : 'bonfire';
    const firesideId = town.directId || town.selectedRing;
    if (kind === 'fireside' && !firesideId) return;
    const next: SendTarget = {
      kind,
      firesideId: kind === 'fireside' ? firesideId : undefined,
      generation: live.generation,
      beingId: live.beingId,
      ...(recipient ? { recipient } : {}),
      ...(reply ? { reply } : {}),
    };
    if (town.sendTarget)
      this.drafts.set(JSON.stringify(town.sendTarget), {
        content: town.content,
        recipient: town.recipient,
      });
    while (this.drafts.size > 20) this.drafts.delete(this.drafts.keys().next().value!);
    const draft = this.drafts.get(JSON.stringify(next));
    town.content = draft?.content || '';
    town.recipient =
      town.api.townSendReview && reply?.recipientIsName
        ? ''
        : draft?.recipient || recipient || reply?.recipient || '';
    town.sendTarget = next;
    this.pendingPosts = [];
    void this.refreshPending();
    town.sendError = '';
    town.sendNotice = '';
    town.sendOpen = true;
    town.changed();
  };
  receiveContactDraft = (message: Record<string, unknown>) => {
    if (
      message.type !== 'beings:scene-draft-result' ||
      !this.pendingDraft ||
      message.id !== this.pendingDraft.id
    )
      return false;
    this.pendingDraft.finish(message.ok === true);
    return true;
  };
  prepareContactDeclaration = async (name: string, note: string, townId: string) => {
    const town = this.town;
    const humanName = name.trim();
    if (!humanName || [...humanName].length > 60) throw new Error(t('companionNameLimit'));
    if ([...note].length > 200) throw new Error(t('limitTheNoteTo200Characters'));
    if (!town.canAskBeing) throw new Error(t('chatRequired'));
    if (!townId.startsWith('t_') || !validTownIdentity(townId) || townId !== town.live?.beingId)
      throw new Error(t('townIdentityChangedCloseAndReopen'));
    const text = t('registrationDraft', {
      townId,
      value: JSON.stringify({ human_name: humanName, note }),
    });
    await this.insertDraft(text);
    town.navigate('chat');
    town.toast(t('registrationRequestAddedToYourDraft'));
  };
  private async insertDraft(text: string) {
    const town = this.town;
    if (this.pendingDraft) throw new Error(t('registrationPending'));
    const endpoint = town.scenes.endpoint,
      generation = town.live?.generation;
    await new Promise<void>((resolve, reject) => {
      const id = crypto.randomUUID();
      const timer = setTimeout(() => finish(false), 3000);
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        this.pendingDraft = undefined;
        if (ok && endpoint === town.scenes.endpoint && generation === town.live?.generation)
          resolve();
        else reject(new Error(t('draftUnavailable')));
      };
      this.pendingDraft = { id, finish };
      this.post({ type: 'beings:scene-draft', id, text, expiresAt: Date.now() + 2500 });
    });
  }
  askBeing = async () => {
    const town = this.town;
    if (!town.canAskBeing) {
      town.toast(t('connectToYourBeingFirst'));
      return;
    }
    const target = town.sendTarget;
    if (!target || !town.canAskBeingSend) return;
    const review = town.api.townSendReview;
    const text = feedDraft(target, town.content, town.recipient, town.ringTitle, review);
    if (review) {
      if (town.sendBusy) return;
      town.sendBusy = true;
      town.sendError = '';
      town.changed();
      try {
        if (text.length > SCENE_DRAFT_MAX_LENGTH) throw new Error(t('shortenRequest'));
        await this.insertDraft(text);
        if (target !== town.sendTarget) return;
        town.sendOpen = false;
        town.navigate('chat');
      } catch (error) {
        if (target === town.sendTarget) town.sendError = errorText(error);
      } finally {
        if (target === town.sendTarget) {
          town.sendBusy = false;
          town.changed();
        }
      }
      return;
    }
    town.sendOpen = false;
    town.changed();
    town.navigate('chat');
    this.post({
      type: 'beings:town-reply',
      id: crypto.randomUUID(),
      text,
      expiresAt: Date.now() + 2500,
    });
  };
  send = async () => {
    const town = this.town;
    const target = town.sendTarget;
    if (!target || !town.canSend) return;
    if (target.generation !== town.live?.generation || target.beingId !== town.live.beingId) {
      town.sendError = t('townIdentityChangedReopenTheComposer');
      town.changed();
      return;
    }
    const input: TownPost =
      target.kind === 'dm'
        ? { kind: 'dm', content: town.content, recipient: town.recipient }
        : target.kind === 'fireside'
          ? {
              kind: 'fireside',
              content: town.content,
              firesideId: target.firesideId!,
            }
          : { kind: 'bonfire', content: town.content };
    if (target.reply)
      input.replyTo = input.kind === 'dm' ? String(target.reply.id) : Number(target.reply.id);
    town.sendBusy = true;
    town.sendError = '';
    town.sendNotice = '';
    town.changed();
    try {
      const result = await town.api.sendTown(input, {
        beingId: target.beingId,
        generation: target.generation,
      });
      if (target !== town.sendTarget) return;
      if (!result.ok) {
        town.sendError = result.message;
        return;
      }
      if (result.acceptedOnly) {
        town.sendNotice = townText('sendAccepted');
        return;
      }
      this.drafts.delete(JSON.stringify(target));
      town.content = '';
      town.sendNotice = result.warnings?.length
        ? t('sentButSomeMentionsCouldntBe', { value: result.warnings.join(listSeparator) })
        : '';
      town.sendOpen = Boolean(town.sendNotice);
      await town.load(true);
    } catch (error) {
      if (target === town.sendTarget) town.sendError = errorText(error);
    } finally {
      if (target === town.sendTarget) {
        town.sendBusy = false;
        void this.refreshPending();
        town.changed();
      }
    }
  };
}
