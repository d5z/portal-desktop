type Environment = 'dev' | 'pre' | 'cn';
declare const PORTAL_DESKTOP_ENVIRONMENT: Environment | undefined;
declare const PORTAL_WEB_ENVIRONMENT: Environment | undefined;
declare const PORTAL_DESKTOP_HOME_DEV: boolean | undefined;

// Forge and Web builds select the deployment. Standalone chat fixtures
// may provide only the older DEV flag.
export const ENVIRONMENT: Environment =
  typeof PORTAL_DESKTOP_ENVIRONMENT !== 'undefined'
    ? PORTAL_DESKTOP_ENVIRONMENT
    : typeof PORTAL_WEB_ENVIRONMENT !== 'undefined'
      ? PORTAL_WEB_ENVIRONMENT
      : typeof PORTAL_DESKTOP_HOME_DEV !== 'undefined' && PORTAL_DESKTOP_HOME_DEV
        ? 'dev'
        : 'pre';

export const TOWN_ENABLED = ENVIRONMENT !== 'cn';
export const DEVTOOLS_ENABLED = ENVIRONMENT !== 'cn';
export const HOME_CHAT_PROXY_ENABLED = ENVIRONMENT !== 'cn';
// Web exposes model routes through Home. The CN desktop uses Heart directly.
export const HEART_MODELS_ENABLED =
  ENVIRONMENT !== 'cn' || typeof PORTAL_DESKTOP_ENVIRONMENT === 'undefined';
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
const cnHeart = 'api.beings.global';
const preHeart = 'echo.beings.town';
export const HEART_ORIGIN = 'https://' + (ENVIRONMENT === 'cn' ? cnHeart : preHeart);

// Manual Loom connections may also point at private deployments.
export function otherHeartEnvironment(hostname: string) {
  return hostname.replace(/\.$/, '') === (ENVIRONMENT === 'cn' ? preHeart : cnHeart);
}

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
