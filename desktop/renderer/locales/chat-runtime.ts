import { translator } from '../../shared/i18n';

export const messages = {
  conversationChanged: { en: 'The conversation has changed.', zh: '当前对话已切换。' },
  legacyHistoryUnavailable: {
    en: 'Previous chat history is unavailable.',
    zh: '旧聊天记录不可用。',
  },
  noLegacyHistory: {
    en: 'No previous history is available to import into this conversation.',
    zh: '当前对话没有可导入的旧记录。',
  },
  couldNotLoadChatHistory: { en: 'Could not load chat history.', zh: '历史记录读取失败' },
  historyTime: { en: '{month}/{day}/{year} {time}', zh: '{year}年{month}月{day}日 {time}' },
  couldNotLoadModelRoutes: { en: 'Could not load model routes.', zh: '无法读取模型线路。' },
  couldNotLoadModelConfiguration: {
    en: 'Could not load model configuration.',
    zh: '无法读取模型配置。',
  },
  connectors: { en: 'Connectors', zh: '连接器' },
  connectorDescription: {
    en: 'Use a connected app in this message or find more apps.',
    zh: '在本条消息中使用已连接的应用或查找可连接的应用',
  },
  work: { en: 'Work', zh: '事项' },
  describeTheOutcomeBeingWillPlan: {
    en: 'Describe the outcome. Being will plan, delegate, and follow up.',
    zh: '描述想达成的结果，由 Being 规划、派发和跟进',
  },
  conversations: { en: 'Conversations', zh: '对话' },
  findOrSwitchConversationsCreateRename: {
    en: 'Find or switch conversations. Create, rename, or remove them in the main chat.',
    zh: '查询和切换客户端对话，在主对话中创建、改名或移除',
  },
  generateImage: { en: 'Generate image', zh: '出图' },
  imageDescription: {
    en: 'Create or edit an image from a description.',
    zh: '根据描述生成或编辑图片',
  },
  intelligentUi: { en: 'Intelligent UI', zh: '智能 UI' },
  createOrEditAnInteractiveInterface: {
    en: 'Create or edit an interactive interface.',
    zh: '生成或修改可交互界面',
  },
  createDocument: { en: 'Create document', zh: '生成文档' },
  createAnHtmlPageOrMarkdown: {
    en: 'Create an HTML page or Markdown document.',
    zh: '生成 HTML 页面或 Markdown 文档',
  },
  useCloudComputer: { en: 'Use cloud computer', zh: '使用云电脑' },
  computerDescription: {
    en: 'Run tasks and deliver files from a cloud computer.',
    zh: '在云电脑上执行任务、生成并交付文件',
  },
  computerUse: { en: 'Use this computer', zh: '本机操作' },
  computerUseDescription: {
    en: 'Ask Being to work in an app or browser on this computer.',
    zh: '让 Being 操作本机应用或浏览器。',
  },
  computerUseUnavailable: {
    en: 'Open the desktop chat connected to your Being to use this computer.',
    zh: '请在连接到你的 Being 的桌面对话中使用「本机操作」。',
  },
  computerUseTaskRequired: {
    en: 'Add the app and the task after /computer use.',
    zh: '请在 /computer use 后填写应用和要完成的任务。',
  },
  computerUseConflict: {
    en: 'Choose either /computer use for this computer or /cloud for the cloud computer.',
    zh: '请只保留一个命令，使用 /computer use 操作本机，或使用 /cloud 操作云电脑。',
  },
  computerUseHelpRequest: {
    en: 'Start Portal, then add the app and task after /computer use. Being can group up to 8 steps in one request. On macOS, Portal works in the background and brings the window forward automatically when a step needs focus.',
    zh: '启动 Portal，在 /computer use 后填写应用和任务。Being 可将最多 8 步合并为一次请求。macOS 默认在后台操作，操作需要焦点时会自动切到目标窗口。',
  },
  computerUseHelpExample: {
    en: '/computer use Tell me the title of the current tab in Chrome.',
    zh: '/computer use 告诉我 Chrome 当前标签页的标题。',
  },
  computerUseHelpDelegate: {
    en: 'To delegate the task to a built-in subagent, start with /subagent /computer use. Keep this conversation open while it runs.',
    zh: '要委派给内置子代理，请以 /subagent /computer use 开头，执行时保持当前对话打开。',
  },
  computerUseHelpPreview: {
    en: 'On macOS, Screen Recording access lets you preview the selected window at the top right of this chat. The live feed stays on your Mac, even for controls-only requests. A separate pointer marks actions without moving your mouse. Choose View app to switch to the target window. Windows and Linux show the latest screenshot. Click the image to enlarge it. Closing the preview keeps the task running.',
    zh: 'macOS 开启「屏幕录制」后，对话右上角会实时预览目标窗口。实时画面仅在本机显示，只读控件时也可预览。独立指针标出操作位置，不移动你的鼠标。点「查看应用」可切到目标窗口。Windows 和 Linux 显示最近的截图。点击画面可放大，关闭预览不会中断任务。',
  },
  computerUseHelpApproval: {
    en: 'Portal permissions apply. Ask every time lets you approve one request, including all steps in a batch, or the current turn when available. Full access skips prompts. Subagent restrictions still apply. On macOS, enable Accessibility for control. With Screen Recording access, single actions and observations normally share a screenshot. Batches share only the final screenshot when requested. Enter secrets yourself.',
    zh: '沿用 Portal 权限。「每次询问」可批准单次请求（含整批步骤），也可按提示授权本轮。「完全访问」跳过审批，子代理仍受执行器权限限制。macOS 需开启「辅助功能」。开启「屏幕录制」后，单步观察和操作默认向模型发截图。批量操作默认不发截图，按需只发最后一步的画面。密码和验证码请自行输入。',
  },
  delegateTasksToSubagentsAndSummarize: {
    en: 'Delegate tasks to subagents and summarize the results.',
    zh: '委派子代理处理任务并汇总结果',
  },
  unlabeledConversation: { en: 'Unlabeled conversation', zh: '未标记对话' },
  truncated: { en: '\n… Middle omitted for length …\n', zh: '\n…（内容过长，已省略中间部分）…\n' },
  thinking: { en: 'Thinking', zh: '在思考' },
  recalling: { en: 'Recalling', zh: '在回忆' },
  reflecting: { en: 'Digesting', zh: '在整理' },
  searching: { en: 'Searching', zh: '在搜索' },
  browsing: { en: 'Browsing', zh: '在浏览' },
  reading: { en: 'Reading', zh: '在阅读' },
  writing: { en: 'Writing', zh: '在编写' },
  running: { en: 'Running', zh: '在执行' },
  inspecting: { en: 'Inspecting', zh: '在查看' },
  takingAction: { en: 'Working', zh: '在行动' },
  registrationIncomplete: {
    en: 'File registration incomplete. Check the tool output.',
    zh: '转存登记未完成，请查看工具返回详情',
  },
  temporaryLinksHidden: {
    en: 'Temporary download links are hidden in tool logs.',
    zh: '短期下载引用不显示在工具记录中。',
  },
  retryCommandHint: {
    en: 'Check the error details. Review the command, input files, and permissions before retrying.',
    zh: '查看错误详情，修正命令、输入文件或授权问题后再试。',
  },
  wechatUpdated: {
    en: 'The WeChat connection changed. Rediscover tools, clear the old cursor, and omit cursor on the first read. Then use the new nextCursor as returned. Do not resend messages automatically.',
    zh: '微信连接已更新。请重新发现工具，清除旧游标，首次不带 cursor 读取，再原样使用新的 nextCursor。不要自动重发消息。',
  },
  wechatManaged: {
    en: 'Automatic messaging is enabled. Stop reading manually to avoid cursor conflicts.',
    zh: '消息由自动收发服务管理。请停止手动读取，避免争用消息游标。',
  },
  wechatExpired: {
    en: 'WeChat authorization expired. Reconnect the account in app settings, then refresh the tools. Do not resend messages automatically.',
    zh: '微信授权已失效，请到应用设置重新连接所选账户，再刷新工具。不要自动重发消息。',
  },
  feishuAppPermissions: {
    en: 'Ask the app owner to enable and publish the required permissions on the Feishu Open Platform.',
    zh: '请应用负责人在飞书开放平台开通并发布所需权限。',
  },
  connectorReauthorizationRequired: {
    en: 'Reauthorize the original account, then return to chat and check the original result before retrying.',
    zh: '请为原账号重新授权，然后回到聊天，核对原操作结果后再试。',
  },
  toolFailedTheServerProvidedNo: {
    en: 'Tool failed. The server provided no details.',
    zh: '工具执行失败，服务端未返回详情',
  },
  runningStatus: { en: 'Running', zh: '执行中' },
  queued: { en: 'Queued', zh: '已排队' },
  finished: { en: 'Finished', zh: '执行结束' },
  failed: { en: 'Failed', zh: '执行失败' },
  interrupted: { en: 'Interrupted', zh: '执行中断' },
  runStatusUnknown: { en: 'Run status unknown', zh: '运行状态未知' },
  canceled: { en: 'Canceled', zh: '执行已取消' },
  runQuotaExhausted: { en: 'Run quota exhausted', zh: '执行额度已用尽' },
  timedOut: { en: 'Timed out', zh: '执行超时' },
  builtInSubagent: { en: 'Built-in subagent', zh: '内置 Subagent' },
  viewDelivery: { en: 'View delivery', zh: '查看交付' },
  manageTask: { en: 'Manage task', zh: '处理任务' },
  viewTask: { en: 'View task', zh: '查看任务' },
  answerQuestion: { en: 'Answer question', zh: '答复问题' },
  checkOriginalAssignment: { en: 'Check original assignment', zh: '核对原派发' },
  viewReviewProgress: { en: 'View review progress', zh: '查看审核进度' },
  reviewDelivery: { en: 'Review delivery', zh: '审核交付' },
  viewPrerequisite: { en: 'View prerequisite', zh: '查看前置任务' },
  viewProgress: { en: 'View progress', zh: '查看进度' },
  statusUnconfirmed: { en: 'Status unconfirmed', zh: '状态待核对' },
  noDeliveryReadyForReview: { en: 'No delivery ready for review', zh: '暂无可审核交付' },
  standaloneRun: { en: 'Standalone run', zh: '独立执行会话' },
  openRun: { en: 'Open run', zh: '打开执行会话' },
  upTo100AttachmentsPerMessage: {
    en: 'This message already has 100 attachments. The remaining files were not added.',
    zh: '每条消息最多添加 100 个附件，剩余文件未添加。',
  },
  chatRequestTooLarge: {
    en: 'The encoded message exceeds {value} MiB. Send fewer files or shorten the text.',
    zh: '消息编码后超过 {value} MiB，请减少附件或缩短文字。',
  },
  chatEncodingFailed: {
    en: 'Unable to encode this message. Check the attachments and try again.',
    zh: '消息编码失败，请检查附件后重试。',
  },
  attachmentLimit: {
    en: 'Could not add “{name}”. Each attachment must be {value} MiB or smaller.',
    zh: '未添加“{name}”。单个附件不能超过 {value} MiB。',
  },
  attachmentEncodingLimit: {
    en: 'Could not add “{name}”. The encoded attachments would exceed {value} MiB.',
    zh: '未添加“{name}”。添加后，附件编码总大小会超过 {value} MiB。',
  },
  draftChanged: {
    en: 'Draft or attachments changed. Review and resend.',
    zh: '草稿或附件已变更，请确认后重新发送。',
  },
  draftSaveFailed: {
    en: 'Could not save this draft on this device. Copy the text and keep the original files before leaving.',
    zh: '草稿未能保存在本机。离开前请复制文字并保留原文件。',
  },
  draftRestoreFailed: {
    en: 'Could not restore the entire draft. Check the text and reselect any missing files.',
    zh: '草稿未能完整恢复，请检查文字并重新选择缺失的附件。',
  },
  unableToLoadModelSettingsCheck: {
    en: 'Unable to load model settings. Check the Being connection.',
    zh: '无法读取模型设置，请检查 Being 连接。',
  },
  applyingSettings: { en: 'Applying settings…', zh: '正在应用设置…' },
  modelSwitchUnconfirmed: {
    en: 'Heart did not confirm the selected model. Reopen settings to check the active model.',
    zh: 'Heart 未确认所选模型，请重新打开设置核对当前模型。',
  },
  enterTheProvidersApiKey: {
    en: 'Enter the provider’s API key.',
    zh: '请填写该服务商的 API 密钥。',
  },
  unableToSaveSettingsTryAgain: {
    en: 'Unable to save settings. Try again later.',
    zh: '设置未能保存，请稍后重试。',
  },
  restoredTheLastWorkingConfiguration: {
    en: 'Restored the last working configuration',
    zh: '已恢复上次可用配置',
  },
  settingsUpdated: { en: 'Settings updated', zh: '设置已更新' },
  checkHistoryBeforeRemoval: {
    en: 'Delivery unconfirmed. Check history before removing the local entry. Checking never resends the message.',
    zh: '请核对历史后再移除本地待发记录。重新核对不会重发消息。',
  },
  receiptNotFound: {
    en: 'No receipt found. Nothing was resent. Check again later or confirm with the recipient before resending.',
    zh: '暂未查到回执，消息没有重发。请稍后重新核对，或向对方确认未送达后再重发。',
  },
  sendHistoryChanged: {
    en: 'The conversation history has changed. Check with the recipient before copying the original to a new message.',
    zh: '对话历史已变更。请先向对方确认未送达，再复制原文到新消息中发送。',
  },
  retryWhenIdle: {
    en: 'Wait for the current conversation and queued messages to finish, then retry.',
    zh: '请等当前对话和排队消息处理完毕后再重试。',
  },
  queueCheckFailed: {
    en: 'Could not check history. The message was not resent.',
    zh: '未能读取历史，消息没有重发。',
  },
  unableToSaveEditsTryAgain: { en: 'Unable to save edits. Try again.', zh: '无法保存编辑，请重试' },
  canceledLocallyServerSyncPending: {
    en: 'Canceled locally. Server sync pending.',
    zh: '本地已取消；服务端状态尚未同步',
  },
  unableToSaveCancellationTryAgain: {
    en: 'Unable to save cancellation. Try again.',
    zh: '无法保存取消操作，请重试',
  },
  unableToSaveDeliveryStatusTry: {
    en: 'Unable to save delivery status. Try again.',
    zh: '无法保存发送状态，请重试',
  },
  attachmentSendCanceled: { en: 'Attachment send canceled', zh: '已取消附件发送' },
  deliveryStatusHasNotSyncedCheck: {
    en: 'Delivery status has not synced. Check history.',
    zh: '发送状态尚未同步，请核对历史',
  },
  attachmentDeclined: {
    en: 'Message delivery failed (HTTP {status}).',
    zh: '消息未送达，对话请求被拒绝（HTTP {status}）。',
  },
  deliveryUnconfirmed: {
    en: 'Message delivery is unconfirmed. Checking history will not resend it.',
    zh: '消息送达未确认，核对不会重发。',
  },
  attachmentWaiting: {
    en: 'Waiting for a connection. The message is still queued.',
    zh: '等待连接恢复，消息尚未发送',
  },
  uploadInterrupted: {
    en: 'Attachment transfer interrupted. The message will resume when connected.',
    zh: '附件传输中断，消息尚未发送。连接恢复后继续。',
  },
  retryMessageDelivery: { en: 'Retry message delivery', zh: '重试发送消息' },
  attachmentProcessingFailed: { en: 'Attachment processing failed.', zh: '附件处理失败' },
  retryAttachmentProcessing: { en: 'Retry attachment processing', zh: '重试附件处理' },
  queuedFileUnreadable: {
    en: 'Cannot read “{name}”. Put it back and retry, or choose another file.',
    zh: '无法读取“{name}”。请将原文件放回原处后重试，或重新选择文件。',
  },
  queuedFileReselect: {
    en: 'Cannot read “{name}”. Choose the file again to retry.',
    zh: '无法读取“{name}”。请重新选择文件后重试。',
  },
  queuedFileReplaced: {
    en: 'File replaced. Retry to send this message.',
    zh: '附件已替换，点击“重试”发送。',
  },
  waitingForConnectionOrLocalStorage: {
    en: 'Waiting for connection or local storage',
    zh: '等待连接或本地存储恢复',
  },
  queueAttachmentFailed: {
    en: 'Previous attachment processing failed. Retry or remove this queued message.',
    zh: '上次附件处理失败，请重试或删除这条排队消息',
  },
  queueAttachmentDiagnostic: {
    en: 'Retry the attachment or remove this queued message. Original error: {detail}',
    zh: '请重试附件处理或删除这条排队消息。原始错误：{detail}',
  },
  queueRecoveryFailed: {
    en: 'Could not recover the local queue. Automatic sending paused. Reopen this page to try again.',
    zh: '无法恢复本地排队记录，已暂停自动发送。请重新打开页面重试。',
  },
  queuedMessageNotSavedRetryBefore: {
    en: 'Queued message not saved. Retry before sending.',
    zh: '待发消息暂未保存，重试后才能发送',
  },
  retrySavingQueuedMessage: { en: 'Retry saving queued message', zh: '重试保存待发消息' },
  thinkingStatus: { en: 'Thinking…', zh: '思考中' },
  stopped: { en: 'Stopped', zh: '已停止' },
  uncertainReply: {
    en: 'Could not match this reply to a question',
    zh: '无法确认回复对应哪条提问',
  },
  checkReplyHistory: {
    en: 'Check history before sending the next message.',
    zh: '请核对历史，再决定是否发送下一条消息。',
  },
  queuePausedForReply: { en: 'Paused. Check the previous reply.', zh: '已暂停，请核对上一条回复' },
  noReplyProduced: { en: 'This turn ended without a reply', zh: '这一轮没有产出回复' },
  checkBeforeResending: {
    en: 'You can send the message again. Check the results first. Actions already taken by tools are not undone.',
    zh: '可以重新发送。已执行的工具操作不会回滚，请先核对结果，避免重复执行。',
  },
  workLoopStopped: {
    en: 'Work calls stopped after repeated failures',
    zh: '事项工具连续失败，已停止调用',
  },
  checkWorkReceipts: {
    en: 'No final reply was received. Check Work for existing tasks and run receipts before retrying.',
    zh: '未收到最终回复。请先在事项中核对已创建的任务和启动回执，避免重复派发。',
  },
  processed: { en: 'Processed', zh: '已处理' },
  ended: { en: 'Ended', zh: '已结束' },
  messageReceived: { en: 'Message received', zh: '消息已接收' },
  waitingForReplyToResume: { en: 'Waiting for reply to resume', zh: '等待接续回复' },
  runningValue: { en: 'Running {value}', zh: '正在运行 {value}' },
  connectionUnstableRetrying: { en: 'Connection unstable. Retrying…', zh: '连接不稳定，正在重试…' },
  reconnecting: { en: 'Reconnecting…', zh: '重连中…' },
  connectionDetail: { en: '{banner} ({detail})', zh: '{banner}（{detail}）' },
  offlineWillResumeWhenConnected: {
    en: 'Offline. Will resume when connected.',
    zh: '已离线，恢复网络后会自动继续',
  },
  toolRunning: { en: 'Running {value} ({secs}s)…', zh: '{value} 执行中（{secs}s）…' },
  firstResponsePending: {
    en: 'No response yet ({secs}s). Checking connection…',
    zh: '还没收到第一个回应（{secs}s），正在检查连接…',
  },
  replyPending: {
    en: 'Still waiting for a response ({secs}s). Checking connection…',
    zh: '还在等待回应（{secs}s），正在检查连接…',
  },
  pausedToRespondToYou: { en: 'Paused to reply to you', zh: '暂停当前的事，先回应你' },
  replacedByANewConversation: { en: 'Replaced by a new conversation', zh: '被新的对话取代' },
  continuationTime: {
    en: '· Paused to reply to you · {value} ·',
    zh: '· 暂停当前的事，先回应你 · {value} ·',
  },
  sendTimeout: {
    en: 'Request timed out. Delivery is unconfirmed. Check chat history to avoid sending twice.',
    zh: '发送请求超时，送达未确认。请先核对聊天记录，避免重复发送。',
  },
  sendStorageFull: {
    en: 'There is not enough storage to save the message. Free up space and check the chat before resending.',
    zh: '存储空间不足，无法保存消息。请清理空间并核对聊天记录后再重发。',
  },
  sendUnavailable: {
    en: 'The service is temporarily unavailable (HTTP 503). Check the chat before resending to avoid duplicates.',
    zh: '服务暂不可用（HTTP 503）。请先核对聊天记录，确认未送达后再重发。',
  },
  sendNetworkError: {
    en: 'Network connection failed. Check your network and proxy, then refresh chat history before resending.',
    zh: '网络连接失败。请检查网络和代理设置，重发前先刷新聊天记录。',
  },
  sendProxyFailed: {
    en: 'Proxy connection failed. Check your proxy settings.',
    zh: '代理连接失败，请检查代理设置。',
  },
  sendDnsFailed: {
    en: 'Could not resolve the server name. Check your DNS settings.',
    zh: '无法解析服务器域名。请检查 DNS 设置。',
  },
  sendOffline: {
    en: 'You’re offline. Reconnect to the internet and try again.',
    zh: '网络已断开。请联网后重试。',
  },
  sendConnectionRefused: {
    en: 'Connection refused. Check that the service is running.',
    zh: '连接被拒绝。请检查服务是否已启动。',
  },
  sendConnectionReset: {
    en: 'The connection was reset. Refresh chat history before resending.',
    zh: '连接被重置。重发前请先刷新聊天记录。',
  },
  sendForbidden: {
    en: 'Access denied. Check that you have permission to message this Being.',
    zh: '访问被拒绝，请确认当前账号有权向这个 Being 发送消息。',
  },
  connectBeforeSending: {
    en: 'Connect to a Being before sending a message.',
    zh: '请先连接 Being 再发送消息。',
  },
  sendServiceError: {
    en: 'The service returned HTTP {status}. Refresh chat history before resending.',
    zh: '服务返回错误（HTTP {status}），重发前请先刷新聊天记录。',
  },
  sendTooLarge: {
    en: 'Message too large (HTTP 413). Shorten the text or send fewer files.',
    zh: '消息过大（HTTP 413）。请缩短文字或减少附件。',
  },
  sendRateLimited: {
    en: 'Too many requests (HTTP 429). Try again later.',
    zh: '请求过于频繁（HTTP 429）。请稍后重试。',
  },
  sendRejected: {
    en: 'The service rejected the message (HTTP {status}).',
    zh: '服务拒绝了这条消息（HTTP {status}）。',
  },
  retryInOriginalConversation: {
    en: 'Return to the original conversation to retry.',
    zh: '请切换回这条消息所属的对话后重试。',
  },
  stillWaitingForProgressThisTask: {
    en: 'Still waiting for progress. This task may take a while.',
    zh: '等了很久都没有新进展，可能是执行时间较长',
  },
  checkNow: { en: 'Check now', zh: '检查一下' },
  waitingForAServerUpdate: {
    en: 'Waiting for a server update…',
    zh: '服务端还没有新进展，正在继续等待…',
  },
  connectionLostReconnecting: {
    en: 'Connection lost. Reconnecting…',
    zh: '连接中断了，正在自动恢复…',
  },
  serverIdle: {
    en: 'No server updates. Checking again in {value}s.',
    zh: '服务端也没有新进展，{value} 秒后再检查一次',
  },
  documentPermission: {
    en: 'I couldn’t read the document. Ask the owner for viewing access, then send the link again.',
    zh: '无法读取文档。请向文档所有者申请查看权限，再发送链接。',
  },
  documentReconnect: {
    en: 'I couldn’t read the document. Reconnect the app in Settings, then send the link again.',
    zh: '无法读取文档。请在设置中重新连接应用，再发送链接。',
  },
  documentMissing: {
    en: 'I couldn’t find the document. Check that it still exists and send the latest link.',
    zh: '找不到文档。请确认文档仍然存在，再发送最新链接。',
  },
  documentRetry: {
    en: 'I didn’t get the document content. Try again later or paste the relevant text here.',
    zh: '本次未取得文档内容。请稍后重试，或直接粘贴需要处理的内容。',
  },
  replyRetry: {
    en: 'I couldn’t complete the reply. Check the conversation and try again.',
    zh: '回复未完成。请核对对话内容后重试。',
  },
  replyFailed: { en: 'Reply failed', zh: '回复失败' },
  replyStalled: {
    en: 'Timed out waiting for the next part of the reply.',
    zh: '等待后续回复超时。',
  },
  deliveryUnconfirmedCheckHistory: {
    en: '⚠ Delivery unconfirmed. Check history.',
    zh: '⚠ 发送结果待确认，请核对历史',
  },
  guideTooLong: {
    en: 'Too much context to send. Shorten your UI input or send fewer references at a time.',
    zh: '本条上下文过长，未发送。请缩短界面输入或分次发送引用。',
  },
  invalidInterfaceContext: {
    en: 'Invalid Intelligent UI context. Message not sent.',
    zh: '智能 UI 上下文无效，未发送',
  },
  chatUnavailable: {
    en: 'Unable to send messages. Check the startup notice and restart the client.',
    zh: '客户端对话不可用，暂时无法发送消息。请检查启动提示并重启客户端。',
  },
  submissionUnconfirmed: {
    en: 'Submission unconfirmed. Check Work before assigning again.',
    zh: '尚未收到提交回执，请先到事项核对进度，避免重复派发。',
  },
  serviceUnavailable: {
    en: 'The service cannot receive messages right now.',
    zh: '服务暂时无法接收消息',
  },
  replyInterruptedRefreshHistoryToSee: {
    en: '⚠ Reply interrupted. Refresh history to see later replies.',
    zh: '⚠ 回复连接中断，请刷新历史查看后续回复。',
  },
  stoppedWaiting: { en: 'Stopped waiting', zh: '已取消等待' },
  waitCanceled: {
    en: 'Stopped waiting before receiving a run ID. Check whether the server received the message.',
    zh: '已取消本次等待；尚未取得执行标识，服务端是否已接收消息仍待核对。',
  },
  stopRequestUnconfirmed: { en: 'Stop request unconfirmed', zh: '停止请求尚未确认' },
  computerStopUnconfirmed: {
    en: 'Computer actions may still be running',
    zh: '电脑操作可能仍在进行',
  },
  stopAgain: { en: 'Stop again', zh: '再次停止' },
  turnAlreadyEnded: {
    en: 'This turn ended. No need to stop again.',
    zh: '本轮处理已结束，无需再次停止。',
  },
  waitTimedOutResultUnconfirmed: {
    en: 'Wait timed out. Result unconfirmed.',
    zh: '等待超时，结果待确认',
  },
  replied: { en: 'Replied', zh: '已回复' },
  idleTimeout: {
    en: 'The server was idle for 60 seconds after accepting this message. The client stopped waiting without resending the message or stopping background tasks. Refresh the conversation.',
    zh: '服务端持续空闲 60 秒，仍未收到这条已接收消息的回复。已释放本地等待状态，未自动重发或停止后台任务。请刷新会话。',
  },
  replyTimeout: {
    en: 'No final reply after 5 minutes. Background tasks may still be running. The client stopped waiting without sending a stop request. Refresh the conversation.',
    zh: '连续等待 5 分钟仍未确认最终回复。后台任务可能仍在运行，本次等待超时未发送停止指令。请刷新会话。',
  },
  switchedToCurrentConversation: { en: 'Switched to current conversation', zh: '已切换到当前对话' },
  thisSbsActivityEndedFollowIts: {
    en: 'This SBS activity ended. Follow its progress in the corresponding conversation.',
    zh: 'SBS 本段活动已结束，后续进展显示在对应对话。',
  },
  attachmentNames: {
    en: '[Files sent ({length}): {value}]',
    zh: '[发送了 {length} 个文件: {value}]',
  },
  saveUnconfirmedCheckProgressInWork: {
    en: 'Save unconfirmed. Check progress in Work.',
    zh: '未收到保存回执，请到事项核对进度。',
  },
  textTooLongToCopy: { en: 'Text too long to copy.', zh: '复制内容过长。' },
  conversationClosed: { en: 'Conversation closed.', zh: '对话已关闭。' },
  invalidCredentialsReconnectToBeing: {
    en: 'Invalid credentials. Reconnect to Being.',
    zh: '连接凭据无效，请重新连接 Being。',
  },
  thisConnectionLacksPermissionToCheck: {
    en: 'This connection lacks permission to check the task.',
    zh: '当前连接无权查询该任务。',
  },
  imageNotFound: {
    en: 'Image not found for this Being. Check the receipt or try again later.',
    zh: '当前 Being 下找不到这张图片，请核对回执或稍后重试。',
  },
  tooManyRequestsTryAgainLater: {
    en: 'Too many requests. Try again later.',
    zh: '查询过于频繁，稍后重试。',
  },
  generationStatusUnavailableHttpStatus: {
    en: 'Generation status unavailable (HTTP {status}).',
    zh: '暂时无法查询生成状态（HTTP {status}）。',
  },
  taskIdMismatchCheckTheReceipt: {
    en: 'Task ID mismatch. Check the receipt.',
    zh: '任务标识与回执不一致，请核对回执。',
  },
  reconnectingSuffix: { en: ' Reconnecting…', zh: ' 正在自动重连…' },
  connectionRetry: { en: 'Connection lost. Reconnecting…', zh: '连接中断，正在重连…' },
  queryInterruptedTryAgain: {
    en: 'Query interrupted. Try again.',
    zh: '查询连接中断，请重新查询。',
  },
  rejectedWithCode: { en: 'Submission rejected: {code}', zh: '提交未受理：{code}' },
  submissionRejected: { en: 'Submission rejected', zh: '提交未受理' },
  emptyFile: { en: 'Cannot add empty file “{name}”.', zh: '不能添加空文件“{name}”。' },
  attachmentSourceError: {
    en: '⚠ Could not register the local original “{name}”. Check file access and select it again.',
    zh: '⚠ 无法登记本机原件“{name}”。请检查读取权限后重新选择。',
  },
  unableToCacheAttachments: {
    en: 'Attachment previews could not be saved on this device.',
    zh: '未能在本机保存附件预览。',
  },
  unableToCacheImages: {
    en: 'Image previews could not be saved on this device.',
    zh: '未能在本机保存图片预览。',
  },
  deliveredImageNotSaved: {
    en: 'Image delivered. This browser could not save the preview. Keep the original image.',
    zh: '图片已送达。浏览器未能保存预览，请保留原图。',
  },
  attachmentReadError: {
    en: '⚠ Unable to read attachment “{name}”. Check file access and try again.',
    zh: '⚠ 无法读取附件“{name}”。请检查文件是否可读后重试。',
  },
} as const;

declare module '../../shared/i18n' {
  interface LocaleNamespaceMap {
    'renderer.chat-runtime': typeof messages;
  }
}

export const t = translator(messages, 'renderer.chat-runtime');
