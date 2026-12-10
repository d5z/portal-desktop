import { workCompletion, workStages } from '../../../shared/work';
import type { SubmittedWorkSplit, WorkSplitTarget, WorkSplitView, WorkTaskOverview } from '../../../shared/work-split';
import { Icon } from '../icons/icon';
import { WorkStageMark } from './work-stage-mark';
import styles from './work-plan.module.scss';

function WorkSplitTasks({ targets, overviews, open, grouped = false }: {
  targets: WorkSplitTarget[]; overviews?: readonly WorkTaskOverview[]; open?: (id: string) => void; grouped?: boolean;
}) {
  if (!targets.length) return null;
  const byId = new Map(overviews?.map(target => [target.id, target]));
  const goalIds = new Set(targets.filter(target => target.id.startsWith('goal_')).map(target => target.id));
  return <ul className={styles.liveTasks} aria-label="关联目标和任务">{targets.map(target => {
    const overview = byId.get(target.id);
    const unanswered = grouped && target.stage !== 'done' && target.stage !== 'cancelled' && overview?.questions?.some(question => question.status === 'open');
    const signal = grouped && (unanswered ? '待你答复' : overview?.decision ? '待你判断' : undefined);
    return <li key={target.id} data-related={!!overview?.goalId && goalIds.has(overview.goalId) || undefined}>
      <button type="button" disabled={!open} data-work-task={grouped ? target.id : undefined} onClick={() => open?.(target.id)}>
        {goalIds.has(target.id) ? <Icon name="rail-goal" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" />
          : <WorkStageMark stage={target.stage} />}
        <span className={styles.linkedTaskName}>
          <strong>{target.title}</strong>
          {!grouped && overview?.project && <small>{overview.project}</small>}
        </span>
        <span className={styles.state} data-stage={target.stage} data-signal={signal || undefined}>{signal || workStages[target.stage]}</span>
      </button>
      {!!target.history?.length && <details><summary>状态记录</summary><ol>{target.history.map((event, index) =>
        <li key={index}><time>{new Date(event.at).toLocaleString()}</time> {workStages[event.from]} → {workStages[event.to]}</li>)}</ol></details>}
    </li>;
  })}</ul>;
}

function WorkGoalResult({ goal, targets, overviews, summary, open }: {
  goal: WorkSplitTarget; targets: WorkSplitTarget[]; overviews?: readonly WorkTaskOverview[]; summary: string; open?: (id: string) => void;
}) {
  const associated = overviews?.filter(task => task.id.startsWith('work_') &&
    (task.goalId === goal.id || task.goalIds?.includes(goal.id))) ?? [];
  const projects = new Map<string, WorkSplitTarget[]>();
  const direct: WorkSplitTarget[] = [];
  for (const task of associated) {
    if (task.goalId === goal.id && task.project) {
      const existing = projects.get(task.project);
      if (existing) existing.push(task);
      else projects.set(task.project, [task]);
    } else direct.push(task);
  }
  const included = new Set([goal.id, ...associated.map(task => task.id)]);
  const other = targets.filter(task => !included.has(task.id));
  const description = overviews?.find(row => row.id === goal.id)?.description || summary;

  return <>
    <div className={styles.goalResultHeader}>
      <div className={styles.goalResultIdentity}>
        <Icon name="rail-goal" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <div>
          <small>目标{projects.size > 0 && <> · {projects.size} 个项目</>}{associated.length > 0 && <> · {associated.length} 项任务</>}</small>
          <h3>{goal.title}</h3>
        </div>
        {open && <button type="button" aria-label={'打开目标 ' + goal.title} onClick={() => open(goal.id)}>
          <Icon name="chat-external-link" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" />
        </button>}
      </div>
      {description && <p>{description}</p>}
    </div>
    {!!(projects.size || direct.length || other.length) && <div className={styles.goalResultBody}>
      {Array.from(projects, ([project, tasks]) => <details key={project} className={styles.confirmedProject}>
        <summary>
          <Icon name="chat-chevron-right" width="12" height="12" />
          <Icon name="lucide-folder" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" />
          <strong>{project}</strong><small>{tasks.length} 项任务</small>
        </summary>
        <WorkSplitTasks targets={tasks} overviews={overviews} open={open} grouped />
      </details>)}
      {!!direct.length && <div className={styles.confirmedDirect}>
        {projects.size > 0 && <h4>直接关联的任务</h4>}
        <WorkSplitTasks targets={direct} overviews={overviews} open={open} grouped />
      </div>}
      <WorkSplitTasks targets={other} overviews={overviews} open={open} grouped />
    </div>}
  </>;
}

function WorkRequirementsContent({ parts, single }: { parts: string[]; single: boolean }) {
  return <><summary>{single ? '查看交付要求与选择' : '查看方案详情与选择'}</summary>
    {parts[0].trim() && <p>{parts[0].trim()}</p>}
    {parts.length > 1 && <dl>{parts.map((part, i) => i % 2 === 1 && <div key={i}><dt>{part}</dt><dd>{parts[i + 1]?.trim()}</dd></div>)}</dl>}
  </>;
}

export function WorkConfirmation({ split, fromProposal = false, onEdit, record, overviews, open }: {
  split: SubmittedWorkSplit; fromProposal?: boolean; onEdit?: () => void; record?: WorkSplitView;
  overviews?: readonly WorkTaskOverview[]; open?: (id: string) => void;
}) {
  const parts = split.body.split(/^【([^【】\n]+)】\n/gm);
  const delivery = parts.findIndex((part, i) => i % 2 === 1 && part === '任务交付');
  const single = delivery >= 0;
  const mode = parts.findIndex((part, i) => i % 2 === 1 && part === '执行方式');
  const targets = record?.targets ?? [];
  const linked = targets.length > 0;
  const goals = targets.filter(target => target.id.startsWith('goal_'));
  const goal = goals.length === 1 ? goals[0] : undefined;
  const summary = (single ? parts[delivery + 1] : parts[0]).trim();
  return <section data-work-confirmation={fromProposal ? undefined : ''} data-work-plan-title={record?.title} data-linked={linked || undefined}
    className={'content ' + styles.confirmation} aria-label={fromProposal ? '已提交的方案' : single ? '任务确认记录' : '方案确认记录'}>
    {goal ? <WorkGoalResult goal={goal} targets={targets} overviews={overviews} summary={summary} open={open} /> : <>
      <header><Icon name={single ? 'rail-work' : 'chat-check'} width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" /><span>{fromProposal ? '方案已提交' : '已确认方案'}</span>
        {onEdit && <button type="button" onClick={onEdit}>编辑原草案</button>}
      </header>
      <h3>{split.title}</h3>
      {linked && summary && <p className={styles.linkedPlanSummary}>{summary}</p>}
      {!linked && mode >= 0 && <p>{parts[mode + 1].trim()}</p>}
      {linked && <WorkSplitTasks targets={targets} overviews={overviews} open={open} />}
    </>}
    {goal && onEdit && <header className={styles.confirmationRequirements}><button type="button" onClick={onEdit}>编辑原草案</button></header>}
    <details className={styles.confirmationRequirements}><WorkRequirementsContent parts={parts} single={single} /></details>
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
    <details><WorkRequirementsContent parts={parts} single={single} /></details>
  </section>;
}
