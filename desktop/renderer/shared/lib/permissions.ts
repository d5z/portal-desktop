import { t } from '../locales/common';
import type { PermissionMode } from '../../../shared/security';

export const permissionChoices: { value: PermissionMode; title: string; detail: string }[] = [
  {
    value: 'full-access',
    get title() {
      return t('alwaysAllow');
    },
    get detail() {
      return t('alwaysAllowDetail');
    },
  },
  {
    value: 'supervised',
    get title() {
      return t('standardAccess');
    },
    get detail() {
      return t('askEveryTimeDetail');
    },
  },
];
