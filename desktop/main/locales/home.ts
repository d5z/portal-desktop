import { translator } from '../../shared/i18n';

export const messages = {
  feishuAttachmentSaveFailed: {
    en: 'Could not save the attachment. Check your connection, file name and save location.',
    zh: '无法另存附件。请检查连接、文件名或保存位置。',
  },
  credentialsUnreadable: {
    en: 'Could not read Home sign-in details. Reconnect to Home.',
    zh: '无法读取 Home 登录信息，请重新连接。',
  },
  keyStoreUnavailable: {
    en: 'The system key store is unavailable. Home sign-in details cannot be saved securely.',
    zh: '系统密钥库不可用，无法安全保存 Home 登录。',
  },
  requestTimeout: {
    en: 'The Being Home request timed out. Try again.',
    zh: 'Being Home 请求超时，请重试。',
  },
  incompleteCredentials: {
    en: 'Home returned incomplete credentials or expiration details. Reconnect to Home.',
    zh: 'Home 返回的登录有效期或凭据不完整，请重新连接。',
  },
  requestCanceled: { en: 'Request canceled. Try again.', zh: '请求已取消，请重试。' },
  unlockKeyStore: {
    en: 'Unlock the system key store before connecting to Being Home.',
    zh: '请先解锁系统密钥库，再连接 Being Home。',
  },
  signInDenied: { en: 'Sign-in canceled or access denied.', zh: '登录已取消或未获授权。' },
  signInTimeout: { en: 'Sign-in timed out. Reconnect to Home.', zh: '登录等待超时，请重新连接。' },
  signInCanceled: { en: 'Sign-in canceled.', zh: '登录已取消。' },
  callbackPortBusy: {
    en: 'Sign-in port 47831 is in use. Close other sign-in windows and try again.',
    zh: '登录回调端口 47831 被占用，请关闭其他登录窗口后重试。',
  },
  registrationMismatch: {
    en: 'Home desktop client registration details do not match.',
    zh: 'Home 桌面客户端注册配置不匹配。',
  },
  invalidEndpoint: { en: 'Invalid Home sign-in endpoint.', zh: 'Home 登录入口无效。' },
  issuerMismatch: { en: 'The Home sign-in issuer does not match.', zh: 'Home 登录签发方不匹配。' },
  revocationFailed: {
    en: 'Signed out locally. Cloud credentials could not be revoked. Review access in your Home account.',
    zh: '已退出本机登录，但云端凭据撤销未完成。请在 Home 账号中检查授权。',
  },
  historyFieldLimit: {
    en: 'A local Kit history field is too long.',
    zh: '本机 Kit 历史字段过长。',
  },
  selectAccount: {
    en: 'Select an existing account or a new sign-in method.',
    zh: '请选择已有账号或新的认证方式。',
  },
  installationChanged: {
    en: 'Home sign-in or installation details changed. Prepare the installation again.',
    zh: 'Home 登录或安装信息已变化，请重新准备安装。',
  },
  emptyKit: { en: 'The downloaded Kit is empty.', zh: 'Kit 下载内容为空。' },
  kitTooLarge: { en: 'The Kit archive exceeds 64 MB.', zh: 'Kit 压缩包超过 64 MB。' },
  invalidAuthorizationUrl: { en: 'Invalid authorization URL.', zh: '授权地址无效。' },
  windowClosed: { en: 'The client window has closed.', zh: '客户端窗口已关闭。' },
  saveFile: { en: 'Save cloud file', zh: '保存云端文件' },
  listFailed: {
    en: 'Could not load files. Refresh and try again.',
    zh: '无法读取文件列表，请刷新重试。',
  },
  invalidList: {
    en: 'Invalid file list. Refresh and try again.',
    zh: '文件列表格式不正确，请刷新重试。',
  },
  downloadMismatch: {
    en: 'Download does not match the import checksum. Nothing was saved. The file may have changed. Refresh the card and download again.',
    zh: '下载内容与导入摘要不符，未保存。文件可能已更新，请刷新卡片后重新下载。',
  },
  fileUnavailable: { en: 'File contents unavailable.', zh: '文件内容不可用。' },
  transferBusy: {
    en: 'Wait for the current file transfer to finish.',
    zh: '请先完成当前文件传输。',
  },
  unsupportedAction: { en: 'Unsupported cloud computer action.', zh: '不支持的云电脑操作。' },
  invalidConnectorRequest: { en: 'Invalid Connector request.', zh: '无效的 Connector 请求。' },
  connectorFailed: {
    en: 'Connector request failed. Try again.',
    zh: 'Connector 请求失败，请重试。',
  },
  quickManagementUnavailable: {
    en: 'Quick management for Connector Kits is unavailable in this environment.',
    zh: '当前环境未开放 Connector Kit 快捷管理。',
  },
  fullInstallRequired: {
    en: 'This app requires the full installation process. Quick connection is unavailable.',
    zh: '此应用需要完整安装流程，暂不支持快捷连接。',
  },
  scopeChanged: {
    en: 'The account or app scope has changed. Recheck the details.',
    zh: '账号或应用范围已变化，请返回详情重新核对。',
  },
  installing: {
    en: 'Connection or installation in progress. Refresh the status in a moment.',
    zh: '连接或安装正在处理中，请稍后刷新状态。',
  },
  operationChanged: {
    en: 'The app state changed. No changes were submitted. Review the latest state and try again.',
    zh: '应用状态已变化，本次操作未提交，请核对最新状态后重试。',
  },
  operationPending: {
    en: 'An installation or update is pending. No changes were submitted. Try again later.',
    zh: '此应用有尚未完成的安装或变更任务，本次操作未提交，请稍后重试。',
  },
  reconnectApp: {
    en: 'This app is disconnected. Reconnect it before enabling it.',
    zh: '此应用已断开，请重新连接后再启用。',
  },
  bindingRequired: {
    en: 'Link the current Being under Computer before restoring tool access.',
    zh: '请先在电脑栏关联当前 Being，再恢复工具授权。',
  },
  grantChanged: {
    en: 'Tool access has changed. Refresh and try again.',
    zh: '工具授权已变化，请刷新后重试。',
  },
  accountMissing: {
    en: 'Third-party account not identified. Reconnect and authorize the account.',
    zh: '尚未识别第三方账号，请重新连接并完成账号授权。',
  },
  authUnavailable: {
    en: 'No sign-in method is available. Check the server configuration.',
    zh: '当前没有可用的账号认证方式，请检查服务端配置。',
  },
  invalidPath: {
    en: 'Invalid file path. Choose the file again in the workspace.',
    zh: '文件路径无效，请返回工作区重新选择。',
  },
  signInExpired: {
    en: 'Your session expired. Reconnect to Being Home.',
    zh: '登录已过期，请重新连接 Being Home。',
  },
  networkError: {
    en: 'Connection failed. Check your network and try again.',
    zh: '网络连接失败，请检查网络后重试。',
  },
  invalidParameters: {
    en: 'Invalid request parameters. Return to the details and try again.',
    zh: '请求参数无效，请返回详情重新操作。',
  },
  appMissing: {
    en: 'App or connection not found. Refresh and try again.',
    zh: '应用或连接不存在，请刷新后重试。',
  },
  missingScope: {
    en: 'Home needs more permissions. Sign out under Computer, sign in again, and grant all permissions.',
    zh: 'Home 登录缺少所需权限，请在「电脑」栏退出 Home 后重新登录，授权全部权限。',
  },
  permissionDenied: {
    en: 'This account lacks the required permissions. Reconnect and grant access.',
    zh: '当前账号没有所需权限，请重新连接并授权。',
  },
  conflict: {
    en: 'The current state conflicts with this action. Check the latest status and try again.',
    zh: '当前状态与此操作冲突，请核对最新状态后重试。',
  },
  rateLimit: { en: 'Too many requests. Try again later.', zh: '请求过于频繁，请稍后重试。' },
  storageFull: { en: 'Cloud storage is full.', zh: '云端存储空间已满。' },
  storagePending: {
    en: 'Preparing cloud storage. Refresh in a moment.',
    zh: '云端存储正在准备，请稍后刷新。',
  },
  serviceUnavailable: {
    en: 'Cloud computer service temporarily unavailable. Try again later.',
    zh: '云电脑服务暂不可用，请稍后重试。',
  },
  connectionFailed: {
    en: 'Could not connect. Check your network and try again.',
    zh: '连接失败，请检查网络后重试。',
  },
  invalidUrl: { en: 'Being Home returned an invalid URL.', zh: 'Being Home 返回了无效地址。' },
  connectionExpired: {
    en: 'The cloud computer connection has expired. Open it again.',
    zh: '云电脑连接已失效，请重新打开。',
  },
  verificationFailed: {
    en: 'Could not verify your Being Home sign-in. Reconnect to Home.',
    zh: '无法验证 Being Home 登录，请重新连接。',
  },
  connectionChanged: {
    en: 'The connection changed. Reopen Computer.',
    zh: '连接已切换，请重新打开电脑栏。',
  },
  signInForLibrary: {
    en: 'Sign in to Being Home, then refresh the library.',
    zh: '请先完成 Being Home 登录，再刷新资料库。',
  },
  connectUnderComputer: {
    en: 'Sign in to Being Home under Computer to download workspace files.',
    zh: '请在电脑栏登录 Being Home，以下载工作区文件。',
  },
  refreshLibrary: {
    en: 'The Home account changed. Refresh the library.',
    zh: 'Home 账号已切换，请刷新资料库。',
  },
  initializeHome: {
    en: 'Set up Being Home under Computer first.',
    zh: '请先在电脑栏初始化 Being Home。',
  },
  linkAccount: {
    en: 'Under Computer, connect and link the Home account for the current Being.',
    zh: '请在电脑栏连接并关联当前 Being 的 Home 账号。',
  },
  filesUnavailable: {
    en: 'Workspace file service isn’t enabled for this Home.',
    zh: '当前 Home 尚未启用工作区文件服务。',
  },
  statusFailed: { en: 'Could not read the cloud computer status.', zh: '无法读取云电脑状态。' },
  accessCheckFailed: {
    en: 'Could not verify your Home account. Check the connection and retry.',
    zh: '无法核对 Home 账号状态，请检查连接后重试。',
  },
  heartRetry: {
    en: 'Unable to update your Being connection. Retrying automatically.',
    zh: '暂时无法更新 Being 连接状态，稍后将自动重试。',
  },
  browserCheckFailed: {
    en: 'Could not update the cloud browser status. Try again later.',
    zh: '云浏览器状态更新失败，请稍后重试。',
  },
  operationCheckFailed: {
    en: 'Could not check the cloud computer operation. Refresh to check its progress.',
    zh: '暂时无法查询云电脑操作进度，请稍后刷新。',
  },
  accountChanged: { en: 'The Home account changed.', zh: 'Home 账号已切换。' },
  accountMismatch: {
    en: 'The cloud computer belongs to a different Home account. Sign in again.',
    zh: '云电脑与 Home 账号不匹配，请重新登录。',
  },
  operationFailed: {
    en: 'Computer action incomplete. Refresh and try again.',
    zh: '电脑操作未完成，请刷新后重试。',
  },
  cloudActionFailed: {
    en: 'Cloud computer action failed. Try again.',
    zh: '云电脑操作失败，请重试。',
  },
  signInFirst: { en: 'Sign in to Being Home first.', zh: '请先登录 Being Home。' },
  beingMismatch: {
    en: 'This link points to a different Being from the one linked to your Home account.',
    zh: '该 Being 链接与当前 Home 账号关联的 Being 不一致。',
  },
  connectFirst: { en: 'Connect to Being Home first.', zh: '请先连接 Being Home。' },
  confirmBinding: {
    en: 'Confirm the current Being and Home account before linking them.',
    zh: '请确认当前 Being 和 Home 账号后再关联。',
  },
  bindFirst: {
    en: 'Link the current Being first or switch to the matching Home account.',
    zh: '请先关联当前 Being，或切换到对应的 Home 账号。',
  },
  notReady: {
    en: 'The cloud computer or storage isn’t ready yet. Refresh in a moment.',
    zh: '云电脑或存储尚未就绪，请稍后刷新。',
  },
  waitForStartup: { en: 'Wait for the cloud computer to start.', zh: '请等待云电脑启动完成。' },
  statusChanged: {
    en: 'The computer status has changed. Refresh and reopen it.',
    zh: '电脑状态已变化，请刷新后重新打开。',
  },
  waitForAction: {
    en: 'Wait for the current computer action to finish.',
    zh: '请等待当前电脑操作完成。',
  },
  busy: {
    en: 'Computer action in progress. Refresh in a moment.',
    zh: '电脑正在处理操作，请稍后刷新。',
  },
  invalidAction: { en: 'Invalid action.', zh: '无效操作。' },
  resized: { en: 'The display size changed. Try again.', zh: '画面尺寸已变化，请重新操作。' },
  invalidMouseAction: { en: 'Invalid mouse action.', zh: '无效鼠标操作。' },
  unsupportedBrowserAction: { en: 'Unsupported browser action.', zh: '不支持的浏览器操作。' },
  invalidComputerId: { en: 'Invalid computer ID.', zh: '无效电脑标识。' },
  invalidTicketUrl: { en: 'Invalid ticket URL.', zh: '无效票据地址。' },
  connectionCanceled: { en: 'Connection canceled.', zh: '连接已取消。' },
  viewerExpired: { en: 'The viewing session has expired.', zh: '查看会话已过期。' },
  unreachable: { en: 'Could not connect to the cloud computer.', zh: '无法连接云电脑。' },
  stateChanged: { en: 'The computer state changed.', zh: '电脑状态已变化。' },
  viewerFailed: { en: 'Could not start a viewing session.', zh: '无法建立查看会话。' },
  viewerClosed: { en: 'The viewing session has ended.', zh: '查看会话已关闭。' },
  reopenViewer: {
    en: 'The viewing session expired. Open it again.',
    zh: '查看会话已过期，请重新打开。',
  },
  controlChanged: {
    en: 'Control changed. Check the display and take control again.',
    zh: '控制状态已变化，请确认画面后重新接管。',
  },
  disconnected: {
    en: 'Connection interrupted. Check the display and try again.',
    zh: '连接暂时中断，请查看画面后重试。',
  },
  browserStateUnavailable: { en: 'Could not read the browser state.', zh: '无法读取浏览器状态。' },
  expandFirst: { en: 'Expand the display first.', zh: '请先展开放大画面。' },
  retakeControl: { en: 'Take control of the browser again.', zh: '请重新接管浏览器。' },
  controlCanceled: { en: 'Control action canceled.', zh: '控制操作已取消。' },
  controlFirst: { en: 'Take control of the browser first.', zh: '请先接管浏览器。' },
  inputTooFast: {
    en: 'Input was too fast. Check the display and take control again.',
    zh: '输入过快，请确认画面后重新接管。',
  },
  inputCanceled: { en: 'Input canceled.', zh: '输入已取消。' },
  streamRequired: {
    en: 'This instance requires a live display stream.',
    zh: '当前实例应使用实时画面流。',
  },
  invalidFrame: { en: 'Invalid compatibility frame.', zh: '无效兼容画面。' },
  frameLimit: { en: 'Display frame too large.', zh: '画面过大。' },
  streamUnavailable: { en: 'Live display temporarily unavailable.', zh: '实时画面暂不可用。' },
  openClient: { en: 'Open the client window first.', zh: '请先打开客户端窗口。' },
  invalidComputerUrl: { en: 'Invalid cloud computer URL.', zh: '无效的云电脑地址。' },
  unsupportedDisplayAction: { en: 'Unsupported display action.', zh: '不支持的画面操作。' },
  controlFailed: {
    en: 'Could not connect or take control. Check the display and try again.',
    zh: '连接或控制操作未完成，请确认画面后重试。',
  },
  invalidLayout: { en: 'Invalid cloud computer layout.', zh: '无效的云电脑布局。' },
  invalidDisplayMode: { en: 'Invalid cloud computer display mode.', zh: '无效的云电脑显示方式。' },
  cacheUnavailable: {
    en: 'No cached page is available for this session, or the reading position expired.',
    zh: '当前会话没有可读取的已缓存网页，或续读位置已失效。',
  },
  positionExpired: { en: 'The reading position expired.', zh: '网页续读位置已失效。' },
  webSignIn: {
    en: 'Web search and reading require Being Home. In Being Info on the right, open Computer, select Connect to Being Home, sign in, and try again.',
    zh: '网页搜索和读取需要登录 Being Home。请在右侧「Being 信息」中打开「电脑」，点击「连接 Being Home」，登录后重试。',
  },
  webDisconnected: {
    en: 'Being Home web tools disconnected.',
    zh: 'Being Home 网页工具通道已断开。',
  },
  webBusy: {
    en: 'Being Home web tools are processing another request.',
    zh: 'Being Home 网页工具正在处理其他请求。',
  },
  webCanceled: {
    en: 'Being Home web tool request canceled.',
    zh: 'Being Home 网页工具请求已取消。',
  },
  webInterrupted: {
    en: 'Being Home web tools disconnected before the result was confirmed.',
    zh: 'Being Home 网页工具通道已断开，结果未确认。',
  },
  bindingMismatch: {
    en: 'This Being is linked to a different Home account.',
    zh: '当前 Being 与 Home 账号绑定不匹配。',
  },
  webUnsupported: {
    en: 'Being Home web tools are unavailable on this platform.',
    zh: '当前平台不支持 Being Home 网页工具。',
  },
  registrationExpired: {
    en: 'Being Home web tool registration expired.',
    zh: 'Being Home 网页工具登记已失效。',
  },
  loomDenied: {
    en: 'Home DEV rejected the Loom ticket exchange. Check the Being connection and Home DEV binding.',
    zh: 'Home DEV 拒绝了 Loom 换票，请核对当前 Being 连接和 Home DEV 绑定。',
  },
  invalidWebCredentials: {
    en: 'Being Home returned invalid web tool credentials.',
    zh: 'Being Home 返回了无效的网页工具凭证。',
  },
  invalidWebRequest: {
    en: 'Invalid Being Home web tool request.',
    zh: '无效的 Being Home 网页工具请求。',
  },
  invalidWebSession: { en: 'Invalid web reading session.', zh: '无效的网页资料会话。' },
  invalidWebCatalog: {
    en: 'Invalid Being Home web tool catalog.',
    zh: 'Being Home 网页工具目录无效。',
  },
  webSessionExpired: {
    en: 'The Being Home web tool session expired. Start a new task.',
    zh: 'Being Home 网页工具会话已失效，请启动新任务。',
  },
  invalidPosition: { en: 'Invalid page reading position.', zh: '无效的网页续读位置。' },
  toolUnavailable: {
    en: 'Being Home has not enabled this tool for the current task.',
    zh: 'Being Home 当前未向此任务开放该工具。',
  },
  invalidWebResponse: {
    en: 'Invalid Being Home web tool response.',
    zh: 'Being Home 网页工具响应无效。',
  },
  webError: { en: '{message} (HTTP {status} · {code})', zh: '{message}（HTTP {status} · {code}）' },
} as const;

declare module '../../shared/i18n' {
  interface LocaleNamespaceMap {
    'main.home': typeof messages;
  }
}

export const t = translator(messages, 'main.home');
