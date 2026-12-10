import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { workCompletion, workStages } from '../../../shared/work';
import type { WorkSceneProgress, WorkSplitView, WorkTaskOverview } from '../../../shared/work-split';
import { WorkIcon, workReferenceIcon } from '../../shared/icons/work-icon';
import { markdownText } from '../../shared/components/markdown';
import { cleanContent } from '../../shared/lib/clean-content';
import styles from './work-run-dock.module.scss';

const focusOrder = { blocked: 6, review: 5, in_progress: 4, todo: 3, backlog: 2, done: 1, cancelled: 0 } as const;
const executorNames: Record<string, string> = { being: 'Being', internal: '内置 Subagent', codex: 'Codex', deepseek: 'DeepSeek' };

const groupLabels = { attention: '需要你处理', active: '进行中', results: '已有结果', other: '其他任务' } as const;
type Group = keyof typeof groupLabels;

function openQuestion(task: WorkTaskOverview) {
  return task.stage !== 'done' && task.stage !== 'cancelled' ? task.questions?.find(q => q.status === 'open') : undefined;
}

function taskRow(task: WorkTaskOverview) {
  const question = openQuestion(task);
  const goal = task.id.startsWith('goal_');
  const failed = task.stage === 'blocked' &&
    task.result && ['failed', 'timeout', 'budget_exhausted', 'interrupted'].includes(task.result.status);
  const review = task.stage === 'review' && task.result?.status === 'done';
  const delivered = task.result?.status === 'done' && (task.stage === 'review' || task.stage === 'done');
  const running = task.stage === 'in_progress' && !!task.execution?.runId;
  const group: Group = question || task.decision || review || failed || task.stage === 'blocked' ? 'attention'
    : running ? 'active' : delivered || task.stage === 'done' ? 'results' : 'other';
  const label = question ? '待你答复' : failed ? '执行失败' : goal ? (task.stage === 'done' ? '已结项' : '已创建')
    : task.waitingFor ? '等待前置' : task.stage === 'in_progress' && !running ? '运行未确认' : workStages[task.stage];
  const summary = question?.prompt || task.decision || (failed && task.result?.summary) || task.waitingFor ||
    (task.stage === 'review' && !review ? '暂无可审核交付' : undefined);
  return { task, group, label, summary, question, failed, review, delivered, running, goal };
}

export function WorkRunDock({ contextId, stepIds, record, cardKey, progress, open, intervene }: {
  contextId: string; stepIds?: string[]; record?: WorkSplitView; cardKey: string; progress: WorkSceneProgress; open: (id: string) => void; intervene: (id: string) => void;
}) {
  const storageKey = 'beings:closed-work-card:' + cardKey;
  const [closed, setClosed] = useState(() => localStorage.getItem(storageKey) === '1');
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const [expanded, setExpanded] = useState(false);
  const [openGroups, setOpenGroups] = useState<Map<string, Group>>();
  const linked = new Set(record ? record.targets.map(row => row.id) : [contextId]);
  const goal = progress.targets.find(row => linked.has(row.id) && row.id.startsWith('goal_'));
  const targets = progress.targets.filter(row => goal && row.goalId !== undefined ? row.goalId === goal.id || row.goalIds?.includes(goal.id) : linked.has(row.id));
  const steps = [...new Map(targets.filter(row => row.id.startsWith('work_') && (!stepIds || stepIds.includes(row.id)))
    .map(row => [row.id, row])).values()];
  const pendingSteps = steps.some(row => row.stage !== 'done' && row.stage !== 'cancelled');
  const stepRows = steps.map(taskRow);
  const selected = goal?.stage === 'done' && !pendingSteps ? taskRow(goal) : stepRows.reduce<(typeof stepRows)[number] | undefined>((current, next) => {
    if (!current) return next;
    if (!!next.question !== !!current.question) return next.question ? next : current;
    if ((next.group === 'attention') !== (current.group === 'attention')) return next.group === 'attention' ? next : current;
    if (focusOrder[current.task.stage] !== focusOrder[next.task.stage])
      return focusOrder[next.task.stage] > focusOrder[current.task.stage] ? next : current;
    const at = Math.max(next.task.history?.at(-1)?.at || 0, next.task.result?.at || 0);
    const last = Math.max(current.task.history?.at(-1)?.at || 0, current.task.result?.at || 0);
    return at > last ? next : current;
  }, undefined) ?? (goal && taskRow(goal));
  const ongoing = pendingSteps || goal?.stage === 'in_progress';
  const rows = stepRows.length ? stepRows : selected ? [selected] : [];
  useLayoutEffect(() => {
    if (!openGroups) return;
    const added = rows.filter(row => !openGroups.has(row.task.id));
    if (added.length) setOpenGroups(new Map([...openGroups, ...added.map(row => [row.task.id, row.group] as const)]));
  }, [openGroups, rows]);
  const followed = useRef(false);
  useLayoutEffect(() => { if (ongoing) followed.current = true; }, [ongoing]);
  const run = selected?.running ? selected.task.execution?.runId : undefined;
  const seenRuns = useRef(new Set(run ? [run] : []));
  useEffect(() => {
    if (!run || seenRuns.current.has(run)) return;
    seenRuns.current.add(run);
    if (closed || !trigger.current) return;
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const animation = trigger.current.animate([{ opacity: 0.78 }, { opacity: 1 }], { duration: 140, easing: 'ease-out' });
    return () => animation.cancel();
  }, [closed, run]);
  // A confirmed round still belongs to this conversation when its last review finishes offscreen.
  if (closed || !selected || (!ongoing && !followed.current && !stepIds?.length)) return null;
  const focus = selected;
  const { task } = focus;
  const completion = workCompletion(steps);
  const displayStage = focus.failed ? 'blocked' : (focus.goal && task.stage !== 'done') || (task.stage === 'review' && !focus.review) ? undefined : task.stage;
  const attention = rows.filter(row => row.group === 'attention').length;
  const triggerLabel = focus.label === '等待前置' ? workStages[task.stage] : focus.label;
  const sameStatus = rows.filter(row => (row.label === '等待前置' ? workStages[row.task.stage] : row.label) === triggerLabel).length;
  const title = goal?.title || record?.title || task.title;
  let compact = triggerLabel;
  if (steps.length > 1) {
    if (!pendingSteps) compact = completion.label;
    else if ((task.decision || focus.review) && attention > 1) compact = attention + ' 项待判断';
    else compact = sameStatus + ' 项' + triggerLabel;
  }
  if (focus.question || focus.failed) compact = focus.label;
  const statusIcon = focus.question ? 'question' : focus.failed || task.stage === 'blocked' ? 'error' : focus.review ? 'file'
    : task.stage === 'done' ? 'check' : focus.running ? 'run' : 'time';
  const navigate = (id: string, action: (id: string) => void) => {
    panel.current?.hidePopover();
    action(id);
  };
  return <aside className={styles.dock} aria-label="正在跟进的任务">
    <button ref={trigger} className={styles.trigger} type="button" popoverTarget={panelId} aria-controls={panelId} aria-haspopup="dialog"
      aria-expanded={expanded} aria-label={'任务进度，' + title + '，' + compact} title={title}>
      <WorkIcon name={goal ? 'goal' : 'task'} width="16" height="16" />
      <span className={styles.title}>{title}</span>
      <span className={styles.triggerStatus} data-stage={displayStage} data-question={!!focus.question || undefined}
        aria-live={expanded ? 'off' : 'polite'} aria-atomic="true">
        <WorkIcon name={statusIcon} width="14" height="14" />
        <span>{compact}</span>
      </span>
      <WorkIcon name="chevron-down" width="12" height="12" />
    </button>
    <div id={panelId} ref={panel} popover="auto" role="dialog" aria-label="任务进度详情" className={styles.panel}
      onToggle={event => {
        if (event.target !== event.currentTarget) return;
        const visible = event.newState === 'open';
        setExpanded(visible);
        setOpenGroups(visible ? new Map(rows.map(row => [row.task.id, row.group])) : undefined);
      }}>
      <header>
        <WorkIcon name={goal ? 'goal' : 'task'} width="16" height="16" />
        {goal && steps.length ? <button className={styles.heading} type="button" title={title} onClick={() => navigate(goal.id, open)}>
          {title}
        </button> : <strong className={styles.heading} title={title}>{title}</strong>}
        {goal && steps.length > 0 && <button className={styles.iconButton} type="button" aria-label="查看目标进度" title="查看目标进度"
          onClick={() => navigate(goal.id, intervene)}><WorkIcon name="open" width="14" /></button>}
        <button className={styles.iconButton} type="button" aria-label="隐藏本次进度" title="隐藏本次进度" onClick={() => {
          panel.current?.hidePopover(); setClosed(true); localStorage.setItem(storageKey, '1');
        }}><WorkIcon name="close" width="14" /></button>
      </header>
      {steps.length > 1 && <div className={styles.progress}>
        <div><span>任务进度</span><span>{completion.label}</span></div>
        <progress aria-label={completion.label} max={completion.total} value={completion.completed} />
      </div>}
      <div className={styles.contents}>
        {(Object.keys(groupLabels) as Group[]).map(key => {
          const group = rows.filter(row => (openGroups?.get(row.task.id) || row.group) === key);
          return group.length > 0 && <section key={key} aria-label={groupLabels[key]} data-attention={key === 'attention' || undefined}>
            {(rows.length > 1 || key === 'attention') && <h3>{groupLabels[key]}{rows.length > 1 && <small>{group.length}</small>}</h3>}
            {group.map(row => {
              const { task: entry, question, failed, review, delivered, running } = row;
              const action = question ? '答复问题' : review || delivered ? '查看交付' : '查看进度';
              const kind = question ? 'question' : failed || entry.stage === 'blocked' ? 'error' : review || delivered ? 'file' :
                running ? 'run' : workReferenceIcon(entry.id);
              const stage = failed || entry.stage === 'blocked' ? 'blocked' : review ? 'review' : entry.stage === 'done' ? 'done' : undefined;
              const reviewer = entry.execution?.reviewer;
              const attentionRow = key === 'attention';
              const result = entry.result;
              const explanation = row.summary || (review && result && (result.files[0]?.name || markdownText(cleanContent(result.summary))));
              return <article key={entry.id} data-task-id={entry.id}>
                <div className={styles.row} data-summary={!!explanation || undefined}>
                  <WorkIcon name={kind} width="14" data-tone={question ? 'question' : stage} />
                  <button className={styles.task} type="button" title={entry.title} aria-label={`在事项中打开「${entry.title}」`}
                    onClick={() => navigate(entry.id, open)}><strong>{entry.title}</strong></button>
                  <span className={styles.status} role="status" aria-live="off" data-tone={question ? 'question' : stage}>{row.label}</span>
                  <button className={attentionRow ? styles.attentionAction : styles.iconButton} type="button" title={action} aria-label={action} onClick={() => navigate(entry.id, intervene)}>
                    {attentionRow ? action : <WorkIcon name={question ? 'question' : delivered ? 'file' : 'chevron-right'} width="14" />}
                  </button>
                  {explanation && <small className={styles.explanation} title={explanation}>{explanation}</small>}
                </div>
                {!!(entry.history?.length || entry.executor || reviewer || entry.execution?.branch || (review && result)) && <details className={styles.history}>
                  <summary>{entry.history?.length ? '状态记录' : '执行详情'}</summary>
                  {(entry.executor || reviewer) && <p>{entry.executor ? `执行 · ${executorNames[entry.executor] || entry.executor}` : ''}
                    {reviewer ? ` 审核 · ${executorNames[reviewer] || reviewer}` : ''}</p>}
                  {entry.execution?.branch && <p title={entry.execution.branch}>分支 · {entry.execution.branch}</p>}
                  {review && result && <p><time dateTime={new Date(result.at).toISOString()}>{new Date(result.at).toLocaleString()}</time>交付</p>}
                  {!!entry.history?.length && <ol>{entry.history.slice().reverse().map((event, i) => <li key={i}>
                    <time dateTime={new Date(event.at).toISOString()}>{new Date(event.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
                    {workStages[event.from]} → {workStages[event.to]}
                  </li>)}</ol>}
                </details>}
              </article>;
            })}
          </section>;
        })}
      </div>
    </div>
  </aside>;
}
