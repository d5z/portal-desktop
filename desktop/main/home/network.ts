import { connectorResourceMethods } from '../../shared/connector-resources';
import { personalResourceMethods } from '../../shared/personal-center';
import { randomUUID } from 'node:crypto';
import { CONNECTOR_NETWORK_METHODS, CONNECTOR_NETWORK_ROUTES } from '../../shared/home';
import { publicErrorMessage } from '../../shared/errors';
import { HomeError } from './protocol';

/** Renderer-visible requests reuse the trusted Connector handlers; Home tokens stay in main. */
export class ConnectorNetwork {
  readonly key = randomUUID();
  resource?: (request: Request) => Promise<Response>;
  readonly handlers = new Map<string, (...args: any[]) => unknown>();
  constructor(private shellURL: () => string) {}

  async handle(request: Request): Promise<Response> {
    const shell = new URL(this.shellURL());
    const origin = `${shell.protocol}//${shell.host}`;
    const headers = { 'Access-Control-Allow-Origin': origin, 'Cache-Control': 'no-store', Vary: 'Origin', 'Access-Control-Expose-Headers': 'X-Connector-Error' };
    const url = new URL(request.url);
    const resourceMethods = personalResourceMethods(url.pathname) ?? connectorResourceMethods(url.pathname);
    if (resourceMethods) {
      if (request.headers.has('Origin') && request.headers.get('Origin') !== origin) return new Response(null, { status: 403 });
      const resourceHeaders = { ...headers, 'Access-Control-Allow-Methods': resourceMethods.join(', '),
        'Access-Control-Allow-Headers': 'Content-Type, X-Connector-Access, X-Home-Session, X-Home-Endpoint' };
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: resourceHeaders });
      if (request.headers.get('X-Connector-Access') !== this.key) return new Response(null, { status: 403, headers: resourceHeaders });
      try {
        const upstream = await this.resource?.(request) ?? new Response(null, { status: 503 });
        const responseHeaders = new Headers(upstream.headers);
        for (const [name, value] of Object.entries(resourceHeaders)) responseHeaders.set(name, value);
        return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
      } catch (error) {
        return Response.json({ error: error instanceof HomeError ? error.code : 'connector_request_failed' }, {
          status: error instanceof HomeError && error.status >= 400 ? error.status : 502, headers: resourceHeaders,
        });
      }
    }
    const routeMatch = (template: string) => {
      const actual = url.pathname.split('/');
      const expected = template.split('/');
      if (actual.length !== expected.length || !expected.every((segment, index) => segment.startsWith(':') || segment === actual[index])) return;
      return expected.flatMap((segment, index) => segment.startsWith(':') ? [decodeURIComponent(actual[index])] : []);
    };
    const routeOperations = Object.entries(CONNECTOR_NETWORK_ROUTES).flatMap(([operation, template]) => {
      const args = routeMatch(template);
      return args ? [{ operation: operation as keyof typeof CONNECTOR_NETWORK_METHODS, args }] : [];
    });
    const matched = routeOperations.find(item => request.method === 'OPTIONS' || CONNECTOR_NETWORK_METHODS[item.operation] === request.method);
    const operation = (matched?.operation || '') as keyof typeof CONNECTOR_NETWORK_METHODS;
    const callback = this.handlers.get(operation);
    if (!callback || (request.headers.has('Origin') && request.headers.get('Origin') !== origin)) return new Response(null, { status: 403 });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: {
      ...headers, 'Access-Control-Allow-Methods': [...new Set(routeOperations.map(item => CONNECTOR_NETWORK_METHODS[item.operation]))].join(', '),
      'Access-Control-Allow-Headers': 'Content-Type, X-Connector-Access',
    } });
    if (request.headers.get('X-Connector-Access') !== this.key) return new Response(null, { status: 403, headers });
    if (request.method !== CONNECTOR_NETWORK_METHODS[operation]) return new Response(null, { status: 405, headers });
    let args: unknown;
    try { args = request.method === 'GET' ? JSON.parse(url.searchParams.get('args') || '[]') : await request.json(); }
    catch { return Response.json({ error: '无效的 Connector 请求。' }, { status: 400, headers }); }
    if (operation === 'report-local-kit-history') {
      if (!args || typeof args !== 'object' || Array.isArray(args)) return Response.json({ error: '无效的 Connector 请求。' }, { status: 400, headers });
      args = [args];
    }
    if (!Array.isArray(args)) return Response.json({ error: '无效的 Connector 请求。' }, { status: 400, headers });
    try {
      const value = await callback(...(matched?.args || []), ...args);
      if (value instanceof Response) return new Response(value.body, { status: value.status, headers: { ...headers, 'Content-Type': value.headers.get('Content-Type') || 'application/json' } });
      if (value === undefined) return new Response(null, { status: 204, headers });
      const rejected = operation === 'lifecycle' && (value as { accepted: boolean }).accepted === false;
      return Response.json(value, { status: rejected ? 409 : 200, headers });
    } catch (error) {
      if (error instanceof HomeError && error.response) return new Response(error.response.body, {
        status: error.status, headers: { ...headers, 'Content-Type': error.response.headers.get('Content-Type') || 'application/octet-stream',
          'X-Connector-Error': encodeURIComponent(error.message) },
      });
      return Response.json({ error: publicErrorMessage(error, 'Connector 请求失败，请重试。') }, {
        status: error instanceof HomeError && error.status >= 400 ? error.status : 502, headers,
      });
    }
  }
}
