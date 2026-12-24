import { useEffect, useState, useRef } from 'react';
import type {
  HomeAppDetail,
  HomeConnectorCatalogItem,
  HomeConnectorTool,
  HomeConnectorToolChange,
  HomeConnectorBeingAccess,
  HomeConnectorInstallation,
} from '../desktop/shared/home/api';
import { t as common } from '../desktop/renderer/shared/locales/common';
import { t as home } from '../desktop/renderer/locales/home';
import { Dialog } from '../desktop/renderer/shared/components/dialog';
import { ConnectorIcon } from '../desktop/renderer/shared/components/connector-icon';
import { Icon } from '../desktop/renderer/shared/icons/icon';
import {
  connectorAccountStatus,
  ConnectorResources,
} from '../desktop/renderer/connectors/components/connector-detail';
import { accountInstallation, toolKey } from '../desktop/renderer/connectors/models/catalog';
import { disconnectApp } from './app-disconnect';
import { appRequest, appIdentity } from './home';
import type { WebConnection } from './connection';
import { t } from './locales';

type Scope = { connection: WebConnection; account: string; profile: string };
type Detail = Extract<HomeAppDetail, { kind: 'cloud_connector' }>;
const root = (id: string) => '/v1/me/kit-installations/' + encodeURIComponent(id);
const idleTools = new Set<string>();

export function AppBack({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button
      className="web-app-back"
      type="button"
      aria-label={t('backToApps')}
      title={t('backToApps')}
      onClick={onClick}
      disabled={disabled}
    >
      <Icon name="back" width="16" height="16" aria-hidden="true" />
    </button>
  );
}

export function AppTools({
  kit,
  scope,
  back,
  botRestricted,
}: {
  botRestricted?: boolean;
  kit: HomeConnectorCatalogItem;
  scope: Scope;
  back(changed: boolean): void;
}) {
  const [page, setPage] = useState<{
    detail: Detail;
    installs: HomeConnectorInstallation[];
    accountId?: string;
  }>();
  const [preferred, setPreferred] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState<'one' | 'all' | 'disconnect'>();
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState('');
  const changed = useRef(false);
  const requests = useRef(new Map<string, { revision: number; id: string }>());
  const busy = !!saving;
  const [accessEnabled, setAccessEnabled] = useState<boolean>();
  const [loading, setLoading] = useState(true);
  const [tools, setTools] = useState<HomeConnectorTool[]>();
  const [confirmation, setConfirmation] = useState<HomeConnectorTool | HomeConnectorTool[]>();
  const active = useRef<AbortController | null>(null);
  const { connection, profile } = scope;
  const detail = page?.detail.connector;
  const app = page?.detail.app ?? kit;
  const selected = page?.accountId;
  const account = detail?.accounts.find((item) => item.id === selected);
  const installation = accountInstallation(account, page?.installs ?? []);
  const refresh = () => {
    setLoading(true);
    setConfirmation(undefined);
    setDisconnecting(false);
    setDisconnectError('');
    setRevision((value) => value + 1);
  };

  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    let timer: number;
    setError('');
    async function load() {
      const result = await appRequest<HomeAppDetail>(
        connection,
        '/v1/me/app-catalog/' + encodeURIComponent(kit.release_id),
        signal,
      );
      if (result.kind !== 'cloud_connector' || result.app.release_id !== kit.release_id)
        throw Error();
      const installs = await Promise.all(
        result.app.installation_ids.map(async (id) => {
          const install = await appRequest<HomeConnectorInstallation>(connection, root(id), signal);
          if (install.id !== id || install.root_release_id !== kit.release_id) throw Error();
          return install;
        }),
      );
      if (signal.aborted) return;

      const accounts = result.connector.accounts;
      const current =
        accounts.find((item) => item.id === preferred) ??
        accounts.find((item) => item.usable && accountInstallation(item, installs)) ??
        accounts[0];
      setPage({ detail: result, installs, accountId: current?.id });
      setAccessEnabled(undefined);
      setTools(undefined);
      const install = accountInstallation(current, installs);
      if (
        !current?.usable ||
        current.grant_revoked ||
        current.status === 'reauth_required' ||
        !install ||
        !['ready', 'degraded'].includes(install.status) ||
        install.desired_state !== 'enabled'
      ) {
        setError(t('reviewInHome'));
        setLoading(false);
        return;
      }
      const path = root(install.id);
      const access = await appRequest<HomeConnectorBeingAccess>(
        connection,
        path + '/being-access',
        signal,
      );
      if (signal.aborted) return;
      if (access.being_profile_id !== profile) throw Error();
      setAccessEnabled(access.enabled);
      if (!access.enabled) {
        setError(t('reviewInHome'));
        setLoading(false);
        return;
      }
      async function read(attempt: number) {
        const rows = await appRequest<HomeConnectorTool[]>(
          connection,
          path + '/connector-tools',
          signal,
        );
        if (signal.aborted) return;
        const visible = rows.filter((tool) => tool.connection_id === current?.id);
        if (!visible.length && attempt < 3) {
          timer = window.setTimeout(() => void read(attempt + 1).catch(fail), 3000);
          return;
        }
        setTools(visible);
        if (!visible.length) setError(home('couldntLoadToolsAfterThreeRetries'));
        setLoading(false);
      }
      await read(0);
    }
    function fail() {
      if (signal.aborted) return;
      setTools(undefined);
      setError(home('couldntLoadToolSettings'));
      setLoading(false);
    }
    void load().catch(fail);
    return () => {
      clearTimeout(timer);
      active.current = null;
      controller.abort();
    };
  }, [kit.release_id, profile, connection, revision, preferred]);

  const candidates = tools?.filter((tool) => !tool.enabled && tool.account_authorized) ?? [];
  async function disconnect() {
    const signal = active.current?.signal;
    if (!signal || busy || loading || !page || !disconnecting) return;
    setDisconnecting(false);
    changed.current = true;
    setSaving('disconnect');
    setDisconnectError('');
    try {
      await disconnectApp(scope, page.detail, requests.current, signal);
      if (!signal.aborted) back(true);
    } catch {
      if (signal.aborted) return;
      setSaving(undefined);
      setPage(undefined);
      setTools(undefined);
      refresh();
      setDisconnectError(home('partialDisconnect'));
    }
  }

  async function toggle(target: HomeConnectorTool | HomeConnectorTool[]) {
    const signal = active.current?.signal;
    if (!signal || busy || loading || !installation || !account) return;
    const batch = Array.isArray(target);
    const rows = batch ? target : [target];
    if (
      !rows.length ||
      rows.some((row) => row.connection_id !== account.id || !tools?.includes(row))
    )
      return;
    setConfirmation(undefined);
    setSaving(batch ? 'all' : 'one');
    setError('');
    try {
      const me = await appIdentity(connection, signal);
      if (me.user.id !== scope.account || me.being?.id !== profile) throw Error();
      const changes = rows.map((tool): HomeConnectorToolChange => ({
        component_id: tool.component_id,
        connection_id: tool.connection_id,
        export: tool.export,
        contract_digest: tool.contract_digest,
        expected_revision: tool.revision,
        ...(!batch && { being_profile_id: profile }),
        request_id: crypto.randomUUID(),
        enabled: !tool.enabled,
        confirm_write: !tool.enabled && !tool.read_only,
      }));
      const path = root(installation.id) + '/connector-tools';
      const updated = batch
        ? await appRequest<HomeConnectorTool[]>(connection, path + '/enable-all', signal, 'POST', {
            tools: changes,
          })
        : [await appRequest<HomeConnectorTool>(connection, path, signal, 'PUT', changes[0])];
      if (signal.aborted) return;
      const updates = new Map(updated.map((row) => [toolKey(row), row]));
      if (rows.some((row) => updates.get(toolKey(row))?.enabled !== !row.enabled)) throw Error();
      const requested = new Set(rows);
      setTools((current) =>
        current?.map((row) => (requested.has(row) ? updates.get(toolKey(row))! : row)),
      );
    } catch {
      if (!signal.aborted) setError(home('couldntLoadToolSettings'));
    } finally {
      if (!signal.aborted) setSaving(undefined);
    }
  }

  return (
    <>
      <div className="connector-detail">
        <div className="connector-detail-heading">
          <AppBack onClick={() => back(changed.current)} disabled={busy} />
          <ConnectorIcon name={app.name} iconURL={kit.icon_url} />
          <div className="connector-detail-name">
            <h3>{detail?.name || app.name}</h3>
            <div className="connector-runtime-tabs" aria-label={home('runtime')}>
              <span className="connector-runtime-tab">{home('cloud')}</span>
            </div>
          </div>
          <div className="connector-detail-actions">
            <button
              className="connector-refresh"
              aria-label={home('refreshConnectionStatus')}
              disabled={busy || loading}
              onClick={refresh}
            >
              <Icon className="connector-line-icon" name="refresh-20" aria-hidden="true" />
            </button>
            {!!detail?.accounts.length && (
              <button
                type="button"
                className="danger"
                disabled={busy || loading}
                onClick={() => setDisconnecting(true)}
              >
                {home('disconnect')}
              </button>
            )}
          </div>
        </div>
        {botRestricted && (
          <p className="field-help" role="status">
            {home('fsPersonalOnly')}
          </p>
        )}
        {app.description && <p className="connector-detail-description">{app.description}</p>}
        {page && !!detail?.accounts.length && (
          <section className="connector-account">
            <h4>{home('account')}</h4>
            <div className="connector-accounts">
              {detail.accounts.map((item) => {
                const installed = accountInstallation(item, page.installs);
                const { active: connected, label } = connectorAccountStatus(
                  item,
                  installed,
                  item.id === selected && accessEnabled === false,
                );
                return (
                  <div key={item.id} className="connector-account-entry">
                    <button
                      type="button"
                      className="connector-account-row"
                      aria-pressed={selected === item.id}
                      disabled={busy || loading}
                      onClick={() => {
                        if (selected === item.id) return;
                        setTools(undefined);
                        setPreferred(item.id);
                        refresh();
                      }}
                    >
                      <span className="connector-account-name">
                        {item.display_name || 'default'}
                      </span>
                      <strong
                        className={connected && !item.grant_revoked ? undefined : 'is-disconnected'}
                      >
                        {item.grant_revoked ? home('reconnectNeeded') : label}
                      </strong>
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        )}
        {disconnectError && (
          <p className="form-error" role="alert">
            {disconnectError}
          </p>
        )}
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        {!detail && loading && <p role="status">{t('connecting')}</p>}
        {detail && (
          <ConnectorResources
            key={selected}
            kit={app}
            detail={detail}
            account={account}
            installation={installation}
            busy={busy || loading}
            tools={tools}
            toolsLoading={loading}
            toolsError=""
            enablingAll={saving === 'all'}
            toolBusy={idleTools}
            onLoadTools={refresh}
            onEnableAll={
              candidates.length
                ? () =>
                    candidates.some((tool) => !tool.read_only)
                      ? setConfirmation(candidates)
                      : void toggle(candidates)
                : undefined
            }
            onToggleTool={(_, tool) =>
              !tool.enabled && !tool.read_only ? setConfirmation(tool) : void toggle(tool)
            }
          />
        )}
      </div>
      {disconnecting && detail && (
        <Dialog
          open
          aria-labelledby="web-disconnect-title"
          aria-describedby="web-disconnect-description"
          onClose={() => setDisconnecting(false)}
        >
          <div className="dialog-heading">
            <h2 id="web-disconnect-title">{home('confirmDisconnection')}</h2>
          </div>
          <div className="dialog-body" id="web-disconnect-description">
            <strong>{detail.name || app.name}</strong>
            <p>{home('disconnectAccounts', { length: detail.accounts.length })}</p>
          </div>
          <div className="dialog-footer">
            <button autoFocus onClick={() => setDisconnecting(false)}>
              {common('cancel')}
            </button>
            <button className="primary" onClick={() => void disconnect()}>
              {home('confirmDisconnect')}
            </button>
          </div>
        </Dialog>
      )}
      {confirmation && (
        <Dialog open aria-labelledby="web-write-title" onClose={() => setConfirmation(undefined)}>
          <div className="dialog-heading">
            <h2 id="web-write-title">{home('enableWriteTools')}</h2>
          </div>
          <div className="dialog-body">
            {Array.isArray(confirmation)
              ? home('enableToolsConfirm', {
                  length: confirmation.length,
                  writes: confirmation.filter((tool) => !tool.read_only).length,
                })
              : confirmation.export + ' · ' + home('canModifyThirdPartyData')}
          </div>
          <div className="dialog-footer">
            <button onClick={() => setConfirmation(undefined)}>{common('cancel')}</button>
            <button className="primary" onClick={() => void toggle(confirmation)}>
              {home('confirmEnableTools')}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
