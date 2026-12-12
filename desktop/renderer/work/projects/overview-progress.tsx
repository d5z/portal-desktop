import { WorkStageMark } from '../tasks/stage-mark';
import { type WorkCompletion, type WorkItem } from '../../../shared/work/domain';
import { WorkButton } from '../components/button';
import styles from './overview.module.scss';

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
    <header>
      <h2>任务进度</h2>
      <small title={progress.label}>{progress.denominator > 0
        ? `${progress.completed} / ${progress.denominator} 项已完成`
        : progress.total ? '无可统计的任务' : '暂无任务'}</small>
    </header>
    {progress.denominator > 0 && <progress aria-label="已完成任务" title={progress.label} value={progress.completed} max={progress.denominator} />}
    {progress.total > 0 && <div className={styles.progressActions}>
      {(Object.keys(workProgressGroups) as WorkProgressFilter[]).map(key => {
        const { label, stage } = workProgressGroups[key];
        const count = key === 'done' ? progress.completed : key === 'remaining' ? progress.remaining : progress.cancelled;
        return count > 0 && <WorkButton key={key} compact variant="secondary" aria-pressed={filter === key}
          aria-label={`查看${label}任务，${count} 项`} onClick={() => select(filter === key ? undefined : key)}>
          <WorkStageMark stage={stage} />{label} <strong>{count}</strong>
        </WorkButton>;
      })}
    </div>}
  </div>;
}
