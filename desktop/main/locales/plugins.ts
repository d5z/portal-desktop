import { translator } from '../../shared/i18n';

export const messages = {
  workExample: { en: 'Work example', zh: '事项示例' },
  workExampleDescription: {
    en: 'Manage tasks, review deliverables and import conversations with the Grove SDK. When enabled, this plugin takes over the Work view.',
    zh: '用 Grove SDK 管理事项、验收交付并导入会话。启用时接管客户端事项入口。',
  },
  connectBeing: { en: 'Connect a Being first.', zh: '请先连接 Being。' },
  agentFileInvalid: {
    en: 'The plugin collaboration file is invalid or too large.',
    zh: '插件协作数据文件无效或过大。',
  },
  agentFileCorrupt: {
    en: 'Plugin collaboration data is corrupt. The original file was left untouched.',
    zh: '插件协作数据损坏，未覆盖原文件。',
  },
  invalidRequestId: { en: 'Invalid requestId format.', zh: 'requestId 格式无效。' },
  unknownMutation: { en: 'Unknown plugin collaboration operation.', zh: '未知插件协作操作。' },
  requestConflict: {
    en: 'This requestId was used for a different operation.',
    zh: 'requestId 已用于不同操作。',
  },
  recordLimit: {
    en: 'Plugin collaboration has reached the limit of 500 records.',
    zh: '插件协作记录已达到 500 条上限。',
  },
  createdRecord: { en: 'Created record', zh: '创建记录' },
  recordMissing: { en: 'Plugin record not found.', zh: '插件记录不存在。' },
  recordConflict: {
    en: 'This record has changed. Reload it and merge your changes.',
    zh: '记录已更新，请重新读取后合并修改。',
  },
  revisionConflict: {
    en: 'Plugin collaboration data has changed. Refresh and try again.',
    zh: '插件协作数据已更新，请刷新后重试。',
  },
  focusMissing: { en: 'The selected record no longer exists.', zh: '关注记录不存在。' },
  storageLimit: {
    en: 'Plugin collaboration data exceeds 4 MB. Changes were not saved.',
    zh: '插件协作数据超过 4 MB，未保存。',
  },
  chatRequest: { en: 'Plugin chat request', zh: '插件发起 Being 对话' },
  confirmChat: {
    en: '{plugin} wants to send a message to {being}',
    zh: '{plugin} 请求向 {being} 发送消息',
  },
  chatPreview: { en: 'Chat: {sceneLabel}\n\n{message}', zh: '对话：{sceneLabel}\n\n{message}' },
  cancel: { en: 'Cancel', zh: '取消' },
  send: { en: 'Send', zh: '发送' },
  beingDisconnected: {
    en: 'Connect to a Being to use its current model.',
    zh: '尚未连接 Being，无法使用其当前模型。',
  },
  modelReadFailed: {
    en: 'Could not read the Being’s current model (HTTP {status}). Plugin generation is unavailable with that model.',
    zh: '无法读取 Being 当前模型（HTTP {status}）；无法使用 Being 模型生成。',
  },
  modelMissing: { en: 'This Being has no model configured.', zh: 'Being 尚未配置当前模型。' },
  modelChatOnly: {
    en: 'The Being uses {model}. Its API only supports the main chat. Plugins cannot use it for independent generation.',
    zh: 'Being 当前模型为 {model}。现有接口仅支持主对话，尚不支持插件独立生成。',
  },
  modelCheckFailed: {
    en: 'Could not check the Being’s current model. Check the connection and reopen plugin settings.',
    zh: '暂时无法检查 Being 当前模型；请确认 Being 连接后重新打开插件设置。',
  },
  modelFallback: {
    en: '{being} Switched to the subagent model. {subagent}',
    zh: '{being} 已回退到 subagent。{subagent}',
  },
  invalidCommand: { en: 'Invalid plugin command', zh: '无效插件命令' },
  duplicateCommand: { en: 'Duplicate plugin command: {name}', zh: '插件命令重复：{name}' },
  commandTextRequired: { en: 'Plugin commands only accept text', zh: '插件命令仅支持文本输入' },
  unknownCommand: { en: 'Unknown plugin command', zh: '未知插件命令' },
  scriptLimit: {
    en: 'Too many plugin document scripts. Reload the plugin host.',
    zh: '插件文档脚本数量超过限制，请重新加载插件宿主。',
  },
  invalidInjection: { en: 'Unsupported injection type: {kind}', zh: '不支持的注入类型：{kind}' },
  selectPlugin: {
    en: 'Choose a third-party plugin directory or npm archive',
    zh: '选择第三方插件目录或 npm 压缩包',
  },
  installThirdParty: { en: 'Install third-party plugin', zh: '安装第三方插件' },
  update: { en: 'Update', zh: '更新' },
  installEnable: { en: 'Install and enable', zh: '安装并启用' },
  updateNotice: {
    en: 'Current version: {version}. If the host fails to start, the previous version will be restored.\n\n',
    zh: '当前版本：{version}。宿主启动失败会恢复旧版。\n\n',
  },
  installWarning: {
    en: '{updateNotice}{description}\n\nSource: {source}\n\nThird-party plugin host code can read and write local files, run programs, and access the network. Its interface can access the entire Town page, including Being chats. Only install plugins you trust.\n\nInstall scripts are disabled by default. If dependencies require a local build, you can allow scripts below. These scripts can also run programs on your computer.\n\nAfter confirmation, the client starts the plugin, checks required services, and reports any incompatibilities.',
    zh: '{updateNotice}{description}\n\n来源：{source}\n\n第三方插件的宿主代码可读写本机文件、运行程序和访问网络；界面代码可访问整个 Town 页面，包括 Being 对话。仅安装你信任的插件。默认不执行安装脚本。若依赖需要本机构建，可勾选下方选项；这些脚本同样拥有本机执行权限。确认后会启动插件并检查所需服务；不适配时会立即提示原因。',
  },
  allowScripts: {
    en: 'Allow this plugin and its dependencies to run install and build scripts',
    zh: '允许此插件及其依赖执行安装／构建脚本',
  },
  activationFailed: {
    en: '{id} was installed but could not start. The plugin is disabled.',
    zh: '{id} 已安装，但启用失败，插件已停用。',
  },
  removeThirdParty: { en: 'Uninstall third-party plugin', zh: '卸载第三方插件' },
  confirmUninstall: { en: 'Uninstall {id}?', zh: '卸载 {id}？' },
  retainData: {
    en: 'Plugin data and package copies will be kept. Reload the page to remove global scripts and styles.',
    zh: '插件数据和包副本会保留。重新加载页面后移除全局脚本和样式。',
  },
  uninstall: { en: 'Uninstall', zh: '卸载' },
  unknownNamespace: { en: 'Unknown configuration namespace: {ns}', zh: '未知配置命名空间：{ns}' },
  invalidConfigAction: { en: 'Invalid configuration action', zh: '无效配置操作' },
  invalidConfigPath: { en: 'Invalid configuration path', zh: '无效配置路径' },
  invalidConfigRoot: { en: 'The configuration root must be an object', zh: '配置根必须为对象' },
  rpcLimit: { en: 'RPC request too large', zh: 'RPC 请求过大' },
  invalidRpc: { en: 'Invalid RPC request', zh: '无效 RPC 请求' },
  invalidScene: { en: 'Invalid Town scene state', zh: '无效 Town 场景状态' },
  remoteMethodMissing: {
    en: 'Local Remote method unavailable: {key}.{method}',
    zh: '未提供本地 Remote 方法：{key}.{method}',
  },
  namespaceConflict: { en: 'Configuration namespace conflict: {ns}', zh: '配置命名空间冲突：{ns}' },
  installCorrupt: {
    en: 'The third-party plugin installation record is corrupt.',
    zh: '第三方插件安装记录损坏。',
  },
  invalidThirdPartyPath: { en: 'Invalid third-party plugin path.', zh: '第三方插件路径无效。' },
  enterPackage: {
    en: 'Enter an npm package name, Git URL, local directory, or archive path.',
    zh: '请输入 npm 包名、Git URL、本地目录或压缩包路径。',
  },
  onePackage: {
    en: 'Install one third-party plugin package at a time.',
    zh: '一次只能安装一个第三方插件包。',
  },
  missingServices: {
    en: 'Missing services: {services}.',
    zh: '新版与当前 Town 不适配，缺少服务：{services}。',
  },
  updateFailed: { en: 'The new version failed to start.', zh: '新版未能启动。' },
  checkHostLog: {
    en: 'Startup failed. Check the plugin host log.',
    zh: '新版未能启动，请查看插件宿主日志。',
  },
  rolledBack: {
    en: 'Update rolled back for {id}. {reason}',
    zh: '{id} 更新失败，已恢复旧版。{reason}',
  },
  startupFailed: { en: 'The plugin failed to start.', zh: '插件未能启动。' },
  invalidStartup: { en: 'Invalid plugin startup result.', zh: '无效的插件启动结果。' },
  invalidEnabled: { en: 'Invalid activation state.', zh: '无效的启停状态。' },
  pluginDisabled: {
    en: 'Could not enable {id}. The plugin is disabled.',
    zh: '{id} 启用失败，插件已停用。',
  },
  configLimit: {
    en: 'Plugin configuration must be a JSON object up to 64 KB.',
    zh: '插件配置必须为 64 KB 以内的 JSON 对象。',
  },
  unknownThirdParty: { en: 'Third-party plugin not found.', zh: '第三方插件不存在。' },
  responseTimeout: { en: 'Plugin response timed out', zh: '插件响应超时' },
  startupTimeout: { en: 'Third-party plugin startup timed out.', zh: '第三方插件启动超时。' },
  hostExited: {
    en: 'The plugin host exited. Disable the affected plugin and enable it again.',
    zh: '插件宿主已退出，请停用问题插件后重新启用。',
  },
  hostStartupExit: { en: 'The plugin host exited during startup.', zh: '插件宿主在启动期间退出。' },
  generationUnsupported: {
    en: 'The current model does not support plugin generation.',
    zh: '当前模型暂不支持插件生成。',
  },
  invalidImageReference: { en: 'Invalid image attachment reference', zh: '无效图片附件引用' },
  invalidImage: { en: 'Unsupported image type or size', zh: '图片类型或大小不受支持' },
  noModel: {
    en: 'No model available. Check the client’s subagent configuration.',
    zh: '当前没有可用模型，请检查客户端现有的 subagent 配置。',
  },
  credentialsMissing: {
    en: 'No plugin credentials configured for {ref}',
    zh: '未配置插件凭证：{ref}',
  },
  hostModel: { en: 'Current host model', zh: '当前宿主模型' },
  providerMissing: {
    en: 'No plugin API is configured for this model provider.',
    zh: '此模型供应商未配置插件 API。',
  },
  toolsUnsupported: {
    en: 'The Town DSH model adapter does not support tool calls.',
    zh: 'Town DSH 模型适配暂不支持工具调用。',
  },
  unsupportedBlock: {
    en: 'Unsupported message block in model adapter: {type}',
    zh: '模型适配不支持消息块：{type}',
  },
  apiUnauthorized: {
    en: 'Plugin model authentication failed (HTTP 401). Update the service’s API key in subagent settings.',
    zh: '插件模型鉴权失败（HTTP 401），请在 subagent 设置中填写或更新当前服务的 API Key。',
  },
  apiError: {
    en: 'The plugin model API returned HTTP {status}. Check the endpoint, key, and model.',
    zh: '插件模型 API 返回 HTTP {status}；请检查地址、密钥和模型。',
  },
  streamMissing: {
    en: 'The plugin model did not return a response stream',
    zh: '插件模型未返回响应流',
  },
  generationFailed: {
    en: 'The plugin model service reported a generation error. Check the model configuration.',
    zh: '插件模型服务返回生成错误，请检查模型配置。',
  },
  invalidVoice: { en: 'Invalid voice input', zh: '无效语音输入' },
  transcriptionUnavailable: {
    en: 'The current subagent and Being configuration does not offer voice transcription for plugins.',
    zh: '当前 subagent / Being 配置未提供插件语音转写能力。',
  },
  invalidNpmName: { en: 'Invalid npm plugin name.', zh: '无效的 npm 插件名称。' },
  relativeEntry: {
    en: 'The plugin entry must be a relative path within the package.',
    zh: '插件入口必须是包内相对路径。',
  },
  entryOutside: {
    en: 'The plugin entry is outside the package directory.',
    zh: '插件入口越过包目录。',
  },
  pluginDeclarationMissing: {
    en: 'This package has no third-party plugin declaration.',
    zh: '此包没有第三方插件声明。',
  },
  unsupportedPlatform: {
    en: 'This plugin does not support Town on {platform}.',
    zh: '插件与当前 Town 不适配：不支持此客户端平台：{platform}',
  },
  unsupportedDsh: {
    en: 'This plugin requires DSH {dsh}. Town supports DSH 0.2.1-rc.5.',
    zh: '插件与当前 Town 不适配：需要 DSH {dsh}；当前适配目标为 0.2.1-rc.5。',
  },
  invalidInject: {
    en: 'Client inject must be a list of module names.',
    zh: '客户端 inject 必须是模块名列表。',
  },
  invalidPatchList: {
    en: 'A DSH bundle patch must be a list of operations.',
    zh: 'DSH bundle patch 必须是操作列表。',
  },
  invalidPatch: {
    en: 'Invalid DSH patch. Use insert or override configuration by ID.',
    zh: '无效的 DSH patch；支持 insert 和按 id 覆盖配置。',
  },
  invalidBundleRef: {
    en: 'The bundle references a missing or mismatched configuration row: {message} {details}',
    zh: 'bundle 引用了不存在或不匹配的配置行：{message} {details}',
  },
  moduleLimit: {
    en: 'The plugin bundle exceeds 100 modules.',
    zh: '插件 bundle 超过 100 个模块。',
  },
  invalidBundleRow: { en: 'Invalid bundle row', zh: '无效的 bundle 行' },
  invalidGroup: { en: 'Group config must be a list of rows', zh: 'group config 必须是行列表' },
  packageMissing: { en: 'Plugin package not found: {name}', zh: '找不到插件包：{name}' },
  subagentMissing: { en: 'No subagent model configured.', zh: '尚未配置 subagent 模型。' },
  subagentReadError: {
    en: 'Could not read the subagent configuration. Check your local Portal configuration file.',
    zh: '无法读取 subagent 配置，请检查本机 Portal 配置文件。',
  },
  subagentDisabled: {
    en: 'The subagent is disabled. Plugins will not use its model.',
    zh: 'subagent 已停用；插件不会使用其模型。',
  },
  subagentProtocol: {
    en: 'The subagent uses {modelId}. Its {protocol} protocol is unavailable for plugin generation. Use an OpenAI Chat Completions compatible endpoint.',
    zh: 'subagent 当前模型为 {modelId}，其协议 {protocol} 尚未适配插件生成。当前支持 OpenAI Chat Completions 兼容协议。',
  },
  subagentEndpoint: { en: 'Invalid subagent model endpoint.', zh: 'subagent 模型接口地址无效。' },
  subagentGatewayUnauthorized: {
    en: 'The current connection does not authorize this Loom gateway. Plugins cannot use the saved configuration.',
    zh: '当前连接未授权此 Loom 网关，插件无法使用已保存的配置。',
  },
  subagentCredentials: {
    en: 'Invalid subagent model credential format.',
    zh: 'subagent 模型凭证格式无效。',
  },
  subagentKeyMissing: {
    en: 'No subagent API key configured. Plugins cannot reuse OAuth sign-in.',
    zh: 'subagent 未配置 API 密钥；插件暂不支持复用 OAuth 登录。',
  },
  subagentModel: {
    en: 'Using the subagent’s current model, {modelId}. Plugins will call its API for generation. Image support depends on the model. Tool calls and voice transcription are unavailable.',
    zh: '使用 subagent 当前模型 {modelId}。插件生成会调用该模型 API；图片能力取决于模型本身，工具调用和语音转写尚未适配。',
  },
  serverNotReady: { en: 'webServer is not listening yet', zh: 'webServer 尚未开始监听' },
  invalidRoute: { en: 'Invalid or reserved plugin route.', zh: '无效或保留的插件路由。' },
  routeConflict: { en: 'Route conflict: {path}', zh: '路由冲突：{path}' },
  authOrigin: {
    en: 'Authentication links must point to the current plugin host',
    zh: '认证链接必须指向当前插件宿主',
  },
  clientOpened: {
    en: 'The Town client is open. You can close this page.',
    zh: '已打开 Town 客户端，可关闭此页面。',
  },
  duplicateRow: { en: 'Duplicate Loader row ID: {id}', zh: '重复的 Loader 行 ID：{id}' },
  missingHostServices: {
    en: 'Configuration row {id} needs these host services: {services}',
    zh: '配置行 {id} 缺少宿主服务：{services}',
  },
  rowFailed: {
    en: 'Configuration row {id} failed to start. See host.log for details.',
    zh: '配置行 {id} 未能启动，详见 host.log。',
  },
  modelService: { en: 'The host provides the model service.', zh: '模型服务由宿主提供。' },
  speechUnsupported: {
    en: 'Speech recognition requires host transcription support. The current Being API does not provide it.',
    zh: '语音识别需要宿主提供转写能力；当前 Being 接口尚未适配。',
  },
  none: { en: 'None', zh: '无' },
  addedCapabilities: {
    en: '\nNew capabilities: {capabilities}\nUpdating keeps the current activation state and plugin settings.',
    zh: '\n新增能力：{capabilities}\n更新保留现有启停状态和插件配置。',
  },
  updateTitle: { en: 'Update client plugin', zh: '更新客户端插件' },
  installTitle: { en: 'Install client plugin', zh: '安装客户端插件' },
  confirmUpdate: {
    en: 'Update {name} from v{previousVersion} to v{version}?',
    zh: '将 {name} 从 v{previousVersion} 更新至 v{version}？',
  },
  confirmInstall: {
    en: 'Install and enable {name} v{version}?',
    zh: '安装并启用 {name} v{version}？',
  },
  sidebar: { en: 'Sidebar', zh: '侧栏' },
  resourceActions: { en: 'Resource actions', zh: '资源操作' },
  uiOnly: { en: 'Interface only', zh: '仅界面' },
  reviewDetails: {
    en: '{description}\n\nAuthor: {author}\nSource: {source}\nViews: {views}\nSlots: {slots}\nCapabilities: {capabilities}{update}\n\nThe plugin will run JavaScript in an isolated page.\nContent SHA-256: {sha256}\nThe digest verifies content integrity only. The author’s identity is unverified.',
    zh: '{description}\n\n作者：{author}\n来源：{source}\n页面：{views}\n插槽：{slots}\n能力：{capabilities}{update}\n\n插件将在隔离页面中运行 JavaScript。\n内容 SHA-256：{sha256}\n摘要用于内容校验，不代表作者身份已验证。',
  },
  officialUnavailable: {
    en: 'This official plugin is unavailable in this client.',
    zh: '当前客户端未提供此官方插件。',
  },
  alreadyCurrent: {
    en: 'The installed plugin is already at this version or newer.',
    zh: '所安装的插件已是当前版本或更新版本。',
  },
  mainWindowRequired: {
    en: 'Install plugins from the client’s main window.',
    zh: '请从客户端主窗口安装插件。',
  },
  bundledPlugin: { en: 'Bundled official plugin', zh: '客户端内置官方插件' },
  chooseManifest: {
    en: 'Choose a plugin directory containing desktop.plugin.json',
    zh: '选择包含 desktop.plugin.json 的插件目录',
  },
  localDirectory: { en: 'Local directory', zh: '本地目录' },
  selectGrovePlugin: {
    en: 'Choose a specific Grove Plugin entry. Older Apps tagged plugin are also supported.',
    zh: '请选择具体的 Grove Plugin 条目（兼容带 plugin 标签的旧 App）。',
  },
  missingRelease: {
    en: 'The entry has no plugin download or pinned GitHub release.',
    zh: '条目缺少插件下载包或固定的 GitHub Release。',
  },
  releaseMismatch: {
    en: 'The plugin name or version differs from the Grove entry.',
    zh: '插件名称或版本与 Grove 条目不一致。',
  },
  pluginMissing: { en: 'Plugin not found.', zh: '插件不存在。' },
  uninstallTitle: { en: 'Uninstall plugin', zh: '卸载插件' },
  uninstallName: { en: 'Uninstall {name}?', zh: '卸载 {name}？' },
  retainPrivateData: {
    en: 'Plugin views will be removed. Reinstall a plugin with the same ID to use its saved private data.',
    zh: '页面入口将移除。插件私有数据保留，重新安装同 ID 插件后可继续使用。',
  },
  invalidFile: {
    en: 'The plugin file is too large or is not a regular file.',
    zh: '插件文件超出大小限制或不是普通文件。',
  },
  fileTooLarge: { en: 'The plugin file exceeds the size limit.', zh: '插件文件超出大小限制。' },
  iconPath: {
    en: 'The plugin icon must be inside the plugin directory.',
    zh: '插件图标必须位于插件目录内。',
  },
  invalidIcon: {
    en: 'The plugin icon must be a regular image file up to 256 KB.',
    zh: '插件图标必须是不超过 256 KB 的普通图片文件。',
  },
  invalidIconSize: {
    en: 'The plugin icon is empty or exceeds 256 KB.',
    zh: '插件图标为空或超过 256 KB。',
  },
  emptyPage: { en: 'The plugin page is empty.', zh: '插件页面为空。' },
  corruptInstall: { en: 'The plugin installation record is corrupt.', zh: '插件安装记录已损坏。' },
  integrityFailure: {
    en: 'Plugin verification failed. Reinstall the plugin.',
    zh: '插件内容校验失败，请重新安装。',
  },
  officialIdMismatch: { en: 'The official plugin ID does not match.', zh: '官方插件 ID 不匹配。' },
  unreadableInstall: {
    en: '{name}: Could not read the installation record. Remove it and import the plugin again.',
    zh: '{name}：安装记录无法读取，请移除此记录后重新导入。',
  },
  unreadableOfficial: {
    en: 'Could not read official plugin {id}: {message}',
    zh: '官方插件 {id} 无法读取：{message}',
  },
  alreadyInstalled: {
    en: 'A plugin with this ID is installed. Uninstall it first. Plugin data will be kept.',
    zh: '同 ID 插件已安装。请先卸载；插件数据会保留。',
  },
  installChanged: {
    en: 'The installation has changed. Refresh and try again.',
    zh: '插件安装状态已变化，请刷新后重试。',
  },
  invalidState: { en: 'Invalid plugin state.', zh: '无效的插件状态。' },
  viewMissing: { en: 'Plugin view not found.', zh: '插件页面不存在。' },
  invalidLocation: { en: 'Invalid plugin display location.', zh: '无效的插件显示位置。' },
  invalidSidebar: { en: 'Invalid plugin sidebar entry.', zh: '无效的插件侧栏入口。' },
  disabledOrMissing: {
    en: 'The plugin is disabled or the view is missing.',
    zh: '插件未启用或页面不存在。',
  },
  commandMissing: { en: 'Plugin command not found.', zh: '插件命令不存在。' },
  slotMissing: { en: 'Plugin slot not found.', zh: '插件插槽不存在。' },
  viewLimit: { en: 'Too many plugin views are open.', zh: '打开的插件页面过多。' },
  beingChanged: { en: 'The active Being has changed.', zh: 'Being 已切换。' },
  agentUnavailable: {
    en: 'Plugin actions are disabled or lack permission.',
    zh: '插件行为未启用或没有相应权限。',
  },
  invalidOffset: { en: 'Invalid offset.', zh: 'offset 无效。' },
  sessionClosed: { en: 'The plugin session has closed.', zh: '插件会话已关闭。' },
  rateLimit: { en: 'Too many plugin requests.', zh: '插件请求过于频繁。' },
  permissionDenied: {
    en: 'This plugin lacks the requested capability. Check the permissions declared at installation.',
    zh: '插件未获准使用此能力，请检查安装时声明的权限。',
  },
  contextChanged: {
    en: 'The active Being, Town, or chat changed. Reopen the plugin.',
    zh: 'Being、Town 或对话已切换，请重新打开插件。',
  },
  notWorkView: { en: 'This view is not a Work entry.', zh: '此页面不是事项入口。' },
  invalidSubscription: { en: 'Invalid subscription ID.', zh: '无效的订阅 ID。' },
  subscriptionLimit: {
    en: 'Duplicate subscription or more than 32 subscriptions.',
    zh: '重复订阅或订阅数量超过 32。',
  },
  sessionChanged: {
    en: 'The plugin session or active Being has changed.',
    zh: '插件会话或 Being 已切换。',
  },
  contractMissing: { en: 'The plugin has no behavior contract.', zh: '插件没有声明行为契约。' },
  invalidPatchData: {
    en: 'Incremental updates must be JSON objects.',
    zh: '增量数据必须是 JSON 对象。',
  },
  cannotPatch: {
    en: 'Cannot apply an incremental update because the existing plugin data is not an object.',
    zh: '已有插件数据不是对象，无法增量保存。',
  },
  dataLimit: {
    en: 'Plugin data must be valid JSON up to 1 MB.',
    zh: '插件数据必须是 JSON，且不超过 1 MB。',
  },
  servicesUnavailable: {
    en: 'This client does not provide plugin services.',
    zh: '此客户端没有提供插件服务。',
  },
  topicUnavailable: { en: 'This plugin event topic is unavailable.', zh: '插件事件主题未开放。' },
  operationUnavailable: {
    en: 'The requested plugin operation is unavailable.',
    zh: '插件请求了尚未开放的操作。',
  },
  invalidText: { en: 'Plugin text is empty or too long.', zh: '插件文本为空或超出长度限制。' },
  beingHttpError: {
    en: 'Being request failed (HTTP {status}).',
    zh: 'Being 请求失败（HTTP {status}）。',
  },
  emptyResponse: { en: 'The Being returned an empty response.', zh: 'Being 返回内容为空。' },
  responseLimit: {
    en: 'The Being’s response exceeds the size limit.',
    zh: 'Being 返回内容超过限制。',
  },
  workspaceUnavailable: { en: 'Workspace service unavailable.', zh: '工作区服务不可用。' },
  invalidApiUrl: { en: 'Invalid API URL.', zh: 'API URL 无效。' },
  apiProtocol: { en: 'API requests require HTTP or HTTPS.', zh: 'API 请求仅支持 HTTP/HTTPS。' },
  networkUnavailable: { en: 'Plugin network service unavailable.', zh: '插件网络服务不可用。' },
  invalidBody: { en: 'The request body must be a string.', zh: '请求正文须为字符串。' },
  apiLimit: { en: 'The API response exceeds 8 MB.', zh: 'API 返回内容超过 8 MB。' },
  invalidLink: { en: 'Invalid external URL.', zh: '外链 URL 无效。' },
  linkProtocol: {
    en: 'External links must use HTTP or HTTPS without embedded credentials.',
    zh: '外链仅支持不含凭据的 HTTP/HTTPS URL。',
  },
  linkServiceUnavailable: { en: 'External link service unavailable.', zh: '外链服务不可用。' },
  invalidClientPage: { en: 'Invalid client page.', zh: '无效的客户端页面。' },
  chooseChat: { en: 'Connect a Being and select a chat first.', zh: '请先连接 Being 并选择对话。' },
  tasksUnavailable: { en: 'Task service unavailable.', zh: '任务服务不可用。' },
  taskBeingChanged: {
    en: 'The active Being for this task has changed.',
    zh: '任务所属 Being 已切换。',
  },
  historyLimit: { en: 'Request between 1 and 100 history entries.', zh: '历史条数须为 1–100。' },
  invalidHistory: { en: 'Invalid Being history format.', zh: 'Being 历史格式无效。' },
  operationDisabled: { en: 'This plugin operation is disabled.', zh: '插件操作未开放。' },
  chatBusy: {
    en: 'Another plugin chat request is awaiting confirmation or running.',
    zh: '已有插件对话请求正在确认或执行。',
  },
  sendCanceled: { en: 'Send canceled.', zh: '已取消发送。' },
  confirmationExpired: {
    en: 'Send confirmation expired. Submit a new request.',
    zh: '发送确认已过期，请重新发起。',
  },
  chatStreamInvalid: {
    en: 'Invalid Being chat stream (HTTP {status}). Check chat history. The message will not be resent automatically.',
    zh: 'Being 对话未返回有效流（HTTP {status}）；请检查对话记录，不自动重发。',
  },
  chatError: {
    en: 'The Being reported a run error. Check the main chat.',
    zh: 'Being 返回执行错误，请查看主对话。',
  },
  chatLimit: {
    en: 'Chat output exceeds 1 MB. Continue reading in the main chat.',
    zh: '对话输出超过 1 MB，请在主对话中继续查看。',
  },
  chatInterrupted: {
    en: 'The stream ended before completion was confirmed. Check the main chat. No automatic retry.',
    zh: '对话流中断，完成状态未确认；请检查主对话，不自动重发。',
  },
  windowClosed: { en: 'The window has closed.', zh: '窗口已关闭。' },
  wrongWindow: {
    en: 'This plugin session belongs to another window.',
    zh: '插件会话不属于此窗口。',
  },
  unknownWindowAction: { en: 'Unknown plugin window action.', zh: '未知的插件窗口操作。' },
  windowLimit: { en: 'Open up to 8 plugin windows at a time.', zh: '最多同时打开 8 个插件窗口。' },
  pluginWindowClosed: { en: 'The plugin window has closed.', zh: '插件窗口已关闭。' },
  mainUnavailable: { en: 'The main window is unavailable.', zh: '主窗口不可用。' },
  mainUnresponsive: {
    en: 'The main window did not respond. Try again.',
    zh: '主窗口未响应，请重试。',
  },
  invalidWorkQuery: { en: 'Invalid Work query.', zh: '无效的事项查询。' },
  invalidResourceId: { en: 'Invalid Work resource ID.', zh: '无效的事项资源标识。' },
  invalidDeliveryId: { en: 'Invalid delivery file ID.', zh: '无效的交付文件标识。' },
  invalidRunId: { en: 'Invalid run request ID.', zh: '运行请求 ID 无效。' },
  invalidWorkFields: {
    en: 'Invalid Work fields for this plugin action.',
    zh: '此插件操作的事项字段无效。',
  },
  selectClientChat: { en: 'Select a chat in the client first.', zh: '请先选择客户端对话。' },
  workspaceChanged: { en: 'The workspace identity has changed.', zh: '工作区身份已切换。' },
  invalidWorkspace: { en: 'Invalid workspace context.', zh: '无效的工作区上下文。' },
  invalidResource: { en: 'Invalid resource context.', zh: '无效的资源上下文。' },
  currentChat: { en: 'Current chat', zh: '当前对话' },
  privateView: { en: 'Private Town view', zh: 'Town 私有页面' },
  thirdPartyInstallQuestion: { en: '{action} {id} v{version}?', zh: '{action} {id} v{version}？' },
} as const;

export const t = translator(messages);
