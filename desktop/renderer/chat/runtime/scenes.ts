import { isActiveTaskStatus } from '../../../shared/subagent';
import {attachmentTimeline} from '../attachments/services/timeline';
import { prepareAttachments } from '../attachments/services/attachments';
import { AttachmentMessages, attachmentMessageReader, releaseAttachmentMessageReader, messageReferences, type AttachmentMessage } from '../attachments/services/messages';
import { SceneQueueStore } from "./queue";
import type { SavedSceneSend } from "./queue";
import { inCurrentScene, messageScene, stripSceneTransition, withSceneTransition, type HistoryScope, type MessageScene } from "../models/scenes";
import type { ChatItem, ChatRuntime, ChatSendOptions, ChatState, RuntimeOptions, Message } from "../models/chat";
import { workLaunchSession } from '../../../shared/work/view';

import type { createStreamRuntime, StreamRuntime } from './stream';
import type { ChatSceneActivity } from '../../../shared/chat-activity';

type SceneSession = {
  local: Pick<ChatState, 'currentScene' | 'activeScene' | 'composer' | 'files' | 'queued' | 'thinking' | 'streaming' | 'stopping' | 'dotClass'>;
  runtime: StreamRuntime;
  submittedAt?: number;
};
type QueueEntry = NonNullable<ReturnType<StreamRuntime['stageQueuedSend']>>;

/** One Being coordinator; scene-local state is not a separate agent or breath. */
export function createSceneRuntime(state: ChatState, options: RuntimeOptions, createRuntime: typeof createStreamRuntime): ChatRuntime {
  const sessions = new Map<string | undefined, SceneSession>();
  const restoredHistory = new WeakSet<object>();
  const completedReplyCursors = new Map<string, number>();
  let selected: SceneSession, owner: SceneSession, disposed = false, counter = 0;
  let lastActivity = "";
  let historyRefreshes = 0;
  let initializing = true, sceneLoads = 0;
  function updateHistoryLoading() {
    if (disposed) return;
    state.historyLoading = initializing || sceneLoads > 0;
    state.changed();
  }
  type QueuedSend = {
    session: SceneSession; entry: QueueEntry; saved: SavedSceneSend; controller: AbortController;
    persisted: boolean; claimed: boolean; cancelled: boolean; editing: boolean;
  };
  const sendQueue: QueuedSend[] = [];
  let drainScheduled = false, dispatching = false;
  let submission = Promise.resolve();
  let queueReady = false, drainTimer: ReturnType<typeof setTimeout> | undefined;
  let activityTimer: ReturnType<typeof setTimeout> | undefined;
  let activityInFlight = false, coordinatorStarted = false;
  async function syncActivity() {
    if (disposed || activityInFlight) return;
    activityInFlight = true;
    const snapshots = [...sessions.values()].map(session => [session, session.runtime.captureActivity()] as const);
    try {
      const response = await owner.runtime.request('/api/stream/active', {cache: 'no-store', signal: AbortSignal.timeout(8000)});
      if (disposed || (!response.ok && response.status !== 204)) return;
      const active = response.status === 204 ? null : await response.json();
      // Malformed/failed responses are not evidence that the server is idle.
      if (response.status !== 204 && (!active || typeof active.stream_id !== 'string' || !active.stream_id || typeof active.finished !== 'boolean')) return;
      if (disposed) return;
      for (const [session, snapshot] of snapshots) {
        if (disposed) return;
        await session.runtime.reconcileActivity(active, snapshot, response.status);
      }
      if (disposed) return;
      if (active) owner.runtime.discoverActiveStream(active);
      // Short autonomous breaths may finish between polls; their history still
      // needs to appear without a focus change or manual refresh.
      await owner.runtime.reconcileHistory({preserve: true});
      for (const session of sessions.values()) session.runtime.settleHistoryReply();
      publish();
    } catch { /* A failed observation must not clear valid work. Retry below. */ }
    finally {
      activityInFlight = false;
      if (!disposed) activityTimer = setTimeout(syncActivity, 10000);

    }
  }
  const pageLocation = typeof location === 'undefined' ? { search: '', origin: '' } : location;
  const params = new URLSearchParams(pageLocation.search);
  const attachmentEndpoint = params.get('history_scope') || pageLocation.origin;
  const queueStore = new SceneQueueStore(params.get('chat_cache_scope') || attachmentEndpoint);
  const attachmentLifetime = new AbortController();
  const desktopAttachments = typeof location !== 'undefined' && location.protocol === 'beings:' && !new URLSearchParams(location.search).has('home_session');
  let attachmentPoll: ReturnType<typeof setTimeout> | undefined;
  let attachmentSyncing = false;
  function attachmentRequest(sceneId?: string, signal = attachmentLifetime.signal) {
    return (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set('X-Portal-Being-Endpoint', attachmentEndpoint);
      if (sceneId) headers.set('X-Portal-Scene-Id', sceneId);
      return globalThis.fetch('beings://chat' + path, {...init, headers, signal: AbortSignal.any([signal, attachmentLifetime.signal, AbortSignal.timeout(path.startsWith('/api/attachments?') ? 330000 : 60000)])});
    };
  }
  const messageViews = attachmentMessageReader(attachmentEndpoint, attachmentRequest());
  let attachmentDiscoveryAt = 0, attachmentSyncPending = false;
  // History can replace a row or reconcile an echo in place. Key parsed footers
  // by the bubble, invalidating only user text that actually changed.
  const references = new WeakMap<Message, string[]>();
  let indexedItems: ChatItem[] | undefined, indexedLength = 0;
  function onUserTextChanged(message: Message) {
    references.delete(message);
    indexedItems = undefined;
  }
  function attachmentIds(message: Message) {
    const cached = references.get(message);
    if (cached) return cached;
    const ids = messageReferences(message.text);
    references.set(message, ids);
    return ids;
  }
  const externallyActive = () => state.items.flatMap(item => item.kind === 'message' && !item.queued &&
    item.sceneId === state.currentScene.sceneId ? item.attachmentViews || [] : []).filter(view =>
    !['failed','cancelled'].includes(view.delivery_status) && view.parts.some(part => part.type === 'attachment' && ['receiving','uploaded','parsing'].includes(part.parse_status)));
  async function syncAttachmentViews(discover=false) {
    if (!desktopAttachments || disposed) return;
    if (attachmentSyncing) { attachmentSyncPending = true; return; }
    clearTimeout(attachmentPoll);
    attachmentSyncing = true;
    try {
      const pending = discover && Date.now()-attachmentDiscoveryAt>60000 ? await messageViews.list().catch(()=>[]) : [];
      if(discover)attachmentDiscoveryAt=Date.now();
      const refreshIds=new Set(externallyActive().map(view => view.message_id));
      if (disposed) return;
      for (const view of pending) {
        const represented = state.items.some(item => item.kind === 'message' && item.role === 'user' &&
          (item.attachmentViews?.some(v => v.message_id === view.message_id) || attachmentIds(item).includes(view.message_id)));
        if (!represented) state.items.push({kind:'message', id:'attachment-' + view.message_id, role:'user', text:'', streaming:false,
          timestamp:new Date(view.created_at * 1000).toLocaleTimeString(), createdAt:view.created_at * 1000, label:view.channel === 'portal' ? 'you' : view.channel,
          consecutive:false, sceneId:view.scene_id, sceneLabel:view.scene_label, attachmentViews:[view], attachmentEndpoint});
      }
      state.items = attachmentTimeline(state.items);
      // Resolve accepted rows by stable history references, independently of pending.
      for (const item of [...state.items]) {
        if (item.kind !== 'message' || item.role !== 'user') continue;
        const ids = attachmentIds(item);
        const wanted = ids.length ? ids : item.attachmentViews?.map(v => v.message_id) || [];
        if (!wanted.length) continue;
        const views = await Promise.all(wanted.map(id => messageViews.get(id, !pending.some(view=>view.message_id===id) && refreshIds.has(id)))).catch(()=>null);
        if (!views || references.get(item) !== ids) continue;
        if (disposed) return;
        if (item.historySeq) for (let index = 0; index < views.length; index++) {
          const view = views[index];
          if (view.channel !== 'portal' || view.delivery_status === 'accepted' || view.delivery_status === 'cancelled' ||
              item.sceneId !== view.scene_id || !sessions.has(view.scene_id)) continue;
          try {
            views[index] = await new AttachmentMessages(attachmentRequest(view.scene_id)).update(view.message_id, {delivery_status:'accepted'});
            messageViews.cache.set(view.message_id, views[index]);
          } catch { /* History is retained even if the status update is unavailable. */ }
        }
        item.attachmentViews = views; item.attachmentEndpoint = attachmentEndpoint;
        if (views[0]?.channel !== 'portal') item.label = views[0].channel;
        if (!item.sceneId && views[0]) { item.sceneId = views[0].scene_id; item.sceneLabel = views[0].scene_label; }
        if (item.historySeq) {
          state.items = state.items.filter(other => other === item || other.kind !== 'message' || other.historySeq || other.queued ||
            !other.attachmentViews?.some(v => ids.includes(v.message_id)));
        }
      }
      for (const queued of [...sendQueue]) {
        if (!queued.saved.attachment || queued.claimed || !restoredSendWasAccepted(queued)) continue;
        detachQueued(queued);
        state.items = state.items.filter(item => item !== queued.entry.message || (item.kind === 'message' && !!item.historySeq));
        await queueStore.write(queued.saved.id);
      }
      publish();
    } catch { /* Unavailable service must not break ordinary chat/history. */ }
    finally {
      attachmentSyncing = false;
      if (attachmentSyncPending) {
        attachmentSyncPending = false;
        void syncAttachmentViews();
      } else if (!disposed && externallyActive().length) attachmentPoll = setTimeout(() => void syncAttachmentViews(), 10000);
    }
  }
  let queueStoreClosed = false;
  function closeQueueStore() {
    if (queueStoreClosed) return;
    queueStoreClosed = true;
    queueStore.close();
  }
  function retryDrain() {
    if (!disposed && !drainTimer) drainTimer = setTimeout(() => { drainTimer = undefined; scheduleDrain(); }, 2000);
  }
  function attachQueued(target: SceneSession, entry: QueueEntry, saved: SavedSceneSend, persisted = true): QueuedSend {
    const queued: QueuedSend = { session: target, entry, saved, persisted, claimed: false, cancelled: false, editing: false, controller: new AbortController() };
    if (saved.attachment?.messageId) entry.message.attachmentEndpoint = attachmentEndpoint;
    sendQueue.push(queued);
    entry.message.canInterruptQueued = persisted && saved.phase === "queued" && !saved.attachment;
    target.local.queued++;
    entry.message.queueNotice = saved.phase === 'sending' ? '发送状态待确认，请核对历史后移除待发记录' : undefined;
    entry.message.setQueuedEditing = (editing: boolean) => {
      if (editing && (queued.claimed || queued.cancelled || saved.phase !== 'queued' || !sendQueue.includes(queued))) return false;
      queued.editing = editing;
      if (!editing) scheduleDrain();
      return true;
    };
    entry.message.editQueued = async (text: string) => {
      if (queued.claimed || saved.phase !== 'queued' || saved.attachment || !sendQueue.includes(queued)) return false;
      queued.claimed = true;
      try {
        await queueStore.write({ ...saved, text });
        entry.text = entry.message.text = saved.text = text;
        onUserTextChanged(entry.message);
        queued.persisted = true;
        entry.message.queueNotice = undefined;
        entry.message.retry = undefined;
        return true;
      } catch {
        entry.message.queueNotice = '无法保存编辑，请重试';
        entry.message.queueNoticeTone = 'error';
        return false;
      } finally {
        queued.claimed = false;
        publish();
      }
    };
    entry.message.moveQueued = async (offset: number) => {
      const peers = sendQueue.filter(item => item.session === queued.session && item.saved.phase === 'queued' && !item.claimed);
      const destination = Math.max(0, Math.min(peers.length - 1, peers.indexOf(queued) + (offset < 0 ? -1 : 1)));
      await entry.message.reorderQueued?.(peers[destination]?.entry.message.id || '');
    };
    entry.message.reorderQueued = async (targetId: string) => {
      if (queued.claimed || saved.phase !== 'queued' || !sendQueue.includes(queued)) return;
      const current = sendQueue.indexOf(queued);
      const peers = sendQueue.filter(item => item.session === queued.session && item.saved.phase === 'queued' && !item.claimed);
      const peerIndex = peers.indexOf(queued), destination = peers.findIndex(item => item.entry.message.id === targetId);
      if (peerIndex < 0 || destination < 0) return;
      if (destination === peerIndex) return;
      const other = peers[destination];
      const movingDown = peerIndex < destination;
      sendQueue.splice(current, 1);
      const targetIndex = sendQueue.indexOf(other) + (movingDown ? 1 : 0);
      sendQueue.splice(targetIndex, 0, queued);
      // The composer derives its rows from state.items, so mirror the queue
      // order there while leaving history and other scenes untouched.
      const ordered = sendQueue.filter(item => item.session === queued.session).map(item => item.entry.message);
      const sceneQueueItems = new Set<ChatItem>(ordered);
      let cursor = 0;
      state.items = state.items.map(item => sceneQueueItems.has(item) ? ordered[cursor++] : item);
      try {
        await Promise.all(sendQueue.map((item, index) => { item.saved.order = index; return queueStore.write(item.saved); }));
        if (entry.message.queueNotice === '无法保存排序，请重试') entry.message.queueNotice = undefined;
        publish(); scheduleDrain();
      } catch { entry.message.queueNotice = '无法保存排序，请重试'; entry.message.queueNoticeTone = 'error'; publish(); }
    };
    entry.message.cancelQueued = async () => {
      if (queued.claimed && (!saved.attachment || saved.phase === 'sending')) return;
      queued.cancelled = true;
      queued.controller.abort();
      queued.claimed = true;
      // An uncertain send can only be removed locally; it may already be accepted.
      if (saved.attachment?.messageId && saved.phase !== 'sending') {
        try { await new AttachmentMessages(attachmentRequest(saved.scene.sceneId)).update(saved.attachment.messageId, {delivery_status:'cancelled'}); }
        catch { entry.message.queueNotice = '本地已取消；服务端状态尚未同步'; }
      }
      try { await queueStore.write(saved.id); }
      catch { queued.claimed = false; entry.message.queueNotice = '无法保存取消操作，请重试'; entry.message.queueNoticeTone = 'error'; publish(); return; }
      const index = sendQueue.indexOf(queued);
      if (index < 0) return;
      detachQueued(queued);
      state.items = state.items.filter(item => item !== entry.message);
      publish();
    };
    entry.message.interruptQueued = () => {
      submission = submission.then(async () => {
        if (disposed || queued.editing || queued.claimed || !sendQueue.includes(queued) || !queued.persisted || saved.phase !== 'queued' || saved.attachment) return;
        if ([...sessions.values()].some(other => other !== target && busy(other))) return;
        queued.claimed = true;
        try {
          saved.createdAt = Date.now();
          await queueStore.write({ ...saved, phase: 'sending' });
          if (disposed || [...sessions.values()].some(other => other !== target && busy(other))) { await queueStore.write(saved); return; }
          saved.phase = 'sending';
          detachQueued(queued, true);
          // The server's existing splice/yield path interrupts this scene with
          // the new input; do not stop a different scene's stream.
          void Promise.resolve(target.runtime.send(entry.text, entry.files, { ...entry.sendOptions, queuedMessage: entry.message }))
            .then(() => { if (!disposed) return queueStore.write(saved.id); })
            .catch(() => { /* Keep the durable uncertain record for reconciliation. */ });
        } catch {
          entry.message.queueNotice = '无法保存发送状态，请重试';
          entry.message.queueNoticeTone = 'error';
        } finally { queued.claimed = false; publish(); }
      });
      return submission;
    };
    return queued;
  }
  function detachQueued(queued: QueuedSend, sent = false) {
    const index = sendQueue.indexOf(queued);
    if (index < 0) return false;
    sendQueue.splice(index, 1);
    queued.session.local.queued = Math.max(0, queued.session.local.queued - 1);
    if (sent) {
      if (!queued.saved.attachment) {
        state.items = [...state.items.filter(item => item !== queued.entry.message), queued.entry.message];
        queued.entry.message.createdAt = queued.saved.createdAt;
      }
      queued.entry.message.queued = false;
      queued.entry.message.cancelQueued = undefined;
      queued.entry.message.interruptQueued = undefined;
      queued.entry.message.setQueuedEditing = undefined;
      queued.entry.message.queueNotice = undefined;
    }
    return true;
  }
  function restoredSendWasAccepted(queued: QueuedSend) {
    const messageId = queued.saved.attachment?.messageId;
    if (messageId) return state.items.some(item => item.kind === 'message' && item.role === 'user' && item.historySeq && attachmentIds(item).includes(messageId));
    if (queued.saved.phase !== 'sending') return false;
    const expected = stripSceneTransition(queued.saved.text || '').replace(/\r\n/g, '\n').trim();
    if (!expected) return false;
    return state.items.some(item => {
      if (item.kind !== 'message' || item.role !== 'user' || !item.historySeq || item === queued.entry.message) return false;
      const actual = stripSceneTransition(item.text || '').replace(/\r\n/g, '\n').trim();
      if (actual !== expected || !inCurrentScene(item, queued.saved.scene) || !inCurrentScene(queued.saved.scene, item)) return false;
      const sentAt = Number(queued.saved.createdAt), acceptedAt = Number(item.createdAt);
      return Number.isFinite(sentAt) && Number.isFinite(acceptedAt) && Math.abs(sentAt - acceptedAt) <= 2 * 60 * 1000;
    });
  }
  // Presentation also includes completed delegated tasks awaiting a summary.
  // Only runtime ownership can block sending; those ledger rows hold no stream.
  const busy = (session: SceneSession) => session.runtime.isBusy();
  async function queuedSave(next: QueuedSend) {
    if (next.cancelled) throw new DOMException('已取消附件发送', 'AbortError');
    await queueStore.write(next.saved);
  }
  function scheduleDrain() {
    if (disposed || !queueReady || drainTimer || drainScheduled || dispatching || !sendQueue.length) return;
    drainScheduled = true;
    queueMicrotask(async () => {
      drainScheduled = false;
      if (disposed || dispatching || [...sessions.values()].some(busy)) { retryDrain(); return; }
      const next = sendQueue.find(next => next.saved.phase !== 'failed');
      if (!next || next.editing || next.claimed || next.cancelled || next.session.local.stopping || ['sending','failed'].includes(next.saved.phase) || !next.persisted) return;
      next.claimed = true;
      dispatching = true;
      next.entry.message.queueNotice = undefined;
      publish();
      try {
        // Refresh can erase local activity flags; check the actual breath first.
        const response = await owner.runtime.request('/api/stream/active', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
        if (response.status !== 204) {
          if (!response.ok) { retryDrain(); return; }
          const active = await response.json();
          if (!active.finished && (!active.origin || active.origin === 'human')) { retryDrain(); return; }
        }
        if (disposed || next.cancelled || [...sessions.values()].some(busy)) { retryDrain(); return; }
        const transfer = next.saved.attachment;
        if (transfer) {
          next.saved.phase = 'preparing'; publish(); await queuedSave(next);
          const request = attachmentRequest(next.saved.scene.sceneId, next.controller.signal);
          const views = new AttachmentMessages(request);
          const save = () => queuedSave(next);
          const show = (view: AttachmentMessage) => {
            if (disposed) return;
            state.items = state.items.filter(item => item === next.entry.message || item.id !== 'attachment-' + view.message_id);
            messageViews.cache.set(view.message_id,view);
            next.entry.message.attachmentViews = [view]; next.entry.message.attachmentEndpoint = attachmentEndpoint;
            next.entry.message.queueNotice = undefined; publish();
          };
          const context = await prepareAttachments({key:next.saved.id, text:next.saved.text, files:next.saved.files,
            sceneId:next.saved.scene.sceneId!, sceneLabel:next.saved.scene.sceneLabel, transfer,
            request, signal:next.controller.signal, save, show, progress: (file, value) => {
              next.entry.message.attachmentUploads ||= next.saved.files.map(f => ({name:f.name,size:f.size,mime:f.type,blob:f.blob,progress:f.uploadProgress || (f.attachmentId ? {phase:'complete',loaded:f.size,total:f.size} : undefined)}));
              next.entry.message.attachmentUploads[next.saved.files.indexOf(file)].progress = value; publish();
            }});
          if (disposed || next.cancelled) return;
          // Another scene can start while parsing. Retain the prepared identifiers and wait.
          if ([...sessions.values()].some(busy)) { next.saved.phase = 'queued'; await save(); retryDrain(); return; }
          // Place the user bubble before send creates the wait/run row. Moving
          // it on acknowledgement would leave that row under the last reply.
          state.items = [...state.items.filter(item => item !== next.entry.message), next.entry.message];
          await next.session.runtime.send(next.entry.text || `[发送了 ${next.entry.files.length} 个文件]`, [], {
            ...next.entry.sendOptions, queuedMessage:next.entry.message, requestMessage:context,
            attachmentDelivery: async (status: 'sending' | 'accepted' | 'failed' | 'unknown') => {
              if (status === 'sending') {
                next.controller.signal.throwIfAborted();
                next.saved.phase = 'sending'; transfer.delivery = 'sending'; await save();
                show(await views.update(transfer.messageId!, {delivery_status:'sending'}));
                next.entry.message.queued = false;
              } else {
                transfer.delivery = status;
                if (status === 'accepted' || status === 'unknown') detachQueued(next, true);
                else { next.saved.phase = 'failed'; next.entry.message.queued = true; }
                try { await save(); }
                catch { next.entry.message.queueNotice = '发送状态尚未同步，请核对历史'; }
                // The Heart response owns the reply stream. A slow attachment
                // status write must not block reading SSE or starting catch-up.
                const sync = views.update(transfer.messageId!, {delivery_status:status}).then(show, () => {
                  if (disposed) return;
                  next.entry.message.queueNotice = '发送状态尚未同步，请核对历史';
                  publish();
                });
                if (status !== 'accepted') await sync;
              }
            },
          });
          if (!disposed && transfer.delivery === 'failed') throw new Error('附件消息未被接受，请重试或取消');
          if (!disposed && transfer.delivery === 'accepted') await queueStore.write(next.saved.id);
          else if (!disposed) {
            detachQueued(next, true);
            next.entry.message.queueNotice = '发送结果待确认，请核对历史；不会自动重发';
          }
          return;
        }
        next.saved.createdAt = Date.now();
        await queueStore.write({ ...next.saved, phase: 'sending' });
        next.saved.phase = 'sending';
        if (disposed || [...sessions.values()].some(busy)) {
          // Storage yields to other submissions. Recheck ownership before send
          // and restore the retryable row if another turn or disposal won.
          next.saved.phase = 'queued';
          try { await queueStore.write(next.saved); } catch { /* The next load keeps the conservative sending row. */ }
          retryDrain();
          return;
        }
        detachQueued(next, true);
        await next.session.runtime.send(next.entry.text, next.entry.files, { ...next.entry.sendOptions, queuedMessage: next.entry.message });
        // If refresh interrupts the request, retain the uncertain record instead
        // of risking a duplicate send on the next page load.
        if (!disposed) await queueStore.write(next.saved.id);
      } catch (error) {
        if (next.saved.attachment && !disposed && !next.cancelled) {
          next.saved.phase = next.saved.attachment.delivery === 'sending' || next.saved.attachment.delivery === 'unknown' ? 'sending' : 'failed';
          next.saved.error = error instanceof Error ? error.message : '附件处理失败';
          try { await queueStore.write(next.saved); } catch { /* Keep existing conservative checkpoint. */ }
          next.entry.message.queueNotice = next.saved.error;
          next.entry.message.retryLabel = '重试附件处理';
          if (next.saved.phase === 'failed') next.entry.message.retry = async () => {
            for (const file of next.saved.files) if (file.parseFailed) { file.jobId = undefined; file.forceParse = true; file.parseFailed = false; }
            next.saved.phase = 'queued'; next.saved.error = undefined; await queueStore.write(next.saved);
            next.entry.message.retry = undefined; next.entry.message.queueNotice = undefined; scheduleDrain(); publish();
          };
        } else if (sendQueue.includes(next)) {
          next.entry.message.queueNotice = '等待连接或本地存储恢复';
          next.entry.message.queueNoticeTone = 'neutral';
          retryDrain();
        }
      } finally {
        next.claimed = false;
        dispatching = false;
        if (disposed) closeQueueStore();
        publish();
      }
    });
  }
  const sceneStatus = (session: SceneSession): ChatSceneActivity | null => {
    const status = session.runtime.sceneActivity();
    const queued = sendQueue.some(next => next.session === session && next.saved.phase !== 'failed');
    const failed = sendQueue.some(next => next.session === session && next.saved.phase === 'failed');
    if (status && ["queued", "thinking", "replying", "working", "waiting", "reconnecting"].includes(status)) return status;
    // Portal gives Work runs and continuations a work-<launch UUID> session.
    // Their replies and progress are independent of the Being turn that launched them.
    const tasks = (state.sceneTasks || []).filter(task => task.sceneId === session.local.currentScene.sceneId && !workLaunchSession.test(task.session ?? ''));
    if (tasks.some(task => isActiveTaskStatus(task.status))) return 'working';
    if (status === 'error' || status === 'timeout' || status === 'stopped') return queued ? 'queued' : status;
    // Creation order is not completion order: an earlier slow task can finish
    // after a stage reply for a later fast task. Inspect every pending result.
    // Refresh loses the live submission/confirmation timestamps. Recover the
    // latest turn from this scene's messages instead of reviving all old failures.
    const sceneId = session.local.currentScene.sceneId;
    const messages = tasks.length ? state.items || [] : [];
    const latestUser = messages.findLast((item): item is Message => item.kind === 'message' &&
      item.sceneId === sceneId && !item.queued && item.role === 'user');
    const submittedAt = Math.max(session.submittedAt || 0, latestUser?.createdAt || 0);
    const currentTasks = tasks.filter(task => submittedAt && task.createdAt >= submittedAt);
    const finalReply = currentTasks.length ? messages.findLast((item): item is Message => item.kind === 'message' &&
      item.sceneId === sceneId && !item.queued && item.role === 'being' &&
      !item.streaming && !item.interim && (item.createdAt || 0) >= submittedAt) : undefined;
    const repliedAt = Math.max(session.runtime.replyCompletedAt(), finalReply?.createdAt || 0);
    if (currentTasks.some(task => ['failed','interrupted','budget_exhausted','timeout'].includes(task.status) &&
        (!task.endedAt || task.endedAt > repliedAt))) return 'task-failed';
    const completed = currentTasks.filter(task => task.status === 'done' && (task.endedAt ?? 0) > repliedAt);
    if (completed.some(task => task.callback === 'failed' || task.callback === 'unconfirmed')) return 'callback-failed';
    if (completed.some(task => !task.callback || task.callback === 'pending')) return 'waiting';
    if (completed.some(task => task.callback === 'sent')) return 'result-ready';
    return queued ? "queued" : failed ? "send-failed" : status;
  };
  function publish() {
    if (disposed || !selected) return;
    for (const queued of sendQueue) {
      const { saved, entry, claimed, persisted } = queued;
      entry.message.queuePhase = saved.phase;
      entry.message.queueBusy = claimed;
      entry.message.canInterruptQueued = persisted && !claimed && saved.phase === 'queued' && !saved.attachment;
    }
    Object.assign(state, selected.local);
    if (desktopAttachments && queueReady && (indexedItems !== state.items || indexedLength !== state.items.length)) {
      indexedItems = state.items = attachmentTimeline(state.items);
      indexedLength = indexedItems.length;
      let added = false;
      for (const item of indexedItems) {
        if (item.kind !== 'message' || item.role !== 'user' || references.has(item)) continue;
        if (attachmentIds(item).length) added = true;
      }
      if (added) queueMicrotask(() => void syncAttachmentViews());
    }
    // Transcript scope never changes which scene the composer can stop.
    state.streaming = selected.runtime.isSceneStreaming();
    const autonomous = [...sessions.values()].find(session => session.runtime.activeAutonomousOrigin());
    state.sbsStreamingOrigin = autonomous?.runtime.activeAutonomousOrigin();
    state.sbsActivityPhase = autonomous?.runtime.autonomousPhase();
    state.attachmentPending = sendQueue.some(next => next.session === selected && next.saved.phase === 'preparing' && !next.cancelled);
    state.sendWillQueue = sendQueue.some(next => next.saved.phase !== 'failed') || [...sessions.values()].some(busy);
    state.canInterruptQueue = ![...sessions.values()].some(session => session !== selected && busy(session));
    const activity = Object.fromEntries([...sessions.entries()].flatMap(([id, session]) => {
      const status = sceneStatus(session);
      return id && status ? [[id, status]] : [];
    }));
    const signature = JSON.stringify(activity);
    if (signature !== lastActivity) {
      lastActivity = signature;
      options.onSceneActivity?.(activity);
    }
    state.changed();
    scheduleDrain();
  }
  function sessionFor(scene: MessageScene): SceneSession {
    const existing = sessions.get(scene.sceneId);
    if (existing) return existing;
    const local: SceneSession['local'] = {
      currentScene: { ...scene }, activeScene: { ...scene },
      composer: owner ? { text: '', intelligentUI: false } : state.composer,
      files: [], queued: 0, thinking: false, streaming: false, stopping: false, dotClass: state.dotClass,
    };
    const routed = new Set<SceneSession>();
    const proxy = new Proxy(state, {
      get(target, key, receiver) {
        if (key === 'changed') return publish;
        return Object.hasOwn(local, key) ? Reflect.get(local, key) : Reflect.get(target, key, receiver);
      },
      set(target, key, value, receiver) {
        return Object.hasOwn(local, key) ? Reflect.set(local, key, value) : Reflect.set(target, key, value, receiver);
      },
    });
    const runtime = createRuntime(proxy, {
      onUserTextChanged,
      ...options,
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
      prepareRequestMessage(text, scene, sendOptions = {}) {
        const previous = [...state.items].reverse().find(item =>
          item !== sendOptions.queuedMessage && item.kind === "message" &&
          (item.role === "user" || item.role === "being") && !item.queued);
        return withSceneTransition(text, scene, previous);
      },
      onConnection(next) {
        for (const other of sessions.values()) if (other !== session) other.runtime.syncConnection(next);
        options.onConnection?.(next);
      },
      recoverScenes: async (details) => {
        if (session !== owner) return;
        await Promise.all([...sessions.values()].filter(s => s !== owner).map(s => s.runtime.recoverConnection(details)));
      },
      historyOwner: () => owner && owner !== session ? owner.runtime : null,
      selectedScene: () => state.currentScene,
      activeAutonomousOrigin: () => [...sessions.values()].map(s => s.runtime.activeAutonomousOrigin()).find(Boolean),
      restoredHistory,
      completedReplyCursors,
      onStopMarker(marker) {
        for (const target of sessions.values()) target.runtime.acceptStopMarker(marker);
      },
      routeEvent(type, data, settled, source, proactive = false) {
        if (!Object.hasOwn(data, "scene_id")) return false;
        const scene = messageScene(data);
        if (scene.sceneId === local.currentScene.sceneId ||
            (scene.sceneId && local.currentScene.legacySceneId && inCurrentScene(scene, local.currentScene))) return false;
        const target = sessionFor(scene);
        routed.add(target);
        target.runtime.acceptSceneEvent(type, data, settled, source, proactive);
        return true;
      },
      finishRoutes() {
        for (const target of routed) target.runtime.finishRoutedStream();
        routed.clear();
      },
      routeReplay(data) {
        if (data.stream_id && [...sessions.values()].some(s => s !== session && s.runtime.hasStream(data.stream_id))) return true;
        if (!Object.hasOwn(data, "scene_id")) return false;
        const scene = messageScene(data);
        if (scene.sceneId === local.currentScene.sceneId ||
            (scene.sceneId && local.currentScene.legacySceneId && inCurrentScene(scene, local.currentScene))) return false;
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
  let selection = Promise.resolve();
  return {
    updateSceneTasks(tasks, subagentReady = state.subagentReady) {
      state.subagentReady = subagentReady === true;
      state.sceneTasks = tasks;
      for (const task of tasks) sessionFor({ sceneId: task.sceneId, sceneLabel: state.sceneNames?.[task.sceneId] || '' });
      publish();
    },
    async start() {
      if (coordinatorStarted || disposed) return;
      coordinatorStarted = true;
      try {
        const saved = await queueStore.read();
        if (disposed) return;
        for (const row of saved) {
          const target = sessionFor(row.scene);
          const entry = target.runtime.stageQueuedSend(row.text, row.files, row.sendOptions);
          if (entry) {
            entry.message.createdAt = row.createdAt;
            if (row.attachment) entry.message.attachmentUploads = row.files.map(f => ({name:f.name,size:f.size,mime:f.type,blob:f.blob,progress:f.uploadProgress || (f.attachmentId ? {phase:'complete',loaded:f.size,total:f.size} : undefined)}));
            if (row.attachment?.messageId) {
              try { entry.message.attachmentViews = [await messageViews.get(row.attachment.messageId, true)]; entry.message.attachmentEndpoint = attachmentEndpoint; } catch { /* Retain row for retry. */ }
            }
            if (row.phase === 'preparing') row.phase = 'queued';
            attachQueued(target, entry, row);
            if (row.phase === 'failed') {
              entry.message.queueNotice = row.error || '上次附件处理失败，请重试或删除这条排队消息';
              entry.message.retryLabel = '重试附件处理';
              entry.message.retry = async () => {
                for (const file of row.files) if (file.parseFailed) { file.jobId = undefined; file.forceParse = true; file.parseFailed = false; }
                row.phase = 'queued'; row.error = undefined; await queueStore.write(row); entry.message.retry = undefined; entry.message.queueNotice = undefined; scheduleDrain(); publish();
              };
            }
          }
        }
        await owner.runtime.start();
        for (const queued of [...sendQueue]) {
          if (!restoredSendWasAccepted(queued)) continue;
          detachQueued(queued);
          state.items = state.items.filter(item => item !== queued.entry.message || (item.kind === 'message' && !!item.historySeq));
          try { await queueStore.write(queued.saved.id); } catch { /* Reconciliation will retry after the next load. */ }
        }
        queueReady = true;
      } catch {
        state.items.push({ kind: 'message', id: `queue-error-${++counter}`, role: 'system', text: '无法恢复本地排队记录，已暂停自动发送。请重新打开页面重试。', streaming: false, timestamp: '', label: 'system', consecutive: false, ...state.currentScene });
        await owner.runtime.start();
      } finally {
        initializing = false;
        updateHistoryLoading();
      }
      publish();
      if (!disposed) activityTimer = setTimeout(syncActivity, 10000);
      if (!disposed && desktopAttachments) void syncAttachmentViews(true);
    },
    send(text, override, options) {
      const target = selected;
      const sendOptions: ChatSendOptions = { intelligentUI: state.intelligentUIEnabled && state.intelligentUIForMessage,
        uiSnapshot: state.intelligentUISnapshots?.[state.currentScene.sceneId || 'global'] ?? '', ...options };
      let onAdmission = sendOptions.onAdmission;
      const reportAdmission = (accepted: boolean) => {
        const notify = onAdmission;
        onAdmission = undefined;
        notify?.(accepted);
      };
      if (onAdmission) sendOptions.onAdmission = reportAdmission;
      const dispatch = () => {
        const sending = target.runtime.send(text, override, sendOptions);
        if (sendOptions.onAdmission) {
          const finishUnaccepted = () => reportAdmission(false);
          void Promise.resolve(sending).then(finishUnaccepted, finishUnaccepted);
        }
      };
      // Detach structured UI values now, before any queued asynchronous work.
      if (sendOptions.uiAction) sendOptions.uiAction = structuredClone(sendOptions.uiAction);
      const sendSnapshot = Array.isArray(override) ? null : target.runtime.captureSendSnapshot();
      // Serialize only capture/dispatch decisions, never wait for a breath here.
      submission = submission.then(async () => {
        const prepared = await target.runtime.prepareSend(override, sendSnapshot);
        if (!prepared || disposed) { reportAdmission(false); return; }
        const othersBusy = [...sessions.values()].some(other => other !== target && busy(other));
        const files = Array.isArray(override) ? override : sendSnapshot?.files || [];
        const hasAttachments = desktopAttachments && files.length > 0;
        if (hasAttachments && !target.local.currentScene.sceneId) { dispatch(); return; }
        if (sendOptions.workDispatch || hasAttachments || othersBusy || (sendOptions.mode !== 'interrupt' && (sendQueue.some(next => next.saved.phase !== 'failed') || busy(target)))) {
          const entry = target.runtime.stageQueuedSend(text, override, sendOptions);
          if (!entry) { reportAdmission(false); return; }
          const saved: SavedSceneSend = { id: crypto.randomUUID(), endpoint: queueStore.endpoint,
            scene: { ...target.local.currentScene }, text: entry.text, files: entry.files,
            createdAt: entry.message.createdAt || Date.now(), order: sendQueue.length, phase: 'queued', sendOptions: entry.sendOptions, ...(hasAttachments ? {attachment:{delivery:'pending'}} : {}) };
          const queued = attachQueued(target, entry, saved, false);
          if (hasAttachments) entry.message.attachmentUploads = saved.files.map(f => ({name:f.name,size:f.size,mime:f.type,blob:f.blob,progress:f.uploadProgress || (f.attachmentId ? {phase:'complete',loaded:f.size,total:f.size} : undefined)}));
          const persist = async () => {
            if (queued.claimed || queued.cancelled) return;
            queued.claimed = true;
            publish();
            try {
              await queueStore.write(saved);
              queued.persisted = true;
              entry.message.queueNotice = undefined;
              entry.message.retry = undefined;
            } catch {
              entry.message.queueNotice = '待发消息暂未保存，重试后才能发送';
              entry.message.queueNoticeTone = 'error';
              entry.message.retryLabel = '重试保存待发消息';
              entry.message.retry = persist;
            } finally {
              queued.claimed = false;
              publish();
            }
          };
          await persist();
          if (onAdmission && sendOptions.preserveComposer && !queued.persisted) {
            detachQueued(queued);
            state.items = state.items.filter(item => item !== entry.message);
          }
          reportAdmission(queued.persisted);
          publish();
        } else {
          dispatch();
        }
      });
      return submission;
    },
    selectScene(scene: MessageScene, scope: HistoryScope = "current") {
      // Keep cached seeds and the network reconciliation behind one scene load.
      // Count queued selections too, so an older request cannot dismiss loading.
      const loading = state.historyLoading || scene.sceneId !== state.currentScene.sceneId;
      if (loading) { sceneLoads++; updateHistoryLoading(); }
      selection = selection.catch(() => {}).then(async () => {
        await selected.runtime.waitForPendingFiles();
        if (disposed) return;
        const next = sessionFor(scene);
        if (next !== selected) state.resetScroll++;
        selected = next;
        selected.local.currentScene = { ...scene };
        state.currentScene = scene;
        state.historyScope = scope;
        publish();
        if (scope === "current") await owner.runtime.restoreSceneHistory(scene);
        if (disposed) return;
        await owner.runtime.refreshHistory();
      }).finally(() => {
        if (loading) { sceneLoads--; updateHistoryLoading(); }
      });
      return selection;
    },
    dispose() {
      disposed = true;
      attachmentLifetime.abort();
      releaseAttachmentMessageReader(attachmentEndpoint,messageViews);
      clearTimeout(attachmentPoll);
      clearTimeout(drainTimer);
      clearTimeout(activityTimer);
      for (const queued of [...sendQueue]) detachQueued(queued);
      state.queued = 0;
      if (lastActivity) options.onSceneActivity?.({});
      if (!dispatching) closeQueueStore();
      for (const session of sessions.values()) session.runtime.dispose();
    },
    async refreshHistory() {
      historyRefreshes++;
      state.historyRefreshing = true;
      state.changed();
      try {
        await owner.runtime.refreshHistory();
        if (!disposed) for (const session of sessions.values()) session.runtime.settleHistoryReply();
      }
      finally {
        historyRefreshes--;
        if (!disposed) { state.historyRefreshing = historyRefreshes > 0; state.changed(); }
      }
    },
    async refreshOnRegainedAttention() {
      await Promise.all([...sessions.values()].map(s => s.runtime.refreshOnRegainedAttention()));
      await syncAttachmentViews(true);
    },
    async stopCurrentTurn() {
      const target = selected;
      if (target.local.stopping) return;
      const active = sendQueue.find(next => next.session === target && next.saved.phase === 'preparing' && !next.cancelled);
      if (!active) {
        if (!target.runtime.isSceneStreaming()) return;
        return target.runtime.stopCurrentTurn();
      }
      target.local.stopping = true; publish();
      try {
        await active.entry.message.cancelQueued?.();
      } finally { target.local.stopping = false; publish(); }
    },
    handleFiles: files => selected.runtime.handleFiles(files),
    removePending: index => selected.runtime.removePending(index),
    loadLlmConfig: () => owner.runtime.loadLlmConfig(),
    applyConfigChange: patch => owner.runtime.applyConfigChange(patch),
    toggleSbs: () => owner.runtime.toggleSbs(),
    loadSbsState: () => owner.runtime.loadSbsState(),
    request: (path, init) => owner.runtime.request(path, init),
    legacyHistoryAvailable: () => owner.runtime.legacyHistoryAvailable(),
    importLegacyHistory: () => owner.runtime.importLegacyHistory(),
    historySearchCache: () => owner.runtime.historySearchCache(),
    revealHistory: rows => owner.runtime.revealHistory(rows),
    loadOlderHistory: before => owner.runtime.loadOlderHistory(before),
    loadHistoryTarget: (...args) => owner.runtime.loadHistoryTarget(...args),
    rememberConnectorRecord: (...args) => owner.runtime.rememberConnectorRecord(...args),
  };
}
