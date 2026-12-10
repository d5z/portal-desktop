import type { ComponentProps } from 'react';
import type { SceneTask } from '../../../shared/types';
import type { WorkItem, WorkStage } from '../../../shared/work';
import { Icon } from '../../shared/icons/icon';
import styles from './work.module.scss';

export function WorkRunStatusIcon({ status }: { status: SceneTask['status'] }) {
  return <svg className={styles.statusIcon} data-status={status} width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true">
    <circle cx="8" cy="8" r="5.7" />
    {status === 'done' && <path d="m5 8 2 2 4-4" />}
    {status === 'queued' && <path d="M8 4.5V8l2 1.5" />}
    {status === 'running' && <path d="M8 3a5 5 0 0 1 0 10Z" fill="currentColor" stroke="none" />}
    {(status === 'cancelled' || status === 'interrupted') && <path d="M5.5 8h5" />}
    {['failed', 'timeout', 'budget_exhausted'].includes(status) && <path d="M8 4.7v4M8 10.7v.6" />}
  </svg>;
}

const priorityBars = { none: 0, low: 1, medium: 2, high: 3, urgent: 3 } as const;

export function WorkPriorityMark({ priority }: { priority: WorkItem['priority'] }) {
  const active = priorityBars[priority];
  return <span className={styles.priorityMark} data-urgent={priority === 'urgent' || undefined} aria-hidden="true">
    {[4, 7, 10].map((height, index) => <i key={height} data-on={index < active || undefined} style={{ height }} />)}
  </span>;
}

export function WorkStageMark({ stage }: { stage: WorkStage }) {
  if (stage === 'review') return <Icon name="lucide-message-circle-question-mark" className={styles.itemStageMark}
    data-work-stage-mark={stage} fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true" />;
  return <svg className={styles.itemStageMark} data-work-stage-mark={stage} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="8" cy="8" r="6" strokeDasharray={stage === 'backlog' ? '1.4 2.4' : undefined} />
    {stage === 'in_progress' && <path d="M8 4.1a3.9 3.9 0 0 1 0 7.8Z" fill="currentColor" stroke="none" />}
    {(stage === 'todo' || stage === 'done') && <path data-work-stage-check="" d="m5.1 8 2 2 3.8-4" strokeWidth="1.6" pathLength="1" />}
    {stage === 'blocked' && <path d="M8 5v3.3m0 2.4h.01" />}
    {stage === 'cancelled' && <path d="M5.7 8h4.6" />}
  </svg>;
}

export function WorkCompletion({ stage, label, hint, className, action }: {
  stage: WorkStage; label: string; hint?: string; className: string;
  action?: Pick<ComponentProps<'button'>, 'onClick' | 'disabled' | 'aria-disabled' | 'aria-describedby'>;
}) {
  return <span className={`${styles.stageCompletion} ${className}`} role={action ? undefined : 'img'}
    aria-label={action ? undefined : label} data-warm-tooltip={action ? undefined : hint || label}>
    <WorkStageMark stage={stage} />
    {action && <button type="button" className={styles.stageCompletionAction} aria-label={label} data-warm-tooltip={label} {...action} />}
  </span>;
}
