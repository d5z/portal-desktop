import { translator } from '../../shared/i18n';

export const messages = {
  rateLimit: {
    en: 'Update checks are rate limited. Try again later.',
    zh: '更新检查已限流，请稍后重试。',
  },
  serviceUnavailable: {
    en: 'Update service unavailable (HTTP {status}). Try again or open the releases page.',
    zh: '更新服务暂时不可用（HTTP {status}），请重试或打开发布页。',
  },
  checkTimeout: {
    en: 'Update check timed out. Check your network or proxy and select Check for Updates again.',
    zh: '检查更新超时，请检查网络或代理后重新点击检查更新。',
  },
  connectionFailed: {
    en: 'Could not reach the update service. Check your network or proxy and select Check for Updates again.',
    zh: '无法连接更新服务，请检查网络或代理后重新点击检查更新。',
  },
  readFailed: {
    en: 'Could not read update details. Check for updates again or open the releases page.',
    zh: '更新信息读取失败，请重新点击检查更新或打开发布页。',
  },
  unchecked: { en: 'No update check yet', zh: '尚未检查更新' },
  checking: { en: 'Checking for updates…', zh: '正在检查更新…' },
  platformUnsupported: {
    en: 'No installer for your operating system or architecture. See the releases page.',
    zh: '当前系统或架构尚无配套安装包，请查看发布页。',
  },
  available: {
    en: 'Update available. Download it to update the client, Portal, and supervisor manually.',
    zh: '发现新版本。可手动下载并升级客户端、Portal 和守护程序。',
  },
  noUpdate: { en: 'No update is available.', zh: '当前没有可用更新。' },
  targetRunning: {
    en: 'The client is running the requested version {current}.',
    zh: '客户端正在运行目标版本 {current}。',
  },
  restartMismatch: {
    en: 'Running {current} after restart. Expected {target}. Check for updates in the menu to retry.',
    zh: '重启后未运行目标版本 {target}，当前运行 {current}。请从菜单检查更新后重试。',
  },
  downloadIncomplete: {
    en: 'Download of {target} failed. Still running {current}. Retry the download.',
    zh: '下载 {target} 失败，仍在运行 {current}。请重新下载更新。',
  },
  verificationIncomplete: {
    en: 'Verification of {target} failed. Still running {current}. Retry the download.',
    zh: '校验 {target} 失败，仍在运行 {current}。请重新下载更新。',
  },
  preparationIncomplete: {
    en: 'Could not prepare {target}. Still running {current}. Retry the download.',
    zh: '准备安装 {target} 失败，仍在运行 {current}。请重新下载更新。',
  },
  handoffIncomplete: {
    en: 'Installer handoff for {target} failed. Still running {current}. Select Install update to retry.',
    zh: '安装 {target} 时交接失败，仍在运行 {current}。请再次点击“安装更新”。',
  },
  invalidChannel: {
    en: 'This update channel is unavailable for the installed version.',
    zh: '当前安装的版本不支持此更新渠道。',
  },
  invalidRecovery: {
    en: 'Invalid client installation recovery record.',
    zh: '客户端安装恢复记录无效。',
  },
  developmentBuild: {
    en: 'Development builds cannot download or install updates.',
    zh: '开发版本不能下载安装更新。',
  },
  nothingToDownload: {
    en: 'No client update is available to download.',
    zh: '当前没有可下载的客户端更新。',
  },
  installerPending: { en: 'The installer is not ready.', zh: '安装包尚未准备完成。' },
  quitting: { en: 'The client is closing. Please wait.', zh: '客户端正在退出，请稍候。' },
  macDirectory: {
    en: 'Could not identify the macOS app directory.',
    zh: '无法识别当前 macOS 应用目录。',
  },
  moveToApplications: {
    en: 'Move Being to Applications. Open it from there to update.',
    zh: '请先将 Being 放入“应用程序”文件夹，再从该位置打开并更新。',
  },
  appReadOnly: {
    en: 'Move Being to a writable Applications folder and try again. The original service is still running.',
    zh: '当前应用目录不可写。请将 Being 移到可写的应用程序目录后重试，原服务未停止。',
  },
  identityMismatch: {
    en: 'The package version or app ID does not match.',
    zh: '安装包版本或应用标识不匹配。',
  },
  versionMismatch: {
    en: 'The bundled Portal version does not match the client version.',
    zh: '安装包内 Portal 与客户端版本不匹配。',
  },
  architectureMismatch: {
    en: 'The executable in this package is incompatible with your Mac architecture.',
    zh: '安装包的可执行文件不支持当前 Mac 架构。',
  },
  signatureFailed: {
    en: 'Invalid macOS signature. Service unchanged. Download the full package signed with the official Developer ID.',
    zh: 'macOS 应用或 Portal 的发布签名校验失败，原服务未停止。请下载由官方 Developer ID 签发的完整安装包。',
  },
  invalidVersion: { en: 'Invalid update version.', zh: '无效的更新版本。' },
  platformUnavailable: {
    en: 'No installer for this platform. See the releases page.',
    zh: '当前平台没有配套安装包，请查看发布页。',
  },
  downloadFailed: {
    en: 'Installer download failed. The original service is still running.',
    zh: '安装包下载失败，原服务未停止。',
  },
  helperExited: {
    en: 'The installer helper exited before handoff ({status}). See install.log.',
    zh: '安装助手在交接前退出（{status}），请查看 install.log。',
  },
  helperTimeout: {
    en: 'Installer helper startup timed out. See install.log.',
    zh: '启动客户端安装助手超时，请查看 install.log。',
  },
  verificationFailed: {
    en: 'Package verification failed. The original service is still running.',
    zh: '安装包校验失败，原服务未停止。',
  },
  invalidPackage: {
    en: 'Invalid client layout in the update package.',
    zh: '更新包内客户端结构无效。',
  },
  launchFailed: {
    en: 'Could not start the installer helper. See install-launch.log.',
    zh: '无法启动客户端安装助手，请查看 install-launch.log。',
  },
  launchTimeout: { en: 'Installer helper startup timed out.', zh: '启动客户端安装助手超时。' },
  invalidManifest: {
    en: 'Invalid Portal version manifest in the package.',
    zh: '安装包中的 Portal 版本清单无效。',
  },
  bundleVerificationFailed: {
    en: 'Bundled Portal verification failed. The previous service is unchanged.',
    zh: '安装包内 Portal 校验失败，旧服务未修改。',
  },
  runtimeMismatch: {
    en: 'The bundled runtime version does not match the manifest.',
    zh: '安装包内运行时版本与清单不一致。',
  },
  corruptJournal: {
    en: 'The update recovery record is corrupt. Keep the runtime directory and check the logs.',
    zh: '升级恢复记录损坏，请保留运行目录并检查日志。',
  },
  invalidJournalPath: {
    en: 'Invalid recovery record path. The service is unchanged.',
    zh: '升级恢复记录路径无效，未修改服务。',
  },
  invalidStandaloneJournal: {
    en: 'Invalid standalone Portal recovery record.',
    zh: '独立 Portal 恢复记录无效。',
  },
  backupMissing: {
    en: 'The previous service registration backup is missing.',
    zh: '旧服务登记备份缺失。',
  },
  serviceMissing: {
    en: 'No client-managed background service installed.',
    zh: '尚未安装客户端管理的后台服务。',
  },
  prepareRuntime: {
    en: 'Verify the engine and prepare the task runtime',
    zh: '校验引擎并准备任务运行时',
  },
  portalVerificationFailed: {
    en: 'Portal file verification failed. The previous service is unchanged.',
    zh: 'Portal 文件校验失败，旧服务未修改。',
  },
  synchronized: {
    en: 'The client, Portal, and supervisor are in sync.',
    zh: '客户端、Portal 与守护程序已同步。',
  },
  verifyConfig: {
    en: 'Read and verify the existing Portal configuration',
    zh: '读取并校验原 Portal 配置',
  },
  invalidConfig: {
    en: 'Fix the existing Portal configuration and retry the update. The previous service is unchanged.',
    zh: '原 Portal 配置无效，请修复配置后重试升级；旧服务未修改。',
  },
  stageEngine: {
    en: 'Stage the new engine, credentials, and service configuration',
    zh: '暂存新引擎、凭据和服务配置',
  },
  stagingFailed: { en: 'Staged Portal verification failed.', zh: '暂存 Portal 校验失败。' },
  writeJournal: { en: 'Write the update recovery record', zh: '写入升级恢复记录' },
  stopService: { en: 'Stop the previous service', zh: '停止旧服务' },
  registerService: { en: 'Register the new service', zh: '注册新服务' },
  startService: { en: 'Start the new service', zh: '启动新服务' },
  saveRegistration: { en: 'Save the new service registration', zh: '保存新服务登记' },
  checkService: { en: 'Check whether the new service is ready', zh: '检查新服务是否就绪' },
  commitUpgrade: {
    en: 'Commit the update and remove the recovery record',
    zh: '提交升级并移除恢复记录',
  },
  updated: {
    en: 'The old Portal and supervisor stopped. The current engine and new supervisor started with your existing settings.',
    zh: '旧 Portal 和守护已停止，已按原配置启动当前引擎与新守护。',
  },
} as const;

declare module '../../shared/i18n' {
  interface LocaleNamespaceMap {
    'main.updates': typeof messages;
  }
}

export const t = translator(messages, 'main.updates');
