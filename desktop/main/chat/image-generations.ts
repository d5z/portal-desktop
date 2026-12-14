import { t } from '../locales/chat';
import type { Connection } from './connection';
import { generationSnapshot } from '../../shared/files/generation';

const route =
  /^\/api\/being-service\/v1\/generations\/(gen_[A-Za-z0-9_-]{1,124}|by-request\/[A-Za-z0-9_-]{1,128})$/;
export function imageGenerationRoute(path: string) {
  return path.startsWith('/api/being-service/v1/generations');
}
function origin(raw: string) {
  const url = new URL(raw);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  )
    throw new Error('Invalid gateway');
  return url.origin;
}
async function readBody(response: Response) {
  const limit = 1024 * 1024;
  if (Number(response.headers.get('content-length')) > limit) {
    await response.body?.cancel();
    throw new Error('Response too large');
  }
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.length;
      if (size > limit) throw new Error('Response too large');
      chunks.push(chunk.value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks, size);
}
export async function handleImageGeneration(
  request: Request,
  connection: Connection,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<Response> {
  const local = new URL(request.url),
    match = route.exec(local.pathname);
  if (request.method !== 'GET')
    return Response.json({ error: t('imageQueriesOnlySupportGet') }, { status: 405 });
  if (!match || local.search)
    return Response.json({ error: t('invalidImageGenerationQuery') }, { status: 400 });
  if (request.headers.get('X-Portal-Being-Endpoint') !== connection.endpoint)
    return Response.json({ error: t('switchBackToTheOriginalBeing') }, { status: 409 });
  // A generation ID is owner-checked by the gateway. A request key is only unique within its Being.
  if (
    match[1].startsWith('by-request/') &&
    request.headers.get('X-Portal-Generation-Being') !== connection.being
  )
    return Response.json({ error: t('imageReceiptMismatch') }, { status: 409 });
  if (connection.authMode === 'relay_header')
    return Response.json({ error: t('imageQueriesRequireLoomAuthentication') }, { status: 409 });
  const gateway = origin(process.env.PORTAL_ATTACHMENT_GATEWAY_URL || 'https://beings.town');
  const heart = origin(process.env.PORTAL_ATTACHMENT_HEART_BASE_URL || 'https://echo.beings.town');
  if (
    new URL(connection.endpoint).origin !== heart ||
    (heart !== 'https://echo.beings.town' && !process.env.PORTAL_ATTACHMENT_GATEWAY_URL)
  )
    return Response.json({ error: t('thisHeartHasNoMatchingImage') }, { status: 409 });
  const response = await fetcher(`${gateway}${local.pathname}`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${connection.token}`,
      'X-Being-Id': connection.being,
      Accept: 'application/json',
    },
    signal,
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
  });
  const headers = {
    'Cache-Control': 'no-store',
    'Content-Type': response.headers.get('Content-Type') || 'application/json',
  };
  if (!response.ok) {
    const body = await readBody(response);
    // A misconfigured gateway can echo its Authorization header in a diagnostic.
    const safe = body.includes(connection.token)
      ? body.toString('utf8').replaceAll(connection.token, '[redacted]')
      : body;
    return new Response(safe, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  const snapshot = generationSnapshot(
    JSON.parse((await readBody(response)).toString('utf8')),
    gateway,
  );
  if (
    match[1].startsWith('by-request/')
      ? snapshot.client_request_id !== match[1].slice(11)
      : snapshot.id !== match[1]
  )
    throw new Error('Generation identity mismatch');
  return Response.json(snapshot, { status: response.status, headers });
}
