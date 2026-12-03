import type { ReactNode } from 'react';
import { workCompletion, workStages } from '../../../shared/work';
import type { SubmittedWorkSplit, WorkSplitTarget, WorkSplitView } from '../../../shared/work-split';
import { Icon } from '../icons/icon';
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
  return <details><summary>{single ? '查看交付要求与选择' : '查看拆分详情与选择'}</summary>
    {children}
    {parts[0].trim() && <p>{parts[0].trim()}</p>}
    <dl>{parts.map((part, i) => i % 2 === 1 && <div key={i}><dt>{part}</dt><dd>{parts[i + 1]?.trim()}</dd></div>)}</dl>
  </details>;
}

export function WorkConfirmation({ split, targets, open }: { split: SubmittedWorkSplit; targets?: WorkSplitTarget[]; open?: (id: string) => void }) {
  const parts = split.body.split(/^【([^【】\n]+)】\n/gm);
  const single = parts.some((part, i) => i % 2 === 1 && part === '任务交付');
  const origin = parts.findIndex((part, i) => i % 2 === 1 && part === '原方案消息');
  const details = origin < 0 ? parts : parts.slice(0, origin);
  const mode = parts.findIndex((part, i) => i % 2 === 1 && part === '执行方式');
  return <section data-work-confirmation="" className={`content ${styles.confirmation}`} aria-label={single ? '任务确认记录' : '任务拆分记录'}>
    <header><Icon name="chat-check" width="16" height="16" /><span>已提交方案</span></header>
    {!(targets?.length === 1 && targets[0].title === split.title) && <h3>{split.title}</h3>}
    {mode >= 0 && <p>{parts[mode + 1].trim()}</p>}
    {!!targets?.length && <WorkSplitTasks targets={targets} open={open} />}
    <WorkRequirements parts={details} single={single} />
  </section>;
}

export function WorkSplit({ record, open }: { record: WorkSplitView; open?: (id: string) => void }) {
  const tasks = record.targets.filter(row => row.id.startsWith('work_'));
  const parts = record.body.split(/^【([^【】\n]+)】\n/gm);
  const single = parts.some((part, i) => i % 2 === 1 && part === '任务交付');
  return <section className={styles.split} aria-label={single ? '任务确认记录' : '任务拆分记录'}>
    <header><h3>{record.title}</h3><small>{tasks.length ? workCompletion(tasks).label : '等待关联任务'}</small></header>
    <WorkRequirements parts={parts} single={single}>
      <WorkSplitTasks targets={record.targets} open={open} />
    </WorkRequirements>
  </section>;
}
