import { t } from '../locales/chat';
import type { Connection } from './connection';
import { upstreamRequest } from './proxy';

class BeingStatusError extends Error {}

// Verify the saved Being endpoint and credential before starting local tools.
// A failed check does not erase configuration or prevent the client opening.
export async function verifyBeingConnection(
  connection: Connection | null,
  fetcher: typeof fetch,
  diagnostic?: (result: {
    endpoint: string;
    route: string;
    status?: number;
    stage: string;
    durationMs: number;
    ok: boolean;
  }) => void,
): Promise<void> {
  if (!connection) throw new Error(t('beingMissing'));
  const request = upstreamRequest(new Request('beings://chat/api/status'), connection);
  const started = Date.now();
  let stage = 'request',
    statusCode: number | undefined,
    ok = false;
  try {
    const response = await fetcher(request.url, {
      headers: request.headers,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    statusCode = response.status;
    stage = 'http';
    if (response.status === 401 || response.status === 403)
      throw new BeingStatusError(t('invalidCredentials'));
    if (!response.ok || !response.body) throw new BeingStatusError(t('beingOffline'));
    stage = 'response-body';
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        size += next.value.byteLength;
        if (size > 64_000) throw new BeingStatusError(t('invalidStatus'));
        chunks.push(next.value);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    const status = JSON.parse(Buffer.concat(chunks).toString());
    if (
      !status ||
      typeof (status.being_name || status.name) !== 'string' ||
      !(status.being_name || status.name).trim()
    ) {
      throw new BeingStatusError(t('invalidStatus'));
    }
    stage = 'validated';
    ok = true;
  } catch (error) {
    // Never surface a URL containing the saved token from network errors.
    if (error instanceof BeingStatusError) throw error;
    throw new Error(t('connectionUnverified'));
  } finally {
    diagnostic?.({
      endpoint: connection.endpoint,
      route: '/api/status',
      status: statusCode,
      stage,
      durationMs: Date.now() - started,
      ok,
    });
  }
}
