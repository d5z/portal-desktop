import { accountMethod } from '../../shared/home/onboarding';
import { t } from '../locales/home';
import { privacyRoute, privacyRoutes } from '../../shared/home/privacy';
import { connectorResourceMethods } from '../../shared/home/connectors';
import { randomUUID } from 'node:crypto';
import type { HomeConnectors } from './connectors';
import { CONNECTOR_NETWORK_ROUTES, type ConnectorOperation } from '../../shared/home/api';
import { publicErrorMessage } from '../../shared/errors';
import { HomeError } from './protocol';

const routes = (Object.keys(CONNECTOR_NETWORK_ROUTES) as ConnectorOperation[]).map((operation) => {
  const { method, path } = CONNECTOR_NETWORK_ROUTES[operation];
  return { operation, method, segments: path.split('/') };
});

/** Only these Home operations are available to the renderer. Home tokens stay in main. */
export class ConnectorNetwork {
  readonly key = randomUUID();
  account?: (request: Request) => Promise<Response>;
  privacy?: (request: Request) => Promise<Response>;
  resource?: (request: Request) => Promise<Response>;
  connectors?: HomeConnectors;
  constructor(private shellURL: () => string) {}

  async handle(request: Request): Promise<Response> {
    const shell = new URL(this.shellURL());
    const origin = `${shell.protocol}//${shell.host}`;
    const headers = {
      'Access-Control-Allow-Origin': origin,
      'Cache-Control': 'no-store',
      Vary: 'Origin',
      'Access-Control-Expose-Headers': 'X-Connector-Error',
    };
    const url = new URL(request.url);
    if (request.headers.has('Origin') && request.headers.get('Origin') !== origin)
      return new Response(null, { status: 403 });
    const privacy = privacyRoute(url.pathname);
    const account = accountMethod(url.pathname);
    const resourceMethods = account
      ? [account]
      : privacy
        ? [privacyRoutes[privacy][1]]
        : connectorResourceMethods(url.pathname);
    if (resourceMethods) {
      const resourceHeaders = {
        ...headers,
        'Access-Control-Allow-Methods': resourceMethods.join(', '),
        'Access-Control-Allow-Headers':
          privacy || account
            ? 'Content-Type, X-Connector-Access, X-Home-Context, Idempotency-Key'
            : 'Content-Type, X-Connector-Access, X-Home-Session, X-Home-Endpoint',
        'Access-Control-Expose-Headers': privacy
          ? 'Location'
          : account
            ? 'ETag'
            : 'X-Connector-Error',
      };
      if (request.method === 'OPTIONS')
        return new Response(null, { status: 204, headers: resourceHeaders });
      if (request.headers.get('X-Connector-Access') !== this.key)
        return new Response(null, { status: 403, headers: resourceHeaders });
      try {
        if (!resourceMethods.some((method) => method === request.method))
          return new Response(null, { status: 405, headers: resourceHeaders });
        const handler = account ? this.account : privacy ? this.privacy : this.resource;
        const upstream = (await handler?.(request)) ?? new Response(null, { status: 503 });
        const responseHeaders = new Headers(upstream.headers);
        for (const [name, value] of Object.entries(resourceHeaders))
          responseHeaders.set(name, value);
        return new Response(upstream.body, { status: upstream.status, headers: responseHeaders });
      } catch (error) {
        if (account && error instanceof HomeError && error.response)
          return new Response(error.response.body, {
            status: error.status,
            headers: {
              ...resourceHeaders,
              'Content-Type': error.response.headers.get('Content-Type') || 'application/json',
            },
          });
        return Response.json(
          { error: error instanceof HomeError ? error.code : 'connector_request_failed' },
          {
            status: error instanceof HomeError && error.status >= 400 ? error.status : 502,
            headers: resourceHeaders,
          },
        );
      }
    }
    const actual = url.pathname.split('/');
    const matching = routes.filter(
      ({ segments }) =>
        segments.length === actual.length &&
        segments.every((segment, i) => segment.startsWith(':') || segment === actual[i]),
    );
    if (!matching.length || !this.connectors) return new Response(null, { status: 403 });
    if (request.method === 'OPTIONS')
      return new Response(null, {
        status: 204,
        headers: {
          ...headers,
          'Access-Control-Allow-Methods': matching.map((route) => route.method).join(', '),
          'Access-Control-Allow-Headers': 'Content-Type, X-Connector-Access',
        },
      });
    if (request.headers.get('X-Connector-Access') !== this.key)
      return new Response(null, { status: 403, headers });
    const route = matching.find((item) => item.method === request.method);
    if (!route) return new Response(null, { status: 405, headers });
    const { operation, segments } = route;
    let pathArgs: string[];
    try {
      pathArgs = segments.flatMap((segment, i) =>
        segment.startsWith(':') ? [decodeURIComponent(actual[i])] : [],
      );
    } catch {
      return Response.json({ error: t('invalidConnectorRequest') }, { status: 400, headers });
    }
    try {
      const response = await this.connectors.request(
        operation,
        pathArgs,
        url.searchParams,
        request,
      );
      if (!response) return new Response(null, { status: 204, headers });
      return new Response(response.body, {
        status: response.status,
        headers: {
          ...headers,
          'Content-Type': response.headers.get('Content-Type') || 'application/json',
        },
      });
    } catch (error) {
      if (error instanceof HomeError)
        return new Response(error.response?.body, {
          status: error.status || 502,
          headers: {
            ...headers,
            'Content-Type':
              error.response?.headers.get('Content-Type') || 'application/octet-stream',
            'X-Connector-Error': encodeURIComponent(error.message),
          },
        });
      return Response.json(
        { error: publicErrorMessage(error, t('connectorFailed')) },
        {
          status: 502,
          headers,
        },
      );
    }
  }
}
