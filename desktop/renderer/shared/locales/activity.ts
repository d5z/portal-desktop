import { translator } from '../../../shared/i18n';

export const messages = {
  inProgress: { en: 'In progress', zh: '进行中' },
  detailUnavailable: {
    en: 'Could not load this step. Reopen to retry.',
    zh: '此步骤加载失败，请重新展开重试。',
  },
  runFailed: { en: 'Run failed', zh: '执行失败' },
  stopped: { en: 'Stopped', zh: '已停止' },
  reasoningDetails: { en: 'Reasoning details', zh: '思考过程' },
  failed: { en: 'Failed', zh: '失败' },
  activity: { en: 'Activity', zh: '执行过程' },
  durationSeconds: { en: '{seconds}s', zh: '{seconds} 秒' },
  durationMinutes: { en: '{minutes}m {seconds}s', zh: '{minutes} 分钟 {seconds} 秒' },
  thinking: { en: 'Thinking', zh: '思考' },
  waitingForReasoningFromServer: {
    en: 'Waiting for reasoning from server…',
    zh: '等待服务端返回思考内容…',
  },
  exitCode: { en: 'Exit code', zh: '退出码' },
  duration: { en: 'Duration', zh: '耗时' },
  s: { en: 's', zh: '秒' },
  outputSize: { en: 'Output size', zh: '输出大小' },
  bytes: { en: 'bytes', zh: '字节' },
  arguments: { en: 'Arguments', zh: '参数' },
  result: { en: 'Result', zh: '返回结果' },
  outputTruncated: {
    en: 'Output truncated. Only retained content is shown.',
    zh: '输出已截断，仅展示保留的内容。',
  },
  runningCount: { en: '{running} running', zh: '{running} 项运行中' },
  queuedCount: { en: '{queued} queued', zh: '{queued} 项排队中' },
  timedOut: { en: 'Timed out', zh: '超时' },
  budgetExhausted: { en: 'Budget exhausted', zh: '预算用尽' },
  statusCount: { en: '{value}: {length}', zh: '{length} 项{value}' },
  stoppedCount: { en: '{stopped} stopped', zh: '{stopped} 项已停止' },
  unknownCount: { en: '{unknown} unconfirmed', zh: '{unknown} 项状态待确认' },
  allDone: { en: 'All done', zh: '全部完成' },
  viewSubagentRunDetails: { en: 'View subagent run details', zh: '查看子智能体执行详情' },
  subagents: { en: 'Subagents · {count}', zh: '子智能体 · {count} 项' },
  runSummary: { en: '{label} · {duration} elapsed', zh: '{label} · 用时 {duration}' },
  elapsed: { en: 'Elapsed', zh: '用时' },
  workspaceRegistrationFailed: {
    en: 'Third-party call returned, but workspace registration failed. ',
    zh: '第三方调用已返回，但工作区保存登记失败：',
  },
  generatedFiles: { en: 'Generated files', zh: '生成的文件' },
  phaseEnded: {
    en: 'Phase ended. Final reply unconfirmed.',
    zh: '已收到阶段结束事件，最终回复待确认。',
  },
  sseEnded: {
    en: 'Reached the end of the SSE response. Final reply unconfirmed.',
    zh: '已读到 SSE 响应末尾，最终回复待确认。',
  },
  streamEnded: {
    en: 'Server event stream ended. Final reply unconfirmed.',
    zh: '服务端事件流已结束，最终回复待确认。',
  },
  checkingHistory: {
    en: 'Checking history. Final reply unconfirmed.',
    zh: '已转为查询历史记录，最终回复待确认。',
  },
  startedToolCall: { en: 'Started tool call', zh: '开始调用工具' },
  toolResultReceived: { en: 'Tool result received', zh: '收到工具结果' },
  replyFragmentReceived: { en: 'Reply fragment received', zh: '收到回复片段' },
  noActiveStreamReported: { en: 'No active stream reported', zh: '服务端未报告活动流' },
  serverReportsAnActiveStream: { en: 'Server reports an active stream', zh: '服务端报告有活动流' },
  serverReportsStreamEnded: { en: 'Server reports stream ended', zh: '服务端报告事件流已结束' },
  unableToConfirmServerActivity: {
    en: 'Unable to confirm server activity',
    zh: '暂时无法确认服务端活动',
  },
  finalReplyStillUnconfirmed: { en: 'Final reply still unconfirmed.', zh: '最终回复仍待确认。' },
  waitingForReply: {
    en: 'Message received. Waiting for processing or a reply.',
    zh: '服务端已接收消息，正在等待处理或回复。',
  },
  checkingServerActivityAndReplyHistory: {
    en: 'Checking server activity and reply history.',
    zh: '正在查询服务端活动和历史回复。',
  },
  elapsedTime: { en: 'Elapsed: {value}', zh: '用时 {value}' },
  backgroundActivityDescription: {
    en: 'Background activity shown separately from this conversation',
    zh: '后台自主活动，与当前对话分别显示',
  },
  sbsCallback: { en: 'SBS callback', zh: 'SBS 自主回调' },
  sbsActivity: { en: 'SBS activity', zh: 'SBS 自主活动' },
  requestSent: { en: 'Request sent', zh: '发送请求' },
  latestProgress: { en: 'Latest progress', zh: '最近一次进展' },
  eventReplay: { en: 'Event replay', zh: '事件回放' },
  noMessageContentOrActivityYet: {
    en: 'No message content or activity yet',
    zh: '尚未收到正文或执行进展',
  },
  activeStreamCheck: { en: 'Active stream check', zh: '活动流查询' },
  waitingForResult: { en: 'Waiting for result', zh: '等待查询结果' },
  historyCheck: { en: 'History check', zh: '历史查询' },
  queryFailed: { en: 'Query failed', zh: '查询失败' },
  missingFinalReply: { en: 'No final reply found for this turn', zh: '未找到本轮最终回复' },
  running: { en: 'running', zh: '次进行中' },
  noAdditionalActivityForThisTurn: {
    en: 'No additional activity for this turn.',
    zh: '本轮未返回额外的过程记录。',
  },
  waitingForResponse: { en: 'Waiting for response…', zh: '正在等待响应…' },
  refreshTheConversation: { en: ' Refresh the conversation.', zh: ' 请刷新会话。' },
  waitingToRun: { en: 'Waiting to run', zh: '等待执行' },
  runningInBackground: { en: 'Running in background', zh: '后台执行中' },
  runComplete: { en: 'Run complete', zh: '执行完成' },
  interrupted: { en: 'Interrupted', zh: '已中断' },
  syncingStatus: { en: 'Syncing status', zh: '状态同步中' },
  taskLimitReached: { en: 'Task limit reached', zh: '达到任务限额' },
  runTimedOut: { en: 'Run timed out', zh: '执行超时' },
  activeCount: { en: '{active} active', zh: '{active} 项进行中' },
  unfinishedCount: { en: '{unfinished} unfinished', zh: '{unfinished} 项未完成' },
  completedCount: { en: '{completed}/{length} complete', zh: '{completed}/{length} 项完成' },
  waitingToSyncStatus: { en: 'Waiting to sync status', zh: '等待状态同步' },
  conversationScheduling: { en: 'Conversation scheduling', zh: '对话调度' },
  backgroundTasks: { en: 'Background tasks', zh: '后台任务' },
  tasksRunIndependentlyInTheBackground: {
    en: 'Tasks run independently in the background. Results appear in the relevant conversation.',
    zh: '任务在后台独立执行，结果会回到对应对话。',
  },
  backgroundSubtask: { en: 'Background subtask', zh: '后台子任务' },
  turnCount: { en: ' · Turns: {turns}', zh: ' · {turns} 轮' },
  toolCallCount: { en: 'Tool calls: {count}', zh: '{count} 次工具调用' },
} as const;

declare module '../../../shared/i18n' {
  interface LocaleNamespaceMap {
    'renderer.shared.activity': typeof messages;
  }
}

export const t = translator(messages, 'renderer.shared.activity');
