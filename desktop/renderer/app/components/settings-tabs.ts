import { TOWN_ENABLED } from '../../../shared/environment';
import { localized } from '../../../shared/i18n';
import { t } from '../../locales/app';

export const baseSettingsTabs = localized(() => [
  { id: 'portal', label: 'Portal', group: 'connection', icon: 'settings-portal' as const },
  ...(TOWN_ENABLED
    ? [{ id: 'town', label: 'Town', group: 'connection', icon: 'settings-town' as const }]
    : []),
  {
    id: 'work-agents',
    label: t('executors'),
    group: 'connection',
    icon: 'settings-agents' as const,
  },
  { id: 'models', label: t('models'), group: 'workspace', icon: 'settings-models' as const },
  {
    id: 'permissions',
    label: t('permissionsTab'),
    group: 'workspace',
    icon: 'permission-shield' as const,
  },
  {
    id: 'appearance',
    label: t('appearanceReading'),
    group: 'workspace',
    icon: 'settings-appearance' as const,
  },
  {
    id: 'shortcuts',
    label: t('keyboardShortcuts'),
    group: 'workspace',
    icon: 'keyboard-20' as const,
  },
  { id: 'general', label: t('general'), group: 'workspace', icon: 'menu-settings' as const },
  { id: 'apps', label: t('apps'), group: 'extensions', icon: 'web-grid' as const },
]);

export const pluginSettingsTab = localized(() => ({
  id: 'plugins',
  label: t('plugins'),
  group: 'extensions',
  icon: 'settings-plugins' as const,
}));
