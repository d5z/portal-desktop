import type { HomeAPI } from '../../../shared/home/api';
import { privacyRoutes, type PrivacyAction } from '../../../shared/home/privacy';
import { t } from '../../locales/privacy';

export class PrivacyError extends Error {
  constructor(
    readonly code: string,
    status: number,
  ) {
    const messages: Record<string, string> = {
      verification_failed: t('wrongPassword'),
      stale_revision: t('changed'),
      invalid_transition: t('changed'),
      home_session_changed: t('changed'),
      storage_binding_mismatch: t('mismatch'),
      connector_import_in_progress: t('importing'),
      directory_too_large: t('tooMany'),
      operation_in_progress: t('busy'),
      computer_not_running: t('changed'),
    };
    super(
      messages[code] ??
        ([401, 403].includes(status) ? t('permission') : status === 429 ? t('busy') : t('unknown')),
    );
  }
}
export async function privacyRequest(
  api: Pick<HomeAPI, 'connectorResources'>,
  context: string,
  action: PrivacyAction,
  input: object = {},
) {
  const key = await api.connectorResources?.access();
  if (!key) throw new PrivacyError('insufficient_scope', 403);
  const [path, method] = privacyRoutes[action];
  const url = new URL('beings://desktop' + path);
  const headers: Record<string, string> = { 'X-Connector-Access': key, 'X-Home-Context': context };
  if (method === 'DELETE')
    url.search = new URLSearchParams(input as Record<string, string>).toString();
  else {
    headers['Content-Type'] = 'application/json';
    headers['Idempotency-Key'] = crypto.randomUUID();
  }
  const response = await fetch(url, {
    method,
    credentials: 'omit',
    cache: 'no-store',
    headers,
    body: method === 'POST' ? JSON.stringify(input) : undefined,
  }).catch(() => {
    throw new PrivacyError('network', 0);
  });
  if (method === 'DELETE' && response.status === 204) return {};
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) throw new PrivacyError(result?.error, response.status);
  return result as { status?: string; deleted_count?: number; usage_refreshed?: boolean };
}
