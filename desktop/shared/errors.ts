export const portalFailureMessages = {
  'registration-restored': 'Portal 更新失败，已恢复旧服务登记。',
  'restore-failed': 'Portal 更新失败，旧服务恢复未完成，请查看日志。',
  'restore-record-missing': '升级恢复记录缺失，无法确认旧服务是否已恢复，请查看日志。',
  'resume-failed': '旧服务登记已恢复，但恢复启动方式失败，请查看日志。',
  'runtime-directory-busy': 'Portal 运行时部署未完成，目录可能被占用，请稍后点击启动重试。',
  'unidentified-guardian': '检测到实例冲突，但无法确认旧守护程序。已停止自动重试，请检查旧 Portal 后手动启动。',
} as const;
export type PortalFailureReason = keyof typeof portalFailureMessages;

export class PortalRuntimeError extends Error {
  readonly path?: string;
  constructor(readonly reason: PortalFailureReason, options: ErrorOptions & { path?: string; detail?: string } = {}) {
    super(options.detail ?? portalFailureMessages[reason], options);
    this.path = options.path;
  }
}

/** Native error retained by older clients: <runtime>.<uuid>.tmp -> <runtime>. */
export function runtimeRenameDestination(message: string): string | undefined {
  const rename = message.match(/\bEPERM: operation not permitted, rename '([^\r\n]+)' -> '([^\r\n]+)'\r?$/m);
  if (!rename) return undefined;
  const [, source, destination] = rename;
  if (!/[\\/]portal-runtimes[\\/][a-f0-9]{64}$/.test(destination) || !source.startsWith(destination + '.')) return undefined;
  const suffix = source.slice(destination.length + 1);
  return /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.tmp$/.test(suffix) ? destination : undefined;
}

/** Only short guidance crosses into notices, dialogs and form errors. */
export function publicErrorMessage(error: unknown, fallback = '操作未完成，请重试或查看日志。'): string {
  const message = String(error instanceof Error ? error.message : error)
    .replace(/^(?:Error: )?Error invoking remote method '[^']+': Error: /, '')
    .replace(/^Error:\s*/, '').trim();
  const trace = message.match(/\nTrace ID：([0-9a-f]{32})$/);
  if (trace) return `${errorGuidance(error, message.slice(0, -trace[0].length), fallback)}\nTrace ID：${trace[1]}`;
  return errorGuidance(error, message, fallback);
}

function errorGuidance(error: unknown, message: string, fallback: string): string {
  const seen = new Set<Error>();
  let systemError: NodeJS.ErrnoException | undefined;
  for (let cause = error; cause instanceof Error && !seen.has(cause); cause = cause.cause) {
    seen.add(cause);
    if (cause instanceof PortalRuntimeError) return portalFailureMessages[cause.reason];
    const native = cause as NodeJS.ErrnoException;
    if (!systemError && native.code && /^E[A-Z0-9]+$/.test(native.code)) systemError = native;
  }
  if (!systemError) {
    // Older journals and external command/IPC responses only carry text.
    if (message.startsWith('Portal 更新失败，已恢复旧服务：')) return portalFailureMessages['registration-restored'];
    if (message.startsWith('升级失败且恢复未完成')) return portalFailureMessages['restore-failed'];
    if (message.startsWith('旧服务登记已恢复，但恢复启动方式失败')) return portalFailureMessages['resume-failed'];
    if (message.startsWith('升级失败且恢复记录缺失')) return portalFailureMessages['restore-record-missing'];
    if (/Failed to get '(?:appData|userData|sessionData)' path/i.test(message)) return '客户端配置目录不可用，请检查系统用户目录后重试。';
    if (/Config file not found:\s*status|不支持状态命令/.test(message)) return '旧 Portal 版本不兼容，请停止旧实例后重试。';
    if (/powershell(?:\.exe)?[^\n]*(?:ENOENT|not found)|(?:ENOENT|not found)[^\n]*powershell/i.test(message)) return 'Windows 命令环境不可用，请检查后重试。';
    if (message.startsWith('Portal 运行时目录重命名失败') || runtimeRenameDestination(message)) return portalFailureMessages['runtime-directory-busy'];
  }
  // IPC and saved notices may only retain text. Match a code at an error
  // boundary so a directory or filename containing EPERM cannot classify it.
  const code = systemError?.code ?? message.match(/(?:^|[:：]\s*|\b(?:connect|listen|getaddrinfo)\s+|\bspawn [^\r\n]+?\s+)(E[A-Z0-9]+)\b/m)?.[1];
  switch (code) {
    case 'EACCES': return systemError?.path ? '系统拒绝访问所需文件或目录，请检查其访问权限。' : '系统拒绝访问所需资源，请检查访问权限。';
    case 'EPERM': return '系统未允许此操作，请查看日志了解失败步骤。';
    case 'EBUSY': return '所需资源正在使用，请稍后重试。';
    case 'ENOSPC': return '存储空间不足，请释放空间后重试。';
    case 'ENOENT': return /(?:^|[\\/])powershell(?:\.exe)?$/i.test(systemError?.path ?? '')
      ? 'Windows 命令环境不可用，请检查后重试。' : '所需文件不存在，请检查配置后重试。';
    case 'ETIMEDOUT': return '操作超时，请稍后重试。';
  }
  if (!systemError) {
    if (/Access is denied|访问被拒绝|权限不足/i.test(message)) return '系统拒绝访问所需资源，请检查访问权限。';
    if (/Config file not found:/i.test(message)) return '所需文件不存在，请检查配置后重试。';
    if (/timed out|超时/i.test(message)) return '操作超时，请稍后重试。';
  }
  if (/^E[A-Z0-9]+(?:$|:\s)/.test(message)) return fallback;
  if (!message || message.length > 110 || /[\r\n]|CLIXML|<Objs?\b|<S\s|_x[0-9a-f]{4}_|FullyQualifiedErrorId|CategoryInfo|RuntimeException|\bspawn\b|[a-z]:[\\/]|\\\\|\bat\s+\S+\(/i.test(message)) return fallback;
  return message;
}
