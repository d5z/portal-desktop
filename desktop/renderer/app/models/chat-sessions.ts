import type { HistoryScope } from '../../chat/models/scenes';
import { t } from '../../locales/app';
import type { DesktopAPI } from '../../../shared/types';
import type { AppModel } from './app';

export class ChatSessions {
  constructor(
    private readonly app: Pick<
      AppModel,
      | 'api'
      | 'changed'
      | 'homeOnly'
      | 'snapshot'
      | 'applySnapshot'
      | 'run'
      | 'navigate'
      | 'post'
      | 'chatSource'
      | 'chatHistoryScope'
      | 'sceneCreationEnabled'
      | 'chatHistoryScopeKnown'
      | 'chatLoading'
      | 'toast'
    >,
  ) {}

  private historyTarget?: { endpoint: string; sceneId: string; seq: number };
  private sessionChange = 0;
  start() {
    const app = this.app;
    const stop = app.api.onChatSessionsChanged?.((endpoint, open) => {
      if (app.homeOnly || app.snapshot?.settings.endpoint !== endpoint) return;
      const request = this.sessionChange;
      void app.run(async () => {
        const next = await app.api.snapshot();
        if (
          request !== this.sessionChange ||
          app.snapshot?.settings.endpoint !== endpoint ||
          next.settings.endpoint !== endpoint
        )
          return;
        const switched = next.chatScene?.scene_id !== app.snapshot.chatScene?.scene_id;
        app.applySnapshot(next, false, 'selection');
        if (open || switched) this.openCurrentSession();
        this.postCurrentSession();
      });
    });
    return () => {
      stop?.();
      this.reset();
    };
  }
  reset() {
    ++this.sessionChange;
    this.historyTarget = undefined;
  }
  finishHistoryTarget = (sceneId: string, seq: number, ok: boolean) => {
    const app = this.app;
    if (this.historyTarget?.sceneId !== sceneId || this.historyTarget.seq !== seq) return;
    this.historyTarget = undefined;
    if (!ok) app.toast(t('couldntLocateThisChatRefreshChat'));
  };
  changeChatSession = async (
    operation: Parameters<DesktopAPI['changeChatSession']>[0],
    value: string,
    historySeq?: number,
    options?: { keepView: boolean },
  ) => {
    const app = this.app;
    if (operation === 'create' && !app.sceneCreationEnabled)
      throw new Error(t('enableNewChatsInSettingsFirst'));
    const endpoint = app.snapshot?.settings.endpoint;
    if (!endpoint) throw new Error(t('connectABeingFirst'));
    const request = ++this.sessionChange;
    const next = await app.api.changeChatSession(operation, value, endpoint);
    if (app.snapshot?.settings.endpoint !== endpoint || request !== this.sessionChange) return;
    const keepCurrent =
      operation === 'delete' && next.chatScene?.scene_id === app.snapshot.chatScene?.scene_id;
    app.applySnapshot(next, false, 'selection');
    if (!keepCurrent) this.openCurrentSession(historySeq, options?.keepView);
    this.postCurrentSession();
  };
  private openCurrentSession(historySeq?: number, keepView = false) {
    const app = this.app;
    const { chatScene, chatSessions, settings } = app.snapshot!;
    this.historyTarget =
      chatScene && historySeq !== undefined && Number.isSafeInteger(historySeq) && historySeq > 0
        ? { endpoint: settings.endpoint, sceneId: chatScene.scene_id, seq: historySeq }
        : undefined;
    app.chatHistoryScope =
      !this.historyTarget && chatScene && chatScene.scene_id === chatSessions?.[0]?.scene_id
        ? 'all'
        : 'current';
    if (!keepView) app.navigate('chat');
  }
  postCurrentSession() {
    const app = this.app;
    if (app.chatSource && app.snapshot?.chatScene)
      app.post({
        type: 'beings:session-select',
        scene: app.snapshot.chatScene,
        scope: app.chatHistoryScope,
        scenes: app.snapshot.chatSessions,
        historySeq:
          this.historyTarget?.endpoint === app.snapshot.settings.endpoint &&
          this.historyTarget.sceneId === app.snapshot.chatScene.scene_id
            ? this.historyTarget.seq
            : undefined,
        revision: new URL(app.chatSource).searchParams.get('revision'),
      });
  }
  changeChatHistoryScope = (scope: HistoryScope) => {
    const app = this.app;
    if (
      !app.chatSource ||
      app.chatLoading ||
      !app.chatHistoryScopeKnown ||
      (scope === 'current' && !app.snapshot?.chatScene)
    )
      return;
    app.chatHistoryScope = scope;
    app.navigate('chat');
    app.post({
      type: 'beings:history-scope',
      scope,
      revision: new URL(app.chatSource).searchParams.get('revision'),
    });
  };
  get mainChatTarget() {
    const { snapshot, chatHistoryScope } = this.app;
    const main = snapshot?.chatSessions?.[0];
    return main && (main.scene_id !== snapshot?.chatScene?.scene_id || chatHistoryScope !== 'all')
      ? main.scene_id
      : undefined;
  }
  returnToMainChat = async () => {
    const app = this.app;
    app.navigate('chat');
    const target = this.mainChatTarget;
    if (target) await app.run(() => this.changeChatSession('select', target));
  };

  setChatHistoryScope = (scope: HistoryScope) => {
    this.app.chatHistoryScope = scope;
    this.app.chatHistoryScopeKnown = true;
    this.app.changed();
  };
}
