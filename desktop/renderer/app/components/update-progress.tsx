import { localized } from '../../../shared/i18n';
import { t } from '../../locales/app';
import { t as commonText } from '../../shared/locales/common';
import { Icon } from '../../shared/icons/icon';
import type { CSSProperties } from 'react';
import styles from './update-progress.module.scss';
import type { UpdateChannel, UpdateState } from '../../../shared/host/system';

const stages = localized((): Record<NonNullable<UpdateState['activity']>['phase'], string> => ({
  metadata: t('preparingDownload'),
  downloading: t('downloadingUpdate'),
  verifying: t('verifyingPackage'),
  preparing: t('preparingInstallation'),
  ready: t('downloadCompleteClickToInstall'),
  installing: t('stoppingPortalBeforeInstallation'),
}));

export function ClientVersion({ version }: { version: string }) {
  const [base, preview] = version.split('-');
  const [channel, number] = preview?.split('.') ?? [];
  if (channel !== 'rc' && channel !== 'beta') return <>v{version}</>;
  return (
    <span className={styles.version} title={version}>
      v{base}
      <span className={styles[channel]}>
        {channel === 'rc' ? 'RC' : 'Beta'} {number}
      </span>
    </span>
  );
}

export function UpdateMenu({
  state,
  checking,
  onCheck,
  onDownload,
  onInstall,
}: {
  state?: UpdateState;
  checking?: UpdateChannel;
  onCheck: (channel: UpdateChannel) => void;
  onDownload: () => void;
  onInstall: () => void;
}) {
  const channel = state?.channel ?? 'stable';
  const pending = checking || state?.phase === 'checking';
  const activity = state?.activity;
  const available = !activity && state?.phase === 'available' && !pending;
  let label;
  if (pending) label = t('checkingForUpdates');
  else if (activity) {
    if (activity.phase === 'ready') label = t('installUpdate');
    else label = activity.phase === 'installing' ? t('installing') : t('downloadingUpdate');
  } else if (available) label = t('downloadUpdate');
  else if (channel === 'stable') label = t('checkForUpdates');
  else label = t('checkChannelUpdates', { name: channel === 'beta' ? 'Beta' : 'RC' });
  const target = activity?.version ?? (available ? state.latestVersion : undefined);
  return (
    <button
      type="button"
      id="check-updates"
      data-update-channel={channel}
      disabled={!state || !!pending || (!!activity && activity.phase !== 'ready')}
      onClick={() => {
        if (activity?.phase === 'ready') onInstall();
        else if (available) onDownload();
        else onCheck(channel);
      }}
    >
      <Icon name="menu-update" className="options-icon" />
      <span>{label}</span>
      {target && (
        <small>
          <ClientVersion version={target} />
        </small>
      )}
    </button>
  );
}

export function UpdateProgress({
  state,
  onDownload,
  onCancel,
  onInstall,
}: {
  state?: UpdateState;
  onDownload: () => void;
  onCancel: () => void;
  onInstall: () => void;
}) {
  const activity = state?.activity;
  if (!activity && state?.phase !== 'available') return null;
  const downloading = Boolean(activity && !['ready', 'installing'].includes(activity.phase));
  const ratio =
    activity?.phase === 'downloading' && activity.total
      ? Math.min(1, (activity.received || 0) / activity.total)
      : undefined;
  const label = activity
    ? stages()[activity.phase]
    : t('updateAvailable', { latestVersion: state?.latestVersion });
  const action = activity?.phase === 'ready' ? onInstall : downloading ? onCancel : onDownload;
  return (
    <button
      id="client-update"
      className={`client-update${downloading ? ' is-progress' : ''}${activity?.phase === 'ready' ? ' is-ready' : ''}`}
      type="button"
      aria-label={label}
      title={downloading ? t('cancelUpdate', { label }) : label}
      aria-busy={downloading || activity?.phase === 'installing'}
      disabled={activity?.phase === 'installing'}
      onClick={action}
      style={
        ratio === undefined
          ? undefined
          : ({ '--update-angle': `${ratio * 360}deg` } as CSSProperties)
      }
    >
      {downloading ? (
        <span className="client-update-progress" aria-hidden="true">
          {ratio === undefined ? null : <span>{Math.floor(ratio * 100)}</span>}
        </span>
      ) : activity?.phase === 'ready' ? (
        <span className="client-update-install" aria-hidden="true">
          {commonText('install')}
        </span>
      ) : (
        <Icon name="update-download" />
      )}
    </button>
  );
}
