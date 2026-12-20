import { t } from './locales';
import { loadDeployment } from './deployment';
import { readCredential, writeCredential } from './credential-storage';
export interface WebConnection {
  beingId?: string;
  portalAccount?: { portal: import('./portal').Portal; user: string };
  portalFetch?: (input: string, init: RequestInit) => Promise<Response>;
  api: string;
  token: string;
  relaySecret: string;
  name: string;
  endpoint: string;
}
export const CONNECTION_KEY = 'town-web:connection';
export function saveConnection(connection: WebConnection | null): void {
  writeCredential(CONNECTION_KEY, connection);
}
export function parseWebConnection(value: string): WebConnection {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error(t('enterTheFullLoomLink'));
  }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
    throw new Error(t('loomProtocol'));
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    throw new Error(t('useHttpsForARemoteBeing'));
  const token = url.searchParams.get('token') || '';
  if (!token || token.length > 4096) throw new Error(t('loomTokenRequired'));
  const relaySecret =
    url.searchParams.get('relay_secret') || url.searchParams.get('secret') || token;
  const endpoint = url.origin + url.pathname.replace(/\/+$/, '');
  const name = decodeURIComponent(url.pathname.split('/').filter(Boolean).at(-1) || 'Being');
  return { api: endpoint, endpoint, name, token, relaySecret };
}
let independent = false;
export function enablePortalMode() {
  independent = true;
}
export function readConnection(): WebConnection | null {
  if (independent) return null;
  try {
    const saved = readCredential(CONNECTION_KEY) as Partial<WebConnection> | null;
    if (!saved || typeof saved.endpoint !== 'string') return null;
    const parsed = parseWebConnection(
      `${saved.endpoint}?token=${encodeURIComponent(saved.token || '')}`,
    );
    return {
      ...parsed,
      relaySecret: typeof saved.relaySecret === 'string' ? saved.relaySecret : parsed.token,
    };
  } catch {
    return null;
  }
}
export function readChatConnection(): WebConnection | null {
  const saved = readConnection();
  if (!saved) return null;
  // Another tab can replace the saved connection before this frame loads.
  // Never drain an older Being's queue through the new connection.
  const url = new URL(location.href);
  const scope = url.searchParams.get('history_scope');
  const cache = url.searchParams.get('chat_cache_scope');
  if ((scope && scope !== saved.endpoint) || (cache && cache !== saved.endpoint)) return null;
  if (!scope) {
    url.searchParams.set('history_scope', saved.endpoint);
    history.replaceState(history.state, '', url);
  }
  return saved;
}
export async function deploymentConnection(connection: WebConnection) {
  if (connection.portalFetch) return connection;
  const deployment = await loadDeployment();
  if (deployment.mode === 'static' && !deployment.apiBase) return connection;
  try {
    const response = await fetch(deployment.apiBase + '/_web/config', {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    const config = await response.json();
    if (response.ok && config.loomEndpoint === connection.endpoint)
      return {
        ...connection,
        api: (deployment.apiBase || location.origin) + '/loom-api',
      };
  } catch {
    /* Static hosts can use a CORS-enabled Loom directly. */
  }
  return connection;
}
