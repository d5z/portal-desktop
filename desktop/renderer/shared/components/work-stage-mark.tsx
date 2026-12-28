import type { WorkStage } from '../../../shared/work/domain';
import { Icon } from '../icons/icon';
import styles from './work-stage-mark.module.scss';

export function WorkStageMark({ stage }: { stage: WorkStage }) {
  if (stage === 'review')
    return (
      <Icon
        name="lucide-message-circle-question-mark"
        className={styles.mark}
        data-work-stage-mark={stage}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        aria-hidden="true"
      />
    );

  return (
    <svg
      className={styles.mark}
      data-work-stage-mark={stage}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="6" strokeDasharray={stage === 'backlog' ? '1.4 2.4' : undefined} />
      {stage === 'in_progress' && (
        <path d="M8 3.7V8h4.3A4.3 4.3 0 0 0 8 3.7Z" fill="currentColor" stroke="none" />
      )}
      {(stage === 'todo' || stage === 'done') && (
        <path data-work-stage-check="" d="m5.1 8 2 2 3.8-4" strokeWidth="1.6" pathLength="1" />
      )}
      {(stage === 'blocked' || stage === 'delivery_failed') && <path d="M8 5v3.3m0 2.4h.01" />}
      {stage === 'cancelled' && <path d="M5.7 8h4.6" />}
    </svg>
  );
}
