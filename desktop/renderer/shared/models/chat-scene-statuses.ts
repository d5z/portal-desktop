import type { ChatScene } from '../../../shared/chat/scenes';
import type { ChatSceneActivity, SceneOutbox } from '../../../shared/chat/activity';

export class ChatSceneStatuses {
  live: Record<string, ChatSceneActivity> = {};
  outbox = new Map<string, SceneOutbox>();
  failedTasks = new Map<string, string[]>();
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

  observe(activity: Record<string, ChatSceneActivity>, outbox?: unknown, failedTasks?: unknown) {
    this.failedTasks.clear();
    if (failedTasks && typeof failedTasks === 'object' && !Array.isArray(failedTasks)) {
      for (const [scene, ids] of Object.entries(failedTasks)) {
        if (
          (activity[scene] === 'task-failed' || activity[scene] === 'callback-failed') &&
          Array.isArray(ids) &&
          ids.length &&
          ids.length <= 200 &&
          ids.every((id) => typeof id === 'string' && /^sub_[a-zA-Z0-9_-]{1,100}$/.test(id))
        )
          this.failedTasks.set(scene, [...new Set<string>(ids)]);
      }
    }
    // A frame from an older build can report activity without queue counts.
    this.outbox = new Map();
    if (outbox && typeof outbox === 'object' && !Array.isArray(outbox)) {
      for (const id of Object.keys(activity)) {
        const count = (outbox as Record<string, SceneOutbox>)[id];
        if (
          count &&
          Number.isSafeInteger(count.queued) &&
          count.queued >= 0 &&
          Number.isSafeInteger(count.failed) &&
          count.failed >= 0
        )
          this.outbox.set(id, count);
      }
    }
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
