import { messages, t } from './locales';
import { isSceneGroup, type SceneGroup, type ChatScene } from '../desktop/shared/chat/scenes';

export interface WebScenes extends SceneGroup {
  scope: 'current' | 'all';
}
const key = (endpoint: string) => 'town-web:scenes:' + endpoint;
const validId = (id: unknown): id is string =>
  typeof id === 'string' && id.length > 0 && id.length <= 256 && !/[\u0000-\u0020]/.test(id);
const make = (name: string): ChatScene => ({
  scene_id: 'web-' + crypto.randomUUID(),
  scene_meta: { client: 'town-web', scene_label: name },
});
export function loadScenes(
  endpoint: string,
  storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage,
): WebScenes {
  const raw = storage.getItem(key(endpoint));
  if (raw === null) {
    const scene = make(t('mainChat'));
    const group: WebScenes = {
      active: scene.scene_id,
      scope: 'current',
      scenes: [scene],
    };
    storage.setItem(key(endpoint), JSON.stringify(group));
    return group;
  }
  const group = JSON.parse(raw) as WebScenes;
  if (
    !group ||
    !['current', 'all'].includes(group.scope) ||
    group.scenes?.length > 500 ||
    !isSceneGroup(group, validId)
  )
    throw new Error(t('couldntLoadChatsForThisBeing'));
  const main = group.scenes[0];
  if (
    main.scene_id.startsWith('web-') &&
    main.scene_meta.client === 'town-web' &&
    Object.values(messages.mainChat).some((label) => label === main.scene_meta.scene_label)
  ) {
    main.scene_meta.scene_label = t('mainChat');
  }
  return { ...group, active: main.scene_id, scope: 'current' };
}
