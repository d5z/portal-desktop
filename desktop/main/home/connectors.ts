import { t } from '../locales/home';
import {
  CONNECTOR_NETWORK_ROUTES,
  MAX_LOCAL_KIT_BUNDLE,
  connectorListQuery,
  connectorNetworkPath,
  type ConnectorOperation,
  type HomeAppDetail,
} from '../../shared/home/api';
import type { HomeClient } from './client';
import { HomeError } from './protocol';

/** Only registered Home operations reach this transport. Credentials stay in main. */
export class HomeConnectors {
  private localDetails = new Map<
    string,
    { session: number; detail: Extract<HomeAppDetail, { kind: 'local_kit' }> }
  >();
  constructor(
    private client: HomeClient,
    private openExternal: (url: string) => Promise<void>,
  ) {}

  async request(
    operation: ConnectorOperation,
    ids: string[],
    params: URLSearchParams,
    request: Request,
  ) {
    if (operation === 'local-kit-bundle') return this.bundleResponse(ids[0], ids[1]);
    const route = CONNECTOR_NETWORK_ROUTES[operation];
    const session = this.client.sessionVersion;
    // /api belongs to the desktop scheme. HomeClient resolves the Home service base.
    let path = connectorNetworkPath(operation, ids).slice('/api'.length);
    const init: RequestInit = { method: route.method, signal: request.signal };
    if (
      operation === 'catalog' ||
      operation === 'legacy-catalog' ||
      operation === 'installations' ||
      operation === 'local-kit-history'
    ) {
      path +=
        '?' +
        connectorListQuery(operation, {
          q: params.get('q') ?? undefined,
          after: params.get('after') ?? undefined,
        });
    } else if ('json' in route) {
      const text = await request.text();
      if (session !== this.client.sessionVersion) throw new HomeError(409, 'home_session_changed');
      let body: Record<string, unknown>;
      try {
        body = JSON.parse(text);
      } catch {
        throw new HomeError(400, 'invalid_request');
      }
      const fields: readonly string[] = route.json;
      if (
        !body ||
        typeof body !== 'object' ||
        Array.isArray(body) ||
        Object.keys(body).some((key) => !fields.includes(key))
      )
        throw new HomeError(400, 'invalid_request');
      if (fields.includes('expected_revision') && !Number.isSafeInteger(body.expected_revision))
        throw new HomeError(400, 'invalid_request');
      const required = (key: string) => {
        const value = body[key];
        if (typeof value !== 'string' || !value.trim()) throw new HomeError(400, 'invalid_request');
        return value;
      };
      switch (operation) {
        case 'report-local-kit-history':
          if (
            Buffer.byteLength(required('source_id')) > 256 ||
            Buffer.byteLength(required('version')) > 256
          )
            throw new Error(t('historyFieldLimit'));
          break;
        case 'preview':
          if (Boolean(body.connection_id) === Boolean(body.method))
            throw new Error(t('selectAccount'));
          required(body.connection_id ? 'connection_id' : 'method');
          break;
        case 'confirm':
          if (
            typeof body.adopt !== 'boolean' ||
            (body.values !== undefined &&
              (!body.values ||
                typeof body.values !== 'object' ||
                Array.isArray(body.values) ||
                Object.entries(body.values).some(
                  ([key, value]) => !key.trim() || typeof value !== 'string',
                )))
          )
            throw new HomeError(400, 'invalid_request');
          break;
        case 'set-tool':
          for (const key of [
            'component_id',
            'connection_id',
            'export',
            'contract_digest',
            'request_id',
          ])
            required(key);
          if (typeof body.confirm_write !== 'boolean') throw new HomeError(400, 'invalid_request');
          break;
        case 'lifecycle':
          required('request_id');
          if (!['enable', 'disable', 'uninstall'].includes(required('action')))
            throw new HomeError(400, 'invalid_request');
          break;
      }
      if (fields.includes('enabled') && typeof body.enabled !== 'boolean')
        throw new HomeError(400, 'invalid_request');
      init.headers = { 'Content-Type': 'application/json' };
      init.body = text;
    }
    let detail: HomeAppDetail | undefined;
    const response = await this.client.request<Response>(path, init, async (upstream) => {
      const bytes = await upstream.arrayBuffer();
      if (operation === 'app-detail') detail = JSON.parse(new TextDecoder().decode(bytes));
      return new Response(bytes, {
        status: upstream.status,
        headers: { 'Content-Type': upstream.headers.get('Content-Type') || 'application/json' },
      });
    });
    // Only publish installation metadata after HomeClient has checked the session.
    if (detail) {
      if (detail.kind === 'local_kit') this.localDetails.set(ids[0], { session, detail });
      else this.localDetails.delete(ids[0]);
    }
    return response;
  }

  localKitSource(releaseId: string) {
    const source = this.localDetails.get(releaseId);
    if (!this.client.authenticated || !source || source.session !== this.client.sessionVersion)
      throw new Error(t('installationChanged'));
    return source.detail;
  }

  private bundleResponse(releaseId: string, sha256: string) {
    if (!/^[0-9a-f-]{36}$/i.test(releaseId) || !/^[0-9a-f]{64}$/.test(sha256))
      throw new HomeError(400, 'invalid_request');
    // Public archive: raw deliberately bypasses HomeClient.request's Bearer token.
    return this.client.raw<Response>(
      `/v1/local-kit-bundles/${releaseId}/${sha256}`,
      { credentials: 'omit', headers: { Accept: 'application/gzip' } },
      async (response, progress) => {
        const reader = response.body?.getReader();
        if (!reader) throw new Error(t('emptyKit'));
        const chunks: Uint8Array[] = [];
        let size = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.length;
            if (size > MAX_LOCAL_KIT_BUNDLE) throw new Error(t('kitTooLarge'));
            chunks.push(value);
            progress();
          }
        } catch (error) {
          await reader.cancel().catch(() => {});
          throw error;
        }
        return new Response(Buffer.concat(chunks), {
          status: response.status,
          headers: response.headers,
        });
      },
    );
  }

  async openAuthorization(url: string) {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash)
      throw new Error(t('invalidAuthorizationUrl'));
    await this.openExternal(parsed.href);
  }
}
