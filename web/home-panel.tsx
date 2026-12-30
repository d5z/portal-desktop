import { legalDocuments } from '../desktop/renderer/shared/components/legal-links';
import { CloudDataPanel } from '../desktop/renderer/home/components/cloud-data';
import { webCloudData } from './cloud-data';
import { useWebConfirmation } from './use-web-confirmation';
import { t as privacy } from '../desktop/renderer/locales/privacy';
import styles from './computer-actions.module.scss';
import {
  ConnectorCatalog,
  ConnectorToolbar,
} from '../desktop/renderer/connectors/components/connector-catalog';
import { t as homeText } from '../desktop/renderer/locales/home';
import { BeingPager, BEING_PANEL_WIDTH } from '../desktop/renderer/app/components/being-pager';
import {
  PanelResizeHandle,
  usePanelWidth,
} from '../desktop/renderer/shared/components/panel-resize';
import { t as appText } from '../desktop/renderer/locales/app';
import { Icon as Glyph } from '../desktop/renderer/shared/icons/icon';
import { AppBack, AppTools } from './app-tools';
import { FeishuDetail } from '../desktop/renderer/connectors/components/feishu-detail';
import { useFeishuCatalog } from '../desktop/renderer/connectors/hooks/use-feishu-catalog';
import { isFeishuEntry } from '../desktop/renderer/connectors/models/catalog';
import { createFeishuClient } from './feishu';
import { phoneQuery } from './viewport';
import { t as common } from '../desktop/renderer/shared/locales/common';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  useRef,
  type ReactNode,
  type Ref,
  type KeyboardEvent,
} from 'react';
import type { HomeOperation } from '../desktop/shared/home/api';
import type { HomeConnectorCatalogItem } from '../desktop/shared/home/api';
import { PortalError } from './portal';
import { ComputerPresence } from '../desktop/renderer/home/components/computer-presence';
import { GroveDirectory } from './grove-directory';
import type { TownModel } from '../desktop/renderer/town/models/town';
import { Dialog } from '../desktop/renderer/shared/components/dialog';
import type { SettingsDetail } from '../desktop/renderer/shared/components/settings-surface';
import { Icon } from '../desktop/renderer/shared/icons/web';
import type { WebConnection } from './connection';
import {
  appHome,
  appIdentity,
  catalog,
  computerStatus,
  computerRequest,
  computerIdentity,
  installURL,
  openComputer,
  type HomeIdentity,
} from './home';
import { t } from './locales';

const ReadOnlyPreview = lazy(() => import('./read-only-preview'));
const WebLibrary = lazy(() => import('./library'));

export function HomePanel({
  signOut,
  connection,
  beingName = connection.name,
  close,
  closeButtonRef,
  profile,
  details,
  openModels,
  openApps,
  overlay = false,
  onSectionChange,
  onDetailChange,
  town,
  embedded = false,
}: {
  signOut?: () => void;
  profile?: ReactNode;
  openModels?(): void;
  openApps?(): void;
  town?: TownModel;
  embedded?: boolean;
  overlay?: boolean;
  onSectionChange?(): void;
  onDetailChange?(detail: SettingsDetail | null): void;
  details?: ReactNode;
  connection: WebConnection;
  beingName?: string;
  close: () => void;
  closeButtonRef?: Ref<HTMLButtonElement>;
}) {
  const [section, setSection] = useState<'profile' | 'library' | 'apps' | 'computer' | 'cloud'>(
    details ? 'profile' : 'apps',
  );
  const panel = useRef<HTMLElement>(null);
  const [width, setWidth] = usePanelWidth('being', BEING_PANEL_WIDTH);
  const cloudOpen = section === 'cloud';
  const cloudEntry = useRef<HTMLButtonElement>(null);
  const cloudBack = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  useLayoutEffect(() => {
    if (cloudOpen) {
      cloudBack.current?.focus();
      returnFocus.current = true;
    } else if (returnFocus.current) {
      cloudEntry.current?.focus();
      returnFocus.current = false;
    }
  }, [cloudOpen]);
  const needsHome = section === 'computer';
  const [refresh, setRefresh] = useState(0);
  const [me, setMe] = useState<HomeIdentity>();
  const [error, setError] = useState('');
  const selectSection = (next: typeof section) => {
    if (next === 'profile' || next === 'library') {
      setMe(undefined);
      setError('');
    }
    onSectionChange?.();
    setSection(next);
  };
  useEffect(() => {
    if (!needsHome) return;
    const controller = new AbortController();
    setMe(undefined);
    setError('');
    void computerIdentity(connection, controller.signal)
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
  const backOnEscape = (event: KeyboardEvent) => {
    if (cloudOpen && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      selectSection('profile');
    }
  };
  const heading = !embedded && (
    <div className="dialog-heading">
      {cloudOpen && (
        <button
          type="button"
          className="home-refresh"
          ref={cloudBack}
          aria-label={appText('backToProfile')}
          onClick={() => selectSection('profile')}
        >
          <Glyph name="back" width="16" height="16" />
        </button>
      )}
      <h2 id="web-home-title">{cloudOpen ? privacy('manage') : 'Being Home'}</h2>
      {details && needsHome && refreshButton}
      <button ref={closeButtonRef} className="close" aria-label={t('closeHome')} onClick={close} />
    </div>
  );
  const content = cloudOpen ? (
    <>
      {heading}
      <div className="dialog-body web-cloud-data" data-no-swipe key="cloud">
        <WebCloudData
          key={JSON.stringify([
            connection.endpoint,
            connection.portalAccount?.user,
            connection.beingId,
          ])}
          connection={connection}
        />
      </div>
    </>
  ) : (
    <>
      {heading}
      <div className="dialog-body">
        {section === 'apps' ? (
          <div className="web-home-content">
            <Apps
              key={JSON.stringify([
                connection.endpoint,
                connection.portalAccount?.user,
                connection.beingId,
              ])}
              connection={connection}
              town={town}
              onDetailChange={onDetailChange}
            />
          </div>
        ) : (
          <>
            {profile}
            <BeingPager
              web
              key={JSON.stringify([
                connection.endpoint,
                connection.portalAccount?.user,
                connection.beingId,
              ])}
              value={section}
              onChange={selectSection}
              pages={{
                profile: (
                  <div className="web-being-details">
                    {details}
                    <h3>{appText('configure')}</h3>
                    <div className="web-being-group">
                      <button onClick={openApps}>
                        <Glyph name="lucide-layout-grid" />
                        {appText('appSettings')}
                        <Glyph name="chat-chevron-right" />
                      </button>
                      <button onClick={openModels}>
                        <Glyph name="lucide-layers" />
                        {common('modelSettings')}
                        <Glyph name="chat-chevron-right" />
                      </button>
                      <button ref={cloudEntry} onClick={() => selectSection('cloud')}>
                        <Glyph name="lucide-folder" />
                        {privacy('manage')}
                        <Glyph name="chat-chevron-right" />
                      </button>
                      {legalDocuments.map(({ key, url, icon }) => (
                        <button
                          key={key}
                          onClick={() => window.open(url, '_blank', 'noopener,noreferrer')}
                        >
                          <Glyph name={icon} />
                          {common(key)}
                          <Glyph name="chat-chevron-right" />
                        </button>
                      ))}
                    </div>
                  </div>
                ),
                library: (
                  <Suspense fallback={<p role="status">{t('connecting')}</p>}>
                    <WebLibrary
                      active={section === 'library'}
                      connection={connection}
                      onConnect={() => selectSection('computer')}
                    />
                  </Suspense>
                ),
                computer:
                  needsHome && me?.being && me.computer_enabled ? (
                    <Computer
                      key={connection.endpoint}
                      name={beingName}
                      profile={me.being.id}
                      account={me.user.id}
                      initiallyUnprovisioned={me.lifecycle?.computer === 'unprovisioned'}
                      signOut={signOut}
                      connection={connection}
                    />
                  ) : (
                    <ComputerScreen
                      name={beingName}
                      loading={!error && !me}
                      status={error || (me ? t('noComputer') : t('connecting'))}
                    >
                      {error && (
                        <button
                          className="being-computer-primary"
                          onClick={() => setRefresh((n) => n + 1)}
                        >
                          {common('retry')}
                        </button>
                      )}
                    </ComputerScreen>
                  ),
              }}
            />
          </>
        )}
      </div>
    </>
  );
  if (embedded) return <div className="web-home-inline">{content}</div>;
  return !overlay ? (
    <aside
      ref={panel}
      style={{ width }}
      onKeyDown={backOnEscape}
      className="web-home web-home-docked"
      aria-labelledby="web-home-title"
    >
      <PanelResizeHandle
        panel={panel}
        label={appText('resizeBeingInfo')}
        width={width}
        onResize={setWidth}
        initial={BEING_PANEL_WIDTH}
        max={900}
        reserve={470}
      />
      {content}
    </aside>
  ) : (
    <Dialog
      open
      id="web-home-dialog"
      onKeyDown={backOnEscape}
      onClose={close}
      aria-labelledby="web-home-title"
      className="web-home web-home-docked"
    >
      {content}
    </Dialog>
  );
}

function WebCloudData({ connection }: { connection: WebConnection }) {
  const source = useMemo(() => webCloudData(connection), [connection]);
  return <CloudDataPanel source={source} web />;
}

function Apps({
  connection,
  town,
  onDetailChange,
}: {
  connection: WebConnection;
  town?: TownModel;
  onDetailChange?(detail: SettingsDetail | null): void;
}) {
  const [runtimeFilter, setRuntimeFilter] = useState<'all' | 'local' | 'cloud'>('all');
  const [missing, setMissing] = useState(false);
  const [selected, setSelected] = useState<HomeConnectorCatalogItem>();
  const [query, setQuery] = useState('');
  const search = missing ? '' : query;
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<
    { account: string; profile: string; feishu: ReturnType<typeof createFeishuClient> } & Awaited<
      ReturnType<typeof catalog>
    >
  >();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (missing) return;
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError('');
    setPage(undefined);
    const timer = setTimeout(
      async () => {
        try {
          const me = await appIdentity(connection, signal);
          const result = await catalog(connection, signal, search);
          if (signal.aborted) return;
          setPage({
            ...result,
            account: me.user.id,
            profile: me.being!.id,
            feishu: createFeishuClient(connection, me.user.id, me.being!.id, revision, signal),
          });
          if (!result.kits) {
            setMissing(true);
            setError(t('cloudCatalogUnavailable'));
          } else if (!result.installationsAvailable) setError(t('installationsUnavailable'));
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
      search ? 250 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [search, missing, revision, connection]);
  const load = useCallback(() => {
    setMissing(false);
    setRevision((value) => value + 1);
  }, []);
  const back = useCallback(
    (changed: boolean) => {
      setSelected(undefined);
      if (changed) load();
    },
    [load],
  );
  useLayoutEffect(() => {
    if (!selected || !isFeishuEntry(selected) || !onDetailChange) return;
    onDetailChange({
      id: selected.release_id,
      title: homeText('appDetails'),
      back: () => back(true),
    });
    return () => onDetailChange(null);
  }, [selected, onDetailChange, back]);
  const { visible } = useFeishuCatalog(
    page?.kits ? page.feishu.resources : undefined,
    page?.kits?.items ?? [],
    query,
    selected,
  );
  if (selected && page) {
    return (
      <div data-no-swipe>
        <div className="connector-settings web-app-detail">
          {isFeishuEntry(selected) ? (
            <FeishuDetail
              kit={selected}
              resources={page.feishu.resources}
              api={page.feishu.api}
              back={!onDetailChange && <AppBack onClick={() => back(true)} />}
            />
          ) : (
            <AppTools
              kit={selected}
              scope={{ connection, account: page.account, profile: page.profile }}
              back={back}
            />
          )}
        </div>
      </div>
    );
  }
  const added =
    page && !page.kits?.enabled && runtimeFilter === 'all'
      ? page.installations.filter(
          (item) =>
            item.desired_state !== 'removed' &&
            item.kit_id.toLowerCase().includes(query.trim().toLowerCase()),
        )
      : [];
  const connect = (kit: HomeConnectorCatalogItem) => {
    if (isFeishuEntry(kit)) return setSelected(kit);
    window.open(installURL(connection, kit.release_id), '_blank', 'noopener,noreferrer');
  };
  return (
    <div className="connector-settings">
      <ConnectorToolbar
        runtimeFilter={runtimeFilter}
        setRuntimeFilter={setRuntimeFilter}
        query={query}
        setQuery={setQuery}
        load={load}
        catalogLoading={loading}
      />
      {runtimeFilter === 'local' && <p className="field-help">{t('localAppsNote')}</p>}
      {loading && <p role="status">{homeText('loadingGroup')}</p>}
      {error && runtimeFilter !== 'local' && (
        <div className="web-catalog-error" data-empty={!page || undefined} role="alert">
          <span>
            <Glyph className="connector-line-icon" name="info-20" aria-hidden="true" />
            {error}
          </span>
          <div>
            {(page || connection.portalAccount) && (
              <a href={appHome(connection)} target="_blank" rel="noreferrer">
                {t('openHome')} ↗
              </a>
            )}
            <button className="secondary" onClick={load}>
              {common('retry')}
            </button>
          </div>
        </div>
      )}
      {added.length > 0 && (
        <section className="connector-group">
          <h3>{homeText('addedLength', { length: added.length })}</h3>
          <div className="connector-grid">
            {added.map((item) => (
              <a
                key={item.id}
                className="connector-card is-clickable"
                href={installURL(connection, item.root_release_id)}
                target="_blank"
                rel="noreferrer"
              >
                <strong>{item.kit_id}</strong> {t('manageApp')} ↗
              </a>
            ))}
          </div>
        </section>
      )}
      {page?.kits?.enabled === false && runtimeFilter !== 'local' && (
        <p className="field-help">{t('catalogDisabled')}</p>
      )}
      {page && !page.kits?.enabled && town && runtimeFilter === 'all' && (
        <GroveDirectory town={town} query={query} />
      )}
      {page?.kits && (
        <ConnectorCatalog
          catalog={visible}
          localUnavailable={t('desktopOnly')}
          installations={page.installations}
          installationsAvailable={page.installationsAvailable}
          catalogQuery={query}
          catalogEnabled={!!page.kits.enabled}
          runtimeFilter={runtimeFilter}
          showEmpty={!!page.kits.enabled}
          localKits={[]}
          localKitsReady={false}
          preparingSourceId={undefined}
          prepareBusy={false}
          onClear={() => {
            setQuery('');
            setRuntimeFilter('all');
          }}
          onOpen={(kit) =>
            page.profile &&
            kit.installation_ids.some((id) =>
              page.installations.some((item) => item.id === id && item.desired_state !== 'removed'),
            )
              ? setSelected(kit)
              : connect(kit)
          }
          onConnect={connect}
        />
      )}
    </div>
  );
}

function ComputerScreen({
  feedback,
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
  feedback?: ReactNode;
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
      {feedback}
    </figure>
  );
}

function Computer({
  signOut,
  name,
  profile,
  account,
  initiallyUnprovisioned,
  connection,
}: {
  signOut?: () => void;
  name: string;
  profile: string;
  account: string;
  initiallyUnprovisioned: boolean;
  connection: WebConnection;
}) {
  const [data, setData] = useState<Awaited<ReturnType<typeof computerStatus>>>();
  const unprovisioned = data?.unprovisioned ?? initiallyUnprovisioned;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [closed, setClosed] = useState(false);
  const [menu, setMenu] = useState(false);
  const [session, setSession] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState('');
  const { ask, dialog } = useWebConfirmation();
  const controls = useRef<HTMLDivElement>(null);
  function confirmAction(action: 'stop' | 'reset' | 'signOut') {
    setMenu(false);
    controls.current?.querySelector<HTMLButtonElement>('[aria-haspopup]')?.focus();
    return ask(action);
  }
  useEffect(() => {
    if (!menu) return;
    function dismiss(event: Event) {
      if (!controls.current?.contains(event.target as Node)) setMenu(false);
    }
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
    };
  }, [menu]);
  const [pending, setPending] = useState<HomeOperation>();
  const [retry, setRetry] = useState(0);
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
          const operation = await computerRequest<HomeOperation>(
            connection,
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
        const next = await computerStatus(
          connection,
          profile,
          signal,
          unprovisioned ? account : undefined,
        );
        if (!disposed) {
          setData(next);
          setError((previous) =>
            previous === t('homeUnavailable') || previous === t('computerRouteUnavailable')
              ? ''
              : previous,
          );
        }
      } catch (failure) {
        if (disposed) return;
        setData(undefined);
        if (failure instanceof PortalError && [401, 403, 404, 405, 409].includes(failure.status)) {
          setError(
            t(
              failure.status === 404 || failure.status === 405
                ? 'computerRouteUnavailable'
                : 'homeUnavailable',
            ),
          );
          return;
        }
        setError(t('homeUnavailable'));
      }
      if (!disposed) timer = window.setTimeout(poll, 5000);
    }
    void poll().finally(() => {
      if (!disposed) setRefreshing(false);
    });
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [connection, profile, account, unprovisioned, signal, busy, pending, retry]);
  useEffect(() => () => controller.abort(), [controller]);
  async function act(kind: 'ensure' | 'stop' | 'open' | 'browser/reset') {
    if (!data || busy || pending) return;
    setBusy(true);
    setError('');
    setNotice('');
    let tab: Window | null = null;
    try {
      if (kind === 'open' && (connection.portalAccount || !matchMedia(phoneQuery).matches)) {
        tab = window.open('about:blank', '_blank');
        if (tab) tab.opener = null;
      }
      const latest = await computerStatus(connection, profile, signal, account);
      if (
        kind === 'ensure' &&
        (latest.waitingForStorage || latest.unprovisioned !== data.unprovisioned)
      ) {
        setData(latest);
        return;
      }
      if (
        (!latest.computer && kind !== 'ensure') ||
        latest.computer?.id !== data.computer?.id ||
        latest.computer?.generation !== data.computer?.generation ||
        latest.computer?.status !== data.computer?.status
      )
        throw Error();
      if (kind === 'open') {
        if (!latest.ready || !latest.computer) throw Error();
        if (tab?.closed) return;
        if (connection.portalAccount) {
          if (!tab) throw Error();
          const { handoff } = await import('./web-handoff');
          await handoff(connection.portalAccount, latest.computer, tab, signal);
          return;
        }
        const url = await openComputer(connection, latest.computer, signal);
        signal.throwIfAborted();
        if (tab?.closed) return;
        if (tab) tab.location.replace(url);
        else window.location.assign(url);
      } else {
        if (intent.current?.kind !== kind) intent.current = { kind, key: crypto.randomUUID() };
        const queued = await computerRequest<{ operation?: HomeOperation; status?: string }>(
          connection,
          '/v1/me/computer/' + kind,
          signal,
          'POST',
          {},
          intent.current.key,
        );
        if (kind === 'browser/reset') {
          intent.current = null;
          setNotice(queued.status === 'cleared' ? privacy('cleared') : privacy('resetting'));
          setSession((n) => n + 1);
          return;
        }
        if (!queued.operation?.id) throw Error();
        setClosed(false);
        intent.current = null;
        setPending(queued.operation);
      }
    } catch (failure) {
      tab?.close();
      if (signal.aborted) return;
      if (
        kind === 'open' &&
        failure instanceof PortalError &&
        failure.code === 'reauthentication_required'
      )
        setError(t('computerLoginRequired'));
      else setError(t(kind === 'open' ? 'computerOpenFailed' : 'computerFailed'));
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
  const preview =
    connection.portalAccount && data?.ready && data.computer && !closed && !pending
      ? { portal: connection.portalAccount.portal, computer: data.computer }
      : null;
  let status = t('computerOff');
  if (!data && error) status = error;
  else if (pending || busy) status = unprovisioned ? homeText('creatingComputer') : t('connecting');
  else if (preview) status = homeText('preparingDisplay');
  else if (data?.ready) status = homeText('browserReady');
  else if (!data || running) status = error || t('connecting');
  else if (data.waitingForStorage) status = homeText('preparingCloudStorage');
  else if (unprovisioned) status = homeText('computerNotCreated');
  else if (data.computer?.status === 'starting') status = homeText('waking');
  else if (data.computer?.status === 'stopping') status = homeText('stopping');
  else if (data.computer?.status === 'stopped') status = homeText('computerAsleep');
  else if (data.computer?.status === 'error') status = homeText('computerNeedsRecovery');
  else if (data.computer) status = homeText('checkingComputerStatus');
  return (
    <ComputerScreen
      name={name}
      running={running}
      loading={busy || !!pending || !!data?.waitingForStorage || (!data && !error)}
      status={status}
      controls={
        <div
          ref={controls}
          className={styles.controls}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && menu) {
              event.preventDefault();
              event.stopPropagation();
              setMenu(false);
              controls.current?.querySelector<HTMLButtonElement>('[aria-haspopup]')?.focus();
            }
          }}
        >
          <button
            type="button"
            disabled={busy || refreshing}
            aria-busy={refreshing}
            aria-label={homeText('refreshComputerStatus')}
            title={homeText('refreshStatus')}
            onClick={() => {
              setMenu(false);
              setNotice('');
              setError('');
              setRefreshing(true);
              setRetry((n) => n + 1);
            }}
          >
            <Glyph
              name="refresh"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </button>
          <button
            type="button"
            aria-label={homeText('moreComputerActions')}
            title={homeText('more')}
            aria-haspopup="true"
            aria-expanded={menu}
            onClick={() => setMenu(!menu)}
          >
            <Glyph
              name="more"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </button>
          {menu && (
            <div
              role="group"
              aria-label={homeText('computerActions')}
              className={styles.menu}
              onClick={() => setMenu(false)}
            >
              {preview && (
                <>
                  <button type="button" disabled={blocked} onClick={() => setSession((n) => n + 1)}>
                    {homeText('reconnectBrowser')}
                  </button>
                  <button type="button" onClick={() => setClosed(true)}>
                    {homeText('closeBrowser')}
                  </button>
                </>
              )}
              {connection.portalAccount && data?.ready && (
                <button
                  type="button"
                  disabled={blocked}
                  onClick={async () => {
                    if (await confirmAction('reset')) void act('browser/reset');
                  }}
                >
                  {privacy('reset')}
                </button>
              )}
              {running && !pending && (
                <button
                  type="button"
                  disabled={blocked}
                  onClick={async () => {
                    if (await confirmAction('stop')) void act('stop');
                  }}
                >
                  {homeText('stopComputer')}
                </button>
              )}
              {signOut && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={async () => {
                    if (await confirmAction('signOut')) signOut();
                  }}
                >
                  {homeText('signOutAction')}
                </button>
              )}
            </div>
          )}
        </div>
      }
      feedback={
        data && (error || notice) ? (
          <p role={error ? 'alert' : 'status'}>{error || notice}</p>
        ) : null
      }
    >
      {dialog}
      {preview && (
        <Suspense fallback={null}>
          <ReadOnlyPreview
            key={JSON.stringify([
              account,
              profile,
              preview.computer.id,
              preview.computer.generation,
              session,
            ])}
            portal={preview.portal}
            user={account}
            computer={preview.computer}
            disabled={blocked}
            error={error}
            open={() => void act('open')}
          />
        </Suspense>
      )}
      {!data && error && (
        <button
          className="being-computer-primary"
          onClick={() => {
            setError('');
            setRetry((n) => n + 1);
          }}
        >
          {common('retry')}
        </button>
      )}
      {data && !preview && !data.waitingForStorage && (
        <button
          className="primary being-computer-primary"
          disabled={blocked || (running && !data.ready)}
          onClick={() =>
            running && connection.portalAccount
              ? setClosed(false)
              : void act(running ? 'open' : 'ensure')
          }
        >
          {unprovisioned
            ? homeText('createAndStart')
            : !running
              ? t('wakeComputer')
              : connection.portalAccount
                ? t('showPreview')
                : homeText('openBrowser')}
        </button>
      )}
    </ComputerScreen>
  );
}
