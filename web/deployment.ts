import { siteBase } from '../desktop/shared/home/environment';
import { HOME_BASE_URL } from '../desktop/shared/home/api';
import { t } from './locales';
export interface WebDeployment {
  mode: 'server' | 'static';
  apiBase: string;
  townOrigin?: string;
  portal?: { base: string; home: string; direct?: boolean; clientId?: string };
}
export function parseDeployment(value: unknown, origin: string): WebDeployment {
  const data = value as Record<string, unknown> | null;
  if (!data || !['server', 'static'].includes(String(data.mode)))
    throw new Error(t('invalidSiteConnectionSettings'));
  if (typeof data.apiBase !== 'string') throw new Error(t('invalidSiteApiUrl'));
  let apiBase = '';
  if (data.apiBase) {
    const url = new URL(data.apiBase, origin);
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    )
      throw new Error(t('theSiteApiUrlMustUse'));
    apiBase = url.href.replace(/\/+$/, '');
  }
  let townOrigin: string | undefined;
  if (data.townOrigin !== undefined) {
    if (typeof data.townOrigin !== 'string') throw new Error(t('invalidTownUrl'));
    const url = new URL(data.townOrigin);
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== '/'
    )
      throw new Error(t('useAnHttpsDomainForTown'));
    townOrigin = url.origin;
  }
  let portal: WebDeployment['portal'];
  if (data.portalBase !== undefined) {
    const base = siteBase(String(data.portalBase));
    if (new URL(base).origin !== origin) throw Error(t('invalidSiteApiUrl'));
    const home = siteBase(String(data.accountBase ?? HOME_BASE_URL));
    const direct = data.mode === 'static' && data.directPortal === true;
    if (
      direct &&
      new URL(home).origin !== origin &&
      !(base === 'https://www.meetbeing.com/being-web/' && home === HOME_BASE_URL + '/')
    )
      throw Error(t('invalidSiteApiUrl'));
    portal = {
      ...(direct && { direct }),
      base,
      home,
      clientId: typeof data.clientId === 'string' ? data.clientId : undefined,
    };
  }
  return {
    ...(portal && { portal }),
    mode: data.mode as WebDeployment['mode'],
    apiBase,
    ...(townOrigin ? { townOrigin } : {}),
  };
}
let pending: Promise<WebDeployment> | undefined;
export function loadDeployment(): Promise<WebDeployment> {
  return (pending ??= fetch('./web-config.json', {
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  })
    .then(async (response) => {
      if (!response.ok) throw new Error(t('deploymentLoadFailed'));
      return parseDeployment(await response.json(), location.origin);
    })
    .catch((error) => {
      pending = undefined;
      throw error;
    }));
}
