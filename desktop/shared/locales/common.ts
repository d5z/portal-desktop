import { translator } from '../i18n';

export const messages = {
  syncRetry: { en: 'Resuming sync…', zh: '正在恢复同步…' },
  syncWarning: {
    en: 'Sync failed. Check your network and try again.',
    zh: '同步遇到问题，请检查网络后重试。',
  },
  invalidComputerPermission: {
    en: 'Invalid computer access permission.',
    zh: '无效的电脑操作权限。',
  },
  scenePendingSends: {
    en: 'This conversation has pending messages. Open it and resolve unsent or unconfirmed messages before removing it.',
    zh: '此对话还有未处理的消息。请先回到原对话处理未发送或送达未确认的记录，再移除对话。',
  },
  deleteWorkRecords: { en: 'Delete {count} local Work records', zh: '删除 {count} 条本机记录' },
  deleteOneWorkRecord: { en: 'Delete 1 local Work record', zh: '删除 1 条本机记录' },
  workDeleteSummary: {
    en: 'Delete {count} local Work records. This cannot be undone. Run sessions, delivery history and files are kept.',
    zh: '删除 {count} 条本机事项记录，无法撤销。保留执行会话、交付记录和文件。',
  },
  removeGoalRecord: { en: 'Delete goal', zh: '删除目标' },
  removeProjectRecord: { en: 'Delete project', zh: '删除项目' },
  removeTaskRecord: { en: 'Delete task', zh: '删除任务' },
  unlinkGoalRecord: { en: 'Keep and unlink from goal', zh: '保留并解除目标关联' },
  unassignTaskRecord: { en: 'Keep and move to Unassigned', zh: '保留并移到未分配项目' },
  moveChildRecord: { en: 'Move up one level', zh: '子任务上移一级' },
  missingPrerequisite: {
    en: 'Loses a prerequisite. Check automatic starts.',
    zh: '前置任务将缺失，请检查自动启动设置',
  },
  workDeleteChanged: {
    en: 'The connection, record or affected list changed. Refresh Work and review the deletion again.',
    zh: '连接、记录或影响范围已变化，请刷新事项后重新核对删除清单。',
  },
  mainChat: { en: 'Main chat', zh: '主对话' },
  requestTimeout: { en: 'The request timed out. Try again.', zh: '请求超时，请重试' },
  uploadInterrupted: { en: 'Upload canceled or connection lost', zh: '上传已取消或连接已中断' },
  unknownError: { en: 'Unknown error', zh: '未知错误' },
  serviceAddress: { en: '[service address]', zh: '[服务地址]' },
  redacted: { en: '[redacted]', zh: '[已隐藏]' },
  relativePathRequired: {
    en: 'Use a relative workspace path without empty segments, dot segments, or backslashes.',
    zh: '请使用工作区内的相对路径，不能包含空目录、点路径或反斜杠。',
  },
  fileInfoMissing: {
    en: 'The file details are incomplete. Ask your Being to resend the file.',
    zh: '文件信息不完整，请让 Being 重新发送。',
  },
  unsupportedFileVersion: {
    en: 'Update the client to use this file protocol version.',
    zh: '暂不支持此文件协议版本，请更新客户端。',
  },
  invalidFileList: {
    en: 'The file list is empty or invalid. Ask your Being to resend it.',
    zh: '文件列表为空或格式不正确，请让 Being 重新发送。',
  },
  invalidFileInfo: {
    en: 'The file details are invalid. Ask your Being to resend the file.',
    zh: '文件信息格式不正确，请让 Being 重新发送。',
  },
  filePathMismatch: {
    en: 'The file URL does not match the workspace path. Ask your Being to resend the file.',
    zh: '文件地址与工作区路径不匹配，请让 Being 重新发送。',
  },
  themeDraft: {
    en: 'Help me design a desktop theme using these colors:',
    zh: '请帮我定义桌面主题，配色要求：',
  },
  queued: { en: 'Queued', zh: '排队中' },
  thinking: { en: 'Thinking', zh: '思考中' },
  replying: { en: 'Replying', zh: '回复中' },
  working: { en: 'Running', zh: '执行中' },
  waiting: { en: 'Waiting for a reply', zh: '等待回复' },
  reconnecting: { en: 'Reconnecting', zh: '恢复连接中' },
  replyTimeout: { en: 'Reply timed out', zh: '等待超时' },
  replied: { en: 'Replied', zh: '已回复' },
  executionFailed: { en: 'Run failed', zh: '执行异常' },
  stopped: { en: 'Stopped', zh: '已停止' },
  sendFailed: { en: 'Message not sent', zh: '消息未发送' },
  backgroundTaskFailed: { en: 'Background task failed', zh: '后台任务失败' },
  resultReady: { en: 'Subtask result ready', zh: '子任务已有结果' },
  callbackFailed: { en: 'Subtask delivery unconfirmed', zh: '子任务回传未确认' },
  sendFailedHelp: {
    en: 'A message with attachments could not be sent. Open the chat and check the error above the composer. Retry processing the attachments or remove the queued message.',
    zh: '有附件消息未能发送。打开对话，在输入框上方查看原因，重试附件处理或删除排队消息。',
  },
  backgroundTaskHelp: {
    en: 'A background task did not finish. Open the run details in chat to find out why. To continue, ask your Being to fix the problem and try again.',
    zh: '后台任务未完成。打开对话的执行详情查看原因；需要继续时，请让 Being 修正后重试。',
  },
  executionFailedHelp: {
    en: 'This turn encountered an error. Open the chat for details, fix the issue, and try again.',
    zh: '本轮执行遇到异常。打开对话查看错误详情；修正原因后再重试。',
  },
  replyTimeoutHelp: {
    en: 'No reply yet. Open the chat and check the run history and connection before trying again.',
    zh: '尚未收到回复。打开对话核对执行记录和连接状态，确认后再重试。',
  },
  themePortal: { en: 'Portal default', zh: 'Portal 默认' },
  themeMist: { en: 'Morning Mist', zh: '晨雾' },
  themeSea: { en: 'Night Sea', zh: '夜海' },
  themeGlow: { en: 'Afterglow', zh: '霞光' },
  themeGold: { en: 'Gilded', zh: '鎏金' },
  themeCustom: { en: 'Custom', zh: '自定义' },
  selectTheme: {
    en: 'Select a valid Codex theme file or paste the full theme text.',
    zh: '请选择有效的 Codex 主题文件，或粘贴完整主题文本。',
  },
  unreadableTheme: {
    en: 'Could not read the theme. Use a codex-theme-v1 share code or the corresponding JSON file.',
    zh: '无法读取主题。请使用 codex-theme-v1 分享文本或对应的 JSON 文件。',
  },
  invalidTheme: {
    en: 'Set the theme to light or dark and provide valid foreground, background, and accent colors.',
    zh: '主题需要包含浅色或深色模式，以及有效的前景色、背景色和强调色。',
  },
  themeExportFailed: { en: 'Cannot export an invalid theme.', zh: '无法导出无效主题。' },
  registrationRestored: {
    en: 'Portal update failed. The previous service registration was restored.',
    zh: 'Portal 更新失败，已恢复旧服务登记。',
  },
  restoreFailed: {
    en: 'Portal update failed. The previous service could not be fully restored. Check the logs.',
    zh: 'Portal 更新失败，旧服务恢复未完成，请查看日志。',
  },
  restoreRecordMissing: {
    en: 'The recovery record is missing. Check the logs to verify whether the previous service was restored.',
    zh: '升级恢复记录缺失，无法确认旧服务是否已恢复，请查看日志。',
  },
  resumeFailed: {
    en: 'Service registration restored. Startup settings could not be restored. Check the logs.',
    zh: '旧服务登记已恢复，但恢复启动方式失败，请查看日志。',
  },
  runtimeBusy: {
    en: 'Portal setup is incomplete. The directory may be in use. Click Start to try again later.',
    zh: 'Portal 运行时部署未完成，目录可能被占用，请稍后点击启动重试。',
  },
  readyFileUnavailable: {
    en: 'Portal could not update .portal-ready.json. Check permissions and file locks, then try again.',
    zh: 'Portal 无法更新 .portal-ready.json，请检查文件权限和占用情况后重新启动 Portal。',
  },
  unidentifiedGuardian: {
    en: 'Unknown Portal supervisor. Retries stopped. Check the conflicting instance and start Portal manually.',
    zh: '检测到实例冲突，但无法确认旧守护程序。已停止自动重试，请检查旧 Portal 后手动启动。',
  },
  operationFailed: {
    en: 'Could not complete the operation. Try again or check the logs.',
    zh: '操作未完成，请重试或查看日志。',
  },
  configUnavailable: {
    en: 'The client configuration folder is unavailable. Check your home directory and try again.',
    zh: '客户端配置目录不可用，请检查系统用户目录后重试。',
  },
  oldPortal: {
    en: 'The previous version of Portal is incompatible. Stop the old instance and try again.',
    zh: '旧 Portal 版本不兼容，请停止旧实例后重试。',
  },
  shellUnavailable: {
    en: 'The Windows shell is unavailable. Check your configuration and try again.',
    zh: 'Windows 命令环境不可用，请检查后重试。',
  },
  fileAccessDenied: {
    en: 'Access to the required file or folder was denied. Check its permissions.',
    zh: '系统拒绝访问所需文件或目录，请检查其访问权限。',
  },
  accessDenied: {
    en: 'Access to the required resource was denied. Check your permissions.',
    zh: '系统拒绝访问所需资源，请检查访问权限。',
  },
  operationDenied: {
    en: 'The system blocked this operation. Check the logs to see which step failed.',
    zh: '系统未允许此操作，请查看日志了解失败步骤。',
  },
  resourceBusy: {
    en: 'The required resource is in use. Try again later.',
    zh: '所需资源正在使用，请稍后重试。',
  },
  diskFull: {
    en: 'Storage is full. Free up space and try again.',
    zh: '存储空间不足，请释放空间后重试。',
  },
  fileNotFound: {
    en: 'A required file is missing. Check your configuration and try again.',
    zh: '所需文件不存在，请检查配置后重试。',
  },
  operationTimeout: {
    en: 'The operation timed out. Try again later.',
    zh: '操作超时，请稍后重试。',
  },
  invalidKitBundle: {
    en: 'The local Kit package has invalid metadata or exceeds 64 MB.',
    zh: '本地 Kit 安装包信息无效或超过 64 MB。',
  },
  invalidKitUrl: {
    en: 'Home returned an invalid local Kit download URL.',
    zh: 'Home 返回了无效的本地 Kit 下载地址。',
  },
  invalidField: { en: 'Invalid {name}.', zh: '{name} 无效。' },
  previewLimit: {
    en: 'Download this file to view it. Online previews support files up to 8 MiB.',
    zh: '此文件较大，请下载后查看。在线预览最多支持 8 MiB。',
  },
  imageUncertain: {
    en: 'This result needs manual verification. The image will not be regenerated automatically.',
    zh: '结果待核对，需要人工对账；不会自动重新生成。',
  },
  imageDeadline: {
    en: 'The deadline has passed. You can check the result again without regenerating the image.',
    zh: '已超过任务截止时间，结果待核对。可重新查询，不会重新生成。',
  },
  image: { en: 'Image', zh: '图片' },
  traceId: { en: 'Trace ID: {traceId}', zh: 'Trace ID：{traceId}' },
} as const;

declare module '../i18n' {
  interface LocaleNamespaceMap {
    common: typeof messages;
  }
}

export const t = translator(messages, 'common');
