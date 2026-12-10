import type { ReactNode } from 'react';
import { workCompletion, workStages } from '../../../shared/work';
import type { SubmittedWorkSplit, WorkSplitTarget, WorkSplitView } from '../../../shared/work-split';
import { WorkIcon } from '../icons/work-icon';
import styles from './work-plan.module.scss';

function WorkSplitTasks({ targets, open }: { targets: WorkSplitTarget[]; open?: (id: string) => void }) {
  if (!targets.length) return null;
  return <ul className={styles.liveTasks} aria-label="关联目标和任务">{targets.map(target => <li key={target.id}>
    <button type="button" disabled={!open} onClick={() => open?.(target.id)}>
      <span className={styles.state} data-stage={target.stage}>{workStages[target.stage]}</span>
      <strong>{target.title}</strong>
    </button>
    {!!target.history?.length && <details><summary>状态记录</summary><ol>{target.history.map((event, index) =>
      <li key={index}><time>{new Date(event.at).toLocaleString()}</time> {workStages[event.from]} → {workStages[event.to]}</li>)}</ol></details>}
  </li>)}</ul>;
}

function WorkRequirements({ parts, single, children }: { parts: string[]; single: boolean; children?: ReactNode }) {
  return <details><summary>{single ? '查看交付要求与选择' : '查看方案详情与选择'}</summary>
    {children}
    {parts[0].trim() && <p>{parts[0].trim()}</p>}
    <dl>{parts.map((part, i) => i % 2 === 1 && <div key={i}><dt>{part}</dt><dd>{parts[i + 1]?.trim()}</dd></div>)}</dl>
  </details>;
}

export function WorkConfirmation({ split, fromProposal = false, onEdit }: { split: SubmittedWorkSplit; fromProposal?: boolean; onEdit?: () => void }) {
  const parts = split.body.split(/^【([^【】\n]+)】\n/gm);
  const single = parts.some((part, i) => i % 2 === 1 && part === '任务交付');
  const mode = parts.findIndex((part, i) => i % 2 === 1 && part === '执行方式');
  return <section data-work-confirmation={fromProposal ? undefined : ''} className={`content ${styles.confirmation}`} aria-label={fromProposal ? '已提交的方案' : single ? '任务确认记录' : '方案确认记录'}>
    <header><WorkIcon name="check" width="16" height="16" /><span>{fromProposal ? '方案已提交' : '已确认方案'}</span>
      {onEdit && <button type="button" onClick={onEdit}>编辑原草案</button>}
    </header>
    <h3>{split.title}</h3>
    {mode >= 0 && <p>{parts[mode + 1].trim()}</p>}
    <WorkRequirements parts={parts} single={single} />
  </section>;
}

export function WorkSplit({ record, open }: { record: WorkSplitView; open?: (id: string) => void }) {
  const tasks = record.targets.filter(row => row.id.startsWith('work_'));
  const parts = record.body.split(/^【([^【】\n]+)】\n/gm);
  const single = parts.some((part, i) => i % 2 === 1 && part === '任务交付');
  return <section className={styles.split} aria-label={single ? '任务确认记录' : '方案确认记录'}>
    <header><h3>{record.title}</h3><small>{tasks.length ? workCompletion(tasks).label : '等待关联任务'}</small></header>
    <WorkRequirements parts={parts} single={single}>
      <WorkSplitTasks targets={record.targets} open={open} />
    </WorkRequirements>
  </section>;
}
