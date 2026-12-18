import { localized } from '../../../shared/i18n';
import { t } from '../../locales/app';
import { t as commonText } from '../../shared/locales/common';
import { Icon } from '../../shared/icons/icon';
import type { CSSProperties } from 'react';
import type { UpdateChannel, UpdateState } from '../../../shared/host/system';

const stages = localized((): Record<NonNullable<UpdateState['activity']>['phase'], string> => ({
  metadata: t('preparingDownload'),
  downloading: t('downloadingUpdate'),
  verifying: t('verifyingPackage'),
  preparing: t('preparingInstallation'),
  ready: t('downloadCompleteClickToInstall'),
  installing: t('stoppingPortalBeforeInstallation'),
}));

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
  const channels = state?.channels ?? (['stable'] as const);
  const pending = checking ?? (state?.phase === 'checking' ? state.channel : undefined);
  return channels.map((channel, index) => {
    const selected = channel === (state?.channel ?? 'stable');
    const activity = selected ? state?.activity : undefined;
    const available = selected && state?.phase === 'available' && !pending;
    const name = channel === 'beta' ? 'Beta' : 'RC';
    let label;
    if (pending === channel) label = t('checkingForUpdates');
    else if (activity) {
      if (activity.phase === 'ready') label = t('installUpdate');
      else label = activity.phase === 'installing' ? t('installing') : t('downloadingUpdate');
    } else if (available) {
      if (channels.length === 1) label = t('downloadUpdate');
      else label = channel === 'stable' ? t('downloadStable') : t('downloadChannel', { name });
    } else if (channels.length === 1) label = t('checkForUpdates');
    else
      label = channel === 'stable' ? t('checkStableUpdates') : t('checkChannelUpdates', { name });
    return (
      <button
        type="button"
        key={channel}
        id={index === 0 ? 'check-updates' : 'check-stable-updates'}
        data-update-channel={channel}
        disabled={!state || !!pending || (!!state.activity && activity?.phase !== 'ready')}
        onClick={() => {
          if (activity?.phase === 'ready') onInstall();
          else if (available) onDownload();
          else onCheck(channel);
        }}
      >
        <Icon name="menu-update" className="options-icon" />
        <span>{label}</span>
        {available && <small>v{state.latestVersion}</small>}
      </button>
    );
  });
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
