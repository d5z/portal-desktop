import type { MessageScene } from '../../shared/models/chat-activity';
import { t } from '../../locales/chat-runtime';
import type { ChatItem } from './chat';

export type HistoryScope = 'current' | 'all';
export const MESSAGE_GROUP_GAP_MS = 60_000;

const sceneTransitionPattern = /^【新消息来自 scene「[^」\r\n]{1,256}」】\r?\n\r?\n/;

/** Add a small wire-only cue when consecutive conversation messages cross scenes. */
export function withSceneTransition(
  text: string,
  current: MessageScene,
  previous?: MessageScene,
): string {
  if (!current.sceneId || !previous?.sceneId || current.sceneId === previous.sceneId) return text;
  const sceneId = current.sceneId
    .replace(/[\r\n」]/g, ' ')
    .trim()
    .slice(0, 128);
  if (!sceneId) return text;
  const label = (current.sceneLabel || '')
    .replace(/[\r\n」]/g, ' ')
    .trim()
    .slice(0, 96);
  const identity = label && label !== sceneId ? `${label} · ID: ${sceneId}` : `ID: ${sceneId}`;
  // i18n-ignore: The scene transition marker must match the stored history format.
  return `【新消息来自 scene「${identity}」】\n\n${stripSceneTransition(text)}`;
}

/** Keep the transport cue out of the user's editable and rendered body. */
export function stripSceneTransition(text: string): string {
  return text.replace(sceneTransitionPattern, '');
}

/** Return the short transport cue so the waiting UI can surface it unobtrusively. */
export function sceneTransitionNotice(text: string): string {
  return text.match(sceneTransitionPattern)?.[0].trim() || '';
}

export function messageScene(value: unknown): MessageScene {
  if (!value || typeof value !== 'object') return {};
  const data = value as Record<string, unknown>;
  const meta = data.scene_meta as Record<string, unknown> | undefined;
  const id = typeof data.scene_id === 'string' ? data.scene_id : '';
  const label = data.scene_label || meta?.scene_label;
  return id
    ? {
        sceneId: id,
        sceneLabel: typeof label === 'string' ? label.trim().slice(0, 128) || undefined : undefined,
      }
    : {};
}

export function sceneName(
  scene: MessageScene,
  current: MessageScene,
  names: Record<string, string> = {},
): string {
  const localName =
    scene.sceneId && Object.hasOwn(names, scene.sceneId) ? names[scene.sceneId] : undefined;
  return (
    localName ||
    (scene.sceneId && scene.sceneId === current.sceneId ? current.sceneLabel : undefined) ||
    scene.sceneLabel ||
    scene.sceneId ||
    t('unlabeledConversation')
  );
}

/** Unaddressed Being messages belong to the shared timeline, not a user room.
 * Do not use this display rule for stream ownership or queued-reply matching.
 */
export function isGlobalBeingMessage(item: ChatItem): boolean {
  return !item.sceneId && item.kind === 'message' && item.role === 'being';
}

export function sceneItems(
  items: ChatItem[],
  scope: HistoryScope,
  current: MessageScene,
  showSbsMessages = true,
): ChatItem[] {
  // Autonomous process records live in the header; keep their data for recovery.
  if (items.some((item) => item.kind === 'run' && item.autonomousOrigin))
    items = items.filter((item) => item.kind !== 'run' || !item.autonomousOrigin);
  // Keep handoff markers for stream/history reconciliation, outside the transcript.
  if (items.some((item) => item.kind === 'separator' && item.handoffMarker))
    items = items.filter((item) => !(item.kind === 'separator' && item.handoffMarker));
  if (items.some((item) => item.kind === 'separator' && item.stopMarker)) {
    const representedStops = new Set(
      items.flatMap((item) =>
        item.kind === 'run' && item.stopHistorySeq ? [item.stopHistorySeq] : [],
      ),
    );
    const lastUserByScene = new Map(
      items.flatMap((item, index) =>
        item.kind === 'message' && item.role === 'user' ? [[item.sceneId, index] as const] : [],
      ),
    );
    items = items.filter(
      (item, index) =>
        !(
          item.kind === 'separator' &&
          item.stopMarker &&
          (representedStops.has(item.historySeq!) ||
            (lastUserByScene.get(item.sceneId) ?? -1) > index)
        ),
    );
  }
  if (scope === 'all') return items;
  // The SBS switch controls shared reply content, independently of header activity.
  const shared = (item: ChatItem) =>
    isGlobalBeingMessage(item) ||
    (!item.sceneId && (item.kind === 'run' || (item.kind === 'separator' && item.marker === true)));
  if (!showSbsMessages) items = items.filter((item) => !shared(item));
  return scope === 'current' && current.sceneId
    ? items.filter((item) => inCurrentScene(item, current) || shared(item))
    : items;
}

// A shared history view can display other scenes. A receipt needs the same
// destination or a previously known alias, never one inferred from the content.
export function sameDeliveryScene(a: MessageScene, b: MessageScene): boolean {
  return (
    a.sceneId === b.sceneId ||
    (!!a.sceneId &&
      !!b.sceneId &&
      ((!a.strict && a.legacySceneId === b.sceneId) ||
        (!b.strict && b.legacySceneId === a.sceneId)))
  );
}

// Legacy Loom keeps shared history; managed sessions use strict scene boundaries.
export function inCurrentScene(scene: MessageScene, current: MessageScene): boolean {
  return (
    !current.sceneId ||
    (!scene.sceneId && !current.strict) ||
    scene.sceneId === current.sceneId ||
    (!current.strict && !!current.legacySceneId && scene.sceneId === current.legacySceneId)
  );
}
