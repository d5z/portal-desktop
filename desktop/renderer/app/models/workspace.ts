import { t } from '../../locales/app';
import { Store } from '../../shared/models/store';
import {
  SceneStore,
  sceneExcerpt,
  type SceneView,
  type SceneObservation,
} from '../../shared/models/scene';
import type { Snapshot } from '../../../shared/types';
export class WorkspaceModel extends Store {
  readonly scenes = new SceneStore();
  open = false;
  draftRequest = '';
  private timer?: ReturnType<typeof setTimeout>;
  private online = false;
  private pending: SceneObservation | null = null;
  private frozen: SceneObservation | null = null;
  constructor(
    private navigate: (view: string) => void,
    private toast: (message: unknown) => void,
    private post: (data: unknown) => void,
    private hasFrame: () => boolean,
  ) {
    super();
  }
  start() {
    const reset = () => {
      this.open = false;
      this.frozen = null;
      this.pending = null;
      this.draftRequest = '';
      clearTimeout(this.timer);
      this.changed();
    };
    this.scenes.addEventListener('identity-reset', reset);
    this.scenes.addEventListener('change', this.changed);
    return () => {
      clearTimeout(this.timer);
      this.scenes.removeEventListener('identity-reset', reset);
      this.scenes.removeEventListener('change', this.changed);
    };
  }
  toggle(open = !this.open) {
    this.open = open;
    this.changed();
  }
  enter(view: string) {
    this.scenes.enter(view as SceneView);
    if (view === 'chat') this.connection(this.online);
    if (view === 'ui-examples')
      this.scenes.update({ status: 'ready', scope: t('exampleScene'), identity: '' });
    if (view === 'plugins')
      this.scenes.update({
        status: 'ready',
        scope: t('localPluginPageItsContentIsnt'),
        identity: '',
      });
    if (view === 'portal')
      this.scenes.update({
        status: 'ready',
        scope: t('localProcessAndLogViewerHeart'),
        identity: this.scenes.being,
      });
  }
  connection(online: boolean) {
    this.online = online;
    if (this.scenes.current.view === 'chat')
      this.scenes.update({
        status: online ? 'ready' : 'loading',
        scope: t('currentChatSceneMetadataHasntBeen'),
      });
  }
  snapshot(snapshot: Snapshot) {
    this.scenes.configure(snapshot.settings.being, snapshot.settings.endpoint);
    if (this.scenes.current.view === 'portal')
      this.scenes.update({
        status: 'ready',
        scope: t('localProcessAndLogViewerHeart'),
        identity: snapshot.settings.being,
      });
    this.changed();
  }
  clear() {
    this.scenes.reference = null;
    this.scenes.update({ selection: undefined });
    this.scenes.event(t('discussionSubjectCleared'));
    this.toggle(false);
  }
  returnToSource() {
    const ref = this.scenes.reference;
    if (ref) {
      this.navigate(ref.view);
      this.scenes.event(t('returnedToSource'), ref.title, t('quoteKeptAsItWasBefore'));
    }
  }
  frameLoaded() {
    this.frozen = null;
  }
  receive(message: Record<string, unknown>) {
    if (
      message.type === 'beings:scene-select' &&
      this.scenes.current.view === 'chat' &&
      typeof message.id === 'string' &&
      /^[a-zA-Z0-9-]{1,80}$/.test(message.id) &&
      typeof message.text === 'string' &&
      message.text.trim() &&
      message.text.length <= 2100 &&
      (message.role === 'user' || message.role === 'being')
    ) {
      const excerpt = sceneExcerpt(message.text.trim());
      this.scenes.select({
        id: `chat:${message.id}`,
        title: excerpt.split('\n')[0].slice(0, 60),
        author: message.role === 'user' ? t('you') : this.scenes.being,
        excerpt,
        private: true,
      });
      this.scenes.pin();
      this.toggle(true);
    }
    if (
      message.type === 'beings:scene-capture' &&
      typeof message.id === 'string' &&
      /^[a-zA-Z0-9-]{1,80}$/.test(message.id)
    ) {
      const old = this.scenes.reference;
      this.scenes.reference = message.hasSceneDraft && this.frozen ? this.frozen : null;
      this.scenes.capture(message.id);
      this.scenes.reference = old;
      this.changed();
      this.post({ type: 'beings:scene-captured', id: message.id });
    }
    if (message.type === 'beings:scene-result' && typeof message.id === 'string') {
      const envelope = this.scenes.envelopes.find((item) => item.messageId === message.id);
      if (!envelope) return;
      this.scenes.event(
        message.ok === true ? t('chatRequestAccepted') : t('chatRequestUnconfirmed'),
        envelope.environment.title,
        message.ok === true ? t('contextKeptLocally') : t('checkTheResultInChat'),
      );
      if (message.ok === true && message.hasSceneDraft) this.frozen = null;
    }
    if (
      message.type === 'beings:scene-draft-result' &&
      message.id === this.draftRequest &&
      this.draftRequest
    ) {
      clearTimeout(this.timer);
      this.draftRequest = '';
      if (message.ok) {
        const reference = this.pending?.selection;
        if (message.appended !== true) this.frozen = this.pending;
        this.pending = null;
        this.scenes.event(
          reference ? t('quoteAddedToYourDraft') : t('taskRequestAddedToYourDraft'),
          reference ? this.scenes.reference?.title : undefined,
          t('notSent'),
        );
        this.navigate('chat');
        this.toggle(false);
      } else {
        this.pending = null;
        this.toast(t('finishYourExistingDraftFirst'));
      }
      this.changed();
    }
  }
  compose(draft?: { text: string; sceneId: string; append?: boolean }) {
    if (this.draftRequest) return;
    const scene = draft
      ? null
      : this.scenes.reference ||
        (this.scenes.current.selection ? structuredClone(this.scenes.current) : null);
    const resource = scene?.selection;
    if (!draft && !resource) return;
    if (!this.scenes.being || !this.hasFrame()) {
      this.toast(t('connectToBeingChatFirst'));
      return;
    }
    let text = draft?.text;
    if (scene && resource) {
      // Choosing a quotation authorizes drafting it regardless of Town identity.
      this.scenes.reference = structuredClone(scene);
      const excerpt = resource.excerpt
        .split('\n')
        .map((line) => '> ' + line)
        .join('\n');
      text = resource.author
        ? t('readAuthorDraft', { title: scene.title, author: resource.author, excerpt })
        : t('readTogetherDraft', { title: scene.title, excerpt });
    }
    this.pending = structuredClone(scene);
    this.draftRequest = crypto.randomUUID();
    this.changed();
    this.post({
      type: 'beings:scene-draft',
      id: this.draftRequest,
      text,
      ...(draft && {
        sceneId: draft.sceneId,
        reference: false,
        ...(draft.append && { append: true }),
      }),
      expiresAt: Date.now() + 2500,
    });
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (this.draftRequest) {
        this.draftRequest = '';
        this.pending = null;
        this.changed();
        this.toast(t('chatIsntReadyTryAgainShortly'));
      }
    }, 3000);
  }
}
