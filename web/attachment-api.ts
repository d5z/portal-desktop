import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { attachmentRoute, handleAttachment, streamUpload } from '../desktop/main/chat/attachments';
import {
  ATTACHMENT_TRANSFER_TIMEOUT_MS,
  MAX_ATTACHMENT_BYTES,
} from '../desktop/shared/files/attachments';

// The browser supplies a Being identity, never an upstream URL or storage grant.
export async function attachmentAPI(req: IncomingMessage, res: ServerResponse, url: URL) {
  const path = url.pathname.slice('/attachment-api'.length);
  const method = req.method || '';
  const being = req.headers['x-being-id'];
  const scene = req.headers['x-portal-scene-id'];
  const token = req.headers.authorization?.match(/^Bearer ([a-zA-Z0-9._~-]{1,4096})$/)?.[1];
  const fail = (code: number) => {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: 'Attachment request failed' }));
  };
  if (!attachmentRoute(path, method)) return fail(404);
  if (!token || typeof being !== 'string' || !/^[\w-]{1,160}$/.test(being)) return fail(401);
  if (method === 'POST' && (typeof scene !== 'string' || !/^[\w:-]{1,160}$/.test(scene)))
    return fail(400);
  if (Number(req.headers['content-length']) > MAX_ATTACHMENT_BYTES) return fail(413);
  const endpoint = 'https://echo.beings.town/' + being;
  const headers = new Headers({ 'X-Portal-Being-Endpoint': endpoint });
  for (const key of [
    'content-type',
    'content-length',
    'idempotency-key',
    'range',
    'x-portal-scene-id',
  ]) {
    const value = req.headers[key];
    if (typeof value === 'string') headers.set(key, value);
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  req.on('aborted', abort);
  res.on('close', abort);
  const signal = AbortSignal.any([
    controller.signal,
    AbortSignal.timeout(ATTACHMENT_TRANSFER_TIMEOUT_MS),
  ]);
  try {
    const request = new Request('https://chat.invalid' + path + url.search, {
      method,
      headers,
      signal,
      ...(method === 'POST' ? { body: Readable.toWeb(req), duplex: 'half' } : {}),
    } as RequestInit);
    const connection = { endpoint, being, token };
    const sceneInfo =
      typeof scene === 'string'
        ? { scene_id: scene, scene_meta: { client: 'town-web', scene_label: 'Loom' } }
        : undefined;
    const response =
      method === 'POST' &&
      path === '/api/attachments' &&
      req.headers.accept === 'application/x-ndjson'
        ? streamUpload(request, connection, sceneInfo, fetch, signal, abort, () => {})
        : await handleAttachment(request, connection, sceneInfo, fetch, signal);
    const outgoing = new Headers({
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    for (const key of ['content-type', 'content-disposition', 'content-range', 'accept-ranges']) {
      const value = response.headers.get(key);
      if (value) outgoing.set(key, value);
    }
    res.writeHead(response.status, Object.fromEntries(outgoing));
    if (response.body)
      await pipeline(
        Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>),
        res,
      );
    else res.end();
  } catch {
    if (!res.headersSent && !res.destroyed) fail(signal.aborted ? 504 : 502);
    else res.destroy();
  } finally {
    req.off('aborted', abort);
    res.off('close', abort);
  }
}
