import { AgentRow, type AgentAction } from './agent-row';
import { permissionChoices } from '../../shared/lib/permissions';
import { PermissionRecovery } from '../../shared/components/permission-picker';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { useEffect, useRef, useState } from 'react';
import {
  workAgentGuides,
  type ExecutorPermission,
  type WorkAgentConnection,
  canRunWork,
} from '../../../shared/work/executor';
import { workAgentRequest } from '../../../shared/work/transport';
import { Icon } from '../../shared/icons/icon';
import { SettingsItem } from '../../shared/components/settings-surface';
import type { AppModel } from '../../app/models/app';
import styles from './agent-settings.module.scss';

export function WorkAgentSettings({ app, endpoint }: { app: AppModel; endpoint: string }) {
  const [agents, setAgents] = useState<WorkAgentConnection[]>([]);
  const [selected, setSelected] = useState<string>();
  const [revision, setRevision] = useState(0);
  const [checking, setChecking] = useState(true);
  const [updating, setUpdating] = useState<{
    id: string;
    action: AgentAction;
  }>();
  const [notice, setNotice] = useState<{ id: string; text: string; signIn?: boolean }>();
  const beingMode = app.permissionMode;
  const defaultRevision = useRef(0);
  useEffect(() => {
    const currentDefault = defaultRevision.current;
    const controller = new AbortController();
    let poll: ReturnType<typeof setTimeout> | undefined;
    void workAgentRequest<WorkAgentConnection[]>(endpoint, '', { signal: controller.signal })
      .then(
        (rows) => {
          if (controller.signal.aborted) return;
          if (currentDefault === defaultRevision.current) setAgents(rows);
          if (rows.some((row) => row.installing || row.checkingUpdates))
            poll = setTimeout(() => setRevision((value) => value + 1), 5000);
        },
        (error) => {
          if (!controller.signal.aborted) app.toastError(error);
        },
      )
      .finally(() => {
        if (!controller.signal.aborted) setChecking(false);
      });
    return () => {
      clearTimeout(poll);
      controller.abort();
    };
  }, [app, endpoint, beingMode, revision]);
  useEffect(() => {
    const refresh = () => setRevision((value) => value + 1);
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);
  const agent = agents.find(
    (row) =>
      row.id ===
      (selected ?? (agents[0]?.permission && agents[0].permission !== 'follow' ? 'internal' : '')),
  );
  const internal = agents.find((row) => row.id === 'internal');
  const installed = (row: WorkAgentConnection) =>
    row.id === 'internal' || !!row.source || row.available;
  const defaults = agents.filter((row) => row.defaultAgent || canRunWork(row));
  const other = agents.filter((row) => !installed(row));
  const groups = [
    { title: t('cliDetected'), rows: agents.filter(installed) },
    {
      title: t(other.every((row) => row.canInstall) ? 'cliInstallable' : 'cliAvailable'),
      rows: other,
    },
  ];

  const changing = (row: WorkAgentConnection) =>
    row.installing ||
    (updating?.id === row.id && ['install', 'upgrade', 'source'].includes(updating.action));
  const installing = agent && changing(agent);

  const guide = agent && workAgentGuides()[agent.id];
  const busy = checking || !!updating;
  const permission = agent?.permission ?? 'follow';
  const limited =
    beingMode === 'supervised' && permission !== 'follow' && permission !== 'supervised';
  const permissionLabels: Record<ExecutorPermission, string> = {
    follow: t('followBeing', {
      mode: commonText(beingMode === 'full-access' ? 'alwaysAllow' : 'standardAccess'),
    }),
    supervised: commonText('askEveryTime'),
    ask: t('executorAsk'),
    'workspace-write': t('executorWorkspace'),
    'auto-review': t('executorAuto'),
    'full-access': commonText('alwaysAllow'),
  };
  const update = async (
    connection: WorkAgentConnection,
    action: AgentAction,
    value?: boolean | string | null,
  ) => {
    if (['install', 'upgrade', 'login', 'choose-executable', 'permission'].includes(action))
      setSelected(connection.id);
    setUpdating({ id: connection.id, action });
    setNotice(undefined);
    try {
      if (action === 'access') {
        if (!app.snapshot || (value !== 'supervised' && value !== 'full-access')) return;
        if (!(await app.changePermissionMode(value))) return;
      } else if (action === 'login') {
        await workAgentRequest(endpoint, `/${connection.id}/login`, { method: 'POST' });
        setNotice({
          id: connection.id,
          signIn: true,
          text:
            connection.id === 'gemini'
              ? t('cliLoginCommand', { command: '/auth' })
              : t('finishCliLogin'),
        });
      } else if (
        action === 'install' ||
        action === 'upgrade' ||
        action === 'source' ||
        action === 'choose-executable' ||
        action === 'reset-executable' ||
        action === 'connect'
      ) {
        const result = await workAgentRequest<{ changed?: boolean }>(
          endpoint,
          `/${connection.id}/${action}`,
          {
            method: 'POST',
            ...(action === 'source' && {
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ source: value }),
            }),
          },
        );
        if (action === 'choose-executable' || action === 'reset-executable') {
          if (!result.changed) return;
        } else
          setNotice({
            id: connection.id,
            text:
              action === 'install'
                ? t('cliInstalled')
                : action === 'upgrade'
                  ? t(result.changed ? 'cliUpgraded' : 'cliCurrent')
                  : action === 'source'
                    ? t('cliSwitched')
                    : t('connectionConfigured', { name: connection.name }),
          });
      } else {
        await workAgentRequest(
          endpoint,
          action === 'defaultAgent' || action === 'updateMode' ? '' : `/${connection.id}`,
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ [action]: value }),
          },
        );
        // A new default does not change which agents are ready to run.
        if (action === 'defaultAgent') {
          defaultRevision.current++;
          setAgents((rows) =>
            rows.map((row) => ({ ...row, defaultAgent: row.id === value ? true : undefined })),
          );
        }
      }
      if (endpoint && app.work.endpoint === endpoint && action !== 'login')
        void app.work.refresh({ changed: true });
    } catch (error) {
      app.toastError(error);
    } finally {
      if (action !== 'defaultAgent') {
        setChecking(true);
        setRevision((value) => value + 1);
      }
      setUpdating(undefined);
    }
  };
  const commandLabel = t(
    agent?.executable && agent.source === 'managed' ? 'agentExternalCommand' : 'agentCommand',
  );
  const inspector = agent && (
    <section
      id="work-agent-inspector"
      key={agent.id}
      className={styles.inspector}
      aria-label={agent.name}
    >
      {agent.source && (
        <p className={styles.source}>
          {t(agent.source === 'managed' ? 'managedCLI' : 'externalCLI')}
          {agent.signedIn === true && <span>{t('cliSignedIn')}</span>}
        </p>
      )}
      {agent.source === 'external' && agent.executable && !agent.canLogin ? (
        <p>{t('agentCommandMissing')}</p>
      ) : (
        agent.message && (agent.enabled !== false || !agent.available) && <p>{agent.message}</p>
      )}
      {agent.cliBusy && <p>{t('cliBusy')}</p>}
      {agent.source === 'external' && agent.canInstall && <p>{t('managedCLIHint')}</p>}
      <div className={styles.actions}>
        {(agent.canInstall || agent.canUpgrade) && (
          <button
            className={styles.action}
            type="button"
            disabled={busy || installing || agent.cliBusy}
            onClick={() => void update(agent, agent.canUpgrade ? 'upgrade' : 'install')}
          >
            <Icon
              name="update-download"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
            />
            {installing
              ? t(agent.canUpgrade ? 'updatingCLI' : 'installingAction')
              : agent.canUpgrade
                ? t('upgradeCLI')
                : agent.source
                  ? t('installManagedCLI')
                  : t('install')}
          </button>
        )}
        {agent.canSwitchSource && (
          <button
            className={styles.action}
            type="button"
            disabled={busy || installing || agent.cliBusy}
            onClick={() =>
              void update(agent, 'source', agent.source === 'managed' ? 'external' : 'managed')
            }
          >
            {t(agent.source === 'managed' ? 'useExternalCLI' : 'useManagedCLI')}
          </button>
        )}
        {agent.canLogin && (
          <button
            type="button"
            className={styles.action}
            disabled={busy || installing || agent.cliBusy || agent.enabled === false}
            onClick={() => void update(agent, 'login')}
          >
            {t(agent.signedIn ? 'cliSignInAgain' : 'cliSignIn')}
          </button>
        )}
        {agent.id === 'internal' && (
          <button
            className={styles.action}
            type="button"
            onClick={() => app.openSubagentSettings()}
          >
            {t('configureSubagentModel')}
          </button>
        )}
        {!agent.available && agent.capabilities?.connect && (
          <button
            className={styles.action}
            type="button"
            disabled={busy}
            onClick={() => void update(agent, 'connect')}
          >
            {t('configureLocalConnection')}
          </button>
        )}
      </div>
      {agent.permissionOptions && agent.permissionOptions.length > 1 && (
        <SettingsItem
          label={t('executorPermission')}
          description={limited ? t('executorPermissionLimit') : undefined}
          descriptionId="work-agent-permission-effect"
          htmlFor="work-agent-permission"
        >
          <select
            id="work-agent-permission"
            aria-label={t('executorPermission')}
            aria-describedby={limited ? 'work-agent-permission-effect' : undefined}
            value={permission}
            disabled={busy || installing}
            onChange={(event) => void update(agent, 'permission', event.target.value)}
          >
            {agent.permissionOptions.map((option) => (
              <option key={option} value={option}>
                {permissionLabels[option]}
              </option>
            ))}
          </select>
        </SettingsItem>
      )}
      {agent.command && (
        <details
          className={styles.disclosure}
          open={(!!agent.executable && !agent.canLogin) || undefined}
        >
          <summary>{commandLabel}</summary>
          <div className={styles.file}>
            <input
              type="text"
              aria-label={commandLabel}
              aria-describedby="agent-command-help"
              value={agent.executable ?? agent.command}
              title={agent.executable}
              readOnly
              translate="no"
            />
            <button
              type="button"
              className={styles.action}
              disabled={busy || installing || agent.cliBusy}
              onClick={() => void update(agent, 'choose-executable')}
            >
              {t('agentChoose')}
            </button>
            {agent.executable && (
              <button
                type="button"
                className={styles.action}
                disabled={busy || installing || agent.cliBusy}
                onClick={() => void update(agent, 'reset-executable')}
              >
                {t('agentResetCommand')}
              </button>
            )}
          </div>
          <p id="agent-command-help">{t('agentCommandHelp')}</p>
        </details>
      )}
      {agent.runtime && (
        <details className={styles.disclosure}>
          <summary>{commonText('viewDetails')}</summary>
          <dl className={styles.runtime}>
            <div>
              <dt>{t('invocationMethod')}</dt>
              <dd>{agent.runtime.name}</dd>
            </div>
            {!agent.source && agent.runtime.version && (
              <div>
                <dt>{t('currentVersion')}</dt>
                <dd translate="no">{agent.runtime.version}</dd>
              </div>
            )}
          </dl>
        </details>
      )}
      {guide && (!agent.available || agent.signedIn === false) && (
        <details className={styles.disclosure}>
          <summary>{t('installationAndSignIn')}</summary>
          <a href={guide.url} target="_blank" rel="noreferrer">
            {t('officialInstallationGuide')}
            <Icon name="chat-external-link" width="14" height="14" />
          </a>
          <p>{guide.setup}</p>
        </details>
      )}
      {notice?.id === agent.id && !(notice.signIn && agent.signedIn) && (
        <p role="status">{notice.text}</p>
      )}
    </section>
  );
  const refresh = (
    <button
      type="button"
      disabled={busy}
      onClick={() => {
        setNotice(undefined);
        setChecking(true);
        setRevision((value) => value + 1);
      }}
    >
      <Icon
        name="lucide-refresh-cw"
        width="15"
        height="15"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      {checking ? t('runningDiagnostics') : t('runDiagnosticsAgain')}
    </button>
  );
  return (
    <section className={styles.connections} aria-label={t('localExecutors')}>
      <div className={styles.toolbar}>
        <h3>{t('localExecutors')}</h3>
        {!agents.length && refresh}
      </div>
      {agents.length ? (
        <>
          {internal && (
            <div className={styles.defaults}>
              <SettingsItem
                htmlFor="agent-default"
                label={t('defaultAgent')}
                description={t('defaultAgentHelp')}
              >
                <select
                  id="agent-default"
                  aria-label={t('defaultAgent')}
                  value={agents.find((row) => row.defaultAgent)?.id ?? ''}
                  disabled={busy || !defaults.length}
                  onChange={(event) =>
                    void update(internal, 'defaultAgent', event.target.value || null)
                  }
                >
                  <option value="">{t('automaticAgent')}</option>
                  {defaults.map((row) => (
                    <option key={row.id} value={row.id} disabled={!canRunWork(row)}>
                      {row.name}
                      {!canRunWork(row) && t('unavailableSuffix')}
                    </option>
                  ))}
                </select>
              </SettingsItem>
              <SettingsItem
                htmlFor="agent-access"
                label={t('agentAccess')}
                description={t('agentAccessHelp')}
              >
                <select
                  id="agent-access"
                  aria-label={t('agentAccess')}
                  title={permissionChoices.find((choice) => choice.value === beingMode)?.detail}
                  value={beingMode}
                  disabled={
                    busy || !endpoint || app.permissionBusy || app.permissionFailure?.unverified
                  }
                  onChange={(event) => void update(internal, 'access', event.target.value)}
                >
                  {permissionChoices.map((choice) => (
                    <option key={choice.value} value={choice.value}>
                      {choice.title}
                    </option>
                  ))}
                </select>
              </SettingsItem>
              <PermissionRecovery
                message={app.permissionMessage}
                failure={app.permissionFailure}
                disabled={busy || !endpoint}
              />
            </div>
          )}
          <div role="group" aria-label={t('executorList')}>
            {groups.map(
              ({ title, rows }, index) =>
                rows.length > 0 && (
                  <div className={styles.group} key={title}>
                    <div className={styles.toolbar}>
                      <h4>
                        {title} <span>{rows.length}</span>
                      </h4>
                      {index === 0 && refresh}
                    </div>
                    <div className={styles.list}>
                      {rows.map((row) => {
                        const expanded = agent?.id === row.id;
                        return (
                          <div key={row.id} className={styles.entry}>
                            <AgentRow
                              row={{ ...row, installing: changing(row) }}
                              busy={busy}
                              expanded={expanded}
                              permission={
                                row.permission && row.permission !== 'follow'
                                  ? permissionLabels[row.permission]
                                  : undefined
                              }
                              toggle={() => setSelected(expanded ? '' : row.id)}
                              update={update}
                            />
                            {expanded && inspector}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ),
            )}
          </div>
          {internal?.updateMode &&
            (internal.updateMode !== 'off' || agents.some((row) => row.canUpgrade)) && (
              <div className={styles.preferences}>
                <SettingsItem
                  label={t('cliUpdateMode')}
                  description={t(
                    internal.checkingUpdates ? 'cliCheckingUpdates' : 'cliUpdatePolicy',
                  )}
                  descriptionId="agent-update-policy"
                >
                  <SegmentedTabs
                    choice
                    id="agent-update-mode"
                    label={t('cliUpdateMode')}
                    options={[
                      { value: 'off', label: t('cliManual'), disabled: busy },
                      { value: 'remind', label: t('cliRemind'), disabled: busy },
                      { value: 'auto', label: t('cliAuto'), disabled: busy },
                    ]}
                    value={internal.updateMode}
                    onChange={(value) => void update(internal, 'updateMode', value)}
                  />
                </SettingsItem>
              </div>
            )}
        </>
      ) : (
        <p className={styles.placeholder} role="status">
          {checking ? t('checkingLocalConnections') : t('couldNotLoadExecutors')}
        </p>
      )}
    </section>
  );
}
