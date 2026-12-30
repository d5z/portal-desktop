import { useState, useEffect } from 'react';
import type { AppModel } from '../models/app';
import type { LocationChange, LocationGrant } from '../../../shared/security';
import { t } from '../../locales/app';
import { t as commonText } from '../../shared/locales/common';
import { PermissionPicker, PermissionRecovery } from '../../shared/components/permission-picker';
import { SettingsItem } from '../../shared/components/settings-surface';
import { PortalComputerPermissions } from './portal-computer-permissions';
import styles from './local-permissions.module.scss';

export function LocalPermissions({ app, busy }: { app: AppModel; busy: boolean }) {
  const { api, snapshot } = app;
  const [locations, setLocations] = useState<LocationGrant[]>([]);
  const [level, setLevel] = useState<'read' | 'write'>('read');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const connected = !!snapshot?.settings.hasToken;
  useEffect(() => {
    if (!connected || !api.permissionLocations) return;
    let active = true;
    setSaving(true);
    api
      .permissionLocations()
      .then(
        (rows) => {
          if (active) setLocations(rows);
        },
        (e) => {
          if (active) setError(String(e));
        },
      )
      .finally(() => {
        if (active) setSaving(false);
      });
    return () => {
      active = false;
    };
  }, [api, connected]);
  const disabled = busy || saving || app.permissionBusy || !connected;
  const apply = async (action: () => Promise<void>) => {
    if (disabled) return;
    setSaving(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };
  const locationsAction = (change?: LocationChange) =>
    apply(async () => {
      const rows = change
        ? await api.editPermissionLocation?.(change)
        : await api.permissionLocations?.();
      if (rows) setLocations(rows);
    });
  const toggle = (key: 'allowExec' | 'kitsEnabled', checked: boolean) =>
    apply(async () => {
      if (!snapshot || app.hasConnectionDraft) return;
      // The mode is committed independently. Let the store retain its current value.
      const { permissionMode: _mode, ...settings } = snapshot.settings;
      const next = await api.save({ ...settings, [key]: checked });
      if (
        snapshot.deliveryScope === app.snapshot?.deliveryScope &&
        next.deliveryScope === snapshot.deliveryScope
      )
        app.applySnapshot(next);
    });
  function levelMenu(row?: LocationGrant) {
    return (
      <select
        aria-label={row?.path ?? t('locationLevel')}
        disabled={disabled}
        value={row?.level ?? level}
        onChange={(event) => {
          const value = event.target.value;
          if (value !== 'read' && value !== 'write') return;
          if (row) void locationsAction({ id: row.id, level: value });
          else setLevel(value);
        }}
      >
        <option value="read">{t('locationRead')}</option>
        <option value="write">{t('locationWrite')}</option>
        {row?.level === 'execute' && <option value="execute">{t('locationExecute')}</option>}
      </select>
    );
  }
  return (
    <div className={styles.panel}>
      {!connected && <p>{t('signInAndConnectYourBeing')}</p>}
      {error && (
        <p role="alert" className="form-error">
          {error}
        </p>
      )}
      <section className="settings-group">
        <h3>{t('permissions')}</h3>
        <PermissionPicker
          value={app.permissionMode}
          disabled={disabled || app.permissionFailure?.unverified}
          onChange={(mode) => void app.changePermissionMode(mode)}
        />
        <PermissionRecovery
          message={app.permissionMessage}
          failure={app.permissionFailure}
          disabled={disabled}
        />
        <p>{t('modeScope')}</p>
      </section>
      <section className="settings-group">
        <h3>
          {t('fileLocations')}
          <button disabled={disabled} onClick={() => void locationsAction()}>
            {commonText('refresh')}
          </button>
        </h3>
        <div className="settings-section-card">
          <SettingsItem label={t('workingDirectory')} description={snapshot?.settings.workspace}>
            {t('defaultReadWrite')}
          </SettingsItem>
          <SettingsItem label={t('addLocation')} description={t('locationScope')}>
            <span className={styles.controls}>
              {levelMenu()}
              <button
                disabled={disabled}
                onClick={() => void locationsAction({ pick: 'file', level })}
              >
                {t('pickFile')}
              </button>
              <button
                disabled={disabled}
                onClick={() => void locationsAction({ pick: 'folder', level })}
              >
                {t('pickFolder')}
              </button>
            </span>
          </SettingsItem>
          {connected && locations.length > 0 && (
            <div className={styles.list}>
              {locations.map((row) => (
                <SettingsItem
                  key={row.id}
                  label={row.path}
                  description={row.folder ? t('appliesToChildren') : undefined}
                >
                  <span className={styles.controls}>
                    {levelMenu(row)}
                    <button
                      disabled={disabled}
                      onClick={() => void locationsAction({ id: row.id })}
                    >
                      {t('revokeLocation')}
                    </button>
                  </span>
                </SettingsItem>
              ))}
            </div>
          )}
        </div>
      </section>
      {api.platform === 'darwin' &&
        api.computerHostAccess &&
        api.computerPermissionStatus &&
        api.requestComputerPermission && (
          <PortalComputerPermissions
            revealApp={api.revealRunningApp}
            readHostAccess={api.computerHostAccess}
            check={api.computerPermissionStatus}
            request={api.requestComputerPermission}
          />
        )}
      <section className="settings-group">
        <h3>{t('commandsAndTools')}</h3>
        <div className="settings-section-card">
          <SettingsItem
            label={t('allowCommandExecution')}
            description={t('permissionScope')}
            htmlFor="exec-input"
          >
            <input
              id="exec-input"
              type="checkbox"
              role="switch"
              disabled={disabled || app.permissionFailure?.unverified || app.hasConnectionDraft}
              checked={!!snapshot?.settings.allowExec}
              onChange={(event) => void toggle('allowExec', event.target.checked)}
            />
          </SettingsItem>
          <SettingsItem
            label={t('enableKitsAndCustomTools')}
            description={t('allowInstalledExtensionsAndTools')}
            htmlFor="kits-input"
          >
            <input
              id="kits-input"
              type="checkbox"
              role="switch"
              disabled={disabled || app.permissionFailure?.unverified || app.hasConnectionDraft}
              checked={!!snapshot?.settings.kitsEnabled}
              onChange={(event) => void toggle('kitsEnabled', event.target.checked)}
            />
          </SettingsItem>
        </div>
        <p>{t(app.hasConnectionDraft ? 'pendingSettings' : 'toolsAutoSave')}</p>
        {snapshot?.settings.kitsEnabled && app.permissionMode === 'full-access' && (
          <p>{t('reloadCustomToolsHint')}</p>
        )}
      </section>
    </div>
  );
}
