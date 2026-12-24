import type { IncomingMessage, ServerResponse } from 'node:http';
import { siteBase } from '../desktop/shared/home/environment';
export { attachmentAPI } from './attachment-api';

export function webSettings(dev: boolean, env = process.env, vite = false) {
  const explicit = env.PORTAL_WEB_PUBLIC_URL
    ? new URL(siteBase(env.PORTAL_WEB_PUBLIC_URL))
    : undefined;
  const loopback = explicit && ['localhost', '127.0.0.1', '[::1]'].includes(explicit.hostname);
  const host = env.HOST || (loopback ? explicit.hostname.replace(/^\[|\]$/g, '') : '127.0.0.1');
  const port = Number(env.PORT || (loopback && explicit.port) || (dev || vite ? 5174 : 4174));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid PORT');
  const portalBase = explicit?.href;
  const clientId = env.PORTAL_WEB_CLIENT_ID;
  const accountBase = env.BEING_HOME_BASE_URL;
  const homeApi = env.WEB_HOME_API_URL;
  const issuer = env.WEB_OAUTH_ISSUER;
  const fields = [portalBase, homeApi, accountBase, issuer, clientId];
  if (fields.some(Boolean) && !fields.every(Boolean))
    throw Error('Portal requires public URL, Home API, account URL, OAuth issuer and client ID');
  const additional =
    env.PORTAL_WEB_ADDITIONAL_URLS?.split(',').map((value) => siteBase(value.trim())) ?? [];
  if (additional.length && !portalBase)
    throw Error('Set PORTAL_WEB_PUBLIC_URL before adding sites');
  const sites = portalBase
    ? [portalBase, ...additional]
        .map((base) => new URL(base))
        .sort((a, b) => b.pathname.length - a.pathname.length)
    : [];
  const keys = new Set<string>();
  for (const site of sites) {
    const key = site.host + site.pathname;
    if (keys.has(key)) throw Error('Ambiguous Portal host and path: ' + key);
    keys.add(key);
  }
  const environment = env.WEB_DEPLOY_ENV;
  return { host, port, portalBase, sites, accountBase, homeApi, issuer, clientId, environment };
}

export function siteMiddleware({
  sites,
  accountBase,
  homeApi,
  issuer,
  clientId,
  environment,
}: ReturnType<typeof webSettings>) {
  if (!sites.length) return;
  return (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const fail = (status: number) => {
      res.writeHead(status, { 'Cache-Control': 'no-store' });
      res.end();
    };
    // Route by the configured public Host and longest path prefix. Never trust forwarded
    // host headers or caller-provided site URLs to select an OAuth redirect.
    const raw = req.url || '/';
    if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return fail(400);
    const url = new URL(raw, sites[0].origin);
    const portal = sites.find(
      (site) =>
        site.host === req.headers.host &&
        (url.pathname.startsWith(site.pathname) || url.pathname === site.pathname.slice(0, -1)),
    );
    if (!portal) return fail(404);
    if (!url.pathname.startsWith(portal.pathname)) {
      res.writeHead(308, { Location: portal.pathname + url.search });
      res.end();
      return;
    }
    const path = url.pathname.slice(portal.pathname.length);
    if (!['GET', 'HEAD'].includes(req.method || '')) return fail(405);
    if (path === 'web-config.json') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(
        JSON.stringify({
          mode: 'server',
          environment,
          apiBase: '',
          portalBase: portal.href,
          accountBase,
          homeApi,
          issuer,
          clientId,
        }),
      );
      return;
    }
    if (/^(auth|api|v1|desktop|loom-api|attachment-api)\//.test(path)) return fail(404);
    req.url = '/' + path + url.search;
    next();
  };
}
