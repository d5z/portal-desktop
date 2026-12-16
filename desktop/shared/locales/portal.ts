import { translator } from '../i18n';

export const messages = {
  backgroundOff: { en: 'Background service disabled', zh: '未启用后台服务' },
  backgroundPlatforms: {
    en: 'Background service available on macOS and Windows',
    zh: '此版本的后台服务支持 macOS 和 Windows',
  },
  restoreService: {
    en: 'The background service is not registered or loaded. Your settings are saved. Select Start Portal to restore it.',
    zh: '后台服务当前未注册或未加载，配置已保留，可点击启动 Portal 恢复',
  },
  serviceEnabled: {
    en: 'Starts at sign-in · Keeps running after the client closes · Retries up to 5 consecutive failures',
    zh: '登录后自动启动 · 退出客户端后继续运行 · 连续异常退出最多重试 5 次',
  },
  serviceDisabled: {
    en: 'The background service is disabled and will not start at sign-in',
    zh: '后台服务已停用，不会随登录启动',
  },
  waiting: { en: 'Waiting to start the client’s Portal', zh: '等待启动客户端 Portal' },
  serviceInactive: {
    en: 'Portal is not running in the background. Automatic recovery is unconfirmed.',
    zh: '后台 Portal 当前未运行；尚未确认自动恢复',
  },
  recoveryPending: {
    en: 'Portal is not running in the background. Automatic recovery is unconfirmed. Select Restart Portal to retry now.',
    zh: '后台 Portal 当前未运行，尚未确认自动恢复；可点击「重启 Portal」立即重试。',
  },
  cloudStatusMissing: {
    en: 'Local Portal is ready. This engine does not report cloud connection status.',
    zh: 'Portal 本地服务已就绪；当前引擎未提供云端连接状态。',
  },
  awaitingStatus: {
    en: 'Portal is running. Waiting for connection status, which older versions do not report.',
    zh: 'Portal 进程正在运行，等待有效连接状态；旧版 Portal 不提供此状态。',
  },
  connected: {
    en: 'Portal connected to the cloud Being. Waiting for tool calls',
    zh: 'Portal 已连接云端 Being，等待工具调用',
  },
  reconnecting: {
    en: 'Relay disconnected. Portal is reconnecting',
    zh: 'Relay 连接断开，Portal 正在自动重连',
  },
  localReady: { en: 'Local Portal is ready', zh: 'Portal 本地服务已就绪' },
  connecting: { en: 'Connecting Portal…', zh: 'Portal 正在连接…' },
  notStarted: { en: 'Local Portal has not started', zh: '本机 Portal 尚未启动' },
  startingLocal: { en: 'Starting local Portal…', zh: '正在启动本机 Portal…' },
  managedStopped: { en: 'Client-managed Portal stopped', zh: '客户端管理的 Portal 已停止' },
  stopped: { en: 'Local Portal stopped', zh: '本机 Portal 已停止' },
  stopping: { en: 'Stopping Portal and cleaning up tasks…', zh: '正在停止 Portal 并清理任务…' },
} as const;

declare module '../i18n' {
  interface LocaleNamespaceMap {
    'shared.portal': typeof messages;
  }
}

export const t = translator(messages, 'shared.portal');
