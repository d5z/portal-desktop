import { HEART_MODELS_ENABLED, TOWN_ENABLED } from '../../../shared/environment';
import { useEffect, useState } from 'react';
import { useLocale } from '../../shared/hooks/use-locale';
import { t } from '../../locales/app';
import { Icon } from '../../shared/icons/icon';
import { SettingsItem } from '../../shared/components/settings-surface';
import type { AppModel } from '../models/app';

export function GeneralSettings({
  app,
  open,
  busy,
  onOpenNotifications,
}: {
  app: AppModel;
  open: boolean;
  busy: boolean;
  onOpenNotifications: () => void;
}) {
  const { locales, preference } = useLocale();
  const [savingLanguage, setSavingLanguage] = useState(false);
  const [downloadDirectory, setDownloadDirectory] = useState('');
  const [downloadError, setDownloadError] = useState('');
  const [clearingCache, setClearingCache] = useState(false);
  const [choosingDownload, setChoosingDownload] = useState(false);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setDownloadError('');
    void app.api
      .downloadDirectory?.()
      .then((value) => {
        if (active) setDownloadDirectory(value || '');
      })
      .catch(() => {
        if (active) setDownloadError(t('downloadSettingsFailed'));
      });
    return () => {
      active = false;
    };
  }, [open, app.api]);

  return (
    <>
      <section
        className="settings-group general-settings-group"
        aria-labelledby="settings-downloads-heading"
      >
        <h3 id="settings-downloads-heading">{t('other')}</h3>
        <div className="settings-section-card">
          {app.api.language && (
            <SettingsItem label={t('displayLanguage')} htmlFor="display-language">
              <select
                className="desktop-theme-select"
                id="display-language"
                aria-label={t('displayLanguage')}
                value={preference ?? 'system'}
                disabled={savingLanguage}
                onChange={async (event) => {
                  setSavingLanguage(true);
                  try {
                    await app.api.language!(event.target.value);
                  } catch {
                    app.toast(t('languageSaveFailed'));
                  } finally {
                    setSavingLanguage(false);
                  }
                }}
              >
                <option value="system">{t('followSystem')}</option>
                {preference && !locales.some(({ id }) => id === preference) && (
                  <option value={preference} disabled>
                    {t('languageUnavailable', { id: preference })}
                  </option>
                )}
                {locales.map(({ id, tag, label }) => (
                  <option key={id} lang={tag ?? id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </SettingsItem>
          )}
          <SettingsItem
            label={<span id="settings-downloads">{t('downloadLocation')}</span>}
            description={downloadDirectory || t('chooseAFolderOnYourFirst')}
          >
            <button
              className="download-setting-change"
              type="button"
              aria-label={t('setDownloadLocation')}
              disabled={choosingDownload}
              onClick={async () => {
                setChoosingDownload(true);
                setDownloadError('');
                try {
                  const value = await app.api.downloadDirectory?.(true);
                  if (value) setDownloadDirectory(value);
                } catch {
                  setDownloadError(t('couldntSetDownloadLocationTryAgain'));
                } finally {
                  setChoosingDownload(false);
                }
              }}
            >
              {choosingDownload ? t('choosing') : downloadDirectory ? t('change') : t('choose')}
            </button>
          </SettingsItem>
          {downloadError && (
            <p className="general-setting-help" role="alert">
              {downloadError}
            </p>
          )}
          {app.api.clearClientCache && (
            <SettingsItem label={t('localCache')} description={t('cacheDescription')}>
              <button
                type="button"
                className="download-setting-change"
                disabled={clearingCache}
                onClick={async () => {
                  setClearingCache(true);
                  try {
                    if (await app.api.clearClientCache()) app.toast(t('cacheCleared'));
                  } catch {
                    app.toast(t('cacheClearFailed'));
                  } finally {
                    setClearingCache(false);
                  }
                }}
              >
                {t('clearCache')}
              </button>
            </SettingsItem>
          )}
        </div>
      </section>
      <section
        className="settings-group general-settings-group"
        aria-labelledby="settings-notifications-link-heading"
      >
        <h3 id="settings-notifications-link-heading">{t('notifications')}</h3>
        <div className="settings-section-card">
          <button className="settings-page-link" onClick={onOpenNotifications}>
            <span>
              <strong>{t('notificationSettings')}</strong>
              <small>
                {TOWN_ENABLED
                  ? t('desktopDirectMessagesFiresideAndChat')
                  : t('chatCompletionNotifications')}
              </small>
            </span>
            <Icon name="chevron-right-20" />
          </button>
        </div>
      </section>
      <section
        className="settings-group general-settings-group"
        aria-labelledby="settings-system-heading"
      >
        <h3 id="settings-system-heading">{t('system')}</h3>
        <div className="settings-section-card">
          {HEART_MODELS_ENABLED && (
            <SettingsItem
              label={t('autonomousWake')}
              htmlFor="settings-sbs"
              description={
                app.beingConnected && !app.hasToken
                  ? t('chatIsAvailableAutonomousWakeSettings')
                  : app.sbsKnown
                    ? t('allowBeingToThinkAndAct', { name: app.beingNameForCopy })
                    : t('connectBeingToSyncThisSetting')
              }
            >
              <input
                id="settings-sbs"
                type="checkbox"
                role="switch"
                checked={app.sbsKnown && app.sbsEnabled}
                disabled={!app.hasToken || !app.sbsKnown || app.chatLoading || busy}
                onChange={() => app.toggleSbs()}
              />
            </SettingsItem>
          )}
          <SettingsItem
            label={t('launchAtLogin')}
            htmlFor="client-startup-input"
            description={
              app.clientStartup && !app.clientStartup.supported
                ? app.clientStartup.message
                : undefined
            }
          >
            <input
              id="client-startup-input"
              type="checkbox"
              role="switch"
              checked={Boolean(app.clientStartup?.enabled)}
              disabled={app.startupBusy || !app.clientStartup?.supported}
              onChange={(event) => void app.changeClientStartup(event.target.checked)}
            />
          </SettingsItem>
          {app.clientError && (
            <p className="form-error" id="client-settings-error" role="alert">
              {app.clientError}
            </p>
          )}
          <SettingsItem
            label={t('floatingInput')}
            htmlFor="floating-composer-input"
            descriptionId="floating-composer-help"
            description={
              !app.api.floatingComposer
                ? t('updateOrRestartTheDesktopApp')
                : app.floatingComposerOpen || (app.chatSource && !app.chatLoading)
                  ? t('keepQuickInputAndCurrentActivity')
                  : t('availableWhenBeingChatIsReady')
            }
          >
            <input
              id="floating-composer-input"
              type="checkbox"
              role="switch"
              aria-describedby="floating-composer-help"
              checked={app.floatingComposerOpen}
              disabled={
                !app.api.floatingComposer ||
                (!app.floatingComposerOpen && (!app.chatSource || app.chatLoading))
              }
              onChange={(event) => void app.setFloatingComposer(event.target.checked)}
            />
          </SettingsItem>
          <button
            id="open-diagnostics"
            className="settings-page-link"
            onClick={() => app.openDiagnostics()}
          >
            <span>
              <strong>{t('connectionDiagnostics')}</strong>
              <small>{t('diagnosticsSummary')}</small>
            </span>
            <Icon name="chevron-right-20" />
          </button>
        </div>
      </section>
    </>
  );
}
