import { localized } from '../../../shared/i18n';
import { t } from '../../locales/app';
import { t as commonText } from '../../shared/locales/common';
import { Icon } from '../../shared/icons/icon';
import type { CSSProperties } from 'react';
import type { UpdateState } from '../../../shared/host/system';

const stages = localized((): Record<NonNullable<UpdateState['activity']>['phase'], string> => ({
  metadata: t('preparingDownload'),
  downloading: t('downloadingUpdate'),
  verifying: t('verifyingPackage'),
  preparing: t('preparingInstallation'),
  ready: t('downloadCompleteClickToInstall'),
  installing: t('stoppingPortalBeforeInstallation'),
}));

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
