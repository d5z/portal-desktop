export type ChatSceneActivity = 'queued' | 'thinking' | 'replying' | 'working' | 'waiting' | 'reconnecting' | 'timeout' | 'done' | 'error' | 'send-failed' | 'task-failed' | 'result-ready' | 'callback-failed' | 'stopped';
export const CHAT_SCENE_ACTIVITY_LABELS: Record<ChatSceneActivity, string> = {
  queued: '排队中', thinking: '思考中', replying: '回复中', working: '执行中', waiting: '等待回复',
  reconnecting: '恢复连接中', timeout: '等待超时', done: '已回复', error: '执行异常', stopped: '已停止',
  'send-failed': '消息未发送', 'task-failed': '后台任务失败', 'result-ready': '子任务已有结果', 'callback-failed': '子任务回传未确认',
};
export function isChatSceneActivityMap(activity: unknown): activity is Record<string, ChatSceneActivity> {
  if (!activity || typeof activity !== 'object' || Array.isArray(activity)) return false;
  const entries = Object.entries(activity);
  return entries.length <= 500 && entries.every(([id, status]) => id.length > 0 && id.length <= 256 &&
    typeof status === 'string' && Object.hasOwn(CHAT_SCENE_ACTIVITY_LABELS, status));
}
export const CHAT_SCENE_ACTIVITY_ACTIONS: Partial<Record<ChatSceneActivity, string>> = {
  'send-failed': '有附件消息未能发送。打开对话，在输入框上方查看原因，重试附件处理或删除排队消息。',
  'task-failed': '后台任务未完成。打开对话的执行详情查看原因；需要继续时，请让 Being 修正后重试。',
  error: '本轮执行遇到异常。打开对话查看错误详情；修正原因后再重试。',
  timeout: '尚未收到回复。打开对话核对执行记录和连接状态，确认后再重试。',
};
