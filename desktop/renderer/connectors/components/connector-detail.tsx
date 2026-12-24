import { AppPermissionHeader } from '../../shared/components/app-permission';
import { AccountAccess } from './account-access';
import { useLocale } from '../../shared/hooks/use-locale';
import { localized, listSeparator } from '../../../shared/i18n';
import { t } from '../../locales/home';
import { t as commonText } from '../../shared/locales/common';
import { EmptyResults } from '../../shared/components/empty-results';
import { AppTools, AppToolRow } from '../../shared/components/app-tools';
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import type {
  HomeConnectorAccount,
  HomeConnectorBeingAccess,
  HomeConnectorCatalogItem,
  HomeConnectorDetail,
  HomeConnectorEnableState,
  HomeConnectorInstallation,
  HomeConnectorPreview,
  HomeConnectorTool,
  HomeLocalKitDetail,
} from '../../../shared/home/api';
import type { KitTool, LocalKit } from '../../../shared/host/tools';
import { Icon } from '../../shared/icons/icon';
import { ConnectorIcon } from '../../shared/components/connector-icon';
import {
  accountInstallation,
  isLocalKit,
  isWeixinPreview,
  localSourceId,
  pendingStatuses,
  toolKey,
  type ToggleTool,
} from '../models/catalog';

const statusLabels = localized(
  () =>
    ({
      awaiting_account: t('waitingForAccountAuthorization'),
      preparing: t('preparingTools'),
      ready: t('toolsReady'),
      needs_auth: t('reconnectRequired'),
      paused: t('toolsPaused'),
      failed: t('connectionOrToolSetupFailed'),
      unknown: t('resultPending'),
      expired: t('connectionExpired'),
      cancelled: t('connectionCanceled'),
      degraded: t('someToolsHaveErrors'),
      waiting_device: t('waitingForTheDeviceToConnect'),
      unsupported_auth_channel: t('unsupportedAuthentication'),
      blocked: t('toolExecutionBlocked'),
      disabled: t('toolsPaused'),
      removed: t('appRemoved'),
    }) satisfies Record<
      HomeConnectorInstallation['status'] | HomeConnectorEnableState['status'],
      string
    >,
);
const statusLabel = (
  status: HomeConnectorInstallation['status'] | HomeConnectorEnableState['status'],
) => statusLabels()[status] || t('statusUnconfirmed');
const runtimeTabLabel = (runtime: string) => (runtime === 'local' ? t('local') : t('cloud'));

export function connectorAccountStatus(
  item: HomeConnectorAccount,
  installed: HomeConnectorInstallation | undefined,
  accessDisabled: boolean,
) {
  const active =
    item.status !== 'reauth_required' &&
    item.usable &&
    installed?.desired_state === 'enabled' &&
    ['ready', 'degraded'].includes(installed.status) &&
    !accessDisabled;
  const label = active
    ? commonText('connected')
    : item.status === 'reauth_required'
      ? t('reconnectNeeded')
      : !item.usable
        ? commonText('disconnected')
        : !installed
          ? t('awaitingActivation')
          : installed.desired_state === 'disabled' || accessDisabled
            ? t('awaitingConnection')
            : statusLabel(installed.status);
  return { active, label };
}

const ConnectorToolRow = memo(function ConnectorToolRow({
  installationId,
  tool,
  disabled,
  onToggle,
}: {
  installationId: string;
  tool: HomeConnectorTool;
  disabled: boolean;
  onToggle: ToggleTool;
}) {
  useLocale();

  return (
    <AppToolRow
      name={tool.export}
      title={tool.action || tool.export.replaceAll('_', ' ')}
      checked={tool.enabled}
      disabled={disabled}
      onChange={(enabled) => onToggle(installationId, tool, enabled)}
    >
      <small>
        {tool.read_only ? t('readOnly') : t('canModifyThirdPartyData')} · {tool.description}
      </small>
      {!tool.account_authorized && <small>{t('reauthorizeRequired')}</small>}
      {tool.enabled && tool.account_authorized && !tool.available && (
        <small>{t('enabledButCurrentlyUnavailable')}</small>
      )}
    </AppToolRow>
  );
});

export function LocalKitView({
  kit,
  localKit,
  localDetail,
  localKitsReady,
  localKitsError,
  localInstallAvailable,
  localPreparing,
  onInstallLocal,
  onDeleteLocal,
  busy,
  access,
}: {
  kit: Pick<HomeConnectorCatalogItem, 'name' | 'version' | 'description' | 'icon_url'> &
    Partial<Pick<HomeConnectorCatalogItem, 'release_id' | 'category' | 'unavailable_reason'>>;
  localKit?: LocalKit;
  localDetail?: HomeLocalKitDetail;
  localKitsReady: boolean;
  localKitsError?: string;
  localInstallAvailable?: boolean;
  localPreparing?: boolean;
  onInstallLocal?: () => void;
  onDeleteLocal: (kit: LocalKit) => void;
  busy: boolean;
  access?: ReactNode;
}) {
  const [toolsExpanded, setToolsExpanded] = useState(false);
  const localTools = localKit?.tools ?? localDetail?.tools ?? [];
  return (
    <div className="connector-detail connector-local-detail">
      <div className="connector-detail-heading">
        <ConnectorIcon name={kit.name} iconURL={kit.icon_url} />
        <div className="connector-detail-name">
          <h3>{kit.name}</h3>
          <div className="connector-runtime-tabs" aria-label={t('runtime')}>
            <span className="connector-runtime-tab">{t('local')}</span>
          </div>
        </div>
        <div className="connector-detail-actions">
          {localKit ? (
            <button
              className="danger"
              type="button"
              onClick={() => onDeleteLocal(localKit)}
              disabled={busy}
            >
              {t('uninstallLocalKit')}
            </button>
          ) : (
            <button
              type="button"
              onClick={onInstallLocal}
              disabled={busy || localPreparing || !localKitsReady || !localInstallAvailable}
            >
              {localPreparing ? t('preparing') : commonText('install')}
            </button>
          )}
        </div>
      </div>
      {kit.description && <p className="connector-detail-description">{kit.description}</p>}
      {access}
      {localKit?.problem && (
        <p className="form-error" role="alert">
          {localKit.problem}
        </p>
      )}
      {!localKit && !localInstallAvailable && (
        <p className="field-help" role="status">
          {kit.unavailable_reason ||
            (localDetail?.bundle
              ? t('thisAppCantBeInstalledRight')
              : t('noInstallerAvailableForThisKit'))}
        </p>
      )}
      {!access && (
        <AppTools<Pick<KitTool, 'name' | 'description'>>
          expanded={toolsExpanded}
          onToggle={() => setToolsExpanded((value) => !value)}
          listId={localKit?.directory ?? kit.release_id}
          tools={localTools}
          searchText={(tool) => `${tool.name} ${tool.description ?? ''}`}
          renderTool={(tool) => (
            <div className="connector-tool" role="listitem" key={tool.name}>
              <span>
                <strong>{tool.name}</strong>
                {tool.description && <small>{tool.description}</small>}
              </span>
            </div>
          )}
          empty={
            <p className="field-help">
              {!localKitsReady
                ? localKitsError
                  ? t('localToolsUnavailable')
                  : t('checkingLocalStatus')
                : localKit
                  ? t('thisKitDeclaresNoTools')
                  : t('installThisKitToViewIts')}
            </p>
          }
        >
          {!localKit && Boolean(localDetail?.tools.length) && (
            <p className="field-help">{t('thesePublishedToolsAreAvailableAfter')}</p>
          )}
        </AppTools>
      )}
      <section className="connector-info-section">
        <h4>{t('info')}</h4>
        <dl className="connector-info">
          <div>
            <dt>{t('installationStatus')}</dt>
            <dd>
              {!localKitsReady
                ? localKitsError
                  ? t('localStatusUnavailable')
                  : commonText('loading')
                : localKit
                  ? localKit.problem
                    ? t('localFileError')
                    : t('installedLocally')
                  : t('notInstalled')}
            </dd>
          </div>
          {(localKit?.version || kit.version) && (
            <div>
              <dt>{t('version')}</dt>
              <dd>{localKit?.version || kit.version}</dd>
            </div>
          )}
          {kit.category && (
            <div>
              <dt>{t('category')}</dt>
              <dd>{kit.category === 'other' ? t('other') : kit.category}</dd>
            </div>
          )}
        </dl>
      </section>
    </div>
  );
}

function ConnectorToolList<T>({
  tools,
  searchText,
  renderTool,
  declared,
}: {
  tools: readonly T[];
  searchText: (tool: T) => string;
  renderTool: (tool: T) => ReactNode;
  declared?: boolean;
}) {
  const [query, setQuery] = useState('');
  const list = useRef<HTMLDivElement>(null);
  const keywords = query
    .toLowerCase()
    .split(/[\s._-]+/)
    .filter(Boolean);
  const visibleTools = keywords.length
    ? tools.filter((tool) => {
        const text = searchText(tool).toLowerCase();
        return keywords.every((keyword) => text.includes(keyword));
      })
    : tools;

  return (
    <>
      <label className="connector-search connector-tool-search">
        <Icon className="connector-line-icon" name="search-20" aria-hidden="true" />
        <input
          type="search"
          aria-label={t('searchTools')}
          placeholder={t('searchByToolNameOrDescription')}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            if (list.current) list.current.scrollTop = 0;
          }}
        />
      </label>
      {visibleTools.length > 0 ? (
        <div className="connector-tool-list" ref={list} role={declared ? 'list' : undefined}>
          {visibleTools.map(renderTool)}
        </div>
      ) : (
        <EmptyResults
          compact
          title={keywords.length ? t('noMatchingTools') : t('noTools')}
          description={
            keywords.length ? t('tryOtherWordsFromTheTool') : t('availableToolsAppearHere')
          }
          action={
            keywords.length
              ? { label: commonText('clearSearch'), onClick: () => setQuery('') }
              : undefined
          }
        />
      )}
    </>
  );
}

interface ConnectorToolProps {
  busy: boolean;
  toolBusy: Set<string>;
  onToggleTool: ToggleTool;
  tools?: HomeConnectorTool[];
  toolsLoading: boolean;
  toolsError: string;
  enablingAll: boolean;
  onEnableAll?: () => void;
  onLoadTools: (id: string, force?: boolean) => void;
}

export function ConnectorDetailView({
  kit,
  detail,
  autoChannel,
  access,
  localKit,
  localDetail,
  localKitsReady,
  localKitsError,
  localInstallAvailable,
  localPreparing,
  onInstallLocal,
  onDeleteLocal,
  installations,
  accountId,
  onAccount,
  preview,
  flow,
  method,
  values,
  adopt,
  busy,
  toolBusy,
  onToggleTool,
  onConnect,
  onValue,
  onAdopt,
  onConfirm,
  onAdvance,
  onCancel,
  onOpenAuthorization,
  beingAccess,
  beingName,
  independent,
  onToggleAccess,
  onRestoreConnection,
  tools,
  toolsLoading,
  toolsError,
  enablingAll,
  onEnableAll,
  onLoadTools,
  removalPending,
  onRemove,
  onDisconnect,
}: ConnectorToolProps & {
  kit: HomeConnectorCatalogItem;
  detail: HomeConnectorDetail;
  autoChannel?: ReactNode;
  access?: ReactNode;
  localKit?: LocalKit;
  localDetail?: HomeLocalKitDetail;
  localKitsReady: boolean;
  localKitsError: string;
  localInstallAvailable: boolean;
  localPreparing: boolean;
  onInstallLocal: () => void;
  onDeleteLocal: (kit: LocalKit) => void;
  installations: HomeConnectorInstallation[];
  accountId?: string;
  onAccount: (account: HomeConnectorAccount) => void;
  preview?: HomeConnectorPreview;
  flow?: HomeConnectorEnableState;
  method?: string;
  values: Record<string, string>;
  adopt: boolean;
  onConnect: (account?: HomeConnectorAccount, method?: string) => void;
  onValue: (name: string, value: string) => void;
  onAdopt: (value: boolean) => void;
  onConfirm: () => void;
  onAdvance: () => void;
  onCancel: () => void;
  onOpenAuthorization: () => void;
  beingAccess?: HomeConnectorBeingAccess;
  beingName: string;
  independent: boolean;
  onToggleAccess: () => void;
  onRestoreConnection: (id: string) => void;
  removalPending: boolean;
  onRemove: (account: HomeConnectorAccount) => void;
  onDisconnect: () => void;
}) {
  const account = detail.accounts.find((item) => item.id === accountId);
  const installation = accountInstallation(account, installations);
  const hasOAuth2 = detail.methods.some((item) => item.method === 'oauth2');
  const fields =
    detail.pairing === 'weixin_qr'
      ? []
      : detail.methods.find((item) => item.method === method)?.fields || [];
  const fallbackMethods = ['api_key', 'custom_credential'].flatMap((method) =>
    detail.methods.filter((item) => item.method === method),
  );
  const credentialPreview = preview && !isWeixinPreview(preview) ? preview : undefined;
  const showFallback = detail.pairing !== 'weixin_qr' && !hasOAuth2 && (!account || method === '');
  const flowError = flow && ['failed', 'needs_auth', 'expired'].includes(flow.status);
  if (isLocalKit(kit))
    return (
      <LocalKitView
        kit={kit}
        localKit={localKit}
        localDetail={localDetail}
        localKitsReady={localKitsReady}
        localKitsError={localKitsError}
        localInstallAvailable={localInstallAvailable}
        localPreparing={localPreparing}
        onInstallLocal={onInstallLocal}
        onDeleteLocal={onDeleteLocal}
        busy={busy}
        access={access}
      />
    );
  return (
    <div className="connector-detail">
      <div className="connector-detail-heading">
        <ConnectorIcon name={detail.name} iconURL={detail.icon_url} />
        <div className="connector-detail-name">
          <h3>{detail.name}</h3>
          {!!kit.runtimes?.length && (
            <div className="connector-runtime-tabs" aria-label={t('runtime')}>
              {[...new Set(kit.runtimes.map(runtimeTabLabel))].map((label) => (
                <span className="connector-runtime-tab" key={label}>
                  {label}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="connector-detail-actions">
          {!isLocalKit(kit) && (
            <button
              className="connector-refresh"
              type="button"
              aria-label={t('refreshConnectionStatus')}
              onClick={onAdvance}
              disabled={busy}
            >
              <Icon className="connector-line-icon" name="refresh-20" aria-hidden="true" />
            </button>
          )}
          {localSourceId(kit) && (
            <>
              {localKit ? (
                <button
                  className="danger"
                  type="button"
                  onClick={() => onDeleteLocal(localKit)}
                  disabled={busy}
                >
                  {t('uninstallLocalKit')}
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onInstallLocal}
                  disabled={busy || localPreparing || !localKitsReady || !localInstallAvailable}
                >
                  {localPreparing ? t('preparing') : commonText('install')}
                </button>
              )}
            </>
          )}
          {(detail.accounts.length > 0 || removalPending) && (
            <button className="danger" type="button" onClick={onDisconnect} disabled={busy}>
              {t('disconnect')}
            </button>
          )}
          {!detail.accounts.length &&
            !removalPending &&
            !credentialPreview &&
            (!flow || !pendingStatuses.includes(flow.status)) &&
            detail.methods.length > 0 && (
              <button type="button" onClick={() => onConnect()} disabled={busy}>
                {t('connect')}
              </button>
            )}
        </div>
      </div>
      {kit.description && <p className="connector-detail-description">{kit.description}</p>}
      {detail.reason && (
        <p className="field-help" role="status">
          {detail.reason === 'kit_connector_full_plan_required'
            ? t('fullInstallationRequired')
            : detail.reason === 'kit_connector_management_disabled'
              ? t('quickConnectDisabled')
              : t('noAuthMethod')}
        </p>
      )}
      {detail.accounts.length > 0 && (
        <section className="connector-account">
          <h4>{t('account')}</h4>
          <div className="connector-accounts">
            {detail.accounts.map((item) => {
              const installed = accountInstallation(item, installations);
              const active =
                item.status !== 'reauth_required' &&
                item.usable &&
                installed?.desired_state === 'enabled' &&
                ['ready', 'degraded'].includes(installed.status);
              const label = active
                ? commonText('connected')
                : item.status === 'reauth_required'
                  ? t('reconnectNeeded')
                  : !item.usable
                    ? commonText('disconnected')
                    : !installed
                      ? t('awaitingActivation')
                      : installed.desired_state === 'disabled'
                        ? t('awaitingConnection')
                        : statusLabel(installed.status);
              return (
                <div className="connector-account-entry" key={item.id}>
                  <button
                    type="button"
                    className="connector-account-row"
                    aria-label={`${item.display_name || 'default'} ${label}`}
                    aria-pressed={item.id === accountId}
                    disabled={busy}
                    onClick={() => onAccount(item)}
                  >
                    <span className="connector-account-name">
                      <span>{item.display_name || 'default'}</span>
                    </span>
                    <strong className={active ? undefined : 'is-disconnected'}>{label}</strong>
                  </button>
                  {(((!item.usable || item.status === 'reauth_required') &&
                    detail.methods.length > 0) ||
                    (item.usable && !installed)) && (
                    <button
                      type="button"
                      className="connector-account-connect"
                      onClick={() => onConnect(item)}
                      disabled={busy}
                    >
                      {item.usable && item.status !== 'reauth_required'
                        ? t('connectAccount')
                        : t('reconnect')}
                    </button>
                  )}
                  {item.usable && installed && installed.desired_state === 'disabled' && (
                    <button
                      type="button"
                      className="connector-account-connect"
                      onClick={() => onRestoreConnection(installed.id)}
                      disabled={busy || toolsLoading}
                    >
                      {t('connectAccount')}
                    </button>
                  )}
                  {detail.pairing === 'weixin_qr' &&
                    item.usable &&
                    item.status !== 'reauth_required' &&
                    installed?.desired_state === 'enabled' && (
                      <button
                        type="button"
                        className="connector-account-connect"
                        onClick={() => onConnect(item)}
                        disabled={busy}
                      >
                        {t('reconnect')}
                      </button>
                    )}
                  <button
                    type="button"
                    className="connector-account-connect"
                    aria-label={t('removeValue', { value: item.display_name || 'default' })}
                    onClick={() => onRemove(item)}
                    disabled={busy}
                  >
                    {t('remove')}
                  </button>
                </div>
              );
            })}
            {detail.methods.length > 0 && (
              <button
                type="button"
                className="connector-account-add"
                onClick={() => onConnect()}
                disabled={busy}
              >
                <Icon className="connector-line-icon" name="plus" aria-hidden="true" />
                <span>{t('addAnotherAccount')}</span>
              </button>
            )}
          </div>
        </section>
      )}
      {account && installation && (
        <section>
          <AppPermissionHeader
            disabled={busy || toolsLoading || enablingAll}
            onRefresh={() => onLoadTools(installation.id, true)}
          />
          {beingAccess && (
            <AccountAccess
              key={JSON.stringify([installation.id, account.id, beingAccess.being_profile_id])}
              account={account}
              installation={installation}
              access={beingAccess}
              being={beingName}
              independent={independent}
              busy={busy || toolsLoading || enablingAll || toolBusy.size > 0}
              tools={tools}
              onChange={onToggleAccess}
              onToggle={onToggleTool}
            />
          )}
        </section>
      )}
      {autoChannel}
      {showFallback && !preview && (!flow || !pendingStatuses.includes(flow.status)) && (
        <div className="connector-connect-panel">
          {fallbackMethods.map((item) => (
            <button
              className="connector-option"
              key={item.method}
              type="button"
              onClick={() => onConnect(undefined, item.method)}
              disabled={busy}
            >
              {item.method === 'api_key' ? 'API Key' : t('customCredentials')}
            </button>
          ))}
        </div>
      )}
      {credentialPreview && (
        <div className="connector-preview">
          <p>{t('toolsAfterConnect')}</p>
          {credentialPreview.requires_adoption && <p>{t('takingOverDisablesTheOldTool')}</p>}
          <details open>
            <summary>{t('permissionsAndToolAccess')}</summary>
            <p>
              {t('readOnlyToolsEnabledInitially')}
              {credentialPreview.read_actions.join(listSeparator) || t('none')}
            </p>
            <p>
              {t('writeToolsRequiringExplicitApproval')}
              {credentialPreview.write_actions.join(listSeparator) || t('none')}
            </p>
            <p>
              {t('thirdPartyPermissions')}
              {credentialPreview.scopes.join(listSeparator) || t('noAdditionalPermissions')}
            </p>
            {credentialPreview.permission_notes.map((note) => (
              <pre key={note}>{note}</pre>
            ))}
          </details>
          {fields.map((field) => (
            <label className="connector-field" key={field.name}>
              <span>
                {field.label || field.name}
                {field.required ? ' *' : ''}
              </span>
              <input
                type={field.secret ? 'password' : field.type === 'number' ? 'number' : 'text'}
                required={field.required}
                disabled={busy}
                placeholder={field.placeholder || undefined}
                autoComplete="off"
                value={values[field.name] || ''}
                onChange={(event) => onValue(field.name, event.target.value)}
              />
              <small>{field.description}</small>
            </label>
          ))}
          {credentialPreview.requires_adoption && (
            <label className="connector-adopt">
              <input
                type="checkbox"
                disabled={busy}
                checked={adopt}
                onChange={(event) => onAdopt(event.target.checked)}
              />
              {t('takeOverAndEnable')}
            </label>
          )}
          <div className="connector-action-row">
            <button
              className="primary"
              type="button"
              disabled={
                busy ||
                (credentialPreview.requires_adoption && !adopt) ||
                fields.some((field) => field.required && !values[field.name]?.trim())
              }
              onClick={onConfirm}
            >
              {t('connectAndEnable')}
            </button>
            <button type="button" disabled={busy} onClick={onCancel}>
              {t('cancelAuthorization')}
            </button>
          </div>
        </div>
      )}
      {!preview &&
        flow &&
        (!account ||
          flow.connection_id === account.id ||
          !detail.accounts.some((item) => item.id === flow.connection_id)) && (
          <div className="connector-flow">
            <p
              className={flowError ? 'form-error' : undefined}
              role={flowError ? 'alert' : 'status'}
            >
              {statusLabel(flow.status)}
            </p>
            {pendingStatuses.includes(flow.status) && (
              <div className="connector-action-row">
                <button type="button" onClick={onAdvance} disabled={busy}>
                  {t('refreshStatus')}
                </button>
                {flow.status === 'awaiting_account' && flow.authorization_url && (
                  <button type="button" onClick={onOpenAuthorization} disabled={busy}>
                    {t('continueAuthorization')}
                  </button>
                )}
                {!flow.installation_id && (
                  <button type="button" onClick={onCancel} disabled={busy}>
                    {t('cancelAuthorization')}
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      <ConnectorResources
        kit={kit}
        detail={detail}
        account={account}
        installation={installation}
        busy={busy}
        toolBusy={toolBusy}
        onToggleTool={onToggleTool}
        tools={tools}
        toolsLoading={toolsLoading}
        toolsError={toolsError}
        enablingAll={enablingAll}
        onEnableAll={onEnableAll}
        onLoadTools={onLoadTools}
      />
    </div>
  );
}

export function ConnectorResources({
  kit,
  detail,
  account,
  installation,
  busy,
  toolBusy,
  onToggleTool,
  tools,
  toolsLoading,
  toolsError,
  enablingAll,
  onEnableAll,
  onLoadTools,
}: ConnectorToolProps & {
  kit: HomeConnectorCatalogItem;
  detail: HomeConnectorDetail;
  account?: HomeConnectorAccount;
  installation?: HomeConnectorInstallation;
}) {
  const [toolsExpanded, setToolsExpanded] = useState(false);
  const [skillsExpanded, setSkillsExpanded] = useState(false);
  const installationId = installation?.id;
  const skills = detail.skills || [];
  const visibleSkills = skillsExpanded ? skills : skills.slice(0, 5);
  useEffect(() => {
    setSkillsExpanded(false);
  }, [kit.release_id, account?.id, installationId]);
  return (
    <>
      {installationId && (
        <section className="connector-tools-section" aria-label={commonText('tools')}>
          <div className="connector-section-heading">
            <h4>{commonText('tools')}</h4>
            <div className="connector-action-row">
              {(onEnableAll || enablingAll) && (
                <button
                  type="button"
                  disabled={busy || toolsLoading || enablingAll || toolBusy.size > 0}
                  onClick={onEnableAll}
                >
                  {enablingAll ? t('enabling') : t('enableAll')}
                </button>
              )}
              <button
                type="button"
                className="connector-refresh"
                aria-label={t('refreshTools')}
                onClick={() => onLoadTools(installationId, true)}
                disabled={busy || toolsLoading || enablingAll}
              >
                <Icon className="connector-line-icon" name="refresh-20" aria-hidden="true" />
              </button>
            </div>
          </div>
          {!account?.usable && <p className="field-help">{t('accountExpired')}</p>}
          {installation && installation.desired_state !== 'enabled' && (
            <p className="field-help" role="status">
              {t('reconnectDisabledAccount')}
            </p>
          )}
          <div className="connector-tools">
            <button
              className="connector-tools-toggle"
              type="button"
              aria-expanded={toolsExpanded}
              onClick={() => setToolsExpanded((value) => !value)}
            >
              <span className={!tools && !toolsLoading ? 'form-error' : undefined}>
                {tools
                  ? t('enabledCount', {
                      length: tools.filter((tool) => tool.enabled).length,
                      length2: tools.length,
                    })
                  : toolsLoading
                    ? t('loadingTools')
                    : t('loadFailed')}
              </span>
              <Icon
                className="connector-line-icon"
                name="chevron-down"
                aria-hidden="true"
                style={{ transform: toolsExpanded ? 'rotate(180deg)' : undefined }}
              />
            </button>
            {toolsError && (
              <p className="form-error" role="alert">
                {toolsError}
              </p>
            )}
            {toolsExpanded && tools?.some((tool) => tool.enabled && !tool.available) && (
              <p className="field-help">{t('someEnabledToolsAreUnavailableCheck')}</p>
            )}
            {toolsExpanded && tools && tools.length > 0 && (
              <ConnectorToolList
                key={installationId}
                tools={tools}
                searchText={(tool) => `${tool.action} ${tool.export} ${tool.description}`}
                renderTool={(tool) => (
                  <ConnectorToolRow
                    key={toolKey(tool)}
                    installationId={installationId}
                    tool={tool}
                    disabled={
                      busy ||
                      enablingAll ||
                      toolBusy.has(toolKey(tool)) ||
                      (!tool.enabled && !tool.account_authorized)
                    }
                    onToggle={onToggleTool}
                  />
                )}
              />
            )}
          </div>
        </section>
      )}
      <section className="connector-info-section">
        <h4 className="connector-apps-heading">
          {t('apps')} <span>1</span>
        </h4>
        <div className="connector-app-summary">
          <span>{kit.name}</span>
          <small>{t('connectors')}</small>
        </div>
      </section>
      {skills.length > 0 && (
        <section className="connector-skills-section" aria-label={t('skills')}>
          <h4>
            {t('skills')} <span>{skills.length}</span>
          </h4>
          <div className="connector-skill-list">
            {visibleSkills.map((skill) => (
              <article className="connector-skill-row" key={skill.export}>
                <div className="connector-skill-copy">
                  <Icon name="skill" width="28" height="28" aria-hidden="true" />
                  <div>
                    <h5>{skill.name}</h5>
                    <p>{skill.description}</p>
                  </div>
                </div>
              </article>
            ))}
            {!skillsExpanded && skills.length > visibleSkills.length && (
              <button
                className="connector-skills-more"
                type="button"
                aria-expanded={false}
                onClick={() => setSkillsExpanded(true)}
              >
                {t('showMore', { count: skills.length - visibleSkills.length })}
              </button>
            )}
            {skillsExpanded && skills.length > 5 && (
              <button
                className="connector-skills-more"
                type="button"
                aria-expanded={true}
                onClick={() => setSkillsExpanded(false)}
              >
                {commonText('collapse')}
              </button>
            )}
          </div>
        </section>
      )}
      <section className="connector-info-section">
        <h4>{t('info')}</h4>
        <dl className="connector-info">
          <div>
            <dt>{t('features')}</dt>
            <dd>{t('label1App')}</dd>
          </div>
          {kit.version && (
            <div>
              <dt>{t('version')}</dt>
              <dd>{kit.version}</dd>
            </div>
          )}
          {kit.category && (
            <div>
              <dt>{t('category')}</dt>
              <dd>{kit.category}</dd>
            </div>
          )}
        </dl>
      </section>
    </>
  );
}
