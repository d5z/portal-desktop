import { clauseSeparator } from '../i18n';
import { t } from '../locales/common';
/** Never expose signed URLs or credentials from transport exceptions. */
export function attachmentError(error: unknown): string {
  const value = error as
    { name?: string; message?: string; code?: string; cause?: unknown } | undefined;
  if (value?.name === 'TimeoutError') return t('requestTimeout');
  if (value?.name === 'AbortError') return t('uploadInterrupted');
  const message = typeof value?.message === 'string' ? value.message : t('unknownError');
  const safe = message
    .replace(/https?:\/\/[^\s"'<>]+/gi, t('serviceAddress'))
    .replace(/(Bearer\s+)\S+/gi, (_, prefix) => prefix + t('redacted'))
    .replace(
      /((?:token|secret|signature|authorization|credential)[\w-]*\s*[=:]\s*)[^\s&,;]+/gi,
      (_, prefix) => prefix + t('redacted'),
    );
  const code =
    typeof value?.code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(value.code) ? value.code : '';
  const cause = value?.cause && value.cause !== error ? attachmentErrorCause(value.cause) : '';
  return [safe.slice(0, 300), code, cause].filter(Boolean).join(clauseSeparator);
}
function attachmentErrorCause(cause: unknown): string {
  const value = cause as { code?: unknown; name?: unknown };
  return typeof value?.code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(value.code)
    ? value.code
    : '';
}

/** Matches Beings-Town's deployment example; Gateway may enforce a lower limit. */
export const MAX_ATTACHMENT_BYTES = 128 * 1024 * 1024;
/** The legacy Web/Heart Base64 transport has not migrated to the Gateway pipeline. */
export const LEGACY_WEB_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const ATTACHMENT_TRANSFER_TIMEOUT_MS = 330000;

/** The parser owns job completion. Cancellation and session teardown still abort the request. */
export function attachmentRequestSignal(path: string, method: string, ...signals: AbortSignal[]) {
  const route = path.split('?', 1)[0];
  if (!/^\/api\/(?:media-jobs\/[^/]+|attachments\/[^/]+\/(?:parse|parsed))$/.test(route)) {
    const transfer =
      (method === 'POST' && route === '/api/attachments') || route.endsWith('/content');
    signals.push(AbortSignal.timeout(transfer ? ATTACHMENT_TRANSFER_TIMEOUT_MS : 60_000));
  }
  return AbortSignal.any(signals);
}
