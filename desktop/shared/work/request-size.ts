import { t } from '../locales/work';

// A size rejection needs an edit. WorkSubmissionRejected offers an unchanged replay.
export class WorkRequestTooLarge extends Error {}

// Some providers return structured errors. Pi may retain just the provider's message.
// Only display explicit size facts, never the raw body or an inferred attachment.
export function requestSizeDetails(text: string) {
  let object: unknown;
  let bytes: unknown;
  if (text.startsWith('{')) {
    try {
      const data = JSON.parse(text);
      const error = typeof data.error === 'object' && data.error ? data.error : data;
      object = error.object;
      bytes = error.limit_bytes;
      const message = error.message ?? data.error;
      text = typeof message === 'string' ? message : '';
    } catch {
      return '';
    }
  }
  // i18n-data: Portal and provider error formats.
  const match =
    /^(request body|request|请求体|[\p{L}\d_.-]{1,96}\.\w+)\s*(?:exceeds?\s+(?:the\s+)?|超过\s*)(\d+(?:\.\d+)?\s*(?:[KMG]i?B|bytes?))\b/iu.exec(
      text,
    );
  if (!object && match?.[1].includes('.')) object = match[1];
  const limit =
    typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes > 0
      ? bytes % 1048576 === 0
        ? `${bytes / 1048576} MiB`
        : `${bytes} B`
      : match?.[2];
  return [
    typeof object === 'string' &&
      /^[\p{L}\d._ -]{1,100}$/u.test(object) &&
      t('oversizedObject', { object }),
    limit && t('sizeLimit', { limit }),
  ]
    .filter(Boolean)
    .join(' ');
}
