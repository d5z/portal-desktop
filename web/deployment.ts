import { siteBase } from '../desktop/shared/home/environment';
import { t } from './locales';

const loginSites = {
  dev: 'https://dev.beings.town/being-home/',
  pre: 'https://home.beings.town/',
  cn: 'https://account.meetbeing.cn/',
};
const cnHomeApi = 'https://api.meetbeing.cn/';

export interface WebDeployment {
  mode: 'server' | 'static';
  environment?: keyof typeof loginSites;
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
  const environment = data.environment;
  if (
    environment !== undefined &&
    environment !== 'dev' &&
    environment !== 'pre' &&
    environment !== 'cn'
  )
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
  if (environment === 'cn' || data.townOrigin === null) townOrigin = null;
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
    if (environment) {
      // The issuer redirects to the login page and supplies its one-time challenge.
      const account = loginSites[environment];
      const issuer = (environment === 'cn' ? cnHomeApi : account) + 'oidc/';
      if (portal.home !== account || portal.issuer !== issuer)
        throw Error(t('invalidSiteConnectionSettings'));
      if (
        environment === 'cn' &&
        (portal.api !== cnHomeApi || portal.base !== 'https://www.meetbeing.cn/being-web/')
      )
        throw Error(t('invalidSiteConnectionSettings'));
    }
  }
  return {
    ...(environment && { environment }),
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
      const deployment = parseDeployment(await response.json(), location.origin);
      if (deployment.environment)
        document.documentElement.dataset.environment = deployment.environment;
      return deployment;
    })
    .catch((error) => {
      pending = undefined;
      throw error;
    }));
}
