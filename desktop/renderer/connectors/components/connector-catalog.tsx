import { useEffect, useState, type ReactNode } from 'react';
import {
  feishuBotPath,
  type ConnectorResources,
  type FeishuBotView,
} from '../../../shared/home/connectors';
import { feishuBotStatus } from './feishu-bot';
import { isFeishu } from '../models/catalog';
import { t } from '../../locales/home';
import { t as commonText } from '../../shared/locales/common';
import { EmptyResults } from '../../shared/components/empty-results';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import type { HomeConnectorCatalogItem } from '../../../shared/home/api';
import type { useConnectorCatalog } from '../hooks/use-connector-catalog';
import { hasRemoteRuntime, isLocalKit, localKitFor, localSourceId } from '../models/catalog';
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
  resources,
  onBot,
  ...actions
}: {
  resources?: ConnectorResources;
  onBot?: (icon?: string | null, legacy?: HomeConnectorCatalogItem[]) => void;
} & Omit<Catalog['list'], 'onInstallLocal'> &
  CardActions) {
  const [botState, setBotState] = useState<FeishuBotView['state']>();
  useEffect(() => {
    if (!resources) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function refresh(access: ConnectorResources) {
      try {
        const context = await access.context();
        if (signal.aborted) return;
        const bot = await access.request<FeishuBotView>(
          context,
          feishuBotPath,
          'GET',
          undefined,
          signal,
        );
        if (!signal.aborted) setBotState(bot.state);
      } catch {
        if (!signal.aborted) setBotState(undefined);
      }
    }
    void refresh(resources);
    return () => controller.abort();
  }, [resources, catalog]);
  const query = catalogQuery.trim().toLowerCase().replaceAll(' ', '');
  const visible =
    resources &&
    onBot &&
    runtimeFilter !== 'local' &&
    [t('feishuBotName'), t('feishuBotSearch')].some((name) =>
      name.toLowerCase().replaceAll(' ', '').includes(query),
    );
  const legacy = catalog.filter(
    (kit) =>
      isFeishu(kit) &&
      kit.installation_ids.some(
        (id) =>
          !installationsAvailable ||
          installations.some((item) => item.id === id && item.desired_state !== 'removed'),
      ),
  );
  const added =
    legacy.length > 0 ||
    (botState && ['connected', 'disabled', 'offline', 'starting'].includes(botState));
  const icon = catalog.find(isFeishu)?.icon_url;
  const openBot = () => onBot?.(icon, legacy);
  const botCard = visible ? (
    <ConnectorCard
      name={t('feishuBotName')}
      iconURL={icon}
      open={openBot}
      actionLabel={t('manageApps')}
      iconOnly
      onAction={openBot}
    >
      <small>{added && botState ? feishuBotStatus(botState) : t('feishuBot')}</small>
    </ConnectorCard>
  ) : null;
  const installedKits: HomeConnectorCatalogItem[] = [];
  const usedKits: HomeConnectorCatalogItem[] = [];
  const availableKits: HomeConnectorCatalogItem[] = [];
  const unavailableKits: HomeConnectorCatalogItem[] = [];
  const installed = new Set(
    installations.filter((item) => item.desired_state !== 'removed').map((item) => item.id),
  );
  for (const kit of catalog) {
    if (resources && onBot && (isFeishu(kit) || kit.account_providers?.includes('feishu_app_bot')))
      continue;
    if (runtimeFilter === 'local' && !localSourceId(kit)) continue;
    if (runtimeFilter === 'cloud' && !hasRemoteRuntime(kit)) continue;
    if (
      kit.installation_ids.some((id) => !installationsAvailable || installed.has(id)) ||
      localKitFor(kit, actions.localKits)
    )
      installedKits.push(kit);
    else if (!catalogEnabled || kit.availability !== 'listed') unavailableKits.push(kit);
    else if (isLocalKit(kit) && kit.local_install?.used_before) usedKits.push(kit);
    else availableKits.push(kit);
  }
  const empty =
    !botCard &&
    !installedKits.length &&
    !usedKits.length &&
    !availableKits.length &&
    !unavailableKits.length;

  return (
    <>
      <ConnectorGroup
        {...actions}
        title={t('addedLength', { length: installedKits.length + (added && botCard ? 1 : 0) })}
        extra={added && botCard}
        kits={installedKits}
        connected
      />
      <ConnectorGroup
        {...actions}
        title={t('previouslyUsedLength', { length: usedKits.length })}
        kits={usedKits}
      />
      <ConnectorGroup
        {...actions}
        title={t('recommended')}
        kits={availableKits}
        extra={!added && botCard}
        recommended
      />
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
  extra,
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
  onConnect,
  onInstallLocal,
  disabled = false,
}: CardActions & {
  title: string;
  extra?: ReactNode;
  recommended?: boolean;
  kits: HomeConnectorCatalogItem[];
  connected?: boolean;
  disabled?: boolean;
}) {
  if (!kits.length && !extra) return null;
  return (
    <section className={`connector-group${recommended ? ' connector-recommended' : ''}`}>
      <h3>{title}</h3>
      <div className="connector-grid">
        {extra}
        {kits.map((kit) => {
          const isConnecting = pendingConnection === kit.release_id;
          const local = localKitFor(kit, localKits);
          const localOnly = isLocalKit(kit) && !(localUnavailable && hasRemoteRuntime(kit));
          const blocked = localOnly && !local && !onInstallLocal;
          const preparing =
            preparingSourceId !== undefined && preparingSourceId === localSourceId(kit);
          const action =
            localOnly && !local
              ? {
                  label: localUnavailable || commonText('install'),
                  onClick: onInstallLocal,
                  icon: false,
                }
              : connected || local
                ? { label: t('manageApps'), onClick: onOpen, icon: true }
                : { label: t('connect'), onClick: onConnect, icon: false };
          const actionLabel = isConnecting
            ? t('connectingApp')
            : preparing
              ? t('preparing')
              : disabled
                ? t('unavailable')
                : action.label;
          const open = disabled || blocked ? undefined : () => onOpen(kit);
          return (
            <ConnectorCard
              key={kit.release_id}
              name={kit.name}
              iconURL={kit.icon_url}
              open={open}
              actionLabel={actionLabel}
              iconOnly={action.icon || isConnecting}
              busy={isConnecting || preparing}
              onAction={() => action.onClick?.(kit)}
              disabled={
                disabled ||
                blocked ||
                isConnecting ||
                preparing ||
                (prepareBusy && localOnly && !local) ||
                (localOnly && !localKitsReady)
              }
            >
              {' '}
              {!connected && (kit.description || disabled) && (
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
              {!localUnavailable && !local && kit.local_install?.used_before && (
                <small className="connector-local-status">
                  {t('previouslyUsedNotInstalledHere')}
                </small>
              )}
            </ConnectorCard>
          );
        })}
      </div>
    </section>
  );
}

function ConnectorCard({
  name,
  iconURL,
  open,
  children,
  actionLabel,
  onAction,
  iconOnly,
  busy = false,
  disabled,
}: {
  name: string;
  iconURL: HomeConnectorCatalogItem['icon_url'];
  open?: () => void;
  children: ReactNode;
  actionLabel: string;
  onAction: () => void;
  iconOnly?: boolean;
  busy?: boolean;
  disabled?: boolean;
}) {
  return (
    <article
      className={`connector-card${open ? ' is-clickable' : ''}`}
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
      aria-label={open ? t('viewDetailsForName', { name }) : undefined}
      tabIndex={open ? 0 : undefined}
    >
      <ConnectorIcon name={name} iconURL={iconURL} />
      <div className="connector-card-copy">
        <strong>{name}</strong>
        {children}
      </div>
      <button
        className="connector-card-action"
        data-icon-only={iconOnly || undefined}
        type="button"
        aria-label={actionLabel}
        title={actionLabel}
        disabled={disabled}
        aria-busy={busy}
        onClick={(event) => {
          event.stopPropagation();
          onAction();
        }}
      >
        {busy ? (
          <span className="connector-loading-spinner" aria-hidden="true" />
        ) : iconOnly ? (
          <Icon className="connector-line-icon" name="chevron-right-20" aria-hidden="true" />
        ) : (
          <span>{actionLabel}</span>
        )}
      </button>
    </article>
  );
}
