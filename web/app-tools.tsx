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
import { appRequest, appIdentity, installURL } from './home';
import type { WebConnection } from './connection';
import { t } from './locales';

type Scope = { connection: WebConnection; account: string; profile: string };
type Group = { id: string; connectionId: string; name: string; tools: HomeConnectorTool[] };
export function AppTools({
  kit,
  scope,
  back,
}: {
  kit: HomeConnectorCatalogItem;
  scope: Scope;
  back(): void;
}) {
  const [groups, setGroups] = useState<Group[]>();
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState<{ id: string; tool: HomeConnectorTool }>();
  const active = useRef<AbortController | null>(null);
  const root = (id: string) => '/v1/me/kit-installations/' + encodeURIComponent(id);
  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    let timer: number;
    async function load(attempt: number) {
      const detail = await appRequest<HomeAppDetail>(
        scope.connection,
        '/v1/me/app-catalog/' + encodeURIComponent(kit.release_id),
        signal,
      );
      if (detail.kind !== 'cloud_connector' || detail.app.release_id !== kit.release_id)
        throw Error();
      const results = await Promise.all(
        detail.app.installation_ids.map(async (id) => {
          const [install, access, tools] = await Promise.all([
            appRequest<HomeConnectorInstallation>(scope.connection, root(id), signal),
            appRequest<HomeConnectorBeingAccess>(
              scope.connection,
              root(id) + '/being-access',
              signal,
            ),
            appRequest<HomeConnectorTool[]>(
              scope.connection,
              root(id) + '/connector-tools',
              signal,
            ),
          ]);
          if (
            install.id !== id ||
            install.root_release_id !== kit.release_id ||
            install.status !== 'ready' ||
            install.desired_state !== 'enabled' ||
            access.being_profile_id !== scope.profile ||
            !access.enabled
          )
            return [];
          return detail.connector.accounts
            .filter((a) => a.usable && !a.grant_revoked && a.installation_ids.includes(id))
            .map((a) => ({
              id,
              connectionId: a.id,
              name: a.display_name || kit.name,
              tools: tools.filter((tool) => tool.connection_id === a.id),
            }));
        }),
      );
      if (signal.aborted) return;
      const visible = results.flat();
      if (visible.some((group) => !group.tools.length) && attempt < 3) {
        timer = window.setTimeout(() => void load(attempt + 1).catch(fail), 3000);
        return;
      }
      setGroups(visible);
      if (!visible.length) setError(t('reviewInHome'));
      else if (visible.some((group) => !group.tools.length))
        setError(home('couldntLoadToolsAfterThreeRetries'));
    }
    function fail() {
      if (!signal.aborted) setError(home('couldntLoadToolSettings'));
    }
    void load(0).catch(fail);
    return () => {
      clearTimeout(timer);
      active.current = null;
      controller.abort();
    };
  }, [kit, scope.profile, scope.connection]);

  async function toggle(id: string, tool: HomeConnectorTool) {
    const signal = active.current?.signal;
    if (!signal) return;
    setConfirmation(undefined);
    setBusy(true);
    setError('');
    try {
      const me = await appIdentity(scope.connection, signal);
      if (me.user.id !== scope.account || me.being?.id !== scope.profile) throw Error();
      const input: HomeConnectorToolChange = {
        component_id: tool.component_id,
        connection_id: tool.connection_id,
        export: tool.export,
        contract_digest: tool.contract_digest,
        expected_revision: tool.revision,
        being_profile_id: scope.profile,
        request_id: crypto.randomUUID(),
        enabled: !tool.enabled,
        confirm_write: !tool.enabled && !tool.read_only,
      };
      const next = await appRequest<HomeConnectorTool>(
        scope.connection,
        root(id) + '/connector-tools',
        signal,
        'PUT',
        input,
      );
      if (
        next.component_id !== tool.component_id ||
        next.export !== tool.export ||
        next.connection_id !== tool.connection_id ||
        next.enabled !== input.enabled
      )
        throw Error();
      setGroups((current) =>
        current?.map((group) => ({
          ...group,
          tools: group.tools.map((row) => (row === tool ? next : row)),
        })),
      );
    } catch {
      if (!signal.aborted) setError(home('couldntLoadToolSettings'));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  return (
    <>
      <div className="home-sections">
        <button onClick={back}>‹ {common('back')}</button>
        <strong>{kit.name}</strong>
        <a href={installURL(scope.connection, kit.release_id)} rel="noreferrer" target="_blank">
          {t('manageApp')} ↗
        </a>
      </div>
      {error && <p role="alert">{error}</p>}
      {!groups && !error && <p role="status">{t('connecting')}</p>}
      {!!groups?.length && (
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={home('searchTools')}
          aria-label={home('searchTools')}
        />
      )}
      {groups?.map((group) => (
        <section key={group.id + '/' + group.connectionId}>
          <h3>
            {group.name} · {common('tools')} {group.tools.filter((tool) => tool.enabled).length}/
            {group.tools.length}
          </h3>
          {group.tools
            .filter((tool) =>
              (tool.export + ' ' + tool.description)
                .toLowerCase()
                .includes(search.trim().toLowerCase()),
            )
            .map((tool) => (
              <div className="home-app-row" key={tool.component_id + '/' + tool.export}>
                <div>
                  <strong>{tool.export}</strong>
                  <p>{tool.description}</p>
                  {!tool.read_only && <small>{home('canModifyThirdPartyData')}</small>}
                </div>
                <button
                  role="switch"
                  aria-label={tool.export}
                  aria-checked={tool.enabled}
                  disabled={busy || !tool.account_authorized}
                  onClick={() =>
                    !tool.enabled && !tool.read_only
                      ? setConfirmation({ id: group.id, tool })
                      : void toggle(group.id, tool)
                  }
                />
              </div>
            ))}
        </section>
      ))}
      {confirmation && (
        <Dialog open aria-labelledby="web-write-title" onClose={() => setConfirmation(undefined)}>
          <div className="dialog-heading">
            <h2 id="web-write-title">{home('enableWriteTools')}</h2>
          </div>
          <div className="dialog-body">
            {confirmation.tool.export} · {home('canModifyThirdPartyData')}
          </div>
          <div className="dialog-footer">
            <button onClick={() => setConfirmation(undefined)}>{common('cancel')}</button>
            <button
              className="primary"
              onClick={() => void toggle(confirmation.id, confirmation.tool)}
            >
              {home('confirmEnableTools')}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
