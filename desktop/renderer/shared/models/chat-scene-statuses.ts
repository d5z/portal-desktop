import type { ChatScene } from '../../../shared/chat/scenes';
import type { ChatSceneActivity } from '../../../shared/chat/activity';

export class ChatSceneStatuses {
  live: Record<string, ChatSceneActivity> = {};
  liveSince = new Map<string, number>();
  private recovered: Record<string, ChatSceneActivity> = {};
  private observed = new Set<string>();

  get current() {
    return { ...this.recovered, ...this.live };
  }

  unobservedSceneIds(scenes: ChatScene[]) {
    if (scenes.length < 2) return [];
    return scenes.map((scene) => scene.scene_id).filter((id) => !this.observed.has(id));
  }

  recover(activity: Record<string, ChatSceneActivity>) {
    this.recovered = Object.fromEntries(
      Object.entries(activity).filter(([id]) => !this.observed.has(id)),
    );
  }

  observe(activity: Record<string, ChatSceneActivity>) {
    // Publishing a different room must not restart this room's status animation.
    const now = Date.now();
    this.liveSince = new Map(
      Object.entries(activity).map(([id, status]) => [
        id,
        this.live[id] === status ? (this.liveSince.get(id) ?? now) : now,
      ]),
    );
    this.live = activity;
    for (const id of Object.keys(activity)) {
      this.observed.add(id);
      delete this.recovered[id];
    }
  }
}
