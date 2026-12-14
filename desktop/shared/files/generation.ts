import { t } from '../locales/common';
/** Client receipt protocol; deliberately contains no credentials or image URLs. */
export interface ImageGenerationJob {
  index: number;
  title: string;
  submission: 'accepted' | 'rejected' | 'unknown';
  generation_id: string | null;
  client_request_id: string;
  error_code: string | null;
}
export interface ImageGenerationReceipt {
  type: 'being.image-generation';
  version: 1;
  being_id: string;
  jobs: ImageGenerationJob[];
}
export const generationKey = /^[A-Za-z0-9_-]{1,128}$/;
export const generationId = /^gen_[A-Za-z0-9_-]{1,124}$/;
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value: Record<string, unknown>, keys: string[]) =>
  Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const nullableString = (value: unknown): value is string | null =>
  value === null || (typeof value === 'string' && value.length <= 256);

export function isImageGenerationText(text: string) {
  return /^\s*\{/.test(text) && /"type"\s*:\s*"being\.image-generation"/.test(text.slice(0, 4096));
}
export function parseImageGenerationReceipt(text: string): ImageGenerationReceipt | null {
  if (text.length > 64 * 1024) return null;
  try {
    const value: unknown = JSON.parse(text);
    if (
      !object(value) ||
      !exactKeys(value, ['type', 'version', 'being_id', 'jobs']) ||
      value.type !== 'being.image-generation' ||
      value.version !== 1 ||
      typeof value.being_id !== 'string' ||
      !generationKey.test(value.being_id) ||
      !Array.isArray(value.jobs) ||
      !value.jobs.length ||
      value.jobs.length > 24
    )
      return null;
    const keys = new Set<string>(),
      ids = new Set<string>();
    const jobs: ImageGenerationJob[] = [];
    for (const [i, job] of value.jobs.entries()) {
      if (
        !object(job) ||
        !exactKeys(job, [
          'index',
          'title',
          'submission',
          'generation_id',
          'client_request_id',
          'error_code',
        ]) ||
        job.index !== i + 1 ||
        typeof job.title !== 'string' ||
        !job.title.trim() ||
        job.title.length > 200 ||
        (job.submission !== 'accepted' &&
          job.submission !== 'rejected' &&
          job.submission !== 'unknown') ||
        typeof job.client_request_id !== 'string' ||
        !generationKey.test(job.client_request_id) ||
        !(
          job.generation_id === null ||
          (typeof job.generation_id === 'string' && generationId.test(job.generation_id))
        ) ||
        (job.submission === 'accepted' && job.generation_id === null) ||
        (job.submission === 'rejected' && job.generation_id !== null) ||
        !nullableString(job.error_code) ||
        keys.has(job.client_request_id) ||
        (job.generation_id && ids.has(job.generation_id))
      )
        return null;
      keys.add(job.client_request_id);
      if (job.generation_id) ids.add(job.generation_id);
      jobs.push({
        index: job.index,
        title: job.title,
        submission: job.submission,
        generation_id: job.generation_id,
        client_request_id: job.client_request_id,
        error_code: job.error_code,
      });
    }
    return { type: value.type, version: value.version, being_id: value.being_id, jobs };
  } catch {
    return null;
  }
}
export const generationStatuses = [
  'queued',
  'running',
  'uncertain',
  'succeeded',
  'failed',
  'cancelled',
] as const;
export interface GeneratedImage {
  id: string;
  attachment_id: string;
  view_url: string;
  mime: string;
}
export interface GenerationSnapshot {
  id: string;
  client_request_id: string;
  status: (typeof generationStatuses)[number];
  stage: string;
  deadline: number;
  poll_after_ms: number;
  required_action: string | null;
  error_code: string | null;
  availability: 'pending' | 'available' | 'expired';
  outputs: GeneratedImage[];
}
/** Validate the upstream response, strip echoed prompts and all unrelated fields. */
export function generationSnapshot(value: unknown, gateway: string): GenerationSnapshot {
  const status = object(value) && generationStatuses.find((status) => status === value.status);
  if (
    !status ||
    typeof value.id !== 'string' ||
    !generationId.test(value.id) ||
    typeof value.client_request_id !== 'string' ||
    !generationKey.test(value.client_request_id) ||
    typeof value.stage !== 'string' ||
    value.stage.length > 128 ||
    typeof value.deadline !== 'number' ||
    !Number.isSafeInteger(value.deadline) ||
    value.deadline <= 0 ||
    typeof value.poll_after_ms !== 'number' ||
    !Number.isSafeInteger(value.poll_after_ms) ||
    value.poll_after_ms < 0 ||
    !nullableString(value.error_code) ||
    !(
      value.required_action === null || value.required_action === 'operator_reconciliation_required'
    ) ||
    (value.availability !== 'pending' &&
      value.availability !== 'available' &&
      value.availability !== 'expired')
  )
    throw new Error('Invalid generation response');
  const outputs: GeneratedImage[] = [];
  if (value.status === 'succeeded' && value.availability === 'available') {
    if (
      !object(value.manifest) ||
      value.manifest.version !== 1 ||
      value.manifest.kind !== 'image' ||
      !Array.isArray(value.manifest.outputs) ||
      !value.manifest.outputs.length ||
      value.manifest.outputs.length > 16
    )
      throw new Error('Missing image manifest');
    for (const out of value.manifest.outputs) {
      if (
        !object(out) ||
        typeof out.id !== 'string' ||
        out.id.length > 256 ||
        !object(out.attachment) ||
        out.attachment.source !== 'being-service' ||
        typeof out.attachment.attachment_id !== 'string' ||
        !/^att_[A-Za-z0-9_-]{1,124}$/.test(out.attachment.attachment_id) ||
        typeof out.mime !== 'string' ||
        !/^image\/(png|jpeg|webp|gif|avif)$/.test(out.mime) ||
        typeof out.view_url !== 'string' ||
        out.view_url.length > 16384
      )
        throw new Error('Invalid image output');
      const url = new URL(out.view_url);
      if (
        url.origin !== gateway ||
        url.protocol !== 'https:' ||
        url.username ||
        url.password ||
        url.hash ||
        url.pathname !== `/api/being-service/v1/assets/${out.attachment.attachment_id}/view` ||
        !url.searchParams.get('token')
      )
        throw new Error('Invalid image URL');
      outputs.push({
        id: out.id,
        attachment_id: out.attachment.attachment_id,
        view_url: out.view_url,
        mime: out.mime,
      });
    }
  }
  return {
    id: value.id,
    client_request_id: value.client_request_id,
    status,
    stage: value.stage,
    deadline: value.deadline,
    poll_after_ms: value.poll_after_ms,
    required_action: value.required_action,
    error_code: value.error_code,
    availability: value.availability,
    outputs,
  };
}
export function generationWait(
  snapshot: GenerationSnapshot,
  now = Date.now(),
): { delay?: number; notice?: string } {
  if (snapshot.status === 'uncertain' || snapshot.required_action)
    return { notice: t('imageUncertain') };
  if (['succeeded', 'failed', 'cancelled'].includes(snapshot.status)) return {};
  if (snapshot.deadline <= now) return { notice: t('imageDeadline') };
  return {
    delay: Math.min(Math.max(1000, snapshot.poll_after_ms), 60000, snapshot.deadline - now),
  };
}

export type ImageGenerationBlock =
  | { kind: 'text'; id: string; text: string }
  | { kind: 'receipt'; id: string; text: string; receipt: ImageGenerationReceipt | null };
const marker = /"type"\s*:\s*"being\.image-generation"/;

/** Scan one JSON object, respecting braces inside strings and escaped quotes. */
function objectEnd(text: string, start: number) {
  let depth = 0,
    quoted = false,
    escaped = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) return i + 1;
  }
  return text.length;
}
function isReceipt(source: string) {
  if (!marker.test(source)) return false;
  try {
    return JSON.parse(source)?.type === 'being.image-generation';
  } catch {
    return /^\s*\{/.test(source);
  }
}
/** Only standalone objects and json/being-image-generation fences are executable receipts.
 * Inline code, quoted examples, ordinary JSON, and other code languages stay text.
 * Exact receipt validation remains separate from this presentation-only extraction.
 */
export function imageGenerationBlocks(text: string): ImageGenerationBlock[] {
  if (!text.includes('being.image-generation'))
    return text ? [{ kind: 'text', id: 'text-0', text }] : [];
  const blocks: ImageGenerationBlock[] = [];
  let cursor = 0,
    plainStart = 0;
  function receipt(start: number, end: number, source: string) {
    if (start > plainStart)
      blocks.push({ kind: 'text', id: `text-${plainStart}`, text: text.slice(plainStart, start) });
    blocks.push({
      kind: 'receipt',
      id: `receipt-${start}`,
      text: source,
      receipt: parseImageGenerationReceipt(source),
    });
    plainStart = end;
  }
  while (cursor < text.length) {
    const lineEnd = text.indexOf('\n', cursor),
      next = lineEnd < 0 ? text.length : lineEnd + 1;
    const line = text.slice(cursor, lineEnd < 0 ? text.length : lineEnd);
    const fence = /^ {0,3}(`{3,}|~{3,})\s*([^\r]*)\r?$/.exec(line);
    if (fence) {
      const markerChar = fence[1][0],
        length = fence[1].length,
        language = fence[2].trim().toLowerCase();
      let close = next,
        end = text.length;
      while (close < text.length) {
        const endLine = text.indexOf('\n', close),
          after = endLine < 0 ? text.length : endLine + 1;
        const candidate = text.slice(close, endLine < 0 ? text.length : endLine).trim();
        if (candidate.length >= length && [...candidate].every((char) => char === markerChar)) {
          end = after;
          break;
        }
        close = after;
      }
      const source = text.slice(next, close);
      if (['json', 'being-image-generation', ''].includes(language) && isReceipt(source))
        receipt(cursor, end, source);
      cursor = end;
      continue;
    }
    const object = /^ {0,3}\{/.exec(line);
    if (object) {
      const start = cursor + object[0].length - 1,
        end = objectEnd(text, start),
        source = text.slice(start, end);
      if (isReceipt(source)) receipt(cursor, end, source);
      // Skip entire ordinary objects, including nested receipt-shaped examples.
      cursor = end;
      if (cursor < text.length && text[cursor] === '\n') cursor++;
      continue;
    }
    cursor = next;
  }
  if (plainStart < text.length)
    blocks.push({ kind: 'text', id: `text-${plainStart}`, text: text.slice(plainStart) });
  return blocks;
}
