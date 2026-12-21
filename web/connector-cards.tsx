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
import { appHome, appIdentity, appRequest, currentConnection, installURL } from './home';
import { t } from './locales';
import { PortalError } from './portal';

class CatalogUnavailable extends Error {}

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
        try {
          return await appRequest<T>(connection, path, signal, method, body);
        } catch (error) {
          // Only offer a Home handoff after the account and Being have been verified.
          if (
            connection.portalAccount &&
            path.startsWith('/v1/me/app-catalog/') &&
            (error instanceof TypeError ||
              (error instanceof PortalError && [404, 405].includes(error.status)))
          )
            throw new CatalogUnavailable();
          throw error;
        }
      },
    },
  };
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
        tab.opener = null;
        try {
          const card = await runChatConnectorAction(client, action, 'read', active);
          if (!active() || card?.status !== 'available') {
            tab.close();
            return card;
          }
          let destination = installURL(connection, action.releaseId);
          if (action.kind === 'reauthorize') {
            const preview = await client.resources.request<HomeConnectorPreview>(
              context,
              '/v1/me/kit-releases/' + action.releaseId + '/connector-preview',
              'POST',
              { connection_id: action.connectionId, reauthorize: true },
            );
            if (
              !preview.id ||
              preview.requires_adoption ||
              Date.parse(action.expires_at) <= Date.now()
            )
              throw Error(t('homeUnavailable'));
            const next = await client.resources.request<HomeConnectorEnableState>(
              context,
              '/v1/me/kit-connector-enables/' + encodeURIComponent(preview.id) + '/confirm',
              'POST',
              { adopt: false },
            );
            if (!matchesReauthorizationIntent(next, preview.id, action) || !active())
              throw Error(t('homeMismatch'));
            const key = reauthorizationKey(context, action);
            attempts = 0;
            client.chatReauthorizationIntents.set(key, { id: preview.id, action, context });
            if (next.status === 'ready' || next.status === 'preparing') {
              if (next.status === 'preparing') checkPending();
              tab.close();
              return { ...card, status: next.status === 'ready' ? 'ready' : 'connecting' };
            }
            if (next.status !== 'awaiting_account' || !next.authorization_url)
              throw Error(t('homeUnavailable'));
            const url = new URL(next.authorization_url);
            if (url.protocol !== 'https:' || url.username || url.password || url.hash)
              throw Error(t('homeUnavailable'));
            destination = url.href;
          }
          tab.location.replace(destination);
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
  const [handoff, setHandoff] = useState<{ session: Session; release: string }>();
  const bridge = useMemo<Props['bridge'] | undefined>(
    () =>
      session && {
        ...session.bridge,
        async connectorCard(item, operation) {
          try {
            const result = await session.bridge.connectorCard(item, operation);
            if (session.active() && item.kind === 'connect') setHandoff(undefined);
            // Preserve Desktop's distinction between a rejected action and a failed read.
            return result;
          } catch (error) {
            if (session.active() && item.kind === 'connect')
              setHandoff(
                error instanceof CatalogUnavailable
                  ? { session, release: item.releaseId }
                  : undefined,
              );
            return undefined;
          }
        },
      },
    [session],
  );
  if (session?.active() && bridge) {
    const showHome =
      connection &&
      !props.cancelled &&
      action?.kind === 'connect' &&
      handoff?.session === session &&
      handoff.release === action.releaseId;
    return (
      <>
        <ConnectorCard {...props} bridge={bridge} />
        {showHome && (
          <a
            className="web-connector-home"
            href={installURL(connection, action.releaseId)}
            target="_blank"
            rel="noreferrer"
          >
            {t('openHome')} ↗
          </a>
        )}
      </>
    );
  }
  if (!action) return <ConnectorCard {...props} />;
  if (connection?.portalAccount) return null;
  const connect = action.kind === 'connect';
  return (
    <div className="chat-connector-card web-home-card">
      <strong>
        {connect
          ? t('connectApp')
          : action.kind === 'reauthorize'
            ? t('authorizeAgain')
            : t('toolAccess')}
      </strong>
      <span>{connect ? t('reviewInHome') : t('homeUnavailable')}</span>
      {connection && currentConnection(connection) && (
        <a
          target="_blank"
          rel="noreferrer"
          href={connect ? installURL(connection, action.releaseId) : appHome(connection)}
        >
          {t('openHome')} ↗
        </a>
      )}
    </div>
  );
}
