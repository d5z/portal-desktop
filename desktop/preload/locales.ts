import { translator } from '../shared/i18n';

export const messages = {
  theConnectorReturnedAnEmptyResponse: {
    en: 'The connector returned an empty response.',
    zh: 'Connector 返回空响应。',
  },
  connectorRequestFailedHttpStatus: {
    en: 'Connector request failed (HTTP {status}).',
    zh: 'Connector 请求失败（HTTP {status}）。',
  },
  theConnectorReturnedAnInvalidResponse: {
    en: 'The connector returned an invalid response.',
    zh: 'Connector 返回无效响应。',
  },
  invalidAppCatalogResponse: { en: 'Invalid app catalog response.', zh: '统一应用目录响应无效。' },
  invalidAppDetailsResponse: { en: 'Invalid app details response.', zh: '统一应用详情响应无效。' },
  localKitsDontSupportCloudConnections: {
    en: "Local Kits don't support cloud connections.",
    zh: '本地 Kit 不支持云端连接操作。',
  },
  kitSourceMismatch: {
    en: 'The Kit source differs from the catalog. Refresh and try again.',
    zh: '本地 Kit 来源与目录不一致，请刷新后重试。',
  },
  kitInstallerMissing: {
    en: 'No installer is available for this Kit.',
    zh: '此 Kit 暂无可用的安装包。',
  },
  subagentSetupFailedHttpStatus: {
    en: 'Subagent setup failed (HTTP {status}).',
    zh: 'subagent 配置失败（HTTP {status}）。',
  },
} as const;

declare module '../shared/i18n' {
  interface LocaleNamespaceMap {
    preload: typeof messages;
  }
}

export const t = translator(messages, 'preload');
