import { chatHttpFailure, chatNetworkFailure } from '../../shared/chat/network';
import { ENVIRONMENT } from '../../shared/environment';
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
    failure?: string;
    code?: string;
    durationMs: number;
    ok: boolean;
  }) => void,
): Promise<void> {
  if (!connection) throw new Error(t('beingMissing'));
  const request = upstreamRequest(new Request('beings://chat/api/status'), connection);
  const started = Date.now();
  const signal = AbortSignal.timeout(8000);
  let failure: string | undefined;
  let code: string | undefined;
  let stage = 'request',
    statusCode: number | undefined,
    ok = false;
  try {
    const response = await fetcher(request.url, {
      headers: request.headers,
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal,
    });
    statusCode = response.status;
    stage = 'http';
    if (!response.ok) {
      // CN Heart rejects an invalid Being token with 403 on the status probe.
      failure =
        ENVIRONMENT === 'cn' && connection.authMode === 'relay_header' && response.status === 403
          ? 'credentials'
          : chatHttpFailure(response.status);
      if (failure === 'credentials') throw new BeingStatusError(t('invalidCredentials'));
      if (failure === 'forbidden') throw new BeingStatusError(t('beingForbidden'));
      if (failure === 'timeout') throw new BeingStatusError(t('beingTimeout'));
      throw new BeingStatusError(t('beingOffline'));
    }
    if (!response.body) throw new BeingStatusError(t('invalidStatus'));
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
    // Older PRE responses only include a display name. CN always requires the
    // case-sensitive ID, and an explicit ID on a relay binding must agree.
    const name = status?.being_name || status?.name;
    if (
      connection.authMode === 'relay_header' &&
      (ENVIRONMENT === 'cn' || status?.being_id !== undefined)
        ? status?.being_id !== connection.being
        : typeof name !== 'string' || !name.trim()
    ) {
      throw new BeingStatusError(t('invalidStatus'));
    }
    stage = 'validated';
    ok = true;
  } catch (error) {
    // Never surface a URL containing the saved token from network errors.
    if (error instanceof BeingStatusError || error instanceof SyntaxError) {
      failure ??= 'invalid-response';
      throw error instanceof BeingStatusError ? error : new BeingStatusError(t('invalidStatus'));
    }
    ({ failure, code } = chatNetworkFailure(error, signal));
    throw new Error(failure === 'timeout' ? t('beingTimeout') : t('connectionUnverified'));
  } finally {
    diagnostic?.({
      endpoint: connection.endpoint,
      route: '/api/status',
      status: statusCode,
      stage,
      failure,
      code,
      durationMs: Date.now() - started,
      ok,
    });
  }
}
