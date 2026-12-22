export { attachComputerStream } from './computer-stream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { appMethods, computerMethod } from './app-routes';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { homeBase, siteBase } from '../desktop/shared/home/environment';
import { llmMethods } from '../desktop/shared/llm';
import { accountMethods, homeChatMethods } from '../desktop/shared/home/onboarding';
export { attachmentAPI } from './attachment-api';

export function webSettings(dev: boolean, env = process.env, vite = false) {
  const explicit = env.PORTAL_WEB_PUBLIC_URL
    ? new URL(siteBase(env.PORTAL_WEB_PUBLIC_URL))
    : undefined;
  const loopback = explicit && ['localhost', '127.0.0.1', '[::1]'].includes(explicit.hostname);
  const host = env.HOST || (loopback ? explicit.hostname.replace(/^\[|\]$/g, '') : '127.0.0.1');
  const port = Number(env.PORT || (loopback && explicit.port) || (dev || vite ? 5174 : 4174));
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid PORT');
  const portalBase = explicit?.href ?? (dev ? 'http://127.0.0.1:' + port + '/' : undefined);
  const accountBase = siteBase(env.BEING_HOME_BASE_URL || homeBase(dev));
  const clientId =
    env.PORTAL_WEB_CLIENT_ID ||
    (accountBase === homeBase(true) ? 'being-portal-web-dev' : undefined);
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
  return { host, port, portalBase, sites, accountBase, clientId };
}

export function portalServer({ sites, accountBase, clientId }: ReturnType<typeof webSettings>) {
  if (!sites.length) return;
  const routes = new Map<string, string>([
    ['api/v1/me/files', 'GET'],
    ['api/v1/me/files/content', 'GET'],
    ['auth/session', 'GET'],
    ['auth/login', 'POST'],
    ['auth/logout', 'POST'],
    ['auth/callback', 'GET'],
  ]);
  for (const [path, method] of Object.entries(accountMethods)) routes.set('api' + path, method);
  for (const [path, method] of Object.entries(homeChatMethods))
    routes.set('api/v1/me/heart/chat' + path, method);
  const modelRoutes = new Map(
    Object.entries(llmMethods).map(
      ([path, methods]) => ['api/v1/me/heart/chat' + path, methods] as const,
    ),
  );
  return async (req: IncomingMessage, res: ServerResponse, next: () => void) => {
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
    if (path === 'web-config.json') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(
        JSON.stringify({
          mode: 'server',
          apiBase: '',
          portalBase: portal.href,
          accountBase,
          clientId,
        }),
      );
      return;
    }
    if (!/^(auth|api)\//.test(path)) {
      if (/^(loom-api|attachment-api)\//.test(path)) return fail(404);
      req.url = '/' + path + url.search;
      return next();
    }
    const method = routes.get(path) ?? computerMethod(path);
    const methods: readonly string[] = method
      ? [method]
      : (modelRoutes.get(path) ?? appMethods(path));
    if (!methods.length) return fail(404);
    if (!methods.includes(req.method || '')) return fail(405);
    const write = req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH';
    const callback = path === 'auth/callback';
    if (
      (callback &&
        req.headers['x-being-portal'] !== undefined &&
        req.headers['x-being-portal'] !== portal.href) ||
      (!callback &&
        (req.headers['x-being-portal'] !== portal.href ||
          (req.headers.origin && req.headers.origin !== portal.origin) ||
          (write && req.headers.origin !== portal.origin) ||
          ((path.startsWith('api/') || path === 'auth/logout') &&
            !req.headers['x-being-expected-user'])))
    )
      return fail(403);
    // Browser navigations to auth/callback cannot supply a custom request header.
    const headers = new Headers({ 'X-Being-Portal': portal.href });
    for (const key of ['accept', 'cookie', 'content-type', 'origin', 'x-being-expected-user']) {
      const value = req.headers[key];
      if (typeof value === 'string') headers.set(key, value);
    }
    const key = req.headers['idempotency-key'];
    if (write && computerMethod(path) && typeof key === 'string')
      headers.set('Idempotency-Key', key);
    const controller = new AbortController();
    res.once('close', () => controller.abort());
    try {
      const response = await fetch(new URL('portal/' + path + url.search, accountBase), {
        method: req.method,
        headers,
        redirect: 'manual',
        signal: controller.signal,
        ...(write ? { body: Readable.toWeb(req), duplex: 'half' } : {}),
      } as RequestInit);
      const cookies = response.headers.getSetCookie();
      if (cookies.length) res.setHeader('Set-Cookie', cookies);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('X-Accel-Buffering', 'no');
      for (const key of ['content-type', 'location', 'retry-after']) {
        const value = response.headers.get(key);
        if (value) res.setHeader(key, value);
      }
      res.writeHead(response.status);
      if (response.body)
        await pipeline(
          Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>),
          res,
        );
      else res.end();
    } catch {
      if (!res.headersSent && !res.destroyed) fail(502);
      else res.destroy();
    }
  };
}
