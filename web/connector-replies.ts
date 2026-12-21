import { connectorCards, connectorCardKey } from '../desktop/renderer/chat/models/connector-cards';
import { inCurrentScene } from '../desktop/renderer/chat/models/scenes';
import { connectorInstallReply } from '../desktop/shared/chat/connectors';

// Only Web accepts a trailing install receipt. Keep the actual message intact for history.
export function webConnectorCards(...[timeline, scene]: Parameters<typeof connectorCards>) {
  const cards = connectorCards(timeline, scene);
  const bodies = new Map<string, string>();
  for (const item of timeline) {
    if (
      item.kind !== 'message' ||
      item.role !== 'being' ||
      item.streaming ||
      item.interim ||
      item.persistedFrom === 'partial' ||
      !inCurrentScene(item, scene) ||
      !item.text.includes('"_connector_action_v1"')
    )
      continue;

    const text = item.text.trim();
    const start = text.lastIndexOf('{', text.lastIndexOf('"_connector_action_v1"'));
    if (start < 0) continue;
    const prefix = text.slice(0, start);
    const fence = /(?:^|\r?\n)[ \t]*`{3}(?:json)?[ \t]*\r?\n[ \t]*$/i.exec(prefix);
    const body = prefix.slice(0, fence?.index);
    if (body && !/\n[ \t]*$/.test(body)) continue;
    if ((body.match(/^ {0,3}(?:`{3,}|~{3,})/gm)?.length ?? 0) % 2) continue;

    // Reuse Desktop's exact schema, environment and release checks. Tool results take priority.
    const action = connectorInstallReply(text.slice(body.length));
    if (!action) continue;
    const key = connectorCardKey(action);
    const entries = cards.get(item.id);
    if (!entries) cards.set(item.id, new Map([[key, { action }]]));
    else if (!entries.has(key)) continue;
    bodies.set(item.id, body.trimEnd());
  }
  return { cards, bodies };
}
