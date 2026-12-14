import type { ReactElement } from 'react';
import { Icon, type IconName } from '../icons/icon';
import styles from './empty-results.module.scss';

type EmptyResultsProps = {
  title: string;
  description?: string;
  icon?: IconName | ReactElement;
  compact?: boolean;
  quiet?: boolean;
  action?: { label: string; onClick: () => void };
};

export function EmptyResults({
  title,
  description,
  icon = 'lucide-search',
  compact,
  quiet,
  action,
}: EmptyResultsProps) {
  return (
    <div
      className={[styles.root, compact && styles.compact, quiet && styles.quiet]
        .filter(Boolean)
        .join(' ')}
      data-empty-results=""
    >
      <div className={styles.message} role="status">
        {!quiet && (
          <span className={styles.icon}>
            {typeof icon === 'string' ? <Icon name={icon} /> : icon}
          </span>
        )}
        <strong>{title}</strong>
        {description && <p>{description}</p>}
      </div>
      {action && (
        <button className={styles.action} type="button" onClick={action.onClick}>
          {action.label}
        </button>
      )}
    </div>
  );
}
