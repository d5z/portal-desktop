import { t } from '../locales/home';
import { createPublicKey, verify } from 'node:crypto';
import {
  HOME_BASE_URL,
  HOME_ORIGIN,
  HOME_PATH_PREFIX,
  resolveHomeResource,
} from '../../shared/home/api';
export { HOME_ORIGIN } from '../../shared/home/api';
export const HOME_CLIENT = 'being-desktop';
export const HOME_CALLBACK = 'http://127.0.0.1:47831/oauth/callback';
export const HOME_LOGIN_RESULT = `${HOME_BASE_URL}/loginDeepPage`;
export const HOME_REQUIRED_SCOPE =
  'openid offline_access being:read being:write account:write files:read computer:read computer:write computer:connect';
export class HomeError extends Error {
  constructor(
    public status: number,
    public code: string,
    public response?: Response,
  ) {
    super(homeErrorMessage(status, code));
  }
}
export function homeErrorMessage(status: number, code = '') {
  if (code === 'kit_connector_management_disabled') return t('quickManagementUnavailable');
  if (code === 'kit_connector_full_plan_required') return t('fullInstallRequired');
  if (code === 'kit_connector_enable_changed' || code === 'needs_auth') return t('scopeChanged');
  if (code === 'kit_connector_enable_in_progress') return t('installing');
  if (code === 'kit_operation_changed') return t('operationChanged');
  if (code === 'kit_operation_in_progress') return t('operationPending');
  if (code === 'kit_installation_removed') return t('reconnectApp');
  if (code === 'kit_heart_binding_required') return t('bindingRequired');
  if (code === 'kit_being_grant_changed') return t('grantChanged');
  if (code === 'connector_account_identity_missing') return t('accountMissing');
  if (code === 'kit_connection_auth_unavailable') return t('authUnavailable');
  if (code === 'invalid_path') return t('invalidPath');
  if (code === 'invalid_grant' || status === 401) return t('signInExpired');
  if (status === 0 || code === 'network') return t('networkError');
  if (status === 400 || status === 422) return t('invalidParameters');
  if (status === 404) return t('appMissing');
  if (code === 'insufficient_scope') return t('missingScope');
  if (status === 403) return t('permissionDenied');
  if (status === 409) return t('conflict');
  if (status === 429) return t('rateLimit');
  if (status === 507) return t('storageFull');
  if (code === 'storage_not_ready') return t('storagePending');
  if (status === 503) return t('serviceUnavailable');
  return t('connectionFailed');
}
export function homeURL(value: string) {
  const url = resolveHomeResource(value);
  if (
    url.origin !== HOME_ORIGIN ||
    (HOME_PATH_PREFIX && !url.pathname.startsWith(HOME_PATH_PREFIX + '/')) ||
    url.username ||
    url.password ||
    url.hash
  )
    throw new Error(t('invalidUrl'));
  return url;
}
export function ticketURL(
  ticket: { ticket: string; expires_at: string; connect_url: string },
  now = Date.now(),
) {
  const url = homeURL(ticket.connect_url);
  const expires = Date.parse(ticket.expires_at);
  if (
    url.pathname !== HOME_PATH_PREFIX + '/desktop/connect' ||
    [...url.searchParams.keys()].join(',') !== 'ticket' ||
    !ticket.ticket ||
    url.searchParams.get('ticket') !== ticket.ticket ||
    !Number.isFinite(expires) ||
    expires <= now
  )
    throw new Error(t('connectionExpired'));
  return url.href;
}
export function viewerNavigation(value: string, computerId: string) {
  try {
    const url = homeURL(value);
    return (
      (url.pathname === HOME_PATH_PREFIX + '/desktop/connect' &&
        [...url.searchParams.keys()].join(',') === 'ticket') ||
      (url.pathname === `${HOME_PATH_PREFIX}/desktop/${computerId}/` && !url.search)
    );
  } catch {
    return false;
  }
}
export function verifyIdentityToken(
  token: string,
  keys: { keys: JsonWebKey[] },
  nonce: string,
  now = Date.now(),
) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) throw new Error();
    const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString());
    const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString());
    const key = keys.keys.find(
      (key) => (key as JsonWebKey & { kid?: string }).kid === header.kid && key.kty === 'RSA',
    );
    if (
      header.alg !== 'RS256' ||
      !key ||
      !verify(
        'RSA-SHA256',
        Buffer.from(parts.slice(0, 2).join('.')),
        createPublicKey({ key: key as import('node:crypto').JsonWebKey, format: 'jwk' }),
        Buffer.from(parts[2], 'base64url'),
      )
    )
      throw new Error();
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (
      claims.iss !== `${HOME_BASE_URL}/oidc/` ||
      !audience.includes(HOME_CLIENT) ||
      (audience.length > 1 && claims.azp !== HOME_CLIENT) ||
      claims.nonce !== nonce ||
      typeof claims.sub !== 'string' ||
      !claims.sub ||
      typeof claims.exp !== 'number' ||
      claims.exp * 1000 <= now ||
      typeof claims.iat !== 'number' ||
      claims.iat * 1000 > now + 60_000
    )
      throw new Error();
    return claims.sub as string;
  } catch {
    throw new Error(t('verificationFailed'));
  }
}
