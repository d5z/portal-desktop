import type { ComponentProps } from 'react';
import { IconButton } from '../../shared/components/icon-button';
import StatusMark from '../../shared/components/react-bits/status-mark/StatusMark';
import { WorkIcon, type WorkIconName } from '../../shared/icons/work-icon';
import styles from '../work.module.scss';

type ButtonAppearance = 'primary' | 'secondary' | 'ghost' | 'destructive';
type WorkButtonStyle = { variant?: ButtonAppearance; compact?: boolean; pending?: boolean };

function ButtonIcon({ name, size, pending }: { name?: WorkIconName; size: number; pending?: boolean }) {
  return <span className={styles.buttonIcon} data-work-button-icon="" aria-hidden="true">
    {pending ? <StatusMark status="running" size={14} fillOpacity={0} />
      : name && <WorkIcon name={name} width={size} height={size} />}
  </span>;
}

export function WorkButton({
  variant = 'ghost', compact, icon, pending, disabled, disabledReason, className, type = 'button', title, children, ...props
}: ComponentProps<'button'> & WorkButtonStyle & { icon?: WorkIconName; disabledReason?: string }) {
  return <button {...props} type={type} className={className ? styles.buttonFace + ' ' + className : styles.buttonFace}
    title={disabled && disabledReason ? disabledReason : title} aria-description={disabled && disabledReason ? disabledReason : props['aria-description']}
    data-work-button={variant} data-compact={compact || undefined} disabled={disabled || pending} aria-busy={pending ?? props['aria-busy']}>
    {(icon || pending !== undefined) && <ButtonIcon name={icon} size={14} pending={pending} />}
    {children}
  </button>;
}

export function WorkIconButton({
  variant = 'ghost', compact, icon, pending, disabled, className, label, title, nativeTooltip, ...props
}: Omit<ComponentProps<typeof IconButton>, 'children'> & WorkButtonStyle & { icon: WorkIconName; nativeTooltip?: boolean }) {
  return <IconButton {...props} className={className ? styles.buttonFace + ' ' + className : styles.buttonFace}
    label={label} title={nativeTooltip || disabled ? title : ''} data-warm-tooltip={nativeTooltip ? undefined : (title || label)}
    data-work-button={variant} data-icon-only="" data-compact={compact || undefined} disabled={disabled || pending} aria-busy={pending ?? props['aria-busy']}>
    <ButtonIcon name={icon} size={compact ? 14 : 16} pending={pending} />
  </IconButton>;
}
