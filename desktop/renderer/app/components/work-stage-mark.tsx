import type { WorkStage } from '../../../shared/work';
import { Icon } from '../../shared/icons/icon';
import styles from './work.module.scss';

export function WorkStageMark({ stage }: { stage: WorkStage }) {
  if (stage === 'review') return <Icon name="lucide-message-circle-question-mark" className={styles.itemStageMark}
    data-work-stage-mark={stage} fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true" />;
  return <svg className={styles.itemStageMark} data-work-stage-mark={stage} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="8" cy="8" r="5.9" strokeDasharray={stage === 'backlog' ? '1.4 2.4' : undefined} />
    {stage === 'in_progress' && <path d="M8 4.1a3.9 3.9 0 0 1 0 7.8Z" fill="currentColor" stroke="none" />}
    {stage === 'done' && <path d="m5.1 8 2 2 3.8-4" />}
    {stage === 'blocked' && <path d="M8 5v3.3m0 2.4h.01" />}
    {stage === 'cancelled' && <path d="M5.7 8h4.6" />}
  </svg>;
}
