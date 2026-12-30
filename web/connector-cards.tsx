import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { FeishuChatHost } from '../desktop/renderer/connectors/components/feishu-chat-requests';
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
  type HomeConnectorDetail,
  type HomeConnectorPreview,
  type HomeConnectorEnableState,
} from '../desktop/shared/home/api';
import type {
  ChatConnectorAction,
  ChatConnectorCardState,
  ChatConnectorOperation,
} from '../desktop/shared/chat/connectors';
import {
  localPersonalPath,
  personalPath,
  validPersonalChange,
} from '../desktop/shared/home/feishu-cli';
import type { WebConnection } from './connection';
import { appIdentity, appRequest, currentConnection } from './home';
import { t } from './locales';

type Props = ComponentProps<typeof ConnectorCard>;
type Session = {
  client: BrowserConnectorClient;
  bridge: Omit<Props['bridge'], 'connectorCard'> & {
    connectorCard(
      action: ChatConnectorAction,
      operation: ChatConnectorOperation,
      wasReady: boolean,
    ): Promise<ChatConnectorCardState | null | undefined>;
  };
  active: () => boolean;
};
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
  type Intent = {
    id: string;
    action: Extract<ChatConnectorAction, { kind: 'connect' | 'reauthorize' }>;
    expires: number;
    attempts: number;
  };
  const connections = new Map<string, Intent>();
  const notices = new Map<string, ChatConnectorCardState['connectionNotice']>();
  const supportsOAuth = (detail: HomeConnectorDetail) =>
    !detail.pairing &&
    detail.methods.some((method) =>
      typeof method === 'string'
        ? method === 'oauth2'
        : method.method === 'oauth2' && !method.fields?.length,
    );
  const client: BrowserConnectorClient = {
    installedStatus(release, detail, readyIds) {
      const connected = detail.accounts.some(
        (item) =>
          item.usable &&
          !item.grant_revoked &&
          item.status !== 'reauth_required' &&
          item.installation_ids.some((id) => readyIds.includes(id)),
      );
      if (connected) {
        return { status: 'ready' };
      }
      if (connections.has(release)) return { status: 'connecting', reconnect: 'required' };
      if (!supportsOAuth(detail)) return { status: 'unavailable', reconnect: 'settings' };
      return { status: 'available', reconnect: 'required' };
    },
    canConnect: (release, detail) =>
      !connections.has(release) &&
      !detail.accounts.some((account) => account.usable && !account.installation_ids.length) &&
      supportsOAuth(detail),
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
        child?: AbortSignal,
      ) {
        const lifetime = child ? AbortSignal.any([signal, child]) : signal;
        lifetime.throwIfAborted();
        if (
          ctx !== context ||
          !active() ||
          path === localPersonalPath ||
          !connectorResourceMethods(path)?.includes(method) ||
          (path === personalPath &&
            (method === 'GET' ? body !== undefined : !validPersonalChange(body)))
        )
          throw Error(t('homeMismatch'));
        const options = path === personalPath ? { promptOnReauth: false } : undefined;
        if (method !== 'GET') {
          const me = await appIdentity(connection, lifetime, options);
          lifetime.throwIfAborted();
          if (me.user.id !== account || !active()) throw Error(t('homeMismatch'));
        }
        return appRequest<T>(connection, path, lifetime, method, body, options);
      },
    },
  };
  let refreshing = false;
  let poll: number | undefined;
  signal.addEventListener('abort', () => clearTimeout(poll), { once: true });
  function checkPending() {
    clearTimeout(poll);
    if (active() && connections.size) poll = window.setTimeout(() => void refresh(false), 3000);
  }
  async function refresh(notify = true) {
    if (refreshing || !active()) return;
    refreshing = true;
    clearTimeout(poll);
    try {
      const me = await appIdentity(connection, signal);
      if (!active()) return;
      if (me.user.id !== account) {
        retry();
        return;
      }
      for (const [key, intent] of connections) {
        const { id, action, expires } = intent;
        const matches = (state: HomeConnectorEnableState) =>
          active() &&
          connections.get(key) === intent &&
          (action.kind === 'connect'
            ? state.id === id && state.release_id === action.releaseId
            : matchesReauthorizationIntent(state, id, action));
        if (Date.now() >= expires) continue;
        const path = '/v1/me/kit-connector-enables/' + encodeURIComponent(id);
        try {
          let state = await client.resources.request<HomeConnectorEnableState>(context, path);
          if (!matches(state)) continue;
          if (state.status === 'awaiting_account' && Date.now() < expires) {
            state = await client.resources.request<HomeConnectorEnableState>(
              context,
              path + '/advance',
              'POST',
              {},
            );
          }
          if (!matches(state)) continue;
          if (state.status !== 'awaiting_account' && state.status !== 'preparing') {
            if (action.kind === 'connect') {
              if (state.status === 'ready') notices.delete(key);
              else notices.set(key, state.status === 'cancelled' ? 'cancelled' : 'failed');
            }
            connections.delete(key);
            notify = true;
          }
        } catch {
          // One delayed callback must not prevent other cards from syncing.
          continue;
        }
      }
    } catch {
      // Keep pending intents in this session across temporary identity read failures.
      if (!connections.size && active()) retry();
    } finally {
      refreshing = false;
      if (active()) {
        for (const [key, intent] of connections) {
          if (++intent.attempts < 45 && Date.now() < intent.expires) continue;
          if (intent.action.kind === 'connect') notices.set(key, 'timeout');
          connections.delete(key);
          notify = true;
          if (
            intent.action.kind === 'reauthorize' &&
            client.chatReauthorizationIntents.get(key)?.id === intent.id
          )
            client.chatReauthorizationIntents.delete(key);
        }
        checkPending();
        if (notify) listeners.forEach((fn) => fn());
      }
    }
  }
  // Focusing the iframe itself happens before the card's click. Refresh only
  // when returning from Home, otherwise a read disables the pressed button.
  document.addEventListener(
    'visibilitychange',
    () => {
      if (document.visibilityState === 'visible') void refresh();
    },
    { signal },
  );
  return {
    active,
    client,
    bridge: {
      connectorIcons: async () => [],
      subscribeConnectorCards(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      enableConnectorBatch(items) {
        return enableChatConnectorBatch(client, items, active).catch(() => undefined);
      },
      async connectorCard(action, operation, wasReady) {
        const read = async (): Promise<ChatConnectorCardState | null> => {
          const card = await runChatConnectorAction(client, action, 'read', active);
          if (action.kind !== 'connect' || !card) return card;
          if (card.status === 'ready') notices.delete(action.releaseId);
          if (card.status === 'connecting' && connections.has(action.releaseId))
            return { ...card, connectionNotice: 'waiting' };
          if (card.status === 'available')
            return {
              ...card,
              reconnect: wasReady ? 'required' : card.reconnect,
              connectionNotice: notices.get(action.releaseId),
            };
          return card;
        };
        if (operation === 'read') return read();
        if (
          !active() ||
          (action.kind !== 'connect' && action.kind !== 'reauthorize') ||
          operation !== action.kind
        )
          return null;
        // Create the window before awaiting Home so Safari keeps the user gesture.
        const tab = window.open('about:blank', '_blank');
        if (!tab) {
          const card = await read();
          return card?.reconnect && card.status === 'available'
            ? { ...card, connectionNotice: 'failed' }
            : undefined;
        }
        let reconnectCard: Awaited<ReturnType<typeof runChatConnectorAction>> = null;
        try {
          tab.opener = null;
          const popup = tab.document;
          popup.title = t('connectApp');
          const message = popup.createElement('p');
          message.setAttribute('role', 'status');
          message.textContent = t('openingAuthorization');
          message.style.cssText = 'margin: 20vh 1rem; text-align: center; font: 16px system-ui';
          popup.body.append(message);
          const card = await read();
          if (!active() || card?.status !== 'available') {
            tab.close();
            return card;
          }
          if (action.kind === 'connect') notices.delete(action.releaseId);
          if (card.reconnect) reconnectCard = card;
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
          if (
            action.kind === 'connect' &&
            (next.status === 'cancelled' || next.status === 'failed')
          ) {
            tab.close();
            notices.set(action.releaseId, next.status);
            return { ...card, connectionNotice: next.status };
          }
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
          if (destination) tab.location.replace(destination.href);
          const key =
            action.kind === 'reauthorize' ? reauthorizationKey(context, action) : action.releaseId;
          if (action.kind === 'reauthorize')
            client.chatReauthorizationIntents.set(key, { id: preview.id, action, context });
          if (next.status !== 'ready') {
            connections.set(key, {
              id: preview.id,
              action,
              expires:
                action.kind === 'reauthorize'
                  ? Math.min(expires, Date.parse(action.expires_at))
                  : expires,
              attempts: 0,
            });
            checkPending();
          }
          if (!destination) {
            tab.close();
            if (next.status === 'ready' && action.kind === 'connect') return await read();
            if (next.status === 'ready') return { ...card, status: 'ready' };
          } else {
            // A separate window may close without a visibilitychange in the original tab.
            const timer = window.setInterval(() => {
              if (!tab.closed && connections.get(key)?.id === preview.id) return;
              clearInterval(timer);
              if (active() && connections.get(key)?.id === preview.id) void refresh();
            }, 1000);
            signal.addEventListener('abort', () => clearInterval(timer), { once: true });
          }
          return {
            ...card,
            status: 'connecting',
            connectionNotice: action.kind === 'connect' ? 'waiting' : undefined,
          };
        } catch {
          tab.close();
          if (reconnectCard && active()) return { ...reconnectCard, connectionNotice: 'failed' };
          return undefined;
        }
      },
    },
  };
}

const WebConnectionContext = createContext<WebConnection | null>(null);
export function WebConnectorSession({
  connection,
  onProfileName,
  children,
}: {
  connection: WebConnection;
  onProfileName?(name: string): void;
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
        if (controller.signal.aborted) return;
        onProfileName?.(me.being?.display_name ?? '');
        setSession(createSession(connection, me.user.id, controller.signal, retry));
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        onProfileName?.('');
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
  }, [connection, attempt, onProfileName]);
  return (
    <WebConnectionContext.Provider value={connection}>
      <SessionContext.Provider value={session}>
        <FeishuChatHost client={session?.active() ? session.client : undefined}>
          {children}
        </FeishuChatHost>
      </SessionContext.Provider>
    </WebConnectionContext.Provider>
  );
}

export function WebConnectorCard(props: Props) {
  const session = useContext(SessionContext);
  const connection = useContext(WebConnectionContext);
  const action = props.entries[0]?.action;
  const wasReady = action?.kind === 'connect' && props.entries[0].savedRecord?.status === 'ready';
  const host = props.bridge;
  const bridge = useMemo<Props['bridge'] | null>(() => {
    if (!session) return null;
    let connected = false;
    return {
      ...session.bridge,
      subscribeConnectorCards(listener) {
        const stop = session.bridge.subscribeConnectorCards(listener);
        if (action?.kind !== 'connect') return stop;
        const stopHost = host.subscribeConnectorCards(listener);
        // A grant can be revoked while the chat stays in the foreground.
        const timer = window.setInterval(() => {
          if (connected && session.active() && document.visibilityState === 'visible') listener();
        }, 60_000);
        return () => {
          clearInterval(timer);
          stopHost();
          stop();
        };
      },
      async connectorCard(item, operation) {
        try {
          const card = await session.bridge.connectorCard(item, operation, wasReady);
          connected = item.kind === 'connect' && card?.status === 'ready';
          return card;
        } catch {
          return undefined;
        }
      },
    };
  }, [session, action?.kind, host, wasReady]);
  if (session?.active() && bridge)
    return (
      <ConnectorCard
        {...props}
        bridge={bridge}
        onRecord={(seq, record) => {
          // Keep the historical success across reloads. Current availability is read from Home.
          if (!wasReady || record.status === 'cancelled') props.onRecord(seq, record);
        }}
      />
    );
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
