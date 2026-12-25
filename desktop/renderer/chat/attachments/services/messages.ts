import {
  attachmentContextHeading,
  attachmentMessageId as messageID,
  localAttachmentMessageId,
} from '../../../../shared/chat/guide';
import { t } from '../../../shared/locales/attachments';
import { marked } from 'marked';

export interface AttachmentPart {
  type: 'attachment';
  attachment_id: string;
  name: string;
  mime: string;
  size: number;
  parse_status: string;
  job_id?: string | null;
  parse_result_id?: string | null;
  progress?: {
    stage: string;
    // Older gateway reports expose a stage and artifact without counters.
    completed?: number;
    total?: number | null;
    unit?: string | null;
    report?: { artifact_id: string } | null;
  } | null;
}
export interface AttachmentMessage {
  version: 1;
  message_id: string;
  channel: string;
  scene_id: string;
  scene_label?: string;
  created_at: number;
  delivery_status: string;
  parts: ({ type: 'text'; text: string } | AttachmentPart)[];
}
export const attachmentRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
export const attachmentId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9_-]{1,160}$/.test(value);

export function attachmentProgressData(
  value: unknown,
): value is NonNullable<AttachmentPart['progress']> {
  return (
    attachmentRecord(value) &&
    typeof value.stage === 'string' &&
    (value.completed === undefined || typeof value.completed === 'number') &&
    (value.total == null || typeof value.total === 'number') &&
    (value.unit == null || typeof value.unit === 'string') &&
    (value.report == null ||
      (attachmentRecord(value.report) && attachmentId(value.report.artifact_id)))
  );
}

export { attachmentContextHeading };
export function messageMarker(id: string) {
  if (!messageID.test(id)) throw new Error(t('invalidAttachmentMessageId'));
  return `[attachment-message:v1:${id}]`;
}
export function messageReferences(text: string, ref?: string): string[] {
  if (ref && messageID.test(ref)) return [ref];
  if (ref && localAttachmentMessageId.test(ref)) return [];
  const footer =
    /(?:^|\n)\[attachment-message:v1:(msg_[a-f0-9]{64}(?:,msg_[a-f0-9]{64})*)\][ \t\r\n]*$/.exec(
      text,
    );
  if (!footer) return [];
  // The transport appends its footer after the parsed excerpt, which may end
  // inside an unfinished code fence. Legacy bare footers must be outside code.
  // i18n-ignore: Match both CRLF and LF variants of the attachment envelope.
  const hasAttachmentContext =
    text.includes(`${attachmentContextHeading}\n附件："`) ||
    text.includes(`${attachmentContextHeading}\r\n附件："`);
  if (!hasAttachmentContext && marked.lexer(text).at(-1)?.type !== 'paragraph') return [];
  return [...new Set(footer[1].split(','))];
}
function isAttachmentMessage(value: unknown): value is AttachmentMessage {
  return (
    attachmentRecord(value) &&
    value.version === 1 &&
    typeof value.message_id === 'string' &&
    messageID.test(value.message_id) &&
    typeof value.scene_id === 'string' &&
    typeof value.channel === 'string' &&
    (value.scene_label === undefined || typeof value.scene_label === 'string') &&
    Number.isFinite(value.created_at) &&
    typeof value.delivery_status === 'string' &&
    ['pending', 'sending', 'accepted', 'unknown', 'failed', 'cancelled'].includes(
      value.delivery_status,
    ) &&
    Array.isArray(value.parts) &&
    value.parts.length <= 201 &&
    value.parts.every(
      (part: unknown) =>
        attachmentRecord(part) &&
        (part.type === 'text'
          ? typeof part.text === 'string'
          : part.type === 'attachment' &&
            attachmentId(part.attachment_id) &&
            typeof part.name === 'string' &&
            typeof part.mime === 'string' &&
            typeof part.size === 'number' &&
            Number.isSafeInteger(part.size) &&
            part.size >= 0 &&
            typeof part.parse_status === 'string' &&
            (part.job_id == null || attachmentId(part.job_id)) &&
            (part.parse_result_id == null || typeof part.parse_result_id === 'string') &&
            (part.progress == null || attachmentProgressData(part.progress))),
    )
  );
}

export function validateMessage(value: unknown, expected?: string): AttachmentMessage {
  if (!isAttachmentMessage(value) || (expected && value.message_id !== expected))
    throw new Error(t('invalidAttachmentMessageResponse'));
  return value;
}
export type AttachmentRequest = (path: string, init?: RequestInit) => Promise<Response>;
export async function attachmentJSON(
  request: AttachmentRequest,
  path: string,
  init?: RequestInit,
): Promise<unknown> {
  const response = await request(path, init);
  const value: unknown = await response.json().catch((error) => {
    if (!response.ok)
      throw Object.assign(
        new Error(t('attachmentRequestFailedStatus', { status: response.status })),
        { status: response.status },
      );
    throw error;
  });
  if (!response.ok) {
    const error = attachmentRecord(value) ? value.error : undefined;
    const code = attachmentRecord(error) && typeof error.code === 'string' ? error.code : '';
    const friendly: Record<string, string> = {
      FILE_TOO_LARGE: t('fileExceedsTheGatewaySizeLimit'),
      MULTIMODAL_DISABLED: t('attachmentServiceDisabled'),
      MULTIMODAL_NOT_ENABLED: t('attachmentsUnavailableForThisBeing'),
    };
    throw Object.assign(
      new Error(
        (Object.hasOwn(friendly, code) && friendly[code]) ||
          (typeof error === 'string'
            ? error
            : t('attachmentRequestFailedStatusValue', {
                status: response.status,
                value: code ? ': ' + code : '',
              })),
      ),
      { status: response.status },
    );
  }
  return value;
}
const viewLimit = 100;
export class AttachmentMessages {
  cache = new Map<string, AttachmentMessage>();
  private pending = new Map<string, Promise<AttachmentMessage>>();
  constructor(
    private request: AttachmentRequest,
    private endpoint?: string,
  ) {
    if (endpoint)
      try {
        const saved = JSON.parse(sessionStorage.getItem('attachment-views:' + endpoint) || '[]');
        if (Array.isArray(saved))
          for (const row of saved.slice(-viewLimit)) {
            try {
              const view = validateMessage(row);
              if (view.delivery_status === 'accepted') this.cache.set(view.message_id, view);
            } catch {
              /* Ignore corrupt entries. */
            }
          }
      } catch {
        /* Storage may be unavailable. */
      }
  }
  remember(view: AttachmentMessage) {
    this.cache.delete(view.message_id);
    this.cache.set(view.message_id, view);
    if (this.cache.size > viewLimit) this.cache.delete(this.cache.keys().next().value!);
    if (this.endpoint && view.delivery_status === 'accepted')
      try {
        sessionStorage.setItem(
          'attachment-views:' + this.endpoint,
          JSON.stringify([...this.cache.values()].filter((v) => v.delivery_status === 'accepted')),
        );
      } catch {
        /* Preserve in-memory previews if storage is full. */
      }
  }
  async get(id: string, refresh = false) {
    if (!messageID.test(id)) throw new Error(t('invalidMessageId'));
    if (!refresh && this.cache.has(id)) return this.cache.get(id)!;
    let promise = this.pending.get(id);
    if (!promise) {
      promise = this.read(id)
        .then((value) => {
          const view = validateMessage(value, id);
          this.remember(view);
          return view;
        })
        .finally(() => this.pending.delete(id));
      this.pending.set(id, promise);
    }
    return promise;
  }
  private async read(id: string) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await attachmentJSON(this.request, `/api/attachment-messages/${id}`);
      } catch (error) {
        const status = attachmentRecord(error) ? error.status : undefined;
        if (
          attempt >= 2 ||
          !(
            error instanceof TypeError ||
            status === 429 ||
            (typeof status === 'number' && status >= 500)
          )
        )
          throw error;
        await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
      }
    }
  }
  async create(key: string, body: unknown) {
    const value = validateMessage(
      await attachmentJSON(this.request, '/api/attachment-messages', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify(body),
      }),
    );
    this.remember(value);
    return value;
  }
  async update(id: string, body: unknown) {
    if (!messageID.test(id)) throw new Error(t('invalidMessageId'));
    const value = validateMessage(
      await attachmentJSON(this.request, `/api/attachment-messages/${id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      id,
    );
    this.remember(value);
    return value;
  }
  async list() {
    const result: AttachmentMessage[] = [],
      cursors = new Set<string>();
    let cursor: string | null = null;
    do {
      const page = await attachmentJSON(
        this.request,
        '/api/attachment-messages?limit=100' +
          (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''),
      );
      if (!attachmentRecord(page) || !Array.isArray(page.messages))
        throw new Error(t('invalidAttachmentMessageList'));
      for (const row of page.messages) {
        const view = validateMessage(row);
        this.remember(view);
        result.push(view);
      }
      const next = page.next_cursor;
      if (next != null && (typeof next !== 'string' || cursors.has(next)))
        throw new Error(t('duplicateAttachmentMessagePage'));
      cursor = next ?? null;
      if (cursor) cursors.add(cursor);
    } while (cursor);
    return result;
  }
}

// The coordinator and mounted bubbles share reads; unmounting one bubble must not abort another reader.
const readers = new Map<string, AttachmentMessages>();
export function attachmentMessageReader(endpoint: string, request: AttachmentRequest) {
  let reader = readers.get(endpoint);
  if (!reader) {
    reader = new AttachmentMessages(request, endpoint);
    readers.set(endpoint, reader);
  }
  return reader;
}
export function releaseAttachmentMessageReader(endpoint: string, reader: AttachmentMessages) {
  if (readers.get(endpoint) === reader) readers.delete(endpoint);
}
export function hasCachedAttachmentMessages(endpoint: string, ids: string[]) {
  if (!ids.length) return false;
  const cache = readers.get(endpoint)?.cache;
  return !!cache && ids.every((id) => cache.has(id));
}
