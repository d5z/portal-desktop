import { t } from '../locales/subagent';
import { randomUUID } from 'node:crypto';
import type { SaveSettings, Snapshot } from '../../shared/types';
import { HEART_PROXY_ENV } from '../../shared/environment';
import { SubagentProbeError } from './probe';
import { gatewayCredential } from './profiles';
import type { Connection } from '../chat/connection';
import {
  defaultSubagentModel,
  readSelfHostedCatalog,
  subagentGatewayOrigin,
  subagentGatewayPath,
  subagentModelRequest,
} from '../../shared/subagent/model';

const catalogPath = /^\/llm\/[\w-]{1,128}\/v1\/models$/;

async function gatewayCatalog(
  connection: Connection,
  request: typeof fetch,
  signal?: AbortSignal,
  headers: Record<string, string> = {},
) {
  const credential = gatewayCredential(connection);
  if (!credential) return new Response(null, { status: 403, headers });
  const target = subagentGatewayOrigin + subagentGatewayPath(connection.being) + '/models';
  const timeout = AbortSignal.timeout(5000);
  const response = await request(target, {
    method: 'GET',
    headers: { authorization: 'Bearer ' + credential, 'X-Env': HEART_PROXY_ENV },
    credentials: 'omit',
    redirect: 'error',
    cache: 'no-store',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  return relayResponse(response, headers, target, credential);
}

export function gatewayModelIds(
  connection: Connection,
  request: typeof fetch,
  signal?: AbortSignal,
) {
  return gatewayCatalog(connection, request, signal)
    .then(readSelfHostedCatalog)
    .catch(() => null);
}

/** Renderer-visible configuration requests reuse the validated settings transaction. */
export class SubagentModelNetwork {
  private pending = new Map<
    string,
    {
      input: SaveSettings;
      endpoint: string;
      homeBinding?: Connection;
      url: string;
      body: string;
      snapshot?: Snapshot;
      running?: boolean;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  save?: (input: SaveSettings, modelRequest: typeof fetch, endpoint: string) => Promise<Snapshot>;
  constructor(
    private shellURL: () => string,
    private report: (error: unknown) => string,
    private fetchUpstream: typeof fetch = fetch,
    private connection?: () => Connection | null,
  ) {}

  // Progress polling and parallel task admissions share a short-lived read per connection.
  private workLists = new WeakMap<
    Connection,
    { expires: number; ids: Promise<string[] | null>; unavailable: boolean }
  >();

  private trackCatalog(
    connection: Connection,
    ids: Promise<string[] | null>,
    signal?: AbortSignal,
  ) {
    const list = {
      expires: Date.now() + 30_000,
      unavailable: this.workLists.get(connection)?.unavailable ?? false,
      ids: ids.then((models) => {
        // Retry missing catalogs on reopen, but remember the result for default dispatch.
        if (!models?.length) list.expires = 0;
        if (!signal?.aborted) list.unavailable = !models?.length;
        return models;
      }),
    };
    this.workLists.set(connection, list);
    return list;
  }

  useGatewayDefault() {
    const connection = this.connection?.();
    return !!connection && this.workLists.get(connection)?.unavailable === true;
  }

  async workModelIds() {
    const connection = this.connection?.();
    if (!connection || !gatewayCredential(connection)) return null;
    let list = this.workLists.get(connection);
    if (!list || list.expires <= Date.now())
      list = this.trackCatalog(connection, gatewayModelIds(connection, this.fetchUpstream));
    const ids = await list.ids;
    return this.connection?.() === connection ? ids : null;
  }

  prepare(
    input: SaveSettings,
    { being, endpoint }: Pick<Snapshot['settings'], 'being' | 'endpoint'>,
  ) {
    const { url, body } = subagentModelRequest({
      ...(input.subagentSetup ||
        defaultSubagentModel(being, input.subagentDefaultThinking, input.subagentSelfHostedModel)),
      self_hosted: !input.subagentSetup,
    });
    const key = randomUUID();
    const timer = setTimeout(() => this.pending.delete(key), 5 * 60_000);
    const current = this.connection?.();
    const homeBinding = current?.homeAccountId ? current : undefined;
    this.pending.set(key, { input, endpoint, homeBinding, url, body, timer });
    return { key, url: `beings://desktop${new URL(url).pathname}`, body };
  }

  result(key: string) {
    const pending = this.pending.get(key);
    const snapshot = pending?.snapshot;
    if (pending) clearTimeout(pending.timer);
    this.pending.delete(key);
    if (!snapshot || (pending.homeBinding && this.connection?.() !== pending.homeBinding))
      throw new Error(t('configPending'));
    return snapshot;
  }

  matches(pathname: string) {
    return (
      catalogPath.test(pathname) ||
      /\/(?:chat\/completions|responses|messages|models\/[^/]+:generateContent)$/.test(pathname)
    );
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.protocol !== 'beings:' || url.host !== 'desktop' || !this.matches(url.pathname))
      return new Response(null, { status: 404 });
    const shell = new URL(this.shellURL());
    const origin = `${shell.protocol}//${shell.host}`;
    if (request.headers.has('Origin') && request.headers.get('Origin') !== origin)
      return new Response(null, { status: 403 });
    const headers = {
      'Access-Control-Allow-Origin': origin,
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    };
    const catalog = catalogPath.test(url.pathname);
    const method = catalog ? 'GET' : 'POST';
    if (request.method === 'OPTIONS')
      return new Response(null, {
        status: 204,
        headers: {
          ...headers,
          'Access-Control-Allow-Methods': method,
          'Access-Control-Allow-Headers': catalog
            ? 'X-Portal-Being-Endpoint'
            : 'Content-Type, X-Subagent-Access',
        },
      });
    if (request.method !== method) return new Response(null, { status: 405, headers });
    if (catalog) {
      const connection = this.connection?.();
      if (!connection || !gatewayCredential(connection))
        return new Response(null, { status: 403, headers });
      if (
        url.search ||
        url.pathname !== subagentGatewayPath(connection.being) + '/models' ||
        request.headers.get('X-Portal-Being-Endpoint') !== connection.endpoint
      )
        return new Response(null, { status: 409, headers });
      const response = gatewayCatalog(
        connection,
        this.fetchUpstream,
        request.signal,
        headers,
      ).catch((error) => Response.json({ error: this.report(error) }, { status: 502, headers }));
      const list = this.trackCatalog(
        connection,
        response.then((result) => readSelfHostedCatalog(result.clone())).catch(() => null),
        request.signal,
      );
      const [result] = await Promise.all([response, list.ids]);
      return this.connection?.() === connection
        ? result
        : new Response(null, { status: 409, headers });
    }
    const key = request.headers.get('X-Subagent-Access') || '';
    const pending = this.pending.get(key);
    if (!pending) return new Response(null, { status: 403, headers });
    if (pending.homeBinding && this.connection?.() !== pending.homeBinding) {
      clearTimeout(pending.timer);
      this.pending.delete(key);
      return new Response(null, { status: 409, headers });
    }
    if (!this.save)
      return Response.json({ error: t('configServicePending') }, { status: 503, headers });
    const body = await request.text();
    if (url.pathname !== new URL(pending.url).pathname || body !== pending.body)
      return Response.json({ error: t('configMismatch') }, { status: 400, headers });
    if (pending.running)
      return Response.json({ error: t('configAlreadyApplied') }, { status: 409, headers });
    pending.running = true;
    let upstream: Response | undefined;
    let credential: string | undefined;
    let summary: string | undefined;
    try {
      pending.snapshot = await this.save(
        pending.input,
        async (target, init) => {
          if (
            (pending.homeBinding && this.connection?.() !== pending.homeBinding) ||
            String(target) !== pending.url ||
            init?.body !== pending.body
          )
            throw new Error(t('configChanged'));
          const response = await this.fetchUpstream(target, {
            ...init,
            body,
            signal: AbortSignal.any([request.signal, ...(init?.signal ? [init.signal] : [])]),
          });
          if (pending.homeBinding && this.connection?.() !== pending.homeBinding) {
            await response.body?.cancel();
            throw new Error(t('configChanged'));
          }
          const auth = new Headers(init.headers);
          credential =
            auth.get('authorization')?.replace(/^Bearer /i, '') ||
            auth.get('x-api-key') ||
            auth.get('x-goog-api-key') ||
            undefined;
          upstream = response.clone();
          return response;
        },
        pending.endpoint,
      );
      if (!upstream) throw new Error(t('configIncomplete'));
    } catch (error) {
      clearTimeout(pending.timer);
      this.pending.delete(key);
      if (pending.homeBinding && this.connection?.() !== pending.homeBinding)
        return new Response(null, { status: 409, headers });
      if (!(error instanceof SubagentProbeError) || !upstream)
        return Response.json({ error: this.report(error) }, { status: 502, headers });
      summary = encodeURIComponent(error.message);
    }
    return relayResponse(upstream, headers, pending.url, credential, summary);
  }
}

async function relayResponse(
  upstream: Response,
  headers: Record<string, string>,
  target: string,
  credential?: string,
  summary?: string,
) {
  // Keep the actual response bytes, except when a provider echoes the private credential.
  let payload: BodyInit | null = upstream.body;
  if (credential && payload) {
    const bytes = await upstream.arrayBuffer();
    const text = new TextDecoder().decode(bytes);
    payload = text.includes(credential) ? text.replaceAll(credential, '[redacted]') : bytes;
  }
  return new Response(payload, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: {
      ...headers,
      'Content-Type': upstream.headers.get('content-type') || 'application/octet-stream',
      'X-Upstream-URL': target,
      ...(summary && { 'X-Subagent-Error': summary }),
      'Access-Control-Expose-Headers': summary
        ? 'X-Upstream-URL, X-Subagent-Error'
        : 'X-Upstream-URL',
    },
  });
}
