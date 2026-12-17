import {
  ConnectorCatalog,
  ConnectorSearch,
} from '../desktop/renderer/connectors/components/connector-catalog';
import { t as homeText } from '../desktop/renderer/locales/home';
import { beingTabs } from '../desktop/renderer/app/components/workspace-options';
import { SegmentedTabs } from '../desktop/renderer/shared/components/segmented-tabs';
import { t as appText } from '../desktop/renderer/locales/app';
import { Icon as Glyph } from '../desktop/renderer/shared/icons/icon';
import { AppTools } from './app-tools';
import { t as common } from '../desktop/renderer/shared/locales/common';
import { lazy, Suspense, useEffect, useState, useRef, type ReactNode } from 'react';
import type { HomeOperation } from '../desktop/shared/home/api';
import type { HomeConnectorCatalogItem } from '../desktop/shared/home/api';
import { ComputerPresence } from '../desktop/renderer/home/components/computer-presence';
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

const WebLibrary = lazy(() => import('./library'));

export function HomePanel({
  connection,
  close,
  profile,
  details,
  actions,
  openApps,
  embedded = false,
}: {
  profile?: ReactNode;
  actions?: ReactNode;
  openApps?(): void;
  embedded?: boolean;
  details?: ReactNode;
  connection: WebConnection;
  close: () => void;
}) {
  const [section, setSection] = useState<'profile' | 'library' | 'apps' | 'computer'>(
    details ? 'profile' : 'apps',
  );
  const needsHome = section === 'computer';
  const [refresh, setRefresh] = useState(0);
  const [me, setMe] = useState<HomeIdentity>();
  const [error, setError] = useState('');
  const [backward, setBackward] = useState(false);
  const selectSection = (next: typeof section) => {
    const order = ['profile', 'apps', 'library', 'computer'];
    setBackward(order.indexOf(next) < order.indexOf(section));
    if (next === 'profile' || next === 'library') {
      setMe(undefined);
      setError('');
    }
    setSection(next);
  };
  useEffect(() => {
    if (!needsHome) return;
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
  }, [connection, refresh, needsHome]);
  const refreshButton = (
    <button
      className="home-refresh"
      title={t('refreshHome')}
      aria-label={t('refreshHome')}
      onClick={() => setRefresh((n) => n + 1)}
    >
      <Icon name="refresh" size={17} />
    </button>
  );
  const content = (
    <>
      {!embedded && (
        <div className="dialog-heading">
          <h2 id="web-home-title">Being Home</h2>
          {details && needsHome && refreshButton}
          <button className="close" aria-label={t('closeHome')} onClick={close} />
        </div>
      )}
      <div className="dialog-body">
        {details ? (
          <>
            {profile}
            <SegmentedTabs
              className="being-tabs"
              label={appText('beingInfoSections')}
              value={section === 'apps' ? 'profile' : section}
              onChange={selectSection}
              options={beingTabs().map(([value, label]) => ({
                value,
                label,
                id: 'web-tab-' + value,
                controls: 'web-home-content',
              }))}
            />
          </>
        ) : (
          !embedded && (
            <div className="home-sections">
              <SegmentedTabs
                label={appText('beingInfoSections')}
                choice
                value={section === 'profile' ? 'apps' : section}
                onChange={selectSection}
                options={[
                  { value: 'apps', label: t('homeApps') },
                  { value: 'library', label: appText('library') },
                  { value: 'computer', label: t('cloudComputer') },
                ]}
              />
              {needsHome && refreshButton}
            </div>
          )
        )}
        <div
          className="web-home-content"
          id={details ? 'web-home-content' : undefined}
          data-backward={backward}
          key={section}
          role={details ? 'tabpanel' : undefined}
          aria-labelledby={
            details ? 'web-tab-' + (section === 'apps' ? 'profile' : section) : undefined
          }
          tabIndex={details ? 0 : undefined}
        >
          {section === 'profile' ? (
            <div className="web-being-details">
              {details}
              <h3>{appText('configure')}</h3>
              <div className="web-being-group">
                <button onClick={openApps}>
                  <Glyph name="lucide-layout-grid" />
                  {appText('appSettings')}
                  <Glyph name="chat-chevron-right" />
                </button>
                {actions}
              </div>
            </div>
          ) : section === 'library' ? (
            <Suspense fallback={<p role="status">{t('connecting')}</p>}>
              <WebLibrary connection={connection} onConnect={() => selectSection('computer')} />
            </Suspense>
          ) : section === 'apps' ? (
            <Apps connection={connection} />
          ) : me?.being && me.computer_enabled ? (
            <Computer profile={me.being.id} account={me.user.id} connection={connection} />
          ) : (
            <ComputerScreen
              name={connection.name}
              loading={!error && !me}
              status={error || (me ? t('noComputer') : t('connecting'))}
            >
              {error && (
                <button className="being-computer-primary" onClick={() => setRefresh((n) => n + 1)}>
                  {common('retry')}
                </button>
              )}
            </ComputerScreen>
          )}
        </div>
      </div>
    </>
  );
  if (embedded) return <div className="web-home-inline">{content}</div>;
  return details ? (
    <aside className="web-home web-home-docked" aria-labelledby="web-home-title">
      {content}
    </aside>
  ) : (
    <Dialog open onClose={close} aria-labelledby="web-home-title" className="web-home">
      {content}
    </Dialog>
  );
}

function Apps({ connection }: { connection: WebConnection }) {
  const [selected, setSelected] = useState<HomeConnectorCatalogItem>();
  const [query, setQuery] = useState('');
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<
    { account: string; profile: string } & Awaited<ReturnType<typeof catalog>>
  >();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError('');
    setPage(undefined);
    const timer = setTimeout(
      async () => {
        try {
          const me = await identity(connection, signal);
          const result = await catalog(signal, query);
          if (!signal.aborted) setPage({ ...result, account: me.user.id, profile: me.being!.id });
        } catch (e) {
          if (!signal.aborted)
            setError(
              e instanceof Error && e.message === t('homeMismatch')
                ? e.message
                : homeText('couldntLoadTheAppCatalog'),
            );
        } finally {
          if (!signal.aborted) setLoading(false);
        }
      },
      query ? 250 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, revision, connection]);
  if (selected && page)
    return (
      <AppTools
        kit={selected}
        scope={{ connection, account: page.account, profile: page.profile }}
        back={() => setSelected(undefined)}
      />
    );
  const connect = (kit: HomeConnectorCatalogItem) => {
    window.open(installURL(kit.release_id), '_blank', 'noopener,noreferrer');
  };
  const load = () => setRevision((value) => value + 1);
  return (
    <div className="connector-settings">
      <div className="connector-toolbar">
        <ConnectorSearch query={query} setQuery={setQuery} load={load} catalogLoading={loading} />
      </div>
      {loading && <p role="status">{homeText('loadingGroup')}</p>}
      {error && (
        <div className="web-catalog-error" role="alert">
          <span>{error}</span>
          <button className="secondary" onClick={load}>
            {common('retry')}
          </button>
        </div>
      )}
      {page && (
        <ConnectorCatalog
          catalog={page.kits.items
            .filter(hasRemoteRuntime)
            .map((kit) => ({ ...kit, local_install: null }))}
          installations={page.installations}
          catalogQuery={query}
          catalogEnabled={!!page.kits.enabled}
          runtimeFilter="all"
          showEmpty
          localKits={[]}
          localKitsReady={false}
          preparingSourceId={undefined}
          prepareBusy={false}
          onClear={() => setQuery('')}
          onOpen={(kit) =>
            kit.installation_ids.some((id) =>
              page.installations.some((item) => item.id === id && item.desired_state !== 'removed'),
            )
              ? setSelected(kit)
              : connect(kit)
          }
          onConnect={connect}
          onInstallLocal={connect}
        />
      )}
    </div>
  );
}

function ComputerScreen({
  name,
  loading,
  status,
  children,
  controls,
  running,
}: {
  name: string;
  loading: boolean;
  status: string;
  children?: ReactNode;
  controls?: ReactNode;
  running?: boolean;
}) {
  return (
    <figure className="being-computer" aria-busy={loading}>
      <div className="being-computer-screen" data-connection={running ? 'running' : 'sleeping'}>
        <ComputerPresence loading={loading} />
        <strong role="status">{status}</strong>
        {children}
      </div>
      <figcaption className="being-computer-footer">
        <span>{homeText('screenForBeing', { name })}</span>
        {controls}
      </figcaption>
    </figure>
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
        if (!disposed) {
          setData(next);
          setError((previous) => (previous === t('homeUnavailable') ? '' : previous));
        }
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
    <ComputerScreen
      name={connection.name}
      running={running}
      loading={busy || !!pending || (!data && !error)}
      status={
        pending || busy
          ? t('connecting')
          : data?.ready
            ? t('computerReady')
            : !data || running
              ? error || t('connecting')
              : t('computerOff')
      }
      controls={
        running &&
        !stop && (
          <button disabled={blocked} onClick={() => setStop(true)}>
            {t('stopComputer')}
          </button>
        )
      }
    >
      {data && error && <p role="alert">{error}</p>}
      {stop ? (
        <>
          <p>{t('stopWarning')}</p>
          <div>
            <button onClick={() => setStop(false)}>{t('keepRunning')}</button>
            <button onClick={() => void act('stop')}>{t('stopComputer')}</button>
          </div>
        </>
      ) : (
        data && (
          <button
            className="primary being-computer-primary"
            disabled={blocked || (running && !data.ready)}
            onClick={() => void act(running ? 'open' : 'ensure')}
          >
            {t(running ? 'openComputer' : 'wakeComputer')}
          </button>
        )
      )}
    </ComputerScreen>
  );
}
