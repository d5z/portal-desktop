import { translator } from '../../shared/i18n';

export const messages = {
  approvalTimeout: {
    en: 'Approval timed out after 60 seconds. The operation did not run. Explain which permission is needed and wait for confirmation before retrying.',
    zh: '审批等待超过 60 秒，操作未执行。请向用户说明正在等待哪项授权，等用户确认后再重新发起。',
  },
  computerControl: { en: 'Use this computer', zh: '本机操作' },
  computerBatchRead: {
    en: 'Allow Being to read the listed windows in one batch? Review all steps in the details.',
    zh: '允许 Being 一次读取以下窗口吗？可在详情中核对每步参数。',
  },
  computerBatchActions: {
    en: 'Allow all listed steps on this window and share the resulting controls with Being? The window may come forward. Review all steps and text in the details.',
    zh: '允许在同一窗口执行以下全部步骤并将结果发给 Being 吗？必要时会切到前台。请在详情中核对每步操作和输入内容。',
  },
  computerBackgroundLaunch: {
    en: 'Allow Being to start the app in the background? Some apps show their own window on startup.',
    zh: '允许 Being 在后台启动应用吗？部分应用启动时会自行显示窗口。',
  },
  computerOpenWindow: {
    en: 'Allow Being to read this app in the background and reopen its window only if no window is readable?',
    zh: '允许 Being 在后台读取应用，并在没有可读窗口时重新打开窗口吗？',
  },
  computerAutomaticFocus: {
    en: 'Allow this action and share the resulting controls with Being? Portal works in the background and automatically switches to the target window when focus is required.',
    zh: '允许执行这一步并将操作后的控件内容发给 Being 吗？Portal 优先在后台操作，需要焦点时会自动切换到目标窗口。',
  },
  computerForeground: {
    en: 'Allow Being to bring this window forward, perform the action and read back its controls?',
    zh: '允许 Being 将目标窗口切到前台、执行这一步并读取操作后的控件内容吗？',
  },
  computerPermissionRequest: {
    en: 'Allow Being to request this macOS permission? You decide whether to grant it in System Settings.',
    zh: '允许 Being 发起这项 macOS 权限请求吗？是否授权由你在系统设置中决定。',
  },
  computerShareScreenshot: {
    en: 'This also shares a screenshot of the target window with Being. Check for private content first.',
    zh: '这一步还会将目标窗口的截图发给 Being，请先检查窗口中的隐私信息。',
  },
  computerLivePreview: {
    en: 'With Screen Recording access, the selected window appears live at the top right of this chat. The live feed stays on this device.',
    zh: '已授权屏幕录制时，对话右上角会实时预览目标窗口。实时画面仅在本机显示。',
  },
  computerClipboard: {
    en: 'The text may temporarily replace the clipboard and appear in clipboard history.',
    zh: '输入内容可能临时写入系统剪贴板并出现在剪贴板历史中。',
  },
  computerSystemShortcut: {
    en: 'This system shortcut may close an app, delete data or end your session. Check the keys first.',
    zh: '此系统快捷键可能关闭应用、删除数据或结束会话，请核对按键。',
  },
  computerShareControls: {
    en: 'Allow this Being to read the requested apps, window titles or controls on this computer?',
    zh: '允许当前 Being 读取所请求的本机应用、窗口标题或控件内容吗？',
  },
  computerPerformAction: {
    en: 'Allow this action and share the resulting window controls with this Being? Check the target and any changes.',
    zh: '允许执行这一步并将操作后的窗口控件内容发给当前 Being 吗？请核对目标和操作影响。',
  },
  removeConversationTitle: { en: 'Remove one conversation?', zh: '移除 1 个对话？' },
  removeConversationImpact: {
    en: 'Remove this entry from the local list. This cannot be undone. Messages remain in the history for all conversations.',
    zh: '仅从本机列表移除，无法撤销。消息仍可在全部对话的历史记录中查看。',
  },
  conversationSource: { en: 'Requested from the main conversation {id}', zh: '来自主对话 {id}' },
  returnToMain: { en: 'The main conversation will open.', zh: '移除后将返回主对话。' },
  conversationChanged: {
    en: 'The conversation or connection changed. Check the list and confirm again.',
    zh: '对话或连接已变化，请重新核对列表后再确认。',
  },
  approvalCancelled: {
    en: 'Approval was canceled. The operation did not run.',
    zh: '审批调用已取消，操作未执行',
  },
  approvalExpiredOrNoLongerExists: {
    en: 'Approval expired or no longer exists.',
    zh: '审批已过期或不存在',
  },
  approvalInterrupted: {
    en: 'The client closed or its settings changed. Approval was canceled and the operation did not run.',
    zh: '客户端关闭或配置已更改，审批已取消，操作未执行',
  },
  attachmentExceedsTheSizeLimit: {
    en: 'Attachment exceeds the size limit.',
    zh: '附件超过允许大小',
  },
  theAttachmentServiceRequiresAnHttps: {
    en: 'The attachment service requires an HTTPS origin.',
    zh: '附件服务必须配置 HTTPS origin',
  },
  untrustedAttachmentStorageAddress: {
    en: 'Untrusted attachment storage address.',
    zh: '附件存储地址不受信任',
  },
  invalidObjectStorageRequestHeader: {
    en: 'Invalid object storage request header.',
    zh: '无效的对象存储请求头',
  },
  attachmentExceedsTheClientSizeLimit: {
    en: 'Attachment exceeds the client size limit.',
    zh: '附件超过客户端大小限制',
  },
  attachmentAuthRequired: {
    en: 'The attachment service requires Loom authentication.',
    zh: '当前附件服务需要 Loom 鉴权。',
  },
  thisSelfHostedHeartHasNo: {
    en: 'This self-hosted Heart has no matching attachment gateway.',
    zh: '当前自建 Heart 未配置匹配的附件 Gateway。',
  },
  connectionChanged: {
    en: 'The Being connection changed. Refresh and try again.',
    zh: 'Being 连接已切换，请刷新后重试。',
  },
  attachmentChatUnavailable: {
    en: 'The attachment conversation is unavailable.',
    zh: '附件对话不可用。',
  },
  attachmentServiceRequestFailed: {
    en: 'Attachment service request failed.',
    zh: '附件服务请求失败',
  },
  provideAValidFilenameAndUpload: {
    en: 'Provide a valid filename and upload ID.',
    zh: '缺少有效文件名或上传标识。',
  },
  eachAttachmentMustBe128Mib: {
    en: 'Each attachment must be 128 MiB or smaller.',
    zh: '每个附件最大 128 MiB。',
  },
  emptyFilesCannotBeUploaded: { en: 'Empty files cannot be uploaded.', zh: '不能上传空文件。' },
  invalidAttachmentResponse: { en: 'Invalid attachment response.', zh: '无效的附件响应' },
  objectStorageRejectedTheUploadHttp: {
    en: 'Object storage rejected the upload (HTTP {status}).',
    zh: '对象存储拒绝上传 (HTTP {status})',
  },
  attachmentExceedsThe128MibClient: {
    en: 'Attachment exceeds the 128 MiB client limit.',
    zh: '附件超过客户端 128 MiB 限制',
  },
  attachmentDownloadFailed: { en: 'Attachment download failed.', zh: '附件下载失败' },
  attachmentIntegrityCheckFailed: {
    en: 'Attachment integrity check failed.',
    zh: '附件完整性校验失败',
  },
  attachmentExceedsItsDeclaredSize: {
    en: 'Attachment exceeds its declared size.',
    zh: '附件超过声明大小',
  },
  enterTheCompleteBeingLink: {
    en: 'Enter the complete Being link.',
    zh: '请输入完整的 Being 链接。',
  },
  httpsRequired: {
    en: 'Being links require HTTPS. HTTP is allowed for local debugging.',
    zh: 'Being 链接必须使用 HTTPS（本机调试可用 HTTP）。',
  },
  useTheFormatHttpsHostBeing: {
    en: 'Use the format https://host/being/?token=…',
    zh: '链接格式应为 https://host/being/?token=…',
  },
  theLinkNeedsAValidToken: { en: 'The link needs a valid token.', zh: '链接缺少有效的 token。' },
  invalidRelaySecret: { en: 'Invalid relay secret.', zh: '无效的 relay secret。' },
  approvalWindowUnavailable: {
    en: 'Open the client window to review this request, then try again.',
    zh: '客户端窗口不可用，无法审批；请打开客户端后重试',
  },
  couldNotStartTheChatHistory: {
    en: 'Could not start the chat history service.',
    zh: '对话历史服务启动失败。',
  },
  sceneStorageFailure: {
    en: "Can't load the chat ID. Check the app profile and restart before sending messages.",
    zh: '桌面对话标识未能读取或保存，暂时无法发送消息。请检查客户端配置目录后重启。',
  },
  connectToABeingOrCheck: {
    en: 'Connect to a Being or check the conversation directory.',
    zh: '请先连接 Being，或检查对话目录。',
  },
  theBeingConnectionChangedTryAgain: {
    en: 'The Being connection changed. Try again.',
    zh: 'Being 连接已切换，请重试。',
  },
  invalidConversationAction: { en: 'Invalid conversation action.', zh: '无效的对话操作。' },
  attachmentTooLarge: { en: 'Attachment too large.', zh: '附件过大' },
  invalidAttachment: { en: 'Invalid attachment.', zh: '无效附件' },
  localFileChanged: {
    en: 'The local file was moved, deleted, or changed. Download it again.',
    zh: '本地文件已移动、删除或发生变化，请重新下载',
  },
  downloadChanged: {
    en: 'The file was moved, deleted, or failed verification. Download it again.',
    zh: '文件已移动、删除或校验失败，请重新下载',
  },
  downloadIncomplete: { en: 'Download incomplete.', zh: '下载不完整' },
  downloadedFileFailedVerification: {
    en: 'Downloaded file failed verification.',
    zh: '下载文件校验失败',
  },
  downloadCanceled: { en: 'Download canceled.', zh: '已取消下载' },
  downloadOrVerificationFailedTryAgain: {
    en: 'Download or verification failed. Try again.',
    zh: '下载或文件校验失败，请重试',
  },
  imageQueriesOnlySupportGet: { en: 'Image queries only support GET.', zh: '生图查询只支持 GET。' },
  invalidImageGenerationQuery: { en: 'Invalid image generation query.', zh: '无效的生图查询。' },
  switchBackToTheOriginalBeing: {
    en: 'Switch back to the original Being connection for this conversation.',
    zh: '对话的 Being 连接已切换，请切回原连接。',
  },
  imageReceiptMismatch: {
    en: 'The Being on the receipt differs from the connected Being. The request ID cannot be used to recover this image.',
    zh: '回执中的 Being 与当前连接不一致，无法按请求编号找回图片。',
  },
  imageQueriesRequireLoomAuthentication: {
    en: 'Image queries require Loom authentication.',
    zh: '当前生图查询服务需要 Loom 鉴权。',
  },
  thisHeartHasNoMatchingImage: {
    en: 'This Heart has no matching image generation gateway.',
    zh: '当前 Heart 未配置匹配的生图 Gateway。',
  },
  invalidSubagentTaskRequest: {
    en: 'Invalid subagent task request.',
    zh: '无效的 subagent 任务请求。',
  },
  connectToABeingFirst: { en: 'Connect to a Being first.', zh: '请先连接 Being。' },
  conversationConnectionChanged: {
    en: 'The Being connection changed. Refresh the conversation and try again.',
    zh: 'Being 连接已切换，请刷新对话后重试。',
  },
  imageStatusUnavailableTryAgainLater: {
    en: 'Image status unavailable. Try again later.',
    zh: '生图状态暂时无法查询，请稍后重试。',
  },
  preparingAttachment: { en: 'Preparing attachment', zh: '准备附件' },
  uploadingToObjectStorage: { en: 'Uploading to object storage', zh: '上传至对象存储' },
  confirmingUpload: { en: 'Confirming upload', zh: '确认上传结果' },
  preparingAttachmentHint: {
    en: 'Preparing attachment or requesting an upload URL',
    zh: '准备附件或申请上传地址',
  },
  serviceReturnedAnError: { en: 'Service returned an error', zh: '服务返回错误' },
  stageHttpError: {
    en: '{stage} failed (HTTP {status}). {value}',
    zh: '{stage}失败 (HTTP {status})：{value}',
  },
  stageError: { en: '{stage} failed. {value}', zh: '{stage}失败：{value}' },
  attachmentRequestFailed: {
    en: 'Attachment request failed. Check the connection, service settings, or file size and try again.',
    zh: '附件请求失败，请检查连接、服务配置或文件大小后重试。',
  },
  chatUnavailable: {
    en: 'Unable to send messages. Check the startup notice and restart the client.',
    zh: '客户端对话不可用，暂时无法发送消息。请检查启动提示并重启客户端。',
  },
  conversationChangedRetryInTheOriginal: {
    en: 'Conversation changed. Retry in the original conversation.',
    zh: '对话已切换，请在原对话中重试。',
  },
  invalidModelRequest: { en: 'Invalid model request.', zh: '无效的模型请求。' },
  invalidChatRequest: { en: 'Invalid chat request.', zh: '无效的聊天请求。' },
  beingTimeout: {
    en: 'The request to Being timed out. Try again later.',
    zh: '请求 Being 超时，请稍后重试。',
  },
  beingNetworkError: {
    en: 'Could not reach Being. Check your network and proxy settings.',
    zh: '网络连接失败，请检查网络和代理设置。',
  },
  beingMissing: {
    en: 'Portal did not start. Configure a Being first.',
    zh: '尚未配置 Being，Portal 未启动。',
  },
  invalidCredentials: {
    en: 'Portal did not start. Check the credentials in your Being connection settings.',
    zh: 'Being 凭据验证失败，Portal 未启动。请检查连接设置。',
  },
  beingForbidden: {
    en: 'Portal did not start. Check whether your credentials grant access to this Being.',
    zh: '当前凭据无权访问这个 Being，Portal 未启动。请检查访问权限。',
  },
  beingOffline: {
    en: 'Portal did not start. Being is unavailable. Try again later.',
    zh: 'Being 暂时无法连接，Portal 未启动。请稍后重试。',
  },
  invalidStatus: {
    en: 'Portal did not start. Being returned an invalid status.',
    zh: 'Being 状态响应无效，Portal 未启动。',
  },
  connectionUnverified: {
    en: 'Portal did not start. Check your network and Being connection settings, then try again.',
    zh: '无法验证 Being 连接，Portal 未启动。请检查网络或连接设置后重试。',
  },
  couldNotLoadRecentMessagesTry: {
    en: 'Could not load recent messages. Try again later.',
    zh: '最近消息读取失败，请稍后重试。',
  },
  recentMessagesAreTooLargeTry: {
    en: 'Recent messages are too large. Try again later.',
    zh: '最近消息内容过大，请稍后重试。',
  },
  invalidFormatForRecentMessagesTry: {
    en: 'Invalid format for recent messages. Try again later.',
    zh: '最近消息格式无效，请稍后重试。',
  },
  activityConnectionChanged: {
    en: 'The Being connection changed. Reload the activity feed.',
    zh: 'Being 连接已切换，请重新读取动态。',
  },
  historyPaginationStalledTryAgainLater: {
    en: 'History pagination stalled. Try again later.',
    zh: '历史分页未前进，请稍后重试。',
  },
  unableToLoadImageTryAgain: {
    en: 'Unable to load image. Try again later.',
    zh: '图片暂时无法加载，请稍后重试',
  },
  listConversationsDescription: {
    en: 'List this Being’s conversations on this device.',
    zh: '列出本机当前 Being 的对话。',
  },
  lookupConversationDescription: {
    en: 'Look up a conversation’s name and main status by ID.',
    zh: '按对话 ID 查看名称和是否为主对话。',
  },
  activateConversationDescription: {
    en: 'Set to true to open the conversation after creating it. Defaults to false.',
    zh: '设为 true 时创建并打开，默认 false。',
  },
  createConversationHelp: {
    en: 'Create a conversation and optionally switch to it.',
    zh: '新建对话，可同时切换客户端视口。',
  },
  switchTheClientToTheSpecified: {
    en: 'Switch the client to the specified conversation.',
    zh: '将当前客户端对话视口切换到指定对话。',
  },
  renameAConversationWhilePreservingIts: {
    en: 'Rename a conversation while preserving its ID and history.',
    zh: '修改已有对话名称，保留对话 ID 和历史。',
  },
  removeAConversationFromThisDevices: {
    en: 'Remove one conversation from this device’s list after confirmation. Keep its messages.',
    zh: '经本人逐次确认，从本机对话列表移除一个对话，保留历史消息。',
  },
  connectToThisClientsBeingFirst: {
    en: 'Connect to this client’s Being first.',
    zh: '请先连接到当前客户端的 Being。',
  },
  sceneCommandHelp: {
    en: 'Use /scene in a conversation on this client.',
    zh: '请从当前客户端的对话使用 /scene。',
  },
  invalidConversationCommand: { en: 'Invalid conversation command.', zh: '无效的对话命令。' },
  sceneContextUnavailable: {
    en: 'This conversation detail is unavailable.',
    zh: '本次对话的资料不可用。',
  },
  sceneContextDescription: {
    en: 'Read this conversation’s referenced material by ID. Use next_id for the next page.',
    zh: '按 ID 读取本对话引用的资料，用 next_id 续读。',
  },
  sceneScope: {
    en: 'You can look up and switch conversations on this client. To create, rename, or remove conversations, use the main chat.',
    zh: '当前客户端的对话可查询和切换。创建、改名和移除在主对话中操作。',
  },
  unknownSceneAction: {
    en: 'Unknown conversation action. Use the scene capability of portal_client for help.',
    zh: '未知对话操作。请用 portal_client 的 scene 能力查看用法。',
  },
  mainConversationRequired: {
    en: 'Return to the main chat to create, rename, or remove a conversation.',
    zh: '请回到主对话后创建、改名或移除对话。',
  },
  conversationNotFoundOnThisDevice: {
    en: 'Conversation not found on this device.',
    zh: '本机没有这条对话。',
  },
  invalidDesktopConversationId: {
    en: 'Invalid desktop conversation ID.',
    zh: '无效的桌面对话标识。',
  },
  invalidConversationName: {
    en: 'Conversation names must contain 1–128 characters on a single line.',
    zh: '对话名称需为 1–128 个字符，且不能换行。',
  },
  invalidConversationDirectory: { en: 'Invalid conversation directory.', zh: '对话目录无效' },
  cannotRenameTheMainConversation: { en: 'Cannot rename the main chat.', zh: '主对话不能改名。' },
  cannotDeleteTheMainConversation: { en: 'Cannot delete the main chat.', zh: '主对话不能删除。' },
  invalidToolApprovalRequest: { en: 'Invalid tool approval request.', zh: '无效的工具审批请求' },
  operationTooLong: {
    en: 'This operation is too long to display in full. Split it into smaller requests.',
    zh: '操作过长，无法完整展示审批内容，请拆分操作',
  },
  executionDisabled: { en: 'Command execution is disabled.', zh: '命令执行已关闭。' },
  batchFileAccess: {
    en: 'Choose access for these file operations. Independent steps can continue if you decline an item.',
    zh: '请选择本次任务需要的文件权限。拒绝某项后，其他独立获准的操作仍可继续。',
  },
  toolApproval: { en: 'Tool approval', zh: '工具操作审批' },
  readWorkAccess: { en: 'View Work records', zh: '查看事项' },
  organizeWorkAccess: { en: 'Organize goals, projects and tasks', zh: '整理目标、项目和任务' },
  dispatchWorkAccess: { en: 'Run project tasks', zh: '运行项目任务' },
  exactWorkAccess: { en: 'Perform this Work action', zh: '处理这项工作' },
  shellWorkAccess: { en: 'Work offline in this directory', zh: '在此目录离线工作' },
  upgradeFolderRule: {
    en: 'Always allow changes this folder from read-only to read and write in Local permissions for this Being.',
    zh: '选择「始终允许」会将当前 Being 在「本机权限」中对此目录的设置从只读改为可读写。',
  },
  sandboxDirectories: {
    en: 'Workspace  {root}\nWorking directory  {directory}',
    zh: '工作区　{root}\n工作目录　{directory}',
  },
  workGrantTarget: { en: 'Scope  {target}', zh: '范围　{target}' },
  allowWorkOperation: {
    en: 'Allow Work to perform {operation} once?',
    zh: '允许 Work 执行这一次「{operation}」操作吗？',
  },
  useSavedDirectory: {
    en: 'Allow this task to use the approved directory?',
    zh: '允许此任务使用已授权的目录吗？',
  },
  verifyChatMessage: {
    en: 'Continue this task with the current permissions?',
    zh: '允许此任务按现有权限继续吗？',
  },
  verifyFull: {
    en: 'Full access is on. Programs can access other files and the network.',
    zh: '完全访问已开启，程序可以访问其他文件和网络。',
  },
  verifyRead: { en: 'Read or search local files', zh: '读取或搜索本机文件' },
  verifyWrite: { en: 'Create or modify local files', zh: '创建或修改本机文件' },
  verifyCommand: { en: 'Run a program or send input to it', zh: '运行程序或向程序发送输入' },
  verifyDispatch: { en: 'Start or continue a task on this computer', zh: '在本机启动或继续任务' },
  verifyWork: { en: 'View or update work items', zh: '查看或处理事项' },
  verifyDevice: { en: 'Access a device or local content', zh: '访问设备或本机内容' },
  verifyExternal: {
    en: 'Use a local tool or contact an external service',
    zh: '使用本机工具或访问外部服务',
  },
  selectChatSource: {
    en: 'Current conversation · “{summary}”',
    zh: '当前对话「{summary}」',
  },
  offlinePlan: {
    en: 'Allow this task to read and write files and run offline programs and scripts here, including after you confirm the plan. The command switch still applies.',
    zh: '此任务可在该目录读写文件、离线运行程序和脚本。确认编排后继续有效，其他任务不会继承。关闭命令执行后不能运行命令。',
  },
  offlineSubmission: {
    en: 'While processing this message, allow reading and writing workspace files and running offline programs and scripts from this directory. The command switch still applies.',
    zh: '选择「此任务内允许」后，处理这条消息期间可在该目录读写文件、离线运行程序和脚本。关闭命令执行后不能运行命令。',
  },
  offlineTask: {
    en: 'Allow this task to work offline in the directory below? It can read and write files and run programs and scripts there until this run ends. The command switch still applies.',
    zh: '允许这次任务在下方目录离线工作吗？本次执行结束前，可在该目录读写文件、运行程序和脚本。关闭命令执行后不能运行命令。',
  },
  submittedChatSource: { en: 'From your message “{summary}”', zh: '来自你的消息「{summary}」' },
  confirmReplacement: {
    en: 'This will overwrite the existing content in “{target}”. Cancel to keep the file unchanged. Changes require a new review.',
    zh: '将覆盖「{target}」中的已有内容。取消将保留原文件。文件或请求发生变化后须重新核对。',
  },
  replacementContent: { en: 'New content\n{content}', zh: '新内容\n{content}' },
  replacementEdit: {
    en: 'Original text\n{before}\n\nReplacement text\n{after}',
    zh: '原文\n{before}\n\n替换为\n{after}',
  },
  replacementParameters: { en: 'Overwrite parameters\n{args}', zh: '覆盖参数\n{args}' },
  allowNewFileOnly: {
    en: 'Create “{target}”? An existing file will be kept unchanged.',
    zh: '允许新建「{target}」吗？如已有同名文件，将停止交付并保留原件。',
  },
  reviewFileRead: { en: 'Allow reading this file?', zh: '允许读取这个文件吗？' },
  reviewFileEdit: {
    en: 'Allow reading and writing this file, including replacing its contents?',
    zh: '允许读写这个文件并覆盖已有内容吗？',
  },
  allowReading: { en: 'Read “{target}” once?', zh: '允许本次读取「{target}」吗？' },
  allowListing: {
    en: 'List the contents of “{target}” once?',
    zh: '允许本次查看「{target}」的目录内容吗？',
  },
  allowSearching: { en: 'Search “{target}” once?', zh: '允许本次搜索「{target}」吗？' },
  allowAppending: { en: 'Append to “{target}” once?', zh: '允许本次向「{target}」追加内容吗？' },
  allowCopying: {
    en: 'Copy “{source}” to “{target}”? Existing files will be kept.',
    zh: '允许将「{source}」复制到「{target}」吗？如已有同名文件，将保留原件。',
  },
  taskOperation: { en: 'Task {id}', zh: '任务 {id}' },
  readPublicSite: {
    en: 'Allow Being to read public pages on this website through Portal on this computer?',
    zh: '允许 Being 通过本机 Portal 读取这个网站的公开网页吗？',
  },
  readPublicPage: {
    en: 'Allow this task to read and recheck the same public page?',
    zh: '允许本次任务读取和复查同一公开网页吗？',
  },
  taskPageRange: {
    en: '{url}\nUp to {bytes} bytes per read. No local sign-in. Only same-origin redirects. Changing the URL or raising the limit requires approval.',
    zh: '{url}\n每次最多读取 {bytes} 字节。不使用本机登录信息，仅允许同源跳转。更换网址或提高上限需重新确认。',
  },
  readWorkTask: {
    en: 'Allow this task to read and recheck this Work task?',
    zh: '允许本次任务读取和复查这项 Work 任务吗？',
  },
  readWorkGoal: {
    en: 'Allow this task to read and recheck this Work goal?',
    zh: '允许本次任务读取和复查这个 Work 目标吗？',
  },
  taskWorkRange: {
    en: 'Task ID  {id}\nRead the latest task summary and progress only. Does not allow edits.',
    zh: '任务标识　{id}\n仅可读取这项任务的最新摘要和进度，不能修改。',
  },
  taskGoalRange: {
    en: 'Goal ID  {id}\nRead the latest goal details, linked projects, task summaries and progress. Does not allow edits.',
    zh: '目标标识　{id}\n可读取该目标的最新详情、关联项目、任务摘要和进度，不能修改。',
  },
  operationTool: { en: 'Tool  {tool}', zh: '工具　{tool}' },
  operationDescription: { en: 'Description  {description}', zh: '说明　{description}' },
  operationWorkspace: { en: 'Workspace  {path}', zh: '工作目录　{path}' },
  operationTarget: { en: 'Target  {target}', zh: '操作对象　{target}' },
  operationDestination: { en: 'Destination  {path}', zh: '目标位置　{path}' },
  operationArguments: { en: 'Arguments\n{args}', zh: '输入参数\n{args}' },
  allowKitAction: {
    en: 'Allow “{app}” to start if needed and run “{operation}” with these inputs?',
    zh: '允许按需启动「{app}」并按所示参数执行「{operation}」吗？',
  },
  allowCustomAction: {
    en: 'Allow “{app}” to run “{operation}” with these inputs?',
    zh: '允许「{app}」按所示参数执行「{operation}」吗？',
  },
  allowToolToRunThisOperation: {
    en: 'Allow {tool} to run this operation once?',
    zh: '允许 {tool} 执行这一次操作？',
  },
  windowsSandbox: {
    en: 'Windows sandbox · Authorized workspace only · No network access\n\n',
    zh: 'Windows 沙箱 · 仅授权工作区 · 禁止网络\n\n',
  },
  macSandbox: {
    en: 'macOS sandbox · Authorized workspace and system libraries only · No network access\n\n',
    zh: 'macOS 沙箱 · 仅授权工作区及系统运行库 · 禁止网络\n\n',
  },
  fileAccess: {
    en: 'File access · Limited to the targets below\n\n',
    zh: '文件授权 · 仅限下方目标，不开放其他路径\n\n',
  },
  webAccess: {
    en: 'Web access · No local credentials or redirects to other sites or private networks\n\n',
    zh: '网页读取 · 不携带本机凭据，不允许跳转到其他网站或私网\n\n',
  },
  localTool: {
    en: 'Local tool · May access the network or data outside the workspace\n\n',
    zh: '本机工具 · 可能访问网络或工作区外数据\n\n',
  },
} as const;

declare module '../../shared/i18n' {
  interface LocaleNamespaceMap {
    'main.chat': typeof messages;
  }
}

export const t = translator(messages, 'main.chat');
