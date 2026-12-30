import { t } from '../locales/common';
import { permissionChoices } from '../lib/permissions';
import { PermissionIcon } from '../icons/permission';
import styles from './permission-picker.module.scss';
import feedback from './permissions.module.scss';
import type { PermissionMode } from '../../../shared/security';
export function PermissionRecovery({
  message,
  failure,
  disabled,
}: {
  message: string;
  failure?: { reason: string; action: { label: string; run(): void } };
  disabled?: boolean;
}) {
  if (!failure) return null;
  return (
    <div className={feedback.menuError}>
      {message} {failure.reason}
      <button type="button" disabled={disabled} onClick={failure.action.run}>
        {failure.action.label}
      </button>
    </div>
  );
}
export function PermissionPicker({
  value,
  onChange,
  disabled = false,
}: {
  value: PermissionMode;
  onChange: (mode: PermissionMode) => void;
  disabled?: boolean;
}) {
  const choices = permissionChoices;
  return (
    <div className={styles.picker} role="radiogroup" aria-label={t('computerPermissions')}>
      {choices.map((choice, index) => (
        <button
          key={choice.value}
          type="button"
          role="radio"
          aria-checked={value === choice.value}
          tabIndex={value === choice.value ? 0 : -1}
          onKeyDown={(event) => {
            if (
              !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(
                event.key,
              )
            )
              return;
            event.preventDefault();
            const next =
              event.key === 'Home'
                ? 0
                : event.key === 'End'
                  ? choices.length - 1
                  : (index +
                      (event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 1) +
                      choices.length) %
                    choices.length;
            onChange(choices[next].value);
            (event.currentTarget.parentElement?.children[next] as HTMLButtonElement)?.focus();
          }}
          disabled={disabled}
          className={styles.choice}
          onClick={() => onChange(choice.value)}
        >
          <span className={styles.icon}>
            <PermissionIcon mode={choice.value} />
          </span>
          <span className={styles.copy}>
            <span className={styles.title}>{choice.title}</span>
            <span className={styles.detail}>{choice.detail}</span>
          </span>
          <span className={styles.radio} aria-hidden="true">
            {value === choice.value ? '●' : ''}
          </span>
        </button>
      ))}
    </div>
  );
}
