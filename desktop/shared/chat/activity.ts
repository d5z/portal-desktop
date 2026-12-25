import { localizedLabels } from '../i18n';
import { t } from '../locales/common';
export type SceneOutbox = { queued: number; failed: number };
export type ChatSceneActivity =
  | 'queued'
  | 'thinking'
  | 'replying'
  | 'working'
  | 'waiting'
  | 'reconnecting'
  | 'timeout'
  | 'done'
  | 'error'
  | 'send-failed'
  | 'task-failed'
  | 'result-ready'
  | 'callback-failed'
  | 'stopped';
export const CHAT_SCENE_ACTIVITY_LABELS: Record<ChatSceneActivity, string> = localizedLabels({
  queued: () => t('queued'),
  thinking: () => t('thinking'),
  replying: () => t('replying'),
  working: () => t('working'),
  waiting: () => t('waiting'),
  reconnecting: () => t('reconnecting'),
  timeout: () => t('replyTimeout'),
  done: () => t('replied'),
  error: () => t('executionFailed'),
  stopped: () => t('stopped'),
  'send-failed': () => t('sendFailed'),
  'task-failed': () => t('backgroundTaskFailed'),
  'result-ready': () => t('resultReady'),
  'callback-failed': () => t('callbackFailed'),
});
export function isChatSceneActivityMap(
  activity: unknown,
): activity is Record<string, ChatSceneActivity> {
  if (!activity || typeof activity !== 'object' || Array.isArray(activity)) return false;
  const entries = Object.entries(activity);
  return (
    entries.length <= 500 &&
    entries.every(
      ([id, status]) =>
        id.length > 0 &&
        id.length <= 256 &&
        typeof status === 'string' &&
        Object.hasOwn(CHAT_SCENE_ACTIVITY_LABELS, status),
    )
  );
}
export const CHAT_SCENE_ACTIVITY_ACTIONS: Partial<Record<ChatSceneActivity, string>> =
  localizedLabels({
    'send-failed': () => t('sendFailedHelp'),
    'task-failed': () => t('backgroundTaskHelp'),
    error: () => t('executionFailedHelp'),
    timeout: () => t('replyTimeoutHelp'),
  });
