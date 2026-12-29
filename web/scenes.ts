import { t } from './locales';
import { messages, t as sharedText } from '../desktop/shared/locales/common';
import { isSceneGroup, type SceneGroup, type ChatScene } from '../desktop/shared/chat/scenes';

export interface WebScenes extends SceneGroup {
  scope: 'current' | 'all';
  generatedMainTitle?: string;
}
const key = (endpoint: string) => 'town-web:scenes:' + endpoint;
const validId = (id: unknown): id is string =>
  typeof id === 'string' && id.length > 0 && id.length <= 256 && !/[\u0000-\u0020]/.test(id);

// Feishu messages belong to the current Being's history, but the gateway owns
// their scene. Open them via the history jump without adding a Web send target.
export function searchableScene(group: WebScenes | undefined, id: string) {
  return (
    !id ||
    (group !== undefined &&
      (group.scenes.some((scene) => scene.scene_id === id) ||
        (id.startsWith('feishu-') && validId(id.slice('feishu-'.length)))))
  );
}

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
    const scene = make(sharedText('mainChat'));
    const group: WebScenes = {
      active: scene.scene_id,
      scope: 'current',
      scenes: [scene],
      generatedMainTitle: scene.scene_meta.scene_label,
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
    (group.generatedMainTitle === main.scene_meta.scene_label ||
      Object.values(messages.mainChat).some((label) => label === main.scene_meta.scene_label))
  ) {
    main.scene_meta.scene_label = sharedText('mainChat');
    group.generatedMainTitle = main.scene_meta.scene_label;
  } else {
    delete group.generatedMainTitle;
  }
  return { ...group, active: main.scene_id, scope: 'current' };
}

// Initialization also writes the directory. Serialize it with edits across tabs.
export function openScenes(endpoint: string) {
  return navigator.locks.request(key(endpoint), () => loadScenes(endpoint));
}

export function editScenes(
  endpoint: string,
  active: string,
  change: { create: string } | { remove: string },
): Promise<WebScenes> {
  return navigator.locks.request(key(endpoint), () => {
    const group = loadScenes(endpoint);
    if ('create' in change) {
      const name = change.create.trim();
      if (!name || name.length > 128 || /[\u0000-\u001f]/.test(name))
        throw Error(t('invalidSceneName'));
      if (group.scenes.length >= 500) throw Error(t('sceneLimit'));
      const scene = make(name);
      group.scenes.push(scene);
      group.active = scene.scene_id;
    } else {
      const index = group.scenes.findIndex((scene) => scene.scene_id === change.remove);
      if (index <= 0) throw Error(t('couldntLoadChats'));
      group.scenes.splice(index, 1);
      if (group.scenes.some((scene) => scene.scene_id === active)) group.active = active;
    }
    try {
      localStorage.setItem(key(endpoint), JSON.stringify(group));
    } catch {
      throw Error(t('sceneSaveFailed'));
    }
    return group;
  });
}
