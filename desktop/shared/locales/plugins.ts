import { translator } from '../i18n';

export const messages = {
  objectRequired: {
    en: 'Plugin collaboration requests must be JSON objects.',
    zh: '插件协作请求需要 JSON 对象。',
  },
  undeclaredFields: {
    en: 'The plugin collaboration request contains undeclared fields.',
    zh: '插件协作请求包含未声明字段。',
  },
  invalidText: {
    en: 'Plugin collaboration text is empty or too long.',
    zh: '插件协作文本为空或过长。',
  },
  revisionRequired: {
    en: 'Provide a valid expectedRevision.',
    zh: '需要有效的 expectedRevision。',
  },
  invalidFields: { en: 'Invalid plugin field declaration.', zh: '插件字段声明无效。' },
  invalidRequiredFields: { en: 'Invalid required field declaration.', zh: '必填字段声明无效。' },
  unsupportedFieldType: { en: 'Unsupported plugin field type.', zh: '不支持的插件字段类型。' },
  invalidFieldLength: { en: 'Invalid field length declaration.', zh: '字段长度声明无效。' },
  invalidArrayLength: { en: 'Invalid array length declaration.', zh: '数组长度声明无效。' },
  invalidEnum: { en: 'Invalid enum declaration.', zh: '枚举声明无效。' },
  recordTooLarge: {
    en: 'A plugin collaboration record cannot exceed 12,000 characters.',
    zh: '单条插件协作数据超过 12000 字符。',
  },
  missingFields: {
    en: 'The plugin data is missing required fields.',
    zh: '插件数据缺少必填字段。',
  },
  invalidEnumValue: {
    en: 'The value of {key} is outside the declared enum.',
    zh: '字段 {key} 不在声明的枚举内。',
  },
  invalidArray: { en: 'Invalid array for {key}.', zh: '字段 {key} 数组无效。' },
  invalidType: { en: 'Invalid type for {key}.', zh: '字段 {key} 类型无效。' },
  invalidIcon: {
    en: 'Use an emoji, short text, or an image as the icon.',
    zh: '图标必须是 Emoji、短文字或图片。',
  },
  iconLimit: {
    en: 'Use up to 16 characters of emoji or text, or a PNG, JPEG, WebP, or SVG image up to 256 KB.',
    zh: '图标需为不超过 16 个字符的 Emoji / 短文字，或不超过 256 KB 的 PNG、JPEG、WebP、SVG 图片。',
  },
  storage: { en: 'Store up to 1 MB of private plugin data', zh: '插件私有存储（1 MB）' },
  externalOpen: {
    en: 'Open HTTP and HTTPS links in your default browser',
    zh: '在系统浏览器中打开 HTTP/HTTPS 链接',
  },
  network: { en: 'Access any HTTP or HTTPS API', zh: '访问任意 HTTP/HTTPS API' },
  agentRead: {
    en: 'Read this plugin’s collaboration data and change history for the current Being',
    zh: '读取当前 Being 下本插件的协作数据与变更记录',
  },
  agentWrite: {
    en: 'Manage this plugin’s collaboration data and let the Being read and write it through Portal commands under the plugin contract',
    zh: '管理本插件的协作数据，并允许 Being 通过 Portal 插件命令按插件契约读写',
  },
  townPublicRead: {
    en: 'Read the public Town directory, seeds, announcements, and stories',
    zh: '读取 Town 公开目录、种子、公告和故事',
  },
  townPrivateRead: {
    en: 'Read Bonfire, Firesides, direct messages, and scrolls in the paired Town',
    zh: '读取已配对 Town 的篝火、围炉、私信和卷轴',
  },
  beingRead: {
    en: 'Read the current Being’s identity, active chat, and recent messages',
    zh: '读取当前 Being 的身份、当前对话及其最近消息',
  },
  beingCompose: {
    en: 'Add content to the Being’s chat draft without sending it',
    zh: '把内容放入 Being 对话草稿（不自动发送）',
  },
  beingChat: {
    en: 'Start a chat with the current Being after you confirm',
    zh: '向当前 Being 发起对话（发送前由客户端确认）',
  },
  ui: { en: 'Show notifications and open pages in the client', zh: '显示通知和打开客户端页面' },
  workspacePageRead: {
    en: 'Read the title and status of the current workspace page',
    zh: '读取当前工作区页面的标题和状态',
  },
  workspaceRead: {
    en: 'Read the current workspace page and selection, subject to Town access permissions',
    zh: '读取当前工作区页面和选择（资源内容仍按 Town 读取权限过滤）',
  },
  beingTasksRead: {
    en: 'Read task status and change notifications in the current Being’s chat',
    zh: '读取当前 Being 对话中的任务状态和变更通知',
  },
  workRead: {
    en: 'Read the current Being’s tasks, goals, pending decisions, and results',
    zh: '读取当前 Being 的事项、目标、待判断和工作结果',
  },
  workWrite: {
    en: 'Create and edit goals and tasks, resolve task questions, link registered projects, and accept deliveries for the current Being',
    zh: '创建和编辑当前 Being 的目标与任务、处理任务问题、关联已登记项目并验收交付',
  },
  workExecute: {
    en: 'Dispatch tasks in registered projects and configure dependency triggers',
    zh: '在已登记项目中派发事项任务并设置依赖唤醒',
  },
  workView: {
    en: 'Handle Work navigation, chat commands, and task links while enabled',
    zh: '启用时接管事项入口、对话命令和任务链接',
  },
  workImport: {
    en: 'View and change which external sessions sync for the current Being',
    zh: '查看并更改当前 Being 的外部会话同步范围',
  },
  invalidPluginId: { en: 'Invalid plugin ID.', zh: '无效的 Plugin ID。' },
  missingManifest: { en: 'Missing desktop.plugin.json.', zh: '缺少 desktop.plugin.json。' },
  apiVersion: {
    en: 'The plugin requires an unsupported Plugin API version. This client supports version 1.',
    zh: '插件需要不受支持的 Plugin API 版本（当前为 1）。',
  },
  sdkVersion: {
    en: 'The plugin requires a newer client SDK.',
    zh: '插件需要更新版本的客户端 SDK。',
  },
  invalidProperty: { en: 'Invalid plugin {key}.', zh: '插件 {key} 无效。' },
  invalidVersion: {
    en: 'The plugin version must follow semantic versioning.',
    zh: '插件版本必须是 semver。',
  },
  invalidEntry: {
    en: 'The plugin entry must be a standalone HTML file in the root directory.',
    zh: '插件入口必须是根目录中的独立 HTML 文件。',
  },
  unsupportedCapability: {
    en: 'The plugin requested an unavailable capability.',
    zh: '插件请求了尚未开放的能力。',
  },
  agentSdk: {
    en: 'Plugin collaboration requires minSdkVersion 1.4.0.',
    zh: '插件协作能力需要 minSdkVersion 1.4.0。',
  },
  networkSdk: {
    en: 'External links and network access require minSdkVersion 1.5.0.',
    zh: '外链和网络能力需要 minSdkVersion 1.5.0。',
  },
  workSdk: { en: 'Work requires minSdkVersion 1.7.0.', zh: '事项能力需要 minSdkVersion 1.7.0。' },
  workExecuteSdk: {
    en: 'Writing and executing tasks require minSdkVersion 1.8.0.',
    zh: '事项写入和执行能力需要 minSdkVersion 1.8.0。',
  },
  workImportSdk: {
    en: 'Work navigation and imports require minSdkVersion 1.9.0.',
    zh: '事项接管和导入能力需要 minSdkVersion 1.9.0。',
  },
  contractRequired: {
    en: 'Plugin collaboration requires a behavior contract.',
    zh: '插件协作能力需要声明行为契约。',
  },
  contractRequirements: {
    en: 'A behavior contract requires agent.read and SDK 1.4.0.',
    zh: '行为契约需要 agent.read 和 SDK 1.4.0。',
  },
  viewLimit: { en: 'Declare between 1 and 8 plugin views.', zh: '插件需要声明 1–8 个页面入口。' },
  invalidView: { en: 'Invalid plugin view declaration.', zh: '插件页面声明无效。' },
  duplicateView: {
    en: 'Invalid view name or duplicate view ID.',
    zh: '插件页面名称无效或 ID 重复。',
  },
  commandLimit: { en: 'Declare up to 30 plugin commands.', zh: '插件最多声明 30 个命令。' },
  invalidCommand: { en: 'Invalid plugin command.', zh: '插件命令无效。' },
  duplicateCommand: {
    en: 'Duplicate plugin command or invalid target view.',
    zh: '插件命令重复或目标页面无效。',
  },
  missingSettingsView: {
    en: 'The plugin settings view does not exist.',
    zh: '插件设置页面不存在。',
  },
  workViewRequired: {
    en: 'A Work entry requires a declared view and both work.view and work.read.',
    zh: '事项入口需要已声明的页面及 work.view、work.read 能力。',
  },
  slotLimit: {
    en: 'Plugin slots require the ui capability. Declare up to 12 slots.',
    zh: '插件插槽需要 ui 能力，最多 12 个。',
  },
  invalidSlot: { en: 'Invalid plugin slot.', zh: '插件插槽无效。' },
  duplicateSlot: { en: 'Duplicate plugin slot or invalid target.', zh: '插件插槽重复或目标无效。' },
  invalidResourceKind: { en: 'Invalid plugin resource type.', zh: '插件资源类型无效。' },
  asyncError: {
    en: 'A plugin operation failed. Reopen the plugin.',
    zh: '插件异步操作失败，请重新打开。',
  },
  workRequestError: {
    en: 'Work request failed (HTTP {status})',
    zh: '事项请求失败（HTTP {status}）',
  },
  tooManyRequests: { en: 'Too many plugin requests', zh: '插件请求过多' },
  requestTimeout: {
    en: 'Plugin request timed out. Do not resend automatically.',
    zh: '插件请求超时，请勿自动重发。',
  },
} as const;

declare module '../i18n' {
  interface LocaleNamespaceMap {
    'shared.plugins': typeof messages;
  }
}

export const t = translator(messages, 'shared.plugins');
