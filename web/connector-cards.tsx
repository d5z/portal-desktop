import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { ConnectorCard } from '../desktop/renderer/chat/components/connector-card';
import {
  enableChatConnectorBatch,
  matchesReauthorizationIntent,
  reauthorizationKey,
  runChatConnectorAction,
  type BrowserConnectorClient,
} from '../desktop/renderer/connectors/services/chat-connectors';
import {
  connectorResourceMethods,
  type ConnectorContext,
  type ConnectorResourceMethod,
} from '../desktop/shared/home/connectors';
import {
  type HomeConnectorPreview,
  type HomeConnectorEnableState,
} from '../desktop/shared/home/api';
import type { WebConnection } from './connection';
import { appIdentity, appRequest, currentConnection } from './home';
import { t } from './locales';

type Props = ComponentProps<typeof ConnectorCard>;
type Session = { bridge: Props['bridge']; active: () => boolean };
const SessionContext = createContext<Session | null>(null);

function createSession(
  connection: WebConnection,
  account: string,
  signal: AbortSignal,
  retry: () => void,
): Session {
  const active = () =>
    !signal.aborted &&
    (connection.portalAccount
      ? connection.portalAccount.user === account
      : currentConnection(connection));
  const context = { session: 1, endpoint: connection.endpoint, account, canWriteFiles: false };
  const listeners = new Set<() => void>();
  let verifying: Promise<boolean> | undefined;
  const client: BrowserConnectorClient = {
    connection: { endpoint: connection.endpoint, being: connection.name },
    verifyPortalBeing: connection.portalAccount
      ? () =>
          (verifying ??= appIdentity(connection, signal)
            .then((me) => me.user.id === account)
            .finally(() => {
              verifying = undefined;
            }))
      : undefined,
    chatReauthorizationIntents: new Map(),
    resources: {
      context: async () => context,
      async request<T>(
        ctx: ConnectorContext,
        path: string,
        method: ConnectorResourceMethod = 'GET',
        body?: unknown,
      ) {
        if (ctx !== context || !active() || !connectorResourceMethods(path)?.includes(method))
          throw Error(t('homeMismatch'));
        if (method !== 'GET') {
          const me = await appIdentity(connection, signal);
          if (me.user.id !== account || !active()) throw Error(t('homeMismatch'));
        }
        return appRequest<T>(connection, path, signal, method, body);
      },
    },
  };
  const connections = new Map<string, { id: string; expires: number }>();
  let refreshing = false;
  let poll: number | undefined;
  let attempts = 0;
  signal.addEventListener('abort', () => clearTimeout(poll), { once: true });
  function checkPending() {
    clearTimeout(poll);
    if (attempts++ < 45) poll = window.setTimeout(() => void refresh().catch(retry), 3000);
  }
  async function refresh() {
    if (refreshing || !active()) return;
    refreshing = true;
    try {
      const me = await appIdentity(connection, signal);
      if (me.user.id !== account) {
        retry();
        return;
      }
      let pending = false;
      for (const [release, intent] of connections) {
        if (Date.now() >= intent.expires) {
          connections.delete(release);
          continue;
        }
        const path = '/v1/me/kit-connector-enables/' + encodeURIComponent(intent.id);
        const matches = (state: HomeConnectorEnableState) =>
          state.id === intent.id &&
          state.release_id === release &&
          connections.get(release) === intent;
        let state = await client.resources.request<HomeConnectorEnableState>(context, path);
        if (!matches(state)) continue;
        if (state.status === 'awaiting_account')
          state = await client.resources.request<HomeConnectorEnableState>(
            context,
            path + '/advance',
            'POST',
            {},
          );
        if (!matches(state)) continue;
        if (state.status === 'preparing') pending = true;
        else if (state.status !== 'awaiting_account') connections.delete(release);
      }
      for (const { id, action } of client.chatReauthorizationIntents.values()) {
        const path = '/v1/me/kit-connector-enables/' + encodeURIComponent(id);
        const state = await client.resources.request<HomeConnectorEnableState>(context, path);
        if (!matchesReauthorizationIntent(state, id, action)) continue;
        if (state.status === 'awaiting_account' && Date.parse(action.expires_at) > Date.now()) {
          const next = await client.resources.request<HomeConnectorEnableState>(
            context,
            path + '/advance',
            'POST',
            {},
          );
          if (!matchesReauthorizationIntent(next, id, action)) continue;
          pending ||= next.status === 'preparing';
        } else if (state.status === 'preparing') pending = true;
      }
      if (pending && active()) checkPending();
      if (active()) listeners.forEach((fn) => fn());
    } finally {
      refreshing = false;
    }
  }
  // Focusing the iframe itself happens before the card's click. Refresh only
  // when returning from Home, otherwise a read disables the pressed button.
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState === 'visible') void refresh().catch(retry);
    },
    { signal },
  );
  return {
    active,
    bridge: {
      connectorIcons: async () => [],
      subscribeConnectorCards(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      enableConnectorBatch(items) {
        return enableChatConnectorBatch(client, items, active).catch(() => undefined);
      },
      async connectorCard(action, operation) {
        if (operation === 'read') return runChatConnectorAction(client, action, operation, active);
        if (
          !active() ||
          (action.kind !== 'connect' && action.kind !== 'reauthorize') ||
          operation !== action.kind
        )
          return null;
        // Create the window before awaiting Home so Safari keeps the user gesture.
        const tab = window.open('about:blank', '_blank');
        if (!tab) return undefined;
        try {
          tab.opener = null;
          const popup = tab.document;
          popup.title = t('connectApp');
          const message = popup.createElement('p');
          message.setAttribute('role', 'status');
          message.textContent = t('openingAuthorization');
          message.style.cssText = 'margin: 20vh 1rem; text-align: center; font: 16px system-ui';
          popup.body.append(message);
          const card = await runChatConnectorAction(client, action, 'read', active);
          if (!active() || card?.status !== 'available') {
            tab.close();
            return card;
          }
          const preview = await client.resources.request<HomeConnectorPreview>(
            context,
            '/v1/me/kit-releases/' + action.releaseId + '/connector-preview',
            'POST',
            action.kind === 'connect'
              ? { method: 'oauth2' }
              : { connection_id: action.connectionId, reauthorize: true },
          );
          const expires = Date.parse(preview.expires_at);
          if (
            !active() ||
            tab.closed ||
            !preview.id ||
            preview.requires_adoption !== false ||
            !(expires > Date.now()) ||
            (action.kind === 'reauthorize' && Date.parse(action.expires_at) <= Date.now())
          )
            throw Error(t('homeUnavailable'));
          const next = await client.resources.request<HomeConnectorEnableState>(
            context,
            '/v1/me/kit-connector-enables/' + encodeURIComponent(preview.id) + '/confirm',
            'POST',
            { adopt: false },
          );
          if (
            !active() ||
            next.id !== preview.id ||
            next.release_id !== action.releaseId ||
            (action.kind === 'reauthorize' &&
              !matchesReauthorizationIntent(next, preview.id, action))
          )
            throw Error(t('homeMismatch'));
          let destination: URL | undefined;
          if (next.status === 'awaiting_account' && next.authorization_url) {
            destination = new URL(next.authorization_url);
            if (
              destination.protocol !== 'https:' ||
              destination.username ||
              destination.password ||
              destination.hash
            )
              throw Error(t('homeUnavailable'));
          } else if (next.status !== 'ready' && next.status !== 'preparing') {
            throw Error(t('homeUnavailable'));
          }
          attempts = 0;
          if (action.kind === 'reauthorize') {
            const key = reauthorizationKey(context, action);
            client.chatReauthorizationIntents.set(key, { id: preview.id, action, context });
          } else if (next.status !== 'ready') {
            connections.set(action.releaseId, { id: preview.id, expires });
          }
          if (!destination) {
            if (next.status === 'preparing') checkPending();
            tab.close();
            return { ...card, status: next.status === 'ready' ? 'ready' : 'connecting' };
          }
          tab.location.replace(destination.href);
          // A separate window may close without a visibilitychange in the original tab.
          const timer = window.setInterval(() => {
            if (!tab.closed) return;
            clearInterval(timer);
            if (active()) void refresh().catch(retry);
          }, 1000);
          signal.addEventListener('abort', () => clearInterval(timer), { once: true });
          return { ...card, status: 'connecting' };
        } catch {
          tab.close();
          return undefined;
        }
      },
    },
  };
}

const WebConnectionContext = createContext<WebConnection | null>(null);
export function WebConnectorSession({
  connection,
  children,
}: {
  connection: WebConnection;
  children: ReactNode;
}) {
  const [session, setSession] = useState<Session | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const retry = () => setAttempt((n) => n + 1);
    if (connection.portalAccount) {
      // Each read checks the live Portal identity before resolving card data.
      setSession(
        createSession(connection, connection.portalAccount.user, controller.signal, retry),
      );
      return () => controller.abort();
    }
    void appIdentity(connection, controller.signal)
      .then((me) => {
        if (!controller.signal.aborted)
          setSession(createSession(connection, me.user.id, controller.signal, retry));
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setSession(null);
        document.addEventListener(
          'visibilitychange',
          () => {
            if (document.visibilityState === 'visible') retry();
          },
          { signal: controller.signal },
        );
      });
    return () => controller.abort();
  }, [connection, attempt]);
  return (
    <WebConnectionContext.Provider value={connection}>
      <SessionContext.Provider value={session}>{children}</SessionContext.Provider>
    </WebConnectionContext.Provider>
  );
}

export function WebConnectorCard(props: Props) {
  const session = useContext(SessionContext);
  const connection = useContext(WebConnectionContext);
  const action = props.entries[0]?.action;
  const bridge = useMemo<Props['bridge'] | null>(
    () =>
      session && {
        ...session.bridge,
        async connectorCard(item, operation) {
          try {
            return await session.bridge.connectorCard(item, operation);
          } catch {
            return undefined;
          }
        },
      },
    [session],
  );
  if (session?.active() && bridge) return <ConnectorCard {...props} bridge={bridge} />;
  if (!action) return <ConnectorCard {...props} />;
  if (connection?.portalAccount) return null;
  return (
    <div className="chat-connector-card web-home-card">
      <strong>
        {action.kind === 'connect'
          ? t('connectApp')
          : action.kind === 'reauthorize'
            ? t('authorizeAgain')
            : t('toolAccess')}
      </strong>
      <span>{t('homeUnavailable')}</span>
    </div>
  );
}
