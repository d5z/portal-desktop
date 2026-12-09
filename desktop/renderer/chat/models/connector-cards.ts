import { chatConnectorAction, connectorInstallReply, type ChatConnectorAction, type ChatConnectorRecord } from '../../../shared/chat-connectors';
import type { ChatItem, Message } from './chat';
import { inCurrentScene, type MessageScene } from './scenes';

export function connectorCardKey(action: ChatConnectorAction) {
  if (action.kind === 'connect') return 'connect:' + action.releaseId;
  if (action.kind === 'reauthorize') return 'reauthorize:' + action.reference;
  return 'enable:' + action.request_id;
}

type ConnectorEntry = { action: ChatConnectorAction; turnId?: string; savedRecord?: ChatConnectorRecord } | { record: ChatConnectorRecord };

export function connectorCards(items: ChatItem[], scene: MessageScene) {
  const cards = new Map<string, Map<string, ConnectorEntry>>();
  const replies = new Map<string | undefined, Message>();
  const latestUser = items.findLastIndex(item => item.kind === 'message' && item.role === 'user' && inCurrentScene(item, scene));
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
        const action = record.kind === 'connect' && record.key.startsWith('connect:') &&
          (record.status === 'available' || record.status === 'connecting') && inCurrentScene(item, scene)
          ? chatConnectorAction({ kind: 'connect', releaseId: record.key.slice('connect:'.length) }) : undefined;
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
      const turnId = latestUser >= 0 && i > latestUser && item.outcome !== 'stopped' ? items[latestUser].id : undefined;
      const actions = item.entries.flatMap(entry => entry.connectorActions ?? []);
      const containsReceipt = actions.some(action =>
        action.kind === 'connector_tool_enablement_ref' || action.kind === 'connector_tool_enablement');
      for (const action of actions) {
        if (action.kind === 'connector_tool_enablement_lookup') {
          const latest = actions.findLast(candidate => candidate.kind === 'connector_tool_enablement_lookup' &&
            candidate.installation_id === action.installation_id && candidate.export === action.export);
          if (!turnId || containsReceipt || latest !== action) continue;
        }
        const key = connectorCardKey(action);
        const entries = entriesFor(host.id);
        const saved = entries.get(key);
        if (saved && 'action' in saved && saved.savedRecord) continue;
        if (saved && 'record' in saved && (i <= latestUser || action.kind === 'connect') &&
            ['ready', 'cancelled', 'expired'].includes(saved.record.status)) continue;
        entries.set(key, { action, turnId: action.kind === 'reauthorize' || action.kind === 'connector_tool_enablement_lookup' ? undefined : turnId });
      }
    }
  }
  return cards;
}
