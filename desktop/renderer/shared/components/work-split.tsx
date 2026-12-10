import { workCompletion, workStages } from '../../../shared/work';
import type { SubmittedWorkSplit, WorkSplitTarget, WorkSplitView, WorkTaskOverview } from '../../../shared/work-split';
import { Icon } from '../icons/icon';
import styles from './work-plan.module.scss';

function WorkSplitTasks({ targets, overviews, open }: {
  targets: WorkSplitTarget[]; overviews?: readonly WorkTaskOverview[]; open?: (id: string) => void;
}) {
  if (!targets.length) return null;
  const byId = new Map(overviews?.map(target => [target.id, target]));
  const goalIds = new Set(targets.filter(target => target.id.startsWith('goal_')).map(target => target.id));
  return <ul className={styles.liveTasks} aria-label="关联目标和任务">{targets.map(target => {
    const overview = byId.get(target.id);
    return <li key={target.id} data-related={!!overview?.goalId && goalIds.has(overview.goalId) || undefined}>
      <button type="button" disabled={!open} onClick={() => open?.(target.id)}>
        <Icon name={goalIds.has(target.id) ? 'rail-goal' : 'rail-work'} width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <span className={styles.linkedTaskName}>
          <strong>{target.title}</strong>
          {overview?.project && <small>{overview.project}</small>}
        </span>
        <span className={styles.state} data-stage={target.stage}>{workStages[target.stage]}</span>
      </button>
      {!!target.history?.length && <details><summary>状态记录</summary><ol>{target.history.map((event, index) =>
        <li key={index}><time>{new Date(event.at).toLocaleString()}</time> {workStages[event.from]} → {workStages[event.to]}</li>)}</ol></details>}
    </li>;
  })}</ul>;
}

function WorkRequirements({ parts, single }: { parts: string[]; single: boolean }) {
  return <details><summary>{single ? '查看交付要求与选择' : '查看方案详情与选择'}</summary>
    {parts[0].trim() && <p>{parts[0].trim()}</p>}
    {parts.length > 1 && <dl>{parts.map((part, i) => i % 2 === 1 && <div key={i}><dt>{part}</dt><dd>{parts[i + 1]?.trim()}</dd></div>)}</dl>}
  </details>;
}

export function WorkConfirmation({ split, fromProposal = false, onEdit, record, overviews, open }: {
  split: SubmittedWorkSplit; fromProposal?: boolean; onEdit?: () => void; record?: WorkSplitView;
  overviews?: readonly WorkTaskOverview[]; open?: (id: string) => void;
}) {
  const parts = split.body.split(/^【([^【】\n]+)】\n/gm);
  const delivery = parts.findIndex((part, i) => i % 2 === 1 && part === '任务交付');
  const single = delivery >= 0;
  const mode = parts.findIndex((part, i) => i % 2 === 1 && part === '执行方式');
  const linked = !!record?.targets.length;
  const summary = (single ? parts[delivery + 1] : parts[0]).trim();
  return <section data-work-confirmation={fromProposal ? undefined : ''} className={`content ${styles.confirmation}`} aria-label={fromProposal ? '已提交的方案' : single ? '任务确认记录' : '方案确认记录'}>
    <header><Icon name={single ? 'rail-work' : 'chat-check'} width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" /><span>{fromProposal ? '方案已提交' : '已确认方案'}</span>
      {onEdit && <button type="button" onClick={onEdit}>编辑原草案</button>}
    </header>
    <h3>{split.title}</h3>
    {linked && summary && <p className={styles.linkedPlanSummary}>{summary}</p>}
    {!linked && mode >= 0 && <p>{parts[mode + 1].trim()}</p>}
    {record && <WorkSplitTasks targets={record.targets} overviews={overviews} open={open} />}
    <WorkRequirements parts={parts} single={single} />
  </section>;
}

export function WorkSplit({ record, open }: { record: WorkSplitView; open?: (id: string) => void }) {
  const tasks = record.targets.filter(row => row.id.startsWith('work_'));
  const parts = record.body.split(/^【([^【】\n]+)】\n/gm);
  const single = parts.some((part, i) => i % 2 === 1 && part === '任务交付');
  return <section className={styles.split} aria-label={single ? '任务确认记录' : '方案确认记录'}>
    <header><h3>{record.title}</h3>{tasks.length > 1 && <small>{workCompletion(tasks).label}</small>}
      {record.targets.length === 0 && <small>等待关联任务</small>}
    </header>
    <WorkSplitTasks targets={record.targets} open={open} />
    <WorkRequirements parts={parts} single={single} />
  </section>;
}
