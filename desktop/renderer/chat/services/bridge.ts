import { TOWN_ENABLED } from '../../../shared/environment';
import { t } from '../../locales/chat-runtime';
import type { ChatLayout } from '../../shared/lib/chat-layout';
import { receiveShortcutBindings } from '../../shared/shortcuts';
import type { ChatRuntime, ChatState, ChatPanel } from '../models/chat';
import type { HistoryScope } from '../models/scenes';
import {
  SCENE_TASK_HISTORY_LIMIT,
  SCENE_TASK_STATUSES,
  sceneTaskCounts,
  type SceneTask,
} from '../../../shared/subagent/tasks';
import type { WorkTaskOverview } from '../../../shared/work/split';
import { validChatHistoryLimit } from '../../../shared/chat/history';
import { connectorContextChanged } from '../../../shared/home/connectors';
import { cachedHistoryEpoch, HistoryCache, type HistoryMessage } from '../history/history-cache';
import { localActivityHistory } from '../history/activity-history';
import { SceneHistoryStatuses } from '../history/scene-history-status';
import { applyPluginAppearance } from '../../shared/plugin-appearance';
import {
  CLIPBOARD_TEXT_MAX_LENGTH,
  type ChatEditCommand,
  type FloatingComposerPlacement,
} from '../../../shared/host/window';
import {
  normalizeDesktopTheme,
  dialoguePaletteForKey,
  beingThemeDraftPrompt,
  isBeingThemeDraft,
} from '../../../shared/theme';
import { applyDesktopTheme } from '../../shared/desktop-theme';
import { workDraftReference } from '../../shared/lib/navigation';
import type {
  ChatConnectorBatchItem,
  ChatConnectorBatchResult,
  ChatConnectorIconEntry,
  ChatConnectorAction,
  ChatConnectorCardState,
  ChatConnectorOperation,
} from '../../../shared/chat/connectors';

/** Source-checked desktop transport. It never reads or mutates rendered UI. */
export function createChatBridge(state: ChatState) {
  const revision = state.params.get('revision');
  const embedded = state.embedded;
  const historyEndpoint = state.params.get('history_scope') || location.origin;
  const historyScope = state.params.get('chat_cache_scope') || historyEndpoint;
  const historyEpoch = () => state.historyEpoch ?? cachedHistoryEpoch(historyScope);
  let activityCache: HistoryCache | undefined;
  let restartStatusScan: (() => void) | undefined;
  let sceneStatusScan: AbortController | undefined;
  let sceneHistoryStatuses: SceneHistoryStatuses | undefined;
  // The isolated frame can have either the packaged shell or the Vite shell as its parent.
  // Only bounded, non-secret UI observations cross this channel.
  const targetOrigin = state.desktop ? '*' : location.origin;
  const send = (data: Record<string, unknown>) => {
    if (state.host) state.host.notify(data);
    else if (embedded) parent.postMessage({ ...data, revision }, targetOrigin);
  };
  let draftPrefix = '',
    selectionRequest = 0,
    sbsRequest = 0,
    disposed = false;
  const waiting = new Map<string, () => void>();
  const edits = new Map<string, (ok: boolean) => void>();
  const subagentEnables = new Map<string, (ok: boolean) => void>();
  const connectorRequests = new Map<
    string,
    (reply?: { card?: ChatConnectorCardState | null; batch?: ChatConnectorBatchResult }) => void
  >();
  const connectorEvents = new EventTarget();
  let iconCatalog: Promise<ChatConnectorIconEntry[]> | undefined;
  let finishIconCatalog: ((icons: ChatConnectorIconEntry[]) => void) | undefined;
  function connectorIcons() {
    if (!embedded || !state.desktop || disposed) return Promise.resolve([]);
    return (iconCatalog ??= new Promise<ChatConnectorIconEntry[]>((resolve) => {
      const timer = setTimeout(() => finishIconCatalog?.([]), 30_000);
      finishIconCatalog = (icons) => {
        clearTimeout(timer);
        finishIconCatalog = undefined;
        resolve(icons);
      };
      send({ type: 'beings:chat-connector-icons' });
    }));
  }
  const subscribeConnectorCards = (listener: () => void) => {
    connectorEvents.addEventListener('refresh', listener);
    return () => connectorEvents.removeEventListener('refresh', listener);
  };
  function requestConnector(request: Record<string, unknown>) {
    if (!embedded || !state.desktop || disposed) return Promise.resolve(undefined);
    const id = crypto.randomUUID();
    return new Promise<
      { card?: ChatConnectorCardState | null; batch?: ChatConnectorBatchResult } | undefined
    >((resolve) => {
      const finish = (reply?: {
        card?: ChatConnectorCardState | null;
        batch?: ChatConnectorBatchResult;
      }) => {
        clearTimeout(timer);
        connectorRequests.delete(id);
        resolve(reply);
      };
      const timer = setTimeout(finish, 90_000);
      connectorRequests.set(id, finish);
      send({
        ...request,
        type: 'beings:chat-connector',
        id,
        sceneId: state.currentScene.sceneId ?? '',
      });
    });
  }
  async function connectorCard(action: ChatConnectorAction, operation: ChatConnectorOperation) {
    if (!embedded || !state.desktop || disposed) return null;
    return (await requestConnector({ action, operation }))?.card;
  }
  async function enableConnectorBatch(items: ChatConnectorBatchItem[]) {
    return (await requestConnector({ operation: 'enable-batch', items }))?.batch;
  }
  const decisionReplies = new Map<string, (error?: string) => void>();
  function submitWorkDecision(
    itemId: string,
    decision:
      | { kind: 'input'; requestId: string; planVersion?: string; answers: string[] }
      | { kind: 'delegate'; requestId: string }
      | { kind: 'answer'; questionId: string; action: string; answer?: string }
      | { kind: 'accept'; resultId: string; expectedVersion: number },
  ) {
    return new Promise<void>((resolve, reject) => {
      const id = crypto.randomUUID();
      const finish = (error?: string) => {
        clearTimeout(timer);
        decisionReplies.delete(id);
        if (error) reject(new Error(error));
        else resolve();
      };
      const timer = setTimeout(() => finish(t('saveUnconfirmedCheckProgressInWork')), 10000);
      decisionReplies.set(id, finish);
      send({
        type: 'beings:work-decision',
        id,
        itemId,
        sceneId: state.currentScene.sceneId,
        ...decision,
      });
    });
  }
  let workTitles: Promise<Record<string, string>> | undefined;
  let finishWorkTitles: ((titles: Record<string, string>) => void) | undefined;
  function loadWorkTitles(refresh = false) {
    if (!embedded || !state.desktop || disposed) return Promise.resolve({});
    if (refresh && !finishWorkTitles) workTitles = undefined;
    return (workTitles ??= new Promise((resolve) => {
      const timer = setTimeout(() => {
        finishWorkTitles?.({});
        workTitles = undefined;
      }, 3000);
      finishWorkTitles = (titles) => {
        clearTimeout(timer);
        finishWorkTitles = undefined;
        resolve(titles);
      };
      send({ type: 'beings:work-titles-request' });
    }));
  }
  function edit(command: ChatEditCommand): Promise<boolean> {
    if (!embedded || !state.desktop) return Promise.resolve(document.execCommand(command));
    if (disposed) return Promise.resolve(false);
    if (state.host) return state.host.actions.edit(command);
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        edits.delete(id);
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), 3000);
      edits.set(id, finish);
      send({ type: 'beings:chat-edit', id, command });
    });
  }
  let removeListener = () => {};
  let lastActivity: string | null | undefined;
  const publishActivity = () => {
    const origin = state.sbsStreamingOrigin || null;
    const phase = origin ? state.sbsActivityPhase || null : null;
    const activity = JSON.stringify([origin, phase]);
    if (disposed || activity === lastActivity) return;
    lastActivity = activity;
    send({ type: 'beings:sbs-activity', origin, phase });
  };
  const unsubscribeActivity = state.subscribe(publishActivity);
  async function copyText(text: string): Promise<void> {
    if (text.length > CLIPBOARD_TEXT_MAX_LENGTH) throw new Error(t('textTooLongToCopy'));
    if (!embedded || !state.desktop) return navigator.clipboard.writeText(text);
    if (disposed) throw new Error('Chat closed');
    if (state.host) return state.host.actions.copyText(text);
    const id = crypto.randomUUID();
    const ok = await new Promise<boolean>((resolve) => {
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        edits.delete(id);
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), 3000);
      edits.set(id, finish);
      send({ type: 'beings:chat-copy', id, text });
    });
    if (!ok) throw new Error('Copy failed');
  }
  function enableSubagent(): Promise<boolean> {
    if (!embedded || !state.desktop || disposed) return Promise.resolve(false);
    const id = crypto.randomUUID();
    return new Promise((resolve) => {
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        subagentEnables.delete(id);
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), 60000);
      subagentEnables.set(id, finish);
      send({ type: 'beings:subagent-enable', id });
    });
  }
  function onSbs(enabled: boolean) {
    ++sbsRequest;
    state.sbsKnown = true;
    send({ type: 'beings:sbs-state', enabled });
  }
  async function beforeSend(text: string) {
    if (!embedded || disposed) return;
    const id = crypto.randomUUID();
    const hasSceneDraft = Boolean(draftPrefix && text.startsWith(draftPrefix));
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        waiting.delete(id);
        resolve();
      };
      const timer = setTimeout(finish, 250);
      waiting.set(id, finish);
      send({ type: 'beings:scene-capture', id, hasSceneDraft });
    });
    return (ok: boolean) => {
      if (disposed) return;
      send({ type: 'beings:scene-result', id, hasSceneDraft, ok });
      if (hasSceneDraft && ok) draftPrefix = '';
    };
  }
  function start(
    runtime: ChatRuntime,
    ui: {
      floatingComposer?(name: string | null): void;
      floatingComposerPlacement?(placement: FloatingComposerPlacement): void;
      panel(value: ChatPanel, returnToSettings?: boolean): void;
      theme(value: 'light' | 'dark', palette?: ReturnType<typeof normalizeDesktopTheme>): void;
      reading(value: number, layout?: ChatLayout): void;
      topInset?(value: number): void;
      reasoning?(show: boolean): void;
      search(query: string): void;
      jump(id: string): void;
      reveal(seq: number, sceneId: string): void;
      focus(): void;
      scope(value: HistoryScope): void;
    },
    historyReady?: () => Promise<void>,
  ) {
    let selectingScene: Promise<void> | undefined;
    const refreshSbs = async () => {
      const request = ++sbsRequest;
      let enabled: boolean | undefined;
      try {
        enabled = await runtime.loadSbsState();
      } catch {
        /* Unknown state remains unknown. */
      }
      if (disposed || request !== sbsRequest) return;
      send(
        typeof enabled === 'boolean'
          ? { type: 'beings:sbs-state', enabled }
          : { type: 'beings:sbs-state', known: false },
      );
    };
    const receive = (event: MessageEvent) => {
      if (!state.host) {
        if (!embedded || event.source !== parent) return;
        // Development shell uses Vite's HTTP origin; packaged shell uses beings://desktop.
        if (!state.desktop && event.origin !== location.origin) return;
        if (
          state.desktop &&
          event.origin !== 'beings://desktop' &&
          !/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(event.origin)
        )
          return;
      }
      const data = event.data;
      if (!data || typeof data !== 'object' || (data.revision ?? null) !== revision) return;
      switch (data.type) {
        case 'beings:chat-connector-icons':
          finishIconCatalog?.(data.icons);
          return;
        case 'beings:chat-connector-result':
          if (typeof data.id === 'string')
            connectorRequests.get(data.id)?.(data.failed ? undefined : data);
          return;
        case 'beings:chat-connector-refresh':
          connectorEvents.dispatchEvent(new Event('refresh'));
          return;
        case 'beings:floating-composer-open':
          if (typeof data.name === 'string' && /^portal-composer-[a-f0-9-]{36}$/.test(data.name))
            ui.floatingComposer?.(data.name);
          return;
        case 'beings:floating-composer-placement':
          if (data.placement) ui.floatingComposerPlacement?.(data.placement);
          return;
        case 'beings:floating-composer-close':
          ui.floatingComposer?.(null);
          return;
        case 'beings:define-theme':
          if (!isBeingThemeDraft(state.draft, state.composer.themeDraftPrompt)) {
            state.composer.themeDraftPrompt = beingThemeDraftPrompt();
            state.appendDraft(state.composer.themeDraftPrompt);
          }
          requestAnimationFrame(() => ui.focus());
          return;
        case 'beings:focus-chat-composer':
          if (document.activeElement === document.body) ui.focus();
          return;
        case connectorContextChanged:
          window.dispatchEvent(new Event(connectorContextChanged));
          return;
        case 'beings:local-history-request': {
          if (
            data.endpoint !== historyEndpoint ||
            typeof data.id !== 'string' ||
            data.id.length > 64
          )
            return;
          const epoch = historyEpoch();
          if (activityCache && activityCache.epoch !== epoch) {
            activityCache.close();
            activityCache = undefined;
          }
          const cache = (activityCache ||= new HistoryCache(historyScope, epoch));
          const reply = {
            type: 'beings:local-history-result',
            id: data.id,
            endpoint: historyEndpoint,
          };
          void localActivityHistory(cache, state).then(
            (rows) => {
              if (disposed) return;
              if (cache !== activityCache || cache.epoch !== historyEpoch())
                send({ ...reply, ok: false });
              else send({ ...reply, rows, ok: true });
            },
            () => {
              if (!disposed) send({ ...reply, ok: false });
            },
          );
          return;
        }
        case 'beings:scene-history-status-request': {
          if (
            sceneStatusScan ||
            !Array.isArray(data.sceneIds) ||
            !data.sceneIds.length ||
            data.sceneIds.length > 500 ||
            !data.sceneIds.every(
              (id: unknown) => typeof id === 'string' && id.length > 0 && id.length <= 256,
            )
          )
            return;
          const ids = new Set<string>(data.sceneIds);
          restartStatusScan = () => {
            const { signal } = (sceneStatusScan = new AbortController());
            const statuses = (sceneHistoryStatuses = new SceneHistoryStatuses(ids, (activity) => {
              if (!signal.aborted) send({ type: 'beings:scene-history-status', activity });
            }));
            void Promise.all([selectingScene, historyReady?.()])
              .then(async () => {
                if (signal.aborted) return;
                await statuses.recover(
                  runtime.historySearchCache(),
                  (path, init) => runtime.request(path, init),
                  signal,
                );
              })
              .catch(() => {});
          };
          restartStatusScan();
          return;
        }
        case 'beings:history-limit':
          if (!validChatHistoryLimit(data.limit)) return;
          state.historyLimit = data.limit;
          state.changed();
          return;
        case 'beings:chat-refresh':
          if (typeof data.id !== 'string' || data.id.length > 64) return;
          void runtime.refreshHistory({ refreshName: true }).then(
            () => {
              if (!disposed)
                send({ type: 'beings:chat-refreshed', id: data.id, ok: !state.historyLoadFailed });
            },
            () => {
              if (!disposed) send({ type: 'beings:chat-refreshed', id: data.id, ok: false });
            },
          );
          return;
        case 'beings:scene-tasks':
          if (
            data.endpoint !== state.params.get('history_scope') ||
            !Array.isArray(data.tasks) ||
            !data.tasks.every(
              (task: unknown): task is SceneTask =>
                !!task &&
                typeof task === 'object' &&
                'id' in task &&
                typeof task.id === 'string' &&
                (!('parentTaskId' in task) || typeof task.parentTaskId === 'string') &&
                'sceneId' in task &&
                typeof task.sceneId === 'string' &&
                'createdAt' in task &&
                Number.isFinite(task.createdAt) &&
                (!('brief' in task) || typeof task.brief === 'string') &&
                (!('turns' in task) || Number.isSafeInteger(task.turns)) &&
                (!('session' in task) || typeof task.session === 'string') &&
                'status' in task &&
                SCENE_TASK_STATUSES.some((status) => status === task.status),
            ) ||
            data.tasks.length - sceneTaskCounts(data.tasks).active > SCENE_TASK_HISTORY_LIMIT
          )
            return;
          if (typeof data.subagentConfigured === 'boolean')
            state.subagentConfigured = data.subagentConfigured;
          if (typeof data.subagentEnabled === 'boolean')
            state.subagentEnabled = data.subagentEnabled;
          runtime.updateSceneTasks(data.tasks, data.subagentReady === true);
          return;
        case 'beings:permission-state':
          if (!['supervised', 'full-access'].includes(data.mode)) return;
          state.permissionMode = data.mode;
          state.permissionMenuOpen = data.open === true;
          state.changed();
          return;
        case 'beings:subagent-enable-result':
          if (typeof data.id === 'string') subagentEnables.get(data.id)?.(data.ok === true);
          return;
        case 'beings:chat-edit-result':
          if (typeof data.id === 'string') edits.get(data.id)?.(data.ok === true);
          return;
        case 'beings:session-select': {
          if (
            typeof data.scene?.scene_id !== 'string' ||
            typeof data.scene?.scene_meta?.scene_label !== 'string'
          )
            return;
          if (
            Array.isArray(data.scenes) &&
            data.scenes.length <= 500 &&
            data.scenes.every((scene: unknown) => {
              const value = scene as {
                scene_id?: unknown;
                scene_meta?: { scene_label?: unknown };
              } | null;
              return (
                typeof value?.scene_id === 'string' &&
                value.scene_id.length <= 256 &&
                typeof value.scene_meta?.scene_label === 'string' &&
                value.scene_meta.scene_label.length <= 128
              );
            })
          ) {
            state.sceneNames = Object.fromEntries(
              data.scenes.map(
                (scene: { scene_id: string; scene_meta: { scene_label: string } }) => [
                  scene.scene_id,
                  scene.scene_meta.scene_label,
                ],
              ),
            );
            state.changed();
          }
          draftPrefix = '';
          const request = ++selectionRequest;
          const sceneId = data.scene.scene_id;
          const current = () =>
            !disposed && request === selectionRequest && state.currentScene.sceneId === sceneId;
          selectingScene = runtime.selectScene(
            {
              sceneId,
              sceneLabel: data.scene.scene_meta.scene_label,
              // Only the main Web Home conversation owns legacy rows without a scene.
              strict: !(state.params.has('portal_session') && sceneId === state.mainSceneId),
            },
            data.scope === 'all' ? 'all' : 'current',
          );
          void selectingScene
            .then(async () => {
              if (!current()) return;
              send({ type: 'beings:history-scope-state', scope: state.historyScope });
              send({ type: 'beings:session-selected', sceneId: state.currentScene.sceneId });
              send({
                type: 'beings:scene-sbs-state',
                sceneId: state.currentScene.sceneId,
                show: state.showSbsMessages,
              });
              if (Number.isSafeInteger(data.historySeq) && data.historySeq > 0) {
                const ok = await runtime.loadHistoryTarget(data.historySeq, sceneId);
                if (!current()) return;
                if (ok) ui.reveal(data.historySeq, sceneId);
                else
                  send({
                    type: 'beings:history-target-result',
                    sceneId,
                    seq: data.historySeq,
                    ok: false,
                  });
              }
            })
            .catch(() => {
              if (current() && Number.isSafeInteger(data.historySeq))
                send({
                  type: 'beings:history-target-result',
                  sceneId,
                  seq: data.historySeq,
                  ok: false,
                });
            });
          return;
        }
        case 'beings:history-scope':
          if (!['current', 'all'].includes(data.scope)) return;
          ui.scope(data.scope);
          send({ type: 'beings:history-scope-state', scope: state.historyScope });
          return;
        case 'beings:history-scope-request':
          send({ type: 'beings:history-scope-state', scope: state.historyScope });
          return;
        case 'beings:scene-sbs':
          if (data.sceneId !== state.currentScene.sceneId || typeof data.show !== 'boolean') return;
          state.setShowSbsMessages(data.show);
          send({
            type: 'beings:scene-sbs-state',
            sceneId: state.currentScene.sceneId,
            show: state.showSbsMessages,
          });
          return;
        case 'beings:scene-sbs-request':
          send({
            type: 'beings:scene-sbs-state',
            sceneId: state.currentScene.sceneId,
            show: state.showSbsMessages,
          });
          return;
        case 'beings:sbs-toggle':
          void runtime
            .toggleSbs()
            .finally(refreshSbs)
            .catch(() => {});
          return;
        case 'beings:sbs-request':
          void refreshSbs();
          return;
        case 'beings:dsh-appearance': {
          if (!data.colors || typeof data.colors !== 'object') return;
          if (!state.host) applyPluginAppearance(data);
          if (data.theme === 'light' || data.theme === 'dark') ui.theme(data.theme);
          return;
        }
        case 'beings:display-name':
          if (
            !state.desktop &&
            revision &&
            typeof data.name === 'string' &&
            data.name.trim() &&
            data.name !== state.displayName
          ) {
            state.displayName = data.name;
            state.changed();
          }
          return;
        case 'beings:shortcut-bindings':
          if (!state.host) receiveShortcutBindings(data.bindings);
          return;
        case 'beings:appearance': {
          if (data.toastHost === true) {
            state.toastHosted = true;
            state.changed();
          }
          const palette =
            dialoguePaletteForKey(data.dialoguePreset, data.theme) ??
            normalizeDesktopTheme(data.palette);
          if ('palette' in data) {
            if (!state.host) applyDesktopTheme(palette);
            state.desktopThemeContext =
              palette && (data.theme === 'light' || data.theme === 'dark')
                ? {
                    variant: data.theme,
                    surface: palette.surface,
                    foreground: palette.foreground ?? palette.ink,
                    accent: palette.accent,
                  }
                : undefined;
          }
          if (data.theme === 'light' || data.theme === 'dark') ui.theme(data.theme, palette);
          return;
        }
        case 'beings:reasoning-display':
          if (typeof data.show === 'boolean') ui.reasoning?.(data.show);
          return;
        case 'beings:reading':
          if (
            Number.isInteger(data.size) &&
            data.size >= 13 &&
            data.size <= 21 &&
            (data.layout === undefined || data.layout === 'bubble' || data.layout === 'flow')
          )
            ui.reading(data.size, data.layout);
          return;
        case 'beings:chat-top-inset':
          if (Number.isFinite(data.value) && data.value >= 0 && data.value <= 128)
            ui.topInset?.(data.value);
          return;
        case 'beings:chat-action':
          if (data.action === 'model' && embedded && state.desktop) {
            send({ type: 'beings:model-settings' });
            return;
          }
          if (['model', 'being', 'privacy'].includes(data.action))
            ui.panel(data.action, data.returnToSettings === true);
          else if (data.action === 'close') ui.panel(null);
          return;
        case 'beings:search-request':
          ui.search(typeof data.query === 'string' ? data.query.slice(0, 500) : '');
          return;
        case 'beings:search-jump':
          if (typeof data.id === 'string') ui.jump(data.id);
          return;
        case 'beings:scene-captured':
          if (typeof data.id === 'string') waiting.get(data.id)?.();
          return;
        case 'beings:ui-examples-return': {
          if (
            data.text !== undefined &&
            (typeof data.text !== 'string' || data.text.length > 100000)
          )
            return;
          if (data.text?.trim()) {
            state.appendDraft(data.text);
          }
          requestAnimationFrame(() => ui.focus());
          return;
        }
        case 'beings:work-decision-result':
          if (
            typeof data.id === 'string' &&
            (data.error === undefined || typeof data.error === 'string')
          )
            decisionReplies.get(data.id)?.(data.error);
          return;
        case 'beings:work-splits':
          if (
            typeof data.sceneId !== 'string' ||
            (data.progress !== null &&
              (!Array.isArray(data.progress?.records) ||
                !Array.isArray(data.progress?.targets) ||
                !data.progress.targets.every(validTaskPreview) ||
                (data.progress.hiddenProjectSessionIds !== undefined &&
                  (!Array.isArray(data.progress.hiddenProjectSessionIds) ||
                    !data.progress.hiddenProjectSessionIds.every(
                      (id: unknown) => typeof id === 'string',
                    ))) ||
                (data.progress.subagentModels !== undefined &&
                  !validModelGroups(data.progress.subagentModels))))
          )
            return;
          state.workSplits = {
            sceneId: data.sceneId,
            progress:
              data.progress ||
              (state.workSplits?.sceneId === data.sceneId
                ? (state.workSplits?.progress ?? null)
                : null),
            unavailable: data.progress === null,
          };
          state.changed();
          return;
        case 'beings:work-provider':
          if (typeof data.active === 'boolean') state.workPluginActive = data.active;
          return;
        case 'beings:work-view': {
          if (typeof data.href !== 'string') return;
          const ref = workDraftReference(data.href);
          state.visibleWorkCommand =
            ref?.kind === 'project'
              ? `project.get id=${ref.id}`
              : ref?.kind === 'read'
                ? `${ref.id.startsWith('goal_') ? 'goal.get' : ref.id.startsWith('work_') ? 'task.get' : 'run.history'} id=${ref.id}`
                : '';
          return;
        }
        case 'beings:scene-draft': {
          if (
            typeof data.id !== 'string' ||
            typeof data.text !== 'string' ||
            data.text.length > 16000 ||
            typeof data.expiresAt !== 'number' ||
            Date.now() > data.expiresAt
          )
            return;
          const insert = () => {
            if (disposed || Date.now() > data.expiresAt) return;
            const append = data.reference === false && data.append === true;
            const previous = append ? state.draft.trimEnd() : '';
            const ok =
              (append || (!state.draft.trim() && !state.files.length)) &&
              (data.sceneId === undefined || data.sceneId === state.currentScene.sceneId);
            if (ok) {
              if (!previous)
                // i18n-ignore: Preserve the original quote boundary in restored drafts.
                draftPrefix =
                  data.reference === false ? '' : data.text.split('以下是引用内容：')[0];
              state.appendDraft(data.text);
              if (data.reference === false) requestAnimationFrame(() => ui.focus());
              else ui.focus();
            }
            send({
              type: 'beings:scene-draft-result',
              id: data.id,
              ok,
              ...(ok && previous && { appended: true }),
            });
          };
          if (
            data.reference === false &&
            data.sceneId !== state.currentScene.sceneId &&
            selectingScene
          )
            void selectingScene.then(insert, () =>
              send({ type: 'beings:scene-draft-result', id: data.id, ok: false }),
            );
          else insert();
          return;
        }
        case 'beings:work-titles-result':
          if (data.titles && typeof data.titles === 'object') finishWorkTitles?.(data.titles);
          return;
        case 'beings:town-reply': {
          if (
            !TOWN_ENABLED ||
            typeof data.id !== 'string' ||
            typeof data.text !== 'string' ||
            !data.text.trim() ||
            data.text.length > 33000 ||
            typeof data.expiresAt !== 'number' ||
            Date.now() > data.expiresAt
          )
            return;
          // This explicit action sends its own bounded text. Passing an empty
          // attachment list keeps any draft and pending files in the visible
          // composer untouched.
          void runtime.send(data.text, []);
          ui.focus();
          return;
        }
      }
    };
    removeListener();
    if (state.host) {
      state.host.receive = receive;
      // Desktop-only. Do not grant the generic frame message channel permission to send.
      state.host.sendWorkChoice = (sceneId, text, guide) =>
        new Promise<void>((resolve, reject) => {
          const fail = () => reject(new Error(t('deliveryUnconfirmedCheckHistory')));
          if (disposed || !sceneId || sceneId !== state.currentScene.sceneId) return fail();
          void runtime
            .send(text, [], {
              workChoice: guide,
              preserveComposer: true,
              intelligentUI: false,
              onAdmission: (accepted) => (accepted ? resolve() : fail()),
            })
            .catch(reject);
        });
    } else window.addEventListener('message', receive);
    // Native popover light-dismiss does not cross the sandboxed iframe boundary.
    // This message may only dismiss the shell menu; it cannot change permissions.
    const dismissPermissions = (event: PointerEvent) => {
      if (
        state.permissionMenuOpen &&
        !(event.target instanceof Element && event.target.closest('.permission-quick-trigger'))
      )
        send({ type: 'beings:permission-dismiss' });
    };
    const scrollPermissions = () => {
      if (state.permissionMenuOpen) send({ type: 'beings:permission-dismiss' });
    };
    window.addEventListener('pointerdown', dismissPermissions, true);
    window.addEventListener('scroll', scrollPermissions, true);
    removeListener = () => {
      if (state.host) {
        state.host.receive = undefined;
        state.host.sendWorkChoice = undefined;
      } else window.removeEventListener('message', receive);
      window.removeEventListener('pointerdown', dismissPermissions, true);
      window.removeEventListener('scroll', scrollPermissions, true);
    };
    void refreshSbs();
    publishActivity();
    send({ type: 'beings:appearance-request' });
    send({ type: 'beings:scene-tasks-request' });
    send({ type: 'beings:permission-state-request' });
  }
  return {
    send,
    resetHistoryStatuses: () => {
      if (disposed) return;
      activityCache?.close();
      activityCache = undefined;
      sceneHistoryStatuses?.reset();
      sceneStatusScan?.abort();
      restartStatusScan?.();
    },
    observeHistory: (rows: HistoryMessage[]) => sceneHistoryStatuses?.observe(rows),
    edit,
    copyText,
    loadWorkTitles,
    submitWorkDecision,
    enableSubagent,
    connectorCard,
    enableConnectorBatch,
    connectorIcons,
    subscribeConnectorCards,
    onSbs,
    beforeSend,
    start,
    dispose() {
      disposed = true;
      finishWorkTitles?.({});
      sceneStatusScan?.abort();
      activityCache?.close();
      unsubscribeActivity();
      removeListener();
      waiting.forEach((finish) => finish());
      waiting.clear();
      edits.forEach((finish) => finish(false));
      edits.clear();
      decisionReplies.forEach((finish) => finish(t('conversationClosed')));
      subagentEnables.forEach((finish) => finish(false));
      subagentEnables.clear();
      finishIconCatalog?.([]);
      connectorRequests.forEach((finish) => finish());
    },
  };
}
export type ChatBridge = ReturnType<typeof createChatBridge>;

function validTaskPreview(target: WorkTaskOverview) {
  if (typeof target?.id !== 'string') return false;
  const request = target.inputRequest;
  if (request !== undefined) {
    if (
      typeof request?.id !== 'string' ||
      !request.id ||
      (request.planVersion !== undefined && typeof request.planVersion !== 'string') ||
      !Array.isArray(request.questions) ||
      !request.questions.length ||
      request.questions.length > 8
    )
      return false;
    for (const question of request.questions) {
      if (typeof question?.prompt !== 'string' || !question.prompt.trim()) return false;
      const { options, descriptions, multiSelect } = question;
      if (
        !Array.isArray(options) ||
        options.length > 8 ||
        !options.every((option) => typeof option === 'string' && option.trim()) ||
        (descriptions !== undefined &&
          (!Array.isArray(descriptions) ||
            descriptions.length !== options.length ||
            !descriptions.every((value) => typeof value === 'string'))) ||
        (multiSelect !== undefined && typeof multiSelect !== 'boolean')
      )
        return false;
    }
  }
  const policy = target.execution?.runPolicy;
  if (
    policy !== undefined &&
    (typeof policy?.approvalPolicy !== 'string' ||
      (policy.inheritedFrom !== undefined && typeof policy.inheritedFrom !== 'string') ||
      !['manual', 'automatic', 'none'].includes(policy.reviewer) ||
      typeof policy.sandbox !== 'string' ||
      typeof policy.networkAccess !== 'boolean')
  )
    return false;
  const files = target.result?.files;
  return (
    files === undefined ||
    (Array.isArray(files) &&
      files.every(
        (file) =>
          typeof file?.path === 'string' &&
          typeof file.name === 'string' &&
          (file.source === undefined || typeof file.source === 'string'),
      ))
  );
}

function validModelGroups(value: unknown) {
  return (
    Array.isArray(value) &&
    value.every(
      (group) =>
        typeof group?.id === 'string' &&
        typeof group.name === 'string' &&
        Array.isArray(group.models) &&
        group.models.every(
          (model: { id: string; name: string; savedProvider?: string }) =>
            typeof model?.id === 'string' &&
            typeof model.name === 'string' &&
            (model.savedProvider === undefined || typeof model.savedProvider === 'string'),
        ),
    )
  );
}
