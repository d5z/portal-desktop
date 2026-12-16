import { translator } from '../../shared/i18n';

export const messages = {
  manifestLimit: { en: 'manifest.json exceeds 1 MB.', zh: 'manifest.json 超过 1 MB。' },
  nameFormat: {
    en: 'Use only letters, digits, hyphens, or underscores in the Kit name.',
    zh: 'Kit 名称必须由字母、数字、横线或下划线组成。',
  },
  manifestRequired: {
    en: 'manifest.json is missing the version or the command array required by Portal.',
    zh: 'manifest.json 缺少 version 或 Portal 所需的 command 数组。',
  },
  invalidTools: {
    en: 'The tools in manifest.json do not match the Portal format.',
    zh: 'manifest.json 的 tools 格式不符合 Portal 要求。',
  },
  invalidPlatform: {
    en: 'platform must be an array of strings.',
    zh: 'platform 必须是字符串数组。',
  },
  invalidManifest: { en: 'Invalid manifest.json', zh: 'manifest.json 无效' },
  loadFailed: { en: 'Could not load: {reason}', zh: '无法加载：{reason}' },
  invalidName: { en: 'Invalid Kit name.', zh: '无效的 Kit 名称。' },
  invalidPath: { en: 'Invalid Kit path.', zh: '无效的 Kit 路径。' },
  notDirectory: {
    en: 'The Kit path is not a directory. No files were deleted.',
    zh: 'Kit 路径不是目录，未删除任何文件。',
  },
  nestedImport: {
    en: 'Cannot import a Kit into one of its own subdirectories.',
    zh: '不能把 Kit 导入到它自己的子目录。',
  },
  unsupportedPlatform: {
    en: 'This Kit does not support your operating system.',
    zh: '这个 Kit 不支持当前系统。',
  },
  nameConflict: {
    en: 'A Kit with this name exists. Move or remove the old version in the Kit directory first.',
    zh: '同名 Kit 已存在，请先在 Kit 目录中处理旧版本。',
  },
  specialFiles: {
    en: 'The import directory contains links or special files. Use only regular files in the Kit.',
    zh: '导入目录包含链接或特殊文件，请使用普通文件组成的 Kit。',
  },
  importLimit: {
    en: 'This Kit exceeds the import limit of 256 MB or 20,000 files.',
    zh: 'Kit 超过导入限制（256 MB / 20,000 个文件）。',
  },
  sourceChanged: {
    en: 'The Kit source directory changed during import. Try again.',
    zh: 'Kit 源目录在导入期间发生了变化，请重试。',
  },
  commandPlaceholders: {
    en: 'Fill in the remaining placeholders in command before importing.',
    zh: 'command 中仍有未配置的占位符，请先填写后导入。',
  },
  getRequired: { en: 'Package downloads only support GET.', zh: '安装包下载仅支持 GET。' },
  downloadCanceled: { en: 'Download canceled.', zh: '下载已取消。' },
  downloadInterrupted: { en: 'Package download interrupted.', zh: '安装包下载中断。' },
  unsafeArchivePath: {
    en: 'The Kit archive contains an unsafe or incompatible path.',
    zh: 'Kit 压缩包包含不安全或不兼容的路径。',
  },
  invalidArchive: {
    en: 'The Kit download is not a supported tar.gz archive.',
    zh: 'Kit 下载内容不是受支持的 tar.gz 压缩包。',
  },
  unpackLimit: {
    en: 'The extracted Kit data exceeds the size limit.',
    zh: 'Kit 解压数据超过限制。',
  },
  archiveSpecialFiles: {
    en: 'Kit archives cannot contain links or special files.',
    zh: 'Kit 压缩包不能包含链接或特殊文件。',
  },
  duplicateFiles: {
    en: 'The Kit archive contains duplicate file names.',
    zh: 'Kit 压缩包包含重名文件。',
  },
  archiveLimit: {
    en: 'The extracted Kit exceeds the limit of 256 MB or 20,000 entries.',
    zh: 'Kit 解压内容超过限制（256 MB / 20,000 项）。',
  },
  manifestMissing: {
    en: 'Missing {manifestFile} at the archive root or in its single top-level directory.',
    zh: '压缩包根目录或单个顶层目录中缺少 {manifestFile}。',
  },
  invalidId: { en: 'Invalid Kit ID.', zh: '无效的 Kit 编号。' },
  unsupportedSource: {
    en: 'Use an archive from Grove or GitHub Releases. This client cannot install from that source.',
    zh: '此下载源暂不支持客户端安装，请使用 Grove 或 GitHub Release 的压缩包。',
  },
  redirectMissing: { en: 'The download redirect has no destination.', zh: '下载重定向缺少地址。' },
  downloadFailed: {
    en: 'Kit download failed (HTTP {status}).',
    zh: 'Kit 下载失败（HTTP {status}）。',
  },
  downloadLimit: { en: 'The Kit archive exceeds 64 MB.', zh: 'Kit 压缩包超过 64 MB。' },
  downloadEmpty: { en: 'The download is empty.', zh: '下载内容为空。' },
  redirectLimit: { en: 'Too many Kit download redirects.', zh: 'Kit 下载重定向次数过多。' },
  launchFailed: {
    en: '{step} failed. Could not start {program}.',
    zh: '{step}失败（无法启动 {program}）。',
  },
  signal: { en: 'signal {signal}', zh: '终止信号 {signal}' },
  exitCode: { en: 'exit code {code}', zh: '退出码 {code}' },
  installTimeout: { en: 'timed out after 5 minutes, {status}', zh: '超过 5 分钟，{status}' },
  stepFailed: { en: '{step} failed ({reason}).', zh: '{step}失败（{reason}）。' },
  closeInstallers: {
    en: 'Close other Kit installation windows first.',
    zh: '请先关闭其他 Kit 安装窗口。',
  },
  enableKits: {
    en: 'Enable Kits in local settings or your existing Portal configuration first.',
    zh: '请先在本机设置或现有 Portal 配置中启用 Kits。',
  },
  localUnavailable: {
    en: 'The local Kit source or package is unavailable. Refresh and try again.',
    zh: '本地 Kit 来源或安装包不可用，请刷新后重试。',
  },
  invalidPackage: { en: 'Invalid local Kit package.', zh: '本地 Kit 安装包无效。' },
  verificationFailed: {
    en: 'The local Kit size or SHA-256 check failed. Download it again.',
    zh: '本地 Kit 安装包大小或 SHA-256 校验失败，请重新下载。',
  },
  invalidHomeManifest: {
    en: 'Invalid name or version in the Home installation manifest.',
    zh: 'Home 安装清单名称或版本无效。',
  },
  ambiguousName: {
    en: 'Several Kits share this name. Install one from its specific marketplace listing.',
    zh: '此名称对应多个 Kit，请通过市集中的具体条目安装。',
  },
  appNoBundle: {
    en: 'This Grove App has no Kit bundle. See its repository for installation instructions.',
    zh: 'Grove App 没有 Kit bundle，请前往其仓库获取安装方式。',
  },
  usePluginInstall: {
    en: 'This entry is a client plugin. Install it from Plugins.',
    zh: '此条目是客户端 Plugin，请使用插件安装入口。',
  },
  noPackage: { en: 'This Kit has no downloadable package.', zh: '此 Kit 没有可下载的安装包。' },
  kitManifestLimit: { en: 'The Kit manifest exceeds 1 MB.', zh: 'Kit manifest 超过 1 MB。' },
  releaseMismatch: {
    en: 'The package name or version differs from the release manifest. Refresh and try again.',
    zh: '下载包名称或版本与发布清单不一致，请刷新后重试。',
  },
  stdioRequired: {
    en: 'This version of Portal only supports stdio Kits.',
    zh: '当前 Portal 仅支持 stdio Kit。',
  },
  systemUnsupported: {
    en: 'This Kit is unavailable for your operating system.',
    zh: '此 Kit 不支持当前系统。',
  },
  placeholders: {
    en: 'The Kit startup command has unconfigured placeholders. Contact the author.',
    zh: 'Kit 启动命令包含未配置占位符，请联系作者。',
  },
  alreadyInstalled: {
    en: 'A Kit with this name is installed. Its configuration will be kept.',
    zh: '同名 Kit 已安装，当前安装不会覆盖已有配置。',
  },
  unsupportedEnvironment: {
    en: 'The Kit declares an unsupported environment variable.',
    zh: 'Kit 声明了不支持的环境变量。',
  },
  customStepsSkipped: {
    en: 'The author listed custom installation steps. The client only processes package.json and requirements.txt automatically. No custom commands ran.',
    zh: '作者还声明了自定义安装步骤；本客户端只自动处理 package.json / requirements.txt，未执行自定义命令。',
  },
  installExpired: {
    en: 'Installation preparation expired. Select the Kit again.',
    zh: '安装准备已过期，请重新选择 Kit。',
  },
  configChanged: {
    en: 'Portal configuration changed. Close this window and reinstall.',
    zh: 'Portal 配置已改变，请关闭此窗口并重新安装。',
  },
  invalidField: { en: 'Invalid Kit configuration field.', zh: '无效的 Kit 配置字段。' },
  invalidConfig: { en: 'Invalid configuration for {name}.', zh: '无效的 {name} 配置。' },
  requiredField: { en: 'Enter {name}.', zh: '请填写 {name}。' },
  duplicateKit: { en: 'A Kit with this name is already installed.', zh: '同名 Kit 已安装。' },
  runtimeMissing: {
    en: 'The bundled Kit runtime is unavailable.',
    zh: '内置 Kit 运行环境不可用。',
  },
  installPnpm: { en: 'Installing dependencies with pnpm', zh: '使用 pnpm 安装依赖' },
  createVenv: { en: 'Creating a Python virtual environment', zh: '创建 Python 虚拟环境' },
  installPip: { en: 'Installing Python dependencies with pip', zh: '安装 Python 依赖（pip）' },
  nonportableCommand: {
    en: 'The Kit startup command contains placeholders. Ask the author for a portable version.',
    zh: 'Kit 启动命令包含未配置占位符，请联系作者提供可迁移的版本。',
  },
  installed: {
    en: 'Installed. Portal will refresh the catalog and start the Kit the first time it is called.',
    zh: '已安装。Portal 将自动刷新清单，并在首次调用时启动 Kit。',
  },
  connectFirst: {
    en: 'Connect a Being before installing a local Kit.',
    zh: '请先连接 Being，再安装本机 Kit。',
  },
  chooseDirectory: {
    en: 'Choose a Kit directory containing manifest.json',
    zh: '选择包含 manifest.json 的 Kit 目录',
  },
  importTitle: { en: 'Import Kit', zh: '导入 Kit' },
  confirmImport: {
    en: 'Import {name} {version} into local Portal?',
    zh: '将 {name} {version} 导入本机 Portal？',
  },
  prewarm: {
    en: 'Portal will warm up this Kit at startup.',
    zh: '此 Kit 会在 Portal 启动时预热。',
  },
  runAsUser: {
    en: 'This Kit runs as the current user when a Being calls a tool.',
    zh: 'Being 调用工具时将以当前用户身份运行此 Kit。',
  },
  importDetails: {
    en: '{description}\n\nTools: {toolCount} · Startup command: {command}\nDestination: {directory}\n\nImporting copies the files. Configure dependencies and keys separately. Portal will refresh the catalog automatically. {startup}',
    zh: '{description}\n\n{toolCount} 个工具 · 启动命令：{command}\n目标：{directory}\n\n导入会复制文件；依赖和密钥需要自行配置。Portal 会自动刷新清单。{startup}',
  },
  cancel: { en: 'Cancel', zh: '取消' },
  import: { en: 'Import', zh: '导入' },
} as const;

declare module '../../shared/i18n' {
  interface LocaleNamespaceMap {
    'main.kits': typeof messages;
  }
}

export const t = translator(messages, 'main.kits');
