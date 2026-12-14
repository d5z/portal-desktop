import { t } from '../locales/subagent';
import { randomUUID } from 'node:crypto';
import type { SaveSettings, Snapshot } from '../../shared/types';
import { SubagentProbeError } from './probe';
import { defaultSubagentModel, subagentModelRequest } from '../../shared/subagent/model';

/** Renderer-visible configuration requests reuse the validated settings transaction. */
export class SubagentModelNetwork {
  private pending = new Map<
    string,
    {
      input: SaveSettings;
      endpoint: string;
      url: string;
      body: string;
      probeBody: string;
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
  ) {}

  prepare(
    input: SaveSettings,
    { being, endpoint }: Pick<Snapshot['settings'], 'being' | 'endpoint'>,
    namedMedium = false,
  ) {
    const { url, body: probeBody } = subagentModelRequest(
      input.subagentSetup ||
        defaultSubagentModel(being, input.subagentDefaultThinking, input.subagentSelfHostedModel),
    );
    const probe = JSON.parse(probeBody);
    const body =
      namedMedium && probe.reasoning_effort === 50
        ? JSON.stringify({ ...probe, reasoning_effort: 'medium' })
        : probeBody;
    const key = randomUUID();
    const timer = setTimeout(() => this.pending.delete(key), 5 * 60_000);
    this.pending.set(key, { input, endpoint, url, body, probeBody, timer });
    return { key, url: `beings://desktop${new URL(url).pathname}`, body };
  }

  result(key: string) {
    const pending = this.pending.get(key);
    const snapshot = pending?.snapshot;
    if (pending) clearTimeout(pending.timer);
    this.pending.delete(key);
    if (!snapshot) throw new Error(t('configPending'));
    return snapshot;
  }

  matches(pathname: string) {
    return /\/(?:chat\/completions|responses|messages|models\/[^/]+:generateContent)$/.test(
      pathname,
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
    if (request.method === 'OPTIONS')
      return new Response(null, {
        status: 204,
        headers: {
          ...headers,
          'Access-Control-Allow-Methods': 'POST',
          'Access-Control-Allow-Headers': 'Content-Type, X-Subagent-Access',
        },
      });
    const key = request.headers.get('X-Subagent-Access') || '';
    const pending = this.pending.get(key);
    if (!pending) return new Response(null, { status: 403, headers });
    if (request.method !== 'POST') return new Response(null, { status: 405, headers });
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
          if (String(target) !== pending.url || init?.body !== pending.probeBody)
            throw new Error(t('configChanged'));
          const response = await this.fetchUpstream(target, {
            ...init,
            body,
            signal: AbortSignal.any([request.signal, ...(init?.signal ? [init.signal] : [])]),
          });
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
      if (!(error instanceof SubagentProbeError) || !upstream)
        return Response.json({ error: this.report(error) }, { status: 502, headers });
      summary = encodeURIComponent(error.message);
    }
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
        'X-Upstream-URL': pending.url,
        ...(summary && { 'X-Subagent-Error': summary }),
        'Access-Control-Expose-Headers': summary
          ? 'X-Upstream-URL, X-Subagent-Error'
          : 'X-Upstream-URL',
      },
    });
  }
}
