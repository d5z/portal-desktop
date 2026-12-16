import { AppTools } from './app-tools';
import { t as common } from '../desktop/renderer/shared/locales/common';
import { useEffect, useState, useRef } from 'react';
import type { HomeOperation } from '../desktop/shared/home/api';
import {
  HOME_BASE_URL,
  type HomeConnectorCatalogItem,
  type HomeConnectorCatalogPage,
} from '../desktop/shared/home/api';
import { hasRemoteRuntime } from '../desktop/renderer/connectors/models/catalog';
import { Dialog } from '../desktop/renderer/shared/components/dialog';
import { Icon } from '../desktop/renderer/shared/icons/web';
import type { WebConnection } from './connection';
import {
  catalog,
  computerStatus,
  homeRequest,
  identity,
  installURL,
  openComputer,
  type HomeIdentity,
} from './home';
import { t } from './locales';

export function HomePanel({
  connection,
  close,
}: {
  connection: WebConnection | null;
  close: () => void;
}) {
  const [section, setSection] = useState<'apps' | 'computer'>('apps');
  const [refresh, setRefresh] = useState(0);
  const [me, setMe] = useState<HomeIdentity>();
  const [error, setError] = useState('');
  useEffect(() => {
    if (!connection) return;
    const controller = new AbortController();
    setMe(undefined);
    setError('');
    void identity(connection, controller.signal)
      .then((value) => {
        if (!controller.signal.aborted) setMe(value);
      })
      .catch((e) => {
        if (!controller.signal.aborted)
          setError(e.message === t('homeMismatch') ? e.message : t('homeUnavailable'));
      });
    return () => controller.abort();
  }, [connection, refresh]);
  return (
    <Dialog open onClose={close} aria-labelledby="web-home-title" className="web-home">
      <div className="dialog-heading">
        <h2 id="web-home-title">Being Home</h2>
        <button className="close" aria-label={t('closeHome')} onClick={close} />
      </div>
      <div className="dialog-body">
        <div className="home-sections">
          {(['apps', 'computer'] as const).map((id) => (
            <button key={id} aria-pressed={id === section} onClick={() => setSection(id)}>
              {t(id === 'apps' ? 'homeApps' : 'cloudComputer')}
            </button>
          ))}
          <button
            title={t('refreshHome')}
            aria-label={t('refreshHome')}
            onClick={() => setRefresh((n) => n + 1)}
          >
            <Icon name="refresh" size={17} />
          </button>
        </div>
        {!connection ? (
          <p>{t('connectYourBeingInTheWeb')}</p>
        ) : error ? (
          <p role="status">{error}</p>
        ) : !me?.being ? (
          <p role="status">{t('connecting')}</p>
        ) : section === 'apps' ? (
          <Apps connection={connection} account={me.user.id} profile={me.being.id} />
        ) : me.computer_enabled ? (
          <Computer profile={me.being.id} account={me.user.id} connection={connection} />
        ) : (
          <p>{t('noComputer')}</p>
        )}
      </div>
      <div className="dialog-footer">
        <a href={HOME_BASE_URL} target="_blank" rel="noreferrer">
          {t('openHome')} ↗
        </a>
      </div>
    </Dialog>
  );
}

function Apps(scope: { connection: WebConnection; account: string; profile: string }) {
  const [selected, setSelected] = useState<HomeConnectorCatalogItem>();
  const [query, setQuery] = useState('');
  const [after, setAfter] = useState<string>();
  const [page, setPage] = useState<HomeConnectorCatalogPage>();
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(false);
    const timer = setTimeout(
      () => {
        void catalog(controller.signal, query, after)
          .then((result) => {
            if (controller.signal.aborted) return;
            if (!result.enabled || !Array.isArray(result.items)) throw Error();
            setPage((previous) => ({
              ...result,
              items: [
                ...(after ? (previous?.items ?? []) : []),
                ...result.items.filter(hasRemoteRuntime),
              ],
            }));
          })
          .catch(() => {
            if (!controller.signal.aborted) setError(true);
          })
          .finally(() => {
            if (!controller.signal.aborted) setLoading(false);
          });
      },
      query && !after ? 250 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, after]);
  if (selected)
    return <AppTools kit={selected} scope={scope} back={() => setSelected(undefined)} />;
  return (
    <>
      <input
        type="search"
        placeholder={t('searchApps')}
        aria-label={t('searchApps')}
        value={query}
        onChange={(e) => {
          setPage(undefined);
          setAfter(undefined);
          setQuery(e.target.value);
        }}
      />
      {page?.items.map((kit) => (
        <div className="home-app-row" key={kit.release_id}>
          <div>
            <strong>{kit.name}</strong>
            <p>{kit.description}</p>
          </div>
          {kit.installation_ids.length > 0 && kit.availability === 'listed' ? (
            <button onClick={() => setSelected(kit)}>{common('tools')} ›</button>
          ) : kit.availability === 'listed' ? (
            <a href={installURL(kit.release_id)} target="_blank" rel="noreferrer">
              {t('connectApp')} ↗
            </a>
          ) : (
            <span>{kit.unavailable_reason}</span>
          )}
        </div>
      ))}
      {loading ? (
        <p role="status">{t('connecting')}</p>
      ) : error ? (
        <p role="alert">{t('homeUnavailable')}</p>
      ) : page?.next_after ? (
        <button onClick={() => setAfter(page.next_after!)}>{t('moreApps')}</button>
      ) : !page?.items.length ? (
        <p>{t('noApps')}</p>
      ) : null}
    </>
  );
}

function Computer({
  profile,
  account,
  connection,
}: {
  profile: string;
  account: string;
  connection: WebConnection;
}) {
  const [data, setData] = useState<Awaited<ReturnType<typeof computerStatus>>>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [stop, setStop] = useState(false);
  const [pending, setPending] = useState<HomeOperation>();
  const intent = useRef<{ kind: string; key: string } | null>(null);
  const [controller] = useState(() => new AbortController());
  const { signal } = controller;
  useEffect(() => {
    if (busy) return;
    let disposed = false;
    let timer: number;
    async function poll() {
      try {
        if (pending) {
          const operation = await homeRequest<HomeOperation>(
            '/v1/me/computer/operations/' + encodeURIComponent(pending.id),
            signal,
          );
          if (disposed) return;
          if (operation.id !== pending.id || operation.computer_id !== pending.computer_id)
            throw Error();
          if (['failed', 'succeeded'].includes(operation.status)) {
            setPending(undefined);
            if (operation.status === 'failed') setError(t('computerFailed'));
          }
        }
        const next = await computerStatus(profile, signal);
        if (!disposed) setData(next);
      } catch {
        if (!disposed) setError(t('homeUnavailable'));
      }
      if (!disposed) timer = window.setTimeout(poll, 5000);
    }
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [profile, signal, busy, pending]);
  useEffect(() => () => controller.abort(), [controller]);
  async function act(kind: 'ensure' | 'stop' | 'open') {
    if (!data || busy || pending) return;
    setBusy(true);
    setError('');
    setStop(false);
    const tab = kind === 'open' ? window.open('about:blank', '_blank') : null;
    if (tab) tab.opener = null;
    try {
      const me = await identity(connection, signal);
      if (me.user.id !== account || me.being?.id !== profile || !me.computer_enabled) throw Error();
      const latest = await computerStatus(profile, signal);
      if (
        latest.computer?.id !== data.computer?.id ||
        latest.computer?.generation !== data.computer?.generation ||
        latest.computer?.status !== data.computer?.status
      )
        throw Error();
      if (kind === 'open') {
        if (!tab || !latest.ready || !latest.computer) throw Error();
        tab.location.replace(await openComputer(connection, latest.computer, signal));
      } else {
        if (intent.current?.kind !== kind) intent.current = { kind, key: crypto.randomUUID() };
        const queued = await homeRequest<{ operation: HomeOperation }>(
          '/v1/me/computer/' + kind,
          signal,
          'POST',
          {},
          intent.current.key,
        );
        if (!queued.operation?.id) throw Error();
        intent.current = null;
        setPending(queued.operation);
      }
    } catch {
      tab?.close();
      if (!signal.aborted) setError(t('computerFailed'));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  const running = data?.computer?.status === 'running';
  const blocked =
    busy ||
    !!pending ||
    !data ||
    !!(data.computer && !['running', 'stopped', 'error'].includes(data.computer.status));
  return (
    <section className="web-computer">
      <h3>{t('cloudComputer')}</h3>
      <p role="status">
        {pending
          ? t('connecting')
          : data?.ready
            ? t('computerReady')
            : !data || running
              ? t('connecting')
              : (data.computer?.status ?? t('computerOff'))}
      </p>
      {error && <p role="alert">{error}</p>}
      {stop ? (
        <>
          <p>{t('stopWarning')}</p>
          <button onClick={() => setStop(false)}>{t('keepRunning')}</button>
          <button onClick={() => void act('stop')}>{t('stopComputer')}</button>
        </>
      ) : (
        <>
          <button
            className="primary"
            disabled={blocked || (running && !data?.ready)}
            onClick={() => void act(running ? 'open' : 'ensure')}
          >
            {t(running ? 'openComputer' : 'wakeComputer')}
          </button>
          {running && (
            <button disabled={blocked} onClick={() => setStop(true)}>
              {t('stopComputer')}
            </button>
          )}
        </>
      )}
    </section>
  );
}
