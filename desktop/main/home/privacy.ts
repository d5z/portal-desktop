import { workspacePath } from '../../shared/files/being';
import { HOME_PATH_PREFIX } from '../../shared/home/api';
import {
  browserBlocked,
  impactFor,
  privacyRoute,
  privacyRoutes,
  uuidPattern,
  type ResourceProgress,
} from '../../shared/home/privacy';
import type { HomeClient } from './client';
import { HomeError, homeURL } from './protocol';
import type { HomeService } from './service';

const reject = (status: number, error = 'invalid_request') => Response.json({ error }, { status });
function forward(response: Response) {
  const headers = new Headers();
  for (const name of ['Content-Type', 'Location', 'Retry-After']) {
    const value = response.headers.get(name);
    if (value) headers.set(name, value);
  }
  return new Response(response.body, { status: response.status, headers });
}

export class HomePrivacy {
  private writing = false;
  constructor(
    private client: HomeClient,
    private home: HomeService,
  ) {}
  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const action = privacyRoute(url.pathname);
    if (!action) return reject(403);
    const [, method, scope] = privacyRoutes[action];
    if (request.method !== method) return reject(405);
    const current = () => {
      this.home.contextChanged();
      return (
        this.client.authenticated &&
        this.client.sessionVersion === this.home.state.sessionVersion &&
        !this.client.authenticating &&
        this.home.state.binding === 'matched' &&
        request.headers.get('X-Home-Context') === this.home.state.contextVersion
      );
    };
    if (!current()) return reject(409, 'home_session_changed');
    if (!this.client.scopes.includes(scope)) return reject(403, 'insufficient_scope');
    if (this.writing) return reject(409, 'operation_in_progress');
    this.writing = true;
    try {
      const init: RequestInit = { method };
      if (action === 'delete_file' || action === 'delete_directory') {
        const query = url.searchParams;
        const recursive = query.get('recursive');
        if (
          request.body ||
          query.size !== (recursive === null ? 1 : 2) ||
          (recursive !== null &&
            (action !== 'delete_directory' || !['true', 'false'].includes(recursive)))
        )
          return reject(400);
        try {
          workspacePath(query.get('path'));
        } catch {
          return reject(400, 'unsafe_path');
        }
        await this.home.fileAccess();
      } else {
        const key = request.headers.get('Idempotency-Key');
        if (
          url.search ||
          !key ||
          !/^[\w.:-]{1,128}$/.test(key) ||
          request.headers.get('Content-Type') !== 'application/json'
        )
          return reject(400);
        const body = await request.text();
        let value: Record<string, unknown>;
        try {
          value = JSON.parse(body);
        } catch {
          return reject(400);
        }
        if (!value || typeof value !== 'object' || Array.isArray(value)) return reject(400);
        const fields = Object.keys(value).length;
        if (action === 'reset_browser') {
          if (fields) return reject(400);
        } else {
          if (
            value.confirmed !== true ||
            typeof value.revision !== 'string' ||
            !uuidPattern.test(value.revision) ||
            fields !== (action === 'close_filesystem' ? 3 : 2)
          )
            return reject(400);
          if (
            action === 'close_filesystem' &&
            (typeof value.current_password !== 'string' ||
              !value.current_password ||
              Buffer.byteLength(value.current_password) > 512)
          )
            return reject(400);
        }
        if (!current()) return reject(409, 'home_session_changed');
        const state = await this.home.refreshComputer(true);
        if (!current()) return reject(409, 'home_session_changed');
        if (state.accessError || state.error || state.pending)
          return reject(409, 'operation_in_progress');
        if (action === 'reset_browser') {
          if (!state.enabled || !state.computer || browserBlocked(state.computer))
            return reject(409, 'invalid_transition');
        } else {
          if (state.lifecycle?.revision !== value.revision) return reject(409, 'stale_revision');
          if (!impactFor(state.lifecycle, action)) return reject(409, 'invalid_transition');
        }
        init.body = body;
        init.headers = { 'Content-Type': 'application/json', 'Idempotency-Key': key };
      }
      if (!current()) return reject(409, 'home_session_changed');
      const response = await this.client.request<Response | undefined>(
        url.pathname + url.search,
        init,
        async (upstream) =>
          new Response(await upstream.arrayBuffer(), {
            status: upstream.status,
            headers: upstream.headers,
          }),
      );
      if (!current()) return reject(409, 'home_session_changed');
      // HomeClient returns undefined for HTTP 204.
      if (action === 'delete_file' || action === 'delete_directory')
        return response ? forward(response) : new Response(null, { status: 204 });
      if (!response) return reject(502, 'invalid_response');
      if (action === 'reset_browser') {
        void this.home.resourceChanged();
      } else {
        const receipt: ResourceProgress = await response.clone().json();
        const location = response.headers.get('Location');
        if (
          response.status !== 202 ||
          !location ||
          !receipt ||
          typeof receipt.id !== 'string' ||
          !uuidPattern.test(receipt.id) ||
          receipt.action !== action ||
          typeof receipt.phase !== 'string' ||
          typeof receipt.status !== 'string' ||
          !(receipt.error_code === null || typeof receipt.error_code === 'string')
        )
          return reject(502, 'invalid_response');
        const expected = action.endsWith('_computer')
          ? '/v1/me/computer/operations/' + receipt.id
          : '/v1/me';
        const target = homeURL(location);
        if (target.search || target.pathname !== HOME_PATH_PREFIX + expected)
          return reject(502, 'invalid_response');
        if (!current()) return reject(409, 'home_session_changed');
        const { id, phase, status, error_code } = receipt;
        const progress = { id, action: receipt.action, phase, status, error_code };
        await this.home.saveReceipt({ profile: this.home.profileId, progress });
        if (current()) void this.home.resourceChanged(progress);
      }
      return forward(response);
    } catch (error) {
      if (error instanceof HomeError && error.response) return forward(error.response);
      throw error;
    } finally {
      this.writing = false;
    }
  }
}
