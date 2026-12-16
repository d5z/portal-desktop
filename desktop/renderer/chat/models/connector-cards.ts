import {
  chatConnectorAction,
  connectorInstallReply,
  type ChatConnectorAction,
  type ChatConnectorRecord,
} from '../../../shared/chat/connectors';
import type { ChatItem, Message } from './chat';
import { inCurrentScene } from './scenes';
import { placeReplyActivity } from './reply-bubbles';
import { type MessageScene } from '../../shared/models/chat-activity';

export function connectorCardKey(action: ChatConnectorAction) {
  if (action.kind === 'connect') return 'connect:' + action.releaseId;
  if (action.kind === 'reauthorize') return 'reauthorize:' + action.reference;
  return 'enable:' + action.request_id;
}

type ConnectorEntry =
  | { action: ChatConnectorAction; turnId?: string; savedRecord?: ChatConnectorRecord }
  | { record: ChatConnectorRecord };

export function connectorCards(timeline: ChatItem[], scene: MessageScene) {
  const items = placeReplyActivity(timeline);
  const cards = new Map<string, Map<string, ConnectorEntry>>();
  const replies = new Map<string | undefined, Message>();
  const latestUser = items.findLastIndex(
    (item) => item.kind === 'message' && item.role === 'user' && inCurrentScene(item, scene),
  );
  const entriesFor = (itemId: string) => {
    const entries = cards.get(itemId) ?? new Map<string, ConnectorEntry>();
    cards.set(itemId, entries);
    return entries;
  };
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (item.kind === 'message' && item.role === 'user') {
      replies.delete(item.sceneId);
    } else if (item.kind === 'message' && item.role === 'being') {
      if (item.streaming) {
        if (!replies.has(item.sceneId)) replies.set(item.sceneId, item);
        continue;
      }
      for (const record of item.connectorRecords ?? []) {
        const action =
          record.kind === 'connect' &&
          record.key.startsWith('connect:') &&
          (record.status === 'available' || record.status === 'connecting') &&
          inCurrentScene(item, scene)
            ? chatConnectorAction({
                kind: 'connect',
                releaseId: record.key.slice('connect:'.length),
              })
            : undefined;
        entriesFor(item.id).set(record.key, action ? { action, savedRecord: record } : { record });
      }
      if (item.interim || item.persistedFrom === 'partial' || !item.text.trim()) continue;
      if (!replies.has(item.sceneId)) replies.set(item.sceneId, item);
      if (!inCurrentScene(item, scene)) continue;
      const action = connectorInstallReply(item.text);
      if (action) {
        const key = connectorCardKey(action);
        const entries = entriesFor(item.id);
        if (!entries.has(key)) entries.set(key, { action });
      }
    }
    if (item.kind === 'run' && !item.autonomousOrigin && inCurrentScene(item, scene)) {
      const reply = replies.get(item.sceneId);
      if (!reply || reply.streaming || !item.end || item.waitingForReply) continue;
      const host = reply;
      const turnId =
        latestUser >= 0 && i > latestUser && item.outcome !== 'stopped'
          ? items[latestUser].id
          : undefined;
      const actions = item.entries.flatMap(
        (entry) => entry.connectorActions ?? (entry.connectorAction ? [entry.connectorAction] : []),
      );
      for (const action of actions) {
        const key = connectorCardKey(action);
        const entries = entriesFor(host.id);
        const saved = entries.get(key);
        if (saved && 'action' in saved && saved.savedRecord) continue;
        if (
          saved &&
          'record' in saved &&
          (i <= latestUser || action.kind === 'connect') &&
          ['ready', 'cancelled', 'expired'].includes(saved.record.status)
        )
          continue;
        entries.set(key, {
          action,
          turnId:
            action.kind === 'reauthorize' || action.kind === 'dev_feishu_tool_lookup'
              ? undefined
              : turnId,
        });
      }
    }
  }
  // A fresh receipt changes the reference's expiry, while the OAuth account
  // stays the same. Keep the newest receipt per account on each reply.
  for (const entries of cards.values()) {
    const latest = new Map<string, { key: string; expiry: number }>();
    for (const [key, entry] of entries) {
      const action =
        'action' in entry
          ? entry.action
          : entry.record.kind === 'reauthorize' && key.startsWith('reauthorize:')
            ? chatConnectorAction({
                kind: 'reauthorize',
                reference: key.slice('reauthorize:'.length),
              })
            : undefined;
      if (action?.kind !== 'reauthorize') continue;
      const target = action.releaseId + '/' + action.connectionId;
      const expiry = Date.parse(action.expires_at);
      const previous = latest.get(target);
      if (previous && previous.expiry > expiry) {
        entries.delete(key);
      } else {
        if (previous) entries.delete(previous.key);
        latest.set(target, { key, expiry });
      }
    }
  }
  return cards;
}
