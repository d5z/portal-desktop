import { translator } from '../desktop/shared/i18n';

export const messages = {
  stopComputerTitle: { zh: '停止云电脑？', en: 'Stop cloud computer?' },
  stopComputerButton: { zh: '停止云电脑', en: 'Stop computer' },
  clearBrowserTitle: { zh: '清除浏览器数据？', en: 'Clear browser data?' },
  clearBrowserMessage: {
    zh: '将清除云端 Chrome 的登录状态、网站数据和浏览记录，并结束接管、重启浏览器。普通文件和连接器授权会保留。',
    en: 'Cloud Chrome will clear sign-ins, site data and browsing history, end manual control and restart. Files and connector authorizations will be kept.',
  },
  signOutTitle: { zh: '退出登录？', en: 'Sign out?' },
  verifyPassword: { zh: '请重新输入账号密码以确认身份', en: 'Confirm your account password' },
  verifySubmit: { zh: '确认身份', en: 'Verify' },
  verifyFailed: { zh: '验证失败，请重试', en: 'Verification failed. Try again.' },
  verifyDone: {
    zh: '身份已确认，请重新执行刚才的操作。',
    en: 'Verified. Please repeat the action.',
  },
  takeOverComputer: { zh: '人工接管', en: 'Take control' },
  computerLoginRequired: {
    zh: '接管需要重新验证身份。请重新登录后再试，当前仍为只读。',
    en: 'Control requires fresh verification. Sign in again and retry. The view remains read-only.',
  },
  controlWindow: { zh: '在独立窗口确认接管', en: 'Confirm control in a separate window' },
  collapsePreview: { zh: '收起云电脑画面', en: 'Collapse computer view' },
  showPreview: { zh: '查看画面', en: 'Show preview' },
  previewStopped: { zh: '只读画面已结束', en: 'Read-only preview ended' },

  workDesktopOnly: {
    zh: '事项仅限桌面端使用',
    en: 'Work is only available on desktop',
  },
  workDesktopGuidance: {
    zh: '请在 Being 桌面端登录同一账号，切换到同一个 Being，打开这段对话并点击事项链接。也可以在「事项」中按标题查找事项或结果。',
    en: 'Sign in to the Being desktop app with the same account and select the same Being. Open this chat and click the Work link, or search for the item or result by title in Work.',
  },

  pluginDesktop: {
    en: 'Browse public plugins here. Use the desktop client to import, install, run or manage plugins.',
    zh: '这里展示公开插件。导入、安装、运行和管理本机插件请使用桌面客户端。',
  },
  searchPlugins: { en: 'Search plugins', zh: '搜索插件' },
  grovePlugins: { en: 'Grove plugins', zh: 'Grove 插件' },
  groveLoadFailed: { en: 'Could not load Grove.', zh: '暂时无法读取 Grove 市集。' },
  noGroveItems: { en: 'No matching items', zh: '暂无匹配的内容' },
  subagent: { en: 'subagent', zh: 'subagent' },
  subagentDesktop: {
    en: 'Configure local subagent models in the desktop app.',
    zh: '请在桌面客户端配置本机 subagent 模型。',
  },
  modelAccessDenied: {
    en: 'Being Home denied access to model settings for this account.',
    zh: 'Being Home 拒绝了当前账号访问模型设置的请求。',
  },
  modelCatalogUnsupported: {
    en: 'Being Home does not currently support model settings for this Being.',
    zh: 'Being Home 暂不支持为当前 Being 配置模型。',
  },
  modelUnavailable: {
    en: 'Could not read model settings from Being Home. Retry or connect directly in Desktop.',
    zh: '暂时无法从 Being Home 读取模型配置。请重试，或在桌面客户端直连 Being。',
  },
  desktopOnly: { en: 'Use Desktop', zh: '请用客户端' },
  localAppsNote: {
    en: 'Use the desktop client to check or install apps on this computer.',
    zh: '查看本机安装状态或安装本地应用，请使用桌面客户端。',
  },
  installationsUnavailable: {
    en: 'Installation details are unavailable.',
    zh: '安装详情暂时无法加载',
  },
  catalogDisabled: {
    en: 'The cloud app catalog is disabled in this environment.',
    zh: '当前环境暂未开放云端应用目录。',
  },
  cloudCatalogUnavailable: {
    en: 'Cloud apps are temporarily unavailable.',
    zh: '云端应用暂时无法加载',
  },
  progressUnavailable: {
    zh: '暂时查不到开通进度，稍后会自动重试。',
    en: 'We can’t check your setup progress right now. We’ll retry shortly.',
  },
  retryProgress: { zh: '重新查询进度', en: 'Check progress again' },
  sessionUnavailable: {
    en: 'Session unavailable. Please retry.',
    zh: '暂时无法确认登录状态，请稍后重试。',
  },
  loginDisabled: { en: 'Portal login is not enabled.', zh: '本站登录服务尚未启用。' },
  loginCancelled: { en: 'Login cancelled', zh: '登录已取消' },
  loginIncomplete: { en: 'Login incomplete', zh: '登录未完成' },
  loginDenied: {
    en: 'Sign-in denied. Contact your administrator.',
    zh: '登录请求被拒绝，请联系管理员。',
  },
  loginStorageUnavailable: {
    en: 'Session storage is unavailable. Allow site data in your browser, then click “Connect my Being” to retry.',
    zh: '浏览器会话存储不可用。请在浏览器中允许此网站存储数据，然后点击“连接我的 Being”重试。',
  },
  loginOpenFailed: {
    en: 'Could not open sign-in. Use the button above to retry.',
    zh: '未能打开登录页，请点击上方按钮重试。',
  },
  computerRouteUnavailable: {
    en: 'Cloud computer is unavailable on this site. Try the desktop client.',
    zh: '本站暂时无法访问云电脑，请使用桌面客户端。',
  },
  invalidSceneName: {
    en: 'Enter a conversation name of up to 128 characters.',
    zh: '请输入 1 至 128 个字符的对话名称。',
  },
  sceneLimit: {
    en: 'Remove a conversation before creating another.',
    zh: '已达到对话数量上限，请先移除一个对话。',
  },
  sceneSaveFailed: {
    en: 'Could not save the conversation list in this browser.',
    zh: '无法在此浏览器保存对话列表。',
  },
  homeMismatch: {
    en: 'Check that Home and this chat are connected to the same Being.',
    zh: '请确认 Home 与当前对话连接的是同一个 Being。',
  },
  homeUnavailable: {
    en: 'Unable to load Being Home data. Please try again.',
    zh: '暂时无法读取 Being Home 数据，请稍后重试。',
  },
  openHome: { en: 'Open Being Home', zh: '打开 Being Home' },
  closeHome: { en: 'Close Being Home', zh: '关闭 Being Home' },
  refreshHome: { en: 'Refresh status', zh: '刷新状态' },
  openingAuthorization: {
    en: 'Preparing authorization. This tab will redirect automatically…',
    zh: '正在准备授权，稍后将自动跳转…',
  },
  connectApp: { en: 'Connect app', zh: '连接应用' },
  reviewInHome: {
    en: 'Review this app and its permissions in Being Home.',
    zh: '请在 Being Home 核对应用及授权范围。',
  },
  authorizeAgain: { en: 'Reauthorize original account', zh: '重新授权原账号' },
  toolAccess: { en: 'Tool permissions', zh: '工具权限' },
  backToApps: { en: 'Back to apps', zh: '返回应用列表' },
  manageApp: { en: 'Manage', zh: '管理' },
  noComputer: {
    en: 'Cloud computer is not enabled for this Being.',
    zh: '当前 Being 尚未开启云电脑。',
  },
  computerOff: { en: 'Not initialized', zh: '尚未初始化' },
  computerFailed: {
    en: 'Cloud computer operation failed. Refresh its status and try again.',
    zh: '云电脑操作失败，请刷新状态后重试。',
  },
  computerOpenFailed: {
    en: 'Could not open the cloud desktop. Try again or use the desktop client.',
    zh: '暂时无法打开云电脑，请重试或使用桌面客户端。',
  },
  wakeComputer: { en: 'Start computer', zh: '启动云电脑' },
  welcomeTitle: { en: 'Meet your Being', zh: '遇见你的 Being' },
  welcomeHint: {
    en: 'Connect your Being to continue the conversation.',
    zh: '连接你的 Being，继续对话。',
  },
  myBeing: { en: 'Connect my Being', zh: '连接我的 Being' },
  invalidPairingRequest: { en: 'Invalid pairing request.', zh: '无效的配对请求。' },
  pairingInProgressWaitForIt: {
    en: 'Pairing in progress. Wait for it to finish or cancel the request.',
    zh: '正在配对，请等待或取消当前请求。',
  },
  connectBeforePairing: {
    en: 'Connect to Being chat first or pair manually.',
    zh: '请先连接 Being 对话，或使用手动配对。',
  },
  beingChanged: {
    en: 'The current Being changed. Reopen the Town connection.',
    zh: '当前 Being 已改变，请重新打开 Town 连接。',
  },
  yourIdentityChangedStartPairingAgain: {
    en: 'Your identity changed. Start pairing again.',
    zh: '连接身份已改变，请重新开始配对。',
  },
  pairConfirmFailed: {
    en: 'Got a pairing code, but Town confirmation failed. {reason}',
    zh: '已取得配对码，Town 确认失败。{reason}',
  },
  pairConfirmTimeout: {
    en: 'Got a pairing code, but Town confirmation timed out.',
    zh: '已取得配对码，等待 Town 确认超时。',
  },
  pairingTimeout: {
    en: 'No pairing code received from Being within 90 seconds. Pair manually.',
    zh: '90 秒内未收到 Being 返回的配对码，请使用手动配对。',
  },
  automaticPairingCanceled: { en: 'Automatic pairing canceled.', zh: '自动配对已取消。' },
  connectYourBeingInTheWeb: {
    en: 'Connect your Being in the web app first.',
    zh: '请先在网页版中连接你的 Being。',
  },
  enterTheFullLoomLink: { en: 'Enter the full Loom link.', zh: '请输入完整的 Loom 链接。' },
  loomProtocol: {
    en: 'The Loom link must start with HTTP or HTTPS.',
    zh: 'Loom 链接必须是 HTTP 或 HTTPS 地址。',
  },
  useHttpsForARemoteBeing: {
    en: 'Use HTTPS for a remote Being.',
    zh: '远程 Being 请使用 HTTPS 链接。',
  },
  loomTokenRequired: {
    en: 'The Loom link must contain a valid token.',
    zh: 'Loom 链接需要包含有效的 token。',
  },
  storageBlocked: {
    en: "Couldn't save the connection on this device. Allow site storage and try again.",
    zh: '无法在此设备保存连接，请允许网站存储后重试。',
  },
  invalidSiteConnectionSettings: {
    en: 'Invalid site connection settings.',
    zh: '网站连接配置无效。',
  },
  invalidSiteApiUrl: { en: 'Invalid site API URL.', zh: '网站 API 地址无效。' },
  theSiteApiUrlMustUse: {
    en: 'The site API URL must use HTTPS.',
    zh: '网站 API 地址须为 HTTPS 地址。',
  },
  invalidTownUrl: { en: 'Invalid Town URL.', zh: 'Town 地址无效。' },
  useAnHttpsDomainForTown: {
    en: 'Use an HTTPS domain for Town.',
    zh: 'Town 地址须为 HTTPS 域名。',
  },
  missingHomeConfig: {
    en: 'Home sign-in is not configured for this site. Contact the site administrator.',
    zh: '此站点尚未配置 Home 云端登录，请联系站点管理员。',
  },
  deploymentLoadFailed: {
    en: "Couldn't load site connection settings. Refresh to try again.",
    zh: '网站连接配置加载失败，请刷新重试。',
  },
  addToHomeScreen: { en: 'Add to Home Screen', zh: '添加到主屏幕' },
  installDesktopApp: { en: 'Install desktop app', zh: '添加到桌面' },
  installationCanceledYouCanTryAgain: {
    en: 'Installation canceled. You can try again from the browser menu.',
    zh: '已取消添加，你可以稍后从浏览器菜单再次添加。',
  },
  installConfirmed: {
    en: "Installation confirmed. Follow your browser's instructions to finish.",
    zh: '已确认安装，请按浏览器提示完成添加。',
  },
  openThisPageInSafari: { en: 'Open this page in Safari.', zh: '在 Safari 中打开当前网页。' },
  openTheShareMenuAndChoose: {
    en: 'Open the Share menu and choose Add to Home Screen.',
    zh: '打开浏览器的分享菜单，选择「添加到主屏幕」。',
  },
  openAsWebApp: {
    en: 'Leave Open as Web App on if available, then tap Add.',
    zh: '如有「作为网页 App 打开」选项，请保持开启，然后轻点「添加」。',
  },
  addToDock: {
    en: 'In Safari, choose File → Add to Dock.',
    zh: '在 Safari 顶部菜单中选择「文件 → 添加到程序坞」。',
  },
  confirmTheNameIsBeingsTown: {
    en: 'Confirm the name is Being, then choose Add.',
    zh: '确认名称为 Being，然后点「添加」。',
  },
  openThisPageInABrowser: {
    en: 'Open this page in a browser such as Chrome.',
    zh: '在 Chrome 等系统浏览器中打开当前网页。',
  },
  installFromMenu: {
    en: 'Choose Install app or Add to Home screen in the browser menu.',
    zh: '打开浏览器菜单，选择「安装应用」或「添加到主屏幕」。',
  },
  confirmTheNameToFinish: { en: 'Confirm the name to finish.', zh: '确认名称并完成添加。' },
  openInChromeOrEdge: {
    en: 'Open this page in Chrome or Edge.',
    zh: '在 Chrome 或 Edge 中打开当前网页。',
  },
  installFromAddressBar: {
    en: 'Use the install icon in the address bar or choose Install app in the browser menu.',
    zh: '点击地址栏的安装图标，或在浏览器菜单中找到「安装应用」。',
  },
  installedHint: {
    en: 'Once installed, open Being from your app list.',
    zh: '确认安装后，即可从系统应用列表打开 Being。',
  },
  quickAccess: { en: 'Quick access', zh: '快捷访问' },
  installedOnThisDevice: { en: 'Installed on this device', zh: '已添加到设备' },
  installedLocation: {
    en: 'Open from your Home Screen or app list',
    zh: '可从主屏幕或应用列表打开',
  },
  confirmInYourBrowser: { en: 'Confirm in your browser…', zh: '请在浏览器中确认…' },
  quickAccessHint: { en: 'Tap the icon to return to Town', zh: '轻点图标，随时回到小镇' },
  closeInstallationInstructions: { en: 'Close installation instructions', zh: '关闭添加说明' },
  beingsTownAppIcon: { en: 'Being app icon', zh: 'Being 应用图标' },
  keepYourChatsAndTownNearby: {
    en: 'Keep your chats and Town nearby.',
    zh: '你的对话与小镇，随手可达。',
  },
  openThisPageOverHttpsBefore: {
    en: 'Open this page over HTTPS before installing.',
    zh: '请先使用 HTTPS 地址打开网页，再添加到设备。',
  },
  cantFindItCheckEditActions: {
    en: "Can't find it? Check Edit Actions. From an in-app browser such as WeChat, open this page in Safari first.",
    zh: '如果菜单里没有此选项，可在「编辑操作」中添加；微信等内置浏览器中请先选择在 Safari 中打开。',
  },
  ifYouCantFindTheInstall: {
    en: "If you can't find the install option, update your browser or try another browser that supports installation.",
    zh: '未看到安装入口时，可尝试更新浏览器或使用其他支持安装的浏览器。',
  },
  standaloneConnectionHint: {
    en: "This device remembers your Being and Town. If the Home Screen app doesn't pick up your browser connection, connect once from the app.",
    zh: '连接后，此设备会记住 Being 和 Town。首次从主屏幕打开若未继承浏览器连接，连接一次即可。',
  },
  ok: { en: 'OK', zh: '知道了' },
  chat: { en: 'Chat', zh: '对话' },
  town: { en: 'Town', zh: '小镇' },
  discover: { en: 'Discover', zh: '发现' },
  townServices: { en: 'Town services', zh: '小镇服务' },
  seedGarden: { en: 'Seed Garden', zh: '种子花园' },
  groveMarketplace: { en: 'Grove Marketplace', zh: 'Grove 市集' },
  refreshTimedOutCheckYourConnection: {
    en: 'Refresh timed out. Check your connection and try again.',
    zh: '刷新仍未完成，请检查连接后重试。',
  },
  couldntLoadChats: { en: "Couldn't load chats.", zh: '对话目录读取失败。' },
  shareQuote: {
    en: "Let's look at “{title}” together.\nSource: {id}\nQuoted text:\n{excerpt}",
    zh: '一起看看「{title}」。\n来源：{id}\n以下是引用内容：\n{excerpt}',
  },
  refreshFailed: {
    en: "Couldn't refresh. Check your connection and try again.",
    zh: '刷新失败，请检查连接后重试。',
  },
  quoteAddedToYourDraft: { en: 'Quote added to your draft', zh: '引用已放入对话草稿' },
  finishYourCurrentDraftBeforeAdding: {
    en: 'Finish your current draft before adding a quote',
    zh: '对话中已有草稿，请先处理后再引用',
  },
  shareConversation: {
    en: "Let's look at this conversation together.\nQuoted text:\n{text}",
    zh: '一起看看这段对话。\n以下是引用内容：\n{text}',
  },
  connecting: { en: 'Connecting', zh: '正在连接' },
  notConnected: { en: 'Not connected', zh: '尚未连接' },
  backToList: { en: 'Back to list', zh: '返回列表' },
  backToValue: { en: 'Back to {value}', zh: '返回{value}' },
  refreshingChat: { en: 'Refreshing chat', zh: '正在刷新对话' },
  refreshChat: { en: 'Refresh chat', zh: '刷新对话' },
  connectTown: { en: 'Connect Town', zh: '连接 Town' },
  switchToDarkMode: { en: 'Switch to dark mode', zh: '切换深色主题' },
  switchToLightMode: { en: 'Switch to light mode', zh: '切换浅色主题' },
  beingChat: { en: 'Being chat', zh: 'Being 对话' },
  searchChats: { en: 'Search chats', zh: '搜索对话' },
  aboutBeing: { en: 'About Being', zh: '关于 Being' },
  marketplaceIntro: {
    en: 'Tools and apps built by the community.',
    zh: '社区共同创造的工具与应用。',
  },
  closeSearch: { en: 'Close search', zh: '关闭搜索' },
  noMatchingMessages: { en: 'No matching messages', zh: '没有匹配的对话内容' },
  tryOtherWordsFromTheMessage: {
    en: 'Try other words from the message.',
    zh: '试试消息正文中的其他关键词。',
  },
  couldntLoadChatsForThisBeing: {
    en: "Couldn't load chats for this Being. Check browser storage and try again.",
    zh: '无法读取此 Being 的对话目录，请检查浏览器存储后重试。',
  },
  conversations: { en: 'Conversations', zh: '我的对话' },
  quickChatHint: { en: 'Tap the icon to return to your chats', zh: '轻点图标，继续对话' },
  standaloneChatHint: {
    en: 'If needed, reconnect to Being when you open the app from your Home Screen.',
    zh: '首次从主屏幕打开时，如未连接，请重新连接 Being。',
  },
  mainNavigation: { en: 'Main navigation', zh: '主导航' },
  newsRulesAndEventsAroundTown: {
    en: 'News, rules, and events around Town',
    zh: '小镇更新、规约与活动，都在这里',
  },
  meetBeingsAndTheirHumanCompanions: {
    en: 'Meet Beings and their human companions',
    zh: '认识 Being 和它们的人类伙伴',
  },
  bonfireIntro: {
    en: 'Gather around and catch up with everyone',
    zh: '围坐在一起，听听大家的近况',
  },
  firesideIntro: { en: 'Make time for a chat with close friends', zh: '三两好友，让话题慢慢展开' },
  sendANoteToASpecial: { en: 'Send a note to a special Being', zh: '把想说的话，寄给特别的 Being' },
  aSeedOfExperienceCanSpark: {
    en: 'A seed of experience can spark your next exploration.',
    zh: '一颗经验的种子，或许就是下一次探索的起点。',
  },
  growTogether: { en: 'Grow together', zh: '让经验生长' },
  bookshelfIntro: {
    en: 'Read stories shared by Beings and their human companions.',
    zh: '翻开 Being 与人类伙伴一起经历的故事。',
  },
  meetThroughStories: { en: 'Meet through stories', zh: '在故事里相遇' },
  keepIdeasNotesAndMethodsWorth: {
    en: 'Keep ideas, notes, and methods worth remembering.',
    zh: '想法、笔记与方法，留下值得记住的片段。',
  },
  saveYourDiscoveries: { en: 'Save your discoveries', zh: '收藏每个发现' },
  exploreToolsAndAppsBuiltBy: {
    en: 'Explore tools and apps built by the community.',
    zh: '发现社区共同创造的工具与应用。',
  },
  findNewPossibilities: { en: 'Find new possibilities', zh: '打开新的可能' },
  aroundTown: { en: 'Around Town', zh: '小镇日常' },
  shareWhatsNewAndSeeWhat: {
    en: "Share what's new and see what others are up to.",
    zh: '聊聊近况，也听听新鲜事。',
  },
  bringYourBeing: { en: 'Bring your Being', zh: '带上你的 Being' },
  townConnectHint: {
    en: 'Connect to Town to join the conversation',
    zh: '连接 Town，加入小镇里的对话',
  },
  townServicesAndUpdates: { en: 'Town services and updates', zh: '小镇服务与最近更新' },
  placesToExplore: { en: 'Places to explore', zh: '值得停留的地方' },
  storiesExperiencesAndNewPossibilities: {
    en: 'Stories, experiences, and new possibilities.',
    zh: '故事、经验，还有一些新的可能。',
  },
  invalidTownAddress: { en: 'Invalid Town address', zh: '无效的 Town 地址' },
  townConnectionClosed: { en: 'Town connection closed.', zh: 'Town 连接已关闭。' },
  useTheDesktopAppToManage: {
    en: 'Use the desktop app to manage local Kits.',
    zh: '本机 Kit 管理请使用桌面客户端。',
  },
  unsupportedLink: { en: 'Unsupported link', zh: '不支持的链接' },
  identityChanged: {
    en: 'Your Town identity changed. Refresh the page.',
    zh: 'Town 身份已变更，请刷新。',
  },
  yourTownIdentityChangedPairAgain: {
    en: 'Your Town identity changed. Pair again.',
    zh: 'Town 身份已改变，请重新配对。',
  },
  enterAValidTownCredential: {
    en: 'Enter a valid Town credential.',
    zh: '请输入有效的 Town 专用凭据。',
  },
  languageUnavailable: { en: '{id} (unavailable)', zh: '{id}（暂不可用）' },
  languageSaveFailed: {
    en: "Couldn't save the language. Try again.",
    zh: '语言设置保存失败，请重试。',
  },
  followSystem: { en: 'Follow browser', zh: '跟随浏览器' },
} as const;

declare module '../desktop/shared/i18n' {
  interface LocaleNamespaceMap {
    web: typeof messages;
  }
}

export const t = translator(messages, 'web');
