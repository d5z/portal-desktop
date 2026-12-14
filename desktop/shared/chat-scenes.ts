import type { ChatScene } from './types';

export interface SceneGroup { active: string; scenes: ChatScene[] }

/** Desktop and Web accept different legacy IDs in saved directories. */
export function isSceneGroup(value: unknown, validId: (id: unknown) => id is string): value is SceneGroup {
  const group = value as SceneGroup | null;
  if (!Array.isArray(group?.scenes) || !group.scenes.length) return false;
  const ids = new Set<string>();
  for (const scene of group.scenes) {
    const id = scene?.scene_id;
    const label = scene?.scene_meta?.scene_label;
    if (!validId(id) || ids.has(id) || typeof label !== 'string' || !label.trim() || label.length > 128) return false;
    ids.add(id);
  }
  return ids.has(group.active);
}
