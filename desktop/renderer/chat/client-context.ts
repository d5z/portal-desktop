import { SceneQueueStore } from './runtime/queue';
import type { ChatScene } from '../../shared/chat/scenes';
import { HistoryCache } from './history/history-cache';
import { handleClientCommand } from './services/client-commands';

// The sandboxed background window shares the desktop conversation’s origin and session.
// No remote content, preload, credentials, or dependency on the visible window.
Object.assign(window, {
  hasSceneSends: SceneQueueStore.hasPending,
  async clientCommand(
    cacheScope: string,
    verb: string,
    args: string,
    sceneId?: string,
    knownScenes: ChatScene[] | null = [],
  ) {
    const cache = new HistoryCache(cacheScope);
    try {
      return await handleClientCommand(
        {
          context: (id, limit) => cache.context(id, limit),
          scenes: async () => {
            const found = new Map((await cache.scenes()).map((scene) => [scene.sceneId, scene]));
            for (const scene of knownScenes || [])
              found.set(scene.scene_id, {
                sceneId: scene.scene_id,
                messageCount: 0,
                ...found.get(scene.scene_id),
                label: scene.scene_meta.scene_label,
              });
            return [...found.values()];
          },
        },
        verb,
        args,
        sceneId,
      );
    } finally {
      cache.close();
    }
  },
});
