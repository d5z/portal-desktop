import type { ReactNode } from 'react';
import { t } from '../../locales/home';
import { t as commonText } from '../../shared/locales/common';
import { EmptyResults } from '../../shared/components/empty-results';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import type { LocalKit } from '../../../shared/host/tools';
import type { HomeConnectorCatalogItem } from '../../../shared/home/api';
import type { useConnectorCatalog } from '../hooks/use-connector-catalog';
import {
  hasRemoteRuntime,
  isLocalKit,
  linkedLocalKit,
  localKitFor,
  localSourceId,
} from '../models/catalog';
import { Icon } from '../../shared/icons/icon';
import { ConnectorIcon } from '../../shared/components/connector-icon';

type Catalog = ReturnType<typeof useConnectorCatalog>;

export function ConnectorToolbar({
  runtimeFilter,
  setRuntimeFilter,
  query,
  setQuery,
  load,
  catalogLoading,
}: Omit<Catalog['toolbar'], 'load'> & { load(): void }) {
  return (
    <div className="connector-toolbar">
      <SegmentedTabs
        choice
        className="connector-runtime-filter"
        label={t('kitRuntime')}
        value={runtimeFilter}
        options={(
          [
            ['all', commonText('all')],
            ['local', t('local')],
            ['cloud', t('cloud')],
          ] as const
        ).map(([value, label]) => ({ value, label }))}
        onChange={setRuntimeFilter}
      />
      <ConnectorSearch
        query={query}
        setQuery={setQuery}
        load={load}
        catalogLoading={catalogLoading}
      />
    </div>
  );
}

export function ConnectorSearch({
  query,
  setQuery,
  load,
  catalogLoading,
}: {
  query: string;
  setQuery(value: string): void;
  load(): void;
  catalogLoading: boolean;
}) {
  return (
    <div className="connector-toolbar-utilities">
      <label className="connector-search">
        <Icon className="connector-line-icon" name="search-20" aria-hidden="true" />
        <input
          aria-label={t('searchApps')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void load();
          }}
          placeholder={t('searchApps')}
        />
      </label>
      <button
        className="connector-refresh"
        type="button"
        aria-label={commonText('refresh')}
        title={t('refreshApps')}
        onClick={() => {
          void load();
        }}
        disabled={catalogLoading}
        aria-busy={catalogLoading}
      >
        <Icon className="connector-line-icon" name="refresh-20" aria-hidden="true" />
      </button>
    </div>
  );
}

type CardActions = Pick<
  Catalog['list'],
  'localKits' | 'localKitsReady' | 'prepareBusy' | 'preparingSourceId'
> & {
  installationsAvailable?: boolean;
  localUnavailable?: string;
  onInstallLocal?: Catalog['list']['onInstallLocal'];
  pendingConnection?: string;
  onOpen: (kit: HomeConnectorCatalogItem) => void;
  onOpenLocal?: (kit: LocalKit) => void;
  onConnect: (kit: HomeConnectorCatalogItem) => void;
};

export function ConnectorCatalog({
  catalog,
  catalogQuery,
  catalogEnabled,
  installations,
  installationsAvailable = true,
  runtimeFilter,
  onClear,
  showEmpty,
  customTools,
  ...actions
}: Omit<Catalog['list'], 'onInstallLocal'> & CardActions & { customTools?: ReactNode }) {
  const installedKits: (HomeConnectorCatalogItem | LocalKit)[] = [];
  const shown = new Set<string>();
  const usedKits: HomeConnectorCatalogItem[] = [];
  const availableKits: HomeConnectorCatalogItem[] = [];
  const unavailableKits: HomeConnectorCatalogItem[] = [];
  const installed = new Set(
    installations.filter((item) => item.desired_state !== 'removed').map((item) => item.id),
  );
  for (const kit of catalog) {
    if (runtimeFilter === 'local' && !localSourceId(kit)) continue;
    if (runtimeFilter === 'cloud' && !hasRemoteRuntime(kit)) continue;
    const local = linkedLocalKit(kit, actions.localKits);
    if (runtimeFilter !== 'cloud' && local) {
      if (!shown.has(local.directory)) installedKits.push(kit);
      shown.add(local.directory);
    } else if (isLocalKit(kit) && localKitFor(kit, actions.localKits)) {
      // A name or another release can match an installed Kit without owning its switch.
      continue;
    } else if (kit.installation_ids.some((id) => !installationsAvailable || installed.has(id)))
      installedKits.push(kit);
    else if (!catalogEnabled || kit.availability !== 'listed') unavailableKits.push(kit);
    else if (isLocalKit(kit) && kit.local_install?.used_before) usedKits.push(kit);
    else availableKits.push(kit);
  }
  if (runtimeFilter !== 'cloud') {
    const search = catalogQuery.trim().toLocaleLowerCase();
    for (const kit of actions.localKits) {
      if (shown.has(kit.directory)) continue;
      if (
        [kit.name, kit.description, ...kit.tools.map((tool) => tool.name)].some((text) =>
          text.toLocaleLowerCase().includes(search),
        )
      )
        installedKits.push(kit);
    }
  }
  const empty =
    !installedKits.length && !usedKits.length && !availableKits.length && !unavailableKits.length;

  return (
    <>
      <ConnectorGroup
        {...actions}
        title={t('addedLength', { length: installedKits.length })}
        kits={installedKits}
        connected
      />
      {customTools}
      <ConnectorGroup
        {...actions}
        title={t('previouslyUsedLength', { length: usedKits.length })}
        kits={usedKits}
      />
      <ConnectorGroup {...actions} title={t('recommended')} kits={availableKits} recommended />
      <ConnectorGroup {...actions} title={t('unavailable')} kits={unavailableKits} disabled />
      {showEmpty &&
        empty &&
        (catalogQuery.trim() || runtimeFilter !== 'all' ? (
          <EmptyResults
            title={t('noMatchingApps')}
            description={t('tryAnotherKeywordOrShowAll')}
            action={{
              label: commonText('clearFilters'),
              onClick: onClear,
            }}
          />
        ) : (
          <EmptyResults title={t('noAppsAvailable')} description={t('availableAppsAppearHere')} />
        ))}
    </>
  );
}

function ConnectorGroup({
  title,
  recommended,
  kits,
  connected = false,
  pendingConnection,
  localUnavailable,
  localKits,
  localKitsReady,
  prepareBusy,
  preparingSourceId,
  onOpen,
  onOpenLocal,
  onConnect,
  onInstallLocal,
  disabled = false,
}: CardActions & {
  title: string;
  recommended?: boolean;
  kits: (HomeConnectorCatalogItem | LocalKit)[];
  connected?: boolean;
  disabled?: boolean;
}) {
  if (!kits.length) return null;
  return (
    <section className={`connector-group${recommended ? ' connector-recommended' : ''}`}>
      <h3>{title}</h3>
      <div className="connector-grid">
        {kits.map((kit) => {
          const standalone = 'directory' in kit;
          const isConnecting = !standalone && pendingConnection === kit.release_id;
          const local = standalone ? kit : localKitFor(kit, localKits);
          const localOnly =
            standalone || (isLocalKit(kit) && !(localUnavailable && hasRemoteRuntime(kit)));
          const preparing =
            !standalone &&
            preparingSourceId !== undefined &&
            preparingSourceId === localSourceId(kit);
          const blocked = localOnly && !local && !onInstallLocal;
          const open =
            disabled || blocked ? undefined : () => (standalone ? onOpenLocal?.(kit) : onOpen(kit));
          const action =
            !standalone && localOnly && !local
              ? {
                  label: localUnavailable || commonText('install'),
                  onClick: () => onInstallLocal?.(kit),
                  icon: false,
                }
              : standalone || connected || local
                ? { label: t('manageApps'), onClick: open, icon: true }
                : { label: t('connect'), onClick: () => onConnect(kit), icon: false };
          const actionLabel = isConnecting
            ? t('connectingApp')
            : preparing
              ? t('preparing')
              : disabled
                ? t('unavailable')
                : action.label;

          return (
            <article
              className={`connector-card${open ? ' is-clickable' : ''}`}
              key={standalone ? kit.directory : kit.release_id}
              role={open ? 'button' : undefined}
              onClick={open}
              onKeyDown={(event) => {
                if (
                  event.target === event.currentTarget &&
                  open &&
                  (event.key === 'Enter' || event.key === ' ')
                ) {
                  event.preventDefault();
                  open();
                }
              }}
              aria-label={open ? t('viewDetailsForName', { name: kit.name }) : undefined}
              tabIndex={open ? 0 : undefined}
            >
              <ConnectorIcon name={kit.name} iconURL={standalone ? undefined : kit.icon_url} />
              <div className="connector-card-copy">
                <strong>{kit.name}</strong>
                {!standalone && !connected && (kit.description || disabled) && (
                  <small>
                    {disabled
                      ? kit.unavailable_reason || kit.description || t('currentlyUnavailable')
                      : kit.description}
                  </small>
                )}
                {local && (
                  <small className="connector-local-status">
                    {local.problem ? t('localFileError') : t('installedLocally')}
                  </small>
                )}
                {!localUnavailable && !standalone && !local && kit.local_install?.used_before && (
                  <small className="connector-local-status">
                    {t('previouslyUsedNotInstalledHere')}
                  </small>
                )}
              </div>
              <button
                className="connector-card-action"
                data-icon-only={action.icon || isConnecting || undefined}
                type="button"
                aria-label={actionLabel}
                title={actionLabel}
                disabled={
                  disabled ||
                  blocked ||
                  isConnecting ||
                  preparing ||
                  (prepareBusy && localOnly && !local) ||
                  (localOnly && !localKitsReady)
                }
                aria-busy={isConnecting || preparing}
                onClick={(event) => {
                  event.stopPropagation();
                  action.onClick?.();
                }}
              >
                {isConnecting || preparing ? (
                  <span className="connector-loading-spinner" aria-hidden="true" />
                ) : action.icon ? (
                  <Icon
                    className="connector-line-icon"
                    name="chevron-right-20"
                    aria-hidden="true"
                  />
                ) : (
                  <span>{actionLabel}</span>
                )}
              </button>
            </article>
          );
        })}
      </div>
    </section>
  );
}
