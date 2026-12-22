import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import {
  feedbackFileLimit,
  feedbackLogArchive,
  feedbackId,
  feedbackTickets,
  feedbackUploads,
} from '../../shared/home/feedback';
import { objectGrant } from '../chat/object-storage';
import type { HomeClient } from './client';
import { HomeError } from './protocol';

export type FeedbackLogCollector = (destination: string, signal: AbortSignal) => Promise<string>;

type Grant = ReturnType<typeof objectGrant> & { expires: number };

/** Presigned URLs never leave main. A handle is valid only in this Home context. */
export class HomeFeedback {
  private grants = new Map<string, Grant>();
  private lifetime = new AbortController();

  constructor(private put: typeof fetch = fetch) {}

  reset() {
    this.lifetime.abort();
    this.lifetime = new AbortController();
    this.grants.clear();
  }

  private offer(signed: { expires_at: string }) {
    const grant = objectGrant(signed, 'PUT');
    const expires = Date.parse(signed.expires_at);
    if (!Number.isFinite(expires)) throw new HomeError(502, 'invalid_response');
    const path = feedbackUploads + '/' + randomUUID() + '/content';
    this.grants.set(path, { ...grant, expires });
    return path;
  }

  async handle(request: Request, client: HomeClient, collectLogs?: FeedbackLogCollector) {
    const url = new URL(request.url);
    if (url.search) return new Response(null, { status: 400 });
    const path = url.pathname;
    const signal = AbortSignal.any([request.signal, this.lifetime.signal]);
    if (path === feedbackLogArchive) {
      if (!collectLogs) return new Response(null, { status: 503 });
      return logResponse(collectLogs, signal);
    }
    for (const [key, grant] of this.grants)
      if (grant.expires <= Date.now()) this.grants.delete(key);
    if (request.method === 'PUT') {
      const grant = this.grants.get(path);
      if (!grant) return Response.json({ error: 'feedback_signature_expired' }, { status: 403 });
      this.grants.delete(path);
      // Only one server-sized part (or a small single PUT) is resident at a time.
      const body = await request.blob();
      const result = await this.put(grant.url, {
        method: 'PUT',
        headers: grant.headers,
        body,
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.any([signal, AbortSignal.timeout(120000)]),
      });
      const headers = new Headers();
      for (const name of ['Content-Type', 'ETag']) {
        const value = result.headers.get(name);
        if (value) headers.set(name, value);
      }
      return new Response(result.body, { status: result.status, headers });
    }
    const headers: Record<string, string> = {};
    if (path === feedbackTickets || path === feedbackUploads) {
      const key = request.headers.get('Idempotency-Key') ?? '';
      if (!/^[a-zA-Z0-9_.:-]{1,128}$/.test(key))
        return Response.json(
          { error: key ? 'invalid_idempotency_key' : 'missing_idempotency_key' },
          { status: 400 },
        );
      headers['Idempotency-Key'] = key;
    }
    let body;
    if (request.method === 'POST') {
      const type = request.headers.get('Content-Type') ?? '';
      if (type.split(';')[0].trim().toLowerCase() !== 'application/json')
        return new Response(null, { status: 415 });
      headers['Content-Type'] = type;
      body = await request.text();
      const limit =
        path === feedbackTickets
          ? 256
          : path === feedbackUploads
            ? 64
            : path.endsWith('/parts')
              ? 16
              : 512;
      if (Buffer.byteLength(body) > limit * 1024) return new Response(null, { status: 413 });
    }
    signal.throwIfAborted();
    const result = await client.request<Response>(
      path,
      { method: request.method, headers, body, signal },
      async (response) => response,
    );
    if (path !== feedbackUploads && !path.endsWith('/parts')) return result;
    const data = await result.json();
    signal.throwIfAborted();
    if (typeof data?.file_id !== 'string' || !feedbackId.test(data.file_id))
      throw new HomeError(502, 'invalid_response');
    const file_id = data.file_id;
    if (path.endsWith('/parts')) {
      if (
        path !== feedbackUploads + '/' + file_id + '/parts' ||
        !Array.isArray(data.parts) ||
        data.parts.length > 50
      )
        throw new HomeError(502, 'invalid_response');
      const parts = data.parts.map((part: { part_number: number; expires_at: string }) => ({
        part_number: part.part_number,
        path: this.offer(part),
      }));
      return Response.json({ file_id, parts });
    }
    const { upload_mode, multipart } = data;
    if (upload_mode === 'single_put')
      return Response.json({ file_id, upload_mode, path: this.offer(data.upload) });
    if (
      upload_mode !== 'multipart' ||
      !Number.isSafeInteger(multipart?.part_size_bytes) ||
      multipart.part_size_bytes < 1 ||
      !Number.isSafeInteger(multipart.part_count) ||
      multipart.part_count < 1
    )
      throw new HomeError(502, 'invalid_response');
    return Response.json({
      file_id,
      upload_mode,
      multipart: { part_count: multipart.part_count, part_size_bytes: multipart.part_size_bytes },
    });
  }
}

// Stream the same ZIP as the menu without putting it in Downloads or copying it over IPC.
async function logResponse(collectLogs: FeedbackLogCollector, signal: AbortSignal) {
  const directory = await mkdtemp(path.join(tmpdir(), 'being-feedback-logs-'));
  const cleanup = () => rm(directory, { recursive: true, force: true });
  try {
    const file = await collectLogs(directory, signal);
    const { size } = await stat(file);
    if (size > feedbackFileLimit) throw new HomeError(413, 'feedback_log_too_large');
    signal.throwIfAborted();
    const stream = createReadStream(file, { signal });
    stream.once('close', () => void cleanup().catch(() => {}));
    return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, {
      headers: { 'Content-Type': 'application/zip', 'Content-Length': String(size) },
    });
  } catch (error) {
    await cleanup();
    throw error;
  }
}
