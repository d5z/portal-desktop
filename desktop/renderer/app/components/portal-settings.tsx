import { useLocale } from '../../shared/hooks/use-locale';
import { memo, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AnimatePresence } from 'motion/react';
import { t } from '../../locales/app';
import { t as commonText } from '../../shared/locales/common';
import { Icon } from '../../shared/icons/icon';
import { CollapsibleMotion } from '../../shared/components/animate-ui/collapsible-motion';
import { ConfirmationDialog } from '../../shared/components/confirmation-dialog';
import { PermissionPicker } from '../../shared/components/permission-picker';
import { SettingsItem, SettingsField } from '../../shared/components/settings-surface';
import type { AppModel } from '../models/app';

export function PortalSettings({
  app,
  expanded,
  busy,
}: {
  app: AppModel;
  expanded: boolean;
  busy: boolean;
}) {
  return (
    <div className="portal-config">
      <button
        className="portal-config-toggle"
        type="button"
        aria-labelledby="portal-config-title"
        aria-describedby="portal-config-description"
        aria-expanded={expanded}
        aria-controls="portal-config-content"
        disabled={busy || !app.snapshot}
        onClick={() => app.openPortalSettings(!expanded)}
      >
        <span className="portal-config-copy">
          <strong id="portal-config-title">{t('localSettings')}</strong>
          <small id="portal-config-description">
            {!expanded && app.connectionSettingsSection === 'portal' && app.hasConnectionDraft
              ? t('unsavedChanges')
              : t('localSettingsSummary')}
          </small>
        </span>
        <Icon name="chevron-down-20" />
      </button>
      <div id="portal-config-content" role="region" aria-labelledby="portal-config-title">
        <AnimatePresence>
          {expanded && (
            <CollapsibleMotion className="portal-config-motion">
              <PortalConfiguration model={app} />
            </CollapsibleMotion>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

const PortalConfiguration = memo(function PortalConfiguration({ model: app }: { model: AppModel }) {
  useLocale();

  useSyncExternalStore(app.subscribe, () => app.getVersion());
  const form = app.form;
  const saving = app.saving;
  const error = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (app.settingsOpen && app.formError) error.current?.focus();
  }, [app.settingsOpen, app.formError]);
  const saved = app.snapshot?.settings;
  const imported = !!form?.portalConfigPath && !saved?.managedPortalConfig;
  const [selection, setSelection] = useState<{
    from: string;
    to: string;
    revision: number;
    submit: boolean;
  }>();
  const requestWorkspace = (to: string, submit: boolean) => {
    if (!imported && saved?.hasToken && saved.workspace && to !== saved.workspace) {
      setSelection({ from: saved.workspace, to, revision: app.connectionFormRevision, submit });
    } else if (submit) void app.saveSettings();
    else app.editForm('workspace', to);
  };
  return (
    <div id="settings-dialog" className="settings-surface settings-inline-form">
      <form
        id="settings-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (form?.workspace && !form.workspaceChange) requestWorkspace(form.workspace, true);
          else void app.saveSettings();
        }}
      >
        <fieldset className="dialog-body settings-fields" disabled={saving}>
          {!app.snapshot?.settings.hasToken && (
            <p className="field-help">{t('signInAndConnectYourBeing')}</p>
          )}
          <div className="portal-config-fields">
            <SettingsField
              label={t('localPortalName')}
              htmlFor="portal-name-input"
              descriptionId="portal-name-help"
              description={app.portalNameHelp}
            >
              <input
                id="portal-name-input"
                required
                maxLength={80}
                pattern={'[a-zA-Z0-9_\\-]+'}
                value={form?.portalName || ''}
                onChange={(event) => app.editForm('portalName', event.target.value)}
              />
            </SettingsField>
            <SettingsField
              label={t('workingDirectory')}
              htmlFor="workspace-input"
              description={
                form?.workspaceChange
                  ? t(form.workspaceChange.copy ? 'workspaceCopyPending' : 'workspaceSwitchPending')
                  : t('workingDirectoryHelp')
              }
            >
              <div className="picker">
                <input
                  id="workspace-input"
                  required
                  value={form?.workspace || ''}
                  onChange={(event) => app.editForm('workspace', event.target.value)}
                  readOnly={imported}
                />
                <button
                  type="button"
                  data-pick="workspace"
                  disabled={imported}
                  onClick={() =>
                    void app.run(async () => {
                      const revision = app.connectionFormRevision;
                      const value = await app.api.choose('workspace');
                      if (value && revision === app.connectionFormRevision)
                        requestWorkspace(value, false);
                    })
                  }
                >
                  {t('chooseFolder')}
                </button>
              </div>
            </SettingsField>
          </div>
          <p className="field-help" id="existing-config-note" hidden={!imported}>
            {imported ? t('existingConfig', { portalConfigPath: form?.portalConfigPath }) : ''}
          </p>
          <section className="portal-config-options" aria-labelledby="portal-config-runtime">
            <h3 id="portal-config-runtime">{t('runtimeAndTools')}</h3>
            <SettingsItem
              label={t('backgroundMode')}
              description={t('startPortalWhenTheAppOpens')}
              htmlFor="background-input"
            >
              <input
                id="background-input"
                type="checkbox"
                role="switch"
                checked={Boolean(form?.backgroundEnabled)}
                disabled={app.snapshot?.background?.supported === false}
                onChange={(event) => app.editForm('backgroundEnabled', event.target.checked)}
              />
            </SettingsItem>
            <SettingsItem
              label={t('allowCommandExecution')}
              description={t('permissionScope')}
              htmlFor="exec-input"
            >
              <input
                id="exec-input"
                type="checkbox"
                role="switch"
                checked={Boolean(form?.allowExec)}
                onChange={(event) => app.editForm('allowExec', event.target.checked)}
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
                checked={Boolean(form?.kitsEnabled)}
                onChange={(event) => app.editForm('kitsEnabled', event.target.checked)}
              />
            </SettingsItem>
          </section>
          <section
            className="permission-settings-section"
            aria-labelledby="portal-permissions-heading"
          >
            <h3 id="portal-permissions-heading" className="permission-section-heading">
              {t('permissions')}
            </h3>
            <PermissionPicker
              value={form?.permissionMode ?? app.permissionMode}
              onChange={(mode) => app.editForm('permissionMode', mode)}
            />
            <p className="permission-note">{t('theMainAssistantSubagentsAndRoutine')}</p>
          </section>
          <p ref={error} tabIndex={-1} className="form-error" id="settings-error" role="alert">
            {app.formError}
          </p>
        </fieldset>
        <div className="dialog-footer">
          <span>
            {app.hasConnectionDraft ? t('pendingSettings') : t('saveToApplyChangesAndStart')}
          </span>
          {app.hasConnectionDraft && (
            <button type="button" disabled={saving} onClick={() => app.discardConnectionDraft()}>
              {t('discardChanges')}
            </button>
          )}
          <button
            className="primary"
            id="save-settings"
            type="submit"
            disabled={saving || !app.snapshot?.settings.hasToken}
          >
            {saving ? commonText('saving') : t('saveAndStartPortal')}
          </button>
        </div>
      </form>
      {selection &&
        selection.revision === app.connectionFormRevision &&
        selection.from === saved?.workspace && (
          <ConfirmationDialog
            prompt={{
              title: t('migrateWorkspaceTitle'),
              message: t('migrateWorkspaceHelp'),
              detail: t('workspacePaths', { from: selection.from, to: selection.to }),
              buttons: [commonText('cancel'), t('switchWorkspaceOnly'), t('copyWorkspace')],
            }}
            onAnswer={({ response }) => {
              setSelection(undefined);
              if (response !== 1 && response !== 2) return;
              app.editForm('workspace', selection.to);
              app.editForm('workspaceChange', { from: selection.from, copy: response === 2 });
              if (selection.submit) void app.saveSettings();
            }}
          />
        )}
    </div>
  );
});
