import type { ChatConnectorRecord } from '../../../shared/chat-connectors';
import type { ChatState, ChatItem, Message } from '../models/chat';
import { messageScene, stripSceneTransition, type MessageScene } from '../models/scenes';
import { messageReferences } from '../attachments/services/messages';
import { stripClientMessageContext } from '../services/local-file-context';
import { cleanContent } from '../../shared/lib/clean-content';
import type { HistoryMessage } from './history-cache';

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

interface HistoryOwner {
  noteLocalEcho(role: string, text: string, scene: MessageScene, message: Message | null, aliases: string[]): void;
  registerPersistedGroup(fragments: SpeechFragment[], persisted: PersistedSpeech): void;
  bindPersisted(message: Message, seq: number): void;
}

export function formatTime() {
  return formatMessageTime(new Date());
}

export function formatHistoryTime(iso?: string) {
  return iso ? formatMessageTime(new Date(iso), iso) : "";
}
function formatMessageTime(date: Date, fallback = "") {
  if (!Number.isFinite(date.getTime())) return fallback;
  const pad = (value: number) => String(value).padStart(2, "0");
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  const today = new Date();
  if (date.getFullYear() === today.getFullYear() &&
      date.getMonth() === today.getMonth() &&
      date.getDate() === today.getDate()) return time;
  return `${date.getFullYear()}年${pad(date.getMonth() + 1)}月${pad(date.getDate())}日 ${time}`;
}

export function visibleMessageText(role: string, text: string) {
  return role === "user" ? stripSceneTransition(stripClientMessageContext(text)).trim() : cleanContent(text);
}

export function historyIdentity(message: HistoryMessage, scene = messageScene(message)) {
  const time = message.at ? new Date(message.at).getTime() : undefined;
  return {
    ...scene,
    proactive: message.proactive,
    interim: message.from === "partial" || message.from === "act_talk",
    persistedFrom: message.from === 'final' || message.from === 'partial' || message.from === 'act_talk' ? message.from : undefined,
    historySeq: Number(message.seq) || undefined,
    connectorRecords: message.connectorRecords,
    timestamp: formatHistoryTime(message.at),
    createdAt: Number.isFinite(time) ? time : undefined,
  } satisfies Partial<Message>;
}

// A scene can render a reply before or after its durable history row arrives.
// Reconcile both orders against the owning conversation's ledger.
export function createHistoryReconciler(
  state: ChatState, options: { historyOwner(): HistoryOwner | null; onUserTextChanged(message: Message): void },
  recentHistory: Map<number, HistoryMessage>, cursor: () => number,
  cacheHistory: (messages: HistoryMessage[], cursor: number) => void, changed: () => void,
) {
  const handledPersisted = new Set<string>();
  const pendingPersistedGroups = new Map<number, { fragments: SpeechFragment[]; persisted: PersistedSpeech }>();
  // Local echoes waiting for their history sequence.
  let localEchoes: LocalEcho[] = [];
  const ECHO_SCENE_FALLBACK_MS = 2 * 60 * 1000;
  function normalizeEcho(text: string, role = "being") {
    const body = visibleMessageText(role, text || "");
    return role === "user" ? body.replace(/\r\n/g, "\n") : body.replace(/\s+/g, " ").trim();
  }

  function echoTimesMatch(message: Message, history: Partial<Message>) {
    const localTime = Number(message.createdAt);
    const historyTime = Number(history.createdAt);
    return !Number.isFinite(localTime) || !Number.isFinite(historyTime) ||
      Math.abs(localTime - historyTime) <= ECHO_SCENE_FALLBACK_MS;
  }
  // A persistence acknowledgement identifies a row, not the whole breath.
  // Ambiguous progress boundaries deliberately retain the legacy text fallback.
  function acceptPersisted(value: unknown, currentStreamId: string | null, progressBubbles: SpeechFragment[],
    streamMessage: Message | null, streamText: string) {
    const p = value as PersistedSpeech & { kind: string };
    if (!p || p.kind !== "self" || !Number.isSafeInteger(p.seq) || p.seq <= 0 ||
        typeof p.stream_id !== "string" || !p.stream_id ||
        !["final", "act_talk", "partial"].includes(p.from) || handledPersisted.has(`${p.history_epoch ?? ''}:${p.seq}`)) return;
    if (currentStreamId && currentStreamId !== p.stream_id) return;
    const progress = progressBubbles.filter(({ message }) =>
      (!message.historySeq || message.historySeq === p.seq) && state.items.includes(message));
    const current = streamMessage && (!streamMessage.historySeq || streamMessage.historySeq === p.seq) ? streamMessage : null;
    const fragments = [...progress, ...(current ? [{ message: current, text: streamText }] : [])];
    // Process speech and yielded partials can persist several tool-separated
    // fragments together, even when the last event already released the bubble.
    // Keep the exact raw fragments until history verifies this seq's coverage.
    if ((p.from !== "final" || !current) && fragments.length > 1) {
      registerPersistedGroup(fragments, p);
      rememberPersisted(p);
      return;
    }
    const candidates = p.from === "final" && current ? [current] : fragments.map(fragment => fragment.message);
    if (candidates.length !== 1) return;
    if (p.history_epoch && p.seq < cursor()) {
      registerPersistedGroup(fragments, p);
      rememberPersisted(p);
      return;
    }
    const message = candidates[0];
    message.persistedFrom = p.from;
    message.persistedStreamId = p.stream_id;
    message.interim = p.from !== "final";
    bindPersisted(message, p.seq);
    // Some final rows cover all speech around tools; others contain only the
    // last fragment. Keep the tail binding, but let the exact durable row verify
    // whole-reply coverage before removing any earlier, unpersisted fragments.
    if (p.from === "final" && fragments.length > 1) registerPersistedGroup(fragments, p);
    rememberPersisted(p);
  }

  function rememberPersisted(persisted: PersistedSpeech) {
    handledPersisted.add(`${persisted.history_epoch ?? ''}:${persisted.seq}`);
    while (handledPersisted.size > 1000) handledPersisted.delete(handledPersisted.values().next().value!);
  }

  function registerPersistedGroup(fragments: SpeechFragment[], persisted: PersistedSpeech): void {
    const owner = options.historyOwner?.();
    if (owner) return owner.registerPersistedGroup(fragments, persisted);
    pendingPersistedGroups.set(persisted.seq, { fragments, persisted });
    while (pendingPersistedGroups.size > 40) pendingPersistedGroups.delete(pendingPersistedGroups.keys().next().value!);
    // History may already have advanced past this seq, including rows skipped
    // while the scene was live. Resolve now rather than waiting for another page.
    const existing = state.items.find((item): item is Message => item.kind === "message" && item.historySeq === persisted.seq);
    const row = recentHistory.get(persisted.seq) || (existing && {
      seq: persisted.seq, role: "assistant", content: existing.text,
    });
    if (row) mergePersistedHistory(row);
  }

  function persistedGroupTextMatches(fragments: SpeechFragment[], content: string) {
    const body = normalizeEcho(content);
    const texts = fragments.map(fragment => normalizeEcho(fragment.text));
    if (!texts.length || texts.some(text => !text)) return false;
    // Active-stream replay can start halfway through a reply (even halfway
    // through its first visible paragraph). The acknowledgement already pins
    // this group to one durable seq: verify the visible suffix, not an absent
    // prefix. Still require every fragment, in order, through the end of the row.
    for (let start = body.indexOf(texts[0]); start >= 0; start = body.indexOf(texts[0], start + 1)) {
      let remaining = body.slice(start);
      let matches = true;
      for (const text of texts) {
        remaining = remaining.trimStart();
        if (!remaining.startsWith(text)) { matches = false; break; }
        remaining = remaining.slice(text.length);
      }
      if (matches && !remaining.trim()) return true;
    }
    return false;
  }

  function resolvePersistedGroup(row: HistoryMessage) {
    const group = pendingPersistedGroups.get(Number(row.seq));
    if (!group || row.role === "user") return;
    const { fragments, persisted } = group;
    // Do not erase independently persisted speech, other scenes, or a group
    // whose boundaries cannot be confirmed from this exact history row.
    if (fragments.some(({ message }) => !state.items.includes(message) ||
        (message.historySeq && message.historySeq !== persisted.seq)) ||
        !persistedGroupTextMatches(fragments, row.content)) return;
    pendingPersistedGroups.delete(persisted.seq);
    const first = fragments[0].message;
    const members = new Set(fragments.map(fragment => fragment.message));
    const fragmentIds = new Set(fragments.map(fragment => fragment.message.id));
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
    state.items = state.items.filter(item => item === first || item.kind === "run" ||
      ((item.kind !== "message" || !members.has(item)) && item.historySeq !== persisted.seq));
    localEchoes = localEchoes.filter(echo => !members.has(echo.message));
  }

  function bindPersisted(message: Message, seq: number): void {
    const owner = options.historyOwner?.();
    if (owner) return owner.bindPersisted(message, seq);
    const existing = state.items.find((item): item is Message => item !== message && item.kind === "message" && item.historySeq === seq);
    message.historySeq = seq;
    if (existing) {
      moveMessageReferences(new Set([existing.id]), message.id);
      state.items = state.items.filter(item => item !== existing);
    }
    const row = recentHistory.get(seq);
    if (row) {
      mergePersistedHistory(row);
      if (message.proactive !== undefined && row.proactive !== message.proactive) cacheHistory([row], cursor());
    }
    else if (existing) {
      applyHistoryIdentity(message, existing);
      message.persistedText = existing.text;
      if (!message.streaming) {
        message.text = existing.text;
        if (message.role === 'user') options.onUserTextChanged(message);
      }
    }
    localEchoes = localEchoes.filter(echo => echo.message !== message && echo.message !== existing);
    orderHistoryItem(message);
    changed();
  }

  function mergePersistedHistory(row: HistoryMessage) {
    resolvePersistedGroup(row);
    const message = state.items.find((item): item is Message => item.kind === "message" &&
      item.historySeq === Number(row.seq) && item.role === (row.role === "user" ? "user" : "being"));
    if (!message) return false;
    applyHistoryIdentity(message, historyIdentity(row));
    message.historyContentError = row.role !== 'user' && !row.content.trim() && !message.text.trim();
    if (row.content.trim()) {
      message.persistedText = visibleMessageText(row.role, row.content);
      if (!message.streaming && message.text !== message.persistedText) {
        message.text = message.persistedText;
        if (message.role === 'user') options.onUserTextChanged(message);
      }
    }
    changed();
    return true;
  }

  function historyEchoFor(role: string, texts: string[], message: Message) {
    // A previous reply may have identical text. Only a row added after this
    // live fragment can be its history echo; never steal an older reply's row.
    const localIndex = state.items.indexOf(message);
    const candidates = state.items.filter((item, index): item is Message =>
      index > localIndex && item.kind === "message" && !!item.historySeq && !item.persistedStreamId &&
      item.role === role && texts.includes(normalizeEcho(item.text, role)));
    const exact = candidates.findLast(item => echoScenesMatch(item, message));
    if (exact || role !== "being") return exact;

    // A server can assign the canonical scene id while a reply is still live.
    // Only relax scene matching for the one persisted row appended after this
    // exact recent bubble; never collapse arbitrary equal text across scenes.
    const fallback = candidates.filter(item => echoTimesMatch(message, item));
    return fallback.length === 1 ? fallback[0] : null;
  }

  function noteLocalEcho(role: string, text: string, scene: MessageScene = state.activeScene, localMessage: Message | null = null, aliases: string[] = []): void {
    const owner = options.historyOwner?.();
    if (owner) return owner.noteLocalEcho(role, text, scene, localMessage, aliases);
    if (localMessage?.historySeq) return;
    const t = normalizeEcho(text, role);
    if (!t) return;
    const texts = [t, ...aliases.map(alias => normalizeEcho(alias, role)).filter(Boolean)];
    const message = localMessage || state.items.findLast((item): item is Message =>
      item.kind === "message" && item.role === role && item.sceneId === scene.sceneId && normalizeEcho(item.text, role) === t);
    if (!message) return;
    // History can win the race against message_stop. In that order the normal
    // history -> local echo matcher has not been registered yet, so reconcile
    // the already-rendered persisted row back into the live bubble here.
    const history = historyEchoFor(role, texts, message);
    if (history) {
      applyHistoryIdentity(message, history);
      moveMessageReferences(new Set([history.id]), message.id);
      state.items = state.items.filter(item => item !== history);
      changed();
      return;
    }
    localEchoes.push({ role, texts, message, notedAt: Date.now(), historyFloor: cursor() });
    if (localEchoes.length > 40) localEchoes.shift();
  }

  function moveMessageReferences(from: Set<string>, to: string) {
    for (const item of state.items as ChatItem[]) {
      if (item.kind === 'run' && item.progressMessageId && from.has(item.progressMessageId)) {
        item.progressMessageId = to;
      } else if (item.kind === 'message' && item.statusMessageId && from.has(item.statusMessageId)) {
        item.statusMessageId = to;
      }
    }
  }

  function echoScenesMatch(a: MessageScene = {}, b: MessageScene = {}) {
    if (!a.sceneId || !b.sceneId || a.sceneId === b.sceneId) return true;
    return a.legacySceneId === b.sceneId || b.legacySceneId === a.sceneId;
  }

  function applyHistoryIdentity(message: Message, history: Partial<Message>) {
    if (message.proactive === undefined && typeof history.proactive === 'boolean') message.proactive = history.proactive;
    if (history.historySeq) message.historySeq = history.historySeq;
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
    } else if (message.sceneId && history.sceneId && message.sceneId !== history.sceneId && !message.legacySceneId) {
      message.legacySceneId = history.sceneId;
    }
    orderHistoryItem(message);
  }

  function orderHistoryItem(message: ChatItem & { historySeq?: number }) {
    const items: (ChatItem & { historySeq?: number })[] = state.items;
    let index = items.indexOf(message);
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
    const misplaced = items.some((item, i) => item.historySeq &&
      (i < index ? item.historySeq > seq : i > index && item.historySeq < seq));
    if (misplaced) {
      items.splice(index, 1);
      const next = items.findIndex(item => item.historySeq && item.historySeq > seq);
      index = next >= 0 ? next : previousHistoryIndex(items.length) + 1;
      items.splice(index, 0, message);
    }

    // Weixin uses a scene per inbound turn. Live activity for that scene can
    // arrive before its user history row, even after the run has finished.
    if (message.kind === "message" && message.role === "user" && message.sceneId?.startsWith("wx-turn-")) {
      const activity = items.findIndex((item, i) => i < index && item.sceneId === message.sceneId &&
        (item.kind === "run" || (item.kind === "message" && item.role === "being")));
      if (activity < 0) return;
      const previous = previousHistoryIndex(index);
      const target = Math.max(activity, previous + 1);
      if (target < index) {
        items.splice(index, 1);
        items.splice(target, 0, message);
      }
    }
  }

  function consumeLocalEcho(role: string, text: string, scene: MessageScene, history: Partial<Message>) {
    if (role === 'user') {
      const body = visibleMessageText(role, text || '');
      const ids = messageReferences(body);
      if (ids.length) {
        const matching = state.items.filter((item): item is Message => item.kind === 'message' && item.role === 'user' && !item.historySeq &&
          !!item.attachmentViews?.some(view => ids.includes(view.message_id)));
        if (matching.length) {
          const item = matching[0]; item.text = body; item.queued = false;
          options.onUserTextChanged(item);
          const views = new Map(matching.flatMap(m => m.attachmentViews || []).map(view => [view.message_id, view]));
          item.attachmentViews = ids.flatMap(id => views.get(id) ?? []);
          applyHistoryIdentity(item, history);
          state.items = state.items.filter(other => other.kind !== "message" || other === item || !matching.includes(other));
          changed(); return true;
        }
      }
    }
    const t = normalizeEcho(text, role);
    if (!t) return false;
    const candidates = localEchoes.map((echo, index) => ({ echo, index })).filter(({ echo }) =>
      !echo.message.historySeq && state.items.includes(echo.message) && echo.role === role && echo.texts.includes(t) &&
      // Full rebuilds also revisit old identical user text. It cannot confirm a
      // submission made after that history cursor was already observed.
      (role !== "user" || !history.historySeq || history.historySeq > echo.historyFloor));
    // A progress update and the final answer can legitimately have equal text.
    candidates.sort((a, b) => Number(!!a.echo.message.interim) - Number(!!b.echo.message.interim));
    const exact = candidates.find(({ echo }) => echoScenesMatch(scene, echo.message));
    let match = exact;
    if (!match && role === "being") {
      const fallback = candidates.filter(({ echo }) =>
        Date.now() - echo.notedAt <= ECHO_SCENE_FALLBACK_MS &&
        echoTimesMatch(echo.message, history));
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

  return {
    noteLocalEcho, bindPersisted, registerPersistedGroup, acceptPersisted,
    echoScenesMatch, orderHistoryItem, applyHistoryIdentity, mergePersistedHistory, consumeLocalEcho,
    resetEpoch() {
      handledPersisted.clear();
      pendingPersistedGroups.clear();
      localEchoes = localEchoes.filter(echo => state.items.includes(echo.message));
      for (const echo of localEchoes) echo.historyFloor = 0;
    },
    prune() { localEchoes = localEchoes.filter(echo => state.items.includes(echo.message)); },
  };
}
