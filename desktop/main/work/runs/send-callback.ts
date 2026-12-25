import { t } from '../../locales/work';
import { portalRequest } from '../portal';
import type { WorkEndpoint, WorkState } from '../runtime';

export async function sendPortalCallback(
  ctx: WorkState,
  runtime: WorkEndpoint,
  pathname: string,
  payload: object,
) {
  const response = await portalRequest(
    ctx,
    runtime,
    pathname,
    payload,
    AbortSignal.timeout(30_000),
    {},
  ).catch(() => undefined);
  if (response?.ok) return { delivered: true };
  const status = response?.status;
  const retry =
    status === undefined || status >= 500 || status === 408 || status === 409 || status === 429;
  return {
    delivered: false,
    error: status ? t('receiptDeliveryFailed', { status }) : t('receiptEndpointUnavailable'),
    retryAt: retry ? Date.now() + 30_000 : undefined,
  };
}
