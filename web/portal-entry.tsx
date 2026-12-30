import { recordSyncFailure, type SyncFailure } from '../desktop/shared/home/sync';
import { Toast } from '../desktop/renderer/shared/components/toast';
import { VerifyPassword } from './verify-password';
import { StartupScreen } from '../desktop/renderer/shared/components/startup-screen';
import { useState, useEffect, useRef, useMemo } from 'react';
import {
  HomeAccess,
  useHomeRefresh,
  useSyncNotice,
  useLetterPrompt,
} from '../desktop/renderer/shared/components/home-access';
import { useLocale } from '../desktop/renderer/shared/hooks/use-locale';
import {
  PortalError,
  ProgressUnavailable,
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
import { t as appText } from '../desktop/renderer/locales/app';
import { t as portalText } from '../desktop/renderer/locales/portal';
import { Icon } from '../desktop/renderer/shared/icons/icon';
import logo from '../resources/branding/logo.png';
import logoWhite from '../resources/branding/logo-white.png';
import welcome from './portal-welcome.module.scss';
import type { InstallController } from './install';

export function PortalStartup() {
  return <StartupScreen label={appText('startingApp')} message={appText('startupLoading')} />;
}

// This marker only signals other tabs to refresh. The server verifies the session.
function loginMarker(portal: Portal, operation: 'consume' | 'prepare' | 'clear') {
  const key = sessionChannel(portal);
  try {
    const storage = window.sessionStorage;
    const callback = operation !== 'clear' && storage.getItem(key) === '1';
    storage.removeItem(key);
    if (operation === 'prepare') storage.setItem(key, '1');
    return callback;
  } catch {
    return null;
  }
}

type Session = Awaited<ReturnType<typeof inspectPortal>>;
export function PortalEntry({
  portal,
  townOrigin,
  installation,
}: {
  portal: Portal;
  townOrigin?: string | null;
  installation: InstallController;
}) {
  useLocale();
  const [syncFailure, setFailure] = useState<SyncFailure>();
  const syncNotice = useSyncNotice(syncFailure);
  const [session, setSession] = useState<Session>();
  const errors = {
    progress: t('progressUnavailable'),
    unavailable: t('sessionUnavailable'),
    disabled: t('loginDisabled'),
    cancelled: t('loginCancelled'),
    incomplete: t('loginIncomplete'),
    denied: t('loginDenied'),
    openFailed: t('loginOpenFailed'),
  };
  const [errorKey, setError] = useState<keyof typeof errors>();
  const error = errorKey ? errors[errorKey] : '';
  const [storageUnavailable, setStorageUnavailable] = useState(false);
  const [reading, setReading] = useState(false);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const flight = useRef<AbortController | null>(null);
  const verified = useRef<AbortController | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const identity = useRef('');
  const connectionError = (err: unknown) =>
    err instanceof PortalError && err.status === 404 ? 'disabled' : 'unavailable';
  const refresh = async () => {
    if (busy) return;
    setChecking(true);
    flight.current?.abort();
    const ctrl = (flight.current = new AbortController());
    let rejected = false;
    try {
      const next = await inspectPortal(portal, ctrl.signal, session).catch((err) => {
        if (err instanceof PortalError && [401, 403, 409].includes(err.status)) {
          rejected = true;
          return inspectPortal(portal, ctrl.signal);
        }
        throw err;
      });
      if (ctrl.signal.aborted) return;
      const id = next?.user || '';
      if (identity.current !== id) {
        setReading(false);
        identity.current = id;
      }
      verified.current?.abort();
      verified.current = next ? ctrl : null;
      setFailure(undefined);
      setSession(next);
      setError(undefined);
    } catch (err) {
      if (!ctrl.signal.aborted) {
        setError(err instanceof ProgressUnavailable ? 'progress' : connectionError(err));
        const transient =
          err instanceof TypeError ||
          (err instanceof DOMException && err.name === 'TimeoutError') ||
          (err instanceof PortalError &&
            (err.status === 408 || err.status === 429 || err.status >= 500));
        if (session && !rejected && transient) {
          const now = Date.now();
          setFailure((previous) => recordSyncFailure(previous, now));
        } else if (rejected || !transient) {
          setFailure(undefined);
          verified.current?.abort();
          verified.current = null;
          setSession(undefined);
        }
      }
    } finally {
      if (flight.current === ctrl) flight.current = null;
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
    const callback = loginMarker(portal, 'consume');
    setStorageUnavailable(callback === null);
    if (failure || url.searchParams.has('code') || url.searchParams.has('state'))
      history.replaceState(null, '', returnPath(portal, url.href));
    void current.current().then(() => {
      if (callback) bc.postMessage('changed');
      if (failure && ['cancelled', 'invalid', 'changed', 'unavailable'].includes(failure))
        setError(failure === 'cancelled' ? 'cancelled' : 'incomplete');
    });
    window.addEventListener('pageshow', pageShow);
    return () => {
      flight.current?.abort();
      verified.current?.abort();
      bc.close();
      window.removeEventListener('pageshow', pageShow);
    };
  }, [portal]);
  const waiting = session?.access.stage === 'waiting';
  const progressUnavailable = errorKey === 'progress';
  const retryProgress = () => {
    if (!flight.current) return refresh();
  };
  useHomeRefresh({
    enabled: !busy && !(progressUnavailable && checking),
    waiting: waiting || progressUnavailable,
    retry: !!session && errorKey === 'unavailable',
    refresh: progressUnavailable ? retryProgress : refresh,
  });
  const [notice, setNotice] = useState('');
  const sessionError = syncFailure ? '' : error;
  useEffect(() => {
    if (!session || !sessionError) {
      setNotice('');
      return;
    }
    setNotice(sessionError);
    const timer = setTimeout(() => setNotice(''), 4500);
    return () => clearTimeout(timer);
  }, [session, sessionError]);
  const action = async () => {
    if (busy) return;
    setBusy(true);
    setFailure(undefined);
    setChecking(false);
    setError(undefined);
    flight.current?.abort();
    verified.current?.abort();
    verified.current = null;
    const ctrl = (flight.current = new AbortController());
    try {
      if (!session) {
        const unavailable = loginMarker(portal, 'prepare') === null;
        setStorageUnavailable(unavailable);
        if (unavailable) {
          setBusy(false);
          return;
        }
        await login(portal, ctrl.signal);
        return;
      }
      const result = await portalRequest(
        portal,
        '/auth/session/logout',
        ctrl.signal,
        session.user,
        {},
      );
      if (ctrl.signal.aborted) return;
      channel.current?.postMessage('changed');
      setSession(null);
      setReading(false);
      location.replace(returnPath(portal, result.redirect_uri || portal.base));
    } catch (err) {
      if (!ctrl.signal.aborted) {
        if (!session) setStorageUnavailable(loginMarker(portal, 'clear') === null);
        if (session || (err instanceof PortalError && err.status === 404))
          setError(connectionError(err));
        else if (err instanceof PortalError && err.status === 403) setError('denied');
        else setError('openFailed');
        setBusy(false);
        if (session) setSession(undefined);
      }
    }
  };
  const access = session?.access;
  const letterReadAt = access?.stage === 'ready' ? access.readAt : null;
  useEffect(() => {
    setReading(false);
  }, [letterReadAt]);
  const user = session?.user;
  const { prompt, dismiss, entry, prepareArchive } = useLetterPrompt(access, user, portal.home);
  const connection = useMemo(
    () =>
      user && access?.stage === 'ready'
        ? portalConnection(portal, user, access, () => void current.current())
        : null,
    [portal, user, access],
  );
  if (progressUnavailable)
    return (
      <StartupScreen message={error} loading={checking}>
        <button className="primary" disabled={checking} onClick={retryProgress}>
          {t('retryProgress')}
        </button>
      </StartupScreen>
    );
  if (session && access)
    return (
      <>
        {waiting && <PortalStartup />}
        <VerifyPassword key={session.user} portal={portal} user={session.user} />
        {syncNotice && <Toast {...syncNotice} />}
        {!syncNotice && notice && (
          <div className="web-toast" role="alert">
            {notice}
          </div>
        )}
        {connection && (
          <WebApp
            key={connection.endpoint}
            installation={installation}
            townOrigin={townOrigin}
            account={connection}
            letterEntry={entry}
            logout={() => void action()}
            reread={() => setReading(true)}
          />
        )}
        {!waiting && (!connection || prompt || reading) && (
          <HomeAccess
            key={JSON.stringify([
              session.user,
              access.stage,
              'readAt' in access && access.readAt,
              'being' in access && access.being,
              'version' in access && access.version,
            ])}
            access={access}
            fromArchive={reading}
            prepareArchive={prepareArchive}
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
  if (busy || (session === undefined && checking && !error)) return <PortalStartup />;
  return (
    <PortalWelcome
      checking={checking}
      error={storageUnavailable ? t('loginStorageUnavailable') : error}
      connect={() => void action()}
      refresh={() => void refresh()}
    />
  );
}

function PortalWelcome({
  checking,
  error,
  connect,
  refresh,
}: {
  checking: boolean;
  error: string;
  connect(): void;
  refresh(): void;
}) {
  const [notice, setNotice] = useState('');
  const appearance = useWebAppearance(setNotice);
  const status = checking ? portalText('syncingStatus') : t('notConnected');
  return (
    <div className={`web-login ${welcome.shell}`}>
      <nav className={`ios-sidebar ${welcome.rail}`} aria-label={t('mainNavigation')}>
        <button className="web-monogram" aria-label={t('myBeing')} onClick={connect}>
          B
        </button>
        <button
          className={`web-options-trigger ${welcome.settingsTrigger}`}
          aria-label={commonText('settings')}
          popoverTarget="web-settings-menu"
        >
          <RailIcon name="settings" />
        </button>
        <div id="web-settings-menu" className="web-rail-popover options-menu" popover="auto">
          <button popoverTarget="web-settings-menu" popoverTargetAction="hide" onClick={connect}>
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
            <strong>{commonText('beingBrand')}</strong>
            <span>{status}</span>
          </div>
          <button
            type="button"
            className="web-chat-refresh"
            aria-busy={checking}
            aria-label={t('refreshHome')}
            title={t('refreshHome')}
            onClick={refresh}
            disabled={checking}
          >
            <Icon name="refresh" />
          </button>
        </header>
        <ChatWelcome
          connect={connect}
          logo={appearance.colorScheme === 'dark' ? logoWhite : logo}
          notice={error || notice}
        />
      </main>
    </div>
  );
}
