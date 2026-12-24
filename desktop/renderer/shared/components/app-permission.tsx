import { useId } from 'react';
import { t } from '../locales/common';
import { SettingsItem } from './settings-surface';
import styles from './app-permission.module.scss';

export function AppPermissionHeader({
  title = t('applicationPermissions'),
  disabled,
  onRefresh,
}: {
  title?: string;
  disabled: boolean;
  onRefresh: () => void;
}) {
  return (
    <div className={styles.header}>
      <h4>{title}</h4>
      <button
        type="button"
        disabled={disabled}
        aria-label={t('refreshAppPermissions')}
        onClick={onRefresh}
      >
        {t('refresh')}
      </button>
    </div>
  );
}

export function AppPermissionSwitch({
  being,
  description,
  checked,
  disabled,
  onChange,
}: {
  being: string;
  description: string;
  checked: boolean;
  disabled: boolean;
  onChange: () => void;
}) {
  const id = useId();
  return (
    <SettingsItem
      label={t('allowBeingApp', { being })}
      description={description}
      descriptionId={id + '-status'}
      htmlFor={id}
    >
      <input
        id={id}
        type="checkbox"
        role="switch"
        checked={checked}
        aria-describedby={id + '-status'}
        disabled={disabled}
        onChange={onChange}
      />
    </SettingsItem>
  );
}
