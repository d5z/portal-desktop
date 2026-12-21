import { StartupScreen } from '../desktop/renderer/shared/components/startup-screen';
import { useState, useEffect, useRef, useMemo } from 'react';
import { HomeAccess, useLetterPrompt } from '../desktop/renderer/shared/components/home-access';
import { useLocale } from '../desktop/renderer/shared/hooks/use-locale';
import {
  PortalError,
  inspectPortal,
  login,
  portalConnection,
  portalRequest,
  returnPath,
  sessionChannel,
  type Portal,
} from './portal';
import { WebApp } from './page';
import { ChatWelcome } from './screens';
import { RailIcon } from '../desktop/renderer/shared/icons/rail';
import { Icon as WebIcon } from '../desktop/renderer/shared/icons/web';
import { t as commonText } from '../desktop/renderer/shared/locales/common';
import { useWebAppearance } from './appearance';
import { t } from './locales';
import { t as portalText } from '../desktop/renderer/locales/portal';
import { Icon } from '../desktop/renderer/shared/icons/icon';
import logo from '../resources/branding/logo.png';
import logoWhite from '../resources/branding/logo-white.png';
import welcome from './portal-welcome.module.scss';
import type { InstallController } from './install';
import styles from '../desktop/renderer/shared/components/home-access.module.scss';

type Session = Awaited<ReturnType<typeof inspectPortal>>;
export function PortalEntry({
  portal,
  installation,
}: {
  portal: Portal;
  installation: InstallController;
}) {
  const zh = useLocale().active.startsWith('zh');
  const [session, setSession] = useState<Session>();
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const flight = useRef<AbortController | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const identity = useRef('');
  const message = zh ? '暂时无法确认登录状态，请稍后重试。' : 'Session unavailable. Please retry.';
  const connectionError = (err: unknown) =>
    err instanceof PortalError && err.status === 404
      ? zh
        ? '本站登录服务尚未启用。'
        : 'Portal login is not enabled.'
      : message;
  const refresh = async () => {
    if (busy) return;
    setChecking(true);
    flight.current?.abort();
    const ctrl = (flight.current = new AbortController());
    try {
      const next = await inspectPortal(portal, ctrl.signal).catch((err) => {
        if (err instanceof PortalError && [401, 403, 409].includes(err.status))
          return inspectPortal(portal, ctrl.signal);
        throw err;
      });
      if (ctrl.signal.aborted) return;
      const id = next?.user || '';
      if (identity.current !== id) {
        setReading(false);
        identity.current = id;
      }
      setSession(next);
      setError('');
    } catch (err) {
      if (!ctrl.signal.aborted) {
        setError(connectionError(err));
        if (!(
          err instanceof TypeError ||
          (err instanceof DOMException && err.name === 'TimeoutError') ||
          (err instanceof PortalError && err.status >= 500)
        ))
          setSession(undefined);
      }
    } finally {
      if (!ctrl.signal.aborted) setChecking(false);
    }
  };
  const current = useRef(refresh);
  useEffect(() => {
    current.current = refresh;
  });
  useEffect(() => {
    const bc = (channel.current = new BroadcastChannel(sessionChannel(portal)));
    const update = () => void current.current();
    const pageShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setBusy(false);
        location.reload();
      }
    };
    bc.onmessage = update;
    const url = new URL(location.href);
    const failure = url.searchParams.get('portal_error');
    const callback = !!sessionStorage.getItem(sessionChannel(portal));
    sessionStorage.removeItem(sessionChannel(portal));
    if (failure || url.searchParams.has('code') || url.searchParams.has('state'))
      history.replaceState(null, '', returnPath(portal, url.href));
    void current.current().then(() => {
      if (callback) bc.postMessage('changed');
      if (failure && ['cancelled', 'invalid', 'changed', 'unavailable'].includes(failure))
        setError(
          failure === 'cancelled'
            ? '登录已取消 / Login cancelled'
            : '登录未完成 / Login incomplete',
        );
    });
    window.addEventListener('focus', update);
    window.addEventListener('online', update);
    window.addEventListener('pageshow', pageShow);
    return () => {
      flight.current?.abort();
      bc.close();
      window.removeEventListener('focus', update);
      window.removeEventListener('online', update);
      window.removeEventListener('pageshow', pageShow);
    };
  }, [portal]);
  useEffect(() => {
    if (session?.access.stage !== 'waiting') return;
    const timer = setInterval(() => {
      if (document.hasFocus() && navigator.onLine) void current.current();
    }, 5000);
    return () => clearInterval(timer);
  }, [session]);
  const action = async () => {
    if (busy) return;
    setBusy(true);
    setChecking(false);
    setError('');
    flight.current?.abort();
    const ctrl = (flight.current = new AbortController());
    try {
      if (!session) {
        sessionStorage.setItem(sessionChannel(portal), '1');
        await login(portal, ctrl.signal);
        return;
      }
      const result = await portalRequest(portal, 'auth/logout', ctrl.signal, session.user, {});
      if (ctrl.signal.aborted) return;
      channel.current?.postMessage('changed');
      setSession(null);
      setReading(false);
      location.replace(returnPath(portal, result.redirect_uri || portal.base));
    } catch (err) {
      if (!ctrl.signal.aborted) {
        if (!session) sessionStorage.removeItem(sessionChannel(portal));
        if (session) setError(connectionError(err));
        else if (err instanceof PortalError && err.status === 403)
          setError(zh ? '登录请求被拒绝，请联系管理员。' : 'Sign-in denied. Contact your administrator.');
        else if (err instanceof PortalError && err.status === 404)
          setError(connectionError(err));
        else
          setError(
            zh
              ? '未能打开登录页，请点击上方按钮重试。'
              : 'Could not open sign-in. Use the button above to retry.',
          );
        setBusy(false);
        if (session) setSession(undefined);
      }
    }
  };
  const access = session?.access;
  useEffect(() => {
    setReading(false);
  }, [access?.stage === 'ready' ? access.readAt : null]);
  const { prompt, dismiss, entry } = useLetterPrompt(access, session?.user, portal.home);
  const connection = useMemo(
    () =>
      session && access?.stage === 'ready'
        ? portalConnection(portal, session.user, access, () => void current.current())
        : null,
    [
      portal,
      session?.user,
      access?.stage,
      access?.stage === 'ready' ? access.being : null,
      access?.stage === 'ready' ? access.name : null,
    ],
  );
  if (session && access)
    return (
      <>
        {error && (
          <dialog
            className={styles.screen}
            ref={(node) => {
              if (node && !node.open) node.showModal();
            }}
            onCancel={(event) => event.preventDefault()}
          >
            <section>
              <p role="alert">{error}</p>
              <button onClick={() => void refresh()}>{zh ? '重试' : 'Retry'}</button>
            </section>
          </dialog>
        )}
        {connection && (
          <WebApp
            key={connection.endpoint}
            installation={installation}
            account={connection}
            letterEntry={entry}
            logout={() => void action()}
            reread={() => setReading(true)}
          />
        )}
        {(!connection || prompt || reading) && (
          <HomeAccess
            key={JSON.stringify([
              session.user,
              access.stage,
              'readAt' in access && access.readAt,
              'being' in access && access.being,
              'version' in access && access.version,
            ])}
            access={access}
            request={async (path, body) => {
              try {
                return await session.request(path, body);
              } catch (err) {
                if (!body && err instanceof PortalError && [401, 403, 409].includes(err.status))
                  void current.current();
                throw err;
              }
            }}
            manage={() =>
              window.open(new URL('account/', portal.home), '_blank', 'noopener,noreferrer')
            }
            refresh={() => void refresh()}
            logout={() => void action()}
            close={
              connection
                ? () => {
                    dismiss();
                    setReading(false);
                  }
                : undefined
            }
          />
        )}
      </>
    );
  return (
    <PortalWelcome
      initialCheck={session === undefined}
      checking={checking}
      busy={busy}
      error={error}
      connect={() => void action()}
      refresh={() => void refresh()}
    />
  );
}

function PortalWelcome({
  initialCheck,
  checking,
  busy,
  error,
  connect,
  refresh,
}: {
  initialCheck: boolean;
  checking: boolean;
  busy: boolean;
  error: string;
  connect(): void;
  refresh(): void;
}) {
  const [notice, setNotice] = useState('');
  const appearance = useWebAppearance(setNotice);
  const status = busy
    ? t('connecting')
    : checking
      ? portalText('syncingStatus')
      : t('notConnected');
  if (initialCheck && checking && !error) return <StartupScreen message={status} />;
  return (
    <div className={`web-login ${welcome.shell}`}>
      <nav className={`ios-sidebar ${welcome.rail}`} aria-label={t('mainNavigation')}>
        <button
          className="web-monogram"
          aria-label={t('myBeing')}
          onClick={connect}
          disabled={busy}
        >
          B
        </button>
        <button
          className="web-options-trigger"
          aria-label={commonText('settings')}
          popoverTarget="web-settings-menu"
        >
          <RailIcon name="settings" />
        </button>
        <div id="web-settings-menu" className="web-rail-popover options-menu" popover="auto">
          <button
            popoverTarget="web-settings-menu"
            popoverTargetAction="hide"
            onClick={connect}
            disabled={busy}
          >
            <WebIcon name="link" size={16} />
            {t('myBeing')}
          </button>
          <button
            popoverTarget="web-settings-menu"
            popoverTargetAction="hide"
            onClick={() =>
              void appearance.setTheme(appearance.colorScheme === 'dark' ? 'light' : 'dark')
            }
          >
            <WebIcon name={appearance.colorScheme === 'dark' ? 'sun' : 'moon'} size={16} />
            {t(appearance.colorScheme === 'dark' ? 'switchToLightMode' : 'switchToDarkMode')}
          </button>
        </div>
      </nav>
      <main className={welcome.page}>
        <header className={welcome.header}>
          <div className={welcome.status} role="status">
            <strong>Being</strong>
            <span>{status}</span>
          </div>
          <button
            type="button"
            className="web-chat-refresh"
            aria-busy={checking}
            aria-label={t('refreshHome')}
            title={t('refreshHome')}
            onClick={refresh}
            disabled={checking || busy}
          >
            <Icon name="refresh" />
          </button>
        </header>
        <ChatWelcome
          connect={connect}
          disabled={busy}
          logo={appearance.colorScheme === 'dark' ? logoWhite : logo}
          notice={error || notice}
        />
      </main>
    </div>
  );
}
