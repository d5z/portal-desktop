import { useState, useEffect, useCallback } from 'react';
import type {
  ComputerPermission,
  ComputerPermissionStatus,
  PortalAPI,
} from '../../../shared/host/portal';
import { t } from '../../locales/portal';
import { SettingsItem } from '../../shared/components/settings-surface';

const permissions = ['accessibility', 'screenRecording'] as const;

export function PortalComputerPermissions({
  check,
  request,
}: {
  check: Required<PortalAPI>['computerPermissionStatus'];
  request: Required<PortalAPI>['requestComputerPermission'];
}) {
  const [status, setStatus] = useState<ComputerPermissionStatus>();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  const update = useCallback(
    async (permission?: ComputerPermission) => {
      setPending(true);
      setFailed(false);
      try {
        setStatus(await (permission ? request(permission) : check()));
      } catch {
        setStatus(undefined);
        setFailed(true);
      } finally {
        setPending(false);
      }
    },
    [check, request],
  );
  useEffect(() => {
    const refresh = () => void update();
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [update]);

  const available = status?.available === true;
  return (
    <section className="settings-group" aria-labelledby="portal-computer-permissions-heading">
      <h3 id="portal-computer-permissions-heading">{t('macComputerPermissions')}</h3>
      <div className="settings-section-card" aria-busy={pending}>
        <SettingsItem
          label={t('macComputerPermissionStatus')}
          description={t('macComputerPermissionsHelp')}
        >
          <button
            type="button"
            className="download-setting-change"
            disabled={pending}
            onClick={() => void update()}
          >
            {t(
              pending
                ? 'checking'
                : status
                  ? 'checkComputerPermissionsAgain'
                  : 'checkComputerPermissions',
            )}
          </button>
        </SettingsItem>
        {permissions.map((permission) => {
          const label = t(
            permission === 'accessibility' ? 'macAccessibility' : 'macScreenRecording',
          );
          const ready = available && status[permission];
          return (
            <SettingsItem
              key={permission}
              label={label}
              description={t(
                permission === 'accessibility' ? 'macAccessibilityHelp' : 'macScreenRecordingHelp',
              )}
            >
              <span role="status" aria-label={label}>
                {t(
                  available
                    ? ready
                      ? 'macPermissionReady'
                      : 'macPermissionInactive'
                    : 'macPermissionUnknown',
                )}
              </span>
              {available && !ready && (
                <button
                  type="button"
                  className="download-setting-change"
                  disabled={pending || status.screenLocked}
                  onClick={() => void update(permission)}
                >
                  {t('requestMacComputerPermission', { permission: label })}
                </button>
              )}
            </SettingsItem>
          );
        })}
        {status?.available === false && (
          <p className="general-setting-help" role="status">
            {t('macComputerPermissionsUnavailable')}
          </p>
        )}
        {available && status.screenLocked && (
          <p className="general-setting-help" role="status">
            {t('macComputerPermissionsScreenLocked')}
          </p>
        )}
        {failed && (
          <p className="general-setting-help" role="alert">
            {t('macComputerPermissionsFailed')}
          </p>
        )}
      </div>
    </section>
  );
}
