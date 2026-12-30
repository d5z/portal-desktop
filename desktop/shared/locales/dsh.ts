import { translator } from '../i18n';

export const messages = {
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
  gatewayDefault: { en: 'Gateway default model', zh: '网关默认模型' },
  subagentModel: {
    en: 'Using the subagent’s current model, {modelId}. Plugins will call its API for generation. Image support depends on the model. Tool calls and voice transcription are unavailable.',
    zh: '使用 subagent 当前模型 {modelId}。插件生成会调用该模型 API；图片能力取决于模型本身，工具调用和语音转写尚未适配。',
  },
  modelService: { en: 'The host provides the model service.', zh: '模型服务由宿主提供。' },
  speechUnsupported: {
    en: 'Speech recognition requires host transcription support. The current Being API does not provide it.',
    zh: '语音识别需要宿主提供转写能力；当前 Being 接口尚未适配。',
  },
} as const;

declare module '../i18n' {
  interface LocaleNamespaceMap {
    'shared.dsh': typeof messages;
  }
}

export const t = translator(messages, 'shared.dsh');
