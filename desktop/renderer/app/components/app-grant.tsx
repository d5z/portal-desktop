import { siteRules, type SiteRule, type AppScope } from '../../../shared/devices';
import { t } from '../../locales/app';

export function ruleLabel(rule: SiteRule) {
  return rule === 'ask' ? t('siteAsk') : rule === 'allow' ? t('siteAllow') : t('siteDeny');
}
export function AppChoice({
  value,
  onChange,
  existing,
}: {
  value: SiteRule;
  onChange: (value: SiteRule) => void;
  existing: boolean;
}) {
  return (
    <>
      <select
        aria-label={t('selectPermission')}
        value={value}
        onChange={(event) => onChange(event.target.value as SiteRule)}
      >
        {siteRules.map((rule) => (
          <option key={rule} value={rule}>
            {ruleLabel(rule)}
          </option>
        ))}
      </select>
      <p>
        {value === 'ask'
          ? existing
            ? t('appRemoveHint')
            : t('appOnlyAsk')
          : value === 'deny'
            ? t('appBlockHint')
            : t('appRemember')}
      </p>
    </>
  );
}
export function grantTitle(scope: AppScope, source: string) {
  if (scope.operation === 'copy') return t('appCopy', { source });
  return {
    calendar: t('calendarDay'),
    reminders: t('remindersDay'),
    contacts: t('contactEmail'),
    photos: t('pickPhoto'),
    mail: t('selectedMail'),
    notes: t('selectedNote'),
  }[scope.source];
}
export function appLimit(source: AppScope['source']) {
  return {
    calendar: t('calendarLimit'),
    reminders: t('remindersLimit'),
    mail: t('mailLimit'),
    notes: t('notesLimit'),
    contacts: t('contactLimit'),
    photos: t('photoLimit'),
  }[source];
}
export function GrantTarget({ scope }: { scope: AppScope }) {
  return (
    <>
      {scope.operation !== 'copy' && <p>{appLimit(scope.source)}</p>}
      {scope.label && (
        <p>
          <bdi>{scope.label}</bdi>
        </p>
      )}
      {scope.day && (
        <p>
          {scope.day} · <bdi>{scope.zone}</bdi>
        </p>
      )}
      <p>
        {scope.operation === 'copy'
          ? t('appCopyLimit')
          : scope.operation === 'picker'
            ? t('appManual')
            : t('appExact')}
      </p>
    </>
  );
}
