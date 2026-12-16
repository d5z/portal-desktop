import { localizedLabels } from './i18n';
import { t } from './locales/common';
export const portalFailureMessages = localizedLabels({
  'registration-restored': () => t('registrationRestored'),
  'restore-failed': () => t('restoreFailed'),
  'restore-record-missing': () => t('restoreRecordMissing'),
  'resume-failed': () => t('resumeFailed'),
  'runtime-directory-busy': () => t('runtimeBusy'),
  'ready-file-unavailable': () => t('readyFileUnavailable'),
  'unidentified-guardian': () => t('unidentifiedGuardian'),
  'unsupported-status': () => t('oldPortal'),
});
export type PortalFailureReason = keyof typeof portalFailureMessages;

export class PortalRuntimeError extends Error {
  readonly path?: string;
  constructor(
    readonly reason: PortalFailureReason,
    options: ErrorOptions & { path?: string; detail?: string } = {},
  ) {
    super(options.detail ?? portalFailureMessages[reason], options);
    this.path = options.path;
  }
}

/** Native error retained by older clients: <runtime>.<uuid>.tmp -> <runtime>. */
export function runtimeRenameDestination(message: string): string | undefined {
  const rename = message.match(
    /\bEPERM: operation not permitted, rename '([^\r\n]+)' -> '([^\r\n]+)'\r?$/m,
  );
  if (!rename) return undefined;
  const [, source, destination] = rename;
  if (
    !/[\\/]portal-runtimes[\\/][a-f0-9]{64}$/.test(destination) ||
    !source.startsWith(destination + '.')
  )
    return undefined;
  const suffix = source.slice(destination.length + 1);
  return /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\.tmp$/.test(suffix)
    ? destination
    : undefined;
}

/** Only short guidance crosses into notices, dialogs and form errors. */
export function publicErrorMessage(error: unknown, fallback = t('operationFailed')): string {
  const message = String(error instanceof Error ? error.message : error)
    .replace(/^(?:Error: )?Error invoking remote method '[^']+': Error: /, '')
    .replace(/^Error:\s*/, '')
    .trim();
  const trace = message.match(/\n(?:Trace ID：|Trace ID: )([0-9a-f]{32})$/);
  if (trace)
    return `${errorGuidance(error, message.slice(0, -trace[0].length), fallback)}\n${t('traceId', { traceId: trace[1] })}`;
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
    // i18n-ignore: legacy Portal rollback journal.
    if (message.startsWith('Portal 更新失败，已恢复旧服务：'))
      return portalFailureMessages['registration-restored'];
    // i18n-ignore: legacy Portal restore failure.
    if (message.startsWith('升级失败且恢复未完成')) return portalFailureMessages['restore-failed'];
    // i18n-ignore: legacy startup registration failure.
    if (message.startsWith('旧服务登记已恢复，但恢复启动方式失败'))
      return portalFailureMessages['resume-failed'];
    // i18n-ignore: legacy missing journal failure.
    if (message.startsWith('升级失败且恢复记录缺失'))
      return portalFailureMessages['restore-record-missing'];
    if (/Failed to get '(?:appData|userData|sessionData)' path/i.test(message))
      return t('configUnavailable');
    if (
      /Config file not found:\s*status|不支持状态命令|cannot report its supervisor status/i.test(
        message,
      )
    )
      return portalFailureMessages['unsupported-status'];
    if (
      /powershell(?:\.exe)?[^\n]*(?:ENOENT|not found)|(?:ENOENT|not found)[^\n]*powershell/i.test(
        message,
      )
    )
      return t('shellUnavailable');
    // i18n-ignore: legacy runtime deployment failure.
    if (message.startsWith('Portal 运行时目录重命名失败') || runtimeRenameDestination(message))
      return portalFailureMessages['runtime-directory-busy'];
  }
  // IPC and saved notices may only retain text. Match a code at an error
  // boundary so a directory or filename containing EPERM cannot classify it.
  const code =
    systemError?.code ??
    message.match(
      /(?:^|[:：]\s*|\b(?:connect|listen|getaddrinfo)\s+|\bspawn [^\r\n]+?\s+)(E[A-Z0-9]+)\b/m,
    )?.[1];
  switch (code) {
    case 'EACCES':
      return systemError?.path ? t('fileAccessDenied') : t('accessDenied');
    case 'EPERM':
      return t('operationDenied');
    case 'EBUSY':
      return t('resourceBusy');
    case 'ENOSPC':
      return t('diskFull');
    case 'ENOENT':
      return /(?:^|[\\/])powershell(?:\.exe)?$/i.test(systemError?.path ?? '')
        ? t('shellUnavailable')
        : t('fileNotFound');
    case 'ETIMEDOUT':
      return t('operationTimeout');
  }
  if (!systemError) {
    if (/Access is denied|访问被拒绝|权限不足/i.test(message)) return t('accessDenied');
    if (/Config file not found:/i.test(message)) return t('fileNotFound');
    if (/timed out|超时/i.test(message)) return t('operationTimeout');
  }
  if (/^E[A-Z0-9]+(?:$|:\s)/.test(message)) return fallback;
  if (
    !message ||
    message.length > 110 ||
    /[\r\n]|CLIXML|<Objs?\b|<S\s|_x[0-9a-f]{4}_|FullyQualifiedErrorId|CategoryInfo|RuntimeException|\bspawn\b|[a-z]:[\\/]|\\\\|\bat\s+\S+\(/i.test(
      message,
    )
  )
    return fallback;
  return message;
}
