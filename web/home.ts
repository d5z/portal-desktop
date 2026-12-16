import {
  HOME_BASE_URL,
  matchesHomeHeart,
  connectorListQuery,
  type HomeHeart,
  type HomeConnectorCatalogPage,
  type HomeComputer,
} from '../desktop/shared/home/api';
import { readConnection, type WebConnection } from './connection';
import { t } from './locales';

export const installURL = (release: string) =>
  HOME_BASE_URL + '/#kit-connector/' + encodeURIComponent(release);

export type HomeIdentity = {
  user: { id: string };
  being: { id: string; display_name: string } | null;
  computer_enabled: boolean;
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
  const value = await response.json();
  if (!response.ok)
    throw Object.assign(Error(t('homeUnavailable')), {
      status: response.status,
      code: value?.error,
    });
  return value;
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
  return me;
}

export async function catalog(signal: AbortSignal, query = '', after?: string) {
  return homeRequest<HomeConnectorCatalogPage>(
    '/v1/me/app-catalog?' + connectorListQuery('catalog', { q: query, after }),
    signal,
  );
}

export async function computerStatus(profile: string, signal: AbortSignal) {
  const computer = await homeRequest<HomeComputer>('/v1/me/computer', signal).catch((error) => {
    if (error.status === 404 && error.code === 'computer_not_initialized') return null;
    throw error;
  });
  if (computer && computer.being_profile_id !== profile) throw Error(t('homeMismatch'));
  const ready =
    computer?.status === 'running' &&
    (await homeRequest<{ ready: boolean }>('/v1/me/computer/browser', signal)).ready;
  return { computer, ready };
}

export async function openComputer(
  connection: WebConnection,
  computer: HomeComputer,
  signal: AbortSignal,
) {
  const ticket = await homeRequest<{ ticket: string; connect_url: string; expires_at: string }>(
    '/v1/me/computer/desktop-ticket',
    signal,
    'POST',
    {},
  );
  const latest = await homeRequest<HomeComputer>('/v1/me/computer', signal);
  const url = new URL(ticket.connect_url, HOME_BASE_URL + '/');
  if (
    !currentConnection(connection) ||
    latest.status !== 'running' ||
    latest.id !== computer.id ||
    latest.generation !== computer.generation ||
    latest.being_profile_id !== computer.being_profile_id ||
    url.origin + url.pathname !== HOME_BASE_URL + '/desktop/connect' ||
    url.hash ||
    url.username ||
    url.password ||
    !ticket.ticket ||
    url.searchParams.get('ticket') !== ticket.ticket ||
    [...url.searchParams.keys()].join() !== 'ticket' ||
    !(Date.parse(ticket.expires_at) > Date.now())
  )
    throw Error(t('homeMismatch'));
  return url.href;
}
