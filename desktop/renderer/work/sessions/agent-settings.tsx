import { t } from '../../locales/work';
import { t as commonText } from '../../shared/locales/common';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorkWorkspace } from '../../../shared/work/types';
import {
  runPolicyLabel,
  workAgentGuides,
  type ExecutorPermission,
  type WorkAgentConnection,
} from '../../../shared/work/executor';
import { workAgentRequest } from '../../../shared/work/transport';
import { Icon } from '../../shared/icons/icon';
import { SettingsItem } from '../../shared/components/settings-surface';
import type { AppModel } from '../../app/models/app';
import { WorkExecutorMark } from './executor-mark';
import styles from './agent-settings.module.scss';

function connectionStatus(agent: WorkAgentConnection) {
  if (agent.installing) return { label: t('installing'), tone: 'muted' };
  if (agent.diagnostic === 'error') return { label: t('connectionFailed'), tone: 'error' };
  if (agent.canInstall) return { label: t('notInstalled'), tone: 'muted' };
  if (!agent.available) return { label: t('notReady'), tone: 'muted' };
  if (agent.enabled === false) return { label: t('executionDisabled'), tone: 'muted' };
  if (agent.canExecute === false)
    return {
      label: agent.capabilities?.historyImport === false ? t('restrictedExecution') : t('syncOnly'),
      tone: 'muted',
    };
  return { label: t('readyToRun'), tone: 'ready' };
}

function WorkspaceSetting({ app }: { app: AppModel }) {
  const [workspace, setWorkspace] = useState<WorkWorkspace>();
  const [saving, setSaving] = useState(false);
  const request = useRef<AbortController | null>(null);
  const update = useCallback(
    async (action?: 'choose' | 'reset') => {
      const controller = new AbortController();
      request.current = controller;
      setSaving(true);
      try {
        const next = await app.work.workRequest<WorkWorkspace>(
          'workspace',
          action ? 'POST' : 'GET',
          action ? { action } : undefined,
          'work',
          undefined,
          controller.signal,
        );
        if (!controller.signal.aborted) setWorkspace(next);
      } catch (error) {
        if (!controller.signal.aborted) app.toastError(error);
      } finally {
        if (!controller.signal.aborted) setSaving(false);
      }
    },
    [app],
  );
  useEffect(() => {
    void update();
    return () => request.current?.abort();
  }, [update]);
  return (
    <section className={styles.workspace} aria-label={t('workWorkspace')}>
      <SettingsItem
        label={t('workWorkspace')}
        description={
          <>
            {t('workWorkspaceHelp')}
            {workspace && <output dir="auto">{workspace.directory}</output>}
          </>
        }
      >
        <span className={styles.workspaceActions}>
          {workspace?.custom && (
            <button
              className={styles.action}
              type="button"
              disabled={saving}
              onClick={() => void update('reset')}
            >
              {t('usePortalWorkspace')}
            </button>
          )}
          <button
            className={styles.action}
            type="button"
            disabled={saving}
            onClick={() => void update('choose')}
          >
            {t('chooseFolder')}
          </button>
        </span>
      </SettingsItem>
    </section>
  );
}

export function WorkAgentSettings({ app, endpoint }: { app: AppModel; endpoint: string }) {
  const [agents, setAgents] = useState<WorkAgentConnection[]>([]);
  const [selected, setSelected] = useState('internal');
  const [revision, setRevision] = useState(0);
  const [checking, setChecking] = useState(true);
  const [updating, setUpdating] = useState<{
    id: string;
    action: 'install' | 'connect' | 'enable' | 'permission';
  }>();
  const [notice, setNotice] = useState<{ id: string; text: string }>();
  const beingMode = app.snapshot?.settings.permissionMode ?? 'supervised';
  useEffect(() => {
    const controller = new AbortController();
    let poll: ReturnType<typeof setTimeout> | undefined;
    setChecking(true);
    void workAgentRequest<WorkAgentConnection[]>(endpoint, '', { signal: controller.signal })
      .then(
        (rows) => {
          if (controller.signal.aborted) return;
          setAgents(rows);
          if (rows.some((row) => row.installing))
            poll = setTimeout(() => setRevision((value) => value + 1), 1500);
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
  const agent = agents.find((row) => row.id === selected) || agents[0];
  const installing =
    agent && (agent.installing || (updating?.id === agent.id && updating.action === 'install'));
  const status = agent && connectionStatus({ ...agent, installing });
  const guide = agent && workAgentGuides()[agent.id];
  const loginCommand = agent?.runtime?.loginCommand;
  const busy = checking || !!updating;
  const permission = agent?.permission ?? 'follow';
  const limited =
    beingMode === 'supervised' && permission !== 'follow' && permission !== 'supervised';
  const permissionLabels: Record<ExecutorPermission, string> = {
    follow: t('followBeing', {
      mode: commonText(beingMode === 'full-access' ? 'alwaysAllow' : 'askEveryTime'),
    }),
    supervised: commonText('askEveryTime'),
    ask: t('executorAsk'),
    'workspace-write': t('executorWorkspace'),
    'auto-review': t('executorAuto'),
    'full-access': commonText('alwaysAllow'),
  };
  const copyCommand = (id: string, command: string, text: string) => {
    void app.api
      .copyText(command)
      .then(() => setNotice({ id, text }))
      .catch(app.toastError);
  };
  const update = async (
    connection: WorkAgentConnection,
    action: 'install' | 'connect' | 'enable' | 'permission',
    value?: boolean | string,
  ) => {
    setUpdating({ id: connection.id, action });
    setNotice(undefined);
    try {
      if (action === 'install' || action === 'connect') {
        await workAgentRequest(endpoint, `/${connection.id}/${action}`, { method: 'POST' });
        setNotice({
          id: connection.id,
          text:
            action === 'install'
              ? t('cliInstalled')
              : t('connectionConfigured', { name: connection.name }),
        });
      } else {
        await workAgentRequest(endpoint, `/${connection.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(action === 'enable' ? { enabled: value } : { permission: value }),
        });
      }
      if (endpoint && app.work.endpoint === endpoint) void app.work.refresh({ changed: true });
    } catch (error) {
      app.toastError(error);
    } finally {
      setChecking(true);
      setRevision((value) => value + 1);
      setUpdating(undefined);
    }
  };
  return (
    <section className={styles.connections} aria-label={t('localExecutors')}>
      {endpoint && <WorkspaceSetting key={endpoint} app={app} />}
      <div className={styles.toolbar}>
        <h3>{t('localExecutors')}</h3>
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
      </div>
      {agent && status ? (
        <div className={styles.layout}>
          <div className={styles.list} role="group" aria-label={t('executorList')}>
            <div className={styles.columnLabels} aria-hidden="true">
              <span>{commonText('executor')}</span>
              <span>{commonText('status')}</span>
            </div>
            {agents.map((row) => {
              const { label, tone } = connectionStatus({
                ...row,
                installing:
                  row.installing || (updating?.id === row.id && updating.action === 'install'),
              });
              return (
                <button
                  type="button"
                  key={row.id}
                  aria-pressed={row.id === agent.id}
                  onClick={() => setSelected(row.id)}
                >
                  <span aria-hidden="true">
                    <WorkExecutorMark executor={row.id} />
                  </span>
                  <span className={styles.identity}>
                    <strong>{row.name}</strong>
                    {row.permission && row.permission !== 'follow' && (
                      <span className={styles.override}>
                        {t('customExecutorPermission', { mode: permissionLabels[row.permission] })}
                      </span>
                    )}
                  </span>
                  <span className={styles.status} data-tone={tone}>
                    {label}
                  </span>
                </button>
              );
            })}
          </div>
          <section
            key={agent.id}
            className={styles.inspector}
            aria-labelledby="work-agent-inspector-title"
          >
            <header>
              <h3 id="work-agent-inspector-title">
                <span aria-hidden="true">
                  <WorkExecutorMark executor={agent.id} />
                </span>
                {agent.name}
              </h3>
              <span className={styles.status} data-tone={status.tone} role="status">
                {status.label}
              </span>
            </header>
            {agent.message && (agent.enabled !== false || !agent.available) && (
              <p>{agent.message}</p>
            )}
            <div className={styles.actions}>
              {(agent.canInstall || installing) && (
                <button
                  className={styles.action}
                  type="button"
                  disabled={busy || installing}
                  onClick={() => void update(agent, 'install')}
                >
                  <Icon name="update-download" width="16" height="16" />
                  {installing ? t('installingAction') : t('install')}
                </button>
              )}
              {loginCommand && (
                <button
                  className={styles.action}
                  type="button"
                  onClick={() => copyCommand(agent.id, loginCommand, t('signInCommandCopied'))}
                >
                  {t('copySignInCommand')}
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
            {agent.enabled !== undefined && (
              <SettingsItem
                label={t('allowExecution')}
                description={
                  agent.capabilities?.historyImport === false
                    ? t('disabledExecutionHint')
                    : t('disabledSyncHint')
                }
                htmlFor="work-agent-enabled"
                descriptionId="work-agent-effect"
              >
                <input
                  type="checkbox"
                  role="switch"
                  id="work-agent-enabled"
                  aria-label={t('allowExecution')}
                  aria-describedby="work-agent-effect"
                  checked={agent.enabled}
                  disabled={busy || installing}
                  onChange={(event) => void update(agent, 'enable', event.target.checked)}
                />
              </SettingsItem>
            )}
            {agent.runtime && (
              <details className={styles.disclosure}>
                <summary>{commonText('viewDetails')}</summary>
                <dl className={styles.runtime}>
                  <div>
                    <dt>{t('invocationMethod')}</dt>
                    <dd>{agent.runtime.name}</dd>
                  </div>
                  {agent.runtime.runPolicy && (
                    <div>
                      <dt>{t('agentDefaultPolicy')}</dt>
                      <dd>{runPolicyLabel(agent.runtime.runPolicy)}</dd>
                    </div>
                  )}
                  {agent.runtime.version && (
                    <div>
                      <dt>{t('currentVersion')}</dt>
                      <dd translate="no">{agent.runtime.version}</dd>
                    </div>
                  )}
                </dl>
              </details>
            )}
            {guide && (
              <details className={styles.disclosure} open={!agent.available || undefined}>
                <summary>{t('installationAndSignIn')}</summary>
                <a href={guide.url} target="_blank" rel="noreferrer">
                  {t('officialInstallationGuide')}
                  <Icon name="chat-external-link" width="14" height="14" />
                </a>
                {guide.commands?.map((row) => (
                  <div className={styles.command} key={row.label}>
                    <strong>{row.label}</strong>
                    <code translate="no">{row.command}</code>
                    <button
                      className={styles.action}
                      type="button"
                      aria-label={t('copyLabelInstallationCommand', { label: row.label })}
                      onClick={() =>
                        copyCommand(agent.id, row.command, t('installationCommandCopied'))
                      }
                    >
                      {t('copyCommand')}
                    </button>
                  </div>
                ))}
                <p>{guide.setup}</p>
              </details>
            )}
            {notice?.id === agent.id && <p role="status">{notice.text}</p>}
          </section>
        </div>
      ) : (
        <p className={styles.placeholder} role="status">
          {checking ? t('checkingLocalConnections') : t('couldNotLoadExecutors')}
        </p>
      )}
    </section>
  );
}
