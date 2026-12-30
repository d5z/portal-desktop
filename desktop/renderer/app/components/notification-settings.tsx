import { TOWN_ENABLED } from '../../../shared/environment';
import { t } from '../../locales/app';
import { t as commonText } from '../../shared/locales/common';
import { SettingsItem } from '../../shared/components/settings-surface';
import type { AppModel } from '../models/app';

export function NotificationSettings({ app }: { app: AppModel }) {
  return (
    <>
      <div className="settings-section-card">
        <SettingsItem
          label={t('desktopNotifications')}
          htmlFor="notification-enabled"
          descriptionId="notification-enabled-help"
          description={
            app.notificationSettings
              ? app.notificationSettings.message || t('notificationTypesHelp')
              : t('loadingNotificationSettings')
          }
        >
          <input
            id="notification-enabled"
            type="checkbox"
            role="switch"
            aria-label={t('enableDesktopNotifications')}
            aria-describedby="notification-enabled-help"
            checked={Boolean(app.notificationSettings?.preferences.enabled)}
            disabled={app.notificationsBusy || !app.notificationSettings?.supported}
            onChange={(event) => void app.changeNotifications({ enabled: event.target.checked })}
          />
        </SettingsItem>
      </div>
      <section
        className="settings-group general-settings-group"
        aria-labelledby="settings-notifications"
      >
        <h3 id="settings-notifications">{t('notificationTypes')}</h3>
        <div className="settings-section-card">
          <div className="notification-switches">
            {(
              [
                ['mail', commonText('directMessages'), t('directMessageNotifications')],
                ['firesides', commonText('fireside'), t('firesideNotifications')],
                ['bonfire', commonText('bonfire'), t('bonfireNotifications')],
                ['scenes', t('chatComplete'), t('chatCompletionNotifications')],
              ] as const
            )
              .filter(([key]) => TOWN_ENABLED || key === 'scenes')
              .map(([key, title, help]) => (
                <SettingsItem key={key} label={title} htmlFor={`notification-${key}`}>
                  <input
                    id={`notification-${key}`}
                    type="checkbox"
                    role="switch"
                    aria-label={help}
                    checked={Boolean(app.notificationSettings?.preferences[key])}
                    disabled={
                      app.notificationsBusy ||
                      !app.notificationSettings?.supported ||
                      !app.notificationSettings.preferences.enabled
                    }
                    onChange={(event) =>
                      void app.changeNotifications({ [key]: event.target.checked })
                    }
                  />
                </SettingsItem>
              ))}
          </div>
        </div>
      </section>
      {(import.meta.env.DEV || app.notificationsError) && (
        <div className="general-settings-actions">
          {app.notificationsError && (
            <p className="form-error" role="alert">
              {app.notificationsError}
            </p>
          )}
          {import.meta.env.DEV && (
            <button
              id="notification-test"
              className="secondary"
              type="button"
              disabled={
                app.notificationsBusy ||
                !app.notificationSettings?.supported ||
                !app.notificationSettings.preferences.enabled
              }
              onClick={() => void app.testNotification()}
            >
              {t('sendTestNotification')}
            </button>
          )}
        </div>
      )}
    </>
  );
}
