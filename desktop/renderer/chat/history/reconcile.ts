import { localized } from '../../../shared/i18n';
import { t } from '../../locales/chat-runtime';
import type { ChatConnectorRecord } from '../../../shared/chat/connectors';
import type { ChatState, ChatItem, Message } from '../models/chat';
import { messageScene } from '../models/scenes';
import { beingReplyBody, savedReplyFor, streamCompletion } from '../models/being-reply';
import { type MessageScene } from '../../shared/models/chat-activity';
import { imageMessageId } from '../../../shared/chat/content';
import { localAttachmentMessageId } from '../../../shared/chat/guide';
import { messageReferences } from '../attachments/services/messages';
import { visibleUserText } from '../services/user-message-text';
import { cleanContent } from '../../shared/lib/clean-content';
import { normalizeHistoryRows, type HistoryMessage } from './history-cache';

export type MarkerScene = MessageScene & { historySeq?: number; createdAt?: number };
// History markers describe an autonomous breath transition; render them as a
// separator so SBS activity is visible without pretending it was a chat bubble.
export function isHistoryMarker(m: HistoryMessage) {
  return !!m && (m.from === 'system' || m.type === 'marker');
}
const breathMarkerLabels = localized((): Array<[RegExp, string]> => [
  [/^\[breath yielded/i, t('pausedToRespondToYou')],
  [/^\[breath interrupted/i, t('stopped')],
  [/^\[breath superseded/i, t('replacedByANewConversation')],
]);
export function breathMarkerLabel(text: string) {
  const raw = (text || '').trim();
  for (const [re, label] of breathMarkerLabels()) if (re.test(raw)) return label;
  return raw.replace(/^\[|\]$/g, '');
}

export type SpeechFragment = { message: Message; text: string };

interface LocalEcho {
  role: string;
  texts: string[];
  message: Message;
  notedAt: number;
  historyFloor: number;
}

type PersistedSpeech = {
  seq: number;
  history_epoch?: string;
  stream_id: string;
  from: NonNullable<Message['persistedFrom']>;
};

export type RefreshOptions = { full?: boolean; preserve?: boolean; receiptAfter?: number };

// Only valid during one synchronous append of sorted, unique history rows.
export interface HistoryAppend {
  existing: Set<number>;
  next: number;
  remoteReplies: Set<string>;
  hasUploads: boolean;
  visibleTime?: number;
}

interface HistoryOwner {
  historyCursor(): number;
  acceptHistoryEpoch(epoch: string, canSwitch: boolean): boolean;
  reconcileHistory(options?: RefreshOptions): Promise<number>;
  refreshHistory(receiptAfter?: number): Promise<void>;
  syncHistoryCursor(): Promise<void>;
  noteLocalEcho(
    role: string,
    text: string,
    scene: MessageScene,
    message: Message | null,
    aliases: string[],
  ): void;
  registerPersistedGroup(fragments: SpeechFragment[], persisted: PersistedSpeech): void;
  bindPersisted(message: Message, seq: number, matched?: Message): void;
}

export interface HistoryOptions {
  selectedScene(): MessageScene;
  historyOwner(): HistoryOwner | null;
  liveReplyIds(): ReadonlySet<string>;
  onQueueReceipts?(rows: HistoryMessage[], homeSceneId?: string): void;
  onUserTextChanged(message: Message): void;
  nextId(): number;
  onStopMarker(marker: Extract<ChatItem, { kind: 'separator' }>): void;
  restoredHistory: WeakSet<object>;
}

export function formatTime() {
  return formatMessageTime(new Date());
}

export function formatHistoryTime(iso?: string) {
  return iso ? formatMessageTime(new Date(iso), iso) : '';
}
function formatMessageTime(date: Date, fallback = '') {
  if (!Number.isFinite(date.getTime())) return fallback;
  const pad = (value: number) => String(value).padStart(2, '0');
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  const today = new Date();
  if (
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()
  )
    return time;
  return t('historyTime', {
    year: date.getFullYear(),
    month: pad(date.getMonth() + 1),
    day: pad(date.getDate()),
    time,
  });
}

export function visibleMessageText(
  role: string,
  text: string,
  streaming = false,
  sceneId?: string,
) {
  if (role === 'user') return visibleUserText(text, sceneId).trim();
  if (role === 'being' || role === 'assistant') text = beingReplyBody(text, streaming);
  return cleanContent(text, streaming);
}

export function historyIdentity(message: HistoryMessage, scene = messageScene(message)) {
  const time = message.at ? new Date(message.at).getTime() : undefined;
  return {
    ...scene,
    proactive: message.proactive,
    interim: message.from === 'partial' || message.from === 'act_talk',
    persistedFrom:
      message.from === 'final' || message.from === 'partial' || message.from === 'act_talk'
        ? message.from
        : undefined,
    historySeq: Number(message.seq) || undefined,
    attachmentRef: message.attachmentRef,
    imageSource: message.imageSource,
    missingImage: message.missingImage,
    connectorRecords: message.connectorRecords,
    replyFailure: message.replyFailure,
    timestamp: formatHistoryTime(message.at),
    createdAt: Number.isFinite(time) ? time : undefined,
  } satisfies Partial<Message>;
}

// A scene can render a reply before or after its durable history row arrives.
// Reconcile both orders against the owning conversation's ledger.
export function createHistoryReconciler(
  state: ChatState,
  options: HistoryOptions,
  recentHistory: Map<number, HistoryMessage>,
  cursor: () => number,
  acceptHistoryEpoch: (epoch: string, canSwitch: boolean) => boolean,
  cacheHistory: (messages: HistoryMessage[], cursor: number) => void,
  changed: () => void,
) {
  const handledPersisted = new Set<string>();
  const pendingPersistedGroups = new Map<
    number,
    { fragments: SpeechFragment[]; persisted: PersistedSpeech }
  >();
  // Local echoes waiting for their history sequence.
  let localEchoes: LocalEcho[] = [];
  const ECHO_FALLBACK_MS = 2 * 60 * 1000;
  function normalizeEcho(text: string, role = 'being') {
    const body = visibleMessageText(role, text || '');
    return role === 'user' ? body.replace(/\r\n/g, '\n') : body.replace(/\s+/g, ' ').trim();
  }

  function matchesNewScene(message: Message, history: Partial<Message>) {
    // Only an unknown server-assigned ID can be an alias for a local scene.
    if (history.sceneId && Object.hasOwn(state.sceneNames, history.sceneId)) return false;
    const localTime = Number(message.createdAt);
    const historyTime = Number(history.createdAt);
    return (
      !Number.isFinite(localTime) ||
      !Number.isFinite(historyTime) ||
      Math.abs(localTime - historyTime) <= ECHO_FALLBACK_MS
    );
  }
  // A persistence acknowledgement identifies a row, not the whole breath.
  // Ambiguous progress boundaries deliberately retain the legacy text fallback.
  function acceptPersisted(
    value: unknown,
    currentStreamId: string | null,
    progressBubbles: SpeechFragment[],
    streamMessage: Message | null,
    streamText: string,
    source: 'sse' | 'replay',
  ) {
    const p = value as PersistedSpeech & { kind: string };
    if (
      !p ||
      p.kind !== 'self' ||
      !Number.isSafeInteger(p.seq) ||
      p.seq <= 0 ||
      typeof p.stream_id !== 'string' ||
      !p.stream_id ||
      !['final', 'act_talk', 'partial'].includes(p.from) ||
      (currentStreamId && currentStreamId !== p.stream_id)
    )
      return;
    if (
      p.history_epoch &&
      (typeof p.history_epoch !== 'string' ||
        !acceptHistoryEpoch(p.history_epoch, source === 'sse'))
    )
      return;
    const identity = `${p.history_epoch ?? ''}:${p.seq}`;
    if (handledPersisted.has(identity)) return;
    const progress = progressBubbles.filter(
      ({ message }) =>
        (!message.historySeq || message.historySeq === p.seq) && state.items.includes(message),
    );
    const current =
      streamMessage && (!streamMessage.historySeq || streamMessage.historySeq === p.seq)
        ? streamMessage
        : null;
    const fragments = [...progress, ...(current ? [{ message: current, text: streamText }] : [])];
    // Process speech and yielded partials can persist several tool-separated
    // fragments together, even when the last event already released the bubble.
    // Keep the exact raw fragments until history verifies this seq's coverage.
    if ((p.from !== 'final' || !current) && fragments.length > 1) {
      registerPersistedGroup(fragments, p);
      rememberPersisted(identity);
      return;
    }
    const candidates =
      p.from === 'final' && current ? [current] : fragments.map((fragment) => fragment.message);
    if (candidates.length !== 1) return;
    if (p.history_epoch && p.seq < cursor()) {
      registerPersistedGroup(fragments, p);
      rememberPersisted(identity);
      return;
    }
    const message = candidates[0];
    // The receipt can arrive before the last animation frame. Use all deltas
    // when the history row already on screen is only a partial snapshot.
    if (p.from === 'final' && current) message.text = visibleMessageText('being', streamText);
    message.persistedFrom = p.from;
    message.persistedStreamId = p.stream_id;
    message.interim = p.from !== 'final';
    bindPersisted(message, p.seq);
    // Some final rows cover all speech around tools; others contain only the
    // last fragment. Keep the tail binding, but let the exact durable row verify
    // whole-reply coverage before removing any earlier, unpersisted fragments.
    if (p.from === 'final' && fragments.length > 1) registerPersistedGroup(fragments, p);
    rememberPersisted(identity);
  }

  function rememberPersisted(identity: string) {
    handledPersisted.add(identity);
    while (handledPersisted.size > 1000)
      handledPersisted.delete(handledPersisted.values().next().value!);
  }

  function registerPersistedGroup(fragments: SpeechFragment[], persisted: PersistedSpeech): void {
    const owner = options.historyOwner?.();
    if (owner) return owner.registerPersistedGroup(fragments, persisted);
    pendingPersistedGroups.set(persisted.seq, { fragments, persisted });
    while (pendingPersistedGroups.size > 40)
      pendingPersistedGroups.delete(pendingPersistedGroups.keys().next().value!);
    // History may already have advanced past this seq, including rows skipped
    // while the scene was live. Resolve now rather than waiting for another page.
    const existing = state.items.find(
      (item): item is Message => item.kind === 'message' && item.historySeq === persisted.seq,
    );
    const row =
      recentHistory.get(persisted.seq) ||
      (existing && {
        seq: persisted.seq,
        role: 'assistant',
        scene_id: existing.sceneId,
        from: existing.persistedFrom,
        content: existing.text,
      });
    if (!row) return;
    // A different room may already have advanced the shared cursor. A
    // matching partial is still the prefix of this acknowledged final.
    const [fragment] = fragments;
    if (
      fragments.length === 1 &&
      persisted.from === 'final' &&
      row.from === 'partial' &&
      row.scene_id === fragment.message.sceneId &&
      row.content.trim() &&
      fragment.text.startsWith(row.content)
    ) {
      row.content = fragment.text;
      row.from = 'final';
      cacheHistory([row], cursor());
    }
    mergePersistedHistory(row);
  }

  function persistedGroupTextMatches(fragments: SpeechFragment[], content: string) {
    const body = normalizeEcho(content);
    const texts = fragments.map((fragment) => normalizeEcho(fragment.text));
    if (!texts.length || texts.some((text) => !text)) return false;
    // Active-stream replay can start halfway through a reply (even halfway
    // through its first visible paragraph). The acknowledgement already pins
    // this group to one durable seq: verify the visible suffix, not an absent
    // prefix. Still require every fragment, in order, through the end of the row.
    for (
      let start = body.indexOf(texts[0]);
      start >= 0;
      start = body.indexOf(texts[0], start + 1)
    ) {
      let remaining = body.slice(start);
      let matches = true;
      for (const text of texts) {
        remaining = remaining.trimStart();
        if (!remaining.startsWith(text)) {
          matches = false;
          break;
        }
        remaining = remaining.slice(text.length);
      }
      if (matches && !remaining.trim()) return true;
    }
    return false;
  }

  function receiptScenesMatch(message: Message, scene: MessageScene, from?: string) {
    // A full server row can establish a new canonical ID. A partial cannot
    // authorize writing the local answer into a differently named room.
    return (
      echoScenesMatch(message, scene) || (from !== 'partial' && matchesNewScene(message, scene))
    );
  }

  function resolvePersistedGroup(row: HistoryMessage) {
    const group = pendingPersistedGroups.get(Number(row.seq));
    if (!group || row.role === 'user') return;
    const { fragments, persisted } = group;
    // Do not erase independently persisted speech, other scenes, or a group
    // whose boundaries cannot be confirmed from this exact history row.
    if (
      fragments.some(
        ({ message }) =>
          !state.items.includes(message) ||
          !receiptScenesMatch(message, messageScene(row), row.from) ||
          (message.historySeq && message.historySeq !== persisted.seq),
      ) ||
      !persistedGroupTextMatches(fragments, row.content)
    )
      return;
    pendingPersistedGroups.delete(persisted.seq);
    const first = fragments[0].message;
    const members = new Set(fragments.map((fragment) => fragment.message));
    const fragmentIds = new Set(fragments.map((fragment) => fragment.message.id));
    moveMessageReferences(fragmentIds, first.id);
    for (const message of members) {
      // Detached references can still be touched by the pending animation/stop;
      // give them their identity too so they cannot register another local echo.
      message.historySeq = persisted.seq;
      message.persistedStreamId = persisted.stream_id;
      message.persistedFrom = persisted.from;
      message.interim = persisted.from !== 'final';
      message.streaming = false;
    }
    state.items = state.items.filter(
      (item) =>
        item === first ||
        item.kind === 'run' ||
        ((item.kind !== 'message' || !members.has(item)) && item.historySeq !== persisted.seq),
    );
    localEchoes = localEchoes.filter((echo) => !members.has(echo.message));
  }

  function bindPersisted(message: Message, seq: number, matched?: Message): void {
    const owner = options.historyOwner?.();
    if (owner) return owner.bindPersisted(message, seq, matched);
    const existing =
      matched ??
      state.items.find(
        (item): item is Message =>
          item !== message && item.kind === 'message' && item.historySeq === seq,
      );
    // A match from the page being applied is already merged. The previous
    // cached copy can still be partial until this batch commits.
    const row = matched ? undefined : recentHistory.get(seq);
    // A receipt without an epoch can reuse the sequence of another room.
    // Leave the stream unnumbered until its own history confirms it.
    const scene = row ? messageScene(row) : existing;
    if (scene && !receiptScenesMatch(message, scene, row ? row.from : existing?.persistedFrom))
      return;
    message.historySeq = seq;
    if (existing) {
      moveMessageReferences(new Set([existing.id]), message.id);
      state.items = state.items.filter((item) => item !== existing);
    }
    if (row) {
      const from = row.from;
      mergePersistedHistory(row);
      if (
        row.from !== from ||
        (message.proactive !== undefined && row.proactive !== message.proactive)
      )
        cacheHistory([row], cursor());
    } else if (existing) {
      applyHistoryIdentity(message, existing);
      if (!existing.archived) message.persistedText = existing.text;
      if (!message.streaming && !existing.archived) {
        message.text = existing.text;
        if (message.role === 'user') options.onUserTextChanged(message);
      }
    }
    localEchoes = localEchoes.filter(
      (echo) => echo.message !== message && echo.message !== existing,
    );
    orderHistoryItem(message);
    changed();
  }

  // A tentative caption is a real history row. Keep its place, but let the
  // original upload (including its request and reply links) follow its receipt.
  function detachCaption(photo: Message) {
    if (!photo.historySeq) return;
    const caption: Message = {
      kind: 'message',
      id: `message-${options.nextId()}`,
      role: 'user',
      historySeq: photo.historySeq,
      sceneId: photo.sceneId,
      sceneLabel: photo.sceneLabel,
      text: photo.text,
      archived: photo.archived,
      timestamp: photo.timestamp,
      createdAt: photo.createdAt,
      label: photo.label,
      consecutive: photo.consecutive,
      streaming: false,
    };
    state.items.splice(state.items.indexOf(photo), 0, caption);
    delete photo.historySeq;
    return caption;
  }

  function mergePersistedHistory(row: HistoryMessage, batch?: HistoryAppend) {
    if (
      batch &&
      !batch.existing.has(row.seq) &&
      !pendingPersistedGroups.has(row.seq) &&
      !row.attachmentRef
    )
      return false;
    resolvePersistedGroup(row);
    let message = state.items.find(
      (item): item is Message =>
        item.kind === 'message' &&
        item.historySeq === Number(row.seq) &&
        item.role === (row.role === 'user' ? 'user' : 'being'),
    );
    const image = row.attachmentRef && imageMessageId.test(row.attachmentRef);
    // A search or pagination read can finish after a newer, authoritative page.
    if (
      image &&
      row.imageSource !== 'client_ref' &&
      state.items.some(
        (item) =>
          item.kind === 'message' &&
          item.imageSource === 'client_ref' &&
          item.sceneId === row.scene_id &&
          (item.historySeq === row.seq || item.attachmentRef === row.attachmentRef),
      )
    ) {
      delete row.attachmentRef;
      delete row.imageSource;
    } else if (image && row.imageSource !== 'caption') {
      if (
        message?.imageSource === 'caption' &&
        message.attachmentUploads &&
        message.attachmentRef !== row.attachmentRef
      )
        message = detachCaption(message);
      const photo = state.items.find(
        (item): item is Message =>
          item.kind === 'message' &&
          (item.imageSource === 'caption' ||
            (!item.imageSource &&
              row.imageSource === 'client_ref' &&
              (!!item.historySeq || (!!message && !!item.attachmentUploads)))) &&
          item.sceneId === row.scene_id &&
          item.attachmentRef === row.attachmentRef &&
          item.historySeq !== row.seq,
      );
      if (photo?.attachmentUploads) {
        detachCaption(photo);
        localEchoes = localEchoes.filter((echo) => echo.message !== photo);
        if (message) {
          moveMessageReferences(new Set([message.id]), photo.id);
          state.items = state.items.filter((item) => item !== message);
        }
        message = photo;
      } else if (photo) {
        // Reopened history has no live upload or pending request to move.
        delete photo.attachmentRef;
        delete photo.imageSource;
        options.onUserTextChanged(photo);
      }
    }
    if (!message) return false;
    // History can also arrive second. Release a conflicting stream sequence
    // before inserting the actual row, without copying text between rooms.
    if (message.persistedStreamId && !receiptScenesMatch(message, messageScene(row), row.from)) {
      delete message.historySeq;
      if (!message.streaming) noteLocalEcho(message.role, message.text, message, message);
      return false;
    }
    // A final SSE receipt may be newer than both the page and IndexedDB.
    // Keep the row passed on to the cache consistent with the bubble.
    if (row.from === 'partial' && message.persistedFrom === 'final' && message.text.trim()) {
      row.content = message.text;
      row.from = 'final';
    }
    applyHistoryIdentity(message, historyIdentity(row));
    message.historyContentError =
      row.role !== 'user' && !row.content.trim() && !message.text.trim();
    if (row.content.trim()) {
      message.archived = false;
      message.persistedText = visibleMessageText(row.role, row.content, false, message.sceneId);
      if (!message.streaming && message.text !== message.persistedText) {
        message.text = message.persistedText;
        if (message.role === 'user') options.onUserTextChanged(message);
      }
    }
    changed();
    return true;
  }

  // The same caption can belong to unrelated attachments.
  function matchesEcho(message: Message, history: Partial<Message>, texts: string[], text: string) {
    if (
      message.role === 'user' &&
      (localAttachmentMessageId.test(message.attachmentRef ?? '') ||
        localAttachmentMessageId.test(history.attachmentRef ?? ''))
    )
      // The outbox removes an uncertain queued copy after checking the history row.
      return (
        !message.queued &&
        message.attachmentRef === history.attachmentRef &&
        message.sceneId === history.sceneId &&
        texts.includes(text)
      );
    if (
      message.role === 'user' &&
      (imageMessageId.test(message.attachmentRef ?? '') ||
        imageMessageId.test(history.attachmentRef ?? ''))
    )
      return message.attachmentRef === history.attachmentRef && message.sceneId === history.sceneId;
    return texts.includes(text);
  }

  // Both the question and the final history row must be available. They can
  // arrive in the same batch, or on either side of the stream boundary.
  function reconcileTruncatedReplies(candidates: ChatItem[] = state.items) {
    for (const message of candidates) {
      if (message.kind !== 'message' || !message.requestMessageId || message.streaming) continue;
      const saved = streamCompletion(state.items, message);
      if (!saved?.historySeq) continue;
      message.interim = false;
      bindPersisted(message, saved.historySeq, saved);
    }
  }

  function historyEchoFor(role: string, texts: string[], message: Message) {
    const localIndex = state.items.indexOf(message);
    const earlier = savedReplyFor(state.items, message);
    if (earlier && !message.interim && texts.includes(normalizeEcho(earlier.text, role)))
      return earlier;
    const candidates = state.items.filter(
      (item, index): item is Message =>
        index > localIndex &&
        item.kind === 'message' &&
        !!item.historySeq &&
        !item.persistedStreamId &&
        item.role === role &&
        matchesEcho(message, item, texts, normalizeEcho(item.text, role)),
    );
    const exact = candidates.findLast((item) => echoScenesMatch(item, message));
    if (exact || role !== 'being') return exact;

    // A server can assign the canonical scene id while a reply is still live.
    // Only relax scene matching for the one persisted row appended after this
    // exact recent bubble; never collapse arbitrary equal text across scenes.
    const fallback = candidates.filter((item) => matchesNewScene(message, item));
    return fallback.length === 1 ? fallback[0] : null;
  }

  function noteLocalEcho(
    role: string,
    text: string,
    scene: MessageScene = state.activeScene,
    localMessage: Message | null = null,
    aliases: string[] = [],
  ): void {
    const owner = options.historyOwner?.();
    if (owner) return owner.noteLocalEcho(role, text, scene, localMessage, aliases);
    if (localMessage?.historySeq) return;
    const t = normalizeEcho(text, role);
    if (!t && !localMessage?.attachmentOnly) return;
    const texts = [t, ...aliases.map((alias) => normalizeEcho(alias, role)).filter(Boolean)];
    const message =
      localMessage ||
      state.items.findLast(
        (item): item is Message =>
          item.kind === 'message' &&
          item.role === role &&
          item.sceneId === scene.sceneId &&
          normalizeEcho(item.text, role) === t,
      );
    if (!message) return;
    // History can win the race against message_stop. In that order the normal
    // history -> local echo matcher has not been registered yet, so reconcile
    // the already-rendered persisted row back into the live bubble here.
    const history = historyEchoFor(role, texts, message);
    if (history) {
      applyHistoryIdentity(message, history);
      moveMessageReferences(new Set([history.id]), message.id);
      state.items = state.items.filter((item) => item !== history);
      changed();
      return;
    }
    // A retry reuses the same bubble. Only the latest submission can match by caption.
    if (role === 'user') localEchoes = localEchoes.filter((echo) => echo.message !== message);
    localEchoes.push({ role, texts, message, notedAt: Date.now(), historyFloor: cursor() });
    if (localEchoes.length > 40) localEchoes.shift();
    if (message.requestMessageId) reconcileTruncatedReplies([message]);
  }

  function moveMessageReferences(from: Set<string>, to: string) {
    for (const item of state.items as ChatItem[]) {
      if (item.kind === 'run' && item.progressMessageId && from.has(item.progressMessageId)) {
        item.progressMessageId = to;
      } else if (
        item.kind === 'message' &&
        item.statusMessageId &&
        from.has(item.statusMessageId)
      ) {
        item.statusMessageId = to;
      }
    }
  }

  function echoScenesMatch(a: MessageScene = {}, b: MessageScene = {}) {
    if (!a.sceneId || !b.sceneId || a.sceneId === b.sceneId) return true;
    return a.legacySceneId === b.sceneId || b.legacySceneId === a.sceneId;
  }

  function applyHistoryIdentity(
    message: Message,
    history: Partial<Message>,
    batch?: HistoryAppend,
  ) {
    if (message.proactive === undefined && typeof history.proactive === 'boolean')
      message.proactive = history.proactive;
    if (history.historySeq) message.historySeq = history.historySeq;
    if (message.replyFailure === undefined && history.replyFailure !== undefined)
      message.replyFailure = history.replyFailure;
    if (history.missingImage && !message.attachmentRef) message.missingImage = true;
    if (history.attachmentRef) message.imageSource = history.imageSource;
    if (history.attachmentRef && message.attachmentRef !== history.attachmentRef) {
      message.missingImage = undefined;
      message.attachmentRef = history.attachmentRef;
      options.onUserTextChanged(message);
    }
    if (history.connectorRecords) {
      const records = new Map<string, ChatConnectorRecord>();
      for (const record of history.connectorRecords) records.set(record.key, record);
      for (const record of message.connectorRecords ?? []) records.set(record.key, record);
      message.connectorRecords = [...records.values()];
    }
    if (history.persistedFrom) {
      message.persistedFrom = history.persistedFrom;
      message.interim = history.persistedFrom !== 'final';
    }
    if (history.timestamp) message.timestamp = history.timestamp;
    if (Number.isFinite(history.createdAt)) message.createdAt = history.createdAt;
    // Keep the live canonical scene when the server row uses its known legacy
    // alias. A missing live scene can safely adopt the persisted one.
    if (!message.sceneId && history.sceneId) {
      message.sceneId = history.sceneId;
      message.sceneLabel = history.sceneLabel;
    } else if (
      message.sceneId &&
      history.sceneId &&
      message.sceneId !== history.sceneId &&
      !message.legacySceneId
    ) {
      message.legacySceneId = history.sceneId;
    }
    orderHistoryItem(message, !!batch, batch);
  }

  function orderHistoryItem(
    message: ChatItem & { historySeq?: number },
    incoming = false,
    batch?: HistoryAppend,
  ) {
    const items: (ChatItem & { historySeq?: number })[] = state.items;
    let index = batch ? items.length - 1 : items.indexOf(message);
    if (index < 0 || !message.historySeq) return;
    const seq = message.historySeq;
    function previousHistoryIndex(before: number) {
      for (let i = before - 1; i >= 0; i--) {
        const previousSeq = items[i].historySeq;
        if (previousSeq && previousSeq < seq) return i;
      }
      return -1;
    }
    // History seq remains authoritative for persisted items.
    if (batch) {
      // New rows arrive in order. Walk past each older item only once, even
      // when search has loaded a target ahead of the synchronization cursor.
      while (batch.next < index && (items[batch.next].historySeq ?? 0) <= seq) batch.next++;
      if (batch.next < index) {
        items.pop();
        index = batch.next;
        items.splice(index, 0, message);
      }
      batch.next++;
    } else if (
      items.some(
        (item, i) =>
          item.historySeq &&
          (i < index ? item.historySeq > seq : i > index && item.historySeq < seq),
      )
    ) {
      items.splice(index, 1);
      const next = items.findIndex((item) => item.historySeq && item.historySeq > seq);
      index = next >= 0 ? next : previousHistoryIndex(items.length) + 1;
      items.splice(index, 0, message);
    }

    // Active replay and history arrive independently on a second device.
    // Keep persisted rows in sequence and move only this scene's live reply.
    if (
      incoming &&
      message.kind === 'message' &&
      message.role === 'user' &&
      message.sceneId &&
      (!batch || batch.remoteReplies.has(message.sceneId))
    ) {
      for (let i = index - 1; i >= 0; i--) {
        const item = items[i];
        if (item.sceneId !== message.sceneId) continue;
        if (item.historySeq) break;
        if (item.kind === 'message' && item.role === 'being' && !item.proactive) continue;
        if (item.kind === 'run' && item.remoteReply && !item.end) {
          const segment = items.slice(i, index);
          const live = segment.filter((row) => row.sceneId === message.sceneId);
          const others = segment.filter((row) => row.sceneId !== message.sceneId);
          items.splice(i, segment.length + 1, ...others, message, ...live);
          item.progressMessageId ??= message.id;
          return;
        }
        break;
      }
    }

    // Weixin uses a scene per inbound turn. Live activity for that scene can
    // arrive before its user history row, even after the run has finished.
    if (
      message.kind === 'message' &&
      message.role === 'user' &&
      message.sceneId?.startsWith('wx-turn-')
    ) {
      const activity = items.findIndex(
        (item, i) =>
          i < index &&
          item.sceneId === message.sceneId &&
          (item.kind === 'run' || (item.kind === 'message' && item.role === 'being')),
      );
      if (activity < 0) return;
      const previous = previousHistoryIndex(index);
      const target = Math.max(activity, previous + 1);
      if (target < index) {
        items.splice(index, 1);
        items.splice(target, 0, message);
      }
    }
  }

  function consumeLocalEcho(
    role: string,
    text: string,
    scene: MessageScene,
    history: Partial<Message>,
    batch: HistoryMessage[],
    append?: HistoryAppend,
  ) {
    if (append?.hasUploads !== false && role === 'user') {
      const body = visibleMessageText(role, text || '', false, scene.sceneId);
      const ids = messageReferences(body, history.attachmentRef);
      if (ids.length) {
        const matching = state.items.filter(
          (item): item is Message =>
            item.kind === 'message' &&
            item.role === 'user' &&
            !item.historySeq &&
            echoScenesMatch(item, scene) &&
            !!item.attachmentViews?.some((view) => ids.includes(view.message_id)),
        );
        if (matching.length) {
          const item = matching[0];
          localEchoes = localEchoes.filter((echo) => !matching.includes(echo.message));
          item.text = body;
          item.queued = false;
          options.onUserTextChanged(item);
          const views = new Map(
            matching.flatMap((m) => m.attachmentViews || []).map((view) => [view.message_id, view]),
          );
          item.attachmentViews = ids.flatMap((id) => views.get(id) ?? []);
          applyHistoryIdentity(item, history);
          state.items = state.items.filter(
            (other) => other.kind !== 'message' || other === item || !matching.includes(other),
          );
          changed();
          return true;
        }
      }
    }
    if (!localEchoes.length) return false;
    const t = normalizeEcho(text, role);
    if (!t && role !== 'user') return false;
    const pending = localEchoes
      .map((echo, index) => ({ echo, index }))
      .filter(
        ({ echo }) =>
          !echo.message.queued &&
          // Failed direct messages remain visible, but their delivery is
          // reconciled by reference. A peer can send exactly the same text.
          !echo.message.retry &&
          !echo.message.reviewQueued &&
          !echo.message.historySeq &&
          state.items.includes(echo.message) &&
          echo.role === role &&
          // Full rebuilds also revisit old identical user text. It cannot confirm a
          // submission made after that history cursor was already observed.
          (role !== 'user' || !history.historySeq || history.historySeq > echo.historyFloor),
      );
    const candidates = pending.filter(({ echo }) => {
      // A delayed first page or backfill can contain identical older turns.
      // Old servers round timestamps down to the second.
      if (
        !append &&
        !history.attachmentRef &&
        history.createdAt !== undefined &&
        echo.message.createdAt !== undefined &&
        Math.floor(history.createdAt / 1000) < Math.floor(echo.message.createdAt / 1000)
      )
        return false;
      return matchesEcho(echo.message, history, echo.texts, t);
    });
    // A progress update and the final answer can legitimately have equal text.
    candidates.sort((a, b) => Number(!!a.echo.message.interim) - Number(!!b.echo.message.interim));
    const exact = candidates.find(({ echo }) => echoScenesMatch(scene, echo.message));
    let match = exact;
    // Older Heart versions echo just the caption. Only bind a new row to one
    // recent, submitted image in this room. An explicit reference always wins.
    if (!match && role === 'user' && t && scene.sceneId && !history.attachmentRef) {
      const photos = pending.filter(
        ({ echo }) =>
          echo.message.sceneId === scene.sceneId &&
          !echo.message.queued &&
          imageMessageId.test(echo.message.attachmentRef ?? '') &&
          echo.texts.includes(t) &&
          // Older servers may round timestamps down to a whole second.
          (history.createdAt === undefined ||
            Math.floor(history.createdAt / 1000) >= Math.floor(echo.notedAt / 1000)) &&
          (history.createdAt ?? Date.now()) - echo.notedAt <= ECHO_FALLBACK_MS &&
          !batch.some(
            (row) =>
              row.scene_id === scene.sceneId &&
              row.attachmentRef === echo.message.attachmentRef &&
              row.imageSource !== 'caption',
          ),
      );
      if (photos.length === 1) {
        match = photos[0];
        match.echo.message.imageSource = 'caption';
      }
    }
    if (!match && role === 'being') {
      const fallback = candidates.filter(
        ({ echo }) =>
          Date.now() - echo.notedAt <= ECHO_FALLBACK_MS && matchesNewScene(echo.message, history),
      );
      if (fallback.length === 1) match = fallback[0];
    }
    if (!match) return false;
    const { echo, index } = match;
    if (scene.sceneId && !echo.message.sceneId) Object.assign(echo.message, scene);
    applyHistoryIdentity(echo.message, history);
    changed();
    localEchoes.splice(index, 1);
    return true;
  }

  function mergeContinuationMarker(text: string, scene: MarkerScene) {
    const at = scene.createdAt;
    if (!/^\[breath yielded/i.test(text) || at === undefined || !Number.isFinite(at)) return false;
    const marker = state.items.find(
      (item) =>
        item.kind === 'separator' &&
        item.continuationMarker &&
        !item.historySeq &&
        echoScenesMatch(item, scene) &&
        item.interruptStartedAt !== undefined &&
        item.createdAt !== undefined &&
        at >= item.interruptStartedAt &&
        at <= item.createdAt,
    );
    if (!marker) return false;
    Object.assign(marker, scene);
    orderHistoryItem(marker);
    changed();
    return true;
  }
  function insertHistoryRows(rows: HistoryMessage[]) {
    if (!rows.length) return;
    // Normalization sorts and deduplicates the page. With no live rows to
    // reconcile, scanning the growing timeline for each insertion is quadratic.
    const initial = !state.items.length && !pendingPersistedGroups.size && !localEchoes.length;
    const present = new Map<number, Exclude<ChatItem, { kind: 'run' }>>();
    for (const item of state.items) {
      if (item.kind !== 'run' && item.historySeq) present.set(item.historySeq, item);
    }
    let added = false;
    for (const message of rows) {
      // Cache rows can fill gaps anywhere in the timeline. Preserve live bubbles
      // using the same identity/echo reconciliation as network history.
      const marker = isHistoryMarker(message);
      if (!initial && !marker && mergePersistedHistory(message)) continue;
      if (present.get(message.seq)?.historySeq) continue;
      const identity = historyIdentity(message);
      if (!initial && marker && mergeContinuationMarker(message.content, identity)) continue;
      const role = message.role === 'user' ? 'user' : 'being';
      if (
        !initial &&
        !marker &&
        consumeLocalEcho(role, message.content, messageScene(message), identity, rows)
      )
        continue;
      const text = marker
        ? `· ${breathMarkerLabel(message.content)} · ${identity.timestamp} ·`
        : visibleMessageText(role, message.content, false, identity.sceneId);
      const historyContentError = !marker && role === 'being' && !message.content.trim();
      if (!text && !historyContentError && !message.attachmentRef && !message.missingImage)
        continue;
      const item: ChatItem = marker
        ? {
            ...identity,
            kind: 'separator',
            id: `marker-${options.nextId()}`,
            marker: true,
            yielded: /^\[breath yielded/i.test(message.content || ''),
            handoffMarker: /^\[breath (?:yielded|superseded)/i.test(message.content || ''),
            stopMarker: /^\[breath interrupted/i.test(message.content || ''),
            text,
          }
        : {
            ...identity,
            kind: 'message',
            id: `message-${options.nextId()}`,
            role,
            text,
            historyContentError,
            streaming: false,
            label: role === 'user' ? 'you' : state.name,
            consecutive: false,
          };
      if (initial) state.items.push(item);
      else {
        // Insert old records without moving live bubbles or their tool runs.
        const index = state.items.findIndex((existing) =>
          existing.kind !== 'run' && existing.historySeq
            ? existing.historySeq > message.seq
            : existing.kind !== 'separator' &&
              (!identity.createdAt ||
                (existing.kind === 'run' ? existing.start : (existing.createdAt ?? Infinity)) >=
                  identity.createdAt),
        );
        state.items.splice(index < 0 ? state.items.length : index, 0, item);
        orderHistoryItem(item, true);
      }
      if ('stopMarker' in item && item.stopMarker) options.onStopMarker?.(item);
      options.restoredHistory?.add(item);
      present.set(message.seq, item);
      added = true;
    }
    if (!initial) reconcileTruncatedReplies();
    if (added) changed();
  }

  return {
    insertHistoryRows,
    insertCachedHistory(cached: HistoryMessage[]) {
      insertHistoryRows(normalizeHistoryRows(cached, true));
    },
    reconcileTruncatedReplies,
    mergeContinuationMarker,
    noteLocalEcho,
    bindPersisted,
    registerPersistedGroup,
    acceptPersisted,
    echoScenesMatch,
    orderHistoryItem,
    applyHistoryIdentity,
    mergePersistedHistory,
    consumeLocalEcho,
    resetEpoch() {
      handledPersisted.clear();
      pendingPersistedGroups.clear();
      localEchoes = localEchoes.filter((echo) => state.items.includes(echo.message));
      for (const echo of localEchoes) echo.historyFloor = 0;
    },
    prune() {
      localEchoes = localEchoes.filter((echo) => state.items.includes(echo.message));
    },
  };
}
