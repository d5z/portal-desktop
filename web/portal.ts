import { attachmentMessageId } from '../desktop/shared/chat/guide';
import { personalPath } from '../desktop/shared/home/feishu-cli';
import { feishuBotPath } from '../desktop/shared/home/feishu';
import { llmMethods } from '../desktop/shared/llm';
import { connectorGuide } from '../desktop/shared/chat/connectors';
import { fitsInlineGuide, withConnectorGuidance } from '../desktop/shared/chat/guide';
import type { WebDeployment } from './deployment';
import type { WebConnection } from './connection';
import {
  accountAccess,
  accountMethods,
  homeChatMethods,
  type Access,
} from '../desktop/shared/home/onboarding';
export type Portal = NonNullable<WebDeployment['portal']>;
function apiURL(portal: Portal, path: string) {
  if (!path.startsWith('/') || path.includes('\\')) throw Error('Invalid Home route');
  const url = new URL(path.slice(1), portal.api);
  if (!url.href.startsWith(portal.api) || url.hash) throw Error('Invalid Home route');
  const route = '/' + url.pathname.slice(new URL(portal.api).pathname.length);
  if (route !== path.split('?')[0]) throw Error('Invalid Home route');
  if (/^\/v1\/me\/computer\/desktop-ticket(?:\/|$)/.test(route))
    throw Error('Native credential unavailable');
  if (
    !/^\/v1\/me(?:\/|$)/.test(route) &&
    !/^\/auth\/session(?:\/(login|logout|reauthenticate))?$/.test(route) &&
    !/^\/desktop\/[a-f0-9-]+\/browser\/preview\/(state|frame|renew|revoke)$/.test(route)
  )
    throw Error('Invalid Home route');
  return url;
}
function clientHeaders(portal: Portal, user?: string) {
  const headers = new Headers({ 'X-Being-Web-Client': portal.clientId });
  if (user) headers.set('X-Being-Expected-User', user);
  return headers;
}
function requestVerification(portal: Portal, user?: string) {
  if (user)
    window.dispatchEvent(new CustomEvent('being-reauthenticate', { detail: { portal, user } }));
}
export const sessionChannel = (portal: Portal) => 'portal-session:' + portal.base;
export function returnPath(portal: Portal, value: string) {
  const base = new URL(portal.base);
  if (
    !value ||
    !URL.canParse(value, base) ||
    value.startsWith('//') ||
    /[\\\u0000-\u001f]|%2e|%2f|%5c|%25|(^|\/)\.\.(\/|$)/i.test(value)
  )
    return base.pathname;
  const target = new URL(value, base);
  const path = target.pathname.slice(base.pathname.length);
  if (
    target.origin !== base.origin ||
    target.username ||
    target.password ||
    !target.pathname.startsWith(base.pathname) ||
    !/^[\w./-]*$/.test(path) ||
    /^(auth|api|v1|desktop)(\/|$)/i.test(path) ||
    path.startsWith('/')
  )
    return base.pathname;
  const query = new URLSearchParams();
  for (const [key, val] of target.searchParams)
    if (/^(view|page|tab|lang|theme|scene|id)$/.test(key) && /^[\w.-]{1,160}$/.test(val))
      query.set(key, val);
  const hash =
    /^#[\w./-]{1,256}$/.test(target.hash) && !target.hash.includes('..') ? target.hash : '';
  return target.pathname + (query.size ? '?' + query : '') + hash;
}
export class PortalError extends Error {
  constructor(
    public status: number,
    public code?: string,
  ) {
    super('Portal ' + status);
  }
}
export class ProgressUnavailable extends Error {}
export type PortalRequestOptions = { key?: string; promptOnReauth?: boolean };

export async function portalResponse(
  portal: Portal,
  path: string,
  signal: AbortSignal,
  user?: string,
  body?: unknown,
  method = body ? 'POST' : 'GET',
  { key, promptOnReauth = true }: PortalRequestOptions = {},
) {
  const url = apiURL(portal, path);
  if (!user && path !== '/auth/session' && path !== '/auth/session/login')
    throw Error('Expected user required');
  const headers = clientHeaders(portal, user);
  if (key) headers.set('Idempotency-Key', key);

  if (body) headers.set('Content-Type', 'application/json');
  const response = await fetch(url, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
    referrerPolicy: 'strict-origin',
    credentials: 'include',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(path === personalPath ? 60000 : 20000)]),
  });
  if (response.status === 401 && path === '/auth/session') return null;
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    if (promptOnReauth && data?.error === 'reauthentication_required')
      requestVerification(portal, user);
    const code =
      path === feishuBotPath || path === personalPath
        ? (data?.error?.code ?? data?.error)
        : data?.error;
    throw new PortalError(response.status, typeof code === 'string' ? code : undefined);
  }
  return response;
}

export async function portalRequest(...args: Parameters<typeof portalResponse>) {
  const response = await portalResponse(...args);
  if (!response) return null;
  return response.status === 204 ? {} : response.json();
}

export function portalFileContent(portal: Portal, user: string, path: string, signal: AbortSignal) {
  return portalResponse(
    portal,
    '/v1/me/files/content?' + new URLSearchParams({ path }),
    signal,
    user,
  );
}
export async function login(portal: Portal, signal: AbortSignal) {
  const { authorization_url } = await portalRequest(
    portal,
    '/auth/session/login',
    signal,
    undefined,
    {
      return_to: returnPath(portal, location.href),
    },
  );
  const url = new URL(authorization_url);
  const q = url.searchParams;
  const one = (key: string) => (q.getAll(key).length === 1 ? q.get(key) : null);
  const client = one('client_id');
  if (
    url.origin + url.pathname !== new URL('oauth2/auth', portal.issuer).href ||
    url.username ||
    url.password ||
    url.hash ||
    client !== portal.clientId ||
    one('redirect_uri') !== new URL('auth/session/callback', portal.api).href ||
    one('response_type') !== 'code' ||
    one('code_challenge_method') !== 'S256' ||
    !one('state') ||
    !one('code_challenge')
  )
    throw Error('Invalid authorization');
  signal.throwIfAborted();
  location.assign(url.href);
}

export async function inspectPortal(
  portal: Portal,
  signal: AbortSignal,
  previous?: { user: string; access: Access } | null,
) {
  const session = await portalRequest(portal, '/auth/session', signal);
  if (session === null) return null;
  const user = session.user_id;
  if (
    session.authenticated !== true ||
    typeof user !== 'string' ||
    !user ||
    !(Date.parse(session.expires_at) > Date.now())
  )
    throw Error('Invalid session');
  if (previous && previous.user !== user) throw new PortalError(409, 'session_user_changed');
  // Keep the existing sync behavior once the Being is linked.
  const linked = previous?.access.stage === 'ready' || previous?.access.stage === 'letter';
  const request = (path: string, body?: object) => {
    if (accountMethods[path] !== (body ? 'POST' : 'GET')) throw Error('Unsupported Home route');
    const response = portalRequest(portal, path, signal, user, body);
    if (linked || path !== '/v1/me/onboarding') return response;
    return response.catch((cause) => {
      if (
        signal.aborted ||
        (cause instanceof PortalError && [401, 403, 409].includes(cause.status))
      )
        throw cause;
      throw new ProgressUnavailable('Onboarding progress unavailable', { cause });
    });
  };
  const me = await request('/v1/me');
  if (previous?.access.stage === 'ready' && me?.being?.being_id !== previous.access.being)
    throw new PortalError(409, 'home_session_changed');
  const access = await accountAccess(user, me, request);
  return { user, access, request };
}
function attachmentRead(route: string) {
  const prefix = '/api/attachment-messages/';
  return (
    (route.startsWith(prefix) && attachmentMessageId.test(route.slice(prefix.length))) ||
    /^\/api\/attachments\/[\w-]{1,160}\/(?:parsed|(?:artifacts\/[\w-]{1,160}\/)?content)$/.test(
      route,
    )
  );
}

export function portalConnection(
  portal: Portal,
  user: string,
  access: Access,
  changed: () => void,
): WebConnection {
  if (access.stage !== 'ready') throw Error('Chat locked');
  const endpoint =
    new URL(
      'account/' + encodeURIComponent(user) + '/' + encodeURIComponent(access.being),
      portal.base,
    ).href +
    '#' +
    encodeURIComponent(portal.home);
  const api = apiURL(portal, '/v1/me/heart/chat').href;
  let needsCheck = false;
  let checking: Promise<boolean> | undefined;
  return {
    endpoint,
    name: access.name,
    beingId: access.being,
    portalAccount: { portal, user },
    api,
    token: '',
    relaySecret: '',
    async portalFetch(input, init) {
      const url = new URL(input);
      const route = url.pathname.slice(new URL(api).pathname.length);
      const method = init.method || 'GET';
      const model = llmMethods[route];
      // An optional Heart status read may be unavailable on older Home gateways.
      const checkOnFailure = !model && route !== '/api/status';
      if (
        url.origin + url.pathname !== api + route ||
        (homeChatMethods[route] !== method &&
          !model?.includes(method) &&
          !(method === 'GET' && attachmentRead(route)))
      )
        return new Response(null, { status: 404 });
      if (needsCheck) {
        checking ??= inspectPortal(portal, AbortSignal.timeout(20000))
          .then((next) => {
            const ok =
              next?.user === user &&
              next.access.stage === 'ready' &&
              next.access.being === access.being;
            if (!ok) changed();
            needsCheck = !ok;
            return ok;
          })
          .finally(() => {
            checking = undefined;
          });
        if (!(await checking))
          return Response.json({ error: 'session_user_changed' }, { status: 409 });
      }
      if (model && method !== 'GET') {
        // A Home account can be rebound while the settings editor is open.
        const me = await portalRequest(
          portal,
          '/v1/me',
          init.signal ?? AbortSignal.timeout(20000),
          user,
        );
        if (me?.user?.id !== user || me.being?.being_id !== access.being) {
          changed();
          return Response.json({ error: 'session_user_changed' }, { status: 409 });
        }
      }
      const headers = clientHeaders(portal, user);
      if (route === '/api/chat/stream') {
        headers.set('Accept', 'text/event-stream');
        if (typeof init.body === 'string') {
          const payload = JSON.parse(init.body);
          const guide = payload.scene_meta?.guide;
          // GuideDelivery omits unchanged hints. Only amend an explicit replacement.
          if (typeof guide === 'string') {
            const next = withConnectorGuidance(connectorGuide, guide);
            if (fitsInlineGuide(next)) {
              payload.scene_meta.guide = next;
              init = { ...init, body: JSON.stringify(payload) };
            }
          }
        }
      }
      if (init.body) headers.set('Content-Type', 'application/json');
      const response = await fetch(input, {
        ...init,
        headers,
        referrerPolicy: 'strict-origin',
        credentials: 'include',
        cache: 'no-store',
        redirect: 'error',
      }).catch((error) => {
        if (checkOnFailure && !init.signal?.aborted) needsCheck = true;
        throw error;
      });
      if (
        response.status === 403 &&
        (
          await response
            .clone()
            .json()
            .catch(() => null)
        )?.error === 'reauthentication_required'
      ) {
        requestVerification(portal, user);
        return response;
      }
      if (checkOnFailure && response.status >= 500) needsCheck = true;
      if (response.status === 401 || (!model && [403, 409].includes(response.status))) {
        needsCheck = true;
        changed();
      }
      return response;
    },
  };
}
