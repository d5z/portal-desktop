import { siteBase } from '../desktop/shared/home/environment';
import { t } from './locales';
export interface WebDeployment {
  mode: 'server' | 'static';
  apiBase: string;
  townOrigin?: string | null;
  portal?: {
    base: string;
    home: string;
    api: string;
    issuer: string;
    clientId: string;
  };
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
  let townOrigin: string | null | undefined;
  if (data.townOrigin === null) townOrigin = null;
  else if (data.townOrigin !== undefined) {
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
  if (
    [data.portalBase, data.accountBase, data.homeApi, data.issuer, data.clientId].some(
      (value) => value !== undefined,
    )
  ) {
    const address = (value: unknown) => {
      if (typeof value !== 'string' || !value) throw Error(t('invalidSiteApiUrl'));
      return siteBase(value);
    };
    const base = address(data.portalBase);
    if (
      new URL(base).origin !== origin ||
      typeof data.clientId !== 'string' ||
      !/^[a-zA-Z0-9_-]+$/.test(data.clientId)
    )
      throw Error(t('invalidSiteApiUrl'));
    portal = {
      base,
      home: address(data.accountBase),
      api: address(data.homeApi),
      issuer: address(data.issuer),
      clientId: data.clientId,
    };
  }
  return {
    ...(portal && { portal }),
    mode: data.mode as WebDeployment['mode'],
    apiBase,
    ...(townOrigin !== undefined ? { townOrigin } : {}),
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
