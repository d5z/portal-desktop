import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ComputerPermission,
  ComputerPermissionStatus,
  PortalAPI,
} from '../../../shared/host/portal';
import { t } from '../../locales/portal';
import { SettingsItem } from '../../shared/components/settings-surface';

const permissions = ['accessibility', 'screenRecording'] as const;

export function PortalComputerPermissions({
  revealApp,
  readHostAccess,
  check,
  request,
}: {
  revealApp?: () => Promise<void>;
  readHostAccess: Required<PortalAPI>['computerHostAccess'];
  check: Required<PortalAPI>['computerPermissionStatus'];
  request: Required<PortalAPI>['requestComputerPermission'];
}) {
  const [status, setStatus] = useState<ComputerPermissionStatus>();
  const [pending, setPending] = useState(true);
  const active = useRef<{ recheck: boolean } | null>(null);

  const update = useCallback(
    async function update(permission?: ComputerPermission): Promise<void> {
      // Focus can return while the system prompt is still resolving. Only repeat the read.
      if (active.current) {
        active.current.recheck = true;
        return;
      }
      const operation = { recheck: false };
      active.current = operation;
      setPending(true);
      let next: ComputerPermissionStatus | undefined;
      try {
        next = await (permission ? request(permission) : check());
      } catch {
        next = undefined;
      }
      if (active.current !== operation) return;
      active.current = null;
      if (operation.recheck) return update();
      setStatus(next);
      setPending(false);
    },
    [check, request],
  );

  useEffect(() => {
    const refresh = () => void update();
    // A grant can take effect after the prompt returns without a window focus event.
    // Only the full check (Being and a fresh Portal process) can mark a permission usable.
    let previous: Record<ComputerPermission, boolean> | undefined;
    let disposed = false;
    let timer: number;
    async function watchAccess() {
      if (!document.hidden) {
        const access = await readHostAccess().catch(() => undefined);
        if (disposed) return;
        if (access) {
          const before = previous;
          previous = access;
          if (before && permissions.some((key) => before[key] !== access[key])) refresh();
        }
      }
      timer = window.setTimeout(watchAccess, 1000);
    }
    void watchAccess();
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.removeEventListener('focus', refresh);
      active.current = null;
    };
  }, [readHostAccess, update]);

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
        {available && !status.screenLocked && permissions.some((key) => !status[key]) && (
          <SettingsItem
            label={t('macPermissionRecovery')}
            description={t('macPermissionRecoveryHelp')}
          >
            {revealApp && (
              <button
                type="button"
                className="download-setting-change"
                onClick={() => void revealApp()}
              >
                {t('revealRunningApp')}
              </button>
            )}
          </SettingsItem>
        )}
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
        {!pending && !status && (
          <p className="general-setting-help" role="alert">
            {t('macComputerPermissionsFailed')}
          </p>
        )}
      </div>
    </section>
  );
}
