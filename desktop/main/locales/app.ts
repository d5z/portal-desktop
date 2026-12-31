import { translator } from '../../shared/i18n';

export const messages = {
  enableFullAccess: { en: 'Enable full access', zh: '开启完全访问' },
  fullAccessWarning: {
    en: 'Being and built-in Pi can change files outside your workspace, run commands, use the network and control apps without asking each time.',
    zh: 'Being 和内置 Pi 将能直接修改工作目录外的文件、运行命令、访问网络和操作应用，无需逐次确认。',
  },
  fullAccessPending: {
    en: 'Pending ordinary requests will continue. Full access stays on until you switch back to standard access.',
    zh: '等待普通授权的操作也将继续。完全访问会持续生效，直到你切回标准访问。',
  },
  invalidDisplayLanguage: { en: 'Invalid display language.', zh: '无效的界面语言。' },
  invalidColorScheme: { en: 'Invalid color scheme.', zh: '无效的配色。' },
  invalidAppearanceSettings: { en: 'Invalid appearance settings.', zh: '无效的外观设置。' },
  invalidPreset: { en: 'Invalid preset.', zh: '无效的预设。' },
  invalidTheme: { en: 'Invalid theme.', zh: '无效的主题。' },
  exportCodexTheme: { en: 'Export Codex theme', zh: '导出 Codex 主题' },
  codexTheme: { en: 'Codex theme', zh: 'Codex 主题' },
  townCredentialsFailed: {
    en: "Couldn't read your Town credentials. Reconnect to Town.",
    zh: 'Town 凭据读取失败，请重新连接。',
  },
  couldntCheckTheBackgroundPortalTry: {
    en: "Couldn't check the background Portal. Try again later.",
    zh: '后台 Portal 状态读取失败，请稍后重试。',
  },
  cancel: { en: 'Cancel', zh: '取消' },
  clearCache: { en: 'Clear cache', zh: '清理缓存' },
  webCacheSize: {
    en: 'Clear about {size} MB of network cache and the code cache for the client and built-in browser?',
    zh: '清理客户端和内置浏览器的网络缓存（约 {size} MB）及代码缓存？',
  },
  cachePreserved: {
    en: 'Code cache is excluded from the estimate. Sign-ins, offline site data, chats, tasks and files are kept.',
    zh: '估算大小不含代码缓存。保留登录状态、网页离线数据、对话、事项和文件。',
  },
  removeInstallers: {
    en: 'Also remove downloaded installers for this and earlier versions ({count} files, {size} MB)',
    zh: '同时删除当前及更早版本的安装包（{count} 个，共 {size} MB）',
  },
  downloadSettingsChooseAFolder: {
    en: 'Download settings · Choose a folder',
    zh: '下载设置 · 选择保存位置',
  },
  allAttachmentsWillBeSavedHere: {
    en: 'All attachments will be saved here. Change this in Settings → General → Download location.',
    zh: '所有附件将保存到此位置。可在客户端设置 → 通用 → 下载中更改。',
  },
  selectAttachmentsForTheExecutor: {
    en: 'Select attachments for the executor',
    zh: '选择发送给执行器的附件',
  },
  images: { en: 'Images', zh: '图片' },
  allowBeingToPerformThisTask: {
    en: 'Allow Being to perform this task action?',
    zh: '允许 Being 执行此事项操作？',
  },
  selectAgentCommand: {
    en: 'Select a trusted executable for {name}',
    zh: '为 {name} 选择可信的可执行文件',
  },
  agentCommandHint: {
    en: 'Being will run the program to check its version and connection before saving.',
    zh: '仅选择可信来源的程序。保存前，Being 将运行它以检查版本和连接。',
  },
  beingWantsToAddAProject: { en: 'Being wants to add a project', zh: 'Being 请求添加事项项目' },
  projectFolderHint: {
    en: 'Select a project folder for this task.',
    zh: '选择任务将要使用的项目目录。',
  },
  invalidFloatingInputSettings: {
    en: 'Invalid floating input settings.',
    zh: '无效的悬浮输入设置。',
  },
  homeAccountHelp: {
    en: 'Manage the Being linked to this account in Being Home.',
    zh: '请在 Being Home 管理当前账号绑定的 Being。',
  },
  enterTheBeingLinkAgain: { en: 'Enter the Being link again.', zh: '请重新输入 Being 链接。' },
  connectionLoadFailed: {
    en: "Couldn't load the connection. Check your keychain or connection settings.",
    zh: '连接配置读取失败，请检查密钥库或连接设置。',
  },
  portalConfigReadFailed: {
    en: "Couldn't read the existing Portal configuration. Check the file and try again.",
    zh: '已有 Portal 配置读取失败，请检查后重试。',
  },
  client: { en: 'Client', zh: '客户端' },
  clientUpdate: { en: 'Client update', zh: '客户端更新' },
  mainProcess: {
    en: 'Main process {pid} · Closing the window keeps the app running. Quit to stop it.',
    zh: '主进程 {pid} · 关闭窗口保留运行，退出客户端结束进程',
  },
  lastExit: { en: 'Last exit', zh: '上次退出' },
  credentialProtection: { en: 'Credential protection', zh: '凭据保护' },
  systemKeychainAvailable: { en: 'System keychain available', zh: '系统密钥库可用' },
  systemKeychainUnavailable: { en: 'System keychain unavailable', zh: '系统密钥库不可用' },
  workingDirectory: { en: 'Working directory', zh: '工作目录' },
  directoryAccessible: { en: 'Directory accessible', zh: '目录可访问' },
  directoryMissingOrInaccessible: {
    en: 'Directory missing or inaccessible',
    zh: '目录尚未创建或不可访问',
  },
  relayStatusHint: {
    en: 'HTTP status endpoint reachable. Check the Portal status for the Relay connection.',
    zh: 'HTTP 状态接口可访问；Relay 连接结果请查看 Portal 状态',
  },
  couldntCheckTheBeingConnectionTry: {
    en: "Couldn't check the Being connection. Try again later.",
    zh: 'Being 连接检查失败，请稍后重试。',
  },
  theConnectionChangedCheckAgain: {
    en: 'The connection changed. Check again.',
    zh: '连接已切换，请重新检查。',
  },
  signInToTheHomeAccount: {
    en: 'Sign in to the Home account linked to this Being.',
    zh: '请先登录已关联此 Being 的 Home 账号。',
  },
  connectToABeingFirst: { en: 'Connect to a Being first.', zh: '请先连接 Being。' },
  theConnectionChangedSelectThePortal: {
    en: 'The connection changed. Select the Portal logs again.',
    zh: '连接已切换，请重新选择 Portal 日志。',
  },
  exportDiagnostics: { en: 'Export diagnostics', zh: '导出诊断' },
  logOverflow: {
    en: '{value} [log-overflow]\nLog queue full. Records skipped: {count}.\n\n',
    zh: '{value} [log-overflow]\n日志队列已满，省略 {count} 条记录。\n\n',
  },
  noClientErrorsYetFutureErrors: {
    en: 'No client errors yet. Future errors will be recorded here.\n',
    zh: '暂无客户端错误。后续错误详情会自动记录在此文件。\n',
  },
  noPortalOutputYetSeePortal: {
    en: 'No Portal output yet. See portal-status.json for startup details.',
    zh: '暂无 Portal 运行输出。请查看 portal-status.json 中的启动状态。',
  },
  earlierContentOmitted: { en: '[Earlier content omitted]\n', zh: '[较早内容已省略]\n' },
  portalDesktopFloatingInput: {
    en: 'Being · Floating input',
    zh: 'Being · 悬浮输入',
  },
  theAppIsQuittingPleaseWait: {
    en: 'The app is quitting. Please wait.',
    zh: '客户端正在退出，请稍候。',
  },
  upgradeRecoveryPending: {
    en: 'Recovery from the Portal upgrade is still pending. Click Start Portal to retry.',
    zh: 'Portal 升级恢复尚未完成，请点击启动 Portal 重试恢复。',
  },
  startupFailed: { en: "{clientName} couldn't start", zh: '{clientName} 启动失败' },
  startupLogHint: {
    en: "The app couldn't start. Check the logs and try again.",
    zh: '客户端启动失败，请查看日志后重试。',
  },
  quitFailureHint: {
    en: "The app couldn't quit and is still open. Resolve the error and try again.",
    zh: '退出未完成，当前客户端保持打开。请处理错误后重试。',
  },
  couldntQuit: { en: "Couldn't quit", zh: '退出未完成' },
  ok: { en: 'OK', zh: '知道了' },
  couldntStartInstallation: { en: "Couldn't start installation", zh: '无法开始安装' },
  installPreparationFailed: {
    en: "Couldn't prepare the installation. Check the logs and try again.",
    zh: '安装准备失败，请查看日志后重试。',
  },
  thePreviousClientAndPortalAre: {
    en: 'The previous client and Portal are still running. Resolve the issue and reopen the installer.',
    zh: '旧客户端和 Portal 保持运行。请处理后重新启动安装包。',
  },
  windowStillOpen: { en: 'Window still open', zh: '窗口未关闭' },
  mainWindowCreated: { en: 'Main window created', zh: '主窗口已创建' },
  mainWindowUnresponsive: { en: 'Main window unresponsive', zh: '主窗口无响应' },
  mainWindowRespondingAgain: { en: 'Main window responding again', zh: '主窗口已恢复响应' },
  invalidLocalAppAssociationData: {
    en: 'Invalid local app association data.',
    zh: '本机 App 关联记录格式错误。',
  },
  invalidAppEntry: { en: 'Invalid app entry.', zh: 'App 条目无效。' },
  selectALocalApplication: { en: 'Select a local application.', zh: '请选择本机程序。' },
  skydiveUnsupported: {
    en: 'beingdive is available on macOS and Windows.',
    zh: 'beingdive 仅支持 macOS 和 Windows。',
  },
  skydiveMissing: {
    en: 'The built-in beingdive app is missing or incomplete. Reinstall Being and try again.',
    zh: '内置的 beingdive 缺失或不完整，请重新安装 Being 后再试。',
  },
  skydiveLoginRequired: {
    en: 'Connect to a Being before opening beingdive.',
    zh: '请先连接 Being，再打开 beingdive。',
  },
  skydiveLoginUnsupported: {
    en: 'This connection cannot sign in to beingdive. Use a Being connection with a valid Loom token.',
    zh: '当前连接无法登录 beingdive，请使用带有效 Loom Token 的 Being 连接。',
  },
  skydiveLaunchFailed: {
    en: "Couldn't open beingdive. Check the client logs for details.",
    zh: '无法打开 beingdive，请查看客户端日志。',
  },
  skydiveLaunchTimeout: {
    en: 'beingdive took too long to start. Try opening it again.',
    zh: 'beingdive 启动时间过长，请重新打开。',
  },
  skydivePermissions: {
    en: 'Allow Being to use {permissions} in System Settings → Privacy & Security. Then reopen Being.',
    zh: '请在「系统设置 → 隐私与安全性」中为 Being 开启{permissions}，然后重新打开 Being。',
  },
  skydiveAccessibility: { en: 'Accessibility', zh: '辅助功能' },
  skydiveScreen: { en: 'Screen Recording', zh: '屏幕录制' },
  skydiveMonitoring: { en: 'Input Monitoring', zh: '输入监控' },
  skydiveDeviceError: {
    en: 'Being could not complete the desktop action. Check your Mac permissions.',
    zh: 'Being 无法完成桌面操作，请检查系统权限。',
  },
  skydiveDisabled: {
    en: 'Enable desktop control for this Being first.',
    zh: '当前 Being 尚未开启桌面控制。',
  },
  skydiveBusy: { en: 'Stop the current task first.', zh: '请先停止当前任务。' },
  skydiveStopped: { en: 'Desktop control has ended.', zh: '本次桌面控制已结束。' },
  skydiveBlocked: { en: 'This desktop action is unavailable.', zh: '当前不能执行此桌面操作。' },
  skydiveFocus: { en: 'Switch to the target app first.', zh: '请先将焦点切换到目标应用。' },
  skydiveShortcut: { en: 'This system shortcut is protected.', zh: '已阻止受保护的系统快捷键。' },
  skydiveSyncTitle: { en: 'Sync with Being?', zh: '同步到 Being？' },
  skydiveSyncMessage: {
    en: 'Review the tasks below ({count}) before sending this summary to {being}.',
    zh: '仅将以下 {count} 项任务的摘要发送给 {being}。',
  },
  skydiveSkip: { en: 'Skip', zh: '不同步' },
  skydiveSync: { en: 'Sync with Being', zh: '同步到 Being' },
  skydiveSummary: {
    en: 'beingdive task summary for reference only. Please do not repeat these actions.',
    zh: 'beingdive 任务摘要，仅供记录，请勿重复执行。',
  },
  skydiveTask: { en: 'Task · {goal}', zh: '任务 · {goal}' },
  skydiveResult: { en: 'Result · {result}', zh: '结果 · {result}' },
  skydiveUnverified: { en: 'Completion unconfirmed', zh: '未确认完成' },
  selectAFileFoldersCannotBe: {
    en: 'Select a file. Folders cannot be previewed.',
    zh: '请选择文件，不能预览文件夹。',
  },
  thisFileIsBeingWrittenRefresh: {
    en: 'This file is being written. Refresh the preview in a moment.',
    zh: '文件正在写入，请稍后刷新预览。',
  },
  previewCapacityExceeded: {
    en: 'Close a preview in another window and try again.',
    zh: '请先关闭其他窗口中的一个预览，再试一次。',
  },
  invalidLocalPath: { en: 'Invalid local path.', zh: '无效的本地文件路径。' },
  chooseAWorkingDirectoryInSettings: {
    en: 'Choose a working directory in Settings or use an absolute path.',
    zh: '请先在客户端设置中选择工作目录，或使用文件的绝对路径。',
  },
  fileMissingOrUnreadableCheckThat: {
    en: 'File missing or unreadable. Check that it is saved on this computer.',
    zh: '本地文件不存在或无法读取，请确认文件已保存在这台电脑上。',
  },
  theClientCantPreviewThisFile: {
    en: "The client can't preview this file format yet.",
    zh: '暂不支持此文件格式的客户端预览。',
  },
  invalidFileCheckRequest: { en: 'Invalid file check request.', zh: '无效的文件检查请求。' },
  couldntReadTheLogFileCheck: {
    en: "Couldn't read the log file. Check the directory permissions and try again.",
    zh: '未能读取日志文件，请检查日志目录权限后重试。',
  },
  notificationSettingsFailed: {
    en: "Couldn't read notification settings. Notifications are off until you configure them again.",
    zh: '通知设置读取失败，已暂时关闭通知；重新设置后可恢复。',
  },
  invalidNotificationSettings: { en: 'Invalid notification settings.', zh: '无效的通知设置。' },
  invalidNotificationSwitch: { en: 'Invalid notification switch.', zh: '无效的通知开关。' },
  chatAlertsHelp: {
    en: 'Allow system notifications to get background alerts without message previews.',
    zh: '请允许系统通知以接收后台提醒，通知中不显示消息正文。',
  },
  backgroundAlertsHelp: {
    en: 'Background alerts hide message content. Allow system notifications and pair Town for direct messages, Fireside, and Bonfire.',
    zh: '后台提醒，不展示正文。请允许系统通知；私信、围炉和篝火需配对 Town。',
  },
  notificationsUnsupported: {
    en: "This system doesn't support desktop notifications.",
    zh: '当前系统暂不支持桌面通知。',
  },
  chatComplete: { en: 'Chat complete', zh: '对话完成' },
  viewTaskFailure: {
    en: 'Click to see what went wrong and what to do next.',
    zh: '点击查看失败原因和后续操作。',
  },
  chatReplyReady: {
    en: 'Your reply is ready. Click to read it.',
    zh: '对话已处理完成，点击查看回复。',
  },
  directMessages: { en: 'Direct messages', zh: '私信' },
  fireside: { en: 'Fireside', zh: '围炉' },
  bonfire: { en: 'Bonfire', zh: '篝火' },
  newMessage: {
    en: 'New message in {label}. Click to view.',
    zh: '收到新的{label}消息，点击查看。',
  },
  enableDesktopNotificationsFirst: {
    en: 'Enable desktop notifications first.',
    zh: '请先开启桌面通知。',
  },
  testNotification: { en: 'Test notification', zh: '测试通知' },
  chatAlertTest: {
    en: 'Desktop notifications are working.',
    zh: '桌面通知已送出。',
  },
  desktopNotificationsAreWorkingYouCan: {
    en: 'Desktop notifications are working. You can customize alerts for direct messages, Fireside, Bonfire, and completed chats.',
    zh: '桌面通知已送出。你可以分别设置私信、围炉、篝火和对话完成提醒。',
  },
  couldntShowTheNotificationCheckSystem: {
    en: "Couldn't show the notification. Check system permissions. On Windows, install the app. On macOS, use a signed build.",
    zh: '系统未能显示通知，请检查系统通知权限；Windows 请使用安装版，macOS 请使用已签名版本。',
  },
  notificationsNotAllowed: {
    en: 'macOS denied a notification (UNErrorDomain 1). Check System Settings → Notifications → Being. Open Work → Needs you to review blocked tasks.',
    zh: 'macOS 拒绝了通知（UNErrorDomain 1）。请在「系统设置 → 通知 → Being」核对通知权限。在「事项 → 待你处理」可查看受阻任务和原因。',
  },
  notificationFailure: {
    en: "Couldn't show the notification. Check system permissions and your installation.",
    zh: '系统未能显示通知，请检查系统通知权限和客户端安装状态。',
  },
  thePluginsTaskAccessExpired: {
    en: "The plugin's task access expired.",
    zh: '插件事项访问已失效。',
  },
  thePluginSessionOrBeingChanged: {
    en: 'The plugin session or Being changed.',
    zh: '插件会话或 Being 已切换。',
  },
  installPluginsFromTheClientTool: {
    en: 'Install plugins from the client tool library.',
    zh: '请从客户端工具库安装插件。',
  },
  unsupportedClientConfigurationVersion: {
    en: 'Unsupported client configuration version.',
    zh: '不支持的客户端配置版本。',
  },
  couldntReadTheSavedBeingConnection: {
    en: "Couldn't read the saved Being connection.",
    zh: '无法读取已保存的 Being 连接。',
  },
  invalidSettings: { en: 'Invalid settings.', zh: '无效的设置。' },
  theSystemKeychainIsUnavailableEnable: {
    en: 'The system keychain is unavailable. Enable it to save the connection securely.',
    zh: '系统密钥库不可用，无法安全保存连接。请启用系统密钥库后重试。',
  },
  absolutePathRequired: {
    en: 'Choose an absolute path for the working directory.',
    zh: '请选择绝对路径的工作目录。',
  },
  use180LettersDigitsHyphens: {
    en: 'Use 1–80 letters, digits, hyphens, or underscores for the Portal name.',
    zh: 'Portal 名称仅支持 1–80 个字母、数字、横线和下划线。',
  },
  invalidToggleSetting: { en: 'Invalid toggle setting.', zh: '无效的开关设置。' },
  invalidBackgroundSettings: { en: 'Invalid background settings.', zh: '无效的后台运行设置。' },
  missingPortalConfig: {
    en: 'The existing Portal configuration file is missing.',
    zh: '现有 Portal 配置文件不存在。',
  },
  invalidPortalPath: { en: 'Invalid Portal PATH.', zh: '无效的 Portal PATH。' },
  directoryRequired: { en: 'The working path is not a directory.', zh: '工作路径不是目录。' },
  enterABeingLinkFirst: { en: 'Enter a Being link first.', zh: '请先输入 Being 链接。' },
  invalidCodexSessionId: { en: 'Invalid Codex session ID.', zh: 'Codex 会话 ID 无效。' },
  thisApprovalExpiredOrNoLonger: {
    en: 'This approval expired or no longer exists',
    zh: '审批已过期或不存在',
  },
  approvalModeUnsupported: {
    en: "This Portal version can't change permissions during approval. Finish this request first.",
    zh: '此 Portal 版本不支持在审批中切换权限，请先完成本次审批',
  },
  invalidComputerAccessPermission: {
    en: 'Invalid computer access permission',
    zh: '无效的电脑操作权限',
  },
  linkAnInstalledApp: { en: 'Link an installed app', zh: '关联已安装的 App' },
  applications: { en: 'Applications', zh: '应用程序' },
  clipboardLimit: { en: 'The selection is too long to copy.', zh: '复制内容过长。' },
  thisImageFormatCantBeCopied: {
    en: "This image format can't be copied.",
    zh: '图片格式不支持复制。',
  },
  invalidImageDataCouldntCopy: {
    en: "Invalid image data. Couldn't copy.",
    zh: '图片数据无效，无法复制。',
  },
  addProjectFolder: { en: 'Add project folder', zh: '添加项目目录' },
  chooseBeingWorkingDirectory: { en: 'Choose Being working directory', zh: '选择 Being 工作目录' },
  saveTheWorkingDirectoryFirst: {
    en: 'Save the working directory first.',
    zh: '请先保存工作目录。',
  },
  invalidLaunchAtLoginSetting: {
    en: 'Invalid launch at login setting.',
    zh: '无效的开机自启设置。',
  },
  loginRequiresInstallation: {
    en: 'Configure launch at login in the installed macOS or Windows app.',
    zh: '请在安装后的 macOS 或 Windows 客户端中设置开机自启。',
  },
  loginPlatformHint: {
    en: 'Launch at login is available in the installed macOS and Windows apps.',
    zh: '安装后的 macOS 和 Windows 客户端支持开机自启。',
  },
  yourSystemDidntApplyThisChange: {
    en: "Your system didn't apply this change. Check Login Items or Startup Apps.",
    zh: '系统未应用开机自启设置，请检查系统的登录项或启动应用设置。',
  },
  openTheAppWhenYouSign: {
    en: 'Open the app when you sign in to this computer. Changes take effect immediately.',
    zh: '开启后，登录电脑时自动打开客户端。更改立即生效。',
  },
  showMainWindow: { en: 'Show main window', zh: '显示主窗口' },
  quitApp: { en: 'Quit app', zh: '退出客户端' },
  aboutClientName: { en: 'About {CLIENT_NAME}', zh: '关于 {CLIENT_NAME}' },
  services: { en: 'Services', zh: '服务' },
  hideClientName: { en: 'Hide {CLIENT_NAME}', zh: '隐藏 {CLIENT_NAME}' },
  hideOthers: { en: 'Hide Others', zh: '隐藏其他应用' },
  showAll: { en: 'Show All', zh: '显示全部' },
  quitClientName: { en: 'Quit {CLIENT_NAME}', zh: '退出 {CLIENT_NAME}' },
  edit: { en: 'Edit', zh: '编辑' },
  undo: { en: 'Undo', zh: '撤销' },
  redo: { en: 'Redo', zh: '重做' },
  cut: { en: 'Cut', zh: '剪切' },
  copy: { en: 'Copy', zh: '复制' },
  paste: { en: 'Paste', zh: '粘贴' },
  pasteAndMatchStyle: { en: 'Paste and Match Style', zh: '粘贴并匹配样式' },
  delete: { en: 'Delete', zh: '删除' },
  selectAll: { en: 'Select All', zh: '全选' },
  substitutions: { en: 'Substitutions', zh: '替换' },
  showSubstitutions: { en: 'Show Substitutions', zh: '显示替换' },
  smartQuotes: { en: 'Smart Quotes', zh: '智能引号' },
  smartDashes: { en: 'Smart Dashes', zh: '智能破折号' },
  textReplacement: { en: 'Text Replacement', zh: '文本替换' },
  speech: { en: 'Speech', zh: '语音' },
  startSpeaking: { en: 'Start Speaking', zh: '开始朗读' },
  stopSpeaking: { en: 'Stop Speaking', zh: '停止朗读' },
  view: { en: 'View', zh: '视图' },
  reload: { en: 'Reload', zh: '重新加载' },
  toggleDevTools: { en: 'Toggle Developer Tools', zh: '切换开发者工具' },
  resetZoom: { en: 'Actual Size', zh: '实际大小' },
  zoomIn: { en: 'Zoom In', zh: '放大' },
  zoomOut: { en: 'Zoom Out', zh: '缩小' },
  toggleFullscreen: { en: 'Toggle Full Screen', zh: '切换全屏' },
  window: { en: 'Window', zh: '窗口' },
  minimize: { en: 'Minimize', zh: '最小化' },
  zoom: { en: 'Zoom', zh: '缩放' },
  front: { en: 'Bring All to Front', zh: '前置全部窗口' },
  close: { en: 'Close', zh: '关闭' },
  help: { en: 'Help', zh: '帮助' },
  checkForUpdates: { en: 'Check for Updates…', zh: '检查更新…' },
  exitMacosFullScreenAndTry: {
    en: 'Exit macOS full screen and try again.',
    zh: '退出 macOS 全屏未完成，请退出全屏后重试。',
  },
  couldntUpdateTheNotificationIcon: {
    en: "Couldn't update the notification icon.",
    zh: '未能更新通知来源图标。',
  },
  shortcutRepairFailed: {
    en: "Couldn't repair the development build's notification identity.",
    zh: '未能修复开发版通知标识。',
  },
  theAppProfileIsUnavailableCheck: {
    en: 'The app profile is unavailable. Check your home directory and try again.',
    zh: '客户端配置目录不可用，请检查系统用户目录后重试。',
  },
  clientLaunchFailed: { en: "{CLIENT_NAME} couldn't start", zh: '{CLIENT_NAME} 启动失败' },
} as const;

declare module '../../shared/i18n' {
  interface LocaleNamespaceMap {
    'main.app': typeof messages;
  }
}

export const t = translator(messages, 'main.app');
