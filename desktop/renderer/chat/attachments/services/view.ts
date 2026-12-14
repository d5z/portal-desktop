import { t } from '../../../shared/locales/attachments';
import { attachmentJSON, attachmentRecord, attachmentId } from './messages';
export function attachmentContentURL(
  endpoint: string,
  id: string,
  inline = false,
  artifact?: string,
) {
  const path =
    `/api/attachments/${encodeURIComponent(id)}` +
    (artifact ? `/artifacts/${encodeURIComponent(artifact)}` : '') +
    '/content';
  return (
    'beings://chat' +
    path +
    '?endpoint=' +
    encodeURIComponent(endpoint) +
    (inline ? '&inline=true' : '')
  );
}
export function viewRequest(endpoint: string, signal: AbortSignal) {
  return (path: string, init: RequestInit = {}) =>
    fetch('beings://chat' + path, {
      ...init,
      headers: {
        ...Object.fromEntries(new Headers(init.headers)),
        'X-Portal-Being-Endpoint': endpoint,
      },
      signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
    });
}
export interface ParsedSegment {
  text: string;
  location?: { page?: number; start_seconds?: number; end_seconds?: number };
}

export async function parsedPage(
  endpoint: string,
  id: string,
  result: string,
  cursor: string | null,
  signal: AbortSignal,
) {
  const page = await attachmentJSON(
    viewRequest(endpoint, signal),
    `/api/attachments/${encodeURIComponent(id)}/parsed?limit=20&parse_result_id=${encodeURIComponent(result)}` +
      (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
  );
  if (
    !attachmentRecord(page) ||
    page.attachment_id !== id ||
    page.parse_result_id !== result ||
    !Array.isArray(page.segments) ||
    (page.next_cursor != null && typeof page.next_cursor !== 'string') ||
    !page.segments.every(
      (s: unknown): s is ParsedSegment =>
        attachmentRecord(s) &&
        typeof s.text === 'string' &&
        (s.location == null ||
          (attachmentRecord(s.location) &&
            [s.location.page, s.location.start_seconds, s.location.end_seconds].every(
              (value) => value == null || typeof value === 'number',
            ))),
    )
  )
    throw new Error(t('parsedContentVersionMismatch'));
  const report = Array.isArray(page.artifacts)
    ? page.artifacts.find(
        (artifact: unknown): artifact is { artifact_id: string } =>
          attachmentRecord(artifact) &&
          artifact.name === 'content.md' &&
          attachmentId(artifact.artifact_id),
      )
    : undefined;
  return {
    segments: page.segments,
    next_cursor: page.next_cursor ?? null,
    report: report?.artifact_id,
  };
}
