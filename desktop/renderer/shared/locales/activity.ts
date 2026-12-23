import { translator } from '../../../shared/i18n';

export const messages = {
  deviceSwitchOff: {
    en: 'Disabled on this computer: {devices}. Enable access in Settings → Permissions, then try again.',
    zh: '本机已关闭「{devices}」。请前往「设置 → 权限」开启后重试。',
  },
  openDevicePermissions: { en: 'Open permissions', zh: '前往权限设置' },
  deviceDisabled: {
    en: '{device} is off. You can enable it in Settings → Permissions. No other action was taken.',
    zh: '「{device}」已关闭。可在「设置 → 权限」中开启。未改用其他操作。',
  },
  deviceMismatch: {
    en: 'The operation does not match your device request. Nothing was executed.',
    zh: '设备操作与请求不符，未执行。',
  },
  deviceStopped: {
    en: 'This device request has stopped. Start a new request to try again.',
    zh: '本次设备请求已停止。如需继续，请重新发起。',
  },
  deviceConfirmed: {
    en: 'Permission confirmed. Nothing was accessed or sent.',
    zh: '已确认权限，未访问或发送任何内容。',
  },
  deviceSaved: {
    en: 'Permission saved. Nothing was accessed or sent.',
    zh: '已保存权限，未访问或发送任何内容。',
  },
  deviceSavedSkipped: {
    en: 'Permission saved. This step was skipped and nothing was added.',
    zh: '已保存权限，已跳过本步，未添加内容。',
  },
  deviceSavedDraft: {
    en: 'Permission saved. Added to the local draft without sending.',
    zh: '已保存权限，内容已添加到本地草稿，未发送。',
  },
  deviceDraft: {
    en: 'Added to the local draft without sending.',
    zh: '已添加到本地草稿，未发送。',
  },
  deviceSkipped: { en: 'Skipped. Nothing was added.', zh: '已跳过，未添加内容。' },
  deviceClicked: { en: 'Clicked once in the selected editor.', zh: '已在所选编辑器内点击一次。' },
  deviceInserted: {
    en: 'Inserted the reviewed text once without requesting a save or submission.',
    zh: '已插入核对过的文本一次，未请求保存或提交。',
  },
  deviceUnconfirmed: {
    en: 'The result is unknown. Check the document before doing anything else.',
    zh: '操作结果尚未确认，请先核对文档，勿重复操作。',
  },
  deviceScrolled: { en: 'Scrolled the selected document once.', zh: '已滚动所选文档一次。' },
  sandboxSpawnFailed: {
    en: 'The sandbox process could not start. The command did not run. Check the working directory and system environment.',
    zh: '沙箱进程启动失败，命令未运行。请检查工作目录和系统环境。',
  },
  sandboxSetupFailed: {
    en: 'The sandbox reported an error. Check the details and any output before retrying.',
    zh: '沙箱出现错误，请先核对错误详情和已有产物，再决定是否重试。',
  },
  sandboxProtected: {
    en: 'The sandbox includes a protected location. Choose a smaller working directory that excludes it.',
    zh: '沙箱范围包含受保护的位置，请选择不包含该位置的较小工作目录。',
  },
  checkFilePermissions: {
    en: 'Check the working directory, file permissions and any existing output before retrying.',
    zh: '重试前请核对实际工作目录、文件权限和已有产物。',
  },
  externalUnavailable: {
    en: 'The tool is missing, disabled or has a duplicate name. Check the app and its tool settings.',
    zh: '工具不存在、已停用或名称重复。请检查应用和工具设置。',
  },
  restoreStandardFailed: {
    en: 'The access mode change is incomplete. Save standard access again in Permissions.',
    zh: '访问模式切换尚未完成。请在「权限」中重新保存标准访问。',
  },
  approvalTooLarge: {
    en: 'The request is too large to review. Split it into smaller operations.',
    zh: '授权请求内容过长，请拆分操作后再核对。',
  },
  deviceArgumentsInvalid: {
    en: 'Invalid device request. Check the requested action and its arguments. Nothing was executed.',
    zh: '设备操作参数无效，请核对操作和参数。未执行设备操作。',
  },
  deviceTaskEnded: {
    en: 'This task is no longer active in the original conversation. Device access stopped.',
    zh: '此任务在原对话中已失效，无法继续访问设备。',
  },
  approvalRequired: {
    en: 'No current approval covers this operation. Check the request and its scope.',
    zh: '此操作缺少有效授权，请核对请求及其范围。',
  },
  requestDenied: {
    en: 'You denied this request. The operation did not run.',
    zh: '你已拒绝此请求，操作未执行。',
  },
  approvalIncomplete: {
    en: 'Approval did not complete. The operation did not run.',
    zh: '未完成授权，操作未执行。',
  },
  commandStopped: {
    en: 'Permission was revoked and the local process exited. Earlier changes may remain.',
    zh: '权限已撤销，本机进程已退出。之前的修改可能仍然保留。',
  },
  commandUnconfirmed: {
    en: 'Permission was revoked. Check the process and any effects before retrying.',
    zh: '权限已撤销，执行结果尚未确认。请先核对进程和已产生的影响，勿重复操作。',
  },
  policyBlocked: {
    en: 'Current permissions block this operation. Check the permission settings.',
    zh: '当前权限不允许此操作，请检查权限设置。',
  },
  permissionChanged: {
    en: 'Permissions changed. Check the current permissions and any effects before retrying.',
    zh: '权限已变更。请先核对当前权限和已产生的影响，再决定是否重试。',
  },
  inProgress: { en: 'In progress', zh: '进行中' },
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
  toolCallFailed: { en: 'Tool call failed', zh: '调用失败' },
  exitCode: { en: 'Exit code', zh: '退出码' },
  duration: { en: 'Duration', zh: '耗时' },
  s: { en: 's', zh: '秒' },
  outputSize: { en: 'Output size', zh: '输出大小' },
  bytes: { en: 'bytes', zh: '字节' },
  arguments: { en: 'Arguments', zh: '参数' },
  errorDetails: { en: 'Error details', zh: '错误详情' },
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
  failureCount: { en: '{count} failed', zh: '{count} 次失败' },
} as const;

declare module '../../../shared/i18n' {
  interface LocaleNamespaceMap {
    'renderer.shared.activity': typeof messages;
  }
}

export const t = translator(messages, 'renderer.shared.activity');
