import { useState, useEffect, useRef, useMemo } from 'react';
import { HomeAccess } from '../desktop/renderer/shared/components/home-access';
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
  const [busy, setBusy] = useState(false);
  const flight = useRef<AbortController | null>(null);
  const channel = useRef<BroadcastChannel | null>(null);
  const identity = useRef('');
  const message = zh ? '暂时无法确认登录状态，请稍后重试。' : 'Session unavailable. Please retry.';
  const refresh = async () => {
    if (busy) return;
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
        setError(
          err instanceof PortalError && err.status === 404
            ? zh
              ? '本站登录服务尚未启用。'
              : 'Portal login is not enabled.'
            : message,
        );
        if (!(
          err instanceof TypeError ||
          (err instanceof DOMException && err.name === 'TimeoutError') ||
          (err instanceof PortalError && err.status >= 500)
        ))
          setSession(undefined);
      }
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
    } catch {
      if (!ctrl.signal.aborted) {
        setError(message);
        setBusy(false);
        if (session) setSession(undefined);
      }
    }
  };
  const access = session?.access;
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
            logout={() => void action()}
            reread={() => setReading(true)}
          />
        )}
        {(!connection || reading) && (
          <HomeAccess
            key={JSON.stringify([
              session.user,
              access.stage,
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
            close={connection ? () => setReading(false) : undefined}
          />
        )}
      </>
    );
  return (
    <main className={styles.screen}>
      <section>
        <h1>Being Home</h1>
        {error && <p role="alert">{error}</p>}
        {session === null ? (
          <button disabled={busy} onClick={() => void action()}>
            {zh ? '登录 Being Home' : 'Sign in to Being Home'}
          </button>
        ) : error ? (
          <button onClick={() => void refresh()}>{zh ? '重试' : 'Retry'}</button>
        ) : (
          <p role="status">{zh ? '正在确认登录状态…' : 'Checking session…'}</p>
        )}
      </section>
    </main>
  );
}
