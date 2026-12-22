import { desktopURL, type DesktopTicket } from './desktop-ticket';
import { appMethods, computerMethod } from './app-routes';
import { PortalError, portalFileContent, portalRequest } from './portal';
import { loadDeployment } from './deployment';
import { workspacePath, workspaceListing } from '../desktop/shared/files/being';
import {
  browserBlocked,
  computerAvailable,
  type ResourceLifecycle,
} from '../desktop/shared/home/privacy';
import {
  HOME_BASE_URL,
  MAX_HOME_PREVIEW,
  homePreviewTooLarge,
  type HomeFileList,
  type HomeConnectorInstallationPage,
  matchesHomeHeart,
  connectorListQuery,
  CONNECTOR_NETWORK_ROUTES,
  homeConnectorIcon,
  type HomeHeart,
  type HomeConnectorCatalogPage,
  type HomeComputer,
} from '../desktop/shared/home/api';
import { readConnection, type WebConnection } from './connection';
import { t } from './locales';

export const appHome = (connection: WebConnection) =>
  connection.portalAccount?.portal.home ?? HOME_BASE_URL + '/';
export const installURL = (connection: WebConnection, release: string) =>
  appHome(connection) + '#kit-connector/' + encodeURIComponent(release);

export type HomeIdentity = {
  user: { id: string };
  being: { id: string; display_name: string } | null;
  computer_enabled: boolean;
  lifecycle?: ResourceLifecycle | null;
};

export function currentConnection(expected: WebConnection) {
  const saved = readConnection();
  return (
    saved?.endpoint === expected.endpoint &&
    saved.token === expected.token &&
    saved.relaySecret === expected.relaySecret
  );
}

// Use the browser's Home session only. Never forward Loom credentials or follow a login redirect.
export async function homeRequest<T>(
  path: string,
  signal: AbortSignal,
  method = 'GET',
  body?: unknown,
  key?: string,
): Promise<T> {
  if ((await loadDeployment()).portal) throw Error(t('homeUnavailable'));
  const base = HOME_BASE_URL + '/v1/me';
  const target = new URL(HOME_BASE_URL + path);
  if (target.href !== base && !target.href.startsWith(base + '/'))
    throw Error(t('homeUnavailable'));
  const response = await fetch(target, {
    method,
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    credentials: 'include',
    redirect: 'error',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    headers: {
      Accept: 'application/json',
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(key ? { 'Idempotency-Key': key } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) {
    const value = await response.json().catch(() => null);
    throw Object.assign(Error(t('homeUnavailable')), {
      status: response.status,
      code: value?.error,
    });
  }
  return response.json();
}

export async function identity(connection: WebConnection, signal: AbortSignal) {
  const [me, heart] = await Promise.all([
    homeRequest<HomeIdentity>('/v1/me', signal),
    homeRequest<HomeHeart>('/v1/me/heart', signal),
  ]);
  if (
    !currentConnection(connection) ||
    !me.user?.id ||
    !me.being?.id ||
    !matchesHomeHeart({ endpoint: connection.endpoint, being: connection.name }, heart)
  )
    throw Error(t('homeMismatch'));
  return { ...me, computer_enabled: me.computer_enabled && computerAvailable(me.lifecycle) };
}

export async function appIdentity(connection: WebConnection, signal: AbortSignal) {
  const account = connection.portalAccount;
  if (!account) return identity(connection, signal);
  const me = await portalRequest(account.portal, 'api/v1/me', signal, account.user);
  if (
    !connection.beingId ||
    me?.user?.id !== account.user ||
    me.being?.being_id !== connection.beingId
  )
    throw Error(t('homeMismatch'));
  // Home's being_id identifies the chat. Connector grants use the separate profile id.
  const profile = me.being.id;
  return {
    user: { id: account.user },
    lifecycle: me.lifecycle as HomeIdentity['lifecycle'],
    being: { id: typeof profile === 'string' ? profile : '', display_name: me.being.display_name },
    computer_enabled:
      typeof me.computer_enabled === 'boolean'
        ? me.computer_enabled && computerAvailable(me.lifecycle)
        : undefined,
  };
}

export function appRequest<T>(
  connection: WebConnection,
  path: string,
  signal: AbortSignal,
  method = 'GET',
  body?: unknown,
): Promise<T> {
  const account = connection.portalAccount;
  if (!account) return homeRequest<T>(path, signal, method, body);
  const route = 'api' + path;
  if (!appMethods(route.split('?')[0]).some((allowed) => allowed === method))
    throw Error(t('homeUnavailable'));
  return portalRequest(account.portal, route, signal, account.user, body, method);
}

export async function catalog(connection: WebConnection, signal: AbortSignal, query: string) {
  async function pages<T>(op: 'catalog' | 'installations') {
    let path = CONNECTOR_NETWORK_ROUTES[op].path.slice('/api'.length);
    const load = async (after?: string) => {
      const params = '?' + connectorListQuery(op, { q: query, after });
      const request = () =>
        appRequest<{ items: T[]; next_after: string | null; enabled?: boolean }>(
          connection,
          path + params,
          signal,
        );
      try {
        return await request();
      } catch (error) {
        if (
          op !== 'catalog' ||
          after ||
          !(
            error instanceof Error &&
            'status' in error &&
            (error.status === 404 || error.status === 405)
          )
        )
          throw error;
        path = CONNECTOR_NETWORK_ROUTES['legacy-catalog'].path.slice('/api'.length);
        return request();
      }
    };
    const first = await load().catch((error) => {
      if (error instanceof PortalError && error.status === 404) return null;
      throw error;
    });
    if (!first) return null;
    let after = first.next_after;
    while (after) {
      const next = await load(after);
      first.items.push(...next.items);
      after = next.next_after;
    }
    return first;
  }
  const [kits, installed] = await Promise.all([
    pages<HomeConnectorCatalogPage['items'][number]>('catalog'),
    pages<HomeConnectorInstallationPage['items'][number]>('installations'),
  ]);
  if (kits) {
    const base = new URL(appHome(connection));
    kits.items = kits.items.map((item) => ({
      ...item,
      icon_url: homeConnectorIcon(item.icon_url, base),
    }));
  }
  return { kits, installations: installed?.items ?? [], installationsAvailable: !!installed };
}

export type WorkspaceOwner = Pick<HomeIdentity, 'user' | 'being' | 'lifecycle'>;

export async function listFiles(connection: WebConnection, path: string, signal: AbortSignal) {
  const directory = workspacePath(path, true);
  const route = '/v1/me/files' + (directory ? '?' + new URLSearchParams({ path: directory }) : '');
  const account = connection.portalAccount;
  const data = account
    ? await portalRequest(account.portal, 'api' + route, signal, account.user)
    : await homeRequest<HomeFileList>(route, signal);
  return workspaceListing(data, directory, () => t('homeUnavailable'));
}

export async function fileBlob(
  connection: WebConnection,
  path: string,
  signal: AbortSignal,
  before: WorkspaceOwner,
  preview: boolean,
) {
  const safe = workspacePath(path);
  if (before.lifecycle && before.lifecycle.filesystem !== 'enabled')
    throw Error(t('homeUnavailable'));
  const account = connection.portalAccount;
  const response = account
    ? await portalFileContent(account.portal, account.user, safe, signal)
    : await fetch(HOME_BASE_URL + '/v1/me/files/content?' + new URLSearchParams({ path: safe }), {
        credentials: 'include',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal,
      });
  if (!response?.ok || !response.body) throw Error(t('homeUnavailable'));
  let size = 0;
  const blob = preview
    ? await new Response(
        response.body.pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
              size += chunk.byteLength;
              if (size > MAX_HOME_PREVIEW) throw Error(homePreviewTooLarge());
              controller.enqueue(chunk);
            },
          }),
        ),
      ).blob()
    : await response.blob();
  const after = await appIdentity(connection, signal);
  if (before.user.id !== after.user.id || before.being?.id !== after.being?.id)
    throw Error(t('homeMismatch'));
  return { path: safe, name: safe.split('/').pop()!, blob };
}

export async function readFile(
  connection: WebConnection,
  path: string,
  signal: AbortSignal,
  owner?: WorkspaceOwner,
) {
  const { blob, ...file } = await fileBlob(
    connection,
    path,
    signal,
    owner ?? (await appIdentity(connection, signal)),
    true,
  );
  return { ...file, bytes: new Uint8Array(await blob.arrayBuffer()) };
}

export async function computerIdentity(connection: WebConnection, signal: AbortSignal) {
  const me = await appIdentity(connection, signal);
  if (!me.being?.id) throw Error(t('homeMismatch'));
  if (me.computer_enabled === undefined) throw Error(t('homeUnavailable'));
  return { ...me, computer_enabled: me.computer_enabled };
}

export function computerRequest<T>(
  connection: WebConnection,
  path: string,
  signal: AbortSignal,
  method = 'GET',
  body?: unknown,
  key?: string,
): Promise<T> {
  const route = 'api' + path;
  if (computerMethod(route) !== method) throw Error(t('homeUnavailable'));
  const account = connection.portalAccount;
  return account
    ? portalRequest(account.portal, route, signal, account.user, body, method, key)
    : homeRequest<T>(path, signal, method, body, key);
}

export async function computerStatus(
  connection: WebConnection,
  profile: string,
  signal: AbortSignal,
) {
  const computer = await computerRequest<HomeComputer>(connection, '/v1/me/computer', signal).catch(
    (error) => {
      if (error.status === 404 && error.code === 'computer_not_initialized') return null;
      throw error;
    },
  );
  if (computer && computer.being_profile_id !== profile) throw Error(t('homeMismatch'));
  const ready =
    computer?.status === 'running' &&
    !browserBlocked(computer) &&
    (await computerRequest<{ ready: boolean }>(connection, '/v1/me/computer/browser', signal))
      .ready;
  return { computer, ready };
}

export async function openComputer(
  connection: WebConnection,
  computer: HomeComputer,
  signal: AbortSignal,
  tab: Window,
) {
  signal.throwIfAborted();
  if (tab.closed) throw Error(t('computerFailed'));
  const account = connection.portalAccount;
  if (account?.portal.direct) {
    // Only the pre-opened document needs an Origin for Home's navigation check.
    // Keep the Portal page's no-referrer policy and the tab's detached opener.
    const doc = tab.document;
    if (doc.URL !== 'about:blank') throw Error(t('computerFailed'));
    const policy = doc.createElement('meta');
    policy.name = 'referrer';
    policy.content = 'strict-origin';
    doc.head.append(policy);
    const form = doc.createElement('form');
    form.method = 'post';
    form.action = new URL('desktop/portal/open', account.portal.home).href;
    const fields = {
      expected_user: account.user,
      computer_id: computer.id,
      generation: String(computer.generation),
    };
    for (const [name, value] of Object.entries(fields)) {
      const input = doc.createElement('input');
      input.type = 'hidden';
      input.name = name;
      input.value = value;
      form.append(input);
    }
    doc.body.append(form);
    form.submit();
    return;
  }
  const ticket = await computerRequest<DesktopTicket>(
    connection,
    '/v1/me/computer/desktop-ticket',
    signal,
    'POST',
    {},
  );
  const latest = await computerRequest<HomeComputer>(connection, '/v1/me/computer', signal);
  signal.throwIfAborted();
  const url = desktopURL(appHome(connection), ticket);
  if (
    (!connection.portalAccount && !currentConnection(connection)) ||
    latest.status !== 'running' ||
    browserBlocked(latest) ||
    latest.id !== computer.id ||
    latest.generation !== computer.generation ||
    latest.being_profile_id !== computer.being_profile_id ||
    !url
  )
    throw Error(t('homeMismatch'));
  tab.location.replace(url);
}
