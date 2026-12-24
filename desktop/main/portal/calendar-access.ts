import { t } from '../locales/portal';
import { shell } from 'electron';
import { nativeResource } from '../app/resources';
import type { CalendarAccess } from './native-task';

export function calendarAccess(source: 'calendar' | 'reminders'): CalendarAccess {
  const call = async (input: object) => {
    const execute = require(nativeResource('macos-calendar.node'));
    return JSON.parse(await execute(JSON.stringify({ ...input, source })));
  };
  return {
    access: (prompt) => call({ kind: 'access', prompt }),
    settings: () =>
      shell.openExternal(
        source === 'calendar'
          ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars'
          : 'x-apple.systempreferences:com.apple.preference.security?Privacy_Reminders',
      ),
    calendars: () => call({ kind: 'calendars' }),
    read: async (id, label, day, zone) => {
      const text = await call({ kind: 'read', id, label, day, zone });
      if (text !== '') return text;
      return source === 'calendar' ? t('noCalendarEvents', { day }) : t('noDueReminders', { day });
    },
  };
}
