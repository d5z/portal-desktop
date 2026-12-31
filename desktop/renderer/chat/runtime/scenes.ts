import { attachmentFetch, usesAttachmentGateway } from '../../shared/services/attachment-transport';
import { localAttachmentMessageId } from '../../../shared/chat/guide';
import { isActiveStream } from './recovery';
import { attachmentRequestSignal } from '../../../shared/files/attachments';
import { localeTag } from '../../../shared/i18n';
import { t } from '../../locales/chat-runtime';
import { isActiveTaskStatus } from '../../../shared/subagent/tasks';
import { attachmentTimeline } from '../attachments/services/timeline';
import {
  AttachmentMessages,
  type AttachmentMessage,
  attachmentMessageReader,
  releaseAttachmentMessageReader,
  messageReferences,
} from '../attachments/services/messages';
import { createTranscriptMemory } from '../history/transcript-memory';
import { createSceneOutbox } from './outbox';
import { ComposerDraftStore } from './draft-store';
import type { SceneSession } from './types';
import {
  inCurrentScene,
  messageScene,
  sceneTransitionNotice,
  type HistoryScope,
} from '../models/scenes';
import { type MessageScene } from '../../shared/models/chat-activity';
import type { ChatItem, ChatRuntime, ChatState, RuntimeOptions, Message } from '../models/chat';
import { workLaunchSession } from '../../../shared/work/view';

import type { createStreamRuntime } from './stream';
import type { ChatSceneActivity, SceneOutbox } from '../../../shared/chat/activity';

/** One Being coordinator; scene-local state is not a separate agent or breath. */
export function createSceneRuntime(
  state: ChatState,
  options: RuntimeOptions,
  createRuntime: typeof createStreamRuntime,
): ChatRuntime {
  const sessions = new Map<string | undefined, SceneSession>();
  const restoredHistory = new WeakSet<object>();
  const completedReplyCursors = new Map<string, number>();
  let selected: SceneSession,
    owner: SceneSession,
    disposed = false,
    counter = 0;
  let lastActivity = '';
  let historyRefreshes = 0;
  let initializing = true,
    sceneLoads = 0;
  function updateHistoryLoading() {
    if (disposed) return;
    state.historyLoading = initializing || sceneLoads > 0;
    state.changed();
  }
  let activityTimer: ReturnType<typeof setTimeout> | undefined;
  let activityInFlight = false,
    coordinatorStarted = false;
  async function requestActive() {
    const response = await owner.runtime.request('/api/stream/active', {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    const { status } = response;
    if (status === 204) return { status, active: null };
    if (!response.ok) return;
    const active: unknown = await response.json();
    if (isActiveStream(active)) return { status, active };
  }
  async function syncActivity() {
    if (disposed || activityInFlight) return;
    activityInFlight = true;
    const snapshots = [...sessions.values()].map(
      (session) => [session, session.runtime.captureActivity()] as const,
    );
    try {
      const observation = await requestActive();
      if (disposed || !observation) return;
      const { active, status } = observation;
      for (const [session, snapshot] of snapshots) {
        if (disposed) return;
        await session.runtime.reconcileActivity(active, snapshot, status);
      }
      if (disposed) return;
      if (active) owner.runtime.discoverActiveStream(active);
      // Short autonomous breaths may finish between polls; their history still
      // needs to appear without a focus change or manual refresh.
      await owner.runtime.reconcileHistory({ preserve: true });
      for (const session of sessions.values()) session.runtime.settleHistoryReply();
    } catch {
      /* A failed observation must not clear valid work. Retry below. */
    } finally {
      activityInFlight = false;
      if (!disposed) activityTimer = setTimeout(syncActivity, 10000);
    }
  }
  const pageLocation = typeof location === 'undefined' ? { search: '', origin: '' } : location;
  const params = state.params ?? new URLSearchParams(pageLocation.search);
  const attachmentEndpoint = params.get('history_scope') || pageLocation.origin;
  const cacheScope = params.get('chat_cache_scope') || attachmentEndpoint;
  // The Web shell verifies history_scope against the signed-in account. Only
  // the desktop host supplies a separate account-bound cache scope.
  const draftScope = state.desktop
    ? params.get('chat_cache_scope') || params.get('history_scope')
    : params.get('history_scope');
  const drafts =
    draftScope && 'indexedDB' in globalThis ? new ComposerDraftStore(draftScope) : undefined;
  const attachmentLifetime = new AbortController();
  const gatewayAttachments = usesAttachmentGateway(state.desktop, params);
  let attachmentPoll: ReturnType<typeof setTimeout> | undefined;
  let attachmentSyncing = false;
  function attachmentRequest(sceneId?: string, signal = attachmentLifetime.signal) {
    return (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      if (sceneId) headers.set('X-Portal-Scene-Id', sceneId);
      return attachmentFetch(attachmentEndpoint, path, {
        ...init,
        headers,
        signal: attachmentRequestSignal(
          path,
          init.method ?? 'GET',
          signal,
          attachmentLifetime.signal,
        ),
      });
    };
  }
  const messageViews = attachmentMessageReader(cacheScope, attachmentRequest());
  // Only warm metadata. Mounted cards share the reader's in-flight requests
  // and remain responsible for reporting failures and updating transfer state.
  const warming = new Set<string>();
  const queuedViews = new Set<string>();
  function warmViews() {
    for (const id of queuedViews) {
      if (disposed || warming.size >= 3) break;
      queuedViews.delete(id);
      if (warming.has(id) || messageViews.cache.has(id)) continue;
      warming.add(id);
      void messageViews
        .get(id)
        .catch(() => {})
        .finally(() => {
          warming.delete(id);
          warmViews();
        });
    }
  }
  let attachmentDiscoveryAt = 0,
    attachmentSyncPending = false;
  // History can replace a row or reconcile an echo in place. Key parsed footers
  // by the bubble, invalidating only user text that actually changed.
  const references = new WeakMap<Message, string[]>();
  let indexedItems: WeakRef<ChatItem[]> | undefined,
    indexedLength = 0;
  function onUserTextChanged(message: Message) {
    references.delete(message);
    indexedItems = undefined;
  }
  function attachmentIds(message: Message) {
    const cached = references.get(message);
    if (cached) return cached;
    const ids = messageReferences(message.text, message.attachmentRef);
    references.set(message, ids);
    return ids;
  }
  function applyViews(item: Message, views: AttachmentMessage[]) {
    item.attachmentViews = views;
    item.attachmentEndpoint = attachmentEndpoint;
    if (views[0].channel !== 'portal') item.label = views[0].channel;
    if (!item.sceneId) {
      item.sceneId = views[0].scene_id;
      item.sceneLabel = views[0].scene_label;
    }
  }
  const isTransferring = (view: AttachmentMessage) =>
    !['failed', 'cancelled'].includes(view.delivery_status) &&
    view.parts.some(
      (part) =>
        part.type === 'attachment' &&
        ['receiving', 'uploaded', 'parsing'].includes(part.parse_status),
    );
  const externallyActive = () =>
    state.items.flatMap((item) =>
      item.kind === 'message' && !item.queued && item.sceneId === state.currentScene.sceneId
        ? item.attachmentViews?.filter(isTransferring) || []
        : [],
    );
  async function syncAttachmentViews(discover = false) {
    if (!gatewayAttachments || disposed) return;
    if (attachmentSyncing) {
      attachmentSyncPending = true;
      return;
    }
    clearTimeout(attachmentPoll);
    attachmentSyncing = true;
    try {
      const discovered =
        discover && Date.now() - attachmentDiscoveryAt > 60000
          ? await messageViews.list().catch(() => [])
          : [];
      const repaired = discovered.length
        ? await owner.runtime.historySearchCache().repairedDocuments(discovered)
        : undefined;
      const pending = discovered.filter((view) => !repaired?.has(view.message_id));
      if (discover) attachmentDiscoveryAt = Date.now();
      const refreshIds = new Set(externallyActive().map((view) => view.message_id));
      if (disposed) return;
      for (const view of pending) {
        const represented = state.items.some(
          (item) =>
            item.kind === 'message' &&
            item.role === 'user' &&
            (item.attachmentViews?.some((v) => v.message_id === view.message_id) ||
              attachmentIds(item).includes(view.message_id)),
        );
        if (!represented)
          state.items.push({
            kind: 'message',
            id: 'attachment-' + view.message_id,
            role: 'user',
            text: '',
            streaming: false,
            timestamp: new Date(view.created_at * 1000).toLocaleTimeString(localeTag),
            createdAt: view.created_at * 1000,
            label: view.channel === 'portal' ? 'you' : view.channel,
            consecutive: false,
            sceneId: view.scene_id,
            sceneLabel: view.scene_label,
            attachmentViews: [view],
            attachmentEndpoint,
          });
      }
      state.items = attachmentTimeline(state.items);
      // Prefetch only reads metadata. Reconcile delivery status for the latest
      // question, pending deliveries and live transfers even when unmounted.
      const latest = state.items.findLast(
        (item) =>
          item.kind === 'message' &&
          item.role === 'user' &&
          !item.queued &&
          inCurrentScene(item, state.currentScene),
      );
      const pendingViews = new Map(pending.map((view) => [view.message_id, view]));
      const confirmed = new Set<string>();
      for (const item of state.items) {
        if (item.kind !== 'message' || item.role !== 'user') continue;
        const ids = attachmentIds(item);
        const wanted = ids.length ? ids : item.attachmentViews?.map((v) => v.message_id) || [];
        if (!wanted.length) continue;
        const current = item.attachmentViews;
        if (item !== latest && !current?.length && !wanted.some((id) => pendingViews.has(id)))
          continue;
        if (
          current?.length === wanted.length &&
          current.every(
            (view, index) =>
              view.delivery_status === 'accepted' &&
              view.message_id === wanted[index] &&
              !refreshIds.has(view.message_id) &&
              !pendingViews.has(view.message_id),
          )
        ) {
          if (item.historySeq) for (const id of ids) confirmed.add(id);
          continue;
        }
        const views = await Promise.all(
          wanted.map((id) => pendingViews.get(id) ?? messageViews.get(id, refreshIds.has(id))),
        ).catch(() => null);
        if (!views || references.get(item) !== ids) continue;
        if (disposed) return;
        if (item.historySeq)
          for (let index = 0; index < views.length; index++) {
            const view = views[index];
            if (
              view.channel !== 'portal' ||
              view.delivery_status === 'accepted' ||
              view.delivery_status === 'cancelled' ||
              item.sceneId !== view.scene_id ||
              !sessions.has(view.scene_id)
            )
              continue;
            try {
              views[index] = await new AttachmentMessages(attachmentRequest(view.scene_id)).update(
                view.message_id,
                { delivery_status: 'accepted' },
              );
              messageViews.remember(views[index]);
            } catch {
              // A stale gateway status must not override the Heart receipt.
              views[index] = { ...view, delivery_status: 'accepted' };
            }
          }
        if (disposed) return;
        if (references.get(item) !== ids || !state.items.includes(item)) continue;
        applyViews(item, views);
        if (item.historySeq) for (const id of ids) confirmed.add(id);
      }
      if (confirmed.size)
        state.items = state.items.filter(
          (item) =>
            item.kind !== 'message' ||
            item.historySeq ||
            item.queued ||
            !item.attachmentViews?.some((view) => confirmed.has(view.message_id)),
        );

      await outbox.reconcile('attachments');
      publish();
    } catch {
      /* Unavailable service must not break ordinary chat/history. */
    } finally {
      attachmentSyncing = false;
      if (attachmentSyncPending) {
        attachmentSyncPending = false;
        void syncAttachmentViews();
      } else if (!disposed && externallyActive().length)
        attachmentPoll = setTimeout(() => void syncAttachmentViews(), 10000);
    }
  }

  const outbox = createSceneOutbox(state, {
    sessions,
    cacheScope,
    requestActive,
    publish,
    onUserTextChanged,
    attachmentIds,
    attachmentRequest,
    attachmentEndpoint,
    messageViews,
    gatewayAttachments,
    historyCache: () => owner.runtime.historySearchCache(),
  });
  const sceneStatus = (
    session: SceneSession,
    failures: Map<string, string[]>,
    counts?: SceneOutbox,
  ): ChatSceneActivity | null => {
    const status = session.runtime.sceneActivity();
    if (
      status &&
      ['queued', 'thinking', 'replying', 'working', 'waiting', 'reconnecting'].includes(status)
    )
      return status;
    // Portal gives Work runs and continuations a work-<launch UUID> session.
    // Their replies and progress are independent of the Being turn that launched them.
    const tasks = (state.sceneTasks || []).filter(
      (task) =>
        task.sceneId === session.local.currentScene.sceneId &&
        !workLaunchSession.test(task.session ?? ''),
    );
    if (tasks.some((task) => isActiveTaskStatus(task.status))) return 'working';
    const queuedStatus = counts?.queued ? 'queued' : counts?.failed ? 'send-failed' : status;
    if (status === 'error' || status === 'timeout' || status === 'stopped') return queuedStatus;
    // Creation order is not completion order: an earlier slow task can finish
    // after a stage reply for a later fast task. Inspect every pending result.
    // Refresh loses the live submission/confirmation timestamps. Recover the
    // latest turn from this scene's messages instead of reviving all old failures.
    const sceneId = session.local.currentScene.sceneId;
    const messages = tasks.length ? state.items || [] : [];
    const latestUser = messages.findLast(
      (item): item is Message =>
        item.kind === 'message' && item.sceneId === sceneId && !item.queued && item.role === 'user',
    );
    const submittedAt = Math.max(session.submittedAt || 0, latestUser?.createdAt || 0);
    const currentTasks = tasks.filter((task) => submittedAt && task.createdAt >= submittedAt);
    const finalReply = currentTasks.length
      ? messages.findLast(
          (item): item is Message =>
            item.kind === 'message' &&
            item.sceneId === sceneId &&
            !item.queued &&
            item.role === 'being' &&
            !item.streaming &&
            !item.interim &&
            (item.createdAt || 0) >= submittedAt,
        )
      : undefined;
    const repliedAt = Math.max(session.runtime.replyCompletedAt(), finalReply?.createdAt || 0);
    const failed = currentTasks.filter(
      (task) =>
        ['failed', 'interrupted', 'budget_exhausted', 'timeout'].includes(task.status) &&
        (!task.endedAt || task.endedAt > repliedAt),
    );
    const completed = currentTasks.filter(
      (task) => task.status === 'done' && (task.endedAt ?? 0) > repliedAt,
    );
    const callbacks = completed.filter(
      (task) => task.callback === 'failed' || task.callback === 'unconfirmed',
    );
    if (sceneId && (failed.length || callbacks.length)) {
      const pending = [...failed, ...callbacks].sort(
        (a, b) => (b.endedAt ?? b.createdAt) - (a.endedAt ?? a.createdAt),
      );
      failures.set(
        sceneId,
        pending.slice(0, 200).map((task) => task.id),
      );
      return failed.length ? 'task-failed' : 'callback-failed';
    }
    if (completed.some((task) => !task.callback || task.callback === 'pending')) return 'waiting';
    if (completed.some((task) => task.callback === 'sent')) return 'result-ready';
    return queuedStatus;
  };
  function publish() {
    if (disposed || !selected) return;

    outbox.updateQueueState(selected);
    Object.assign(state, selected.local);
    if (
      gatewayAttachments &&
      outbox.ready &&
      (indexedItems?.deref() !== state.items || indexedLength !== state.items.length)
    ) {
      state.items = attachmentTimeline(state.items);
      indexedItems = new WeakRef(state.items);
      indexedLength = state.items.length;
      let added = false;
      for (const item of state.items) {
        if (item.kind !== 'message' || item.role !== 'user' || references.has(item)) continue;
        if (
          attachmentIds(item).length ||
          (item.historySeq && localAttachmentMessageId.test(item.attachmentRef ?? ''))
        )
          added = true;
      }
      if (added) queueMicrotask(() => void syncAttachmentViews());
    }
    // Transcript scope never changes which scene the composer can stop.
    state.streaming = selected.runtime.isSceneStreaming();
    const autonomous = [...sessions.values()].find((session) =>
      session.runtime.activeAutonomousOrigin(),
    );
    state.sbsStreamingOrigin = autonomous?.runtime.activeAutonomousOrigin();
    state.sbsActivityPhase = autonomous?.runtime.autonomousPhase();
    const counts = outbox.counts();
    const failures = new Map<string, string[]>();
    const activity = Object.fromEntries(
      [...sessions.entries()].flatMap(([id, session]) => {
        if (!id) return [];
        const status = sceneStatus(session, failures, counts[id]);
        return status ? [[id, status]] : [];
      }),
    );
    const signature = JSON.stringify([activity, counts, [...failures]]);
    if (signature !== lastActivity) {
      lastActivity = signature;
      if (failures.size) options.onSceneActivity?.(activity, counts, Object.fromEntries(failures));
      else if (Object.keys(counts).length) options.onSceneActivity?.(activity, counts);
      else options.onSceneActivity?.(activity);
    }
    state.changed();

    outbox.scheduleDrain();
  }
  function sessionFor(scene: MessageScene): SceneSession {
    const existing = sessions.get(scene.sceneId);
    if (existing) return existing;
    const local: SceneSession['local'] = {
      currentScene: { ...scene },
      activeScene: { ...scene },
      composer: owner ? { text: '', intelligentUI: false } : state.composer,
      files: [],
      queued: 0,
      thinking: false,
      sendingMessageId: undefined,
      streaming: false,
      stopping: false,
      dotClass: state.dotClass,
    };
    const routed = new Set<SceneSession>();
    const proxy = new Proxy(state, {
      get(target, key, receiver) {
        if (key === 'changed') return publish;
        return Object.hasOwn(local, key)
          ? Reflect.get(local, key)
          : Reflect.get(target, key, receiver);
      },
      set(target, key, value, receiver) {
        return Object.hasOwn(local, key)
          ? Reflect.set(local, key, value)
          : Reflect.set(target, key, value, receiver);
      },
    });
    const runtime = createRuntime(proxy, {
      onUserTextChanged,
      ...options,
      drafts,
      onQueueReceipts: outbox.observeReceipts,
      nextId: () => ++counter,
      resolveDefaultScene(scene) {
        if (local.currentScene.sceneId || !scene.sceneId) return;
        // Resolve the existing room in place so replies carrying the new Loom
        // identity do not create a second, background session.
        sessions.delete(local.currentScene.sceneId);
        local.currentScene = { ...scene };
        local.activeScene = { ...scene };
        sessions.set(scene.sceneId, session);
        if (selected === session) state.currentScene = { ...scene };
      },
      prepareMessage(text) {
        // Track submission without changing the editable or locally rendered body.
        session.submittedAt = Date.now();
        return text;
      },
      transitionNotice(scene, sendOptions = {}) {
        const previous = [...state.items]
          .reverse()
          .find(
            (item) =>
              item !== sendOptions.queuedMessage &&
              item.kind === 'message' &&
              (item.role === 'user' || item.role === 'being') &&
              !item.queued,
          );
        return sceneTransitionNotice(scene, previous);
      },
      onConnection(next) {
        for (const other of sessions.values())
          if (other !== session) other.runtime.syncConnection(next);
        options.onConnection?.(next);
      },
      recoverScenes: async (details) => {
        if (session !== owner) return;
        await Promise.all(
          [...sessions.values()]
            .filter((s) => s !== owner)
            .map((s) => s.runtime.recoverConnection(details)),
        );
      },
      historyOwner: () => (owner && owner !== session ? owner.runtime : null),
      liveReplyIds() {
        const replies = new Set<string>();
        for (const { runtime } of sessions.values()) {
          const id = runtime.liveReplyId();
          if (id) replies.add(id);
        }
        return replies;
      },
      onHistoryEpochChanged() {
        // Inactive scenes keep their own drafts and one-message edit choices.
        for (const { local } of sessions.values()) local.composer.intelligentUI = false;
        options.onHistoryEpochChanged?.();
      },
      selectedScene: () => state.currentScene,
      restoredHistory,
      completedReplyCursors,
      pauseQueue: outbox.pauseQueue,
      onStopMarker(marker) {
        for (const target of sessions.values()) target.runtime.acceptStopMarker(marker);
      },
      routeEvent(type, data, settled, source, proactive = false) {
        if (!Object.hasOwn(data, 'scene_id')) return false;
        const scene = messageScene(data);
        if (
          scene.sceneId === local.currentScene.sceneId ||
          (scene.sceneId &&
            local.currentScene.legacySceneId &&
            inCurrentScene(scene, local.currentScene))
        )
          return false;
        const target = sessionFor(scene);
        routed.add(target);
        target.runtime.acceptSceneEvent(type, data, settled, source, proactive, runtime.streamId);
        return true;
      },
      finishRoutes() {
        for (const target of routed) target.runtime.finishRoutedStream();
        routed.clear();
      },
      routeReplay(data) {
        if (
          data.stream_id &&
          [...sessions.values()].some((s) => s !== session && s.runtime.hasStream(data.stream_id))
        )
          return true;
        if (!Object.hasOwn(data, 'scene_id')) return false;
        const scene = messageScene(data);
        if (
          scene.sceneId === local.currentScene.sceneId ||
          (scene.sceneId &&
            local.currentScene.legacySceneId &&
            inCurrentScene(scene, local.currentScene))
        )
          return false;
        sessionFor(scene).runtime.acceptReplay(data);
        return true;
      },
    });
    const session: SceneSession = { local, runtime };
    sessions.set(scene.sceneId, session);
    if (owner) runtime.syncConnection(state.connection);
    return session;
  }
  owner = selected = sessionFor(state.currentScene);
  // The first stream owns shared storage, but its scene proxy keeps its own display settings.
  const transcript = createTranscriptMemory(state, owner.runtime);
  let selection = Promise.resolve();
  return {
    attachmentViewsLoaded(item, views) {
      if (
        disposed ||
        !gatewayAttachments ||
        !state.items.includes(item) ||
        item.attachmentViews?.length
      )
        return;
      const ids = attachmentIds(item);
      if (ids.length !== views.length || views.some((view, i) => view.message_id !== ids[i]))
        return;
      applyViews(item, views);
      publish();
      if (views.some((view) => view.delivery_status !== 'accepted' || isTransferring(view)))
        void syncAttachmentViews();
    },
    updateSceneTasks(tasks, subagentReady = state.subagentReady) {
      state.subagentReady = subagentReady === true;
      state.sceneTasks = tasks;
      for (const task of tasks)
        sessionFor({ sceneId: task.sceneId, sceneLabel: state.sceneNames?.[task.sceneId] || '' });
      publish();
    },
    async start() {
      if (coordinatorStarted || disposed) return;
      coordinatorStarted = true;
      try {
        await outbox.restore(sessionFor);
        if (disposed) return;
        await owner.runtime.start();
        if (disposed) return;
        await outbox.reconcile('startup');
      } catch {
        state.items.push({
          kind: 'message',
          id: `queue-error-${++counter}`,
          role: 'system',
          text: t('queueRecoveryFailed'),
          streaming: false,
          timestamp: '',
          label: 'system',
          consecutive: false,
          ...state.currentScene,
        });
        await owner.runtime.start();
      } finally {
        initializing = false;
        updateHistoryLoading();
      }
      publish();
      if (!disposed) activityTimer = setTimeout(syncActivity, 10000);
      if (!disposed && gatewayAttachments) void syncAttachmentViews(true);
    },

    send: (...args) => outbox.send(selected, ...args),
    selectScene(scene: MessageScene, scope: HistoryScope = 'current') {
      if (disposed) return Promise.resolve();
      // Keep cached seeds and the network reconciliation behind one scene load.
      // Count queued selections too, so an older request cannot dismiss loading.
      const loading = state.historyLoading || scene.sceneId !== state.currentScene.sceneId;
      if (loading) {
        sceneLoads++;
        state.historyLoading = true;
      }
      // Drafts and file reads belong to their scene. Only history shares a cursor.
      // Switch the send target with the title, even when an older read is pending.
      const next = sessionFor(scene);
      if (next !== selected) state.resetScroll++;
      selected = next;
      selected.local.currentScene = { ...scene };
      state.historyScope = scope;
      publish();
      selection = selection
        .catch(() => {})
        .then(async () => {
          if (disposed) return;
          if (scope === 'current') await owner.runtime.restoreSceneHistory(scene);
          if (disposed) return;
          // A scene selection shares the global history already checked at startup.
          await owner.runtime.syncHistoryCursor();
        })
        .finally(() => {
          if (loading) {
            sceneLoads--;
            updateHistoryLoading();
          }
        });
      return selection;
    },
    dispose() {
      disposed = true;
      transcript.dispose();
      attachmentLifetime.abort();
      releaseAttachmentMessageReader(cacheScope, messageViews);
      clearTimeout(attachmentPoll);

      clearTimeout(activityTimer);
      outbox.dispose();
      if (lastActivity) options.onSceneActivity?.({});
      for (const session of sessions.values()) session.runtime.dispose();
      drafts?.close();
    },
    async refreshHistory({ refreshName = false } = {}) {
      if (refreshName) void owner.runtime.refreshBeingStatus();
      historyRefreshes++;
      state.historyRefreshing = true;
      state.changed();
      try {
        if (state.historyScope === 'current')
          await owner.runtime.restoreSceneHistory(state.currentScene);
        if (disposed) return;
        await owner.runtime.refreshHistory();
        if (!disposed)
          for (const session of sessions.values()) session.runtime.settleHistoryReply();
      } finally {
        historyRefreshes--;
        if (!disposed) {
          state.historyRefreshing = historyRefreshes > 0;
          state.changed();
        }
      }
    },
    async refreshOnRegainedAttention() {
      await Promise.all([...sessions.values()].map((s) => s.runtime.refreshOnRegainedAttention()));
      await syncAttachmentViews(true);
    },
    async stopCurrentTurn() {
      const target = selected;
      if (target.local.stopping) return;

      const active = outbox.preparingMessage(target);
      if (!active) {
        if (!target.runtime.isSceneStreaming()) return;
        return target.runtime.stopCurrentTurn();
      }
      target.local.stopping = true;
      publish();
      try {
        await active.cancelQueued?.();
      } finally {
        target.local.stopping = false;
        publish();
      }
    },
    handleFiles: (files) => selected.runtime.handleFiles(files),
    removePending: (index) => selected.runtime.removePending(index),
    loadLlmConfig: () => owner.runtime.loadLlmConfig(),
    applyConfigChange: (patch) => owner.runtime.applyConfigChange(patch),
    toggleSbs: () => owner.runtime.toggleSbs(),
    loadSbsState: () => owner.runtime.loadSbsState(),
    request: (path, init) => owner.runtime.request(path, init),
    legacyHistoryAvailable: () => owner.runtime.legacyHistoryAvailable(),
    importLegacyHistory: () => owner.runtime.importLegacyHistory(),
    historySearchCache: () => owner.runtime.historySearchCache(),
    revealHistory: (rows) => owner.runtime.revealHistory(rows),
    observeTranscript(ids, following) {
      const stop = transcript.observeTranscript(ids, following);
      if (!gatewayAttachments) return stop;
      const nearby = new Set(ids);
      queuedViews.clear();
      for (const item of state.items) {
        if (
          item.kind !== 'message' ||
          item.role !== 'user' ||
          !item.historySeq ||
          item.archived ||
          item.attachmentViews?.length ||
          !nearby.has(item.id)
        )
          continue;
        for (const id of attachmentIds(item)) queuedViews.add(id);
      }
      warmViews();
      return () => {
        queuedViews.clear();
        stop();
      };
    },
    hydrateTranscript: transcript.hydrateTranscript,
    loadOlderHistory: transcript.loadOlderHistory,
    loadHistoryTarget: (...args) => owner.runtime.loadHistoryTarget(...args),
    rememberConnectorRecord: (...args) => owner.runtime.rememberConnectorRecord(...args),
  };
}
