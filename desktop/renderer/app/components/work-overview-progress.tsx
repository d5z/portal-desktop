import { WorkStageMark } from './work-stage-mark';
import { type WorkCompletion, type WorkItem } from '../../../shared/work';
import styles from './work-overview.module.scss';

export type WorkProgressFilter = 'done' | 'remaining' | 'cancelled';

export const workProgressGroups = {
  done: { label: '已完成', stage: 'done', test: (item: WorkItem) => item.stage === 'done' },
  remaining: { label: '未完成', stage: 'todo', test: (item: WorkItem) => item.stage !== 'done' && item.stage !== 'cancelled' },
  cancelled: { label: '已取消', stage: 'cancelled', test: (item: WorkItem) => item.stage === 'cancelled' },
} as const;

export function WorkOverviewProgress({ progress, filter, select, label }: {
  progress: WorkCompletion;
  filter?: WorkProgressFilter;
  select: (filter?: WorkProgressFilter) => void;
  label: string;
}) {
  return <div className={styles.progress} role="group" aria-label={label}>
    {progress.denominator > 0 ? <div className={styles.progressTrack}>
      <progress aria-label="已完成任务" title={progress.label} value={progress.completed} max={progress.denominator} />
      <small title={progress.label}>{progress.denominator} 项计入进度</small>
    </div> : <small>{progress.total ? '无可统计的任务' : '暂无任务'}</small>}
    {progress.total > 0 && <div className={styles.progressActions}>
      {(Object.keys(workProgressGroups) as WorkProgressFilter[]).map(key => {
        const { label, stage } = workProgressGroups[key];
        const count = key === 'done' ? progress.completed : key === 'remaining' ? progress.remaining : progress.cancelled;
        return (count > 0 || key !== 'cancelled') && <button key={key} type="button" aria-pressed={filter === key}
          aria-label={`查看${label}任务，${count} 项`} disabled={!count} onClick={() => select(filter === key ? undefined : key)}>
          <WorkStageMark stage={stage} />{label} <span>{count}</span>
        </button>;
      })}
    </div>}
  </div>;
}
