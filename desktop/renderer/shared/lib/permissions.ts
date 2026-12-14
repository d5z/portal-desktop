import { t } from '../locales/common';
import type { PermissionMode } from '../../../shared/security';

export const permissionChoices: { value: PermissionMode; title: string; detail: string }[] = [
  { value: 'full-access', title: t('alwaysAllow'), detail: t('alwaysAllowDetail') },
  { value: 'supervised', title: t('askEveryTime'), detail: t('askEveryTimeDetail') },
];
