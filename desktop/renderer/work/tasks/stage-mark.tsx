import type { ComponentProps } from 'react';
import type { SceneTask } from '../../../shared/subagent/tasks';
import type { WorkItem, WorkStage } from '../../../shared/work/domain';
import { WorkStageMark } from '../../shared/components/work-stage-mark';
import styles from '../work.module.scss';

export { WorkStageMark };

export function WorkRunStatusIcon({ status }: { status: SceneTask['status'] }) {
  return (
    <svg
      className={styles.statusIcon}
      data-status={status}
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      aria-hidden="true"
    >
      <circle cx="8" cy="8" r="5.7" />
      {status === 'done' && <path d="m5 8 2 2 4-4" />}
      {status === 'queued' && <path d="M8 4.5V8l2 1.5" />}
      {status === 'running' && <path d="M8 3a5 5 0 0 1 0 10Z" fill="currentColor" stroke="none" />}
      {(status === 'cancelled' || status === 'interrupted') && <path d="M5.5 8h5" />}
      {['failed', 'timeout', 'budget_exhausted'].includes(status) && (
        <path d="M8 4.7v4M8 10.7v.6" />
      )}
    </svg>
  );
}

const priorityBars = { low: 1, medium: 2, high: 3 } as const;

export function WorkPriorityMark({
  priority,
  muted,
}: {
  priority: WorkItem['priority'];
  muted?: boolean;
}) {
  return (
    <svg
      className={styles.priorityMark}
      data-work-priority={priority}
      data-muted={muted || undefined}
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
    >
      {priority === 'urgent' ? (
        <path
          fillRule="evenodd"
          d="M3 1h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V3a2 2 0 0 1 2-2Zm4 3h2l-.25 5h-1.5L7 4Zm1 6a1 1 0 1 0 0 2 1 1 0 0 0 0-2Z"
        />
      ) : priority === 'none' ? (
        [1.5, 6.5, 11.5].map((x) => <rect key={x} x={x} y="7.25" width="3" height="1.5" rx="0.5" />)
      ) : (
        [6, 9, 12].map((height, index) => (
          <rect
            key={height}
            x={1.5 + index * 5}
            y={14 - height}
            width="3"
            height={height}
            rx="1"
            fillOpacity={index < priorityBars[priority] ? 1 : 0.4}
          />
        ))
      )}
    </svg>
  );
}

export function WorkCompletion({
  stage,
  label,
  hint,
  className,
  action,
}: {
  stage: WorkStage;
  label: string;
  hint?: string;
  className: string;
  action?: Pick<
    ComponentProps<'button'>,
    'onClick' | 'disabled' | 'aria-disabled' | 'aria-describedby'
  >;
}) {
  return (
    <span
      className={`${styles.stageCompletion} ${className}`}
      role={action ? undefined : 'img'}
      aria-label={action ? undefined : label}
      data-warm-tooltip={action ? undefined : hint || label}
    >
      <WorkStageMark stage={stage} />
      {action && (
        <button
          type="button"
          className={styles.stageCompletionAction}
          aria-label={label}
          data-warm-tooltip={label}
          {...action}
        />
      )}
    </span>
  );
}
