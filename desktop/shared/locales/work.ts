import { translator } from '../i18n';

export const messages = {
  runPolicy: {
    en: 'Approval {policy} · {reviewer} · Sandbox {sandbox} · Network {network}',
    zh: '审批 {policy} · {reviewer} · 沙箱 {sandbox} · 网络{network}',
  },
  runNetworkOn: { en: 'on', zh: '开启' },
  runNetworkOff: { en: 'off', zh: '关闭' },
  runNoReview: { en: 'No review', zh: '无需审批' },
  runAutoReview: { en: 'Auto review', zh: '帮我批准' },
  runUserReview: { en: 'Manual review', zh: '人工审批' },
  runInherited: { en: 'From {name}', zh: '沿用 {name}' },
  retryRisk: {
    en: 'The previous run may already have made changes. Check the original task and its results first. Retrying may repeat those changes.',
    zh: '上次运行可能已经产生更改。请先核对原任务和成果，重试可能重复执行。',
  },
  retryThisRun: { en: 'Retry this run', zh: '重试这次运行' },
  dependencyTitle: { en: '“{title}”', zh: '「{title}」' },
  backlog: { en: 'Backlog', zh: '待规划' },
  toDo: { en: 'To do', zh: '待办' },
  inProgress: { en: 'In progress', zh: '进行中' },
  inReview: { en: 'In review', zh: '待验收' },
  blocked: { en: 'Blocked', zh: '已阻塞' },
  completed: { en: 'Completed', zh: '已完成' },
  cancelled: { en: 'Cancelled', zh: '已取消' },
  queueNotice: {
    en: 'Waiting for an available built-in Subagent. The task will start automatically.',
    zh: '正在等待内置 Subagent 空位，空位释放后会自动启动。',
  },
  taskTitle: { en: 'Task: {title}', zh: '任务：{title}' },
  currentStatusValue: { en: 'Current status: {value}', zh: '当前状态：{value}' },
  acceptedDelivery: { en: 'Accepted delivery: v{version}', zh: '已验收交付：v{version}' },
  latestDelivery: { en: 'Latest delivery: v{version}', zh: '最近交付：v{version}' },
  completionCount: {
    en: '{completed} / {denominator} completed',
    zh: '{completed} / {denominator} 项已完成',
  },
  cancelledCount: { en: '{cancelled} cancelled', zh: '{cancelled} 项已取消' },
  noTasksYet: { en: 'No tasks yet', zh: '暂无任务' },
  none: { en: 'None', zh: '无' },
  low: { en: 'Low', zh: '低' },
  medium: { en: 'Medium', zh: '中' },
  high: { en: 'High', zh: '高' },
  urgent: { en: 'Urgent', zh: '紧急' },
  pass: { en: 'Pass', zh: '通过' },
  return: { en: 'Return', zh: '退回' },
  unverified: { en: 'Unverified', zh: '未核实' },
  queued: { en: 'Queued', zh: '排队中' },
  reworkReceipt: {
    en: 'Use Markdown links to list only the files changed in this turn. For a text delivery or changes outside the workspace, write `WORK_DELIVERED` on the last line. If you need more information, ask only the necessary questions and write `WORK_NEEDS_INPUT` on the last line.',
    zh: '请用 Markdown 链接列出本轮实际修改的文件。交付文本或完成工作区外的修改时，末行写 `WORK_DELIVERED`。缺少信息时只提出问题，末行写 `WORK_NEEDS_INPUT`。',
  },
  awaitingReply: { en: 'Awaiting reply', zh: '待答复' },
  checkDispatch: { en: 'Check dispatch', zh: '派发待核对' },
  checkOriginalReceipt: {
    en: 'Check the original dispatch receipt first.',
    zh: '请先查询原派发回执。',
  },
  starting: { en: 'Starting', zh: '正在启动' },
  scheduling: { en: 'Scheduling', zh: '正在安排' },
  runFailed: { en: 'Run failed', zh: '执行失败' },
  afterAcceptance: {
    en: 'Acceptance clears the last dependency for automatic start of {titles}.',
    zh: '验收后，{titles} 将满足自动启动的前置条件。',
  },
  awaitingBeingReview: { en: 'Sent to Being · awaiting review', zh: '已送达，等待 Being 接手' },
  sendingBeingReview: { en: 'Sending review request', zh: '等待发送审核请求' },
  automaticReviewInProgress: { en: 'Automatic review in progress', zh: '自动审核中' },
  waitingOnDependencies: { en: 'Waiting on dependencies', zh: '等待前置' },
  dependencyRemoved: {
    en: 'A prerequisite task was removed. Update the dependencies.',
    zh: '前置任务已移除，请调整执行依赖。',
  },
  waitingForApproval: { en: 'Waiting for acceptance of {value}.', zh: '等待{value}验收完成。' },
  waitingOnSubtasks: {
    en: 'Waiting for all subtasks to be accepted.',
    zh: '等待子任务全部验收完成。',
  },
  subagentAtCapacity: {
    en: 'The built-in Subagent is at capacity ({capacity}). Wait for a slot to open.',
    zh: '内置 Subagent 的 {capacity} 个执行名额已满，请等待空位。',
  },
  executorRequestFailed: {
    en: 'Executor request failed (HTTP {status})',
    zh: '执行器请求失败（HTTP {status}）',
  },
  askBeingToOutlineTheTask: { en: 'Ask Being to outline the task', zh: '让 Being 梳理任务' },
  outlineTaskDraft: {
    en: 'Help me figure out what {task} involves and what “done” looks like.',
    zh: '帮我理一理 {task} 要做什么，做到什么样就算好。',
  },
  askBeingToStart: { en: 'Ask Being to start', zh: '让 Being 安排执行' },
  startTaskDraft: { en: 'Let’s get started on {task}.', zh: '开始做 {task} 吧。' },
  askBeingToCheckProgress: { en: 'Ask Being to check progress', zh: '让 Being 查看进度' },
  checkProgressDraft: { en: 'How far along is {task}?', zh: '帮我看看 {task} 现在做到哪了。' },
  askBeingToReviewTheResult: { en: 'Ask Being to review the result', zh: '让 Being 评估结果' },
  reviewResultDraft: {
    en: 'Does the result of {task} match what we agreed on?',
    zh: '帮我看看 {task} 做好的结果，符合之前说的要求吗？',
  },
  askBeingToInvestigate: { en: 'Ask Being to investigate', zh: '让 Being 排查阻塞' },
  investigateBlockerDraft: {
    en: 'What’s blocking {task}, and what should we do next?',
    zh: '帮我看看 {task} 卡在哪儿了，接下来怎么办？',
  },
  askBeingToSummarizeTheDelivery: {
    en: 'Ask Being to summarize the delivery',
    zh: '让 Being 总结交付',
  },
  summarizeDeliveryDraft: {
    en: 'Summarize the final outcome of {task} for me.',
    zh: '帮我总结一下 {task} 的最终结果。',
  },
  askBeingToReviewTheCancellation: {
    en: 'Ask Being to review the cancellation',
    zh: '让 Being 回顾取消',
  },
  reviewCancellationDraft: {
    en: 'What got done on {task} before it was canceled?',
    zh: '说说 {task} 取消前做了哪些事。',
  },
  running: { en: 'Running', zh: '执行中' },
  interrupted: { en: 'Interrupted', zh: '已中断' },
  syncing: { en: 'Syncing', zh: '同步中' },
  limitReached: { en: 'Limit reached', zh: '已达限额' },
  timedOut: { en: 'Timed out', zh: '已超时' },
  untitledSession: { en: 'Untitled session', zh: '未命名会话' },
  subagentTask: { en: 'Subagent task', zh: '子智能体任务' },
  connectionRequestFailed: {
    en: 'Executor connection failed ({status})',
    zh: '执行器连接请求失败（{status}）',
  },
  couldNotReadAttachmentName: {
    en: 'Could not read attachment {name}.',
    zh: '无法读取附件 {name}。',
  },
  sessionInUse: {
    en: 'Another process has this Codex session open. Your draft is saved. Try again after the session is released.',
    zh: '此 Codex 会话已被另一个进程加载。草稿已保留，请在会话释放后重试。',
  },
  agentRequestFailed: {
    en: '{agent} request failed ({status}): {body}',
    zh: '{agent} 请求失败（{status}）：{body}',
  },
  refreshBeforeAttaching: {
    en: 'The current Codex run hasn’t synced yet. Refresh the session before adding attachments.',
    zh: '尚未同步当前 Codex 运行，请刷新会话后再追加附件。',
  },
  refreshBeforeStopping: {
    en: 'The current Codex run hasn’t synced yet. Refresh the session before stopping it.',
    zh: '尚未同步当前 Codex 运行，请刷新会话后再停止。',
  },
  instructionTooLong: {
    en: 'Instructions exceed {limit} bytes. Shorten them and try again.',
    zh: '执行指令超过 {limit} 字节，请缩短后重试。',
  },
  followUpTooLong: {
    en: 'Shorten the follow-up message and try again.',
    zh: '续聊内容过长，请缩短后重试。',
  },
  attachmentUploadFailed: {
    en: 'Could not upload {name} ({status}): {value}',
    zh: '附件 {name} 上传失败（{status}）：{value}',
  },
  workRequestFailed: {
    en: 'Work request failed ({status}): {value}',
    zh: '事项请求失败（{status}）：{value}',
  },
  pleaseReviewTheAttachments: { en: 'Please review the attachments.', zh: '请查看附件。' },
  pleaseReviewTheAttachedImages: { en: 'Please review the attached images.', zh: '请查看附图。' },
  terminalPnpm: { en: 'Terminal · pnpm', zh: '终端 · pnpm' },
  codexSetup: {
    en: 'After installing, run codex in a terminal to sign in, then check again. You can also use the installed ChatGPT app.',
    zh: '安装后在终端运行 codex 完成登录，再重新检测。也可使用已安装的 ChatGPT 客户端。',
  },
  deepseekSetup: {
    en: 'Install DeepSeek Harness for desktop and sign in. Configure the local connection, restart DeepSeek Harness, and check again.',
    zh: '下载并登录 DeepSeek Harness 桌面版，配置本机连接后重启 DeepSeek Harness，再重新检测。',
  },
  macosLinuxTerminal: { en: 'macOS / Linux · Terminal', zh: 'macOS / Linux · 终端' },
  agySetup: {
    en: 'After installing, run agy in a terminal to sign in, then check again. You can also use the CLI included with Gemini if you’re signed in.',
    zh: '安装后在终端运行 agy 完成登录，再重新检测。也可使用已登录的 Gemini 客户端自带的 CLI。',
  },
  invalidWorkLocation: { en: 'Invalid Work location.', zh: '无效的事项位置。' },
  supportedImageFormats: {
    en: 'Supported image formats are PNG, JPEG, WebP and GIF.',
    zh: '支持 PNG、JPEG、WebP 和 GIF 图片。',
  },
  imageSizeLimit: {
    en: 'Images in one message cannot exceed 10 MB in total.',
    zh: '每条消息的图片合计不能超过 10 MB。',
  },
  attachmentSizeLimit: {
    en: 'Each attachment must be 128 MB or smaller.',
    zh: '单个附件不能超过 128 MB。',
  },
} as const;

declare module '../i18n' {
  interface LocaleNamespaceMap {
    'shared.work': typeof messages;
  }
}

export const t = translator(messages, 'shared.work');
