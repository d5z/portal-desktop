import { Icon, type IconName } from '../icons/icon';
import styles from './empty-results.module.scss';

type EmptyResultsProps = {
  title: string;
  description: string;
  icon?: IconName;
  compact?: boolean;
  action?: { label: string; onClick: () => void };
};

export function EmptyResults({
  title, description, icon = 'lucide-search', compact, action,
}: EmptyResultsProps) {
  return <div className={compact ? `${styles.root} ${styles.compact}` : styles.root} data-empty-results="">
    <div className={styles.message} role="status">
      <span className={styles.icon}><Icon name={icon} /></span>
      <strong>{title}</strong>
      <p>{description}</p>
    </div>
    {action && <button className={styles.action} type="button" onClick={action.onClick}>
      {action.label}
    </button>}
  </div>;
}
