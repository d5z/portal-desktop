import { TOWN_ENABLED } from '../../shared/environment';
import { t } from '../locales/app';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { CHAT_SCENE_ACTIVITY_LABELS, type ChatSceneActivity } from '../../shared/chat/activity';
import type {
  NotificationPreferences,
  NotificationSettings,
  NotificationTarget,
} from '../../shared/host/system';

const defaults: NotificationPreferences = {
  enabled: false,
  mail: false,
  firesides: false,
  bonfire: false,
  scenes: false,
};
export interface NativeNotification {
  on(event: 'click' | 'close', callback: () => void): unknown;
  on(event: 'failed', callback: (event: unknown, error: string) => void): unknown;
  show(): void;
  close(): void;
}
interface Options {
  supported(): boolean;
  focused(): boolean;
  create(options: { title: string; body: string }): NativeNotification;
  open(target: NotificationTarget): void;
  now?: () => number;
}

// Preferences are independent of Being credentials and can be set before pairing.
export class DesktopNotifications {
  private preferences = { ...defaults };
  private warning = '';
  private sceneEndpoint = '';
  private processingScenes = new Set<string>();
  private generation = -1;
  private active = new Map<NativeNotification, NotificationTarget | undefined>();
  private recent = new Map<string, number>();
  constructor(
    private directory: string,
    private options: Options,
  ) {}

  async load() {
    try {
      const saved = JSON.parse(
        await readFile(path.join(this.directory, 'notifications.json'), 'utf8'),
      );
      this.preferences = this.validate(saved);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        this.warning = t('notificationSettingsFailed');
    }
  }
  private validate(patch: unknown): NotificationPreferences {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch))
      throw new Error(t('invalidNotificationSettings'));
    for (const [key, value] of Object.entries(patch)) {
      if (!Object.hasOwn(defaults, key) || typeof value !== 'boolean')
        throw new Error(t('invalidNotificationSwitch'));
    }
    const next = { ...this.preferences, ...patch };
    return TOWN_ENABLED ? next : { ...defaults, enabled: next.enabled, scenes: next.scenes };
  }
  get state(): NotificationSettings {
    const supported = this.options.supported();
    return {
      preferences: { ...this.preferences },
      supported,
      message:
        this.warning ||
        (supported
          ? t(TOWN_ENABLED ? 'backgroundAlertsHelp' : 'chatAlertsHelp')
          : t('notificationsUnsupported')),
    };
  }
  async save(patch: unknown) {
    const next = this.validate(patch);
    await mkdir(this.directory, { recursive: true });
    const file = path.join(this.directory, 'notifications.json');
    await writeFile(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
    await rename(file + '.tmp', file);
    this.preferences = next;
    this.warning = '';
    for (const [notification, target] of this.active) {
      if (!next.enabled || (target && !next[target.channel])) this.close(notification);
    }
    return this.state;
  }
  reset(generation: number) {
    if (this.generation === generation) return;
    this.generation = generation;
    this.processingScenes.clear();
    this.clear();
  }
  clear() {
    for (const notification of this.active.keys()) this.close(notification);
    this.recent.clear();
  }
  private close(notification: NativeNotification) {
    this.active.delete(notification);
    try {
      notification.close();
    } catch {
      /* OS may already have dismissed it. */
    }
  }
  receiveSceneActivity(endpoint: string, activity: Record<string, ChatSceneActivity>) {
    if (endpoint !== this.sceneEndpoint) {
      this.sceneEndpoint = endpoint;
      this.processingScenes.clear();
    }
    for (const sceneId of this.processingScenes)
      if (!Object.hasOwn(activity, sceneId)) this.processingScenes.delete(sceneId);
    for (const [sceneId, status] of Object.entries(activity)) {
      if (['thinking', 'replying', 'working', 'waiting'].includes(status))
        this.processingScenes.add(sceneId);
      else if (status !== 'reconnecting') {
        const completed = status === 'done' && this.processingScenes.has(sceneId);
        this.processingScenes.delete(sceneId);
        if (completed) this.receive({ channel: 'scenes', sceneId, endpoint });
      }
    }
  }
  receive(target: NotificationTarget) {
    if (
      !this.preferences.enabled ||
      !this.preferences[target.channel] ||
      !this.options.supported() ||
      this.options.focused()
    )
      return;
    const now = (this.options.now || Date.now)();
    // Town channels throttle bursts; scene and Work events are deduplicated at their source.
    const key =
      target.channel === 'scenes'
        ? JSON.stringify([target.channel, target.endpoint, target.sceneId])
        : target.channel;
    const last = this.recent.get(key);
    if (target.channel !== 'scenes' && last !== undefined && now - last < 5000) return;
    this.recent.set(key, now);
    if (this.recent.size > 500) this.recent.delete(this.recent.keys().next().value!);
    if (target.channel === 'scenes') {
      const content = target.failedRun
        ? { title: CHAT_SCENE_ACTIVITY_LABELS['task-failed'], body: t('viewTaskFailure') }
        : { title: t('chatComplete'), body: t('chatReplyReady') };
      this.show(content, target);
      return;
    }
    const label = { mail: t('directMessages'), firesides: t('fireside'), bonfire: t('bonfire') }[
      target.channel
    ];
    this.show({ title: label, body: t('newMessage', { label }) }, target);
  }
  test() {
    if (!this.preferences.enabled) throw new Error(t('enableDesktopNotificationsFirst'));
    if (!this.options.supported()) throw new Error(t('notificationsUnsupported'));
    if (
      !this.show({
        title: t('testNotification'),
        body: t(TOWN_ENABLED ? 'desktopNotificationsAreWorkingYouCan' : 'chatAlertTest'),
      })
    )
      throw new Error(this.warning);
  }
  private show(content: { title: string; body: string }, target?: NotificationTarget) {
    try {
      // Retain native objects for click callbacks, with a bounded lifetime set.
      while (this.active.size >= 20) this.close(this.active.keys().next().value!);
      const notification = this.options.create(content);
      const generation = this.generation;
      this.active.set(notification, target);
      notification.on('click', () => {
        const valid =
          this.active.has(notification) &&
          generation === this.generation &&
          this.preferences.enabled;
        this.close(notification);
        if (valid && target && this.preferences[target.channel]) this.options.open(target);
      });
      notification.on('close', () => this.active.delete(notification));
      notification.on('failed', (_, error) => {
        this.active.delete(notification);
        // Only expose the known denial code. Native error text can contain local details.
        this.warning = /\bUNErrorDomain(?:\s+(?:Code=|error\s+)?|\s*错误\s*)1\b/i.test(error)
          ? t('notificationsNotAllowed')
          : t('couldntShowTheNotificationCheckSystem');
      });
      notification.show();
      return true;
    } catch {
      this.warning = t('notificationFailure');
      return false;
    }
  }
}
