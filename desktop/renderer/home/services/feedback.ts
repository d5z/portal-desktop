import type { FeedbackDraft } from '../../../shared/chat/feedback';
import type { ConnectorAccess } from '../../../shared/home/connectors';
import {
  feedbackFileLimit,
  feedbackId,
  feedbackImageLimit,
  feedbackLogArchive,
  feedbackTickets,
  feedbackUploads,
  recoveryEmail,
} from '../../../shared/home/feedback';
import type { DesktopAPI } from '../../../shared/types';
import { t } from '../../locales/feedback';
import { feedbackSubmitted, markFeedbackSubmitted } from '../../shared/services/feedback-status';

export type FeedbackEntry =
  | { kind: 'client' }
  | { kind: 'message'; text: string }
  | { kind: 'draft'; text: string; category?: FeedbackDraft['category']; replyId: string };
export type FeedbackInput = {
  email: string;
  description: string;
  category: string;
  source: 'client_entry' | 'conversation';
  screenshot?: File;
  images: File[];
  includeLog: boolean;
};
export type FeedbackProgress = 'sending' | 'collecting' | { index: number; count: number };
type Upload = {
  key: string;
  id?: string;
  multipart?: { file_id: string; multipart: { part_count: number; part_size_bytes: number } };
  parts: Map<number, string>;
};

function validEmail(email: string) {
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function isFeedbackImage(file: File) {
  return file.size > 0 && /^image\/(png|jpeg|gif|webp)$/.test(file.type);
}

export function feedbackInputError({ images, screenshot, email, description }: FeedbackInput) {
  if (images.length > feedbackImageLimit) return 'imageLimit';
  const files = screenshot ? [screenshot, ...images] : images;
  if (!files.every(isFeedbackImage)) return 'invalidFile';
  if (
    files.some((file) => file.size > feedbackFileLimit) ||
    files.reduce((sum, file) => sum + file.size, 0) > feedbackFileLimit * 2
  )
    return 'limit';
  if (!validEmail(email) || !description.trim() || description.length > 65535) return 'invalid';
}

function failureMessage(status: number, code: string) {
  if (code === 'feedback_log_unavailable') return t('logFailed');
  if (status === 503) return t('unavailable');
  if (status === 429) return t('busy');
  if (status === 413) return t('limit');
  if (code === 'feedback_signature_expired') return t('retryUpload');
  if (status === 401 || status === 403) return t('permission');
  if (
    code === 'single_put_expired' ||
    code.startsWith('feedback_upload_') ||
    code === 'feedback_file_not_found'
  )
    return t('changed');
  if (status >= 400 && status < 500) return t('badRequest');
  return t('failed');
}

class FeedbackFailure extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(failureMessage(status, code));
  }
}

export class FeedbackConflict extends Error {}

/** One form owns its upload reservations, completed parts and ambiguous submission. */
export class FeedbackSubmission {
  private uploads = new WeakMap<File, Upload>();
  private log?: File;
  private formKey: string = crypto.randomUUID();
  private separate = false;
  private submitted = false;
  private active?: AbortController;
  constructor(
    private api: Pick<DesktopAPI, 'feedbackContext' | 'platform'> & {
      home?: { connectorResources?: Pick<ConnectorAccess, 'access'> };
    },
    private context: string,
  ) {}
  startSeparateTicket() {
    this.formKey = crypto.randomUUID();
    this.separate = true;
    // The original ticket may already own the uploaded files.
    this.uploads = new WeakMap();
  }

  cancel() {
    this.active?.abort();
  }

  private async request(path: string, signal: AbortSignal, body?: string | Blob, key?: string) {
    const access = await this.api.home?.connectorResources?.access();
    if (!access) throw new FeedbackFailure(401, '');
    const response = await fetch('beings://desktop' + path, {
      method: body instanceof Blob ? 'PUT' : body ? 'POST' : 'GET',
      credentials: 'omit',
      cache: 'no-store',
      signal,
      headers: {
        'X-Connector-Access': access,
        'X-Home-Context': this.context,
        ...(typeof body === 'string' && { 'Content-Type': 'application/json' }),
        ...(key && { 'Idempotency-Key': key }),
      },
      body,
    });
    if (!response.ok) {
      if (body instanceof Blob && response.status === 403)
        throw new FeedbackFailure(403, 'feedback_signature_expired');
      const data = await response.json().catch(() => null);
      throw new FeedbackFailure(response.status, typeof data?.error === 'string' ? data.error : '');
    }
    return response;
  }

  async verifiedEmail(signal: AbortSignal): Promise<string | undefined> {
    const data = await (await this.request(recoveryEmail, signal)).json();
    if (
      typeof data?.verified_time === 'string' &&
      Number.isFinite(Date.parse(data.verified_time)) &&
      typeof data.email === 'string' &&
      validEmail(data.email)
    )
      return data.email;
  }

  private async upload(file: File, signal: AbortSignal) {
    let upload = this.uploads.get(file);
    if (upload?.id) return upload.id;
    if (!upload) {
      upload = { key: crypto.randomUUID(), parts: new Map() };
      this.uploads.set(file, upload);
    }
    const metadata = {
      kind: file === this.log ? 'log' : 'screenshot',
      filename: file.name,
      mime: file.type,
      size_bytes: file.size,
    };
    const reservation =
      upload.multipart ??
      (await (
        await this.request(feedbackUploads, signal, JSON.stringify(metadata), upload.key)
      ).json());
    const id = reservation.file_id;
    if (!feedbackId.test(id)) throw Error();
    const base = feedbackUploads + '/' + id;
    if (reservation.upload_mode === 'single_put') {
      try {
        await this.request(reservation.path, signal, file);
      } catch (error) {
        if (error instanceof FeedbackFailure && [403, 409].includes(error.status)) {
          this.uploads.delete(file);
          throw new FeedbackFailure(409, 'single_put_expired');
        }
        throw error;
      }
    } else {
      const { part_count, part_size_bytes } = reservation.multipart;
      if (Math.ceil(file.size / part_size_bytes) !== part_count) throw Error();
      upload.multipart = reservation;
      const completed = upload.parts;
      const missing = Array.from({ length: part_count }, (_, i) => i + 1).filter(
        (n) => !completed.has(n),
      );
      while (missing.length) {
        const part_numbers = missing.splice(0, 3);
        const signed = await (
          await this.request(base + '/parts', signal, JSON.stringify({ part_numbers }))
        ).json();
        await Promise.all(
          part_numbers.map(async (n) => {
            const part = signed.parts.find((p: { part_number: number }) => p.part_number === n);
            const bytes = file.slice((n - 1) * part_size_bytes, n * part_size_bytes);
            const result = await this.request(part.path, signal, bytes);
            const etag = result.headers.get('ETag');
            if (!etag) throw Error();
            completed.set(n, etag);
          }),
        );
      }
      const parts = Array.from(completed, ([part_number, etag]) => ({ part_number, etag })).sort(
        (a, b) => a.part_number - b.part_number,
      );
      const result = await (
        await this.request(base + '/complete', signal, JSON.stringify({ parts }))
      ).json();
      if (result.file_id !== id || result.size_bytes !== file.size || result.status !== 'uploaded')
        throw Error();
    }
    upload.id = id;
    return id as string;
  }

  async submit(
    input: FeedbackInput,
    progress: (stage: FeedbackProgress) => void,
    cardKey?: string,
  ): Promise<void> {
    if (this.submitted || (cardKey && feedbackSubmitted(cardKey))) return;
    if (this.active) throw Error(t('sending'));
    const error = feedbackInputError(input);
    if (error) throw Error(t(error));
    const controller = (this.active = new AbortController());
    const { signal } = controller;
    try {
      const { version, arch, osVersion } = await this.api.feedbackContext();
      signal.throwIfAborted();
      const files = [...input.images];
      if (input.screenshot) files.unshift(input.screenshot);
      if (input.includeLog) {
        if (!this.log) {
          progress('collecting');
          try {
            const response = await this.request(feedbackLogArchive, signal);
            const archive = await response.blob();
            if (
              archive.type !== 'application/zip' ||
              !archive.size ||
              archive.size !== Number(response.headers.get('Content-Length'))
            )
              throw Error();
            this.log = new File([archive], 'Being-logs.zip', { type: archive.type });
          } catch (error) {
            if (error instanceof FeedbackFailure && error.status === 413) throw error;
            throw new FeedbackFailure(503, 'feedback_log_unavailable');
          }
        }
        files.push(this.log);
      }
      if (files.reduce((total, f) => total + f.size, 0) > feedbackFileLimit * 2)
        throw new FeedbackFailure(413, '');
      const attachment_ids: string[] = [];
      for (const file of files) {
        progress({ index: attachment_ids.length + 1, count: files.length });
        attachment_ids.push(await this.upload(file, signal));
      }
      signal.throwIfAborted();
      progress('sending');
      const { email, description, source, category } = input;
      const body = JSON.stringify({
        source,
        email,
        description,
        ...(category && { category }),
        client_version: version,
        platform:
          this.api.platform === 'darwin'
            ? 'macos'
            : this.api.platform === 'win32'
              ? 'windows'
              : this.api.platform,
        client_context: { os_version: osVersion, arch },
        ...(attachment_ids.length && { attachment_ids }),
      });
      // Keep the card key across edits until the user explicitly starts another ticket.
      // Do not put the account or conversation identifiers into request headers.
      let key = this.formKey;
      if (cardKey && !this.separate) {
        const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(cardKey));
        key =
          'feed.v1.' +
          Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
      }
      try {
        const response = await this.request(feedbackTickets, signal, body, key);
        const data = await response.json();
        if (typeof data?.feedback_id !== 'string' || !feedbackId.test(data.feedback_id))
          throw Error();
      } catch (error) {
        if (
          error instanceof FeedbackFailure &&
          error.status === 409 &&
          error.code === 'idempotency_conflict'
        )
          throw new FeedbackConflict(t('conflict'));
        throw error;
      }
      this.submitted = true;
      if (cardKey) markFeedbackSubmitted(cardKey);
    } catch (error) {
      if (signal.aborted) throw Error(t('cancelled'));
      controller.abort();
      if (error instanceof FeedbackConflict) throw error;
      if (error instanceof FeedbackFailure) {
        if (error.code.startsWith('feedback_upload_') || error.code === 'feedback_file_not_found')
          this.uploads = new WeakMap();
        throw error;
      }
      throw Error(t('failed'));
    } finally {
      this.active = undefined;
    }
  }
}
