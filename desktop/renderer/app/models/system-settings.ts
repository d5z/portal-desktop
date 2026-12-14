import type { NotificationPreferences } from '../../../shared/host/system';
import { t } from '../../locales/app';
import { errorText } from '../../shared/models/store';
import type { AppModel } from './app';

export function systemSettings(
  app: Pick<
    AppModel,
    | 'api'
    | 'changed'
    | 'toast'
    | 'clientStartup'
    | 'startupBusy'
    | 'clientError'
    | 'notificationSettings'
    | 'notificationsBusy'
    | 'notificationsError'
  >,
) {
  async function startup(enabled?: boolean) {
    if (app.startupBusy) return;
    app.startupBusy = true;
    app.clientError = '';
    app.changed();
    try {
      app.clientStartup =
        enabled === undefined
          ? await app.api.clientStartup()
          : await app.api.clientStartup(enabled);
    } catch (error) {
      app.clientError = errorText(error);
      if (enabled === undefined) return;
      try {
        app.clientStartup = await app.api.clientStartup();
      } catch {
        if (app.clientStartup) app.clientStartup = { ...app.clientStartup, supported: false };
      }
    } finally {
      app.startupBusy = false;
      app.changed();
    }
  }

  async function notifications(action?: Partial<NotificationPreferences> | 'test') {
    if (app.notificationsBusy) return;
    const previous = app.notificationSettings;
    if (previous && action && action !== 'test')
      app.notificationSettings = {
        ...previous,
        preferences: { ...previous.preferences, ...action },
      };
    app.notificationsBusy = true;
    app.notificationsError = '';
    app.changed();
    try {
      if (action === 'test') {
        await app.api.testNotification();
        app.toast(t('testNotificationRequestedIfItDoesnt'));
      }
      app.notificationSettings =
        action && action !== 'test'
          ? await app.api.notifications(action)
          : await app.api.notifications();
    } catch (error) {
      app.notificationSettings = previous;
      app.notificationsError = errorText(error);
    } finally {
      app.notificationsBusy = false;
      app.changed();
    }
  }

  return {
    startup,
    loadNotifications: () => notifications(),
    changeNotifications: (patch: Partial<NotificationPreferences>) => notifications(patch),
    testNotification: () => notifications('test'),
  };
}
