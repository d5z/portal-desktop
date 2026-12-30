import { translator } from '../../../shared/i18n';

export const messages = {
  cancelKitInstallation: { en: 'Cancel Kit installation', zh: '取消 Kit 安装' },
  declaredTools: { en: 'Declared tools: {count}', zh: '{count} 个声明工具' },
  npmInstallNotice: {
    en: 'Installs dependencies with pnpm, including package scripts. Portal will manage the Kit.',
    zh: '将使用 pnpm 安装依赖（包括包内安装脚本），再交给 Portal 管理。',
  },
  pythonInstallNotice: {
    en: 'Creates a dedicated Python environment and installs requirements.txt. Portal will manage the Kit.',
    zh: '将创建 Kit 专用 Python 环境并安装 requirements.txt，再交给 Portal 管理。',
  },
  discoveryNotice: {
    en: 'Portal will discover the Kit and start it on demand.',
    zh: '安装完成后由 Portal 自动发现并按需启动。',
  },
  optional: { en: ' (optional)', zh: '（可选）' },
  settingsAreStoredInTheKits: {
    en: "Settings are stored in the Kit's local .env file and loaded by Portal according to the manifest.",
    zh: '配置写入 Kit 本地 .env，由 Portal 按清单注入。',
  },
  refreshKitList: {
    en: 'Portal refreshes the Kit list automatically',
    zh: 'Portal 会自动刷新 Kit 清单',
  },
  installing: { en: 'Installing…', zh: '正在安装…' },
  retryInstallation: { en: 'Retry installation', zh: '重试安装' },
  deleteLocalKit: { en: 'Delete local Kit', zh: '删除本机 Kit' },
  cancelKitDeletion: { en: 'Cancel Kit deletion', zh: '取消删除 Kit' },
  delete: { en: 'Delete “{name}”?', zh: '确定删除「{name}」？' },
  thisDeletesLocalKitFilesDependencies: {
    en: 'This deletes local Kit files, dependencies, and settings. Cloud usage history is preserved.',
    zh: '将删除本机 Kit 文件、依赖和配置，不影响云端使用历史。',
  },
  kitMessage: { en: '{name}: {message}', zh: '{name}：{message}' },
  kitImported: {
    en: '{name} imported. Portal will refresh the list automatically.',
    zh: '{name} 已导入。Portal 将自动刷新清单。',
  },
  kitDeleted: { en: '{name} deleted.', zh: '{name} 已删除。' },
} as const;

declare module '../../../shared/i18n' {
  interface LocaleNamespaceMap {
    'renderer.shared.kits': typeof messages;
  }
}

export const t = translator(messages, 'renderer.shared.kits');
