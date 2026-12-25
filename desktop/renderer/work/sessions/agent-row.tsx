import { ChevronRight } from 'lucide-react';
import type { WorkAgentConnection } from '../../../shared/work/executor';
import { t } from '../../locales/work';
import { WorkExecutorMark } from './executor-mark';
import styles from './agent-settings.module.scss';

export type AgentAction =
  | 'login'
  | 'updateMode'
  | 'install'
  | 'upgrade'
  | 'source'
  | 'connect'
  | 'enabled'
  | 'permission'
  | 'defaultAgent'
  | 'choose-executable'
  | 'reset-executable'
  | 'access';

function connectionStatus(agent: WorkAgentConnection) {
  if (agent.installing)
    return { label: t(agent.source ? 'updatingCLI' : 'installing'), tone: 'muted' };
  if (agent.diagnostic === 'error') return { label: t('connectionFailed'), tone: 'error' };
  if (agent.canInstall && !agent.available && !agent.executable)
    return { label: t('notInstalled'), tone: 'muted' };
  if (!agent.available) return { label: t('notReady'), tone: 'muted' };
  if (agent.enabled === false) return { label: t('executionDisabled'), tone: 'muted' };
  if (agent.signedIn === false) return { label: t('cliNeedsLogin'), tone: 'muted' };
  if (agent.canExecute === false)
    return {
      label: agent.capabilities?.historyImport === false ? t('restrictedExecution') : t('syncOnly'),
      tone: 'muted',
    };
  return { label: t('readyToRun'), tone: 'ready' };
}

export function AgentRow({
  row,
  expanded,
  busy,
  permission,
  toggle,
  update,
}: {
  row: WorkAgentConnection;
  expanded: boolean;
  busy: boolean;
  permission?: string;
  toggle: () => void;
  update: (
    agent: WorkAgentConnection,
    action: AgentAction,
    value?: boolean | string | null,
  ) => void;
}) {
  const { label, tone } = connectionStatus(row);
  const { enabled } = row;
  const primary =
    !row.source && row.canInstall
      ? 'install'
      : row.latestVersion
        ? 'upgrade'
        : row.canLogin && row.signedIn === false && enabled !== false
          ? 'login'
          : undefined;
  const idle = !busy && !row.installing;
  const name = row.name;
  return (
    <div className={styles.row}>
      <button
        type="button"
        className={styles.selectAgent}
        aria-expanded={expanded}
        aria-controls={expanded ? 'work-agent-inspector' : undefined}
        onClick={toggle}
      >
        <span className={styles.mark} aria-hidden="true">
          <WorkExecutorMark executor={row.id} />
        </span>
        <span className={styles.identity}>
          <strong>{name}</strong>
          <span className={styles.meta}>
            <span className={styles.status} data-tone={tone}>
              {label}
            </span>
            {row.runtime?.version && <span translate="no">{row.runtime.version}</span>}
            {row.latestVersion && <span>{t('cliNewVersion', { version: row.latestVersion })}</span>}
            {permission && (
              <span className={styles.override}>
                {t('customExecutorPermission', { mode: permission })}
              </span>
            )}
          </span>
        </span>
        <ChevronRight size={16} aria-hidden="true" />
      </button>
      {!expanded && primary && (
        <button
          type="button"
          className={styles.quick}
          disabled={!idle || row.cliBusy}
          onClick={() => update(row, primary)}
        >
          {t(primary === 'install' ? 'install' : primary === 'upgrade' ? 'cliUpdate' : 'cliSignIn')}
        </button>
      )}
      {enabled !== undefined && (row.available || row.source || !enabled) && (
        <input
          type="checkbox"
          role="switch"
          aria-label={t('allowAgentExecution', { name })}
          title={t(
            row.capabilities?.historyImport === false
              ? 'disabledExecutionHint'
              : 'disabledSyncHint',
          )}
          checked={enabled}
          disabled={!idle}
          onChange={(event) => update(row, 'enabled', event.target.checked)}
        />
      )}
    </div>
  );
}
