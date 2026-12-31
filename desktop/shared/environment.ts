type Environment = 'dev' | 'pre' | 'cn';
declare const PORTAL_DESKTOP_ENVIRONMENT: Environment | undefined;
declare const PORTAL_DESKTOP_HOME_DEV: boolean | undefined;

// Forge fixes the deployment for every desktop entry point. Web and standalone
// chat fixtures have their own deployment and only specify the DEV protocol.
export const ENVIRONMENT: Environment =
  typeof PORTAL_DESKTOP_ENVIRONMENT !== 'undefined'
    ? PORTAL_DESKTOP_ENVIRONMENT
    : typeof PORTAL_DESKTOP_HOME_DEV !== 'undefined' && PORTAL_DESKTOP_HOME_DEV
      ? 'dev'
      : 'pre';

export const TOWN_ENABLED = ENVIRONMENT !== 'cn';
export const DEVTOOLS_ENABLED = ENVIRONMENT !== 'cn';
export const HOME_CHAT_PROXY_ENABLED = ENVIRONMENT !== 'cn';
export const HEART_MODELS_ENABLED = ENVIRONMENT !== 'cn';
export const HEART_PROXY_ENV = ENVIRONMENT === 'cn' ? 'cn' : 'pre';
export const CHANNEL_ATTACHMENTS_ENABLED = ENVIRONMENT !== 'cn';
export const GATEWAY_ORIGIN =
  ENVIRONMENT === 'cn' ? 'https://api.meetbeing.cn' : 'https://beings.town';
export const HOME_BASE_URL =
  ENVIRONMENT === 'cn'
    ? GATEWAY_ORIGIN
    : ENVIRONMENT === 'dev'
      ? 'https://dev.beings.town/being-home'
      : 'https://home.beings.town';
export const HOME_ACCOUNT_URL =
  ENVIRONMENT === 'cn' ? 'https://account.meetbeing.cn' : HOME_BASE_URL;
export const HEART_ORIGIN =
  ENVIRONMENT === 'cn' ? 'https://api.beings.global' : 'https://echo.beings.town';

// Local key only. Keep the spelling used by existing CN profiles even when
// Home moves the HTTP directory. Network requests always use the real endpoint.
export function beingStorageKey(endpoint: string, being?: string) {
  return ENVIRONMENT === 'cn' &&
    being &&
    endpoint.startsWith(HEART_ORIGIN + '/') &&
    endpoint.endsWith('/')
    ? `${HEART_ORIGIN}/${being}/`
    : endpoint;
}
