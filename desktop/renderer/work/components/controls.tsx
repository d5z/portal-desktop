import { useRef, type ComponentProps, type ReactElement } from 'react';
import { t } from '../../locales/work';
import { SegmentedTabs } from '../../shared/components/segmented-tabs';
import type { WorkTaskLayout } from '../models/task-view';
import { IconButton } from '../../shared/components/icon-button';
import StatusMark from '../../shared/components/react-bits/status-mark/StatusMark';
import { WorkIcon, type WorkIconName } from '../../shared/icons/work-icon';
import styles from '../work.module.scss';

type ButtonAppearance = 'primary' | 'secondary' | 'ghost' | 'destructive';
type WorkButtonStyle = { variant?: ButtonAppearance; compact?: boolean; pending?: boolean };

function ButtonIcon({
  name,
  size,
  pending,
}: {
  name?: WorkIconName;
  size: number;
  pending?: boolean;
}) {
  return (
    <span className={styles.buttonIcon} data-work-button-icon="" aria-hidden="true">
      {pending ? (
        <StatusMark status="running" size={14} fillOpacity={0} />
      ) : (
        name && <WorkIcon name={name} width={size} height={size} />
      )}
    </span>
  );
}

export function WorkButton({
  variant = 'ghost',
  compact,
  icon,
  pending,
  disabled,
  disabledReason,
  className,
  type = 'button',
  title,
  children,
  ...props
}: ComponentProps<'button'> & WorkButtonStyle & { icon?: WorkIconName; disabledReason?: string }) {
  return (
    <button
      {...props}
      type={type}
      className={className ? styles.buttonFace + ' ' + className : styles.buttonFace}
      title={disabled && disabledReason ? disabledReason : title}
      aria-description={disabled && disabledReason ? disabledReason : props['aria-description']}
      data-work-button={variant}
      data-compact={compact || undefined}
      disabled={disabled || pending}
      aria-busy={pending ?? props['aria-busy']}
    >
      {(icon || pending !== undefined) && <ButtonIcon name={icon} size={14} pending={pending} />}
      {children}
    </button>
  );
}

export function WorkIconButton({
  variant = 'ghost',
  compact,
  icon,
  pending,
  disabled,
  className,
  label,
  title,
  nativeTooltip,
  ...props
}: Omit<ComponentProps<typeof IconButton>, 'children'> &
  WorkButtonStyle & { icon: WorkIconName; nativeTooltip?: boolean }) {
  return (
    <IconButton
      {...props}
      className={className ? styles.buttonFace + ' ' + className : styles.buttonFace}
      label={label}
      title={nativeTooltip || disabled ? title : ''}
      data-warm-tooltip={nativeTooltip ? undefined : title || label}
      data-work-button={variant}
      data-icon-only=""
      data-compact={compact || undefined}
      disabled={disabled || pending}
      aria-busy={pending ?? props['aria-busy']}
    >
      <ButtonIcon name={icon} size={compact ? 14 : 16} pending={pending} />
    </IconButton>
  );
}

export function WorkViewSwitch({
  value,
  onChange,
}: {
  value: WorkTaskLayout;
  onChange: (value: WorkTaskLayout) => void;
}) {
  return (
    <SegmentedTabs
      choice
      label={t('taskLayout')}
      value={value}
      onChange={onChange}
      options={[
        {
          value: 'list',
          label: (
            <>
              <WorkIcon name="list" width="14" height="14" />
              <span>{t('list')}</span>
            </>
          ),
        },
        {
          value: 'board',
          label: (
            <>
              <WorkIcon name="board" width="14" height="14" />
              <span>{t('board')}</span>
            </>
          ),
        },
      ]}
    />
  );
}

export function WorkSearchField({
  className,
  children,
  clear,
  clearLabel,
  ...props
}: Omit<ComponentProps<'div'>, 'children' | 'ref'> & {
  children: ReactElement<ComponentProps<'input'>>;
  clear?: () => void;
  clearLabel: string;
}) {
  const field = useRef<HTMLDivElement>(null);
  return (
    <div
      {...props}
      ref={field}
      className={className ? styles.searchField + ' ' + className : styles.searchField}
    >
      <WorkIcon name="search" width="14" height="14" />
      {children}
      <IconButton
        className={styles.searchClear}
        label={clearLabel}
        disabled={!clear}
        onClick={() => {
          field.current?.querySelector('input')?.focus({ preventScroll: true });
          clear?.();
        }}
      >
        <WorkIcon name="close" width="12" height="12" />
      </IconButton>
    </div>
  );
}
